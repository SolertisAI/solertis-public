'use strict';

/**
 * @file phase1.storageAndKeys.test.js
 * @description Phase 1 (Part C) unit tests covering:
 *  1. VectorStoreFactory (Neo4jVectorStoreAdapter & PineconeVectorStoreAdapter unified IVectorStore contract)
 *  2. Neo4jHelper (runReadOnlyQuery, mergeChunksIdempotent, restoreNodesSnapshot)
 *  3. openRagKeyAuth & mcpRagAuth (status, expires_at, scopes, rate_limit_rpm -> 429, throttled last_used_at, req.ragNode/req.ragConfig)
 *  4. BaseRepository (explicit defaultColumns instead of SELECT *)
 */

const neo4j = require('neo4j-driver');

// ── 1. VectorStoreFactory ───────────────────────────────────────────────────

describe('VectorStoreFactory — Unified IVectorStore / IVectorStoreWriter', () => {
  const {
    VectorStoreFactory,
    Neo4jVectorStoreAdapter,
    PineconeVectorStoreAdapter,
    getVectorStore,
  } = require('../services/VectorStoreFactory');

  test('create("Neo4j", config) returns Neo4jVectorStoreAdapter with all unified IVectorStore methods', async () => {
    const mockNeo4jHelper = {
      mergeChunksIdempotent: jest.fn().mockResolvedValue({ upserted: 2, ragId: 'rag-1' }),
      retrieveContext: jest.fn().mockResolvedValue({ contexts: ['ctx1'], nodeIds: ['n1'], contributors: [] }),
      runQuery: jest.fn().mockResolvedValue({ records: [] }),
      deleteDataNodes: jest.fn().mockResolvedValue(undefined),
      verifyConnection: jest.fn().mockResolvedValue(true),
    };

    const config = { uri: 'neo4j+s://test.databases.neo4j.io', user: 'neo4j', password: 'secret' };
    const store = VectorStoreFactory.create('Neo4j', config, { neo4jHelper: mockNeo4jHelper });

    expect(store).toBeInstanceOf(Neo4jVectorStoreAdapter);
    expect(typeof store.upsertChunks).toBe('function');
    expect(typeof store.queryVectors).toBe('function');
    expect(typeof store.deleteBySource).toBe('function');
    expect(typeof store.deleteByIds).toBe('function');
    expect(typeof store.healthCheck).toBe('function');

    const upRes = await store.upsertChunks('rag-1', [{ content: 'hello', embedding: [0.1, 0.2] }]);
    expect(upRes).toEqual({ upserted: 2, ragId: 'rag-1' });
    expect(mockNeo4jHelper.mergeChunksIdempotent).toHaveBeenCalledWith(config, 'rag-1', expect.any(Array), {});

    const qRes = await store.queryVectors('rag-1', [0.1, 0.2], { topK: 3, textQuery: 'hello' });
    expect(qRes.contexts).toEqual(['ctx1']);
    expect(mockNeo4jHelper.retrieveContext).toHaveBeenCalledWith(config, [0.1, 0.2], 'rag-1', 3, 'hello');

    await store.deleteBySource('rag-1', 'src-1');
    expect(mockNeo4jHelper.runQuery).toHaveBeenCalledWith(config, expect.stringContaining('source_id: $sourceId'), { ragId: 'rag-1', sourceId: 'src-1' });

    const delIdsRes = await store.deleteByIds('rag-1', ['c1', 'c2']);
    expect(delIdsRes).toEqual({ deleted: 2, ragId: 'rag-1' });
    expect(mockNeo4jHelper.deleteDataNodes).toHaveBeenCalledWith(config, ['c1', 'c2'], 'rag-1');

    const health = await store.healthCheck();
    expect(health).toEqual({ ok: true, engine: 'Neo4j' });
    expect(mockNeo4jHelper.verifyConnection).toHaveBeenCalledWith(config, 1, 1000);
  });

  test('create("Pinecone", config) returns PineconeVectorStoreAdapter with all unified IVectorStore methods', async () => {
    const mockDeleteMany = jest.fn().mockResolvedValue(undefined);
    const mockPineconeHelper = {
      upsertVectors: jest.fn().mockResolvedValue(undefined),
      retrieveContext: jest.fn().mockResolvedValue({ contexts: ['p-ctx'], nodeIds: ['v1'], contributors: [] }),
      deleteVectors: jest.fn().mockResolvedValue(undefined),
      verifyConnection: jest.fn().mockResolvedValue(true),
      getIndex: jest.fn().mockResolvedValue({
        namespace: jest.fn().mockReturnValue({ deleteMany: mockDeleteMany }),
      }),
    };

    const config = { apiKey: 'pc-test-key', indexHost: 'solertis-test' };
    const store = VectorStoreFactory.create('pinecone', config, { pineconeHelper: mockPineconeHelper });

    expect(store).toBeInstanceOf(PineconeVectorStoreAdapter);

    const upRes = await store.upsertChunks('rag-pc', [{ id: 'v1', content: 'chunk text', embedding: [0.5, 0.5], source_id: 'src-9' }]);
    expect(upRes).toEqual({ upserted: 1, ragId: 'rag-pc' });
    expect(mockPineconeHelper.upsertVectors).toHaveBeenCalledWith(
      config,
      'rag-pc',
      expect.arrayContaining([
        expect.objectContaining({
          id: 'v1',
          values: [0.5, 0.5],
          metadata: expect.objectContaining({ content: 'chunk text', rag_id: 'rag-pc', source_id: 'src-9' }),
        }),
      ])
    );

    const qRes = await store.queryVectors('rag-pc', [0.5, 0.5], { topK: 4 });
    expect(qRes.nodeIds).toEqual(['v1']);
    expect(mockPineconeHelper.retrieveContext).toHaveBeenCalledWith(config, [0.5, 0.5], 'rag-pc', 4, '');

    await store.deleteBySource('rag-pc', 'src-9');
    expect(mockDeleteMany).toHaveBeenCalledWith({ source_id: { $eq: 'src-9' } });

    const delRes = await store.deleteByIds('rag-pc', ['v1', 'v2']);
    expect(delRes).toEqual({ deleted: 2, ragId: 'rag-pc' });
    expect(mockPineconeHelper.deleteVectors).toHaveBeenCalledWith(config, 'rag-pc', ['v1', 'v2']);

    const health = await store.healthCheck();
    expect(health).toEqual({ ok: true, engine: 'Pinecone' });
  });

  test('throws on unsupported engine and preserves backward-compatible getVectorStore()', () => {
    expect(() => VectorStoreFactory.create('Qdrant')).toThrow(/Unsupported database engine/i);
    expect(() => getVectorStore('UnknownDB')).toThrow(/Unsupported database engine/i);
    expect(getVectorStore('Neo4j')).toBeDefined();
    expect(getVectorStore('Pinecone')).toBeDefined();
  });
});

