'use strict';

/**
 * P1.1 — F2 novelty gate (A2).
 * Verifica que `CaptureFunnelService._isNovel` descarta reformulaciones contra el
 * índice vectorial `dato_embeddings` y es fail-open ante errores/otros engines.
 */

jest.mock('../lib/supabase', () => ({ from: jest.fn(), rpc: jest.fn() }));
jest.mock('../services/LLMHelper', () => ({ getEmbedding: jest.fn() }));
jest.mock('../services/Neo4jHelper', () => ({ vectorSearch: jest.fn() }));
jest.mock('../services/ragCredentials', () => ({ buildCredentials: jest.fn(() => ({})) }));
jest.mock('../lib/modelCrypto', () => ({ decryptModelApiKey: jest.fn(() => ({ apiKey: 'k' })) }));
jest.mock('../config/modelRegistry', () => ({
    findProviderByModel: jest.fn(() => 'gemini'),
    getInternalProvider: jest.fn(() => 'gemini'),
}));

const LLMHelper = require('../services/LLMHelper');
const Neo4jHelper = require('../services/Neo4jHelper');
const CaptureFunnelService = require('../services/CaptureFunnelService');

const NEO4J_RAG = { db_engine: 'Neo4j', top_k: 5, id: 'rag1' };
const FULL_CONFIG = { advanced: { embeddingModel: { model: 'gemini-embedding-001' } } };

beforeEach(() => {
    jest.clearAllMocks();
    LLMHelper.getEmbedding.mockResolvedValue([0.1, 0.2]);
});

describe('P1.1 — F2 novelty gate (_isNovel)', () => {
    test('no-Neo4j → novedoso (se salta el gate)', async () => {
        const res = await CaptureFunnelService._isNovel({ db_engine: 'Pinecone' }, FULL_CONFIG, 'rag1', 'x', {});
        expect(res).toBe(true);
        expect(LLMHelper.getEmbedding).not.toHaveBeenCalled();
    });

    test('top score >= threshold → NO novedoso (reformulación a descartar)', async () => {
        Neo4jHelper.vectorSearch.mockResolvedValue([{ node: { content: 'x' }, score: 0.95 }]);
        const res = await CaptureFunnelService._isNovel(NEO4J_RAG, FULL_CONFIG, 'rag1', 'x', { noveltySimilarityThreshold: 0.9 });
        expect(res).toBe(false);
    });

    test('top score < threshold → novedoso', async () => {
        Neo4jHelper.vectorSearch.mockResolvedValue([{ node: { content: 'x' }, score: 0.5 }]);
        const res = await CaptureFunnelService._isNovel(NEO4J_RAG, FULL_CONFIG, 'rag1', 'x', { noveltySimilarityThreshold: 0.9 });
        expect(res).toBe(true);
    });

    test('sin resultados previos → novedoso', async () => {
        Neo4jHelper.vectorSearch.mockResolvedValue([]);
        const res = await CaptureFunnelService._isNovel(NEO4J_RAG, FULL_CONFIG, 'rag1', 'x', {});
        expect(res).toBe(true);
    });

    test('usa el default 0.9 cuando no hay threshold en config', async () => {
        Neo4jHelper.vectorSearch.mockResolvedValue([{ node: { content: 'x' }, score: 0.91 }]);
        const res = await CaptureFunnelService._isNovel(NEO4J_RAG, FULL_CONFIG, 'rag1', 'x', {});
        expect(res).toBe(false); // 0.91 >= 0.9 → reformulación
    });

    test('error de embedding → fail-open (novedoso)', async () => {
        LLMHelper.getEmbedding.mockRejectedValue(new Error('boom'));
        const res = await CaptureFunnelService._isNovel(NEO4J_RAG, FULL_CONFIG, 'rag1', 'x', {});
        expect(res).toBe(true);
    });
});
