'use strict';

/**
 * @file phase16.scalabilityAndGuardrails.test.js
 * @description Suite adversarial consolidada de la Fase 4 (D17, D18, 2A.2, D21, D22).
 *
 * Cubre:
 *   - D17: Admin dashboard snapshot RPC + caché Redis + invalidación desde control_AuditarFinanzasYTesoreria
 *          + auditoría estática de `20261230210000_phase4_admin_snapshot_and_rls_initplan.sql`.
 *   - D17: `AuditLoggingDecorator` deduplicación por instancia de lecturas GET (`readAuditDedupMs`)
 *          manteniendo mutaciones 100% síncronas.
 *   - D17: `inferenceContextCache` en `/v1` y `/mcp` (RAM-only, 0 escrituras Redis, sin cachear null,
 *          invalidación desde RagConfigService, RagCrudService, KeyRotationWorker y CommunityQuotaAndHardCapGuard).
 *   - 2A.2: Micro-caché JWT <= 30s (`exp < 30s`, rechazo sin `exp` numérico futuro, exclusión de AdminAuthProxy,
 *          revocación inmediata por token en `DELETE /api/auth/session` y multi-token por `userId` en `DeleteAccountGdprCommand`).
 *   - D18: `GET /api/users/:username/rags` (anónimo/tercero solo públicos sin credenciales; dueño públicos + privados sanitizados).
 *   - D21/D22: `validate.js` (`req.body === undefined` -> 400 + modo Ajv), `errors.js` (`InvalidApiKeyError` +
 *          `QuotaExceededError` + `AppError` subclasses), `modelRegistry.fallback.json` limpio.
 */

const fs = require('fs');
const path = require('path');

jest.mock('../lib/supabase', () => ({
  auth: {
    getUser: jest.fn(),
    admin: { deleteUser: jest.fn(async () => ({ error: null })) },
  },
  from: jest.fn(),
  rpc: jest.fn(),
  storage: {
    from: jest.fn(() => ({
      list: jest.fn(async () => ({ data: [], error: null })),
      remove: jest.fn(async () => ({ error: null })),
    })),
  },
}));

const REPO_ROOT = path.resolve(__dirname, '..', '..');

function makeJwt(payload) {
  const header = Buffer.from(JSON.stringify({ alg: 'HS256', typ: 'JWT' })).toString('base64url');
  const body = Buffer.from(JSON.stringify(payload)).toString('base64url');
  return `${header}.${body}.sig`;
}

