'use strict';

/**
 * @file dashboardAndRedisOptimization.test.js
 * @description Suite unitaria y de integración (Fase 3A) para las optimizaciones
 * de `dashboard` (Vector 1A) y escudo Upstash Redis (Vector 2B):
 *   1. `RedisCache` L1 Micro-Cache, allowlist, LRU/tamaño, bypass y kill-switches.
 *   2. `Neo4jTenantRouter` serialización simple retrocompatible e invalidación dual.
 *   3. Lua dual `incrementDualWindow` + `ragTenantProtection` + `RagQueryCacheService`.
 *   4. Throttle adaptativo en `mcpSessionContext.touchSession` + `control_ConsumirRagServidorMCP`.
 *   5. `CatalogReadCacheProxy` Singleflight + `_invalidationEpoch`.
 *   6. Dashboard 1A: `normalizeDashboardPublicConfig`, overlay público/propietario,
 *      `campaignMap` (dashboard y `top-competitions`) y caché de rankings.
 */

const { RedisCache } = require('../lib/redisCache');
const { runWithBypassContext } = require('../lib/loadTestBypass');
const { Neo4jTenantRouter } = require('../services/rag/Neo4jTenantRouter');
const {
  createRagScopedRateLimiter,
  RagQueryCacheService,
  resetRuntimeProtectionPolicy,
} = require('../middleware/ragTenantProtection');
const { McpSessionStore } = require('../lib/mcpSessionContext');
const { ControlConsumirRagServidorMCP } = require('../controls/control_ConsumirRagServidorMCP');
const { CatalogReadCacheProxy } = require('../proxies/CatalogReadCacheProxy');
const catalogReadCacheProxy = require('../proxies/CatalogReadCacheProxy');
const ragNodeRepository = require('../repositories/RagNodeRepository');
const { sanitizeRagNode } = require('../services/RagSanitizer');
const supabase = require('../lib/supabase');
const { control_CrearConfigurarNodoRAG } = require('../controls/control_CrearConfigurarNodoRAG');
const RagNodeController = require('../controllers/RagNodeController');
const RagCrudService = require('../services/RagCrudService');
const { RAG_DASHBOARD_PUBLIC_CONFIG_FIELDS } = require('../lib/queryHelpers');

// ─── Helpers locales para tests ───────────────────────────────────────────────

function createMockRedisClient(overrides = {}) {
  const store = new Map();
  const counters = new Map();

  const client = {
    status: 'ready',
    store,
    counters,
    get: jest.fn(async (key) => (store.has(key) ? store.get(key) : null)),
    setex: jest.fn(async (key, _ttl, val) => {
      store.set(key, val);
      return 'OK';
    }),
    set: jest.fn(async (key, val, ...args) => {
      if (args.includes('NX') && store.has(key)) return null;
      store.set(key, val);
      return 'OK';
    }),
    del: jest.fn(async (...keys) => {
      let deleted = 0;
      for (const k of keys) {
        if (store.delete(k)) deleted += 1;
        if (counters.delete(k)) deleted += 1;
      }
      return deleted;
    }),
    unlink: jest.fn(async (...keys) => {
      let deleted = 0;
      for (const k of keys) {
        if (store.delete(k)) deleted += 1;
        if (counters.delete(k)) deleted += 1;
      }
      return deleted;
    }),
    scan: jest.fn(async (_cursor, _matchKw, pattern) => {
      const prefix = pattern.endsWith('*') ? pattern.slice(0, -1) : pattern;
      const matched = [];
      for (const k of store.keys()) {
        if (k.startsWith(prefix)) matched.push(k);
      }
      return ['0', matched];
    }),
    incr: jest.fn(async (key) => {
      const next = (counters.get(key) || 0) + 1;
      counters.set(key, next);
      return next;
    }),
    expire: jest.fn(async () => 1),
    eval: jest.fn(async (_script, numKeys, ...rest) => {
      const keys = rest.slice(0, numKeys);
      const args = rest.slice(numKeys);
      if (numKeys === 2) {
        const [ipKey, nodeKey] = keys;
        const maxPerIp = Number(args[1]);
        const ipCount = (counters.get(ipKey) || 0) + 1;
        counters.set(ipKey, ipCount);
        if (ipCount > maxPerIp) return [ipCount, -1];
        const nodeCount = (counters.get(nodeKey) || 0) + 1;
        counters.set(nodeKey, nodeCount);
        return [ipCount, nodeCount];
      }
      const key = keys[0];
      const count = (counters.get(key) || 0) + 1;
      counters.set(key, count);
      return count;
    }),
    quit: jest.fn(async () => 'OK'),
    ...overrides,
  };

  return client;
}

function createMockRes() {
  const res = {
    statusCode: 200,
    body: null,
    headersSent: false,
    status: jest.fn(function status(code) {
      res.statusCode = code;
      return res;
    }),
    json: jest.fn(function json(payload) {
      res.body = payload;
      res.headersSent = true;
      return res;
    }),
  };
  return res;
}

function createSilentLogger() {
  return {
    debug: jest.fn(),
    info: jest.fn(),
    warn: jest.fn(),
    error: jest.fn(),
  };
}

function createQueryChain(resolvedValue) {
  const chain = {
    select: jest.fn(() => chain),
    eq: jest.fn(() => chain),
    neq: jest.fn(() => chain),
    in: jest.fn(() => chain),
    or: jest.fn(() => chain),
    order: jest.fn(() => chain),
    limit: jest.fn(() => chain),
    single: jest.fn(async () => resolvedValue),
    maybeSingle: jest.fn(async () => resolvedValue),
    then: (resolve, reject) => Promise.resolve(resolvedValue).then(resolve, reject),
  };
  return chain;
}

// ─── 1. RedisCache L1 Micro-Cache & Kill-Switch ───────────────────────────────

