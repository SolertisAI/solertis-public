'use strict';

const pineconeHelper = require('../services/vector-stores/PineconeHelper');
const { writeToPinecone } = require('../services/ingestion/PineconeWriter');
const IngestionPipelineService = require('../services/IngestionPipelineService');

// Mock Pinecone SDK
jest.mock('@pinecone-database/pinecone', () => {
    const mockUpsert = jest.fn().mockResolvedValue({});
    const mockQuery = jest.fn().mockResolvedValue({
        matches: [
            {
                id: 'contrib_usr123_chunk_0',
                score: 0.92,
                metadata: {
                    content: 'Texto de prueba de contribución RLHF',
                    contributor_id: 'usr123',
                    contributor_name: 'UsuarioPrueba',
                    contribution_id: 'contrib_789',
                    source_id: 'contrib_usr123_1000',
                    frequency_level: 1,
                },
            },
        ],
    });

    return {
        Pinecone: jest.fn().mockImplementation(() => ({
            index: jest.fn().mockReturnValue({
                namespace: jest.fn().mockReturnValue({
                    upsert: mockUpsert,
                    query: mockQuery,
                }),
            }),
        })),
    };
});

// Mock Supabase lib
jest.mock('../lib/supabase', () => ({
    from: jest.fn().mockReturnValue({
        select: jest.fn().mockReturnThis(),
        eq: jest.fn().mockReturnThis(),
        single: jest.fn().mockResolvedValue({ data: { mid_mapping: {} }, error: null }),
        update: jest.fn().mockResolvedValue({ error: null }),
    }),
}));

// Mock Embedder
jest.mock('../services/ingestion/Embedder', () => ({
    embedText: jest.fn().mockResolvedValue(new Array(384).fill(0.1)),
    resolveEmbeddingConfig: jest.fn().mockResolvedValue({ provider: 'gemini' }),
}));

// Mock Extractor
jest.mock('../services/ingestion/Extractor', () => ({
    resolveIngestionConfig: jest.fn().mockResolvedValue({}),
    extractWithARoG: jest.fn().mockResolvedValue({ mapping: {}, entities: [], relations: [] }),
}));

describe('Trazabilidad de Contribuciones en Pinecone', () => {
    beforeEach(() => {
        jest.clearAllMocks();
    });

    test('PineconeWriter adjunta metadatos de atribución del contribuidor', async () => {
        const credentials = { apiKey: 'test-api-key', indexHost: 'solertis-test-host' };
        const ragId = 'rag_test_123';
        const payload = {
            source: {
                sourceId: 'contrib_user_456_9999',
                name: 'Contribución: UsuarioPrueba',
                contributorId: 'user_456',
                contributorName: 'UsuarioPrueba',
                contributionId: 'contrib_abc',
            },
            chunks: [
                {
                    chunkId: 'contrib_user_456_9999_chunk_0',
                    content: 'Contenido de la respuesta evaluada',
                    embedding: [0.1, 0.2, 0.3],
                    voi: 0.8,
                    contributorId: 'user_456',
                    contributorName: 'UsuarioPrueba',
                    contributionId: 'contrib_abc',
                },
            ],
        };

        const upsertSpy = jest.spyOn(pineconeHelper, 'upsertVectors').mockResolvedValue();

        await writeToPinecone(credentials, payload, ragId);

        expect(upsertSpy).toHaveBeenCalledTimes(1);
        const [creds, namespace, vectors] = upsertSpy.mock.calls[0];
        expect(namespace).toBe(ragId);
        expect(vectors).toHaveLength(1);
        expect(vectors[0].metadata).toMatchObject({
            contributor_id: 'user_456',
            contributor_name: 'UsuarioPrueba',
            contribution_id: 'contrib_abc',
            source_id: 'contrib_user_456_9999',
        });

        upsertSpy.mockRestore();
    });

    test('PineconeHelper.retrieveContext extrae y retorna la lista de contributors', async () => {
        const credentials = { apiKey: 'test-api-key', indexHost: 'solertis-test-host' };
        const embedding = new Array(384).fill(0.1);
        const ragId = 'rag_test_123';

        const result = await pineconeHelper.retrieveContext(credentials, embedding, ragId, 5);

        expect(result).toHaveProperty('contexts');
        expect(result).toHaveProperty('nodeIds');
        expect(result).toHaveProperty('contributors');
        expect(result.contributors).toHaveLength(1);
        expect(result.contributors[0]).toEqual({
            nodeId: 'contrib_usr123_chunk_0',
            contributorId: 'usr123',
            contributorName: 'UsuarioPrueba',
            contributionId: 'contrib_789',
            sourceId: 'contrib_usr123_1000',
            score: 0.92,
        });
    });

    test('IngestionPipelineService.ingestContribution enruta a Pinecone cuando dbEngine === Pinecone', async () => {
        const upsertSpy = jest.spyOn(pineconeHelper, 'upsertVectors').mockResolvedValue();

        const config = {
            ragId: 'rag_pinecone_99',
            contributorId: 'usr_777',
            contributorName: 'Alice',
            contributionId: 'contrib_333',
            content: 'Información aportada para Pinecone',
            dbEngine: 'Pinecone',
            pineconeCreds: { apiKey: 'fake-key', indexHost: 'fake-host' },
        };

        const result = await IngestionPipelineService.ingestContribution(config);

        expect(result).toHaveProperty('sourceId');
        expect(upsertSpy).toHaveBeenCalledTimes(1);
        const [, namespace, vectors] = upsertSpy.mock.calls[0];
        expect(namespace).toBe('rag_pinecone_99');
        expect(vectors[0].metadata).toMatchObject({
            contributor_id: 'usr_777',
            contributor_name: 'Alice',
            contribution_id: 'contrib_333',
        });

        upsertSpy.mockRestore();
    });
});
