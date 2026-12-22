/**
 * @file neo4jIsolation.test.js
 * @description Tests de CONTRATO de Cypher para el aislamiento multi-tenant Neo4j
 * (plan §7.1 y §7.2). Asertan el contrato de las queries emitidas contra un
 * driver Neo4j mockeado (captura de session.run), NO la semántica real del grafo
 * — son de regresión.
 *
 * Cubre:
 *   - Neo4jHelper._doBulkInsert: rag_id en la clave de :Fuente y :Dato y en el
 *     MATCH de CHUNK_N (§3.1).
 *   - Neo4jSqlWriter.insertSqlRecords: :Fuente keyed por source_id (no chunk_id) (§3.2).
 *   - SourceManagerService.deleteSource: sin matching por nombre, con rag_id (§3.8).
 *   - ConceptMergeService: redirección REFIERE_A con d:Dato {rag_id} (§3.3).
 *   - ingestEdgeChunks: engine canónico por credenciales, neo4jConfig.uri (no url:),
 *     database derivada del URI, upsert de data_sources ANTES del write y
 *     data_sources.id como source_id (§3.7.2/§3.7.3).
 *   - RagNodeController.ingestEdgeChunks llama verifyOwnership (§3.7.1).
 */

'use strict';

// ── State del mock de supabase (prefijo "mock" permitido por el hoisting de Jest) ──
const mockSupabaseState = {
    ragConfigs: null,            // fila de rag_configs devuelta por .single()
    dataSourceSingle: null,      // fila de data_sources devuelta por .single()
    existingDataSource: null,    // fila devuelta por .maybeSingle()
    insertResult: null,          // fila devuelta por .insert().select().single()
    calls: [],                   // { table, op, row } registradas
};

jest.mock('../lib/supabase', () => {
    const state = mockSupabaseState;
    const makeChain = (table) => {
        const chain = {
            select: jest.fn(() => chain),
            eq: jest.fn(() => chain),
            single: jest.fn(async () => {
                if (table === 'rag_configs') return { data: state.ragConfigs, error: null };
                if (table === 'data_sources') return { data: state.dataSourceSingle, error: null };
                return { data: null, error: null };
            }),
            maybeSingle: jest.fn(async () => {
                if (table === 'data_sources') return { data: state.existingDataSource, error: null };
                return { data: null, error: null };
            }),
            insert: jest.fn((row) => {
                state.calls.push({ table, op: 'insert', row });
                return {
                    select: jest.fn(() => ({
                        single: jest.fn(async () => ({ data: state.insertResult, error: null })),
                    })),
                };
            }),
            update: jest.fn((row) => {
                state.calls.push({ table, op: 'update', row });
                return chain;
            }),
            delete: jest.fn(() => chain),
        };
        return chain;
    };
    return {
        from: jest.fn((table) => makeChain(table)),
    };
});

// Mock del driver a nivel de librería: Neo4jHelper usa referencias internas a
// verifyConnection/createConnection, así que el único punto de inyección limpio
// para capturar el Cypher REAL emitido es neo4j-driver (session.run).
const mockDriverState = {};
jest.mock('neo4j-driver', () => {
    const makeSession = () => ({
        run: jest.fn().mockResolvedValue({ records: [] }),
        close: jest.fn().mockResolvedValue(),
    });
    const driver = {
        session: jest.fn(),
        verifyConnectivity: jest.fn().mockResolvedValue(true),
        close: jest.fn().mockResolvedValue(),
    };
    driver.session.mockImplementation(() => driver._session || (driver._session = makeSession()));
    const factory = jest.fn(() => driver);
    return {
        driver: factory,
        auth: { basic: jest.fn(() => ({})) },
        session: { READ: 'READ' },
        int: (x) => x,
        __reset: () => {
            driver._session = makeSession();
            driver.session.mockClear();
            driver.verifyConnectivity.mockClear();
        },
        __getSession: () => driver._session,
    };
});

jest.mock('../lib/crypto', () => ({
    decrypt: jest.fn().mockReturnValue('decrypted-password'),
    encrypt: jest.fn().mockReturnValue('enc:enc:enc'),
}));