describe('1. RedisCache L1 Micro-Cache & Kill-Switch', () => {
  const origL1Ttl = process.env.REDIS_L1_TTL_MS;
  const origL1Max = process.env.REDIS_L1_MAX_ENTRIES;

  afterEach(() => {
    if (origL1Ttl === undefined) delete process.env.REDIS_L1_TTL_MS;
    else process.env.REDIS_L1_TTL_MS = origL1Ttl;

    if (origL1Max === undefined) delete process.env.REDIS_L1_MAX_ENTRIES;
    else process.env.REDIS_L1_MAX_ENTRIES = origL1Max;

    jest.useRealTimers();
    jest.restoreAllMocks();
  });

  test('l1TtlMs: 0, REDIS_L1_TTL_MS="0" y maxL1Entries: 0 desactivan _l1Enabled y consultan mockClient.get siempre', async () => {
    const clientA = createMockRedisClient();
    clientA.store.set('catalog:a', JSON.stringify({ ok: true }));
    const cacheA = new RedisCache({ client: clientA, l1Enabled: true, l1TtlMs: 0 });
    expect(cacheA._l1Enabled).toBe(false);
    await cacheA.get('catalog:a');
    await cacheA.get('catalog:a');
    expect(clientA.get).toHaveBeenCalledTimes(2);
    expect(cacheA._l1.size).toBe(0);

    process.env.REDIS_L1_TTL_MS = '0';
    const clientB = createMockRedisClient();
    clientB.store.set('catalog:b', JSON.stringify({ ok: true }));
    const cacheB = new RedisCache({ client: clientB, l1Enabled: true });
    expect(cacheB._l1Enabled).toBe(false);
    await cacheB.get('catalog:b');
    await cacheB.get('catalog:b');
    expect(clientB.get).toHaveBeenCalledTimes(2);
    expect(cacheB._l1.size).toBe(0);

    delete process.env.REDIS_L1_TTL_MS;
    const clientC = createMockRedisClient();
    clientC.store.set('catalog:c', JSON.stringify({ ok: true }));
    const cacheC = new RedisCache({ client: clientC, l1Enabled: true, l1TtlMs: 5000, maxL1Entries: 0 });
    expect(cacheC._l1Enabled).toBe(false);
    await cacheC.get('catalog:c');
    await cacheC.get('catalog:c');
    expect(clientC.get).toHaveBeenCalledTimes(2);
    expect(cacheC._l1.size).toBe(0);
  });

  test('forceMemory: true mantiene _l1Enabled === false y _l1.size === 0', async () => {
    const cache = new RedisCache({ forceMemory: true, l1Enabled: true, l1TtlMs: 5000, maxL1Entries: 100 });
    expect(cache._l1Enabled).toBe(false);

    await cache.setEx('catalog:mem', 60, { item: 1 });
    expect(await cache.get('catalog:mem')).toEqual({ item: 1 });
    expect(cache._l1.size).toBe(0);
  });

  test('prefijos en allowlist hacen HIT en L1 sin llamar mockClient.get por segunda vez y expiran tras TTL', async () => {
    jest.useFakeTimers();
    const client = createMockRedisClient();
    const cache = new RedisCache({ client, l1Enabled: true, l1TtlMs: 5000 });

    const allowedKeys = [
      'catalog:dashboard',
      'rag:route:demo',
      'apikey:hash:abc',
      'rag:qemb:model:1',
      'rag:qctx:rag1:5:1',
      'mcp:session:s1',
      'docs:stats:all',
    ];

    for (const key of allowedKeys) {
      client.store.set(key, JSON.stringify({ key, n: 1 }));
      const first = await cache.get(key);
      const second = await cache.get(key);
      expect(first).toEqual({ key, n: 1 });
      expect(second).toEqual({ key, n: 1 });
    }

    // 1 lectura Redis por cada clave (la 2.ª fue HIT en L1)
    expect(client.get).toHaveBeenCalledTimes(allowedKeys.length);

    // Avanzar más allá de 5000 ms para forzar expiración de L1
    jest.advanceTimersByTime(5001);
    await cache.get('catalog:dashboard');
    expect(client.get).toHaveBeenCalledTimes(allowedKeys.length + 1);
  });

  test('claves fuera de allowlist (ratelimit:ip, guard:llm, dedup:x) nunca entran en L1', async () => {
    const client = createMockRedisClient();
    const cache = new RedisCache({ client, l1Enabled: true, l1TtlMs: 5000 });

    const disallowedKeys = ['ratelimit:ip', 'guard:llm', 'dedup:x'];
    for (const key of disallowedKeys) {
      await cache.setEx(key, 60, { v: 1 });
      expect(cache._l1.has(key)).toBe(false);
      await cache.get(key);
      await cache.get(key);
      expect(cache._l1.has(key)).toBe(false);
    }

    expect(client.get).toHaveBeenCalledTimes(disallowedKeys.length * 2);
  });

  test('mutar el objeto retornado por cache.get("catalog:x") no contamina el siguiente HIT de L1', async () => {
    const client = createMockRedisClient();
    const cache = new RedisCache({ client, l1Enabled: true, l1TtlMs: 5000 });

    await cache.setEx('catalog:x', 60, { title: 'Original', nested: { tags: ['a'] } });
    const first = await cache.get('catalog:x');
    first.title = 'MUTATED';
    first.nested.tags.push('injected');

    const second = await cache.get('catalog:x');
    expect(second).toEqual({ title: 'Original', nested: { tags: ['a'] } });
    expect(client.get).toHaveBeenCalledTimes(0);
  });

  test('valores null no hacen negative-caching en L1 y payloads > 256 KB solo van a L2', async () => {
    const client = createMockRedisClient();
    const cache = new RedisCache({ client, l1Enabled: true, l1TtlMs: 5000 });

    // null desde L2 no se guarda en L1
    expect(await cache.get('catalog:missing')).toBeNull();
    expect(cache._l1.has('catalog:missing')).toBe(false);
    expect(await cache.get('catalog:missing')).toBeNull();
    expect(client.get).toHaveBeenCalledTimes(2);

    // setEx con null no se guarda en L1 (y limpia si existía)
    await cache.setEx('catalog:null-test', 60, { ok: true });
    expect(cache._l1.has('catalog:null-test')).toBe(true);
    await cache.setEx('catalog:null-test', 60, null);
    expect(cache._l1.has('catalog:null-test')).toBe(false);

    // Payload > 256 KB se guarda en L2 pero no en L1
    const bigPayload = { data: 'x'.repeat(270 * 1024) };
    await cache.setEx('catalog:big', 60, bigPayload);
    expect(client.store.has('catalog:big')).toBe(true);
    expect(cache._l1.has('catalog:big')).toBe(false);

    // Leerlo desde L2 tampoco debe meterlo en L1
    const readBig = await cache.get('catalog:big');
    expect(readBig.data.length).toBe(270 * 1024);
    expect(cache._l1.has('catalog:big')).toBe(false);
    expect(client.get).toHaveBeenCalledWith('catalog:big');
  });

  test('runWithBypassContext (bypassCache: true) omite L1 en cache.get', async () => {
    const client = createMockRedisClient();
    const cache = new RedisCache({ client, l1Enabled: true, l1TtlMs: 5000 });

    await cache.setEx('catalog:bypass', 60, { source: 'L2' });
    expect(cache._l1.has('catalog:bypass')).toBe(true);

    const val = await runWithBypassContext(() => cache.get('catalog:bypass'));
    expect(val).toEqual({ source: 'L2' });
    expect(client.get).toHaveBeenCalledTimes(1);
    expect(client.get).toHaveBeenCalledWith('catalog:bypass');
  });

  test('del(key), del([k1, k2]), invalidatePrefix("catalog:"), clear() y disconnect() limpian _l1 sincrónicamente', async () => {
    const client = createMockRedisClient();
    const cache = new RedisCache({ client, l1Enabled: true, l1TtlMs: 5000 });

    await cache.setEx('catalog:1', 60, { id: 1 });
    await cache.setEx('catalog:2', 60, { id: 2 });
    await cache.setEx('catalog:3', 60, { id: 3 });
    await cache.setEx('catalog:4', 60, { id: 4 });
    await cache.setEx('rag:route:keep', 60, { slug: 'keep' });

    const delSinglePromise = cache.del('catalog:1');
    expect(cache._l1.has('catalog:1')).toBe(false);
    await delSinglePromise;

    const delBatchPromise = cache.del(['catalog:2', 'catalog:3']);
    expect(cache._l1.has('catalog:2')).toBe(false);
    expect(cache._l1.has('catalog:3')).toBe(false);
    await delBatchPromise;
    expect(cache._l1.has('catalog:4')).toBe(true);
    expect(cache._l1.has('rag:route:keep')).toBe(true);

    const invPromise = cache.invalidatePrefix('catalog:');
    expect(cache._l1.has('catalog:4')).toBe(false);
    expect(cache._l1.has('rag:route:keep')).toBe(true);
    await invPromise;

    cache.clear();
    expect(cache._l1.size).toBe(0);

    await cache.setEx('rag:route:bye', 60, { slug: 'bye' });
    expect(cache._l1.has('rag:route:bye')).toBe(true);
    const discPromise = cache.disconnect();
    expect(cache._l1.size).toBe(0);
    await discPromise;
    expect(client.quit).toHaveBeenCalledTimes(1);
  });
});