// ── 2. Neo4jHelper ──────────────────────────────────────────────────────────

describe('Neo4jHelper — runReadOnlyQuery, mergeChunksIdempotent, restoreNodesSnapshot', () => {
  const Neo4jHelper = require('../services/Neo4jHelper');

  let mockTxRun;
  let mockSession;
  let mockDriver;
  let driverSpy;

  const testConfig = {
    uri: 'neo4j+s://unit-test-unique.databases.neo4j.io',
    user: 'neo4j',
    password: 'test-password-phase1',
    database: 'unit-test',
  };

  beforeEach(async () => {
    await Neo4jHelper.closeAllDrivers();
    mockTxRun = jest.fn().mockResolvedValue({ records: [{ id: 1 }, { id: 2 }] });
    mockSession = {
      run: jest.fn().mockResolvedValue({ records: [] }),
      executeRead: jest.fn(async (work, txConfig) => {
        mockSession._lastTxConfig = txConfig;
        return work({ run: mockTxRun });
      }),
      close: jest.fn().mockResolvedValue(undefined),
    };
    mockDriver = {
      session: jest.fn().mockReturnValue(mockSession),
      close: jest.fn().mockResolvedValue(undefined),
    };
    driverSpy = jest.spyOn(neo4j, 'driver').mockReturnValue(mockDriver);
  });

  afterEach(async () => {
    await Neo4jHelper.closeAllDrivers();
    driverSpy.mockRestore();
  });

  test('runReadOnlyQuery rejects mutating Cypher keywords before opening a session', async () => {
    const mutatingQueries = [
      'MATCH (n) DELETE n',
      'MATCH (n) DETACH DELETE n',
      'CREATE (n:Dato {rag_id: $ragId}) RETURN n',
      'MERGE (n:Dato {rag_id: $ragId}) RETURN n',
      'MATCH (n:Dato) SET n.content = "hacked" RETURN n',
      'MATCH (n:Dato) REMOVE n.content RETURN n',
      'DROP INDEX dato_embeddings',
      'CALL dbms.components()',
      'LOAD CSV FROM "https://evil.com/a.csv" AS row RETURN row',
    ];

    for (const q of mutatingQueries) {
      await expect(Neo4jHelper.runReadOnlyQuery(testConfig, q, { ragId: 'rag-1' })).rejects.toMatchObject({
        statusCode: 400,
        code: 'CYPHER_MUTATION_REJECTED',
      });
    }

    expect(mockDriver.session).not.toHaveBeenCalled();
  });

  test('runReadOnlyQuery enforces READ session mode, LIMIT <= 500, and timeout <= 10000ms', async () => {
    const records = await Neo4jHelper.runReadOnlyQuery(
      testConfig,
      'MATCH (d:Dato {rag_id: $ragId}) WHERE d.content <> "DELETE" RETURN d',
      { ragId: 'rag-1' },
      { limit: 9999, timeoutMs: 60000 }
    );

    expect(records).toHaveLength(2);
    expect(mockDriver.session).toHaveBeenCalledWith(
      expect.objectContaining({ defaultAccessMode: neo4j.session.READ })
    );
    expect(mockSession._lastTxConfig).toEqual({ timeout: 10000 });
    expect(mockTxRun).toHaveBeenCalledWith(
      expect.stringContaining('LIMIT 500'),
      expect.objectContaining({ ragId: 'rag-1' })
    );
    expect(mockSession.close).toHaveBeenCalledTimes(1);
  });

  test('runReadOnlyQuery clamps excessive explicit LIMIT down to 500', async () => {
    await Neo4jHelper.runReadOnlyQuery(
      'MATCH (d:Dato {rag_id: $ragId}) RETURN d LIMIT 2500',
      { ragId: 'rag-1' },
      { neo4jConfig: testConfig, limit: 500, timeoutMs: 5000 }
    );

    expect(mockTxRun).toHaveBeenCalledWith(
      expect.stringContaining('LIMIT 500'),
      expect.objectContaining({ ragId: 'rag-1' })
    );
    expect(mockTxRun.mock.calls[0][0]).not.toContain('LIMIT 2500');
    expect(mockSession._lastTxConfig).toEqual({ timeout: 5000 });
  });

  test('mergeChunksIdempotent executes MERGE on (DatoRAG { rag_id, content_hash }) and computes hash if absent', async () => {
    const res = await Neo4jHelper.mergeChunksIdempotent(testConfig, 'rag-outbox-1', [
      { content: 'Idempotent chunk A', embedding: [0.1, 0.2], source_id: 'src-1' },
      { content: 'Idempotent chunk B', content_hash: 'deadbeef1234', embedding: [0.3, 0.4] },
    ]);

    expect(res).toEqual({ upserted: 2, ragId: 'rag-outbox-1' });
    expect(mockSession.run).toHaveBeenCalledTimes(1);
    const [cypher, params] = mockSession.run.mock.calls[0];
    expect(cypher).toContain('MERGE (d:DatoRAG { rag_id: $ragId, content_hash: chunk.content_hash })');
    expect(params.ragId).toBe('rag-outbox-1');
    expect(params.batch).toHaveLength(2);
    expect(params.batch[0].content_hash).toMatch(/^[0-9a-f]{64}$/);
    expect(params.batch[1].content_hash).toBe('deadbeef1234');
  });

  test('restoreNodesSnapshot restores pruned Dato/DatoRAG nodes and relationships scoped to rag_id', async () => {
    const snapshot = {
      nodes: [
        { chunk_id: 'chunk-1', labels: ['Dato'], properties: { content: 'restored text', voi: 0.4 } },
        { content_hash: 'hash-abc', labels: ['DatoRAG'], properties: { content: 'restored rag chunk' } },
      ],
      relationships: [
        { fromChunkId: 'chunk-1', type: 'REFIERE_A', toName: 'Concepto_1', properties: { weight: 1 } },
      ],
    };

    const res = await Neo4jHelper.restoreNodesSnapshot(testConfig, 'rag-prune-1', snapshot);

    expect(res).toEqual({ restoredNodes: 2, restoredRelationships: 1, ragId: 'rag-prune-1' });
    expect(mockSession.run).toHaveBeenCalledTimes(3);
    expect(mockSession.run.mock.calls[0][0]).toContain('MERGE (d:Dato { chunk_id: item.chunk_id, rag_id: $ragId })');
    expect(mockSession.run.mock.calls[1][0]).toContain('MERGE (d:DatoRAG { content_hash: item.content_hash, rag_id: $ragId })');
    expect(mockSession.run.mock.calls[2][0]).toContain('MERGE (a)-[rel:REFIERE_A]->(b)');
  });
});

