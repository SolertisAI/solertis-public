'use strict';

/**
 * @file systemHealthGovernor.test.js
 * @description Tests unitarios para el Sistema Mínimo de Monitoreo, Alerta Instantánea ($0)
 *   y Autoprotección Autónoma (`SystemMetricsCollector`, `SystemHealthGovernor`, `AlertDispatcher`,
 *   `JobQueueService.pause/resume`, `CommunityQuotaAndHardCapGuard.setRuntimeEmergencyFreeze`,
 *   `ragTenantProtection` dinámico y `ReActInferenceTemplate` LLM_BUDGET_GUARD).
 */

const request = require('supertest');
const { SystemMetricsCollector } = require('../services/monitoring/SystemMetricsCollector');
const { SystemHealthGovernor, STATE_NAMES } = require('../services/monitoring/SystemHealthGovernor');
const { AlertDispatcher } = require('../services/monitoring/AlertDispatcher');
const { RedisCache } = require('../lib/redisCache');
const JobQueueService = require('../services/JobQueueService');
const { CommunityQuotaAndHardCapGuard } = require('../services/rag/CommunityQuotaAndHardCapGuard');
const ragTenantProtection = require('../middleware/ragTenantProtection');
const { ReActInferenceTemplate } = require('../services/chat/ReActInferenceTemplate');
const modelCrypto = require('../lib/modelCrypto');

function makeSnapshot(overrides = {}) {
  return {
    sampledAt: new Date().toISOString(),
    memory: {
      rssBytes: 200 * 1024 * 1024,
      rssMb: 200,
      heapUsedMb: 90,
      limitMb: 512,
      rssPercent: 39.1,
      ...(overrides.memory || {}),
    },
    eventLoop: {
      p95Ms: 12,
      meanMs: 4,
      maxMs: 25,
      ...(overrides.eventLoop || {}),
    },
    http: {
      inFlightRequests: 2,
      activeSseStreams: 0,
      errors5xxPerMin: 0,
      errors429PerMin: 0,
      ...(overrides.http || {}),
    },
    queues: {
      sampledAt: new Date().toISOString(),
      jobQueue: { pending: 0, deadLetter: 0, ...(overrides.jobQueue || {}) },
      ragSyncOutbox: { pending: 0, deadLetter: 0, ...(overrides.ragSyncOutbox || {}) },
      financialOutbox: { pending: 0, deadLetter: 0, ...(overrides.financialOutbox || {}) },
      totalDeadLetters: overrides.totalDeadLetters ?? 0,
    },
    dependencies: {
      redis: { connected: true, mode: 'redis', status: 'ready' },
      ...(overrides.dependencies || {}),
    },
  };
}