// ─── 2. Neo4jTenantRouter sin doble JSON.stringify + fix invalidateRouteCache ─

describe('2. Neo4jTenantRouter sin doble JSON.stringify + invalidateRouteCache', () => {
  test('_cacheRouteEntry guarda objeto plano (no doble string) y resolveRoute lee objeto nuevo y string legado', async () => {
    const client = createMockRedisClient();
    const cache = new RedisCache({ client, l1Enabled: true, l1TtlMs: 5000 });
    const setExSpy = jest.spyOn(cache, 'setEx');

    const routeObj = {
      rag_id: 'rag-123',
      slug: 'ciberseguridad',
      target_db: 'render_community',
      status: 'ACTIVE',
      size_bytes: 1024,
      node_count: 10,
      visibility: 'public',
      creator_id: 'u-1',
      db_engine: 'Neo4j',
    };

    const mockSupabase = {
      rpc: jest.fn(async () => ({ data: routeObj, error: null })),
      from: jest.fn(),
    };

    const router = new Neo4jTenantRouter({
      supabase: mockSupabase,
      redisCache: cache,
      logger: createSilentLogger(),
    });

    const first = await router.resolveRoute('ciberseguridad');
    expect(first).toEqual(routeObj);

    // Verifica que pasó objeto plano a setEx (no string JSON)
    expect(setExSpy).toHaveBeenCalledWith('rag:route:ciberseguridad', 300, routeObj);
    expect(setExSpy).toHaveBeenCalledWith('rag:route:rag-123', 300, routeObj);
    expect(typeof setExSpy.mock.calls[0][2]).toBe('object');
    expect(JSON.parse(client.store.get('rag:route:ciberseguridad'))).toEqual(routeObj);

    // Lectura de objeto nuevo (L1/L2)
    mockSupabase.rpc.mockClear();
    const cachedNew = await router.resolveRoute('ciberseguridad');
    expect(cachedNew).toEqual(routeObj);
    expect(mockSupabase.rpc).not.toHaveBeenCalled();

    // Lectura retrocompatible de string JSON doblemente serializado (legado en Upstash)
    client.store.set('rag:route:legado', JSON.stringify(JSON.stringify({ rag_id: 'rag-leg', slug: 'legado' })));
    const cachedLegacy = await router.resolveRoute('legado');
    expect(cachedLegacy).toEqual({ rag_id: 'rag-leg', slug: 'legado' });
    expect(mockSupabase.rpc).not.toHaveBeenCalled();
  });

  test('invalidateRouteCache("ciberseguridad", "rag-123") elimina ambas claves en Redis y L1', async () => {
    const client = createMockRedisClient();
    const cache = new RedisCache({ client, l1Enabled: true, l1TtlMs: 5000 });
    const entry = { rag_id: 'rag-123', slug: 'ciberseguridad', status: 'ACTIVE' };

    const router = new Neo4jTenantRouter({
      supabase: { rpc: jest.fn(), from: jest.fn() },
      redisCache: cache,
      logger: createSilentLogger(),
    });

    await router._cacheRouteEntry(entry);
    expect(client.store.has('rag:route:ciberseguridad')).toBe(true);
    expect(client.store.has('rag:route:rag-123')).toBe(true);
    expect(cache._l1.has('rag:route:ciberseguridad')).toBe(true);
    expect(cache._l1.has('rag:route:rag-123')).toBe(true);

    await router.invalidateRouteCache('ciberseguridad', 'rag-123');

    expect(client.del).toHaveBeenCalledWith('rag:route:ciberseguridad', 'rag:route:rag-123');
    expect(client.store.has('rag:route:ciberseguridad')).toBe(false);
    expect(client.store.has('rag:route:rag-123')).toBe(false);
    expect(cache._l1.has('rag:route:ciberseguridad')).toBe(false);
    expect(cache._l1.has('rag:route:rag-123')).toBe(false);
  });
});

// ─── 3. Lua Dual incrementDualWindow + ragTenantProtection + RagQueryCache ────

