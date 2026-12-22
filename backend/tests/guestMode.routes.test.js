'use strict';

/**
 * @file guestMode.routes.test.js
 * @description Tests de regresión HTTP (Modo Invitado — Solo Lectura):
 *   - Lecturas comunitarias sobre RAGs privados sin JWT → 403 (anti-IDOR).
 *   - Descarga de `.ipynb` sin JWT → 401.
 *   - Escrituras (keys/contributions/star) sin JWT → 401.
 *   - Lectura de script en solo lectura vía `GET /:id/scripts/:scriptId`.
 */

process.env.NODE_ENV = 'test';

const request = require('supertest');
const express = require('express');

jest.mock('../lib/supabase', () => {
  const db = {
    rag_nodes: [],
    rag_scripts: [],
    rag_evaluation_models: [],
    rag_evaluation_results: [],
    contribution_tasks: [],
    contributions: [],
    rag_stars: [],
    campaigns: [],
  };

  class MockQueryBuilder {
    constructor(tableName) {
      this.tableName = tableName;
      this.filters = [];
      this.isSingle = false;
      this.isMaybeSingle = false;
    }
    select() { return this; }
    eq(field, value) { this.filters.push({ field, value }); return this; }
    in() { return this; }
    order() { return this; }
    limit() { return this; }
    single() { this.isSingle = true; return this; }
    maybeSingle() { this.isSingle = true; this.isMaybeSingle = true; return this; }

    async then(resolve) {
      let table = db[this.tableName] || (db[this.tableName] = []);
      let filtered = [...table];
      for (const f of this.filters) {
        filtered = filtered.filter((item) => item[f.field] === f.value);
      }
      if (this.isSingle) {
        const data = filtered.length > 0 ? filtered[0] : null;
        const error = !data && !this.isMaybeSingle ? { code: 'PGRST116', message: 'No rows found' } : null;
        resolve({ data, error });
      } else {
        resolve({ data: filtered, error: null });
      }
    }
  }

  return {
    __db: db,
    auth: { getUser: jest.fn(async () => ({ data: { user: null }, error: new Error('invalid') })) },
    from: jest.fn((tableName) => new MockQueryBuilder(tableName)),
    rpc: jest.fn(async () => ({ data: [], error: null })),
  };
});

const ragRoutes = require('../routes/rag.routes');
const errorHandler = require('../middleware/errorHandler');

const app = express();
app.use(express.json());
app.use('/api/rags', ragRoutes);
app.use(errorHandler);

const seedRag = (supabase, rag) => {
  supabase.__db.rag_nodes.push(rag);
};

describe('Guest Mode — rutas de solo lectura (anti-IDOR + auth)', () => {
  const supabase = require('../lib/supabase');

  beforeEach(() => {
    supabase.__db.rag_nodes = [];
    supabase.__db.rag_scripts = [];
    supabase.__db.rag_evaluation_models = [];
    supabase.__db.rag_evaluation_results = [];
    supabase.__db.contribution_tasks = [];
    supabase.__db.contributions = [];
    supabase.__db.rag_stars = [];
    supabase.__db.campaigns = [];
  });

  test.each([
    ['/api/rags/rag-private-1/forks', 'get'],
    ['/api/rags/rag-private-1/tasks', 'get'],
    ['/api/rags/rag-private-1/evaluation-models', 'get'],
    ['/api/rags/rag-private-1/evaluation-results', 'get'],
  ])('%s sin JWT → 403 (RAG privado)', async (url, method) => {
    seedRag(supabase, { id: 'rag-private-1', visibility: 'private', creator_id: 'owner-1' });
    const res = await request(app)[method](url);
    expect(res.status).toBe(403);
  });

  test('GET /api/rags/:id/notebooks/:nid/download sin JWT → 401', async () => {
    const res = await request(app).get('/api/rags/rag-public-1/notebooks/nb-1/download');
    expect(res.status).toBe(401);
  });

  test('GET /api/rags/:id/notebooks/:nid/file sin JWT → 401 (sin bypass de descarga .ipynb)', async () => {
    const res = await request(app).get('/api/rags/rag-public-1/notebooks/nb-1/file');
    expect(res.status).toBe(401);
  });

  test('POST /api/rags/community-waitlist sin JWT → 401 (sin mutaciones anónimas)', async () => {
    const res = await request(app).post('/api/rags/community-waitlist').send({ email: 'anon@example.com' });
    expect(res.status).toBe(401);
  });

  test.each([
    ['/api/rags/rag-public-1/keys', 'post', {}],
    ['/api/rags/rag-public-1/contributions', 'post', { correction: 'x' }],
    ['/api/rags/rag-public-1/star', 'post', {}],
  ])('%s sin JWT → 401', async (url, method, body) => {
    seedRag(supabase, { id: 'rag-public-1', visibility: 'public', creator_id: 'owner-1' });
    const res = await request(app)[method](url).send(body);
    expect(res.status).toBe(401);
  });

  test('GET /api/rags/:publicId/scripts/:scriptId sin JWT → 200 con content (solo lectura)', async () => {
    seedRag(supabase, { id: 'rag-public-1', visibility: 'public', creator_id: 'owner-1' });
    supabase.__db.rag_scripts.push({
      id: 'script-1',
      rag_id: 'rag-public-1',
      title: 'demo.py',
      content: 'print("hola")',
      votes: 0,
      created_at: new Date().toISOString(),
      updated_at: new Date().toISOString(),
    });

    const res = await request(app).get('/api/rags/rag-public-1/scripts/script-1');
    expect(res.status).toBe(200);
    expect(res.body.data).toBeDefined();
    expect(res.body.data.content).toBe('print("hola")');
  });

  test('GET /api/rags/:privateId/scripts/:scriptId sin JWT → 403 (RAG privado)', async () => {
    seedRag(supabase, { id: 'rag-private-1', visibility: 'private', creator_id: 'owner-1' });
    supabase.__db.rag_scripts.push({
      id: 'script-1',
      rag_id: 'rag-private-1',
      title: 'demo.py',
      content: 'print("hola")',
    });

    const res = await request(app).get('/api/rags/rag-private-1/scripts/script-1');
    expect(res.status).toBe(403);
  });
});
