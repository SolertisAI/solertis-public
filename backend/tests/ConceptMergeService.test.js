/**
 * @file ConceptMergeService.test.js
 * @description Pruebas unitarias para el servicio de fusión semántica ConceptMergeService.
 */

'use strict';

const ConceptMergeService = require('../services/ConceptMergeService');
const Neo4jHelper = require('../services/Neo4jHelper');
const supabase = require('../lib/supabase');

jest.mock('../services/Neo4jHelper', () => ({
    createConnection: jest.fn(),
    runQuery: jest.fn(),
    closeConnection: jest.fn(),
    getDbName: jest.fn().mockReturnValue('neo4j'),
}));
jest.mock('../lib/crypto', () => ({
    decrypt: jest.fn().mockReturnValue('decrypted-password')
}));

jest.mock('../lib/supabase', () => {
    const mock = {
        from: jest.fn((table) => {
            const chain = {
                _table: table,
                _fields: '',
                select: jest.fn((fields) => {
                    chain._fields = fields || '';
                    return chain;
                }),
                update: jest.fn(() => chain),
                eq: jest.fn(() => chain),
                single: jest.fn(() => {
                    if (chain._table === 'rag_nodes') {
                        return Promise.resolve({
                            data: { db_engine: 'Neo4j', storage_tier: 'byodb' },
                            error: null,
                        });
                    }
                    if (chain._fields.includes('mid_mapping')) {
                        return Promise.resolve({
                            data: { mid_mapping: {} },
                            error: null,
                        });
                    }
                    return Promise.resolve({
                        data: {
                            neo4j_uri: 'neo4j://localhost',
                            neo4j_user: 'neo4j',
                            neo4j_password_enc: 'dummy_hash:dummy_iv',
                            advanced: {
                                embeddingModel: {
                                    provider: 'gemini',
                                    model: 'gemini-embedding-001',
                                    apiKey: 'dummy-key',
                                },
                            },
                        },
                        error: null,
                    });
                }),
            };
            return chain;
        }),
    };
    return mock;
});

describe('ConceptMergeService', () => {
    let mockSession;
    let mockDriver;

    beforeEach(() => {
        jest.clearAllMocks();
        mockSession = {
            run: jest.fn(),
            close: jest.fn().mockResolvedValue()
        };
        mockDriver = {
            session: jest.fn().mockReturnValue(mockSession),
            close: jest.fn().mockResolvedValue()
        };
        Neo4jHelper.createConnection.mockReturnValue({ driver: mockDriver, session: mockSession });
    });

    it('debe abortar la fusión si hay menos de 2 conceptos en Neo4j', async () => {
        mockSession.run.mockResolvedValueOnce({
            records: [
                {
                    get: (key) => {
                        const data = { mid: 'm.qb_001', name: 'Concepto Único', embedding: [0.1, 0.2] };
                        return data[key];
                    }
                }
            ]
        });

        const res = await ConceptMergeService.runSemanticMerge('test-rag-id', 0.85);
        expect(res.conceptsMerged).toBe(0);
        expect(res.totalClusters).toBe(0);
    });

    it('debe detectar similitud semántica y ejecutar consultas de fusión Cypher', async () => {
        // Concepto 1 y Concepto 2 son muy similares (mismo vector de prueba)
        // Concepto 3 es diferente
        const mockRecords = [
            { mid: 'm.qb_001', name: 'Jugador de Baloncesto', embedding: [1, 0, 0] },
            { mid: 'm.qb_002', name: 'Jugador de Básquetbol', embedding: [0.99, 0.1, 0] }, // similitud ~0.99
            { mid: 'm.qb_003', name: 'Pelota de Básquet', embedding: [0.1, 0, 0.99] }      // similitud baja
        ];

        mockSession.run
            .mockResolvedValueOnce({
                records: mockRecords.map(r => ({
                    get: (key) => r[key]
                }))
            })
            // Simular respuestas de búsqueda de relaciones
            .mockResolvedValue({
                records: []
            });

        const res = await ConceptMergeService.runSemanticMerge('test-rag-id', 0.85);
        
        // Debe haber agrupado Jugador de Baloncesto y Jugador de Básquetbol (1 cluster)
        expect(res.totalClusters).toBe(1);
        expect(res.conceptsMerged).toBe(1); // m.qb_002 se fusiona en m.qb_001

        // Verificar que se corrió la consulta de redirección de datos de Neo4j
        const runCalls = mockSession.run.mock.calls;
        const mergeCall = runCalls.find(c => c[0].includes('MERGE (d)-[:REFIERE_A]->(can)'));
        expect(mergeCall).toBeDefined();
        expect(mergeCall[1].dupMid).toBe('m.qb_002');
        expect(mergeCall[1].canMid).toBe('m.qb_001');

        // Contrato §3.3 (aislamiento multi-tenant): el lado :Dato de la
        // redirección está scoped por rag_id, para no redirigir aristas de otro RAG.
        expect(mergeCall[0]).toContain('MATCH (d:Dato {rag_id: $ragId})-[r:REFIERE_A]->');
    });
});