describe('3. Lua Dual incrementDualWindow + ragTenantProtection + RagQueryCacheService', () => {
  afterEach(() => {
    resetRuntimeProtectionPolicy();
    jest.restoreAllMocks();
  });

  test('1 solo eval cuando IP y nodo están bajo límite', async () => {
    const client = createMockRedisClient();
    const cache = new RedisCache({ client });
    const mw = createRagScopedRateLimiter({
      enforceInTest: true,
      windowMs: 60000,
      maxPerIp: 5,
      maxPerRag: 10,
      scope: 'query',
      redisCache: cache,
    });

    const req = { params: { id: 'rag-1' }, ip: '::ffff:1.2.3.4' };
    const res = createMockRes();
    const next = jest.fn();

    await mw(req, res, next);

    expect(next).toHaveBeenCalledTimes(1);
    expect(client.eval).toHaveBeenCalledTimes(1);
    expect(client.counters.get('rag:rl:query:ip:rag-1:1.2.3.4')).toBe(1);
    expect(client.counters.get('rag:rl:query:node:rag-1')).toBe(1);
  });

  test('cortocircuito anti-noisy-neighbor: ipCount > maxPerIp devuelve 429 RAG_IP_RATE_LIMIT_EXCEEDED sin incrementar nodeKey', async () => {
    const client = createMockRedisClient();
    client.counters.set('rag:rl:query:ip:rag-1:9.9.9.9', 2); // siguiente será 3 > 2
    client.counters.set('rag:rl:query:node:rag-1', 5);
    const cache = new RedisCache({ client });
    const mw = createRagScopedRateLimiter({
      enforceInTest: true,
      windowMs: 60000,
      maxPerIp: 2,
      maxPerRag: 100,
      scope: 'query',
      redisCache: cache,
    });

    const req = { params: { id: 'rag-1' }, ip: '9.9.9.9' };
    const res = createMockRes();
    const next = jest.fn();

    await mw(req, res, next);

    expect(client.eval).toHaveBeenCalledTimes(1);
    expect(next).not.toHaveBeenCalled();
    expect(res.status).toHaveBeenCalledWith(429);
    expect(res.body.code).toBe('RAG_IP_RATE_LIMIT_EXCEEDED');
    expect(client.counters.get('rag:rl:query:node:rag-1')).toBe(5);
  });

  test('bloquea con 429 RAG_NODE_BURST_LIMIT_EXCEEDED cuando nodeCount > maxPerRag', async () => {
    const client = createMockRedisClient();
    client.counters.set('rag:rl:query:node:rag-hot', 10); // siguiente será 11 > 10
    const cache = new RedisCache({ client });
    const mw = createRagScopedRateLimiter({
      enforceInTest: true,
      windowMs: 60000,
      maxPerIp: 20,
      maxPerRag: 10,
      scope: 'query',
      redisCache: cache,
    });

    const req = { params: { id: 'rag-hot' }, ip: '10.0.0.1' };
    const res = createMockRes();
    const next = jest.fn();

    await mw(req, res, next);

    expect(client.eval).toHaveBeenCalledTimes(1);
    expect(next).not.toHaveBeenCalled();
    expect(res.status).toHaveBeenCalledWith(429);
    expect(res.body.code).toBe('RAG_NODE_BURST_LIMIT_EXCEEDED');
  });

  test('fallback sin .eval() y fallback con mock legado { incrementWindow }', async () => {
    // Caso A: Cliente Redis sin eval()
    const noEvalClient = createMockRedisClient();
    delete noEvalClient.eval;
    const cacheNoEval = new RedisCache({ client: noEvalClient });

    const r1 = await cacheNoEval.incrementDualWindow('ip:a', 'node:a', 60, 1);
    expect(r1).toEqual({ ipCount: 1, nodeCount: 1 });
    expect(noEvalClient.expire).toHaveBeenCalledTimes(2);

    const r2 = await cacheNoEval.incrementDualWindow('ip:a', 'node:a', 60, 1);
    expect(r2).toEqual({ ipCount: 2, nodeCount: -1 });
    expect(noEvalClient.incr).toHaveBeenCalledWith('node:a');
    expect(noEvalClient.incr.mock.calls.filter(([k]) => k === 'node:a')).toHaveLength(1);

    // Caso B: Mock legado solo con incrementWindow()
    const legacyRedis = {
      incrementWindow: jest.fn(async (key) => (key.includes(':ip:') ? 5 : 1)),
    };
    const mwLegacy = createRagScopedRateLimiter({
      enforceInTest: true,
      windowMs: 60000,
      maxPerIp: 3,
      maxPerRag: 100,
      scope: 'query',
      redisCache: legacyRedis,
    });
    const resLegacy = createMockRes();
    const nextLegacy = jest.fn();
    await mwLegacy({ params: { id: 'rag-leg' }, ip: '8.8.8.8' }, resLegacy, nextLegacy);

    expect(legacyRedis.incrementWindow).toHaveBeenCalledTimes(1); // No llamó nodeKey por cortocircuito
    expect(resLegacy.status).toHaveBeenCalledWith(429);
    expect(resLegacy.body.code).toBe('RAG_IP_RATE_LIMIT_EXCEEDED');
    expect(nextLegacy).not.toHaveBeenCalled();

    // Caso C: Mock legado bajo límite incrementa ambas ventanas
    const legacyOkRedis = {
      incrementWindow: jest.fn(async () => 1),
    };
    const mwLegacyOk = createRagScopedRateLimiter({
      enforceInTest: true,
      windowMs: 60000,
      maxPerIp: 3,
      maxPerRag: 100,
      scope: 'query',
      redisCache: legacyOkRedis,
    });
    const nextOk = jest.fn();
    await mwLegacyOk({ params: { id: 'rag-leg' }, ip: '8.8.8.8' }, createMockRes(), nextOk);
    expect(legacyOkRedis.incrementWindow).toHaveBeenCalledTimes(2);
    expect(nextOk).toHaveBeenCalledTimes(1);
  });

  test('RagQueryCacheService almacena arrays sin doble JSON.stringify y lee tanto arrays como strings legados', async () => {
    const client = createMockRedisClient();
    const cache = new RedisCache({ client, l1Enabled: true, l1TtlMs: 5000 });
    const setExSpy = jest.spyOn(cache, 'setEx');
    const svc = new RagQueryCacheService({ redisCache: cache });

    const vec = [0.1, 0.2, 0.3];
    const computedVec = await svc.getOrComputeEmbedding('text-embedding-3-small', 'hola', async () => vec);
    expect(computedVec).toEqual(vec);
    expect(Array.isArray(setExSpy.mock.calls[0][2])).toBe(true);
    expect(setExSpy.mock.calls[0][2]).toEqual(vec);

    // Hit directo desde array (L1/L2)
    const cachedVec = await svc.getOrComputeEmbedding('text-embedding-3-small', 'hola', async () => [9, 9]);
    expect(cachedVec).toEqual(vec);

    // Lectura de embedding legado doblemente serializado
    const legacyEmbRedis = {
      get: jest.fn(async () => JSON.stringify([0.4, 0.5])),
      setEx: jest.fn(),
    };
    const legacyEmbSvc = new RagQueryCacheService({ redisCache: legacyEmbRedis });
    expect(await legacyEmbSvc.getOrComputeEmbedding('m', 'q', async () => [1])).toEqual([0.4, 0.5]);
    expect(legacyEmbRedis.setEx).not.toHaveBeenCalled();

    // Contexto: escritura de array puro
    const ctxArr = [{ text: 'doc 1', score: 0.9 }];
    setExSpy.mockClear();
    const computedCtx = await svc.getOrComputeContext('rag-1', 5, 'pregunta', async () => ctxArr);
    expect(computedCtx).toEqual(ctxArr);
    expect(Array.isArray(setExSpy.mock.calls[0][2])).toBe(true);
    expect(setExSpy.mock.calls[0][2]).toEqual(ctxArr);

    // Contexto: lectura de string legado
    const legacyCtxRedis = {
      get: jest.fn(async () => JSON.stringify([{ text: 'legacy' }])),
      setEx: jest.fn(),
    };
    const legacyCtxSvc = new RagQueryCacheService({ redisCache: legacyCtxRedis });
    expect(await legacyCtxSvc.getOrComputeContext('rag-1', 5, 'pregunta', async () => [])).toEqual([{ text: 'legacy' }]);
    expect(legacyCtxRedis.setEx).not.toHaveBeenCalled();
  });
});

