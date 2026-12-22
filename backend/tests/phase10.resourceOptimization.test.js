'use strict';

/**
 * @file phase10.resourceOptimization.test.js
 * @description Tests de regresión de la Fase 0 (tráfico en reposo Supabase + rate limiting).
 */

const { AdaptivePollScheduler } = require('../lib/AdaptivePollScheduler');
const { RagSyncOutboxWorker } = require('../workers/RagSyncOutboxWorker');
const { FinancialOutboxWorker } = require('../workers/FinancialOutboxWorker');
const { SystemMetricsCollector } = require('../services/monitoring/SystemMetricsCollector');
const { RedisCache } = require('../lib/redisCache');
const { createRagScopedRateLimiter } = require('../middleware/ragTenantProtection');
const { CommunityQuotaAndHardCapGuard } = require('../services/rag/CommunityQuotaAndHardCapGuard');

const noopLogger = { info: () => {}, warn: () => {}, error: () => {} };

describe('AdaptivePollScheduler', () => {
  afterEach(() => {
    jest.useRealTimers();
  });

  it('wake() es no-op estricto si !started', () => {
    const s = new AdaptivePollScheduler({ minIntervalMs: 1000, maxIntervalMs: 5000 });
    expect(() => s.wake()).not.toThrow();
    expect(s._timer).toBeNull();
  });

  it('start() agenda un timer y stop() lo limpia sin open handles', () => {
    jest.useFakeTimers();
    const s = new AdaptivePollScheduler({ minIntervalMs: 1000, maxIntervalMs: 5000 });
    s.start(async () => false);
    expect(s._timer).not.toBeNull();
    expect(s.isStarted).toBe(true);
    s.stop();
    expect(s._timer).toBeNull();
    expect(s.isStarted).toBe(false);
  });

  it('drena de inmediato tras hadWork y aplica backoff en vacío', async () => {
    jest.useFakeTimers();
    const task = jest
      .fn()
      .mockResolvedValueOnce(true) // tick inicial: hubo trabajo
      .mockResolvedValueOnce(false) // drenaje inmediato: sin trabajo
      .mockResolvedValueOnce(false);
    const s = new AdaptivePollScheduler({ minIntervalMs: 1000, maxIntervalMs: 4000 });
    s.start(task);

    await jest.advanceTimersByTimeAsync(1000);
    expect(task).toHaveBeenCalledTimes(1);

    await jest.advanceTimersByTimeAsync(1); // drenaje inmediato (setTimeout 0)
    expect(task).toHaveBeenCalledTimes(2);

    await jest.advanceTimersByTimeAsync(2000); // backoff min*2
    expect(task).toHaveBeenCalledTimes(3);

    s.stop();
  });

  it('pause() pausa y resume() re-agenda', () => {
    jest.useFakeTimers();
    const s = new AdaptivePollScheduler({ minIntervalMs: 1000, maxIntervalMs: 4000 });
    s.start(async () => false);
    s.pause();
    expect(s.isPaused).toBe(true);
    expect(s._timer).toBeNull();
    s.resume();
    expect(s.isPaused).toBe(false);
    expect(s._timer).not.toBeNull();
    s.stop();
  });
});

describe('wake() de outbox workers (no-op sin start)', () => {
  it('RagSyncOutboxWorker.wake() no lanza sin start()', () => {
    const worker = new RagSyncOutboxWorker({ supabaseClient: { rpc: jest.fn() }, logger: noopLogger });
    expect(() => worker.wake()).not.toThrow();
  });

  it('FinancialOutboxWorker.wake() no lanza sin start()', () => {
    const worker = new FinancialOutboxWorker({ supabaseClient: { rpc: jest.fn() }, logger: noopLogger });
    expect(() => worker.wake()).not.toThrow();
  });
});

describe('SystemMetricsCollector — RPC get_queue_health_counts', () => {
  it('usa la RPC cuando está disponible (sin HEAD counts)', async () => {
    const rpc = jest.fn().mockResolvedValue({
      data: [{
        job_queue_pending: 1,
        job_queue_dead_letter: 2,
        rag_sync_outbox_pending: 3,
        rag_sync_outbox_dead_letter: 4,
        financial_events_outbox_pending: 5,
        financial_events_outbox_dead_letter: 6,
      }],
      error: null,
    });
    const from = jest.fn();
    const collector = new SystemMetricsCollector({
      supabase: { rpc, from },
      redisCache: new RedisCache({ forceMemory: true }),
      logger: noopLogger,
    });

    const snap = await collector.sampleQueueAndDependencyMetrics();

    expect(rpc).toHaveBeenCalledWith('get_queue_health_counts', {});
    expect(from).not.toHaveBeenCalled();
    expect(snap.queues.jobQueue.pending).toBe(1);
    expect(snap.queues.jobQueue.deadLetter).toBe(2);
    expect(snap.queues.ragSyncOutbox.pending).toBe(3);
    expect(snap.queues.ragSyncOutbox.deadLetter).toBe(4);
    expect(snap.queues.financialOutbox.pending).toBe(5);
    expect(snap.queues.financialOutbox.deadLetter).toBe(6);
    expect(snap.queues.totalDeadLetters).toBe(10);
  });

  it('cae al fallback de 6 HEAD counts si no hay rpc()', async () => {
    const selectCalls = [];
    const chain = {
      select: jest.fn((cols, opts) => {
        selectCalls.push({ cols, opts });
        return chain;
      }),
      eq: jest.fn(async () => ({ count: 2, error: null })),
      in: jest.fn(async () => ({ count: 3, error: null })),
    };
    const collector = new SystemMetricsCollector({
      supabase: { from: jest.fn(() => chain) },
      redisCache: new RedisCache({ forceMemory: true }),
      logger: noopLogger,
    });

    const snap = await collector.sampleQueueAndDependencyMetrics();

    expect(selectCalls.length).toBeGreaterThanOrEqual(6);
    expect(snap.queues.jobQueue.pending).toBe(3);
  });
});

describe('ragTenantProtection — TTL en segundos', () => {
  it('convierte windowMs a segundos al llamar incrementWindow', async () => {
    const incrementWindow = jest.fn().mockResolvedValue(1);
    const limiter = createRagScopedRateLimiter({
      windowMs: 60000,
      maxPerIp: 20,
      maxPerRag: 120,
      scope: 'chat',
      redisCache: { incrementWindow },
      enforceInTest: true,
    });
    const req = { params: { id: 'rag-x' }, ip: '1.1.1.1', user: { id: 'u1' }, headers: {} };
    const res = { status: jest.fn(() => ({ json: jest.fn() })) };
    const next = jest.fn();

    await limiter(req, res, next);

    expect(incrementWindow).toHaveBeenCalledWith(expect.any(String), 60);
    expect(next).toHaveBeenCalledWith();
  });
});

describe('CommunityQuotaAndHardCapGuard — COMMUNITY_HARD_CAP_RATIO', () => {
  it('acepta 0.0 como ratio válido (freno de mano instantáneo)', () => {
    const guard = new CommunityQuotaAndHardCapGuard({ hardCapRatio: 0, logger: noopLogger });
    expect(guard.hardCapRatio).toBe(0);
  });

  it('usa 0.85 por defecto ante valor inválido', () => {
    const guard = new CommunityQuotaAndHardCapGuard({ logger: noopLogger });
    expect(guard.hardCapRatio).toBe(0.85);
  });
});
