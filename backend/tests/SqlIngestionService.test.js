/**
 * @file SqlIngestionService.test.js
 * @description Pruebas unitarias para SqlIngestionService, incluyendo mitigación
 *              de SSRF, sanitización de identificadores y lógica de ingesta.
 */

'use strict';

// Mockear crypto antes que nada — evita dependencia de ENCRYPTION_KEY en test
jest.mock('../lib/crypto', () => ({
    encrypt: jest.fn((val) => `enc_${val}`),
    decrypt: jest.fn((val) => val.startsWith('enc_') ? val.slice(4) : val),
}));

// Mockear LLMHelper para evitar llamadas reales a Google API
jest.mock('../services/LLMHelper', () => ({
    googleEmbedding: jest.fn().mockResolvedValue(Array(768).fill(0.1)),
    getEmbedding: jest.fn().mockResolvedValue(Array(768).fill(0.1)),
}));

// Mockear pg para evitar conexiones reales
jest.mock('pg', () => {
    const mClient = {
        connect: jest.fn().mockResolvedValue(undefined),
        query: jest.fn(),
        release: jest.fn(),
    };
    const mPool = {
        connect: jest.fn().mockResolvedValue(mClient),
        query: jest.fn(),
        end: jest.fn().mockResolvedValue(undefined),
    };
    return { Pool: jest.fn(() => mPool) };
});

// Mockear supabase
jest.mock('../lib/supabase', () => {
    return {
        from: jest.fn().mockReturnThis(),
        select: jest.fn().mockReturnThis(),
        eq: jest.fn().mockReturnThis(),
        single: jest.fn(),
        update: jest.fn().mockReturnThis(),
        insert: jest.fn().mockReturnThis(),
    };
});

// Mockear dns lookup
jest.mock('dns', () => {
    return {
        promises: {
            lookup: jest.fn((host) => {
                if (host === 'localhost') return Promise.resolve([{ address: '127.0.0.1' }]);
                if (host === 'private.host') return Promise.resolve([{ address: '10.0.0.5' }]);
                if (host === 'secure.host') return Promise.resolve([{ address: '8.8.8.8' }]);
                // Si ya es formato IP (IPv4 o IPv6), emular retorno de lookup
                const net = require('net');
                if (net.isIP(host)) {
                    return Promise.resolve([{ address: host }]);
                }
                return Promise.reject(new Error('DNS Error'));
            }),
        }
    };
});

const dns = require('dns').promises;
const pg = require('pg');
const supabase = require('../lib/supabase');
const crypto = require('../lib/crypto');
const PostgreSqlClient = require('../services/PostgreSqlClient');
const {
    validateHost,
    serializeRow,
    validateStaticRules,
    ingestSource,
    extractHost
} = require('../services/SqlIngestionService');