// ─── 4. Throttle adaptativo en mcpSessionContext.touchSession + control MCP ───

describe('4. Throttle adaptativo en mcpSessionContext.touchSession + control_ConsumirRagServidorMCP', () => {
  afterEach(() => {
    jest.useRealTimers();
    jest.restoreAllMocks();
  });

  test('múltiples touchSession dentro de effectiveThrottleMs omiten get y setEx; tras fallo transitorio reintenta', async () => {
    jest.useFakeTimers();
    jest.setSystemTime(new Date('2026-12-28T12:00:00Z'));

    const mockRedis = {
      get: jest.fn(async () => ({ id: 'sess-1', rag_id: 'rag-1', status: 'active' })),
      setEx: jest.fn(async () => true),
      del: jest.fn(async () => 1),
    };
    const mockSupabase = {
      from: jest.fn(() => ({
        upsert: jest.fn(async () => ({ error: null })),
        update: jest.fn(() => ({ eq: jest.fn(async () => ({ error: null })) })),
        select: jest.fn(() => createQueryChain({ data: null, error: null })),
      })),
    };

    // ttlSeconds = 9 => ttlMs = 9000 => effectiveThrottleMs = min(60000, max(1000, 3000)) = 3000 ms
    const store = new McpSessionStore({
      redisCache: mockRedis,
      supabaseClient: mockSupabase,
      logger: createSilentLogger(),
      ttlSeconds: 9,
    });

    const meta = await store.registerSession({
      sessionId: 'sess-1',
      ragId: 'rag-1',
      transport: { close: jest.fn() },
    });

    mockRedis.get.mockClear();
    mockRedis.setEx.mockClear();

    // Ráfaga dentro del throttle (0ms, 1000ms, 2500ms < 3000ms)
    await store.touchSession('sess-1', meta);
    jest.advanceTimersByTime(1000);
    await store.touchSession('sess-1', meta);
    jest.advanceTimersByTime(1500);
    await store.touchSession('sess-1', meta);

    expect(mockRedis.get).not.toHaveBeenCalled();
    expect(mockRedis.setEx).not.toHaveBeenCalled();

    // Cumplido effectiveThrottleMs (3000ms), simular fallo transitorio de setEx
    jest.advanceTimersByTime(500);
    mockRedis.setEx.mockRejectedValueOnce(new Error('redis timeout'));
    await store.touchSession('sess-1', meta);

    expect(mockRedis.get).not.toHaveBeenCalled(); // Reutilizó knownMetadata
    expect(mockRedis.setEx).toHaveBeenCalledTimes(1);

    // lastRedisHeartbeat NO avanzó => siguiente llamada inmediata (sin esperar 3000ms) reintenta
    const localAfterFail = store.getLocalTransport('sess-1');
    expect(localAfterFail.lastRedisHeartbeat).toBe(Date.parse('2026-12-28T12:00:00Z'));

    mockRedis.setEx.mockResolvedValueOnce(true);
    await store.touchSession('sess-1', meta);
    expect(mockRedis.setEx).toHaveBeenCalledTimes(2);
    expect(store.getLocalTransport('sess-1').lastRedisHeartbeat).toBe(Date.now());
  });

  test('control_ConsumirRagServidorMCP.procesarMensajeRpc pasa metadata ya leída a touchSession', async () => {
    const metadata = { id: 'sess-rpc', rag_id: 'rag-1', status: 'active' };
    const handlePostMessage = jest.fn(async () => {});
    const mockSessionStore = {
      getSession: jest.fn(async () => ({
        local: { ragId: 'rag-1', userId: 'u-1', apiKeyId: null, transport: { handlePostMessage } },
        metadata,
      })),
      touchSession: jest.fn(async () => {}),
      run: jest.fn(async (_ctx, fn) => fn()),
    };

    const control = new ControlConsumirRagServidorMCP({
      sessionStore: mockSessionStore,
      logger: createSilentLogger(),
      ragNodeRepository: {},
      ragConfigRepository: {},
      mcpToolRepository: {},
    });

    const req = { body: { jsonrpc: '2.0', method: 'tools/list', id: 1 } };
    const res = createMockRes();
    await control.procesarMensajeRpc('sess-rpc', req, res);

    expect(mockSessionStore.touchSession).toHaveBeenCalledTimes(1);
    expect(mockSessionStore.touchSession).toHaveBeenCalledWith('sess-rpc', metadata);
    expect(handlePostMessage).toHaveBeenCalledTimes(1);
  });
});

