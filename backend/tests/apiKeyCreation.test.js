'use strict';

/**
 * @file apiKeyCreation.test.js
 * @description Test unitario de creación de API Key MCP (1-clic sin llaves de proveedor)
 * + tests del hashing T3 (security_remediation_plan): show-once, lookup por hash,
 * lookup dual legacy y proyecciones seguras de campaña / evaluación.
 */

const request = require('supertest');
const express = require('express');

// Mocks
jest.mock('../middleware/authorize', () => () => (req, res, next) => {
  req.user = { id: 'test-user-uuid', role: 'Consumidor' };
  next();
});

jest.mock('../repositories/RagConfigRepository', () => ({
  findByRagId: jest.fn().mockResolvedValue({
    inference_model: 'Agnostic',
    advanced: { inferenceModel: { model: 'Agnostic', provider: 'agnostic' } },
  }),
}));

jest.mock('../repositories/ApiKeyRepository', () => ({
  createKey: jest.fn().mockResolvedValue({
    id: 'key-uuid-123',
    user_id: 'test-user-uuid',
    rag_id: 'rag-agnostic-1',
    api_key: 'sk-rag-abc123xyz456',
    provider_name: 'mcp',
    created_at: new Date().toISOString(),
  }),
}));

/**
 * Mock compacto de ../lib/supabase con BD en memoria multi-tabla.
 * Registra las proyecciones usadas por cada tabla (para aseverar que no hay
 * `select('*')` sobre datos sensibles) y expone `__db` para sembrar filas.
 */
jest.mock('../lib/supabase', () => {
  const db = {
    consumer_api_keys: [],
    campaigns: [],
    rag_evaluation_results: [],
  };
  const projections = {};

  class MockQueryBuilder {
    constructor(tableName) {
      this.tableName = tableName;
      this.filters = [];
      this.insertData = null;
      this.singleMode = null;
      this.isDelete = false;
    }

    select(fields) {
      projections[this.tableName] = fields;
      return this;
    }
    eq(field, value) {
      this.filters.push({ field, value });
      return this;
    }
    order() { return this; }
    limit() { return this; }
    maybeSingle() {
      this.singleMode = 'maybe';
      return this;
    }
    single() {
      this.singleMode = 'single';
      return this;
    }
    insert(data) {
      this.insertData = data;
      return this;
    }
    delete() {
      this.isDelete = true;
      return this;
    }

    async then(resolve) {
      let result = { data: null, error: null };
      const table = db[this.tableName] || (db[this.tableName] = []);

      if (this.insertData) {
        const item = {
          id: `mock-${Math.random().toString(36).substr(2, 9)}`,
          created_at: new Date().toISOString(),
          ...this.insertData,
        };
        table.push(item);
        result.data = item;
      } else if (this.isDelete) {
        const before = table.length;
        db[this.tableName] = table.filter(item =>
          !this.filters.every(f => item[f.field] === f.value)
        );
        result.data = { success: before > db[this.tableName].length };
      } else {
        let filtered = table.filter(item =>
          this.filters.every(f => item[f.field] === f.value)
        );
        if (this.singleMode === 'single' || this.singleMode === 'maybe') {
          result.data = filtered.length > 0 ? filtered[0] : null;
          if (!result.data && this.singleMode === 'single') {
            result.error = { code: 'PGRST116', message: 'No rows found' };
          }
        } else {
          result.data = filtered;
        }
      }
      resolve(result);
    }
  }

  return {
    __db: db,
    __projections: projections,
    auth: { getUser: jest.fn() },
    from: jest.fn((tableName) => new MockQueryBuilder(tableName)),
    rpc: jest.fn(async () => ({ data: [], error: null })),
  };
});

const ragRoutes = require('../routes/rag.routes');

const app = express();
app.use(express.json());
app.use('/api/rags', ragRoutes);

const nodeCrypto = require('crypto');
const sha256 = (value) => nodeCrypto.createHash('sha256').update(value, 'utf8').digest('hex');

describe('POST /api/rags/:id/keys — Creación de API Key MCP', () => {
  beforeEach(() => {
    const supabaseMock = require('../lib/supabase');
    supabaseMock.__db.rag_nodes = [
      { id: 'rag-agnostic-1', creator_id: 'test-user-uuid', visibility: 'public' },
    ];
  });

  it('debe permitir crear una API Key MCP en 1 clic para un RAG agnóstico sin requerir provider_api_key (201 Created)', async () => {
    const res = await request(app)
      .post('/api/rags/rag-agnostic-1/keys')
      .send({});

    expect(res.status).toBe(201);
    expect(res.body.data).toBeDefined();
    expect(res.body.data.api_key).toBe('sk-rag-abc123xyz456');
    expect(res.body.message).toBe('API Key creada exitosamente.');
  });
});