// Espiar writeToNeo4j/writeToPinecone para capturar el payload del path Edge.
jest.mock('../services/ingestion/Neo4jWriter', () => ({
    writeToNeo4j: jest.fn().mockResolvedValue(),
}));
jest.mock('../services/ingestion/PineconeWriter', () => ({
    writeToPinecone: jest.fn().mockResolvedValue(),
}));

// IngestionPipelineService: se mockea solo ingestEdgeChunks para el test del controller;
// los tests del path Edge re-implementan la función real vía requireActual.
jest.mock('../services/IngestionPipelineService', () => {
    const actual = jest.requireActual('../services/IngestionPipelineService');
    return { ...actual, ingestEdgeChunks: jest.fn() };
});

const mockVerifyOwnership = jest.fn();
jest.mock('../repositories/RagNodeRepository', () => ({
    verifyOwnership: mockVerifyOwnership,
    findByIdForInference: jest.fn(async (id) => ({ id, db_engine: 'Neo4j', storage_tier: 'byodb' })),
}));

const { writeToNeo4j } = require('../services/ingestion/Neo4jWriter');
const { writeToPinecone } = require('../services/ingestion/PineconeWriter');
const { ingestEdgeChunks: ingestEdgeChunksSpy } = require('../services/IngestionPipelineService');
const neo4jDriver = require('neo4j-driver');