// ─── 5. CatalogReadCacheProxy Singleflight + _invalidationEpoch ───────────────

describe('5. CatalogReadCacheProxy Singleflight + _invalidationEpoch', () => {
  test('30 llamadas concurrentes en frío ejecutan fetcher y cache.get exactamente 1 vez, y mutar resultados no contamina', async () => {
    const cache = {
      get: jest.fn(async () => null),
      setEx: jest.fn(async () => true),
      invalidatePrefix: jest.fn(async () => 0),
    };
    const proxy = new CatalogReadCacheProxy({ cache });

    let resolveFetch;
    let notifyFetchStarted;
    const fetchStarted = new Promise((resolve) => {
      notifyFetchStarted = resolve;
    });
    const fetcher = jest.fn(() => {
      notifyFetchStarted();
      return new Promise((resolve) => {
        resolveFetch = resolve;
      });
    });

    const promises = Array.from({ length: 30 }, () => proxy.getOrFetchRagsDashboard(fetcher));

    await fetchStarted;
    resolveFetch([{ id: 'rag-1', tags: ['alpha'] }]);

    const results = await Promise.all(promises);
    expect(fetcher).toHaveBeenCalledTimes(1);
    expect(cache.get).toHaveBeenCalledTimes(1);
    expect(cache.setEx).toHaveBeenCalledTimes(1);

    // Mutar leader (0) y follower (15)
    results[0].push({ id: 'evil' });
    results[0][0].tags.push('hack');
    results[15][0].tags.push('follower-mutation');

    for (let i = 1; i < results.length; i += 1) {
      if (i === 15) continue;
      expect(results[i]).toEqual([{ id: 'rag-1', tags: ['alpha'] }]);
    }
  });

  test('invalidateCatalog() mientras fetcher está en vuelo impide que resultado viejo llame cache.setEx', async () => {
    const cache = {
      get: jest.fn(async () => null),
      setEx: jest.fn(async () => true),
      invalidatePrefix: jest.fn(async () => 1),
    };
    const proxy = new CatalogReadCacheProxy({ cache });

    let resolveStale;
    let notifyStaleStarted;
    const staleStarted = new Promise((resolve) => {
      notifyStaleStarted = resolve;
    });
    const staleFetcher = jest.fn(() => {
      notifyStaleStarted();
      return new Promise((resolve) => {
        resolveStale = resolve;
      });
    });

    const pending = proxy.getOrFetchRagsDashboard(staleFetcher);
    await staleStarted;

    await proxy.invalidateCatalog();
    expect(cache.invalidatePrefix).toHaveBeenCalledWith('catalog:');

    resolveStale([{ id: 'stale-rag' }]);
    const res = await pending;
    expect(res).toEqual([{ id: 'stale-rag' }]);
    expect(cache.setEx).not.toHaveBeenCalled();
  });

  test('fetcher retornando null (404) o rechazando limpia _inFlight y no cachea null', async () => {
    const cache = {
      get: jest.fn(async () => null),
      setEx: jest.fn(async () => true),
      invalidatePrefix: jest.fn(async () => 0),
    };
    const proxy = new CatalogReadCacheProxy({ cache });

    // Caso null (404 en getOrFetchRagDetail)
    const nullRes = await proxy.getOrFetchRagDetail('missing-id', async () => null);
    expect(nullRes).toBeNull();
    expect(cache.setEx).not.toHaveBeenCalled();
    expect(proxy._inFlight.size).toBe(0);

    // Caso error
    await expect(
      proxy.getOrFetchRagDetail('err-id', async () => {
        throw new Error('boom');
      })
    ).rejects.toThrow('boom');
    expect(proxy._inFlight.size).toBe(0);

    // Siguiente llamada vuelve a intentar fetcher normalmente
    const recovered = await proxy.getOrFetchRagDetail('err-id', async () => ({ id: 'err-id', ok: true }));
    expect(recovered).toEqual({ id: 'err-id', ok: true });
    expect(cache.setEx).toHaveBeenCalledTimes(1);
    expect(proxy._inFlight.size).toBe(0);
  });
});

// ─── 6. Dashboard 1A: normalizeDashboardPublicConfig, Overlay, campaignMap, Rankings ─