// ── 3. openRagKeyAuth & mcpRagAuth ──────────────────────────────────────────

describe('openRagKeyAuth & mcpRagAuth — Status, Expiration, Scopes, Rate Limit, Context Attachment', () => {
  const { createOpenRagKeyAuth } = require('../middleware/openRagKeyAuth');
  const mcpRagAuth = require('../middleware/mcpRagAuth');
  const { createMcpRagAuth } = mcpRagAuth;

  const makeRes = () => {
    const headers = {};
    const res = {
      statusCode: 200,
      body: null,
      headers,
      setHeader: jest.fn((k, v) => { headers[k] = v; }),
      status: jest.fn(function (code) {
        this.statusCode = code;
        return this;
      }),
      json: jest.fn(function (payload) {
        this.body = payload;
        return this;
      }),
    };
    return res;
  };

  const makeMockRedis = () => {
    const counts = new Map();
    return {
      incrementWindow: jest.fn(async (key) => {
        const next = (counts.get(key) || 0) + 1;
        counts.set(key, next);
        return next;
      }),
    };
  };

  test('openRagKeyAuth rejects revoked key (status !== "active") with 401', async () => {
    const mw = createOpenRagKeyAuth({
      apiKeyRepository: {
        findByApiKey: jest.fn().mockResolvedValue({
          id: 'k1',
          user_id: 'u1',
          rag_id: 'rag-1',
          status: 'revoked',
          scopes: ['openai'],
          rate_limit_rpm: 60,
        }),
      },
      redisCache: makeMockRedis(),
    });

    const req = { headers: { authorization: 'Bearer sk-rag-revoked' } };
    const res = makeRes();
    const next = jest.fn();

    await mw(req, res, next);
    expect(res.statusCode).toBe(401);
    expect(next).not.toHaveBeenCalled();
  });

  test('openRagKeyAuth rejects expired key (expires_at in the past) with 401', async () => {
    const mw = createOpenRagKeyAuth({
      apiKeyRepository: {
        findByApiKey: jest.fn().mockResolvedValue({
          id: 'k2',
          user_id: 'u1',
          rag_id: 'rag-1',
          status: 'active',
          expires_at: new Date(Date.now() - 60_000).toISOString(),
          scopes: ['openai'],
        }),
      },
      redisCache: makeMockRedis(),
    });

    const req = { headers: { 'x-api-key': 'sk-rag-expired' } };
    const res = makeRes();
    const next = jest.fn();

    await mw(req, res, next);
    expect(res.statusCode).toBe(401);
    expect(res.body.error.message).toMatch(/expirada/i);
    expect(next).not.toHaveBeenCalled();
  });

  test('openRagKeyAuth enforces scopes (403 when missing required scope)', async () => {
    const mw = createOpenRagKeyAuth({
      apiKeyRepository: {
        findByApiKey: jest.fn().mockResolvedValue({
          id: 'k3',
          user_id: 'u1',
          rag_id: 'rag-1',
          status: 'active',
          scopes: ['mcp'], // missing 'openai'
          rate_limit_rpm: 60,
        }),
      },
      redisCache: makeMockRedis(),
    });

    const req = { headers: { authorization: 'Bearer sk-rag-mcp-only' } };
    const res = makeRes();
    const next = jest.fn();

    await mw(req, res, next);
    expect(res.statusCode).toBe(403);
    expect(next).not.toHaveBeenCalled();
  });

  test('openRagKeyAuth enforces rate_limit_rpm (429), updates last_used_at throttled, and attaches req.ragNode & req.ragConfig', async () => {
    const mockRedis = makeMockRedis();
    const touchLastUsed = jest.fn().mockResolvedValue(undefined);
    const ragNode = { id: 'rag-1', title: 'Quantum Basket', creator_id: 'creator-1', db_engine: 'Neo4j' };
    const ragConfig = { id: 'cfg-1', rag_id: 'rag-1', advanced: { pricingModel: 'paid', pricePerCall: 0.01 } };

    const mw = createOpenRagKeyAuth({
      apiKeyRepository: {
        findByApiKey: jest.fn().mockResolvedValue({
          id: 'k4',
          user_id: 'u1',
          rag_id: 'rag-1',
          status: 'active',
          scopes: ['openai', 'mcp'],
          rate_limit_rpm: 2,
          provider_name: 'openai',
          provider_api_key: 'sk-provider',
        }),
        touchLastUsed,
      },
      ragNodeRepository: { findByIdForInference: jest.fn().mockResolvedValue(ragNode) },
      ragConfigRepository: { findByRagId: jest.fn().mockResolvedValue(ragConfig) },
      redisCache: mockRedis,
      lastUsedThrottleMs: 60_000,
    });

    // Request 1 -> 200 (next called), attaches ragNode & ragConfig, touches last_used_at
    const req1 = { headers: { authorization: 'Bearer sk-rag-ok' } };
    const res1 = makeRes();
    const next1 = jest.fn();
    await mw(req1, res1, next1);
    expect(next1).toHaveBeenCalledTimes(1);
    expect(req1.ragNode).toEqual(ragNode);
    expect(req1.ragConfig).toEqual(ragConfig);
    expect(req1.ragSlug).toBe('quantum-basket');
    expect(req1.ragPricingModel).toBe('paid');
    expect(touchLastUsed).toHaveBeenCalledTimes(1);

    // Request 2 -> allowed (2/2), last_used_at throttled (still 1 call)
    const req2 = { headers: { authorization: 'Bearer sk-rag-ok' } };
    const res2 = makeRes();
    const next2 = jest.fn();
    await mw(req2, res2, next2);
    expect(next2).toHaveBeenCalledTimes(1);
    expect(touchLastUsed).toHaveBeenCalledTimes(1);

    // Request 3 -> 429 Too Many Requests
    const req3 = { headers: { authorization: 'Bearer sk-rag-ok' } };
    const res3 = makeRes();
    const next3 = jest.fn();
    await mw(req3, res3, next3);
    expect(res3.statusCode).toBe(429);
    expect(res3.headers['Retry-After']).toBe('60');
    expect(next3).not.toHaveBeenCalled();
  });

  test('mcpRagAuth rejects revoked, expired, wrong scope, and rate-limited keys, and attaches req.ragNode/req.ragConfig', async () => {
    const mockRedis = makeMockRedis();
    const touchLastUsed = jest.fn().mockResolvedValue(undefined);
    const ragNode = { id: 'rag-mcp-1', title: 'MCP RAG', creator_id: 'owner-1', db_engine: 'Neo4j' };
    const ragConfig = { id: 'cfg-mcp', rag_id: 'rag-mcp-1', advanced: { cypherRetrievalEnabled: true } };

    // 1. Revoked -> 401 JSON-RPC
    const mwRevoked = createMcpRagAuth({
      apiKeyRepository: {
        findByApiKey: jest.fn().mockResolvedValue({ id: 'mk1', user_id: 'u1', rag_id: 'rag-mcp-1', status: 'revoked' }),
      },
      redisCache: mockRedis,
    });
    const resRev = makeRes();
    await mwRevoked({ headers: { 'x-api-key': 'sk-rev' }, params: { ragId: 'rag-mcp-1' } }, resRev, jest.fn());
    expect(resRev.statusCode).toBe(401);
    expect(resRev.body.jsonrpc).toBe('2.0');

    // 2. Expired -> 401 JSON-RPC
    const mwExp = createMcpRagAuth({
      apiKeyRepository: {
        findByApiKey: jest.fn().mockResolvedValue({
          id: 'mk2',
          user_id: 'u1',
          rag_id: 'rag-mcp-1',
          status: 'active',
          expires_at: new Date(Date.now() - 5000).toISOString(),
        }),
      },
      redisCache: mockRedis,
    });
    const resExp = makeRes();
    await mwExp({ headers: { 'x-api-key': 'sk-exp' }, params: { ragId: 'rag-mcp-1' } }, resExp, jest.fn());
    expect(resExp.statusCode).toBe(401);

    // 3. Missing 'mcp' scope -> 403 JSON-RPC
    const mwScope = createMcpRagAuth({
      apiKeyRepository: {
        findByApiKey: jest.fn().mockResolvedValue({
          id: 'mk3',
          user_id: 'u1',
          rag_id: 'rag-mcp-1',
          status: 'active',
          scopes: ['openai'],
        }),
      },
      redisCache: mockRedis,
    });
    const resScope = makeRes();
    await mwScope({ headers: { 'x-api-key': 'sk-scope' }, params: { ragId: 'rag-mcp-1' } }, resScope, jest.fn());
    expect(resScope.statusCode).toBe(403);

    // 4. Active + valid scope + RPM=1 -> 1st succeeds with ragNode/ragConfig attached, 2nd returns 429
    const mwOk = createMcpRagAuth({
      apiKeyRepository: {
        findByApiKey: jest.fn().mockResolvedValue({
          id: 'mk4',
          user_id: 'owner-1',
          rag_id: 'rag-mcp-1',
          status: 'active',
          scopes: ['mcp'],
          rate_limit_rpm: 1,
        }),
        touchLastUsed,
      },
      ragNodeRepository: { findByIdForInference: jest.fn().mockResolvedValue(ragNode) },
      ragConfigRepository: { findByRagId: jest.fn().mockResolvedValue(ragConfig) },
      redisCache: mockRedis,
    });

    const reqOk = { headers: { authorization: 'Bearer sk-mcp-ok' }, params: { ragId: 'rag-mcp-1' } };
    const resOk = makeRes();
    const nextOk = jest.fn();
    await mwOk(reqOk, resOk, nextOk);
    expect(nextOk).toHaveBeenCalledTimes(1);
    expect(reqOk.ragNode).toEqual(ragNode);
    expect(reqOk.ragConfig).toEqual(ragConfig);
    expect(touchLastUsed).toHaveBeenCalledWith('mk4');

    const res429 = makeRes();
    const next429 = jest.fn();
    await mwOk({ headers: { authorization: 'Bearer sk-mcp-ok' }, params: { ragId: 'rag-mcp-1' } }, res429, next429);
    expect(res429.statusCode).toBe(429);
    expect(next429).not.toHaveBeenCalled();
  });
});

