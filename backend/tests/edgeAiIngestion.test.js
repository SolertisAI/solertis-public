'use strict';

const LLMHelper = require('../services/LLMHelper');
const IngestionPipelineService = require('../services/IngestionPipelineService');

describe('Edge AI Embeddings & Ingestion', () => {
    describe('LLMHelper edge-ai provider', () => {
        it('debe devolver vectores de 384 dimensiones para edge-multilingual-e5-small en test mode', async () => {
            const vec = await LLMHelper.getEmbedding('Texto de prueba', {
                provider: 'edge-ai',
                model: 'edge-multilingual-e5-small',
            });
            expect(Array.isArray(vec)).toBe(true);
            expect(vec).toHaveLength(384);
        });

        it('debe devolver vectores de 768 dimensiones para edge-nomic-embed-text-v1.5 en test mode', async () => {
            const vec = await LLMHelper.getEmbedding('Texto de prueba nomic', {
                provider: 'edge-ai',
                model: 'edge-nomic-embed-text-v1.5',
            });
            expect(Array.isArray(vec)).toBe(true);
            expect(vec).toHaveLength(768);
        });

        it('debe lanzar error cuando el modelo es invalido en test mode', async () => {
            await expect(LLMHelper.getEmbedding('Texto error', {
                provider: 'edge-ai',
                model: 'error-model',
            })).rejects.toThrow('Error en el modelo de embeddings');
        });
    });

    describe('IngestionPipelineService.ingestEdgeChunks', () => {
        it('debe rechazar payload si chunks no es un arreglo válido', async () => {
            await expect(
                IngestionPipelineService.ingestEdgeChunks('rag-123', 'user-456', { chunks: [] })
            ).rejects.toThrow('No se proporcionaron chunks para la ingesta Edge AI.');
        });

        it('debe rechazar chunks con vectores nulos o vacíos', async () => {
            await expect(
                IngestionPipelineService.ingestEdgeChunks('rag-123', 'user-456', {
                    chunks: [{ content: 'hola', embedding: [] }]
                })
            ).rejects.toThrow('Vector de embedding inválido o vacío');
        });
    });

    describe('ValidationService edge-ai API Key support', () => {
        it('debe validar exitosamente un formulario con modelo edge-ai sin API Key', () => {
            const validationService = require('../services/validationService');
            const form = {
                name: 'Nodo Test Edge',
                shortDescription: 'Descripción test',
                tags: ['ai'],
                benchmarks: [{ question: '¿Q?', idealAnswer: 'A' }],
                dbEngine: 'Pinecone',
                pineconeApiKey: 'pk-test',
                pineconeIndexHost: 'https://test.pinecone.io',
                inferenceModel: { provider: 'deepseek', model: 'deepseek-chat', apiKey: 'sk-test' },
                ingestionModel: { provider: 'deepseek', model: 'deepseek-chat', apiKey: 'sk-test' },
                embeddingModel: { provider: 'edge-ai', model: 'edge-multilingual-e5-small', apiKey: '' },
                judgeModel: { provider: 'gemini', modelName: 'gemini-2.0-flash', apiKey: 'sk-test' }
            };
            const errors = validationService.validateCreateRagForm(form);
            expect(errors).toHaveLength(0);
        });
    });

    describe('RagInferenceService preComputedEmbedding support', () => {
        it('debe aceptar preComputedEmbedding en retrieveRagContext', async () => {
            const RagInferenceService = require('../services/RagInferenceService');
            const dummyVector = new Array(384).fill(0.1);
            const res = await RagInferenceService.retrieveRagContext(
                { id: 'rag-1', db_engine: 'Pinecone' },
                { embedding_model: 'edge-multilingual-e5-small' },
                'test query',
                'edge-ai',
                'edge-multilingual-e5-small',
                'dummy-key',
                { preComputedEmbedding: dummyVector }
            );
            expect(Array.isArray(res)).toBe(true);
            expect(res.length).toBeGreaterThan(0);
        });
    });
});