describe('SystemHealthGovernor — Máquina de Estados Autónoma con Histéresis ($0)', () => {
  beforeEach(() => {
    JobQueueService.resume();
    ragTenantProtection.resetRuntimeProtectionPolicy();
  });

  afterEach(() => {
    JobQueueService.resume();
    ragTenantProtection.resetRuntimeProtectionPolicy();
  });

  test('Transiciona NORMAL -> ELEVATED -> CRITICAL y ejecuta acciones autónomas (pause/resume JobQueue, freeze Waitlist, TTL caché y rate-limit)', async () => {
    let fakeNow = 1_700_000_000_000;
    const communityGuard = new CommunityQuotaAndHardCapGuard({
      supabase: {
        rpc: jest.fn(async () => ({
          data: {
            global_bytes: 100 * 1024 * 1024, // 6% uso normal
            global_nodes: 5000,
            global_rags: 4,
            user_bytes: 0,
            user_nodes: 0,
            user_rags: 0,
            waitlist_count: 0,
          },
          error: null,
        })),
      },
    });

    const cleanupHook = jest.fn();
    const observedEvents = [];
    const governor = new SystemHealthGovernor({
      jobQueueService: JobQueueService,
      communityQuotaGuard: communityGuard,
      ragTenantProtection,
      memoryCleanupHooks: [cleanupHook],
      recoveryHysteresisMs: 5 * 60 * 1000, // 5 min
      nowFn: () => fakeNow,
      logger: { info: jest.fn(), warn: jest.fn(), error: jest.fn() },
    });
    governor.subscribe({ update: (ev) => observedEvents.push(ev) });

    // Estado inicial: NORMAL
    expect(governor.getStateName()).toBe(STATE_NAMES.NORMAL);
    expect(JobQueueService.isPaused()).toBe(false);
    expect(communityGuard.isRuntimeEmergencyFreezeActive()).toBe(false);
    expect(governor.shouldDeferNonUrgentCrons()).toBe(false);

    // 1) NORMAL -> ELEVATED (RSS 76% o job_queue.pending > 20)
    const r1 = governor.evaluate(makeSnapshot({ memory: { rssMb: 390, rssPercent: 76.2 } }), fakeNow);
    expect(r1.transitioned).toBe(true);
    expect(governor.getStateName()).toBe(STATE_NAMES.ELEVATED);
    expect(ragTenantProtection.getRuntimeProtectionPolicy().contextCacheTtlSec).toBe(1200);
    expect(ragTenantProtection.getRuntimeProtectionPolicy().maxPerIp).toBe(10);
    expect(ragTenantProtection.getRuntimeProtectionPolicy().maxPerRag).toBe(60);
    expect(governor.shouldDeferNonUrgentCrons()).toBe(true);
    expect(JobQueueService.isPaused()).toBe(false);
    expect(communityGuard.isRuntimeEmergencyFreezeActive()).toBe(false);
    expect(cleanupHook).toHaveBeenCalledTimes(1);

    // 2) ELEVATED -> CRITICAL (RSS 88% >= 85%)
    fakeNow += 30_000;
    const r2 = governor.evaluate(makeSnapshot({ memory: { rssMb: 451, rssPercent: 88.1 } }), fakeNow);
    expect(r2.transitioned).toBe(true);
    expect(governor.getStateName()).toBe(STATE_NAMES.CRITICAL);
    expect(JobQueueService.isPaused()).toBe(true);
    expect(communityGuard.isRuntimeEmergencyFreezeActive()).toBe(true);
    expect(ragTenantProtection.getRuntimeProtectionPolicy().contextCacheTtlSec).toBe(3600);
    expect(ragTenantProtection.getRuntimeProtectionPolicy().anonMaxPerIp).toBe(6);
    expect(cleanupHook).toHaveBeenCalledTimes(2);

    // Verificar que CommunityQuotaAndHardCapGuard devuelve 503 COMMUNITY_CAPACITY_WAITLIST por freeze dinámico
    const blockedAdmission = await communityGuard.checkAdmission({
      userId: 'u-1',
      incomingBytes: 1024,
      isNewRag: true,
    });
    expect(blockedAdmission.allowed).toBe(false);
    expect(blockedAdmission.status).toBe(503);
    expect(blockedAdmission.code).toBe('COMMUNITY_CAPACITY_WAITLIST');
    expect(blockedAdmission.waitlistRequired).toBe(true);

    // 3) Histéresis de recuperación: 4 minutos por debajo del umbral NO deben bajar todavía
    const healthySnap = makeSnapshot({ memory: { rssMb: 250, rssPercent: 48.8 }, eventLoop: { p95Ms: 20 } });
    fakeNow += 15_000;
    expect(governor.evaluate(healthySnap, fakeNow).transitioned).toBe(false);
    expect(governor.getStateName()).toBe(STATE_NAMES.CRITICAL);

    fakeNow += 4 * 60 * 1000; // 4m (falta 1m)
    expect(governor.evaluate(healthySnap, fakeNow).transitioned).toBe(false);
    expect(governor.getStateName()).toBe(STATE_NAMES.CRITICAL);

    // Si ocurre un micro-pico a CRITICAL antes de completar los 5 min, la histéresis se reinicia
    fakeNow += 30_000;
    governor.evaluate(makeSnapshot({ eventLoop: { p95Ms: 410 } }), fakeNow);
    expect(governor.getStateName()).toBe(STATE_NAMES.CRITICAL);

    // Ahora sí: 5 minutos continuos saludables -> recupera a NORMAL automáticamente
    fakeNow += 15_000;
    expect(governor.evaluate(healthySnap, fakeNow).transitioned).toBe(false); // inicia contador
    fakeNow += 5 * 60 * 1000;
    const r3 = governor.evaluate(healthySnap, fakeNow);
    expect(r3.transitioned).toBe(true);
    expect(governor.getStateName()).toBe(STATE_NAMES.NORMAL);
    expect(JobQueueService.isPaused()).toBe(false);
    expect(communityGuard.isRuntimeEmergencyFreezeActive()).toBe(false);
    expect(ragTenantProtection.getRuntimeProtectionPolicy().contextCacheTtlSec).toBe(120);

    // Tras recuperación, la admisión comunitaria vuelve a estar permitida
    const restoredAdmission = await communityGuard.checkAdmission({
      userId: 'u-1',
      incomingBytes: 1024,
      isNewRag: true,
    });
    expect(restoredAdmission.allowed).toBe(true);

    // Verificar eventos notificados a observadores
    expect(observedEvents.map((e) => `${e.fromState}->${e.toState}`)).toEqual([
      'NORMAL->ELEVATED',
      'ELEVATED->CRITICAL',
      'CRITICAL->NORMAL',
    ]);
  });

  test('Límite diario de Chat Web por usuario (dailyChatLimitPerUser) frena abuso de tokens del creador en chat_web sin afectar BYOK, creador ni API Gateway', async () => {
    const memRedis = new RedisCache({ forceMemory: true });
    const tpl = new ReActInferenceTemplate({
      redisCache: memRedis,
      nowFn: () => Date.parse('2026-12-22T15:00:00Z'),
    });

    const rag = { id: 'rag-creator-1', creator_id: 'owner-user-1', storage_tier: 'byodb' };
    const configWithLimit = {
      inference_model: 'deepseek-chat',
      advanced: {
        dailyChatLimitPerUser: 2,
        inferenceModel: modelCrypto.encryptModelApiKey({
          provider: 'deepseek',
          model: 'deepseek-chat',
          apiKey: 'sk-creator-funded-key',
        }),
      },
    };

    const credsSponsored = tpl.resolveModelCredentials(configWithLimit, {}, rag);
    expect(credsSponsored.isCreatorSponsored).toBe(true);

    // Usuario consumidor A en Chat Web: consultas 1 y 2 permitidas
    await expect(
      tpl.enforceUserDailyChatLimit(rag, configWithLimit, credsSponsored, { userId: 'visitor-a' }, { ctx: { entryPoint: 'chat_web' } })
    ).resolves.toMatchObject({ allowed: true, count: 1, limit: 2 });

    await expect(
      tpl.enforceUserDailyChatLimit(rag, configWithLimit, credsSponsored, { userId: 'visitor-a' }, { ctx: { entryPoint: 'chat_web' } })
    ).resolves.toMatchObject({ allowed: true, count: 2, limit: 2 });

    // Consulta 3 del mismo usuario en Chat Web: bloqueada con 429 USER_DAILY_CHAT_LIMIT_EXCEEDED
    await expect(
      tpl.enforceUserDailyChatLimit(rag, configWithLimit, credsSponsored, { userId: 'visitor-a' }, { ctx: { entryPoint: 'chat_web' } })
    ).rejects.toMatchObject({
      statusCode: 429,
      code: 'USER_DAILY_CHAT_LIMIT_EXCEEDED',
      dailyLimit: 2,
      currentCount: 3,
    });

    // Otro usuario B tiene su propio cupo independiente
    await expect(
      tpl.enforceUserDailyChatLimit(rag, configWithLimit, credsSponsored, { userId: 'visitor-b' }, { ctx: { entryPoint: 'chat_web' } })
    ).resolves.toMatchObject({ allowed: true, count: 1, limit: 2 });

    // El propio creador del nodo JAMÁS se bloquea en su nodo
    await expect(
      tpl.enforceUserDailyChatLimit(rag, configWithLimit, credsSponsored, { userId: 'owner-user-1' }, { ctx: { entryPoint: 'chat_web' } })
    ).resolves.toMatchObject({ allowed: true, skipped: true, reason: 'owner_exempt' });

    // Consultas por API Gateway (/v1 openai_compat o sk-rag-... api_key) JAMÁS son limitadas por el tope de Chat Web
    await expect(
      tpl.enforceUserDailyChatLimit(rag, configWithLimit, credsSponsored, { userId: 'visitor-a' }, { ctx: { entryPoint: 'openai_compat' } })
    ).resolves.toMatchObject({ allowed: true, skipped: true, reason: 'non_web_entrypoint' });

    await expect(
      tpl.enforceUserDailyChatLimit(rag, configWithLimit, credsSponsored, { userId: 'visitor-a' }, { ctx: { entryPoint: 'api_key' } })
    ).resolves.toMatchObject({ allowed: true, skipped: true, reason: 'non_web_entrypoint' });

    // Usuario A que agotó su cupo gratuito pero aporta su propia API Key (BYOK): SIEMPRE permitido
    const credsByok = tpl.resolveModelCredentials(
      configWithLimit,
      { consumerApiKey: 'sk-user-byok-key', consumerModel: 'deepseek-chat', consumerProvider: 'deepseek' },
      rag
    );
    expect(credsByok.isCreatorSponsored).toBe(false);
    await expect(
      tpl.enforceUserDailyChatLimit(rag, configWithLimit, credsByok, { userId: 'visitor-a' }, { ctx: { entryPoint: 'chat_web' } })
    ).resolves.toMatchObject({ allowed: true, skipped: true, reason: 'byok_or_agnostic' });

    memRedis.clear();
  });

  test('AlertDispatcher aplica cooldown anti-spam (15 min), despacha a Telegram/Webhook con fetch nativo y es fail-safe', async () => {
    let fakeNow = 1_700_000_000_000;
    const mockFetch = jest.fn(async () => ({ ok: true, status: 200 }));
    const mockAudit = { logEvent: jest.fn(async () => ({ ok: true })) };

    const dispatcher = new AlertDispatcher({
      fetchFn: mockFetch,
      auditLogService: mockAudit,
      telegramBotToken: '123456:TEST_TOKEN',
      telegramChatId: '987654321',
      webhookUrl: 'https://discord.com/api/webhooks/test',
      cooldownMs: 15 * 60 * 1000,
      nowFn: () => fakeNow,
      logger: { info: jest.fn(), warn: jest.fn(), error: jest.fn() },
    });

    const critEvent = {
      type: 'state_transition',
      incidentKey: 'state_transition:ELEVATED->CRITICAL',
      fromState: 'ELEVATED',
      toState: 'CRITICAL',
      reason: 'RSS=88.1% (>=85%)',
      actionsTaken: ['JobQueueService pausado en caliente', 'Waitlist temporal activada'],
      requiresHumanAction: true,
      snapshot: makeSnapshot({ memory: { rssMb: 451, rssPercent: 88.1 } }),
      timestamp: new Date(fakeNow).toISOString(),
    };

    // Primer envío: despacha a Telegram + Webhook y registra en audit_logs
    const first = await dispatcher.update(critEvent);
    expect(first.sent).toBe(true);
    expect(first.suppressed).toBe(false);
    expect(mockFetch).toHaveBeenCalledTimes(2);
    expect(mockFetch.mock.calls[0][0]).toContain('https://api.telegram.org/bot123456:TEST_TOKEN/sendMessage');
    expect(mockAudit.logEvent).toHaveBeenCalledWith(
      null,
      'SYSTEM_GOVERNOR_TRANSITION',
      'state_transition:ELEVATED->CRITICAL',
      null,
      expect.objectContaining({ fromState: 'ELEVATED', toState: 'CRITICAL' })
    );

    // Segundo envío idéntico a los 2 minutos -> suprimido por cooldown
    fakeNow += 2 * 60 * 1000;
    const second = await dispatcher.update(critEvent);
    expect(second.sent).toBe(false);
    expect(second.suppressed).toBe(true);
    expect(mockFetch).toHaveBeenCalledTimes(2);

    // Incidente distinto (recuperación -> NORMAL) NO se ve bloqueado por el cooldown de CRITICAL
    const recoveryEvent = {
      ...critEvent,
      incidentKey: 'state_transition:CRITICAL->NORMAL',
      fromState: 'CRITICAL',
      toState: 'NORMAL',
      requiresHumanAction: false,
    };
    const third = await dispatcher.update(recoveryEvent);
    expect(third.sent).toBe(true);
    expect(mockFetch).toHaveBeenCalledTimes(4);

    // Tras pasar los 15 minutos, el mismo incidente vuelve a despacharse
    fakeNow += 16 * 60 * 1000;
    const fourth = await dispatcher.update(critEvent);
    expect(fourth.sent).toBe(true);
    expect(mockFetch).toHaveBeenCalledTimes(6);

    // Fail-safe: si fetch rechaza por error de red, jamás lanza excepción no controlada
    const failingDispatcher = new AlertDispatcher({
      fetchFn: jest.fn(async () => { throw new Error('ECONNRESET'); }),
      auditLogService: mockAudit,
      telegramBotToken: '123456:TEST_TOKEN',
      telegramChatId: '987654321',
      logger: { info: jest.fn(), warn: jest.fn(), error: jest.fn() },
    });
    const failRes = await failingDispatcher.update(critEvent);
    expect(failRes.sent).toBe(false);
    expect(failRes.channels[0].error).toBe('ECONNRESET');
  });

  test('SystemMetricsCollector consulta colas DB sin SELECT * (head: true) y expone /health con systemState', async () => {
    const selectCalls = [];
    const mockSupabase = {
      from: jest.fn(() => {
        const chain = {
          select: jest.fn((cols, opts) => {
            selectCalls.push({ cols, opts });
            return chain;
          }),
          eq: jest.fn(async () => ({ count: 2, error: null })),
          in: jest.fn(async () => ({ count: 3, error: null })),
        };
        return chain;
      }),
    };

    const collector = new SystemMetricsCollector({
      supabase: mockSupabase,
      redisCache: new RedisCache({ forceMemory: true }),
      logger: { info: jest.fn(), warn: jest.fn(), error: jest.fn() },
    });

    const snap = await collector.sampleQueueAndDependencyMetrics();
    expect(snap.queues.jobQueue.pending).toBe(3);
    expect(snap.queues.ragSyncOutbox.deadLetter).toBe(2);
    expect(selectCalls.length).toBeGreaterThanOrEqual(6);
    for (const c of selectCalls) {
      expect(c.cols).toBe('id');
      expect(c.opts).toEqual({ count: 'exact', head: true });
    }
    collector.stop();

    // Endpoint público GET /health incluye systemState sin exponer datos sensibles
    const app = require('../index');
    const res = await request(app).get('/health');
    expect(res.status).toBe(200);
    expect(['NORMAL', 'ELEVATED', 'CRITICAL']).toContain(res.body.systemState);
    expect(res.body).not.toHaveProperty('telegramBotToken');

    // Endpoints admin watchdog protegidos detrás de AdminAuthProxy (401 sin token)
    const adminRes = await request(app).get('/api/admin/watchdog');
    expect(adminRes.status).toBe(401);
  });
});
