/**
 * @file phase14.resilienceAndRetention.test.js
 * @description Suites adversariales de Fase 2 (Sprint 2.5):
 *   1. Timeouts LLM, AbortSignal y fetchStream idle timeout (D10)
 *   2. Retiro de verifyConnection en hot-path de RetrievalStrategies y McpRagCommands (D10)
 *   3. Tiering express.json (5mb vs 1mb) y createGracefulShutdown (D11)
 *   4. Retención operativa (storageRetentionCron) y analyticsAggregator (D16)
 */

'use strict';

process.env.NODE_ENV = 'test';

const request = require('supertest');

const supabase = require('../lib/supabase');
const maintenanceRepository = require('../repositories/MaintenanceRepository');
const { fetchWithRetry, fetchStream } = require('../services/llm/shared');
const { deepseekChat } = require('../services/llm/deepseek');
const { claudeChatWithTools } = require('../services/llm/claude');
const { geminiChat } = require('../services/llm/gemini');
const { VectorRetrievalStrategy } = require('../services/chat/RetrievalStrategies');
const { SearchContextCommand } = require('../services/mcp/McpRagCommands');
const { ragQueryCacheService } = require('../middleware/ragTenantProtection');
const analyticsAggregator = require('../cron/analyticsAggregator');
const storageRetentionCron = require('../cron/storageRetentionCron');
const app = require('../index');

function createAbortError(message = 'The operation was aborted.') {
  const err = new Error(message);
  err.name = 'AbortError';
  return err;
}

function createTimeoutError(message = 'The operation timed out.') {
  const err = new Error(message);
  err.name = 'TimeoutError';
  return err;
}