describe('6. Dashboard 1A (normalizeDashboardPublicConfig, Overlay, campaignMap y Rankings)', () => {
  afterEach(() => {
    catalogReadCacheProxy._inFlight.clear();
    jest.restoreAllMocks();
  });

  test('normalizeDashboardPublicConfig soporta objeto/array, limpia adv_*, omite nulls, bloquea storageTier/inferenceModel y preserva advanced anidado', () => {
    // PostgREST alias como array con nulls y campos prohibidos inyectados accidentalmente
    const postgrestArray = [{
      id: 'cfg-1',
      inference_model: 'gpt-4o',
      embedding_model: 'text-embedding-3-small',
      privacy_mode: 'NONE',
      adv_pricingModel: 'paid',
      adv_pricePerCall: null,
      adv_license: 'MIT',
      adv_isAgnostic: false,
      adv_dailyChatLimitPerUser: 25,
      adv_ingestionProvider: 'openai',
      adv_ingestionModel: null,
      adv_storageTier: 'render_community',
      adv_inferenceModel: { provider: 'openai', model: 'gpt-4o' },
    }];

    const normalized = ragNodeRepository.normalizeDashboardPublicConfig(postgrestArray);
    expect(normalized).toEqual({
      id: 'cfg-1',
      inference_model: 'gpt-4o',
      embedding_model: 'text-embedding-3-small',
      privacy_mode: 'NONE',
      advanced: {
        pricingModel: 'paid',
        license: 'MIT',
        isAgnostic: false,
        dailyChatLimitPerUser: 25,
        ingestionModel: { provider: 'openai' },
      },
    });
    expect(Object.keys(normalized).some((k) => k.startsWith('adv_'))).toBe(false);
    expect(normalized.advanced.pricePerCall).toBeUndefined();
    expect(normalized.advanced.storageTier).toBeUndefined();
    expect(normalized.advanced.inferenceModel).toBeUndefined();

    // La proyección SQL tampoco contiene storageTier ni inferenceModel en advanced
    expect(RAG_DASHBOARD_PUBLIC_CONFIG_FIELDS).not.toMatch(/storageTier|inferenceModel/);

    // Objeto plano sin ingestionModel cuando ambos alias son null
    const normalizedObj = ragNodeRepository.normalizeDashboardPublicConfig({
      id: 'cfg-2',
      inference_model: 'gpt-4o',
      embedding_model: 'text-embedding-3-small',
      privacy_mode: 'NONE',
      adv_pricingModel: 'free',
      adv_ingestionProvider: null,
      adv_ingestionModel: null,
    });
    expect(normalizedObj.advanced).toEqual({ pricingModel: 'free' });

    // Caso MockQueryBuilder: advanced ya anidado
    const mockNested = {
      id: 'cfg-3',
      inference_model: 'gpt-4o',
      embedding_model: 'text-embedding-3-small',
      privacy_mode: 'NONE',
      advanced: {
        pricingModel: 'free',
        storageTier: 'byodb',
        inferenceModel: { provider: 'openai', model: 'gpt-4o', apiKey: 'secret' },
      },
    };
    const normalizedNested = ragNodeRepository.normalizeDashboardPublicConfig(mockNested);
    expect(normalizedNested.advanced).toBe(mockNested.advanced);

    // Tras sanitizeRagNode para no-owner, storageTier/inferenceModel/apiKey jamás se filtran
    const sanitized = sanitizeRagNode({ id: 'r1', config: normalizedNested }, { isOwner: false });
    expect(sanitized.config.advanced).toEqual({ pricingModel: 'free' });
    expect(sanitized.config.advanced.storageTier).toBeUndefined();
    expect(sanitized.config.advanced.inferenceModel).toBeUndefined();
  });

  test('RagNodeController.getDashboard: invitado, usuario sin RAGs propios (0 enrichment queries) y creador con RAG público + privado sin contaminar snapshot público', async () => {
    const publicSnapshotRows = [
      {
        id: 'rag-pub-creator',
        creator_id: 'creator-1',
        title: 'Pub Creator',
        visibility: 'public',
        created_at: '2026-12-20T10:00:00Z',
        config: {
          id: 'cfg-pub',
          inference_model: 'gpt-4o',
          embedding_model: 'text-embedding-3-small',
          advanced: { pricingModel: 'paid' },
        },
        dataSources: [{ id: 'ds-pub', status: 'completed' }],
        tools: [{ id: 't-pub', name: 'tool-pub', status: 'PROMOTED' }],
      },
      {
        id: 'rag-pub-other',
        creator_id: 'other-user',
        title: 'Pub Other',
        visibility: 'public',
        created_at: '2026-12-19T10:00:00Z',
        config: {
          id: 'cfg-other',
          inference_model: 'gpt-4o',
          embedding_model: 'text-embedding-3-small',
          advanced: { pricingModel: 'free' },
        },
        dataSources: [],
        tools: [],
      },
    ];

    const ownerRows = [
      {
        ...publicSnapshotRows[0],
        config: {
          id: 'cfg-pub',
          inference_model: 'gpt-4o',
          embedding_model: 'text-embedding-3-small',
          advanced: { pricingModel: 'paid', storageTier: 'byodb' },
        },
        dataSources: [{ id: 'ds-pub', status: 'completed', error: 'last err' }],
        tools: [{ id: 't-pub', name: 'tool-pub', mcp_url: 'https://owner.mcp', status: 'PROMOTED' }],
      },
      {
        id: 'rag-priv-creator',
        creator_id: 'creator-1',
        title: 'Priv Creator',
        visibility: 'private',
        created_at: '2026-12-21T10:00:00Z',
        config: {
          id: 'cfg-priv',
          inference_model: 'gpt-4o',
          embedding_model: 'text-embedding-3-small',
          advanced: { storageTier: 'render_community' },
        },
        dataSources: [{ id: 'ds-priv', status: 'error', error: 'priv err' }],
        tools: [{ id: 't-priv', name: 'tool-priv', mcp_url: 'https://priv.mcp', status: 'PROMOTED' }],
      },
    ];

    const publicCacheStore = new Map();
    const getSpy = jest.spyOn(catalogReadCacheProxy.cache, 'get').mockImplementation(async (k) => publicCacheStore.get(k) ?? null);
    jest.spyOn(catalogReadCacheProxy.cache, 'setEx').mockImplementation(async (k, _t, v) => {
      publicCacheStore.set(k, structuredClone(v));
      return true;
    });

    const findPublicSpy = jest.spyOn(ragNodeRepository, 'findPublicDashboardRows').mockResolvedValue(publicSnapshotRows);
    const findOwnedSpy = jest.spyOn(ragNodeRepository, 'findOwnedDashboardRows');
    const enrichSpy = jest.spyOn(ragNodeRepository, 'fetchDashboardEnrichmentMaps').mockResolvedValue({
      forksMap: {},
      evalMap: {},
      campaignMap: {},
      mcpMap: {},
    });

    // 1. Invitado (req sin user): pobla caché pública con vista isOwner: false
    const resGuest1 = createMockRes();
    await RagNodeController.getDashboard({}, resGuest1, jest.fn());
    expect(resGuest1.statusCode).toBe(200);
    expect(resGuest1.body.data).toHaveLength(2);
    expect(resGuest1.body.data[0].tools[0].mcp_url).toBeUndefined();
    expect(resGuest1.body.data[0].config.advanced.storageTier).toBeUndefined();
    expect(findPublicSpy).toHaveBeenCalledTimes(1);
    expect(enrichSpy).toHaveBeenCalledTimes(1);

    // 2. Usuario autenticado sin RAGs propios: reutiliza caché pública y 0 llamadas a fetchDashboardEnrichmentMaps
    findOwnedSpy.mockResolvedValueOnce([]);
    enrichSpy.mockClear();
    const resConsumer = createMockRes();
    await RagNodeController.getDashboard({ user: { id: 'consumer-no-rags' } }, resConsumer, jest.fn());
    expect(resConsumer.statusCode).toBe(200);
    expect(resConsumer.body.data).toHaveLength(2);
    expect(findPublicSpy).toHaveBeenCalledTimes(1);
    expect(enrichSpy).not.toHaveBeenCalled();

    // 3. Creador autenticado con 1 RAG público y 1 privado: vista isOwner: true sin contaminar caché público
    findOwnedSpy.mockResolvedValueOnce(ownerRows);
    enrichSpy.mockClear();
    const resCreator = createMockRes();
    await RagNodeController.getDashboard({ user: { id: 'creator-1' } }, resCreator, jest.fn());
    expect(resCreator.statusCode).toBe(200);
    expect(resCreator.body.data).toHaveLength(3);
    expect(enrichSpy).toHaveBeenCalledTimes(1);
    expect(enrichSpy).toHaveBeenCalledWith(['rag-pub-creator', 'rag-priv-creator']);

    const privNode = resCreator.body.data.find((r) => r.id === 'rag-priv-creator');
    const pubOwnerNode = resCreator.body.data.find((r) => r.id === 'rag-pub-creator');
    const pubOtherNode = resCreator.body.data.find((r) => r.id === 'rag-pub-other');
    expect(privNode.tools[0].mcp_url).toBe('https://priv.mcp');
    expect(privNode.config.advanced.storageTier).toBe('render_community');
    expect(pubOwnerNode.tools[0].mcp_url).toBe('https://owner.mcp');
    expect(pubOwnerNode.config.advanced.storageTier).toBe('byodb');
    expect(pubOtherNode.config.advanced.storageTier).toBeUndefined();

    // 4. Siguiente invitado recibe snapshot público intacto (ni privado ni campos owner)
    const resGuest2 = createMockRes();
    await RagNodeController.getDashboard({}, resGuest2, jest.fn());
    expect(resGuest2.body.data).toHaveLength(2);
    expect(resGuest2.body.data.find((r) => r.id === 'rag-priv-creator')).toBeUndefined();
    expect(resGuest2.body.data[0].tools[0].mcp_url).toBeUndefined();
    expect(resGuest2.body.data[0].config.advanced.storageTier).toBeUndefined();
    expect(getSpy).toHaveBeenCalled();
  });

  test('campaignMap en fetchDashboardEnrichmentMaps y getTopCompetitions prioriza campaña activa/más reciente sin sobrescribir con antigua', async () => {
    const campaignsOrderedDesc = [
      { id: 'camp-new-ended', rag_id: 'rag-a', status: 'ended', end_date: '2026-12-20T00:00:00Z' },
      { id: 'camp-old-ended', rag_id: 'rag-a', status: 'ended', end_date: '2026-11-01T00:00:00Z' },
      { id: 'camp-new-draft', rag_id: 'rag-b', status: 'ended', end_date: '2026-12-18T00:00:00Z' },
      { id: 'camp-mid-active', rag_id: 'rag-b', status: 'active', end_date: '2027-01-15T00:00:00Z' },
      { id: 'camp-old-active', rag_id: 'rag-b', status: 'active', end_date: '2026-10-01T00:00:00Z' },
    ];

    const hadOwnRpc = Object.prototype.hasOwnProperty.call(supabase, 'rpc');
    const origRpc = supabase.rpc;
    const hadOwnFrom = Object.prototype.hasOwnProperty.call(supabase, 'from');
    const origFrom = supabase.from;

    supabase.rpc = jest.fn(async (fnName) => {
      if (fnName === 'get_fork_counts') return { data: [], error: null };
      if (fnName === 'get_top_competitions') {
        return {
          data: [
            { id: 'rag-a', creator_id: 'u-1', title: 'RAG A', tools: [] },
            { id: 'rag-b', creator_id: 'u-2', title: 'RAG B', tools: [] },
          ],
          error: null,
        };
      }
      return { data: [], error: null };
    });

    supabase.from = jest.fn((table) => {
      if (table === 'campaigns') return createQueryChain({ data: campaignsOrderedDesc, error: null });
      return createQueryChain({ data: [], error: null });
    });

    try {
      const { campaignMap } = await ragNodeRepository.fetchDashboardEnrichmentMaps(['rag-a', 'rag-b']);
      expect(campaignMap['rag-a'].id).toBe('camp-new-ended');
      expect(campaignMap['rag-b'].id).toBe('camp-mid-active');

      const topComps = await RagCrudService.getTopCompetitions(4);
      const compA = topComps.find((r) => r.id === 'rag-a');
      const compB = topComps.find((r) => r.id === 'rag-b');
      expect(compA.activeCampaign.id).toBe('camp-new-ended');
      expect(compB.activeCampaign.id).toBe('camp-mid-active');
    } finally {
      if (hadOwnRpc) supabase.rpc = origRpc;
      else delete supabase.rpc;
      if (hadOwnFrom) supabase.from = origFrom;
      else delete supabase.from;
    }
  });

  test('RagNodeController.getTopCompetitions y getTopTrending delegan efectivamente en CatalogReadCacheProxy', async () => {
    const compResult = [{ id: 'comp-1' }];
    const trendResult = [{ id: 'trend-1' }];

    const compCacheSpy = jest
      .spyOn(catalogReadCacheProxy, 'getOrFetchTopCompetitions')
      .mockImplementation(async (_limit, fetcher) => fetcher());
    const trendCacheSpy = jest
      .spyOn(catalogReadCacheProxy, 'getOrFetchTopTrending')
      .mockImplementation(async (_limit, fetcher) => fetcher());

    const ctrlCompSpy = jest
      .spyOn(control_CrearConfigurarNodoRAG, 'obtenerTopCompetitions')
      .mockResolvedValue(compResult);
    const ctrlTrendSpy = jest
      .spyOn(control_CrearConfigurarNodoRAG, 'obtenerTopTrending')
      .mockResolvedValue(trendResult);

    const resComp = createMockRes();
    await RagNodeController.getTopCompetitions({ query: { limit: '6' } }, resComp, jest.fn());
    expect(compCacheSpy).toHaveBeenCalledWith(6, expect.any(Function));
    expect(ctrlCompSpy).toHaveBeenCalledWith(6);
    expect(resComp.body).toEqual({
      message: 'Top competitions obtenidos exitosamente.',
      count: 1,
      data: compResult,
    });

    const resTrend = createMockRes();
    await RagNodeController.getTopTrending({ query: { limit: '8' } }, resTrend, jest.fn());
    expect(trendCacheSpy).toHaveBeenCalledWith(8, expect.any(Function));
    expect(ctrlTrendSpy).toHaveBeenCalledWith(8);
    expect(resTrend.body).toEqual({
      message: 'Top trending obtenidos exitosamente.',
      count: 1,
      data: trendResult,
    });
  });
});
