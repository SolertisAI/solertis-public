'use strict';

/**
 * @file cu05.multitenantEval.test.js
 * @description Pruebas de regresión para CU05 y resolución multi-tenant de credenciales
 * (aura_personal / render_community / byodb) en:
 *  - P1/P2/P4: RagasEvaluationService (prepareEvaluation, evaluateNode, getPreviousMetrics)
 *  - P3: GraphPruningService._resolveStoreCreds
 *  - P8: RagCrudService.getRagNeo4jConfig (contrato de retorno estricto)
 *  - P9: control_IngestarFuentes (no fuga de credenciales en job_queue)
 */

jest.mock('../lib/supabase', () => ({
    from: jest.fn(),
}));

jest.mock('../lib/crypto', () => ({
    decrypt: jest.fn((val) => {
        if (!val) throw new Error('Cannot decrypt empty or null value');
        return `dec:${val}`;
    }),
    encrypt: jest.fn((val) => `enc:${val}`),
}));

jest.mock('../repositories/EvaluationRepository', () => ({
    findModelsByRag: jest.fn(),
    findModelById: jest.fn(),
}));

const supabase = require('../lib/supabase');
const evaluationRepository = require('../repositories/EvaluationRepository');
const RagasEvaluationService = require('../services/RagasEvaluationService');
const GraphPruningService = require('../services/GraphPruningService');
const RagCrudService = require('../services/RagCrudService');
const { ControlIngestarFuentes } = require('../controls/control_IngestarFuentes');

function makeChain(result) {
    const chain = {
        select: jest.fn(() => chain),
        eq: jest.fn(() => chain),
        in: jest.fn(() => chain),
        update: jest.fn(() => chain),
        single: jest.fn().mockResolvedValue(result),
        maybeSingle: jest.fn().mockResolvedValue(result),
    };
    return chain;
}

