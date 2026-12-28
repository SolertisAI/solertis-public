'use strict';

/**
 * @file embeddingConfigResolver.test.js
 * @description Pruebas unitarias para Fase 2 y Fase 3 (estándar único de embeddings edge-ai):
 *  - modelRegistry aliases (Xenova/*, nomic-ai/*), getModelDimensions(), isEdgeAiModel(), isModelAvailable()
 *  - LLMHelper test stub con dimensiones dinámicas (384d y 768d para aliases de Nomic)
 *  - RAGInfrastructureFactory.resolveInfrastructureMetadata() (fix bug 1-arg getModelConfig)
 *  - EmbeddingConfigResolver.resolveEmbeddingSpec()
 *  - validationService acepta Xenova/multilingual-e5-small sin API key
 *  - McpRagCommands (search_context y run_cypher) sobre byodb / render_community + edge-ai
 */

const registry = require('../config/modelRegistry');
const LLMHelper = require('../services/LLMHelper');
const { RAGInfrastructureFactory } = require('../services/rag/RAGInfrastructureFactory');
const { resolveEmbeddingSpec } = require('../services/rag/EmbeddingConfigResolver');
const validationService = require('../services/validationService');
const { SearchContextCommand, RunCypherCommand } = require('../services/mcp/McpRagCommands');