describe('SqlIngestionService', () => {

    beforeEach(() => {
        jest.clearAllMocks();
    });

    describe('SSRF Host Validation', () => {
        it('debe rechazar IPs privadas de loopback directas', async () => {
            await expect(validateHost('127.0.0.1')).rejects.toThrow('SSRF bloqueado');
            await expect(validateHost('::1')).rejects.toThrow('SSRF bloqueado');
        });

        it('debe rechazar IPs del rango RFC 1918 directas', async () => {
            await expect(validateHost('10.0.0.1')).rejects.toThrow('SSRF bloqueado');
            await expect(validateHost('192.168.1.100')).rejects.toThrow('SSRF bloqueado');
            await expect(validateHost('172.16.0.5')).rejects.toThrow('SSRF bloqueado');
        });

        it('debe rechazar hosts DNS que resuelvan a IPs de loopback', async () => {
            await expect(validateHost('localhost')).rejects.toThrow('SSRF bloqueado');
        });

        it('debe rechazar hosts DNS que resuelvan a IPs privadas', async () => {
            await expect(validateHost('private.host')).rejects.toThrow('SSRF bloqueado');
        });

        it('debe permitir hosts públicos y seguros', async () => {
            await expect(validateHost('secure.host')).resolves.not.toThrow();
        });
    });

    describe('Host Extraction', () => {
        it('debe extraer el hostname desde una URI estándar', () => {
            expect(extractHost('postgresql://user:pass@mydb.com:5432/dbname')).toBe('mydb.com');
            expect(extractHost('postgres://admin@192.168.1.5/test')).toBe('192.168.1.5');
        });
    });

    describe('Row Serialization', () => {
        it('debe transformar una fila en texto estructurado de tipo par clave-valor', () => {
            const row = { id: 101, username: 'juan', is_active: true, score: null };
            const text = serializeRow(row, 'public.users');
            expect(text).toContain('Tabla: public.users');
            expect(text).toContain('id: 101');
            expect(text).toContain('username: juan');
            expect(text).toContain('is_active: true');
            expect(text).toContain('score: null');
        });
    });

    describe('Static Rules Validation', () => {
        it('debe pasar si el nodo tiene todas las propiedades esperadas', () => {
            const node = {
                content: 'Tabla: users | id: 1',
                row_data: '{"id": 1}',
                source_table: 'users',
                embedding: [0.1, 0.2]
            };
            const result = validateStaticRules(node);
            expect(result.passed).toBe(true);
        });

        it('debe fallar si content es vacío o nulo', () => {
            const node = {
                content: '',
                row_data: '{"id": 1}',
                source_table: 'users',
                embedding: [0.1, 0.2]
            };
            const result = validateStaticRules(node);
            expect(result.passed).toBe(false);
            expect(result.reason).toBe('Content vacío o nulo');
        });

        it('debe fallar si row_data no es JSON válido', () => {
            const node = {
                content: 'Tabla: users | id: 1',
                row_data: '{bad-json}',
                source_table: 'users',
                embedding: [0.1, 0.2]
            };
            const result = validateStaticRules(node);
            expect(result.passed).toBe(false);
            expect(result.reason).toBe('row_data no es JSON válido');
        });

        it('debe fallar si falta la tabla de origen', () => {
            const node = {
                content: 'Tabla: users | id: 1',
                row_data: '{"id": 1}',
                embedding: [0.1, 0.2]
            };
            const result = validateStaticRules(node);
            expect(result.passed).toBe(false);
            expect(result.reason).toBe('source_table ausente');
        });

        it('debe fallar si el embedding está ausente', () => {
            const node = {
                content: 'Tabla: users | id: 1',
                row_data: '{"id": 1}',
                source_table: 'users'
            };
            const result = validateStaticRules(node);
            expect(result.passed).toBe(false);
            expect(result.reason).toBe('embedding ausente o vacío');
        });
    });

    describe('Ingestion Orchestration (ingestSource)', () => {
        let mockPool;

        beforeEach(() => {
            mockPool = new pg.Pool();
        });

        it('debe orquestar la ingesta correctamente usando mock de pg', async () => {
            // Mock de respuestas de Supabase
            supabase.single
                .mockResolvedValueOnce({ data: { id: 'ds-1', name: 'Mi Base SQL' }, error: null }) // data_source
                .mockResolvedValueOnce({ // sql_source_config
                    data: {
                        id: 'cfg-1',
                        connection_string_enc: crypto.encrypt('postgresql://user:pass@secure.host:5432/dbname'),
                        tables_to_ingest: ['public.users'],
                        db_type: 'postgresql'
                    },
                    error: null
                });

            // Mock de query SQL para tables
            mockPool.query
                // getTables()
                .mockResolvedValueOnce({
                    rows: [{ table_schema: 'public', table_name: 'users' }],
                    fields: [{ name: 'table_schema' }, { name: 'table_name' }]
                })
                // queryRows()
                .mockResolvedValueOnce({
                    rows: [
                        { id: 1, name: 'Alice' },
                        { id: 2, name: 'Bob' }
                    ],
                    fields: [{ name: 'id' }, { name: 'name' }]
                })
                // getForeignKeys()
                .mockResolvedValueOnce({
                    rows: []
                });

            // Mock de Neo4j bulkInsert
            const Neo4jSqlWriter = require('../services/vector-stores/Neo4jSqlWriter');
            jest.spyOn(Neo4jSqlWriter, 'insertSqlRecords').mockResolvedValue({ nodesCreated: 3, sourceId: 'sql_ds-1_123' });

            const JobQueueService = require('../services/JobQueueService');
            jest.spyOn(JobQueueService, 'enqueue').mockResolvedValue('job-eval-1');

            const result = await ingestSource('rag-1', 'ds-1', { uri: 'bolt://localhost' });

            expect(result.nodesCreated).toBe(3);
            expect(result.tablesIngested).toEqual(['public.users']);
            expect(JobQueueService.enqueue).toHaveBeenCalledWith('consolidate-sql-data', expect.any(Object));
        });
    });

    describe('PostgreSqlClient Sanitization', () => {
        it('debe sanitizar identificadores simples envolviéndolos en comillas dobles', async () => {
            const client = new PostgreSqlClient('postgresql://user:pass@secure.host:5432/dbname');
            const mockPool = new pg.Pool();
            client.pool = mockPool;
            mockPool.query.mockResolvedValueOnce({ rows: [], fields: [] });
            
            await client.queryRows('users', ['id', 'username']);
            
            expect(mockPool.query).toHaveBeenCalledWith(
                'SELECT "id", "username" FROM "users" LIMIT 1000'
            );
        });

        it('debe dividir y sanitizar identificadores compuestos por esquemas (schema.table)', async () => {
            const client = new PostgreSqlClient('postgresql://user:pass@secure.host:5432/dbname');
            const mockPool = new pg.Pool();
            client.pool = mockPool;
            mockPool.query.mockResolvedValueOnce({ rows: [], fields: [] });
            
            await client.queryRows('public.users', ['id', 'profile.name']);
            
            expect(mockPool.query).toHaveBeenCalledWith(
                'SELECT "id", "profile"."name" FROM "public"."users" LIMIT 1000'
            );
        });
        
        it('debe lanzar un error si se intenta inyectar caracteres inválidos', async () => {
            const client = new PostgreSqlClient('postgresql://user:pass@secure.host:5432/dbname');
            const mockPool = new pg.Pool();
            client.pool = mockPool;
            
            await expect(client.queryRows('users; DROP TABLE users;', ['id'])).rejects.toThrow('Invalid identifier');
            await expect(client.queryRows('users', ['id; --'])).rejects.toThrow('Invalid identifier');
        });
    });

    describe('Pinecone SQL Ingestion & Consolidation', () => {
        const PineconeSqlWriter = require('../services/vector-stores/PineconeSqlWriter');
        const PineconeHelper = require('../services/vector-stores/PineconeHelper');
        const { consolidateStagingNodes } = require('../services/SqlIngestionService');

        it('PineconeSqlWriter.insertSqlRecords debe insertar vectores y retornar vectorIds y row_data serializado', async () => {
            jest.spyOn(PineconeHelper, 'upsertVectors').mockResolvedValue();

            const records = [
                { chunkId: 'v-1', content: 'c-1', tableName: 'users', rowData: { id: 1, name: 'Alice' }, embedding: [0.1] }
            ];
            
            const result = await PineconeSqlWriter.insertSqlRecords({ apiKey: 'key', indexHost: 'host' }, 'rag-1', records);
            
            expect(result.vectorsUpserted).toBe(1);
            expect(result.vectorIds).toEqual(['v-1']);
            expect(PineconeHelper.upsertVectors).toHaveBeenCalledWith(
                expect.any(Object),
                'rag-1',
                expect.arrayContaining([
                    expect.objectContaining({
                        id: 'v-1',
                        metadata: expect.objectContaining({
                            row_data: '{"id":1,"name":"Alice"}'
                        })
                    })
                ])
            );
        });

        it('consolidateStagingNodes para Pinecone debe promover los válidos y hard-deletar los inválidos', async () => {
            const lastIngestedVectorIds = ['v-good', 'v-bad'];
            
            // Mock supabase response for sql_source_configs
            supabase.single
                .mockResolvedValueOnce({
                    data: { last_ingested_vector_ids: lastIngestedVectorIds },
                    error: null
                });

            // Mock PineconeHelper fetch
            jest.spyOn(PineconeHelper, 'fetchVectors').mockResolvedValue({
                records: {
                    'v-good': {
                        values: [0.1, 0.2],
                        metadata: {
                            content: 'Tabla: users | id: 1',
                            row_data: '{"id": 1}',
                            source_table: 'users'
                        }
                    },
                    'v-bad': {
                        values: [0.1, 0.2],
                        metadata: {
                            content: '', // content vacío -> causa fallo de validación
                            row_data: '{"id": 2}',
                            source_table: 'users'
                        }
                    }
                }
            });

            jest.spyOn(PineconeHelper, 'updateVectorMetadata').mockResolvedValue();
            jest.spyOn(PineconeHelper, 'deleteVectors').mockResolvedValue();

            const result = await consolidateStagingNodes(null, 'rag-1', {
                dbEngine: 'Pinecone',
                pineconeCreds: { apiKey: 'key', indexHost: 'host' },
                sourceId: 'src-1'
            });

            expect(result.promoted).toBe(1);
            expect(result.rejected).toBe(1);
            expect(result.purged).toBe(1);

            // Verificar promoción de v-good
            expect(PineconeHelper.updateVectorMetadata).toHaveBeenCalledWith(
                expect.any(Object),
                'rag-1',
                'v-good',
                expect.objectContaining({ frequency_level: 1 })
            );

            // Verificar hard delete de v-bad
            expect(PineconeHelper.deleteVectors).toHaveBeenCalledWith(
                expect.any(Object),
                'rag-1',
                ['v-bad']
            );
        });
    });
});