describe('Aislamiento multi-tenant Neo4j — contrato de Cypher (§3)', () => {
    let mockSession;

    beforeEach(() => {
        jest.clearAllMocks();
        neo4jDriver.__reset();
        mockSession = neo4jDriver.__getSession();
        mockSupabaseState.ragConfigs = null;
        mockSupabaseState.dataSourceSingle = null;
        mockSupabaseState.existingDataSource = null;
        mockSupabaseState.insertResult = null;
        mockSupabaseState.calls = [];
        writeToNeo4j.mockClear();
        writeToPinecone.mockClear();
    });

    const runQueries = () => mockSession.run.mock.calls.map(c => c[0]);
    const runParams = () => mockSession.run.mock.calls.map(c => c[1]);

    // ── §3.1 Neo4jHelper._doBulkInsert ────────────────────────────────────────

    describe('Neo4jHelper._doBulkInsert (§3.1)', () => {
        it('debe incluir rag_id en la clave de MERGE de :Fuente y :Dato y en el MATCH de CHUNK_N', async () => {
            const Neo4jHelper = require('../services/Neo4jHelper');
            const payload = {
                source: { sourceId: 'src-uuid-1', name: 'Fuente A', description: 'Desc' },
                chunks: [{
                    chunkId: 'src-uuid-1_chunk_0',
                    content: 'hola',
                    embedding: [0.1, 0.2],
                    voi: 0.5,
                    concepts: [],
                    relations: [],
                }],
            };

            await Neo4jHelper.bulkInsertKnowledge(
                { uri: 'neo4j+s://abc.databases.neo4j.io', user: 'neo4j', password: 'p' },
                payload,
                'rag-A'
            );

            const queries = runQueries();
            const allParams = runParams();

            // Clave de MERGE de :Fuente incluye rag_id (sin SET f.rag_id redundante)
            expect(queries.some(q => q.includes('MERGE (f:Fuente {source_id: $sourceId, rag_id: $ragId})'))).toBe(true);
            expect(queries.some(q => q.includes('SET f.rag_id = $ragId'))).toBe(false);

            // Clave de MERGE de :Dato incluye rag_id (sin SET d.rag_id redundante)
            expect(queries.some(q => q.includes('MERGE (d:Dato {chunk_id: chunk.chunkId, rag_id: $ragId})'))).toBe(true);
            expect(queries.some(q => q.includes('SET d.rag_id = $ragId'))).toBe(false);

            // MATCH de CHUNK_N scoped por (source_id, rag_id)
            expect(queries.some(q => q.includes('MATCH (f:Fuente {source_id: $sourceId, rag_id: $ragId})'))).toBe(true);

            // Parámetros: ragId y sourceId siempre presentes como parámetros
            const bulkParams = allParams.find(p => p && p.ragId === 'rag-A' && p.sourceId === 'src-uuid-1');
            expect(bulkParams).toBeDefined();
        });
    });

    // ── §3.2 Neo4jSqlWriter.insertSqlRecords ──────────────────────────────────

    describe('Neo4jSqlWriter.insertSqlRecords (§3.2)', () => {
        it('debe keyear la :Fuente por (source_id, rag_id) y nunca por chunk_id', async () => {
            const { insertSqlRecords } = require('../services/vector-stores/Neo4jSqlWriter');

            await insertSqlRecords(
                { uri: 'neo4j+s://abc.databases.neo4j.io', user: 'neo4j', password: 'p' },
                'rag-A',
                'Fuente SQL',
                [{ chunkId: 'c1', content: 'x', tableName: 't', rowData: {}, embedding: [1] }],
                'sql-src-id'
            );

            const queries = runQueries();

            expect(queries.some(q => q.includes('MERGE (f:Fuente {source_id: $deterministicSourceId, rag_id: $ragId})'))).toBe(true);
            // Ninguna query matchea la :Fuente por chunk_id
            expect(queries.some(q => q.includes('Fuente {chunk_id: $deterministicSourceId'))).toBe(false);
            expect(queries.some(q => q.includes('MERGE (f:Fuente {chunk_id:'))).toBe(false);
            expect(queries.some(q => q.includes('MATCH (f:Fuente {chunk_id:'))).toBe(false);
            // Las 3 referencias a la Fuente (merge, limpieza, CREATE CHUNK_N) usan source_id
            const refCount = queries.reduce((acc, q) => acc + (q.includes('{source_id: $deterministicSourceId, rag_id: $ragId}') ? 1 : 0), 0);
            expect(refCount).toBe(3);
        });
    });

    // ── §3.8 SourceManagerService.deleteSource ────────────────────────────────

    describe('SourceManagerService.deleteSource (§3.8)', () => {
        it('debe borrar scoped por rag_id sin matching por nombre y sin parámetro sourceName', async () => {
            mockSupabaseState.dataSourceSingle = {
                id: 'ds-1',
                rag_id: 'rag-A',
                source_id: 'edge_src_123',
                name: 'Fuente compartida',
            };
            // getRagNeo4jConfig (criterio canónico): credenciales Neo4j presentes
            mockSupabaseState.ragConfigs = {
                neo4j_uri: 'neo4j+s://abc.databases.neo4j.io',
                neo4j_user: 'neo4j',
                neo4j_password_enc: 'iv:tag:ct',
                pinecone_api_key_enc: null,
                pinecone_index_host: null,
            };

            const { deleteSource } = require('../services/SourceManagerService');
            await deleteSource('rag-A', 'ds-1', 'user-1');

            const queries = runQueries();
            const params = runParams();

            expect(queries.some(q => q.includes('MATCH (f:Fuente {rag_id: $ragId})'))).toBe(true);
            expect(queries.some(q => q.includes('WHERE f.source_id = $sourceId OR f.chunk_id = $sourceId'))).toBe(true);
            // Sin matching por nombre: vector destructivo cross-rag eliminado
            expect(queries.some(q => q.includes('source_name') || q.includes('nombre') || q.includes('f.name ='))).toBe(false);
            // $sourceName no se pasa como parámetro
            expect(params.some(p => p && p.sourceName)).toBe(false);
            // cleanOrphans posterior (real) ya queda scoped: el lado :Dato del chequeo lleva rag_id
            expect(queries.some(q => q.includes('MATCH (:Dato {rag_id: $ragId})-[:REFIERE_A]->(c)'))).toBe(true);
        });
    });

    // ── §3.3 ConceptMergeService ──────────────────────────────────────────────

    describe('ConceptMergeService.runSemanticMerge (§3.3)', () => {
        it('debe redirigir REFIERE_A con d:Dato scoped por rag_id', async () => {
            mockSupabaseState.ragConfigs = {
                neo4j_uri: 'neo4j+s://abc.databases.neo4j.io',
                neo4j_user: 'neo4j',
                neo4j_password_enc: 'iv:tag:ct',
                advanced: { embeddingModel: { provider: 'gemini', model: 'gemini-embedding-001', apiKey: 'k' } },
                mid_mapping: {},
            };

            const mockRecords = [
                { mid: 'm.qb_001', name: 'Jugador de Baloncesto', embedding: [1, 0, 0] },
                { mid: 'm.qb_002', name: 'Jugador de Básquetbol', embedding: [0.99, 0.1, 0] },
            ];

            mockSession.run
                .mockResolvedValueOnce({
                    records: mockRecords.map(r => ({ get: (key) => r[key] })),
                })
                .mockResolvedValue({ records: [] });

            const ConceptMergeService = require('../services/ConceptMergeService');
            const res = await ConceptMergeService.runSemanticMerge('rag-A', 0.85);
            expect(res.conceptsMerged).toBeGreaterThan(0);

            const queries = runQueries();
            const mergeCall = queries.find(q => q.includes('MERGE (d)-[:REFIERE_A]->(can)'));
            expect(mergeCall).toBeDefined();
            // El lado :Dato de la redirección está scoped por rag_id
            expect(mergeCall).toContain('MATCH (d:Dato {rag_id: $ragId})-[r:REFIERE_A]->');
        });
    });

    // ── §3.7 path Edge: ingestEdgeChunks ──────────────────────────────────────

    describe('IngestionPipelineService.ingestEdgeChunks (§3.7.2/§3.7.3)', () => {
        const realIngestEdgeChunks = jest.requireActual('../services/IngestionPipelineService').ingestEdgeChunks;

        beforeEach(() => {
            ingestEdgeChunksSpy.mockImplementation((ragId, userId, payload) =>
                realIngestEdgeChunks(ragId, userId, payload));
            mockSupabaseState.ragConfigs = {
                neo4j_uri: 'neo4j+s://abc.databases.neo4j.io',
                neo4j_user: 'neo4j',
                neo4j_password_enc: 'iv:tag:ct',
                pinecone_api_key_enc: null,
                pinecone_index_host: null,
            };
            mockSupabaseState.insertResult = { id: 'ds-pk-uuid' };
        });

        it('debe resolver el engine por credenciales, usar neo4jConfig.uri (no url:), database derivada del URI y data_sources.id como source_id', async () => {
            const result = await ingestEdgeChunksSpy('rag-A', 'user-1', {
                sourceId: 'edge_src_client_value',
                fileName: 'edge.txt',
                chunks: [{ content: 'chunk 1', embedding: [0.1, 0.2, 0.3] }],
            });

            // El write fue a Neo4j (engine canónico por credenciales, no por rag_nodes.db_engine)
            expect(writeToNeo4j).toHaveBeenCalled();
            expect(writeToPinecone).not.toHaveBeenCalled();

            const [neo4jConfig, payload, ragIdParam] = writeToNeo4j.mock.calls[0];
            // uri: (no url:) y database derivada del URI (criterio canónico de getRagNeo4jConfig)
            expect(neo4jConfig.uri).toBe('neo4j+s://abc.databases.neo4j.io');
            expect(neo4jConfig.url).toBeUndefined();
            expect(neo4jConfig.database).toBe('abc');
            // password desencriptado vía crypto.decrypt (columna _enc)
            expect(neo4jConfig.password).toBe('decrypted-password');

            // source_id del nodo = data_sources.id (PK), NO el valor del cliente
            expect(payload.source.sourceId).toBe('ds-pk-uuid');
            expect(payload.chunks[0].chunkId).toBe('ds-pk-uuid_chunk_0');
            expect(ragIdParam).toBe('rag-A');

            // El upsert de data_sources (insert con status completed) ocurrió antes del write
            expect(mockSupabaseState.calls.some(c => c.table === 'data_sources' && c.op === 'insert' && c.row.status === 'completed')).toBe(true);

            // El source_id de negocio del cliente se conserva en la fila (campo de negocio)
            const insertCall = mockSupabaseState.calls.find(c => c.table === 'data_sources' && c.op === 'insert');
            expect(insertCall.row.source_id).toBe('edge_src_client_value');

            // Respuesta: sourceId = PK (permite deleteSource por data_sources.id)
            expect(result.sourceId).toBe('ds-pk-uuid');
        });

        it('debe usar un único if/else por engine: con ambas credenciales no escribe dos veces', async () => {
            mockSupabaseState.ragConfigs = {
                neo4j_uri: 'neo4j+s://abc.databases.neo4j.io',
                neo4j_user: 'neo4j',
                neo4j_password_enc: 'iv:tag:ct',
                pinecone_api_key_enc: 'iv:tag:ct', // ambas credenciales presentes
                pinecone_index_host: 'https://host.pinecone.io',
            };

            await ingestEdgeChunksSpy('rag-A', 'user-1', {
                chunks: [{ content: 'x', embedding: [0.1] }],
            });

            // El criterio canónico da prioridad a Pinecone (pinecone_api_key_enc primero)
            expect(writeToPinecone).toHaveBeenCalledTimes(1);
            expect(writeToNeo4j).not.toHaveBeenCalled();
        });

        it('debe compensar marcando data_sources.status=failed si el write al store falla', async () => {
            writeToNeo4j.mockRejectedValueOnce(new Error('neo4j caído'));

            await expect(ingestEdgeChunksSpy('rag-A', 'user-1', {
                chunks: [{ content: 'x', embedding: [0.1] }],
            })).rejects.toThrow('neo4j caído');

            // Compensación: la fila recién creada no queda "completed" apuntando a nada
            const updateCall = mockSupabaseState.calls.find(c => c.table === 'data_sources' && c.op === 'update' && c.row && c.row.status === 'failed');
            expect(updateCall).toBeDefined();
        });
    });

    // ── §3.7.1 RagNodeController.ingestEdgeChunks ─────────────────────────────

    describe('RagNodeController.ingestEdgeChunks (§3.7.1 ownership)', () => {
        it('debe llamar verifyOwnership(id, userId) antes de invocar el servicio', async () => {
            const { ingestEdgeChunks } = require('../controllers/RagNodeController');
            const { control_IngestarFuentes } = require('../controls/control_IngestarFuentes');
            const pipelineSpy = jest.spyOn(control_IngestarFuentes.pipeline, 'executeIngestion')
                .mockResolvedValueOnce({ chunksProcessed: 1 });

            const req = {
                params: { id: 'rag-A' },
                body: { sourceId: 'client-src', chunks: [{ content: 'x', embedding: [0.1] }] },
                user: { sub: 'user-1' },
            };
            const res = { status: jest.fn().mockReturnThis(), json: jest.fn() };
            const next = jest.fn();

            mockSupabaseState.insertResult = { id: 'ds-edge-1' };
            mockVerifyOwnership.mockResolvedValue({ id: 'rag-A', creator_id: 'user-1' });

            await ingestEdgeChunks(req, res, next);

            expect(mockVerifyOwnership).toHaveBeenCalledWith('rag-A', 'user-1');
            expect(pipelineSpy).toHaveBeenCalledWith(expect.objectContaining({
                ragId: 'rag-A',
                userId: 'user-1',
                sourceId: 'client-src',
                fileName: 'edge_ingest.txt',
                chunks: [{ content: 'x', embedding: [0.1] }],
            }));
            expect(res.status).toHaveBeenCalledWith(200);
            pipelineSpy.mockRestore();
        });

        it('debe rechazar con 403/404 si verifyOwnership falla (sin llamar al servicio)', async () => {
            const { ingestEdgeChunks } = require('../controllers/RagNodeController');
            const { control_IngestarFuentes } = require('../controls/control_IngestarFuentes');
            const pipelineSpy = jest.spyOn(control_IngestarFuentes.pipeline, 'executeIngestion');

            const req = {
                params: { id: 'rag-A' },
                body: { chunks: [{ content: 'x', embedding: [0.1] }] },
                user: { sub: 'user-1' },
            };
            const res = { status: jest.fn().mockReturnThis(), json: jest.fn() };
            const next = jest.fn();

            const ownershipErr = new Error('No tienes permisos');
            ownershipErr.statusCode = 403;
            mockVerifyOwnership.mockRejectedValueOnce(ownershipErr);

            await ingestEdgeChunks(req, res, next);

            expect(next).toHaveBeenCalledWith(ownershipErr);
            expect(pipelineSpy).not.toHaveBeenCalled();
            pipelineSpy.mockRestore();
        });
    });
});