describe('Phase 4 — Escalabilidad, Privacidad y Guardrails (D17, D18, 2A.2, D21, D22)', () => {
  afterEach(() => {
    jest.restoreAllMocks();
    jest.useRealTimers();
    delete process.env.JWT_AUTH_CACHE_TTL_MS;
  });

  // ── D17: Admin Snapshot RPC + Cache + SQL static checks ────────────────────
  describe('D17 — Admin Dashboard Snapshot, Cache & RLS initplan migration', () => {
    const AnalyticsContext = require('../services/analytics/AnalyticsContext');
    const { AnalyticsRepository } = require('../repositories/AnalyticsRepository');
    const control_AuditarFinanzasYTesoreria = require('../controls/control_AuditarFinanzasYTesoreria');

    function createFakeRedis() {
      const store = new Map();
      return {
        store,
        get: jest.fn(async (k) => (store.has(k) ? store.get(k) : null)),
        setEx: jest.fn(async (k, _ttl, val) => {
          store.set(k, val);
        }),
        invalidatePrefix: jest.fn(async (prefix) => {
          for (const k of Array.from(store.keys())) {
            if (k.startsWith(prefix)) store.delete(k);
          }
        }),
      };
    }

    function buildSnapshotPayload(gmvCents = 10000) {
      return {
        snapshot: {
          date: new Date().toISOString(),
          gmv_cents: gmvCents,
          mrr_cents: 5000,
          arr_cents: 60000,
          take_rate_pct: 10,
          net_burn_cents: 0,
          escrow_success_rate_pct: 100,
          verdict: 'DEFAULT_ALIVE',
          operational_costs_cents: 200,
        },
        gmv: [],
        kpis: [],
        take_rate: { take_rate_pct: 10 },
        liquidity: {},
        escrow_health: { total: 1, settled: 1, expired: 0, success_rate_pct: 100 },
        burn_rate: { net_burn_cents: 0 },
        default_projection: { verdict: 'DEFAULT_ALIVE' },
        costs: { total_cents: 200, by_provider: {}, items: [] },
        gmv_by_type: [],
        adoption: {},
        startup_metrics: {},
      };
    }

    test('executeFullDashboard usa AnalyticsRepository.getAdminDashboardSnapshot (1 RPC) y cachea la 2da llamada', async () => {
      const fakeRedis = createFakeRedis();
      const rpc = jest.fn(async () => ({ data: buildSnapshotPayload(42000), error: null }));
      const repo = new AnalyticsRepository({ rpc });
      const ctx = new AnalyticsContext({
        analyticsRepository: repo,
        redisCache: fakeRedis,
        dashboardCacheTtlSeconds: 60,
      });

      const first = await ctx.executeFullDashboard({ months: 12, startupMonths: 12 });
      const second = await ctx.executeFullDashboard({ months: 12, startupMonths: 12 });

      expect(first.snapshot.gmv_cents).toBe(42000);
      expect(second.snapshot.gmv_cents).toBe(42000);
      expect(rpc).toHaveBeenCalledTimes(1);
      expect(rpc).toHaveBeenCalledWith('get_admin_dashboard_snapshot', {
        p_months: 12,
        p_startup_months: 12,
      });
      expect(fakeRedis.setEx).toHaveBeenCalledTimes(1);
    });

    test('executeFullDashboard hace fallback a estrategias JS cuando la RPC falla', async () => {
      const rpc = jest.fn(async () => ({ data: null, error: { message: 'function missing', code: '42883' } }));
      const repo = new AnalyticsRepository({ rpc });
      const mockStrat = (ret) => ({ calculate: jest.fn(async () => ret) });

      const ctx = new AnalyticsContext({
        analyticsRepository: repo,
        gmvMrrStrategy: mockStrat({
          gmv: { total_cents: 777, monthly: [] },
          mrr: { mrr_cents: 100, arr_cents: 1200 },
          kpis: [],
          gmv_by_type: [],
        }),
        unitEconomicsStrategy: mockStrat({
          take_rate: { take_rate_pct: 5 },
          liquidity: {},
          startup_metrics: {},
          adoption: {},
        }),
        burnRateRunwayStrategy: mockStrat({
          burn_rate: { net_burn_cents: 0 },
          default_projection: { verdict: 'DEFAULT_ALIVE' },
        }),
        operationalCostsStrategy: mockStrat({ total_cents: 50, by_provider: {}, items: [] }),
        escrowHealthStrategy: mockStrat({ total: 0, settled: 0, expired: 0, success_rate_pct: 100 }),
      });

      const res = await ctx.executeFullDashboard({ months: 6, startupMonths: 6 });
      expect(rpc).toHaveBeenCalledTimes(1);
      expect(res.snapshot.gmv_cents).toBe(777);
      expect(res.snapshot.operational_costs_cents).toBe(50);
    });

    test('control_AuditarFinanzasYTesoreria invalida caché al crear/eliminar gasto y refleja datos frescos', async () => {
      const fakeRedis = createFakeRedis();
      let currentGmv = 10000;
      const rpc = jest.fn(async () => ({ data: buildSnapshotPayload(currentGmv), error: null }));
      const repo = new AnalyticsRepository({ rpc });
      const analyticsCtx = new AnalyticsContext({
        analyticsRepository: repo,
        redisCache: fakeRedis,
        dashboardCacheTtlSeconds: 60,
      });
      const invalidateSpy = jest.spyOn(analyticsCtx, 'invalidateDashboardCache');

      const ctrl = new control_AuditarFinanzasYTesoreria({
        analyticsCtx,
        eventBus: { publish: jest.fn(async () => undefined) },
        expenseRepo: {
          createExpense: jest.fn(async (dto) => ({ id: 'exp-1', ...dto })),
          deleteExpense: jest.fn(async () => ({ deleted: true })),
        },
      });

      const d1 = await ctrl.getFinancialDashboard({}, { months: 12, startupMonths: 12 });
      expect(d1.snapshot.gmv_cents).toBe(10000);

      currentGmv = 15000;
      await ctrl.createExpense({ adminId: 'adm-1' }, { amount_cents: 500, category: 'hosting' });
      expect(invalidateSpy).toHaveBeenCalledTimes(1);

      const d2 = await ctrl.getFinancialDashboard({}, { months: 12, startupMonths: 12 });
      expect(d2.snapshot.gmv_cents).toBe(15000);

      currentGmv = 12000;
      await ctrl.deleteExpense({ adminId: 'adm-1' }, 'exp-1');
      expect(invalidateSpy).toHaveBeenCalledTimes(2);

      const d3 = await ctrl.getFinancialDashboard({}, { months: 12, startupMonths: 12 });
      expect(d3.snapshot.gmv_cents).toBe(12000);
      expect(rpc).toHaveBeenCalledTimes(3);
    });

    test('auditoría estática de 20261230210000_phase4_admin_snapshot_and_rls_initplan.sql', () => {
      const migPath = path.join(
        REPO_ROOT,
        'supabase',
        'migrations',
        '20261230210000_phase4_admin_snapshot_and_rls_initplan.sql'
      );
      const sql = fs.readFileSync(migPath, 'utf8');

      expect(sql).toMatch(/SECURITY DEFINER/i);
      expect(sql).toMatch(/SET search_path\s*=\s*public,\s*pg_temp/i);
      expect(sql).toMatch(/REVOKE ALL ON FUNCTION public\.get_admin_dashboard_snapshot/i);
      expect(sql).toMatch(/GRANT EXECUTE ON FUNCTION public\.get_admin_dashboard_snapshot.*TO service_role/is);
      expect(sql).toMatch(/operational_costs[\s\S]{0,160}deleted_at IS NULL/i);
      expect(sql).toMatch(/manual_expenses[\s\S]{0,160}deleted_at IS NULL/i);
      expect(sql).toMatch(/company_assets[\s\S]{0,160}deleted_at IS NULL/i);

      expect((sql.match(/DROP POLICY/gi) || []).length).toBe(24);
      expect((sql.match(/CREATE POLICY/gi) || []).length).toBe(22);
      expect((sql.match(/FOR INSERT,\s*UPDATE/gi) || []).length).toBe(0);
    });
  });

  // ── D17: AuditLoggingDecorator ─────────────────────────────────────────────
  describe('D17 — AuditLoggingDecorator readAuditDedupMs por instancia', () => {
    const AuditLoggingDecorator = require('../services/analytics/AuditLoggingDecorator');

    test('deduplica lecturas GET dentro de TTL y mantiene mutaciones 100% síncronas', async () => {
      const events = [];
      let resolveMutationAudit;
      const auditSvc = {
        logEvent: jest.fn(async (userId, action) => {
          events.push(`${userId}:${action}`);
          if (action === 'ADMIN_CREATE_EXPENSE') {
            await new Promise((r) => {
              resolveMutationAudit = r;
            });
          }
        }),
      };

      const wrapped = {
        getFinancialDashboard: jest.fn(async () => ({ ok: true })),
        createExpense: jest.fn(async (_ctx, dto) => ({ id: 'exp-1', ...dto })),
      };

      const decA = new AuditLoggingDecorator(wrapped, auditSvc, undefined, { readAuditDedupMs: 60_000 });
      const decB = new AuditLoggingDecorator(wrapped, auditSvc, undefined, { readAuditDedupMs: 60_000 });

      await decA.getFinancialDashboard({ adminId: 'adm-1' }, {});
      await decA.getFinancialDashboard({ adminId: 'adm-1' }, {});
      await new Promise((r) => setImmediate(r));
      expect(auditSvc.logEvent).toHaveBeenCalledTimes(1);

      // Instancia separada mantiene su propio mapa de deduplicación
      await decB.getFinancialDashboard({ adminId: 'adm-1' }, {});
      await new Promise((r) => setImmediate(r));
      expect(auditSvc.logEvent).toHaveBeenCalledTimes(2);

      // Mutación es 100% síncrona: la promesa NO resuelve hasta que termina logEvent
      let mutationDone = false;
      const p = decA.createExpense({ adminId: 'adm-1' }, { amount_cents: 100 }).then(() => {
        mutationDone = true;
      });
      await Promise.resolve();
      await Promise.resolve();
      expect(mutationDone).toBe(false);
      expect(typeof resolveMutationAudit).toBe('function');
      resolveMutationAudit();
      await p;
      expect(mutationDone).toBe(true);
      expect(events.filter((e) => e.endsWith(':ADMIN_CREATE_EXPENSE'))).toHaveLength(1);
    });
  });

  // ── D17: inferenceContextCache (/v1 & /mcp) ────────────────────────────────
  describe('D17 — inferenceContextCache RAM-only (/v1 y /mcp)', () => {
    const inferenceCache = require('../lib/inferenceContextCache');
    const ApiKeyRepository = require('../repositories/ApiKeyRepository');
    const RagConfigRepository = require('../repositories/RagConfigRepository');
    const RagNodeRepository = require('../repositories/RagNodeRepository');
    const { redisCache } = require('../lib/redisCache');
    const { createOpenRagKeyAuth } = require('../middleware/openRagKeyAuth');
    const { createMcpRagAuth } = require('../middleware/mcpRagAuth');

    beforeEach(() => {
      inferenceCache.clearInferenceContextCache();
    });

    test('HIT evita queries Supabase en /v1 (RAG-bound) y /mcp (key global), 0 escrituras en Redis y no cachea null', async () => {
      const redisSetSpy = jest.spyOn(redisCache, 'setEx').mockResolvedValue(undefined);
      const findCfgSpy = jest
        .spyOn(RagConfigRepository, 'findByRagId')
        .mockResolvedValue({ rag_id: 'rag-1', advanced: { pricingModel: 'free' } });
      const findNodeSpy = jest
        .spyOn(RagNodeRepository, 'findByIdForInference')
        .mockResolvedValue({ id: 'rag-1', title: 'Test RAG', creator_id: 'owner-1' });

      const fakeRlCache = {
        get: jest.fn(async () => 0),
        setEx: jest.fn(async () => undefined),
        incrementWindow: jest.fn(async () => 1),
      };

      const v1Mw = createOpenRagKeyAuth({
        apiKeyRepository: {
          findByApiKey: jest.fn(async () => ({
            id: 'k-v1',
            user_id: 'owner-1',
            rag_id: 'rag-1',
            status: 'active',
            scopes: ['openai'],
          })),
        },
        redisCache: fakeRlCache,
      });

      const mcpGlobalMw = createMcpRagAuth({
        apiKeyRepository: {
          findByApiKey: jest.fn(async () => ({
            id: 'k-mcp',
            user_id: 'owner-1',
            rag_id: null,
            status: 'active',
            scopes: ['mcp'],
          })),
        },
        redisCache: fakeRlCache,
      });

      const makeRes = () => {
        const res = { statusCode: 200, body: null, headers: {} };
        res.setHeader = (k, v) => { res.headers[k] = v; };
        res.status = (c) => { res.statusCode = c; return res; };
        res.json = (b) => { res.body = b; return res; };
        return res;
      };

      const next1 = jest.fn();
      await v1Mw({ headers: { 'x-api-key': 'sk-rag-test' }, params: {} }, makeRes(), next1);
      expect(next1).toHaveBeenCalledTimes(1);
      expect(findCfgSpy).toHaveBeenCalledTimes(1);
      expect(findNodeSpy).toHaveBeenCalledTimes(1);

      // 2da llamada /v1: HIT en RAM
      const next2 = jest.fn();
      await v1Mw({ headers: { 'x-api-key': 'sk-rag-test' }, params: {} }, makeRes(), next2);
      expect(next2).toHaveBeenCalledTimes(1);
      expect(findCfgSpy).toHaveBeenCalledTimes(1);
      expect(findNodeSpy).toHaveBeenCalledTimes(1);

      // Llamada /mcp global: también HIT en RAM (0 queries extra)
      const next3 = jest.fn();
      await mcpGlobalMw({ headers: { 'x-api-key': 'sk-rag-global' }, params: { ragId: 'rag-1' } }, makeRes(), next3);
      expect(next3).toHaveBeenCalledTimes(1);
      expect(findCfgSpy).toHaveBeenCalledTimes(1);
      expect(findNodeSpy).toHaveBeenCalledTimes(1);

      // Nunca escribe contexto de inferencia en Redis global
      expect(redisSetSpy).not.toHaveBeenCalled();

      // Nunca cachea null
      const nullLoader = jest.fn(async () => null);
      await inferenceCache.getOrLoadInferenceContext('rag-missing', nullLoader);
      await inferenceCache.getOrLoadInferenceContext('rag-missing', nullLoader);
      expect(nullLoader).toHaveBeenCalledTimes(2);
      expect(ApiKeyRepository).toBeDefined();
    });

    test('los 4 servicios productores (RagConfigService, RagCrudService, KeyRotationWorker, CommunityQuotaAndHardCapGuard) invocan invalidateInferenceContext', () => {
      const files = [
        'backend/services/RagConfigService.js',
        'backend/services/RagCrudService.js',
        'backend/services/security/KeyRotationWorker.js',
        'backend/services/rag/CommunityQuotaAndHardCapGuard.js',
      ];
      for (const rel of files) {
        const src = fs.readFileSync(path.join(REPO_ROOT, rel), 'utf8');
        expect(src).toMatch(/invalidateInferenceContext\s*\(/);
      }
    });
  });

  // ── 2A.2: JWT Micro-caché <= 30s ───────────────────────────────────────────
  describe('2A.2 — Micro-caché JWT <= 30s, exclusión AdminAuthProxy y revocación inmediata', () => {
    const authHelpers = require('../lib/authHelpers');
    const supabase = require('../lib/supabase');
    const { AdminAuthProxy } = require('../proxies/AdminAuthProxy');

    beforeEach(() => {
      authHelpers.clearJwtAuthCache();
      process.env.JWT_AUTH_CACHE_TTL_MS = '30000';
    });

    test('cachea JWT con exp numérico futuro, respeta exp < 30s y rechaza sin exp futuro', async () => {
      const nowSec = Math.floor(Date.now() / 1000);
      const validToken = makeJwt({ sub: 'u-1', exp: nowSec + 120 });
      const verifier = jest.fn(async () => ({ data: { user: { id: 'u-1' } }, error: null }));

      const r1 = await authHelpers.getVerifiedUserWithCache(validToken, verifier);
      const r2 = await authHelpers.getVerifiedUserWithCache(validToken, verifier);
      expect(r1.data.user.id).toBe('u-1');
      expect(r2.data.user.id).toBe('u-1');
      expect(verifier).toHaveBeenCalledTimes(1);

      // Token sin exp numérico no se cachea
      const noExpToken = makeJwt({ sub: 'u-2' });
      await authHelpers.getVerifiedUserWithCache(noExpToken, verifier);
      await authHelpers.getVerifiedUserWithCache(noExpToken, verifier);
      expect(verifier).toHaveBeenCalledTimes(3);

      // Token con exp pasado no se cachea
      const expiredToken = makeJwt({ sub: 'u-3', exp: nowSec - 10 });
      await authHelpers.getVerifiedUserWithCache(expiredToken, verifier);
      await authHelpers.getVerifiedUserWithCache(expiredToken, verifier);
      expect(verifier).toHaveBeenCalledTimes(5);

      // Token con exp < 30s expira antes del techo de 30s
      jest.useFakeTimers();
      const fakeNow = Date.now();
      jest.setSystemTime(fakeNow);
      const shortToken = makeJwt({ sub: 'u-4', exp: Math.floor(fakeNow / 1000) + 5 });
      const shortVerifier = jest.fn(async () => ({ data: { user: { id: 'u-4' } }, error: null }));
      await authHelpers.getVerifiedUserWithCache(shortToken, shortVerifier);
      jest.advanceTimersByTime(4000);
      await authHelpers.getVerifiedUserWithCache(shortToken, shortVerifier);
      expect(shortVerifier).toHaveBeenCalledTimes(1);
      jest.advanceTimersByTime(2000);
      await authHelpers.getVerifiedUserWithCache(shortToken, shortVerifier);
      expect(shortVerifier).toHaveBeenCalledTimes(2);
    });

    test('AdminAuthProxy excluye estrictamente la micro-caché JWT', async () => {
      const proxySrc = fs.readFileSync(
        path.join(REPO_ROOT, 'backend', 'proxies', 'AdminAuthProxy.js'),
        'utf8'
      );
      expect(proxySrc).not.toMatch(/getVerifiedUserWithCache/);

      const nowSec = Math.floor(Date.now() / 1000);
      const adminJwt = makeJwt({ sub: 'adm-1', aal: 'aal2', exp: nowSec + 300 });
      supabase.auth.getUser.mockClear();
      supabase.auth.getUser.mockResolvedValue({
        data: { user: { id: 'adm-1', email: 'a@test.local' } },
        error: null,
      });
      supabase.from.mockReturnValue({
        select: () => ({
          eq: () => ({
            eq: () => ({
              maybeSingle: async () => ({ data: { role: 'SUPER_ADMIN', mfa_required: true }, error: null }),
            }),
          }),
        }),
      });

      const res1 = await AdminAuthProxy.verifyRbacAndMfa({ headers: { authorization: `Bearer ${adminJwt}` } });
      const res2 = await AdminAuthProxy.verifyRbacAndMfa({ headers: { authorization: `Bearer ${adminJwt}` } });
      expect(res1.ok).toBe(true);
      expect(res2.ok).toBe(true);
      expect(supabase.auth.getUser).toHaveBeenCalledTimes(2);
    });

    test('DELETE /api/auth/session revoca el token inmediatamente y DeleteAccountGdprCommand revoca múltiples tokens via invalidateJwtUser', async () => {
      const request = require('supertest');
      const app = require('../index');
      const { DeleteAccountGdprCommand } = require('../services/user/DeleteAccountGdprCommand');

      const nowSec = Math.floor(Date.now() / 1000);
      const tokA = makeJwt({ sub: 'u-gdpr', sid: 'a', exp: nowSec + 300 });
      const tokB = makeJwt({ sub: 'u-gdpr', sid: 'b', exp: nowSec + 300 });
      const tokSession = makeJwt({ sub: 'u-logout', sid: 's', exp: nowSec + 300 });

      const verifier = jest.fn(async (t) => ({
        data: { user: { id: t === tokSession ? 'u-logout' : 'u-gdpr' } },
        error: null,
      }));

      await authHelpers.getVerifiedUserWithCache(tokSession, verifier);
      await authHelpers.getVerifiedUserWithCache(tokA, verifier);
      await authHelpers.getVerifiedUserWithCache(tokB, verifier);
      expect(verifier).toHaveBeenCalledTimes(3);

      // Logout revoca inmediatamente tokSession
      const delRes = await request(app)
        .delete('/api/auth/session')
        .set('Authorization', `Bearer ${tokSession}`);
      expect(delRes.status).toBe(200);

      await authHelpers.getVerifiedUserWithCache(tokSession, verifier);
      expect(verifier).toHaveBeenCalledTimes(4);

      // DeleteAccountGdprCommand revoca AMBOS tokens activos (tokA y tokB) del mismo userId
      const cmd = new DeleteAccountGdprCommand({
        supabase: {
          auth: { admin: { deleteUser: jest.fn(async () => ({ error: null })) } },
          storage: { from: () => ({ list: async () => ({ data: [], error: null }), remove: async () => ({ error: null }) }) },
          from: () => ({
            select: () => ({ eq: () => ({ single: async () => ({ data: { credits: 0 }, error: null }), maybeSingle: async () => ({ data: null, error: null }) }) }),
            update: () => ({ eq: async () => ({ error: null }) }),
            insert: async () => ({ error: null }),
          }),
        },
        userRepository: {
          findById: jest.fn(async () => ({ id: 'u-gdpr', credits: 0, username: 'victim' })),
          anonymizeUserAtomic: jest.fn(async () => ({ anonymizedAt: new Date().toISOString(), viaRpc: true })),
        },
        apiKeyRepository: {
          revokeAllByUserId: jest.fn(async () => ({ revokedCount: 0 })),
        },
        auditLogService: { log: jest.fn(async () => undefined) },
      });

      const receipt = await cmd.execute('u-gdpr', '127.0.0.1');
      expect(receipt.anonymized).toBe(true);

      await authHelpers.getVerifiedUserWithCache(tokA, verifier);
      await authHelpers.getVerifiedUserWithCache(tokB, verifier);
      expect(verifier).toHaveBeenCalledTimes(6);
    });
  });

  // ── D18: GET /api/users/:username/rags ─────────────────────────────────────
  describe('D18 — GET /api/users/:username/rags aislamiento de privacidad', () => {
    const UserController = require('../controllers/UserController');
    const userRepository = require('../repositories/UserRepository');
    const ragNodeRepository = require('../repositories/RagNodeRepository');
    const supabase = require('../lib/supabase');

    function mockRes() {
      const res = { statusCode: 200, body: null };
      res.status = (c) => { res.statusCode = c; return res; };
      res.json = (b) => { res.body = b; return res; };
      return res;
    }

    const baseRow = (id, visibility) => ({
      id,
      title: `RAG ${id}`,
      visibility,
      creator_id: 'owner-1',
      rag_configs: [{ neo4j_password_enc: 'ENC_SECRET', pinecone_api_key_enc: 'ENC_PC', embedding_api_key_enc: 'ENC_EMB' }],
      tools: [{ id: 't1', status: 'PROMOTED' }],
    });

    test('anónimo y tercero reciben solo RAGs públicos y 0 credenciales cifradas', async () => {
      jest.spyOn(userRepository, 'findByUsername').mockResolvedValue({ id: 'owner-1', username: 'alice' });
      const findSpy = jest.spyOn(ragNodeRepository, 'findByCreatorId').mockImplementation(async (_uid, { includePrivate }) => {
        const all = [baseRow('pub-1', 'public'), baseRow('priv-1', 'private')];
        return includePrivate ? all : all.filter((r) => r.visibility === 'public');
      });

      // Anónimo
      const resAnon = mockRes();
      await UserController.getUserRags({ params: { username: 'alice' }, headers: {} }, resAnon, jest.fn());
      expect(resAnon.statusCode).toBe(200);
      expect(findSpy).toHaveBeenLastCalledWith('owner-1', { includePrivate: false });
      expect(resAnon.body.rags).toHaveLength(1);
      expect(resAnon.body.rags[0].id).toBe('pub-1');
      expect(JSON.stringify(resAnon.body)).not.toContain('ENC_SECRET');
      expect(JSON.stringify(resAnon.body)).not.toContain('ENC_PC');

      // Tercero autenticado
      supabase.auth.getUser.mockResolvedValue({ data: { user: { id: 'other-user' } }, error: null });
      const resThird = mockRes();
      await UserController.getUserRags(
        { params: { username: 'alice' }, headers: { authorization: 'Bearer third-jwt' } },
        resThird,
        jest.fn()
      );
      expect(resThird.statusCode).toBe(200);
      expect(findSpy).toHaveBeenLastCalledWith('owner-1', { includePrivate: false });
      expect(resThird.body.rags).toHaveLength(1);
      expect(JSON.stringify(resThird.body)).not.toContain('ENC_SECRET');
    });

    test('el dueño recibe públicos y privados sanitizados (sin credenciales cifradas)', async () => {
      jest.spyOn(userRepository, 'findByUsername').mockResolvedValue({ id: 'owner-1', username: 'alice' });
      const findSpy = jest.spyOn(ragNodeRepository, 'findByCreatorId').mockResolvedValue([
        baseRow('pub-1', 'public'),
        baseRow('priv-1', 'private'),
      ]);
      supabase.auth.getUser.mockResolvedValue({ data: { user: { id: 'owner-1' } }, error: null });

      const resOwner = mockRes();
      await UserController.getUserRags(
        { params: { username: 'alice' }, headers: { authorization: 'Bearer owner-jwt' } },
        resOwner,
        jest.fn()
      );
      expect(resOwner.statusCode).toBe(200);
      expect(findSpy).toHaveBeenLastCalledWith('owner-1', { includePrivate: true });
      expect(resOwner.body.rags.map((r) => r.id)).toEqual(['pub-1', 'priv-1']);
      expect(JSON.stringify(resOwner.body)).not.toContain('ENC_SECRET');
      expect(JSON.stringify(resOwner.body)).not.toContain('ENC_PC');
      expect(JSON.stringify(resOwner.body)).not.toContain('ENC_EMB');
    });
  });

  // ── D21/D22: validate.js, errors.js & modelRegistry.fallback.json ──────────
  describe('D21/D22 — validate.js (Ajv), errors.js (AppError) y modelRegistry.fallback.json', () => {
    const validate = require('../middleware/validate');
    const errors = require('../lib/errors');

    test('validate.js maneja req.body === undefined -> 400 y valida JSON Schema con Ajv', () => {
      const nextMissing = jest.fn();
      validate(['name'])({ body: undefined }, {}, nextMissing);
      expect(nextMissing).toHaveBeenCalledTimes(1);
      const errMissing = nextMissing.mock.calls[0][0];
      expect(errMissing.statusCode).toBe(400);
      expect(errMissing.code).toBe('VALIDATION_ERROR');

      const schema = {
        type: 'object',
        required: ['amount'],
        properties: { amount: { type: 'number', minimum: 1 } },
        additionalProperties: false,
      };
      const mw = validate(schema);

      const nextInvalid = jest.fn();
      mw({ body: { amount: 0 } }, {}, nextInvalid);
      expect(nextInvalid.mock.calls[0][0].statusCode).toBe(400);

      const nextUndefined = jest.fn();
      mw({ body: undefined }, {}, nextUndefined);
      expect(nextUndefined.mock.calls[0][0].statusCode).toBe(400);

      const nextValid = jest.fn();
      mw({ body: { amount: 42 } }, {}, nextValid);
      expect(nextValid).toHaveBeenCalledWith();
    });

    test('errors.js preserva InvalidApiKeyError y QuotaExceededError junto a subclases de AppError', () => {
      const apiErr = new errors.InvalidApiKeyError('bad key');
      expect(apiErr.name).toBe('InvalidApiKeyError');
      expect(apiErr.statusCode).toBe(401);
      expect(apiErr.apiKeyInvalid).toBe(true);

      const qErr = new errors.QuotaExceededError({ provider: 'gemini', retryDelay: '30s' });
      expect(qErr.name).toBe('QuotaExceededError');
      expect(qErr.statusCode).toBe(429);
      expect(qErr.provider).toBe('gemini');
      expect(qErr.retryDelay).toBe('30s');

      const classes = [
        [errors.BadRequestError, 400, 'BAD_REQUEST'],
        [errors.UnauthorizedError, 401, 'UNAUTHORIZED'],
        [errors.ForbiddenError, 403, 'FORBIDDEN'],
        [errors.NotFoundError, 404, 'NOT_FOUND'],
        [errors.ConflictError, 409, 'CONFLICT'],
        [errors.TooManyRequestsError, 429, 'TOO_MANY_REQUESTS'],
        [errors.InternalServerError, 500, 'INTERNAL_ERROR'],
      ];
      for (const [Cls, status, code] of classes) {
        const e = new Cls('msg');
        expect(e).toBeInstanceOf(errors.AppError);
        expect(e.isOperational).toBe(true);
        expect(e.statusCode).toBe(status);
        expect(e.code).toBe(code);
      }
    });

    test('frontend/src/data/modelRegistry.fallback.json no contiene campos internos ni modelos removidos', () => {
      const fallbackPath = path.join(
        REPO_ROOT,
        'frontend',
        'src',
        'data',
        'modelRegistry.fallback.json'
      );
      const raw = fs.readFileSync(fallbackPath, 'utf8');
      expect(raw).not.toMatch(/"envKey"\s*:/);
      expect(raw).not.toMatch(/"internalProvider"\s*:/);
      expect(raw).not.toMatch(/"aliases"\s*:/);
      expect(raw).not.toMatch(/"removed"\s*:\s*true/);
    });
  });
});