// ── 4. BaseRepository ───────────────────────────────────────────────────────

describe('BaseRepository — explicit defaultColumns instead of SELECT *', () => {
  const BaseRepository = require('../repositories/BaseRepository');
  const RagNodeRepository = require('../repositories/RagNodeRepository');
  const UserRepository = require('../repositories/UserRepository');
  const ApiKeyRepository = require('../repositories/ApiKeyRepository');
  const RagConfigRepository = require('../repositories/RagConfigRepository');
  const TransactionRepository = require('../repositories/TransactionRepository');

  test('uses explicit defaultColumns in findById, findBy, and create when configured', async () => {
    const selectedColumns = [];
    const mockSupabase = {
      from: jest.fn(() => ({
        select: jest.fn(function (cols) {
          selectedColumns.push(cols);
          return this;
        }),
        insert: jest.fn(function () { return this; }),
        eq: jest.fn(function () { return this; }),
        single: jest.fn().mockResolvedValue({ data: { id: 'row-1', title: 'Test' }, error: null }),
        then: (resolve) => resolve({ data: [{ id: 'row-1', title: 'Test' }], error: null }),
      })),
    };

    class SampleRepo extends BaseRepository {
      constructor() {
        super('sample_table', 'id, title, status');
        this.supabase = mockSupabase;
      }
    }

    const repo = new SampleRepo();
    await repo.findById('row-1');
    await repo.findBy('status', 'active');
    await repo.create({ title: 'New' });
    await repo.findById('row-1', 'id'); // explicit override

    expect(selectedColumns).toEqual([
      'id, title, status',
      'id, title, status',
      'id, title, status',
      'id',
    ]);
  });

  test('falls back safely to "*" when defaultColumns is omitted', async () => {
    const selectedColumns = [];
    const mockSupabase = {
      from: jest.fn(() => ({
        select: jest.fn(function (cols) {
          selectedColumns.push(cols);
          return this;
        }),
        eq: jest.fn(function () { return this; }),
        single: jest.fn().mockResolvedValue({ data: { id: 'row-1' }, error: null }),
      })),
    };

    class LegacyRepo extends BaseRepository {
      constructor() {
        super('legacy_table');
        this.supabase = mockSupabase;
      }
    }

    const repo = new LegacyRepo();
    await repo.findById('row-1');
    expect(selectedColumns).toEqual(['*']);
  });

  test('critical repositories define explicit non-wildcard defaultColumns', () => {
    for (const repo of [RagNodeRepository, UserRepository, ApiKeyRepository, RagConfigRepository, TransactionRepository]) {
      expect(typeof repo.defaultColumns).toBe('string');
      expect(repo.defaultColumns.trim().length).toBeGreaterThan(0);
      expect(repo.defaultColumns).not.toBe('*');
    }
  });
});