describe('Phase 14 — Resilience, Graceful Shutdown & Retention (D10 / D11 / D16)', () => {
  const originalFetch = globalThis.fetch;
  const originalNodeEnv = process.env.NODE_ENV;
  const originalTimeoutEnv = process.env.LLM_REQUEST_TIMEOUT_MS;
  const originalDryRun = process.env.DRY_RUN;

  beforeEach(() => {
    jest.restoreAllMocks();
    globalThis.fetch = originalFetch;
    process.env.NODE_ENV = 'test';
    if (originalTimeoutEnv === undefined) {
      delete process.env.LLM_REQUEST_TIMEOUT_MS;
    } else {
      process.env.LLM_REQUEST_TIMEOUT_MS = originalTimeoutEnv;
    }
    if (originalDryRun === undefined) {
      delete process.env.DRY_RUN;
    } else {
      process.env.DRY_RUN = originalDryRun;
    }
    jest.spyOn(console, 'warn').mockImplementation(() => {});
  });

  afterEach(() => {
    globalThis.fetch = originalFetch;
    process.env.NODE_ENV = originalNodeEnv;
    if (originalTimeoutEnv === undefined) {
      delete process.env.LLM_REQUEST_TIMEOUT_MS;
    } else {
      process.env.LLM_REQUEST_TIMEOUT_MS = originalTimeoutEnv;
    }
    if (originalDryRun === undefined) {
      delete process.env.DRY_RUN;
    } else {
      process.env.DRY_RUN = originalDryRun;
    }
    jest.useRealTimers();
  });

  afterAll(() => {
    if (typeof app.stopMonitoring === 'function') {
      app.stopMonitoring();
    }
  });

  // ── 1. Timeouts LLM y AbortSignal (D10) ──────────────────────────────────
  describe('1. LLM timeouts, AbortSignal & fetchStream idle watchdog (D10)', () => {
    test('fetchWithRetry: aborto por timeout (timeoutMs corto) hace máximo 1 reintento (2 intentos totales aunque retries=3)', async () => {
      let calls = 0;
      globalThis.fetch = jest.fn((_url, opts) => {
        calls += 1;
        return new Promise((_resolve, reject) => {
          const sig = opts?.signal;
          if (!sig) return reject(new Error('missing signal'));
          if (sig.aborted) {
            return reject(sig.reason || createTimeoutError());
          }
          sig.addEventListener('abort', () => {
            reject(sig.reason || createTimeoutError());
          }, { once: true });
        });
      });

      await expect(
        fetchWithRetry('https://example.test/llm', { method: 'POST', timeoutMs: 25 }, 3, 5)
      ).rejects.toMatchObject({ name: 'TimeoutError' });

      expect(calls).toBe(2);
    });

    test('fetchWithRetry: respeta LLM_REQUEST_TIMEOUT_MS del entorno y limita reintentos por timeout a 1', async () => {
      process.env.LLM_REQUEST_TIMEOUT_MS = '25';
      let calls = 0;
      globalThis.fetch = jest.fn((_url, opts) => {
        calls += 1;
        return new Promise((_resolve, reject) => {
          opts.signal.addEventListener('abort', () => {
            reject(opts.signal.reason || createTimeoutError());
          }, { once: true });
        });
      });

      await expect(
        fetchWithRetry('https://example.test/llm', { method: 'POST' }, 3, 5)
      ).rejects.toMatchObject({ name: 'TimeoutError' });

      expect(calls).toBe(2);
    });

    test('fetchWithRetry: aborto desde options.signal ya abortado hace 0 intentos y 0 reintentos', async () => {
      const controller = new AbortController();
      controller.abort(createAbortError('cancelled before start'));
      globalThis.fetch = jest.fn();

      await expect(
        fetchWithRetry('https://example.test/llm', { method: 'POST', signal: controller.signal }, 3, 5)
      ).rejects.toMatchObject({ name: 'AbortError' });

      expect(globalThis.fetch).not.toHaveBeenCalled();
    });

    test('fetchWithRetry: aborto en vuelo desde options.signal hace 1 intento y 0 reintentos', async () => {
      const controller = new AbortController();
      let calls = 0;
      globalThis.fetch = jest.fn((_url, opts) => {
        calls += 1;
        return new Promise((_resolve, reject) => {
          opts.signal.addEventListener('abort', () => {
            reject(opts.signal.reason || createAbortError());
          }, { once: true });
          setTimeout(() => controller.abort(createAbortError('client aborted')), 15);
        });
      });

      await expect(
        fetchWithRetry('https://example.test/llm', { method: 'POST', signal: controller.signal, timeoutMs: 2000 }, 3, 5)
      ).rejects.toMatchObject({ name: 'AbortError' });

      expect(calls).toBe(1);
    });

    test('deepseekChat propaga opts.signal hacia fetch y no reintenta tras aborto del cliente', async () => {
      process.env.NODE_ENV = 'production';
      const controller = new AbortController();
      let seenSignal = null;
      globalThis.fetch = jest.fn((_url, opts) => {
        seenSignal = opts.signal;
        return new Promise((_resolve, reject) => {
          opts.signal.addEventListener('abort', () => {
            reject(opts.signal.reason || createAbortError());
          }, { once: true });
          setTimeout(() => controller.abort(createAbortError('deepseek aborted')), 10);
        });
      });

      await expect(
        deepseekChat('system', 'user', { apiKey: 'test-key-ds', signal: controller.signal })
      ).rejects.toMatchObject({ name: 'AbortError' });

      expect(globalThis.fetch).toHaveBeenCalledTimes(1);
      expect(seenSignal).toBeDefined();
      expect(seenSignal.aborted).toBe(true);
    });

    test('claudeChatWithTools propaga opts.signal hacia fetch y no reintenta tras aborto del cliente', async () => {
      process.env.NODE_ENV = 'production';
      const controller = new AbortController();
      let seenSignal = null;
      globalThis.fetch = jest.fn((_url, opts) => {
        seenSignal = opts.signal;
        return new Promise((_resolve, reject) => {
          opts.signal.addEventListener('abort', () => {
            reject(opts.signal.reason || createAbortError());
          }, { once: true });
          setTimeout(() => controller.abort(createAbortError('claude aborted')), 10);
        });
      });

      await expect(
        claudeChatWithTools('system', [{ role: 'user', content: 'hi' }], [], {
          apiKey: 'test-key-claude',
          signal: controller.signal,
        })
      ).rejects.toMatchObject({ name: 'AbortError' });

      expect(globalThis.fetch).toHaveBeenCalledTimes(1);
      expect(seenSignal).toBeDefined();
      expect(seenSignal.aborted).toBe(true);
    });

    test('geminiChat propaga opts.signal hacia fetch y no reintenta tras aborto del cliente', async () => {
      process.env.NODE_ENV = 'production';
      const controller = new AbortController();
      let seenSignal = null;
      globalThis.fetch = jest.fn((_url, opts) => {
        seenSignal = opts.signal;
        return new Promise((_resolve, reject) => {
          opts.signal.addEventListener('abort', () => {
            reject(opts.signal.reason || createAbortError());
          }, { once: true });
          setTimeout(() => controller.abort(createAbortError('gemini aborted')), 10);
        });
      });

      await expect(
        geminiChat('hello gemini', { apiKey: 'test-key-gemini', signal: controller.signal })
      ).rejects.toMatchObject({ name: 'AbortError' });

      expect(globalThis.fetch).toHaveBeenCalledTimes(1);
      expect(seenSignal).toBeDefined();
      expect(seenSignal.aborted).toBe(true);
    });

    test('fetchStream dispara TimeoutError al exceder idleTimeoutMs entre chunks, limpia timers y llama reader.cancel()', async () => {
      const encoder = new TextEncoder();
      let readCount = 0;
      const cancelSpy = jest.fn().mockResolvedValue(undefined);
      const releaseLockSpy = jest.fn();

      const fakeReader = {
        read: jest.fn(() => {
          readCount += 1;
          if (readCount === 1) {
            return Promise.resolve({
              done: false,
              value: encoder.encode('data: {"choices":[{"delta":{"content":"hola"}}]}\n\n'),
            });
          }
          // Chunk 2 nunca llega: fuerza idleTimeoutMs
          return new Promise(() => {});
        }),
        cancel: cancelSpy,
        releaseLock: releaseLockSpy,
      };

      globalThis.fetch = jest.fn().mockResolvedValue({
        ok: true,
        body: { getReader: () => fakeReader },
      });

      const tokens = [];
      await expect(
        fetchStream(
          'https://example.test/stream',
          { method: 'POST', timeoutMs: 2000, idleTimeoutMs: 40 },
          (tok) => tokens.push(tok)
        )
      ).rejects.toMatchObject({ name: 'TimeoutError' });

      expect(tokens).toEqual(['hola']);
      expect(cancelSpy).toHaveBeenCalled();
      expect(releaseLockSpy).toHaveBeenCalledTimes(1);
    });
  });

  // ── 2. Retiro de verifyConnection en hot-path (D10) ──────────────────────
  describe('2. No verifyConnection on retrieval hot-path (D10)', () => {
    test('VectorRetrievalStrategy.retrieve NO invoca store.verifyConnection', async () => {
      const store = {
        verifyConnection: jest.fn(),
        retrieveContext: jest.fn().mockResolvedValue({
          contexts: ['fragmento relevante'],
          nodeIds: ['node-1'],
        }),
      };

      jest.spyOn(ragQueryCacheService, 'getOrComputeEmbedding').mockImplementation(
        async (_model, _query, computeFn) => computeFn()
      );
      jest.spyOn(ragQueryCacheService, 'getOrComputeContext').mockImplementation(
        async (_ragId, _topK, _query, computeFn) => computeFn()
      );

      const strategy = new VectorRetrievalStrategy({
        buildCredentials: () => ({ uri: 'neo4j+s://example.test', username: 'neo4j', password: 'secret' }),
        getVectorStore: () => store,
        llmHelper: { getEmbedding: jest.fn().mockResolvedValue(new Array(384).fill(0.1)) },
        modelCrypto: { decrypt: (v) => v },
      });

      const rag = { id: '11111111-1111-4111-8111-111111111111', db_engine: 'Neo4j', top_k: 3 };
      const config = {
        embedding_provider: 'edge-ai',
        embedding_model: 'edge-multilingual-e5-small',
        advanced: {},
      };

      const result = await strategy.retrieve(rag, config, '¿Qué es Solertis?', {}, { forceRealRetrieval: true });

      expect(result).toHaveLength(1);
      expect(result[0].text).toBe('fragmento relevante');
      expect(store.retrieveContext).toHaveBeenCalledTimes(1);
      expect(store.verifyConnection).not.toHaveBeenCalled();
    });

    test('SearchContextCommand.execute NO invoca store.verifyConnection', async () => {
      const ragId = '22222222-2222-4222-8222-222222222222';
      const store = {
        verifyConnection: jest.fn(),
        retrieveContext: jest.fn().mockResolvedValue({
          contexts: ['mcp fragment'],
          nodeIds: ['mcp-node-1'],
        }),
      };

      jest.spyOn(ragQueryCacheService, 'getOrComputeEmbedding').mockImplementation(
        async (_model, _query, computeFn) => computeFn()
      );
      jest.spyOn(ragQueryCacheService, 'getOrComputeContext').mockImplementation(
        async (_ragId, _topK, _query, computeFn) => computeFn()
      );

      const cmd = new SearchContextCommand({
        ragNodeRepository: {
          findByIdForInference: jest.fn().mockResolvedValue({
            id: ragId,
            db_engine: 'Neo4j',
            top_k: 4,
          }),
        },
        ragConfigRepository: {
          findByRagId: jest.fn().mockResolvedValue({
            rag_id: ragId,
            embedding_provider: 'edge-ai',
            embedding_model: 'edge-multilingual-e5-small',
            advanced: {},
          }),
        },
        llmHelper: { getEmbedding: jest.fn().mockResolvedValue(new Array(384).fill(0.2)) },
        registry: { getDefaultEmbeddingModel: () => 'edge-multilingual-e5-small' },
        modelCrypto: { decrypt: (v) => v },
        buildCredentials: () => ({ uri: 'neo4j+s://example.test', username: 'neo4j', password: 'secret' }),
        getVectorStore: () => store,
        logger: { info: jest.fn(), warn: jest.fn(), error: jest.fn() },
      });

      const out = await cmd.execute({ query: 'buscar contexto' }, { ragId, callerUserId: 'user-1' });

      expect(out.count).toBe(1);
      expect(out.contexts[0].text).toBe('mcp fragment');
      expect(store.retrieveContext).toHaveBeenCalledTimes(1);
      expect(store.verifyConnection).not.toHaveBeenCalled();
    });
  });

  // ── 3. Tiering express.json (5mb vs 1mb) & Graceful Shutdown (D11) ──────
  describe('3. express.json tiering (5mb vs 1mb) & createGracefulShutdown (D11)', () => {
    const bigPayload = { padding: 'x'.repeat(Math.floor(1.5 * 1024 * 1024)) };

    test('POST /api/auth/session con payload JSON ~1.5 MB responde 413', async () => {
      const res = await request(app)
        .post('/api/auth/session')
        .set('Content-Type', 'application/json')
        .send(bigPayload);

      expect(res.status).toBe(413);
    });

    test.each([
      '/api/rags',
      '/api/rags/analyze-ingestion',
      '/api/rags/test-rag/ingest/edge-chunks',
      '/api/rags/test-rag/sources',
      '/api/rags/test-rag/notebooks',
    ])('POST %s con payload JSON ~1.5 MB NO responde 413 (parser 5mb activo)', async (routePath) => {
      const res = await request(app)
        .post(routePath)
        .set('Content-Type', 'application/json')
        .send(bigPayload);

      expect(res.status).not.toBe(413);
    });

    test('createGracefulShutdown respeta orden estricto y drena jobs en vuelo antes de cerrar infra', async () => {
      const events = [];
      let releaseJobDrain;
      let releaseRagOutboxDrain;
      let releaseFinOutboxDrain;

      const jobDrainPromise = new Promise((resolve) => {
        releaseJobDrain = () => {
          events.push('jobQueue.drain:done');
          resolve();
        };
      });
      const ragOutboxDrainPromise = new Promise((resolve) => {
        releaseRagOutboxDrain = () => {
          events.push('ragSyncOutbox.drain:done');
          resolve();
        };
      });
      const finOutboxDrainPromise = new Promise((resolve) => {
        releaseFinOutboxDrain = () => {
          events.push('financialOutbox.drain:done');
          resolve();
        };
      });

      const exitFn = jest.fn();
      const shutdown = app.createGracefulShutdown({
        exitFn,
        timeoutMs: 5000,
        server: {
          listening: true,
          close: jest.fn((cb) => {
            events.push('server.close');
            cb();
          }),
          closeIdleConnections: jest.fn(() => {
            events.push('server.closeIdleConnections');
          }),
        },
        stopTimers: jest.fn(() => events.push('stopTimers')),
        systemHealthGovernor: { stop: jest.fn(() => events.push('gov.stop')) },
        escrowReconciliation: { stop: jest.fn(() => events.push('escrow.stop')) },
        campaignReconciliation: { stop: jest.fn(() => events.push('campaign.stop')) },
        keyVaultService: { stopAutoRefresh: jest.fn(() => events.push('kv.stop')) },
        storageRetentionCron: { stop: jest.fn(() => events.push('retention.stop')) },
        chatStreamSubject: { closeAllActiveStreams: jest.fn(() => events.push('chatStreams.closeAll')) },
        sseStreamStrategy: { closeAllActiveStreams: jest.fn(() => events.push('sseStreams.closeAll')) },
        mcpSessionContext: {
          closeAllLocalSessions: jest.fn(async () => {
            events.push('mcpSessions.closeAll');
          }),
        },
        jobQueueService: {
          drain: jest.fn(() => {
            events.push('jobQueue.drain:start');
            return jobDrainPromise;
          }),
        },
        ragSyncOutboxWorker: {
          drain: jest.fn(() => {
            events.push('ragSyncOutbox.drain:start');
            return ragOutboxDrainPromise;
          }),
        },
        financialOutboxWorker: {
          drain: jest.fn(() => {
            events.push('financialOutbox.drain:start');
            return finOutboxDrainPromise;
          }),
        },
        neo4jHelper: {
          closeAllDrivers: jest.fn(async () => {
            events.push('neo4j.closeAllDrivers');
          }),
        },
        llmHelper: {
          releaseEdgePipelines: jest.fn(async () => {
            events.push('llm.releaseEdgePipelines');
          }),
        },
        redisCache: {
          disconnect: jest.fn(async () => {
            events.push('redis.disconnect');
          }),
        },
        logger: { info: jest.fn(), warn: jest.fn(), error: jest.fn(), fatal: jest.fn() },
      });

      const shutdownPromise = shutdown('SIGTERM');
      // Segunda llamada concurrente debe ser idempotente (no duplicar eventos)
      await shutdown('SIGINT');

      // Dejar correr microtasks hasta que los drains estén activos y comprobar que infra aún NO se cerró
      await new Promise((r) => setImmediate(r));
      expect(events).toContain('server.close');
      expect(events).toContain('stopTimers');
      expect(events).toContain('chatStreams.closeAll');
      expect(events).toContain('sseStreams.closeAll');
      expect(events).toContain('mcpSessions.closeAll');
      expect(events).toContain('jobQueue.drain:start');
      expect(events).not.toContain('neo4j.closeAllDrivers');
      expect(events).not.toContain('llm.releaseEdgePipelines');
      expect(events).not.toContain('redis.disconnect');
      expect(exitFn).not.toHaveBeenCalled();

      // Resolver drains en vuelo
      releaseJobDrain();
      releaseRagOutboxDrain();
      releaseFinOutboxDrain();
      await shutdownPromise;

      const idxServerClose = events.indexOf('server.close');
      const idxStopTimers = events.indexOf('stopTimers');
      const idxChatStreams = events.indexOf('chatStreams.closeAll');
      const idxSseStreams = events.indexOf('sseStreams.closeAll');
      const idxMcpSessions = events.indexOf('mcpSessions.closeAll');
      const idxJobDrainDone = events.indexOf('jobQueue.drain:done');
      const idxRagDrainDone = events.indexOf('ragSyncOutbox.drain:done');
      const idxFinDrainDone = events.indexOf('financialOutbox.drain:done');
      const idxNeo4jClose = events.indexOf('neo4j.closeAllDrivers');
      const idxLlmRelease = events.indexOf('llm.releaseEdgePipelines');
      const idxRedisDisc = events.indexOf('redis.disconnect');

      expect(idxServerClose).toBeLessThan(idxStopTimers);
      expect(idxStopTimers).toBeLessThan(idxChatStreams);
      expect(idxChatStreams).toBeLessThan(idxSseStreams);
      expect(idxSseStreams).toBeLessThan(idxMcpSessions);
      expect(idxMcpSessions).toBeLessThan(idxJobDrainDone);

      const lastDrainDone = Math.max(idxJobDrainDone, idxRagDrainDone, idxFinDrainDone);
      expect(lastDrainDone).toBeLessThan(idxNeo4jClose);
      expect(lastDrainDone).toBeLessThan(idxLlmRelease);
      expect(lastDrainDone).toBeLessThan(idxRedisDisc);
      expect(exitFn).toHaveBeenCalledTimes(1);
      expect(exitFn).toHaveBeenCalledWith(0);
    });
  });

  // ── 4. Retención operativa y analyticsAggregator (D16) ───────────────────
  describe('4. Retention cron & analyticsAggregator (D16)', () => {
    function mockTransactionsQuery(rows = []) {
      const selectSpy = jest.fn(() => ({
        gte: jest.fn(() => ({
          in: jest.fn().mockResolvedValue({ data: rows, error: null }),
        })),
      }));
      const fromSpy = jest.spyOn(supabase, 'from').mockImplementation((table) => {
        if (table === 'transactions') {
          return { select: selectSpy };
        }
        if (table === 'user_monthly_revenue') {
          return {
            upsert: jest.fn().mockResolvedValue({ error: null }),
          };
        }
        throw new Error(`Unexpected supabase.from(${table}) call`);
      });
      return { fromSpy, selectSpy };
    }

    test('analyticsAggregator.run() tiene dryRun===false por defecto y responde dinámicamente a process.env.DRY_RUN sin resetModules', async () => {
      delete process.env.DRY_RUN;
      const sampleTx = [{ user_id: 'u1', amount: 150, created_at: '2026-12-01T00:00:00Z', type: 'consumption' }];
      const { fromSpy, selectSpy } = mockTransactionsQuery(sampleTx);
      const refreshSpy = jest.spyOn(maintenanceRepository, 'refreshMaterializedView').mockResolvedValue(null);

      // Por defecto DRY_RUN no definido => ejecuta upsert y refresco de MVs
      await analyticsAggregator.run();
      expect(refreshSpy.mock.calls.map((c) => c[0])).toEqual([
        'mv_monthly_revenue',
        'mv_monthly_kpis_by_type',
      ]);
      expect(fromSpy).toHaveBeenCalledWith('user_monthly_revenue');
      expect(refreshSpy).not.toHaveBeenCalledWith('mv_active_resources');
      // Jamás debe consultar count ni mv_active_resources
      const calledTables = fromSpy.mock.calls.map((c) => c[0]);
      expect(calledTables).not.toContain('mv_active_resources');
      expect(selectSpy).not.toHaveBeenCalledWith('count');
      expect(selectSpy).not.toHaveBeenCalledWith('count', expect.anything());

      // Dinámico: DRY_RUN=true sin resetModules
      fromSpy.mockClear();
      refreshSpy.mockClear();
      process.env.DRY_RUN = 'true';
      await analyticsAggregator.run();
      expect(fromSpy).toHaveBeenCalledWith('transactions');
      expect(fromSpy).not.toHaveBeenCalledWith('user_monthly_revenue');
      expect(refreshSpy).not.toHaveBeenCalled();

      // Dinámico: DRY_RUN=false sin resetModules
      fromSpy.mockClear();
      refreshSpy.mockClear();
      process.env.DRY_RUN = 'false';
      await analyticsAggregator.run();
      expect(fromSpy).toHaveBeenCalledWith('user_monthly_revenue');
      expect(refreshSpy.mock.calls.map((c) => c[0])).toEqual([
        'mv_monthly_revenue',
        'mv_monthly_kpis_by_type',
      ]);
    });

    test('storageRetentionCron.run() pagina lotes de 500, corta temprano al drenar y difiere bajo presión', async () => {
      const purgeSpy = jest
        .fn()
        .mockResolvedValueOnce({
          job_queue_completed_deleted: 500,
          notifications_deleted: 120,
          total_affected: 620,
        })
        .mockResolvedValueOnce({
          job_queue_completed_deleted: 42,
          notifications_deleted: 0,
          total_affected: 42,
        });
      const sleepFn = jest.fn().mockResolvedValue(undefined);
      const shouldDefer = jest.fn().mockReturnValue(false);

      const cron = new storageRetentionCron.StorageRetentionCron({
        maintenanceRepository: { purgeExpiredOperationalData: purgeSpy },
        governor: { shouldDeferNonUrgentCrons: shouldDefer, getStateName: () => 'NORMAL' },
        logger: { info: jest.fn(), warn: jest.fn(), error: jest.fn() },
        sleepFn,
      });

      const res = await cron.run();
      expect(res.deferred).toBe(false);
      expect(res.batches).toBe(2);
      expect(res.totalAffected).toBe(662);
      expect(purgeSpy).toHaveBeenNthCalledWith(1, 500);
      expect(purgeSpy).toHaveBeenNthCalledWith(2, 500);
      expect(sleepFn).toHaveBeenCalledTimes(1);

      // Bajo presión del governor: difiere sin invocar la RPC
      purgeSpy.mockClear();
      shouldDefer.mockReturnValue(true);
      const deferredRes = await cron.run();
      expect(deferredRes).toMatchObject({ deferred: true, batches: 0, totalAffected: 0 });
      expect(purgeSpy).not.toHaveBeenCalled();
    });
  });
});