describe('CU05 & Multi-Tenant Managed Neo4j Credentials (P1–P9)', () => {
    const origEnv = { ...process.env };

    beforeEach(() => {
        jest.clearAllMocks();
        process.env.AURA_PERSONAL_NEO4J_URI = 'neo4j+s://aura-test.databases.neo4j.io';
        process.env.AURA_PERSONAL_NEO4J_USER = 'aura-user';
        process.env.AURA_PERSONAL_NEO4J_PASSWORD = 'aura-secret-password';
        process.env.AURA_PERSONAL_NEO4J_DATABASE = 'aura-test';
    });

    afterAll(() => {
        process.env = origEnv;
    });

    test('P1: prepareEvaluation resuelve credenciales aura_personal cuando neo4j_password_enc es null', async () => {
        supabase.from.mockImplementation((table) => {
            if (table === 'rag_nodes') {
                return makeChain({
                    data: {
                        creator_id: 'user-1',
                        top_k: 6,
                        db_engine: 'Neo4j',
                        storage_tier: 'aura_personal',
                    },
                    error: null,
                });
            }
            if (table === 'rag_configs') {
                return makeChain({
                    data: {
                        rag_id: 'inteligencia-militar',
                        neo4j_uri: null,
                        neo4j_user: null,
                        neo4j_password_enc: null,
                        pinecone_api_key_enc: null,
                        pinecone_index_host: null,
                        advanced: {
                            judgeModel: {
                                provider: 'deepseek',
                                modelName: 'deepseek-chat',
                                api_key_enc: 'judge-enc',
                            },
                            embeddingModel: {
                                provider: 'edge-ai',
                                model: 'Xenova/multilingual-e5-small',
                                api_key_enc: null,
                            },
                        },
                    },
                    error: null,
                });
            }
            return makeChain({ data: null, error: null });
        });

        evaluationRepository.findModelsByRag.mockResolvedValue([
            {
                id: 'model-1',
                provider: 'deepseek',
                model_name: 'deepseek-chat',
                api_key_enc: 'eval-enc',
            },
        ]);

        const { jobs } = await RagasEvaluationService.prepareEvaluation('inteligencia-militar', null);
        expect(jobs).toHaveLength(1);
        expect(jobs[0].neo4jConfig).toMatchObject({
            uri: 'neo4j+s://aura-test.databases.neo4j.io',
            user: 'aura-user',
            password: 'aura-secret-password',
            database: 'aura-test',
            targetDb: 'aura_personal',
        });
        // R4 Zero-Secrets: job.opts NO debe transportar API keys desencriptadas en job_queue
        expect(jobs[0].opts.evaluationModelId).toBe('model-1');
        expect(jobs[0].opts).not.toHaveProperty('judgeKey');
        expect(jobs[0].opts).not.toHaveProperty('inferenceKey');
        expect(jobs[0].opts).not.toHaveProperty('embeddingKey');
    });

    test('P3: GraphPruningService._resolveStoreCreds resuelve credenciales aura_personal con neo4j_password_enc null', async () => {
        supabase.from.mockImplementation((table) => {
            if (table === 'rag_nodes') {
                return makeChain({
                    data: { db_engine: 'Neo4j', storage_tier: 'aura_personal' },
                    error: null,
                });
            }
            if (table === 'rag_configs') {
                return makeChain({
                    data: {
                        rag_id: 'inteligencia-militar',
                        neo4j_uri: null,
                        neo4j_user: null,
                        neo4j_password_enc: null,
                        pinecone_api_key_enc: null,
                        pinecone_index_host: null,
                    },
                    error: null,
                });
            }
            return makeChain({ data: null, error: null });
        });

        const res = await GraphPruningService._resolveStoreCreds('inteligencia-militar');
        expect(res.dbEngine).toBe('Neo4j');
        expect(res.pineconeCreds).toBeNull();
        expect(res.neo4jConfig).toMatchObject({
            uri: 'neo4j+s://aura-test.databases.neo4j.io',
            password: 'aura-secret-password',
            targetDb: 'aura_personal',
        });
    });

    test('P4: getPreviousMetrics retorna null cuando advanced.ragasMetrics contiene flags booleanos', async () => {
        supabase.from.mockReturnValue(
            makeChain({
                data: {
                    advanced: {
                        ragasMetrics: {
                            faithfulness: true,
                            answerRelevance: true,
                            contextPrecision: true,
                            contextRecall: true,
                        },
                    },
                },
                error: null,
            })
        );

        const prev = await RagasEvaluationService.getPreviousMetrics('inteligencia-militar');
        expect(prev).toBeNull();
    });

    test('P4: getPreviousMetrics retorna métricas previas cuando son numéricas válidas', async () => {
        supabase.from.mockReturnValue(
            makeChain({
                data: {
                    advanced: {
                        ragasMetrics: {
                            faithfulness: 0.82,
                            answerRelevance: 0.79,
                            contextPrecision: 0.85,
                            contextRecall: 0.77,
                        },
                    },
                },
                error: null,
            })
        );

        const prev = await RagasEvaluationService.getPreviousMetrics('inteligencia-militar');
        expect(prev).toEqual({
            faithfulness: 0.82,
            answerRelevance: 0.79,
            contextPrecision: 0.85,
            contextRecall: 0.77,
        });
    });

    test('P8: getRagNeo4jConfig preserva contrato estricto { dbEngine, neo4jConfig } en aura_personal', async () => {
        supabase.from.mockImplementation((table) => {
            if (table === 'rag_configs') {
                return makeChain({
                    data: {
                        rag_id: 'inteligencia-militar',
                        neo4j_uri: null,
                        neo4j_user: null,
                        neo4j_password_enc: null,
                        pinecone_api_key_enc: null,
                        pinecone_index_host: null,
                    },
                    error: null,
                });
            }
            if (table === 'rag_nodes') {
                return makeChain({
                    data: { id: 'inteligencia-militar', db_engine: 'Neo4j', storage_tier: 'aura_personal' },
                    error: null,
                });
            }
            return makeChain({ data: null, error: null });
        });

        const res = await RagCrudService.getRagNeo4jConfig('inteligencia-militar');
        expect(res).toEqual({
            dbEngine: 'Neo4j',
            neo4jConfig: expect.objectContaining({
                uri: 'neo4j+s://aura-test.databases.neo4j.io',
                user: 'aura-user',
                password: 'aura-secret-password',
                targetDb: 'aura_personal',
            }),
        });
    });

    test('P9: ControlIngestarFuentes.iniciarIngestaSql no serializa neo4jConfig ni pineconeCreds en job_queue', async () => {
        const mockJq = { enqueue: jest.fn().mockResolvedValue('job-sql-123') };
        const mockRepo = { verifyOwnership: jest.fn().mockResolvedValue(true) };
        const fromImpl = (table) => {
            if (table === 'rag_nodes') {
                return makeChain({
                    data: { id: 'inteligencia-militar', creator_id: 'user-1', db_engine: 'Neo4j' },
                    error: null,
                });
            }
            if (table === 'data_sources') {
                return makeChain({
                    data: { id: 'src-1', type: 'sql_db' },
                    error: null,
                });
            }
            if (table === 'sql_source_configs') {
                return makeChain({
                    data: { id: 'sql-cfg-1', ingestion_status: 'pending' },
                    error: null,
                });
            }
            return makeChain({ data: null, error: null });
        };
        supabase.from.mockImplementation(fromImpl);

        const ctrl = new ControlIngestarFuentes({
            supabase,
            ragNodeRepository: mockRepo,
            jobQueueService: mockJq,
        });
        const resp = await ctrl.iniciarIngestaSql('inteligencia-militar', 'user-1', 'src-1');

        expect(resp.statusCode).toBe(202);
        expect(mockJq.enqueue).toHaveBeenCalledWith('ingest-sql-source', {
            ragId: 'inteligencia-militar',
            sourceId: 'src-1',
            dbEngine: 'Neo4j',
        });
        const payload = mockJq.enqueue.mock.calls[0][1];
        expect(payload).not.toHaveProperty('neo4jConfig');
        expect(payload).not.toHaveProperty('pineconeCreds');
    });
});
