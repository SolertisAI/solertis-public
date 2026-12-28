'use strict';

/**
 * @file ragExecutionContext.test.js
 * @description Pruebas unitarias para RagExecutionContext (Fase 1):
 *  - Fast-path paralelo (1 RTT con Promise.all) para UUID canónico
 *  - Ruta segura de 2 pasos para slugs (p. ej. 'ciberseguridad')
 *  - Inmutabilidad en runtime (Object.isFrozen)
 *  - fromLoaded(rag, config) con 0 queries a Supabase
 */

const { RagExecutionContext, isUuid } = require('../services/rag/RagExecutionContext');

describe('RagExecutionContext (Fase 1 — Contrato Único)', () => {
  const sampleUuid = '11111111-2222-3333-4444-555555555555';

  const makeDeps = (ragData, configData) => ({
    ragNodeRepository: {
      findByIdForInference: jest.fn().mockResolvedValue(ragData),
    },
    ragConfigRepository: {
      findByRagId: jest.fn().mockResolvedValue(configData),
    },
    buildCredentials: jest.fn().mockReturnValue({
      uri: 'neo4j+s://aura.databases.neo4j.io',
      user: 'neo4j',
      password: 'secret',
      database: 'neo4j',
      targetDb: 'byodb',
    }),
  });

  test('isUuid distingue correctamente UUIDs de slugs', () => {
    expect(isUuid(sampleUuid)).toBe(true);
    expect(isUuid('ciberseguridad')).toBe(false);
    expect(isUuid('inteligencia-militar')).toBe(false);
  });

  test('load(uuid) ejecuta fast-path paralelo (1 RTT) con Promise.all y retorna objeto congelado', async () => {
    const rag = { id: sampleUuid, slug: 'mi-rag', db_engine: 'Neo4j', storage_tier: 'render_community', top_k: 6 };
    const config = {
      rag_id: sampleUuid,
      embedding_model: 'Xenova/multilingual-e5-small',
      advanced: { embeddingModel: { provider: 'edge-ai', model: 'Xenova/multilingual-e5-small', dimensions: 384 } },
    };
    const deps = makeDeps(rag, config);

    const ctx = await RagExecutionContext.load(sampleUuid, deps);

    expect(deps.ragNodeRepository.findByIdForInference).toHaveBeenCalledWith(sampleUuid);
    expect(deps.ragConfigRepository.findByRagId).toHaveBeenCalledWith(sampleUuid);
    expect(deps.buildCredentials).toHaveBeenCalledWith('Neo4j', config, rag);
    expect(ctx.ragId).toBe(sampleUuid);
    expect(ctx.storageTier).toBe('render_community');
    expect(ctx.embedding).toMatchObject({
      provider: 'edge-ai',
      model: 'Xenova/multilingual-e5-small',
      apiKey: '',
      dimensions: 384,
      isLocal: true,
    });
    expect(Object.isFrozen(ctx)).toBe(true);
    expect(Object.isFrozen(ctx.embedding)).toBe(true);
    expect(Object.isFrozen(ctx.storeCredentials)).toBe(true);
  });

  test('load(slug) resuelve primero rag por slug y luego consulta rag_configs con rag.id canónico', async () => {
    const callOrder = [];
    const rag = { id: 'rag-canon-id', slug: 'ciberseguridad', db_engine: 'Neo4j', storage_tier: 'byodb', top_k: 6 };
    const config = {
      rag_id: 'rag-canon-id',
      embedding_model: 'Xenova/multilingual-e5-small',
      advanced: {},
    };

    const deps = {
      ragNodeRepository: {
        findByIdForInference: jest.fn(async (arg) => {
          callOrder.push(`node:${arg}`);
          return rag;
        }),
      },
      ragConfigRepository: {
        findByRagId: jest.fn(async (arg) => {
          callOrder.push(`config:${arg}`);
          return config;
        }),
      },
      buildCredentials: jest.fn().mockReturnValue({ uri: 'neo4j+s://aura', targetDb: 'byodb' }),
    };

    const ctx = await RagExecutionContext.load('ciberseguridad', deps);

    expect(callOrder).toEqual(['node:ciberseguridad', 'config:rag-canon-id']);
    expect(ctx.ragId).toBe('rag-canon-id');
    expect(ctx.storageTier).toBe('byodb');
    expect(ctx.embedding.provider).toBe('edge-ai');
  });

  test('fromLoaded(rag, config) es puro (0 queries a BD) e inmutable', () => {
    const rag = { id: 'inteligencia-militar', db_engine: 'Neo4j', storage_tier: 'byodb', top_k: 6 };
    const config = {
      rag_id: 'inteligencia-militar',
      embedding_model: 'Xenova/multilingual-e5-small',
      advanced: { embeddingModel: { provider: 'edge-ai', model: 'Xenova/multilingual-e5-small' } },
    };
    const deps = makeDeps(rag, config);

    const ctx = RagExecutionContext.fromLoaded(rag, config, deps);

    expect(deps.ragNodeRepository.findByIdForInference).not.toHaveBeenCalled();
    expect(deps.ragConfigRepository.findByRagId).not.toHaveBeenCalled();
    expect(Object.isFrozen(ctx)).toBe(true);
    expect(ctx.embedding.isLocal).toBe(true);
  });
});