describe('ModelRegistry Aliases & EmbeddingConfigResolver (Fase 2)', () => {
  test('findProviderByModel, getModelConfig, isModelAvailable y getModelDimensions soportan aliases Xenova/* y nomic-ai/*', () => {
    expect(registry.findProviderByModel('Xenova/multilingual-e5-small')).toBe('edge-ai');
    expect(registry.findProviderByModel('nomic-ai/nomic-embed-text-v1.5')).toBe('edge-ai');
    expect(registry.getModelDimensions('Xenova/multilingual-e5-small')).toBe(384);
    expect(registry.getModelDimensions('nomic-ai/nomic-embed-text-v1.5')).toBe(768);
    expect(registry.getModelDimensions('edge-nomic-embed-text-v1.5')).toBe(768);
    expect(registry.isModelAvailable('edge-ai', 'Xenova/multilingual-e5-small')).toBe(true);
    // Fase 1.1: los modelos edge de 768d quedan retirados (modelo único 384d).
    expect(registry.isModelAvailable('edge-ai', 'nomic-ai/nomic-embed-text-v1.5')).toBe(false);
    expect(registry.isEdgeAiModel('Xenova/multilingual-e5-small')).toBe(true);
    expect(registry.isEdgeAiModel('gemini-embedding-001', 'gemini')).toBe(false);
  });

  test('LLMHelper.getEmbedding en modo test retorna 768d para aliases de Nomic y 384d para E5', async () => {
    const vNomic = await LLMHelper.getEmbedding('hola', { provider: 'edge-ai', model: 'nomic-ai/nomic-embed-text-v1.5' });
    const vE5 = await LLMHelper.getEmbedding('hola', { provider: 'edge-ai', model: 'Xenova/multilingual-e5-small' });
    expect(vNomic).toHaveLength(768);
    expect(vE5).toHaveLength(384);
  });

  test('RAGInfrastructureFactory.resolveInfrastructureMetadata resuelve dimensiones vía getModelDimensions', () => {
    const factory = new RAGInfrastructureFactory();
    const meta384 = factory.resolveInfrastructureMetadata({ embeddingModel: { model: 'Xenova/multilingual-e5-small' } });
    const meta768 = factory.resolveInfrastructureMetadata({ embeddingModel: { model: 'nomic-ai/nomic-embed-text-v1.5' } });
    expect(meta384.embedding_dimension).toBe(384);
    expect(meta768.embedding_dimension).toBe(768);
  });

  test('resolveEmbeddingSpec resuelve edge-ai sin API key incluso si falta advanced.embeddingModel.provider', () => {
    const spec = resolveEmbeddingSpec(
      { embedding_model: 'Xenova/multilingual-e5-small', advanced: {} },
      { id: 'inteligencia-militar', dimensions: 384 }
    );
    expect(spec).toEqual({
      provider: 'edge-ai',
      registryProvider: 'edge-ai',
      model: 'Xenova/multilingual-e5-small',
      apiKey: '',
      dimensions: 384,
      isLocal: true,
    });
  });

  test('validationService.validateCreateRagForm acepta Xenova/multilingual-e5-small sin API key de embeddings', () => {
    const errors = validationService.validateCreateRagForm({
      title: 'RAG Test Edge AI',
      shortDescription: 'Descripción corta válida',
      category: 'research',
      storageTier: 'render_community',
      dbEngine: 'Neo4j',
      inferenceModel: { provider: 'deepseek', model: 'deepseek-chat', apiKey: 'sk-test-123' },
      ingestionModel: { provider: 'deepseek', model: 'deepseek-chat', apiKey: 'sk-test-123' },
      embeddingModel: { model: 'Xenova/multilingual-e5-small', apiKey: '' },
      judgeModel: { provider: 'deepseek', modelName: 'deepseek-chat', apiKey: 'sk-test-123' },
    });
    const embKeyErr = (errors || []).find((e) => e.includes('API Key del modelo de embeddings'));
    expect(embKeyErr).toBeUndefined();
  });

  test('CU12: SearchContextCommand y RunCypherCommand resuelven byodb + edge-ai vía RagExecutionContext.load', async () => {
    const rag = {
      id: 'inteligencia-militar',
      slug: 'inteligencia-militar',
      db_engine: 'Neo4j',
      storage_tier: 'byodb',
      top_k: 6,
    };
    const config = {
      rag_id: 'inteligencia-militar',
      embedding_model: 'Xenova/multilingual-e5-small',
      neo4j_uri: 'neo4j+s://aura.databases.neo4j.io',
      neo4j_password_enc: 'enc-pass',
      advanced: {
        cypherRetrievalEnabled: true,
        embeddingModel: { provider: 'edge-ai', model: 'Xenova/multilingual-e5-small', api_key_enc: null },
      },
    };
    const buildCredentialsMock = jest.fn().mockReturnValue({
      uri: 'neo4j+s://aura.databases.neo4j.io',
      user: 'neo4j',
      password: 'secret',
      targetDb: 'byodb',
    });
    const llmHelperMock = { getEmbedding: jest.fn().mockResolvedValue(Array(384).fill(0.01)) };
    const storeMock = {
      verifyConnection: jest.fn().mockResolvedValue(true),
      retrieveContext: jest.fn().mockResolvedValue({ contexts: ['ctx-1'], nodeIds: ['n1'] }),
    };
    const cypherProxyMock = { executeSafeCypher: jest.fn().mockResolvedValue({ rows: [{ ok: 1 }] }) };

    const sharedDeps = {
      ragNodeRepository: { findByIdForInference: jest.fn().mockResolvedValue(rag) },
      ragConfigRepository: { findByRagId: jest.fn().mockResolvedValue(config) },
      buildCredentials: buildCredentialsMock,
      llmHelper: llmHelperMock,
      getVectorStore: jest.fn().mockReturnValue(storeMock),
      cypherProxy: cypherProxyMock,
    };

    const searchCmd = new SearchContextCommand(sharedDeps);
    const searchRes = await searchCmd.execute({ query: '¿Qué es ACH?' }, { ragId: 'inteligencia-militar', callerUserId: 'u1' });
    expect(llmHelperMock.getEmbedding).toHaveBeenCalledWith('¿Qué es ACH?', {
      provider: 'edge-ai',
      model: 'Xenova/multilingual-e5-small',
      apiKey: '',
      role: 'query',
      priority: 'query',
    });
    expect(buildCredentialsMock).toHaveBeenCalledWith('Neo4j', config, rag);
    expect(searchRes.count).toBe(1);

    const cypherCmd = new RunCypherCommand(sharedDeps);
    const cypherRes = await cypherCmd.execute(
      { query: 'MATCH (d:Dato {rag_id: $ragId}) RETURN count(d)' },
      { ragId: 'inteligencia-militar', callerUserId: 'u1' }
    );
    expect(buildCredentialsMock).toHaveBeenCalledWith('Neo4j', config, rag);
    expect(cypherRes.rows).toEqual([{ ok: 1 }]);
  });

  test('CU08/CU11: CypherRetrievalStrategy hace fallback a VectorRetrievalStrategy cuando Cypher devuelve 0 resultados', async () => {
    const { CypherRetrievalStrategy } = require('../services/chat/RetrievalStrategies');
    const fallbackMock = {
      retrieve: jest.fn().mockResolvedValue([{ id: 'vec-1', text: 'ctx vectorial', content: 'ctx vectorial' }]),
    };
    const cypherGenMock = {
      retrieveCypherContext: jest.fn().mockResolvedValue({ contexts: [], nodeIds: [] }),
    };
    const buildCredsMock = jest.fn().mockReturnValue({ uri: 'neo4j+s://aura', targetDb: 'byodb' });

    const strat = new CypherRetrievalStrategy(fallbackMock, {
      buildCredentials: buildCredsMock,
      cypherGenerator: cypherGenMock,
    });
    const rag = { id: 'inteligencia-militar', db_engine: 'Neo4j', storage_tier: 'byodb', top_k: 6 };
    const config = { rag_id: 'inteligencia-militar', embedding_model: 'Xenova/multilingual-e5-small', advanced: {} };

    const res = await strat.retrieve(rag, config, '¿Fecha de AR 15-6?', { provider: 'deepseek', model: 'deepseek-chat', apiKey: 'k' }, { forceRealRetrieval: true });
    expect(cypherGenMock.retrieveCypherContext).toHaveBeenCalledTimes(1);
    expect(fallbackMock.retrieve).toHaveBeenCalledTimes(1);
    expect(res).toEqual([{ id: 'vec-1', text: 'ctx vectorial', content: 'ctx vectorial' }]);
  });

  test('CU06: SignalRepository.createBatch hace fallback idempotente en 42P10 ignorando duplicados 23505', async () => {
    const SignalRepository = require('../repositories/SignalRepository');
    const origSupabase = SignalRepository.supabase;
    let insertIdx = 0;
    SignalRepository.supabase = {
      from: jest.fn(() => ({
        upsert: jest.fn(() => ({
          select: jest.fn().mockResolvedValue({ data: null, error: { code: '42P10', message: 'no unique constraint' } }),
        })),
        insert: jest.fn(() => ({
          select: jest.fn(() => ({
            maybeSingle: jest.fn(() => {
              insertIdx++;
              if (insertIdx === 1) return Promise.resolve({ data: { id: 'sig-1' }, error: null });
              return Promise.resolve({ data: null, error: { code: '23505', message: 'duplicate key' } });
            }),
          })),
        })),
      })),
    };
    try {
      const res = await SignalRepository.createBatch([
        { observation_id: 'o1', item_type: 'dato', item_id: 'd1', signal_key: 's1' },
        { observation_id: 'o1', item_type: 'dato', item_id: 'd1', signal_key: 's1' },
      ]);
      expect(res).toEqual([{ id: 'sig-1' }]);
    } finally {
      SignalRepository.supabase = origSupabase;
    }
  });
});