describe('ApiKeyRepository — Hashing de API keys (T3)', () => {
  let ApiKeyRepository;
  let supabaseMock;

  beforeEach(() => {
    supabaseMock = require('../lib/supabase');
    supabaseMock.__db.consumer_api_keys.length = 0;
    supabaseMock.__db.campaigns.length = 0;
    supabaseMock.__db.rag_evaluation_results.length = 0;
    // Módulo real (jest.requireActual salta el mock del archivo).
    ApiKeyRepository = jest.requireActual('../repositories/ApiKeyRepository');
  });

  it('debe persistir solo el hash (sha256) y devolver la key en claro SOLO en creación (show-once)', async () => {
    const created = await ApiKeyRepository.createKey('test-user-uuid', 'rag-1');

    expect(created.api_key).toMatch(/^sk-rag-[0-9a-f]{48}$/);
    expect(created.api_key_prefix).toBe(created.api_key.slice(0, 15));
    expect(created.api_key_prefix).toMatch(/^sk-rag-[0-9a-f]{8}$/);

    // El row persistido NO contiene el valor plano.
    const persisted = supabaseMock.__db.consumer_api_keys[0];
    expect(persisted.api_key).toBeUndefined();
    expect(persisted.api_key_hash).toBe(sha256(created.api_key));
    expect(persisted.api_key_hash).not.toBe(created.api_key);
  });

  it('debe buscar por hash (api_key_hash) y devolver null para una key inexistente', async () => {
    const created = await ApiKeyRepository.createKey('test-user-uuid', 'rag-1');

    const found = await ApiKeyRepository.findByApiKey(created.api_key);
    expect(found).not.toBeNull();
    expect(found.id).toBe(created.id);
    // La proyección de búsqueda no expone el valor plano.
    expect(found.api_key).toBeUndefined();

    const missing = await ApiKeyRepository.findByApiKey('sk-rag-ffffffffffffffffffffffffffffffffffffffffffffffff');
    expect(missing).toBeNull();
  });

  it('debe invalidar la caché por hash al eliminar la key', async () => {
    const created = await ApiKeyRepository.createKey('test-user-uuid', 'rag-1');
    expect(await ApiKeyRepository.findByApiKey(created.api_key)).not.toBeNull();

    await ApiKeyRepository.deleteKeyById(created.id, 'test-user-uuid');
    expect(supabaseMock.__db.consumer_api_keys.length).toBe(0);

    // Sin caché ni fila → null.
    expect(await ApiKeyRepository.findByApiKey(created.api_key)).toBeNull();
  });

  it('debe soportar lookup legacy por valor plano durante la release de transición (key sin api_key_hash)', async () => {
    const legacyKey = 'sk-rag-legacy00000000000000000000000000';
    supabaseMock.__db.consumer_api_keys.push({
      id: 'key-legacy-1',
      user_id: 'test-user-uuid',
      rag_id: 'rag-1',
      api_key: legacyKey,
      api_key_prefix: legacyKey.slice(0, 15),
      provider_name: 'openai',
      provider_api_key_encrypted: '',
      created_at: new Date().toISOString(),
    });

    const found = await ApiKeyRepository.findByApiKey(legacyKey);
    expect(found).not.toBeNull();
    expect(found.id).toBe('key-legacy-1');
  });
});

describe('GET /api/rags/:id/campaign — lectura de campaña vía backend (T2)', () => {
  beforeEach(() => {
    const supabaseMock = require('../lib/supabase');
    supabaseMock.__db.campaigns.length = 0;
  });

  it('debe devolver la campaña activa con proyección segura (sin select *)', async () => {
    const supabaseMock = require('../lib/supabase');
    supabaseMock.__db.campaigns.push({
      id: 'camp-1',
      rag_id: 'rag-1',
      creator_id: 'user-owner',
      start_date: '2026-08-01T00:00:00Z',
      end_date: '2026-09-01T00:00:00Z',
      prize_pool: 5000,
      locked_pool: 5000,
      status: 'active',
      created_at: '2026-08-01T00:00:00Z',
    });

    const res = await request(app).get('/api/rags/rag-1/campaign');

    expect(res.statusCode).toBe(200);
    expect(res.body.data).toBeDefined();
    expect(res.body.data.id).toBe('camp-1');
    expect(supabaseMock.__projections.campaigns).toBeDefined();
    expect(supabaseMock.__projections.campaigns).not.toBe('*');
    expect(supabaseMock.__projections.campaigns).toContain('prize_pool');
    expect(supabaseMock.__projections.campaigns).not.toContain('creator_id');
  });

  it('debe devolver null cuando el RAG no tiene campaña', async () => {
    const res = await request(app).get('/api/rags/rag-sin-campana/campaign');
    expect(res.statusCode).toBe(200);
    expect(res.body.data).toBeNull();
  });
});

describe('GET /api/rags/:id/evaluation-results — proyección sin details (T7)', () => {
  beforeEach(() => {
    const supabaseMock = require('../lib/supabase');
    supabaseMock.__db.rag_evaluation_results.length = 0;
    // La lectura ahora exige RagVisibilityAccessProxy.assertCanRead: el nodo debe ser público.
    supabaseMock.__db.rag_nodes = [
      { id: 'rag-1', creator_id: 'user-owner', visibility: 'public' },
    ];
  });

  it('debe listar resultados con EVALUATION_RESULT_FIELDS (métricas, sin la columna details)', async () => {
    const supabaseMock = require('../lib/supabase');
    supabaseMock.__db.rag_evaluation_results.push({
      id: 'eval-1',
      resource_id: 'rag-1',
      resource_type: 'rag',
      evaluated_at: '2026-08-01T00:00:00Z',
      model_name: 'gemini-2.5-pro',
      faithfulness: 0.9,
      details: { secret: 'no-debe-salir' },
    });

    const res = await request(app).get('/api/rags/rag-1/evaluation-results');

    expect(res.statusCode).toBe(200);
    expect(Array.isArray(res.body.data)).toBe(true);
    expect(res.body.data.length).toBe(1);

    const projection = supabaseMock.__projections.rag_evaluation_results;
    expect(projection).toBeDefined();
    expect(projection).not.toBe('*');
    expect(projection).toContain('faithfulness');
    expect(projection).not.toContain('details');
  });
});
