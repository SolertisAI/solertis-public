'use strict';

/**
 * @file phase15.financialIntegrityQueuesCsrf.test.js
 * @description Suite adversarial consolidada de Fase 3 (Sprint 3.5):
 *   1. D09 — Escrow real MCP en 2 fases (carrera refund vs payout), llamadas gratuitas/descuento 100%,
 *            y verificación estática de la migración SQL `20261230180000_phase3_mcp_escrow_and_outbox_poison_pill.sql`.
 *   2. D12 — Poison pills, heartbeat (90s) + fencing (`INSTANCE_ID`), reconcileExpiredLocks atómico,
 *            SystemMetricsCollector (`jobQueue.failed`), SystemHealthGovernor (baseline + alerta delta),
 *            QueueAdminRepository (allowlist, redacción recursiva, sin SELECT *, replay condicional),
 *            y RBAC SUPER_ADMIN + audit_logs en `/api/admin/queues/*`.
 *   3. D05 / D06 / D07 / D08 — CSRF Origin Guard, POST /api/auth/session (JWT & Max-Age clamp),
 *            CypherGeneratorService (anti-OR/tautología/UNION/CALL + filtro post-ejecución tenant),
 *            PayPalService (rechazo HS256 en prod + API oficial verify-webhook-signature),
 *            PayPalPaymentProcessor (fail-closed en prod + rechazo moneda no-USD),
 *            AdminAuthProxy (anti-bypass MFA vía app_metadata),
 *            AvatarService (rechazo PNG/JPEG truncados),
 *            Neo4jTenantRouter (rechazo slugs con inyección PostgREST).
 *   4. D13 — BoundedLruMap (constructor opciones/posicional, LRU, TTL), ajvCache (cap 250) y
 *            MemoryRateLimiter (sin timers setTimeout por request).
 */

process.env.NODE_ENV = 'test';

const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const express = require('express');
const request = require('supertest');

const supabase = require('../lib/supabase');
if (typeof supabase.rpc !== 'function') {
  supabase.rpc = jest.fn(async () => ({ data: null, error: null }));
}
if (!supabase.auth) {
  supabase.auth = { getUser: jest.fn(async () => ({ data: { user: null }, error: null })) };
} else if (typeof supabase.auth.getUser !== 'function') {
  supabase.auth.getUser = jest.fn(async () => ({ data: { user: null }, error: null }));
}
const { SESSION_COOKIE_NAME } = require('../lib/authHelpers');
const { BoundedLruMap } = require('../lib/boundedLruMap');
const { ajv, getCompiledSchema } = require('../lib/ajvCache');
const { RedisCache } = require('../lib/redisCache');
const { MemoryRateLimiter } = require('../services/RateLimiter');

const JobQueueService = require('../services/JobQueueService');
const BaseRepository = require('../repositories/BaseRepository');
const QueueAdminRepository = require('../repositories/QueueAdminRepository');
const { ALLOWED_QUEUES, redactSensitivePayload } = QueueAdminRepository;
const { McpNodeRepository } = require('../repositories/McpNodeRepository');
const { SystemMetricsCollector } = require('../services/monitoring/SystemMetricsCollector');
const { SystemHealthGovernor } = require('../services/monitoring/SystemHealthGovernor');
const EscrowReconciliationService = require('../services/EscrowReconciliationService');
const { ControlInvocarHerramientaMCP } = require('../controls/control_InvocarHerramientaMCP');

const createCsrfOriginGuard = require('../middleware/csrfOriginGuard');
const CypherGeneratorService = require('../services/llm/CypherGeneratorService');
const LLMHelper = require('../services/LLMHelper');
const Neo4jHelper = require('../services/Neo4jHelper');
const paypalService = require('../services/PayPalService');
const { PayPalPaymentProcessor } = require('../services/paypal/PayPalPaymentProcessor');
const { AdminAuthProxy } = require('../proxies/AdminAuthProxy');
const avatarService = require('../services/user/AvatarService');
const { Neo4jTenantRouter } = require('../services/rag/Neo4jTenantRouter');
const adminRoutes = require('../routes/admin.routes');
const app = require('../index');

const MIGRATION_PATH = path.resolve(
  __dirname,
  '../../supabase/migrations/20261230180000_phase3_mcp_escrow_and_outbox_poison_pill.sql'
);

const ESCROW_RECON_PATH = path.resolve(
  __dirname,
  '../services/EscrowReconciliationService.js'
);

const makeJwt = (payload) => {
  const h = Buffer.from(JSON.stringify({ alg: 'HS256', typ: 'JWT' })).toString('base64url');
  const p = Buffer.from(JSON.stringify(payload)).toString('base64url');
  return `${h}.${p}.sig`;
};

const createMockDb = () => {
  const state = {
    tables: {
      job_queue: [],
      rag_sync_outbox: [],
      financial_events_outbox: [],
      admin_roles: [],
      audit_logs: [],
      mcp_usage_log: [],
    },
    history: {
      eq: [],
      update: [],
      select: [],
      in: [],
      order: [],
      auditInserts: [],
    },
  };

  class MockQueryBuilder {
    constructor(table) {
      this.table = table;
      this.filters = [];
      this.inFilters = [];
      this.ltFilters = [];
      this.selectCols = null;
      this.updateData = null;
      this.insertData = null;
      this.isSingle = false;
      this.isMaybeSingle = false;
      this.limitVal = null;
    }

    select(cols) {
      this.selectCols = cols;
      state.history.select.push({ table: this.table, cols });
      return this;
    }

    eq(field, value) {
      this.filters.push({ field, value });
      state.history.eq.push({ table: this.table, field, value });
      return this;
    }

    lt(field, value) {
      this.ltFilters.push({ field, value });
      return this;
    }

    in(field, values) {
      this.inFilters.push({ field, values });
      state.history.in.push({ table: this.table, field, values });
      return this;
    }

    order(field, opts) {
      state.history.order.push({ table: this.table, field, opts });
      return this;
    }

    limit(val) {
      this.limitVal = val;
      return this;
    }

    single() {
      this.isSingle = true;
      return this;
    }

    maybeSingle() {
      this.isMaybeSingle = true;
      return this;
    }

    update(data) {
      this.updateData = data;
      state.history.update.push({ table: this.table, data });
      return this;
    }

    insert(data) {
      this.insertData = data;
      if (this.table === 'audit_logs') {
        state.history.auditInserts.push(data);
      }
      return this;
    }

    _matches(row) {
      for (const f of this.filters) {
        if (row[f.field] !== f.value) return false;
      }
      for (const f of this.inFilters) {
        if (!f.values.includes(row[f.field])) return false;
      }
      for (const f of this.ltFilters) {
        if (row[f.field] == null || !(String(row[f.field]) < String(f.value))) return false;
      }
      return true;
    }

    async then(resolve) {
      if (!state.tables[this.table]) state.tables[this.table] = [];
      const table = state.tables[this.table];

      if (this.insertData) {
        const items = Array.isArray(this.insertData) ? this.insertData : [this.insertData];
        const inserted = items.map((d, i) => ({ id: d.id || `ins-${i}`, ...d }));
        table.push(...inserted);
        return resolve({ data: Array.isArray(this.insertData) ? inserted : inserted[0], error: null });
      }

      if (this.updateData) {
        const updated = [];
        for (const row of table) {
          if (this._matches(row)) {
            Object.assign(row, this.updateData);
            updated.push({ ...row });
          }
        }
        const data = (this.isSingle || this.isMaybeSingle) ? (updated[0] || null) : updated;
        return resolve({ data, error: null });
      }

      let rows = table.filter((r) => this._matches(r));
      if (this.limitVal) rows = rows.slice(0, this.limitVal);
      const data = (this.isSingle || this.isMaybeSingle) ? (rows[0] || null) : rows.map((r) => ({ ...r }));
      return resolve({ data, error: null });
    }
  }

  return {
    state,
    fromImpl: (table) => new MockQueryBuilder(table),
  };
};

// ============================================================================
// 1. D09 — MCP 2-Phase Financial Integrity (Race Refund-vs-Payout)
// ============================================================================
describe('D09 — MCP 2-Phase Financial Integrity (Escrow, Free Calls & SQL Migration)', () => {
  afterEach(() => {
    jest.restoreAllMocks();
  });

  test('EscrowReconciliationService no accede directamente a mcp_usage_log vía .from()', () => {
    const src = fs.readFileSync(ESCROW_RECON_PATH, 'utf8');
    expect(src).not.toMatch(/\.from\(\s*['"]mcp_usage_log['"]\s*\)/);
    expect(src).toContain('mcpNodeRepository');
  });

  test('hold pago expirado -> reconcileExpiredMcpHolds reembolsa -> completeSuccess tardío devuelve settled=false -> NO encola mcp-payout', async () => {
    const db = createMockDb();
    const expiredIso = new Date(Date.now() - 10 * 60_000).toISOString();
    const usageLogId = 'usage-hold-1';

    db.state.tables.mcp_usage_log.push({
      id: usageLogId,
      mcp_node_id: 'mcp-1',
      caller_user_id: 'user-1',
      status: 'pending',
      charge_cents: 100,
      platform_fee_cents: 10,
      creator_earnings_cents: 90,
      expires_at: expiredIso,
      output_json: null,
      duration_ms: null,
    });

    const fromSpy = jest.spyOn(supabase, 'from').mockImplementation(db.fromImpl);
    const rpcSpy = jest.spyOn(supabase, 'rpc').mockImplementation(async (fn, args) => {
      if (fn === 'atomic_mcp_refund') {
        const row = db.state.tables.mcp_usage_log.find((r) => r.id === args.p_usage_log_id);
        if (row && ['pending', 'error', 'timeout'].includes(row.status)) {
          row.status = 'refunded';
          row.error_message = args.p_error_message;
          row.expires_at = null;
        }
        return { data: null, error: null };
      }
      if (fn === 'atomic_complete_mcp_usage') {
        const row = db.state.tables.mcp_usage_log.find((r) => r.id === args.p_usage_log_id);
        if (!row) return { data: { settled: false, current_status: 'not_found' }, error: null };
        if (row.status === 'pending' || (row.status === 'success' && Number(row.charge_cents || 0) === 0)) {
          row.status = 'success';
          row.output_json = args.p_output_json;
          row.duration_ms = args.p_duration_ms;
          row.expires_at = null;
          return { data: { settled: true, current_status: 'success' }, error: null };
        }
        return { data: { settled: false, current_status: row.status }, error: null };
      }
      return { data: null, error: null };
    });

    const refundedCount = await EscrowReconciliationService.reconcileExpiredMcpHolds();
    expect(refundedCount).toBe(1);
    expect(db.state.tables.mcp_usage_log[0].status).toBe('refunded');
    expect(rpcSpy).toHaveBeenCalledWith('atomic_mcp_refund', expect.objectContaining({
      p_usage_log_id: usageLogId,
    }));
    expect(fromSpy).toHaveBeenCalledWith('mcp_usage_log');

    const repo = new McpNodeRepository({ supabaseClient: supabase });
    const lateComplete = await repo.updateUsageLogSuccess(usageLogId, {
      outputJson: { answer: 'too late' },
      durationMs: 1200,
    });
    expect(lateComplete).toEqual({ settled: false, currentStatus: 'refunded' });
    expect(db.state.tables.mcp_usage_log[0].output_json).toBeNull();

    // Ambos flujos (directo e integrado desde RAG) NO deben encolar mcp-payout cuando settled === false
    const enqueueMock = jest.fn().mockResolvedValue({ id: 'job-payout-should-not-exist' });
    const fakePipeline = {
      execute: jest.fn(async () => ({
        data: { answer: 'too late' },
        meta: { duration_ms: 1200, charge_cents: 100, status: 'success', usage_log_id: usageLogId },
        node: { id: 'mcp-1', creator_id: 'creator-1', title: 'Tool 1' },
        billingResult: {
          usageLogId,
          chargeCents: 100,
          creatorEarningsCents: 90,
          settled: lateComplete.settled,
          currentStatus: lateComplete.currentStatus,
        },
      })),
    };
    const silentLogger = { warn: jest.fn(), info: jest.fn(), error: jest.fn() };
    const control = new ControlInvocarHerramientaMCP({
      directPipeline: fakePipeline,
      integratedPipeline: fakePipeline,
      jobQueueService: { enqueue: enqueueMock },
      logger: silentLogger,
    });

    await control.invocarDirecto('mcp-1', 'user-1', { q: 'hi' });
    await control.invocarDesdeRag('mcp-1', 'rag-1', 'owner-1', { q: 'hi' });
    expect(enqueueMock).not.toHaveBeenCalled();
    expect(silentLogger.warn).toHaveBeenCalledTimes(2);

    // Control positivo: cuando settled === true y creatorEarningsCents > 0, SÍ encola mcp-payout
    fakePipeline.execute.mockResolvedValueOnce({
      data: { answer: 'on time' },
      meta: { duration_ms: 100, charge_cents: 100, status: 'success', usage_log_id: 'usage-ok' },
      node: { id: 'mcp-1', creator_id: 'creator-1', title: 'Tool 1' },
      billingResult: {
        usageLogId: 'usage-ok',
        chargeCents: 100,
        creatorEarningsCents: 90,
        settled: true,
        currentStatus: 'success',
      },
    });
    await control.invocarDirecto('mcp-1', 'user-1', { q: 'hi' });
    expect(enqueueMock).toHaveBeenCalledTimes(1);
    expect(enqueueMock).toHaveBeenCalledWith(
      'mcp-payout',
      expect.objectContaining({
        creatorId: 'creator-1',
        amountCents: 90,
        usageLogId: 'usage-ok',
      }),
      'mcp-payout:usage-ok'
    );
  });

  test('llamada gratuita / descuento badge 100% (p_amount=0 -> status=success) persiste output_json y duration_ms con settled=true', async () => {
    const row = {
      id: 'usage-free-1',
      status: 'success',
      charge_cents: 0,
      output_json: null,
      duration_ms: null,
    };

    const mockSupabase = {
      rpc: jest.fn(async (fn, args) => {
        if (fn === 'atomic_complete_mcp_usage' && args.p_usage_log_id === row.id) {
          if (row.status === 'pending' || (row.status === 'success' && row.charge_cents === 0)) {
            row.output_json = args.p_output_json;
            row.duration_ms = args.p_duration_ms;
            return { data: { settled: true, current_status: 'success' }, error: null };
          }
          return { data: { settled: false, current_status: row.status }, error: null };
        }
        return { data: null, error: null };
      }),
    };

    const repo = new McpNodeRepository({ supabaseClient: mockSupabase });
    const result = await repo.updateUsageLogSuccess(row.id, {
      outputJson: { ok: true, free: true },
      durationMs: 42,
    });

    expect(result).toEqual({ settled: true, currentStatus: 'success' });
    expect(row.output_json).toEqual({ ok: true, free: true });
    expect(row.duration_ms).toBe(42);
  });

  test('migración SQL define los 7 RPCs blindados con SECURITY DEFINER, search_path, FOR UPDATE, REVOKE/GRANT y guard uploading', () => {
    const sql = fs.readFileSync(MIGRATION_PATH, 'utf8');

    const rpcs = [
      'atomic_mcp_charge',
      'atomic_direct_mcp_charge',
      'atomic_complete_mcp_usage',
      'atomic_mcp_refund',
      'atomic_mcp_payout',
      'claim_outbox_event_atomic',
      'reconcile_expired_job_locks_atomic',
    ];

    const extractBody = (name) => {
      const startRe = new RegExp(`CREATE OR REPLACE FUNCTION public\\.${name}\\b`, 'i');
      const m = startRe.exec(sql);
      expect(m).not.toBeNull();
      const after = sql.slice(m.index);
      const endIdx = after.indexOf('$$;');
      expect(endIdx).toBeGreaterThan(0);
      return after.slice(0, endIdx + 3);
    };

    for (const rpc of rpcs) {
      const body = extractBody(rpc);
      expect(body).toMatch(/SECURITY DEFINER/i);
      expect(body).toMatch(/SET search_path\s*=\s*public,\s*pg_temp/i);

      const revokeRe = new RegExp(
        `REVOKE ALL ON FUNCTION public\\.${rpc}\\([^)]*\\) FROM PUBLIC,\\s*anon,\\s*authenticated;`,
        'i'
      );
      const grantRe = new RegExp(
        `GRANT EXECUTE ON FUNCTION public\\.${rpc}\\([^)]*\\) TO service_role;`,
        'i'
      );
      expect(sql).toMatch(revokeRe);
      expect(sql).toMatch(grantRe);
    }

    const completeBody = extractBody('atomic_complete_mcp_usage');
    expect(completeBody).toMatch(/FOR UPDATE/i);
    expect(completeBody).toMatch(/v_status\s*=\s*'pending'\s*OR\s*\(v_status\s*=\s*'success'\s*AND\s*COALESCE\(v_charge,\s*0\)\s*=\s*0\)/i);

    const refundBody = extractBody('atomic_mcp_refund');
    expect(refundBody).toMatch(/FOR UPDATE/i);
    expect(refundBody).toMatch(/NOT IN\s*\(\s*'pending',\s*'error',\s*'timeout'\s*\)/i);

    const payoutBody = extractBody('atomic_mcp_payout');
    expect(payoutBody).toMatch(/FOR UPDATE/i);
    expect(payoutBody).toMatch(/v_status\s+IS DISTINCT FROM\s+'success'/i);

    const claimBody = extractBody('claim_outbox_event_atomic');
    expect(claimBody).toMatch(/data_source_id/i);
    expect(claimBody).toMatch(/ds\.status\s*=\s*'uploading'/i);
    expect(claimBody).toMatch(/dead_letter/i);
  });
});

// ============================================================================
// 2. D12 — Poison Pills, Fencing/Heartbeat, Delta Alerts & Admin Queue Replay
// ============================================================================
describe('D12 — JobQueueService, Metrics/Governor Delta Alerts, QueueAdminRepository & Admin RBAC', () => {
  let db;
  let fromSpy;
  let rpcSpy;
  let getUserSpy;

  const adminApp = express();
  adminApp.use(express.json());
  adminApp.use('/api/admin', adminRoutes);

  beforeEach(() => {
    jest.clearAllMocks();
    db = createMockDb();
    fromSpy = jest.spyOn(supabase, 'from').mockImplementation(db.fromImpl);
    rpcSpy = jest.spyOn(supabase, 'rpc').mockImplementation(async (fn) => {
      if (fn === 'reconcile_expired_job_locks_atomic') {
        return { data: { requeued: 2, failed: 1, total: 3 }, error: null };
      }
      return { data: null, error: null };
    });
    getUserSpy = jest.spyOn(supabase.auth, 'getUser');
  });

  afterEach(() => {
    jest.useRealTimers();
    jest.restoreAllMocks();
  });

  test('reconcileExpiredLocks invoca RPC reconcile_expired_job_locks_atomic con p_max_retries=3', async () => {
    const res = await JobQueueService.reconcileExpiredLocks();
    expect(rpcSpy).toHaveBeenCalledWith('reconcile_expired_job_locks_atomic', {
      p_max_retries: 3,
    });
    expect(res).toEqual({ requeued: 2, failed: 1, total: 3 });
    expect(fromSpy).not.toHaveBeenCalled();
  });

  test('processJob inicia heartbeat cada 90_000ms (+5min, fencing locked_by) y lo limpia en finally', async () => {
    jest.useFakeTimers();
    expect(JobQueueService.HEARTBEAT_INTERVAL_MS).toBe(90_000);

    const job = {
      id: 'job-hb-1',
      type: 'test-p15-long-job',
      payload: {},
      status: 'processing',
      locked_by: JobQueueService.INSTANCE_ID,
      locked_until: new Date(Date.now() + 60_000).toISOString(),
      retry_count: 0,
    };
    db.state.tables.job_queue.push(job);

    let resolveHandler;
    JobQueueService.registerHandler('test-p15-long-job', () => new Promise((r) => { resolveHandler = r; }));

    const procPromise = JobQueueService.processJob(job);

    const beforeHb = Date.now() + 90_000;
    await jest.advanceTimersByTimeAsync(90_000);

    const hbUpdates = db.state.history.update.filter((u) => u.table === 'job_queue' && u.data.locked_until && !u.data.status);
    expect(hbUpdates).toHaveLength(1);
    const extendedMs = new Date(hbUpdates[0].data.locked_until).getTime();
    expect(extendedMs - beforeHb).toBeGreaterThanOrEqual(299_000);
    expect(extendedMs - beforeHb).toBeLessThanOrEqual(301_000);
    expect(db.state.history.eq).toContainEqual({ table: 'job_queue', field: 'id', value: 'job-hb-1' });
    expect(db.state.history.eq).toContainEqual({ table: 'job_queue', field: 'locked_by', value: JobQueueService.INSTANCE_ID });

    resolveHandler({ ok: true });
    await procPromise;

    expect(db.state.tables.job_queue[0].status).toBe('completed');
    expect(db.state.tables.job_queue[0].locked_by).toBeNull();

    const countBefore = db.state.history.update.filter((u) => u.data.locked_until && !u.data.status).length;
    await jest.advanceTimersByTimeAsync(180_000);
    const countAfter = db.state.history.update.filter((u) => u.data.locked_until && !u.data.status).length;
    expect(countAfter).toBe(countBefore);
  });

  test('fencing impide sobrescribir completed/failed si otro worker robó el lock', async () => {
    const job = {
      id: 'job-stale-1',
      type: 'test-p15-stale-ok',
      payload: {},
      status: 'processing',
      locked_by: 'worker_other',
      retry_count: 3,
    };
    db.state.tables.job_queue.push({ ...job });

    JobQueueService.registerHandler('test-p15-stale-ok', async () => ({ stolen: true }));
    await JobQueueService.processJob(job);
    expect(db.state.tables.job_queue[0].status).toBe('processing');
    expect(db.state.tables.job_queue[0].locked_by).toBe('worker_other');

    JobQueueService.registerHandler('test-p15-stale-fail', async () => { throw new Error('boom'); });
    await JobQueueService.processJob({ ...job, type: 'test-p15-stale-fail', retry_count: 3 });
    expect(db.state.tables.job_queue[0].status).toBe('processing');
    expect(db.state.tables.job_queue[0].locked_by).toBe('worker_other');
  });

  test('QueueAdminRepository: herencia BaseRepository, allowlist estricta y redacción recursiva', async () => {
    expect(QueueAdminRepository).toBeInstanceOf(BaseRepository);
    expect(ALLOWED_QUEUES).toEqual(['job_queue', 'rag_sync_outbox', 'financial_events_outbox']);

    const input = {
      ragId: 'rag-1',
      apiKey: 'sk-123',
      nested: {
        neo4j_password_enc: 'enc-abc',
        authorization: 'Bearer xyz',
        items: [
          { access_token: 'tok-1', safe: 'ok' },
          { cookie: 'sid=1', clientSecret: 'sec' },
        ],
      },
    };
    const out = redactSensitivePayload(input);
    expect(out.ragId).toBe('rag-1');
    expect(out.apiKey).toBe('[REDACTED]');
    expect(out.nested.neo4j_password_enc).toBe('[REDACTED]');
    expect(out.nested.authorization).toBe('[REDACTED]');
    expect(out.nested.items[0]).toEqual({ access_token: '[REDACTED]', safe: 'ok' });
    expect(out.nested.items[1]).toEqual({ cookie: '[REDACTED]', clientSecret: '[REDACTED]' });
    expect(input.apiKey).toBe('sk-123');

    await expect(QueueAdminRepository.getFailedItems({ queue: 'users' }))
      .rejects.toMatchObject({ statusCode: 400, code: 'INVALID_QUEUE' });
    await expect(QueueAdminRepository.replayFailedItem('transactions', 'id-1'))
      .rejects.toMatchObject({ statusCode: 400, code: 'INVALID_QUEUE' });
  });

  test('QueueAdminRepository: proyecciones explícitas (sin SELECT *) y replay condicional por esquema vivo', async () => {
    db.state.tables.job_queue.push({
      id: 'jq-1',
      type: 'ingest-file',
      payload: { ragId: 'r1', api_key: 'secret-val' },
      status: 'failed',
      retry_count: 3,
      locked_by: 'w1',
      locked_until: '2026-12-30T10:00:00Z',
      completed_at: '2026-12-30T10:00:00Z',
      next_retry_at: '2026-12-30T10:05:00Z',
      error: 'boom',
      created_at: '2026-12-30T10:00:00Z',
    });
    db.state.tables.job_queue.push({ id: 'jq-ok', status: 'completed', payload: {} });
    db.state.tables.rag_sync_outbox.push({
      id: 'rso-1',
      status: 'dead_letter',
      attempts: 5,
      locked_until: '2026-12-30T10:00:00Z',
      next_retry_at: '2026-12-30T10:05:00Z',
      last_error: 'timeout',
      payload: { nested: { token: 't-99' } },
      updated_at: '2026-12-30T10:05:00Z',
    });
    db.state.tables.financial_events_outbox.push({
      id: 'feo-1',
      status: 'failed',
      payload: { amount: 100, password: 'pw' },
      updated_at: '2026-12-30T10:06:00Z',
    });

    const all = await QueueAdminRepository.getFailedItems({ limit: 10 });
    expect(Object.keys(all)).toEqual(['job_queue', 'rag_sync_outbox', 'financial_events_outbox']);
    expect(all.job_queue[0].payload.api_key).toBe('[REDACTED]');
    expect(all.rag_sync_outbox[0].payload.nested.token).toBe('[REDACTED]');
    expect(all.financial_events_outbox[0].payload.password).toBe('[REDACTED]');

    expect(db.state.history.select.length).toBeGreaterThanOrEqual(3);
    for (const call of db.state.history.select) {
      expect(call.cols).not.toBe('*');
      expect(call.cols).not.toContain('*');
    }
    const jqSelect = db.state.history.select.find((s) => s.table === 'job_queue');
    expect(jqSelect.cols).not.toContain('updated_at');
    expect(jqSelect.cols).not.toContain('last_error');

    const jqRes = await QueueAdminRepository.replayFailedItem('job_queue', 'jq-1');
    expect(jqRes.queue).toBe('job_queue');
    expect(jqRes.item.status).toBe('created');
    expect(jqRes.item.retry_count).toBe(0);
    expect(jqRes.item.error).toBeNull();
    expect(jqRes.item.locked_by).toBeNull();
    expect(jqRes.item.locked_until).toBeNull();
    expect(jqRes.item.completed_at).toBeNull();
    expect(jqRes.item.next_retry_at).toBeNull();
    expect(jqRes.item.payload.api_key).toBe('[REDACTED]');

    const jqUpdate = db.state.history.update.find((u) => u.table === 'job_queue');
    expect(jqUpdate.data).not.toHaveProperty('updated_at');
    expect(jqUpdate.data).not.toHaveProperty('last_error');

    const rsoRes = await QueueAdminRepository.replayFailedItem('rag_sync_outbox', 'rso-1');
    expect(rsoRes.item.status).toBe('pending');
    expect(rsoRes.item.attempts).toBe(0);
    expect(rsoRes.item.last_error).toBeNull();
    expect(rsoRes.item.updated_at).toBeTruthy();

    expect(await QueueAdminRepository.replayFailedItem('job_queue', 'jq-ok')).toBeNull();
  });

  test('SystemMetricsCollector expone jobQueue.failed sin alterar totalDeadLetters', async () => {
    const collector = new SystemMetricsCollector({
      supabase: {
        rpc: jest.fn(async () => ({
          data: [{
            job_queue_pending: 2,
            job_queue_dead_letter: 14,
            rag_sync_outbox_pending: 1,
            rag_sync_outbox_dead_letter: 3,
            financial_events_outbox_pending: 0,
            financial_events_outbox_dead_letter: 4,
          }],
          error: null,
        })),
      },
      redisCache: new RedisCache({ forceMemory: true }),
      logger: { info: jest.fn(), warn: jest.fn(), error: jest.fn() },
    });

    const snap = await collector.sampleQueueAndDependencyMetrics();
    expect(snap.queues.jobQueue.failed).toBe(14);
    expect(snap.queues.jobQueue.deadLetter).toBe(14);
    expect(snap.queues.totalDeadLetters).toBe(7);
    collector.stop();
  });

  test('SystemHealthGovernor: baseline silencioso y alerta delta independiente job_queue_failed vs outbox_dead_letter', () => {
    const events = [];
    const gov = new SystemHealthGovernor({
      logger: { info: jest.fn(), warn: jest.fn(), error: jest.fn() },
    });
    gov.subscribe({ update: (ev) => events.push(ev) });

    const makeSnap = (failed, deadLetterOutbox = 0) => ({
      queues: {
        sampledAt: '2026-12-30T21:00:00Z',
        jobQueue: { pending: 0, deadLetter: failed, failed },
        ragSyncOutbox: { pending: 0, deadLetter: deadLetterOutbox },
        financialOutbox: { pending: 0, deadLetter: 0 },
        totalDeadLetters: deadLetterOutbox,
      },
    });

    gov.evaluateAuxiliaryAlerts(makeSnap(14));
    expect(events).toHaveLength(0);

    gov.evaluateAuxiliaryAlerts(makeSnap(14));
    expect(events).toHaveLength(0);

    gov.evaluateAuxiliaryAlerts(makeSnap(16));
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({
      incidentKey: 'job_queue_failed',
      previousCount: 14,
      currentCount: 16,
      delta: 2,
    });

    gov.evaluateAuxiliaryAlerts(makeSnap(10));
    expect(events).toHaveLength(1);

    gov.evaluateAuxiliaryAlerts(makeSnap(11, 2));
    expect(events.map((e) => e.incidentKey)).toEqual([
      'job_queue_failed',
      'outbox_dead_letter',
      'job_queue_failed',
    ]);
  });

  test('RBAC admin routes: bloquea FINANCE con 403 y permite SUPER_ADMIN con audit_logs en replay', async () => {
    const finToken = makeJwt({ sub: 'fin-1', aal: 'aal2', amr: [{ method: 'totp' }] });
    getUserSpy.mockResolvedValue({ data: { user: { id: 'fin-1', email: 'fin@solertis.io' } }, error: null });
    db.state.tables.admin_roles.push({ user_id: 'fin-1', role: 'FINANCE', mfa_required: true, is_active: true });

    const r1 = await request(adminApp).get('/api/admin/queues/failed').set('Authorization', `Bearer ${finToken}`);
    expect(r1.status).toBe(403);
    expect(r1.body.code).toBe('INSUFFICIENT_ADMIN_ROLE');

    const r2 = await request(adminApp).post('/api/admin/queues/job_queue/id-1/replay').set('Authorization', `Bearer ${finToken}`);
    expect(r2.status).toBe(403);
    expect(r2.body.code).toBe('INSUFFICIENT_ADMIN_ROLE');

    const saToken = makeJwt({ sub: 'sa-1', aal: 'aal2', amr: [{ method: 'totp' }] });
    getUserSpy.mockResolvedValue({ data: { user: { id: 'sa-1', email: 'sa@solertis.io' } }, error: null });
    db.state.tables.admin_roles.push({ user_id: 'sa-1', role: 'SUPER_ADMIN', mfa_required: true, is_active: true });
    db.state.tables.job_queue.push({
      id: 'jq-replay-1',
      status: 'failed',
      retry_count: 3,
      error: 'err',
      payload: { secret: 'hide-me' },
    });

    const badQueue = await request(adminApp).get('/api/admin/queues/failed?queue=evil').set('Authorization', `Bearer ${saToken}`);
    expect(badQueue.status).toBe(400);
    expect(badQueue.body.code).toBe('INVALID_QUEUE');

    const listRes = await request(adminApp).get('/api/admin/queues/failed?queue=job_queue').set('Authorization', `Bearer ${saToken}`);
    expect(listRes.status).toBe(200);
    expect(listRes.body.queues.job_queue[0].payload.secret).toBe('[REDACTED]');

    const notFound = await request(adminApp).post('/api/admin/queues/job_queue/missing-id/replay').set('Authorization', `Bearer ${saToken}`);
    expect(notFound.status).toBe(404);

    const replayRes = await request(adminApp).post('/api/admin/queues/job_queue/jq-replay-1/replay').set('Authorization', `Bearer ${saToken}`);
    expect(replayRes.status).toBe(200);
    expect(replayRes.body.success).toBe(true);
    expect(replayRes.body.item.status).toBe('created');
    expect(db.state.history.auditInserts).toHaveLength(1);
    expect(db.state.history.auditInserts[0].action).toBe('ADMIN_QUEUE_REPLAY');
    expect(db.state.history.auditInserts[0].resource_id).toBe('job_queue:jq-replay-1');
  });
});

// ============================================================================
// 3. D05, D06, D07, D08 — CSRF, Session JWT, Cypher, PayPal, MFA, Avatar, Slug
// ============================================================================
describe('D05/D06/D07/D08 — CSRF, Session JWT, Cypher, PayPal, MFA, Avatar & Slug', () => {
  const originalEnv = { ...process.env };
  const originalFetch = globalThis.fetch;

  afterEach(() => {
    jest.restoreAllMocks();
    globalThis.fetch = originalFetch;
    for (const key of ['NODE_ENV', 'CSRF_ORIGIN_GUARD_ENABLED', 'PAYPAL_WEBHOOK_ID', 'PAYPAL_WEBHOOK_SECRET']) {
      if (originalEnv[key] === undefined) {
        delete process.env[key];
      } else {
        process.env[key] = originalEnv[key];
      }
    }
  });

  // --- CSRF Origin Guard ---
  describe('csrfOriginGuard', () => {
    const buildApp = () => {
      const a = express();
      a.use((req, _res, next) => {
        req.cookies = {};
        const raw = req.headers.cookie || '';
        for (const pair of raw.split(';')) {
          const idx = pair.indexOf('=');
          if (idx > 0) {
            req.cookies[pair.slice(0, idx).trim()] = decodeURIComponent(pair.slice(idx + 1).trim());
          }
        }
        next();
      });
      a.use(createCsrfOriginGuard({
        isAllowedOrigin: (origin) => origin === 'https://www.solertis.dev',
      }));
      a.post('/api/test-mutation', (_req, res) => res.status(200).json({ ok: true }));
      a.post('/api/paypal/webhook', (_req, res) => res.status(200).json({ webhook: true }));
      a.get('/api/test-read', (_req, res) => res.status(200).json({ ok: true }));
      return a;
    };

    test('bloquea mutación autenticada por cookie con Origin malicioso o sin Origin/Referer', async () => {
      const a = buildApp();
      const evil = await request(a)
        .post('/api/test-mutation')
        .set('Cookie', `${SESSION_COOKIE_NAME}=jwt.token.here`)
        .set('Origin', 'https://evil.example');
      expect(evil.status).toBe(403);
      expect(evil.body.code).toBe('CSRF_ORIGIN_DENIED');

      const missing = await request(a)
        .post('/api/test-mutation')
        .set('Cookie', `${SESSION_COOKIE_NAME}=jwt.token.here`);
      expect(missing.status).toBe(403);
      expect(missing.body.code).toBe('CSRF_ORIGIN_DENIED');
    });

    test('permite Origin confiable, exenciones explícitas y kill-switch', async () => {
      const a = buildApp();

      const okOrigin = await request(a)
        .post('/api/test-mutation')
        .set('Cookie', `${SESSION_COOKIE_NAME}=jwt.token.here`)
        .set('Origin', 'https://www.solertis.dev');
      expect(okOrigin.status).toBe(200);

      const okWebhook = await request(a)
        .post('/api/paypal/webhook')
        .set('Cookie', `${SESSION_COOKIE_NAME}=jwt.token.here`)
        .set('Origin', 'https://evil.example');
      expect(okWebhook.status).toBe(200);

      const blockedDummyBearer = await request(a)
        .post('/api/test-mutation')
        .set('Cookie', `${SESSION_COOKIE_NAME}=jwt.token.here`)
        .set('Authorization', 'Bearer explicit.jwt.token')
        .set('Origin', 'https://evil.example');
      expect(blockedDummyBearer.status).toBe(403);
      expect(blockedDummyBearer.body.code).toBe('CSRF_ORIGIN_DENIED');

      const okSkRagBearer = await request(a)
        .post('/api/test-mutation')
        .set('Cookie', `${SESSION_COOKIE_NAME}=jwt.token.here`)
        .set('Authorization', 'Bearer sk-rag-explicit-key')
        .set('Origin', 'https://evil.example');
      expect(okSkRagBearer.status).toBe(200);

      const okApiKey = await request(a)
        .post('/api/test-mutation')
        .set('Cookie', `${SESSION_COOKIE_NAME}=jwt.token.here`)
        .set('X-API-Key', 'sk_test_123')
        .set('Origin', 'https://evil.example');
      expect(okApiKey.status).toBe(200);

      const okNoCookie = await request(a)
        .post('/api/test-mutation')
        .set('Origin', 'https://evil.example');
      expect(okNoCookie.status).toBe(200);

      process.env.CSRF_ORIGIN_GUARD_ENABLED = 'false';
      const okKillSwitch = await request(a)
        .post('/api/test-mutation')
        .set('Cookie', `${SESSION_COOKIE_NAME}=jwt.token.here`)
        .set('Origin', 'https://evil.example');
      expect(okKillSwitch.status).toBe(200);
    });
  });

  // --- POST /api/auth/session ---
  describe('POST /api/auth/session', () => {
    test('400 en JWT malformado, 401 si Supabase Auth rechaza, y clamp de Max-Age en [60, 86400]', async () => {
      const getUserSpy = jest.spyOn(supabase.auth, 'getUser');
      getUserSpy.mockClear();

      const badFormat = await request(app)
        .post('/api/auth/session')
        .send({ access_token: 'not-a-three-segment-jwt' });
      expect(badFormat.status).toBe(400);
      expect(getUserSpy).not.toHaveBeenCalled();

      getUserSpy.mockResolvedValueOnce({ data: { user: null }, error: new Error('Invalid JWT') });
      const rejected = await request(app)
        .post('/api/auth/session')
        .send({ access_token: 'aaa.bbb.ccc' });
      expect(rejected.status).toBe(401);

      getUserSpy.mockResolvedValue({ data: { user: { id: 'u-1' } }, error: null });
      const lowClamp = await request(app)
        .post('/api/auth/session')
        .send({ access_token: 'aaa.bbb.ccc', expires_in: 5 });
      expect(lowClamp.status).toBe(200);
      expect(String(lowClamp.headers['set-cookie'])).toContain('Max-Age=60');

      const highClamp = await request(app)
        .post('/api/auth/session')
        .send({ access_token: 'aaa.bbb.ccc', expires_in: 999999 });
      expect(highClamp.status).toBe(200);
      expect(String(highClamp.headers['set-cookie'])).toContain('Max-Age=86400');

      const normal = await request(app)
        .post('/api/auth/session')
        .send({ access_token: 'aaa.bbb.ccc', expires_in: 1800 });
      expect(normal.status).toBe(200);
      expect(String(normal.headers['set-cookie'])).toContain('Max-Age=1800');
    });
  });

  // --- CypherGeneratorService ---
  describe('CypherGeneratorService', () => {
    test('acepta disyunción agrupada con AND y rechaza OR evasivo, tautologías, UNION y CALL', () => {
      const safe = 'MATCH (d:Dato) WHERE d.rag_id = $ragId AND (d.a = 1 OR d.b = 2) RETURN d.content';
      expect(CypherGeneratorService.isReadOnly(safe)).toBe(true);
      expect(CypherGeneratorService.hasRagIdFilter(safe)).toBe(true);

      expect(CypherGeneratorService.hasRagIdFilter('MATCH (d:Dato) WHERE d.rag_id = $ragId OR true RETURN d')).toBe(false);
      expect(CypherGeneratorService.hasRagIdFilter('MATCH (d:Dato) WHERE d.rag_id = $ragId OR 1 = 1 RETURN d')).toBe(false);
      expect(CypherGeneratorService.hasRagIdFilter('MATCH (d:Dato) WHERE d.rag_id = $ragId OR d.other = 1 RETURN d')).toBe(false);
      // Bypasses adversariales detectados en auditoría pre-deploy: paréntesis anidados, XOR y NOT
      expect(CypherGeneratorService.hasRagIdFilter("MATCH (d:Dato) WHERE ((d.rag_id = $ragId) OR (d.type = 'secret')) RETURN d.content")).toBe(false);
      expect(CypherGeneratorService.hasRagIdFilter("MATCH (d:Dato) WHERE (d.type = 'secret' OR (d.rag_id = $ragId)) RETURN d.content")).toBe(false);
      expect(CypherGeneratorService.hasRagIdFilter("MATCH (d:Dato) WHERE d.rag_id = $ragId XOR d.type = 'secret' RETURN d.content")).toBe(false);
      expect(CypherGeneratorService.hasRagIdFilter("MATCH (d:Dato) WHERE (d.rag_id = $ragId XOR d.type = 'secret') RETURN d.content")).toBe(false);
      expect(CypherGeneratorService.hasRagIdFilter('MATCH (d:Dato) WHERE NOT (d.rag_id = $ragId) RETURN d.content')).toBe(false);
      expect(CypherGeneratorService.hasRagIdFilter('MATCH (d:Dato) WHERE NOT d.rag_id = $ragId RETURN d.content')).toBe(false);
      // Control positivo: AND NOT sobre otra propiedad sigue permitido
      expect(CypherGeneratorService.hasRagIdFilter("MATCH (d:Dato) WHERE d.rag_id = $ragId AND (d.a = 1 OR d.b = 2) AND NOT (d.archived = true) RETURN d.content")).toBe(true);

      expect(CypherGeneratorService.isReadOnly('MATCH (d:Dato) WHERE d.rag_id = $ragId RETURN d UNION MATCH (x) RETURN x')).toBe(false);
      expect(CypherGeneratorService.isReadOnly('CALL db.labels()')).toBe(false);
      expect(CypherGeneratorService.isReadOnly('CALL { MATCH (n) RETURN n }')).toBe(false);
    });

    test('retrieveCypherContext consume Array desde runReadOnlyQuery y filtra registros con rag_id ajeno', async () => {
      jest.spyOn(LLMHelper, 'deepseekChat').mockResolvedValue(
        'MATCH (d:Dato) WHERE d.rag_id = $ragId AND (d.a = 1 OR d.b = 2) RETURN d'
      );
      const runSpy = jest.spyOn(Neo4jHelper, 'runReadOnlyQuery').mockResolvedValue([
        { d: { labels: ['Dato'], properties: { rag_id: 'rag-own', content: 'Dato autorizado' } } },
        { d: { labels: ['Dato'], properties: { rag_id: 'rag-foreign', content: 'SECRETO AJENO' } } },
      ]);

      const { contexts, nodeIds } = await CypherGeneratorService.retrieveCypherContext(
        'rag-own',
        'pregunta',
        { uri: 'bolt://test', user: 'neo4j', password: 'pw' },
        {},
        { provider: 'deepseek', model: 'deepseek-chat', apiKey: 'test-key' }
      );

      expect(runSpy).toHaveBeenCalledTimes(1);
      expect(contexts).toHaveLength(1);
      expect(contexts[0]).toContain('Dato autorizado');
      expect(contexts[0]).not.toContain('SECRETO AJENO');
      expect(nodeIds).toEqual(['cypher_0']);
    });
  });

  // --- PayPalService & PayPalPaymentProcessor ---
  describe('PayPalService & PayPalPaymentProcessor', () => {
    test('PayPalService rechaza HS256 en producción incluso con firma HMAC válida', async () => {
      process.env.NODE_ENV = 'production';
      process.env.PAYPAL_WEBHOOK_ID = 'WH-123';
      process.env.PAYPAL_WEBHOOK_SECRET = 'super-secret';

      const ts = new Date().toISOString();
      const rawBody = JSON.stringify({ event_type: 'PAYMENT.CAPTURE.COMPLETED' });
      const sig = crypto
        .createHmac('sha256', process.env.PAYPAL_WEBHOOK_SECRET)
        .update(`tr-1|${ts}|WH-123|0`)
        .digest('base64');

      const valid = await paypalService.verifyWebhook(
        {
          'paypal-auth-algo': 'HS256',
          'paypal-transmission-id': 'tr-1',
          'paypal-transmission-time': ts,
          'paypal-transmission-sig': sig,
        },
        rawBody
      );
      expect(valid).toBe(false);
    });

    test('PayPalService verifica firmas no-HS256 vía /v1/notifications/verify-webhook-signature cuando PAYPAL_WEBHOOK_ID está definido', async () => {
      process.env.NODE_ENV = 'test';
      process.env.PAYPAL_WEBHOOK_ID = 'WH-LIVE-99';

      jest.spyOn(paypalService, 'getAccessToken').mockResolvedValue('tok-abc');
      globalThis.fetch = jest.fn(async (url) => {
        if (String(url).includes('/v1/notifications/verify-webhook-signature')) {
          return {
            ok: true,
            json: async () => ({ verification_status: 'SUCCESS' }),
          };
        }
        throw new Error(`Unexpected fetch URL: ${url}`);
      });

      const ok = await paypalService.verifyWebhook(
        {
          'paypal-auth-algo': 'SHA256withRSA',
          'paypal-transmission-id': 'tr-2',
          'paypal-transmission-time': new Date().toISOString(),
          'paypal-cert-url': 'https://api.paypal.com/v1/notifications/certs/CERT-1',
          'paypal-transmission-sig': 'base64sig',
        },
        JSON.stringify({ id: 'evt-1' })
      );

      expect(ok).toBe(true);
      expect(globalThis.fetch).toHaveBeenCalledTimes(1);
      expect(globalThis.fetch.mock.calls[0][0]).toContain('/v1/notifications/verify-webhook-signature');
    });

    test('PayPalPaymentProcessor es fail-closed en producción (sin fallback inMemoryPayments) y rechaza moneda no-USD', async () => {
      process.env.NODE_ENV = 'production';
      const dbDownSupabase = {
        from: jest.fn(() => ({
          insert: jest.fn(async () => ({ error: new Error('DB unavailable') })),
          select: jest.fn(() => ({
            eq: jest.fn(() => ({
              maybeSingle: jest.fn(async () => ({ data: null, error: new Error('DB unavailable') })),
            })),
          })),
        })),
        rpc: jest.fn(async () => ({ data: null, error: { code: '42883', message: 'function not found' } })),
      };

      const gateway = {
        badgeForAmount: jest.fn(() => null),
        captureGatewayOrder: jest.fn(async () => ({ id: 'ORD-1', status: 'COMPLETED' })),
        extractCaptureStatus: jest.fn(() => 'COMPLETED'),
        extractCapturedCurrency: jest.fn(() => 'EUR'),
        extractCustomId: jest.fn(() => 'u-1'),
        extractCapturedAmount: jest.fn(() => 20),
        extractCaptureId: jest.fn(() => 'CAP-1'),
      };

      const processor = new PayPalPaymentProcessor({
        gateway,
        supabaseClient: dbDownSupabase,
        walletService: { deposit: jest.fn() },
        badgeService: { awardBadge: jest.fn() },
        auditLogService: { logEvent: jest.fn() },
      });

      await expect(processor.persistInitialOrder({
        paypal_order_id: 'ORD-PROD-1',
        user_id: 'u-1',
        amount: 20,
        status: 'CREATED',
      })).rejects.toThrow('DB unavailable');
      expect(processor.inMemoryPayments.size).toBe(0);

      await expect(processor.findPaymentEntity('ORD-PROD-1')).rejects.toThrow('DB unavailable');
      await expect(processor.claimOrder('ORD-PROD-1', { userId: 'u-1', amount: 20 })).rejects.toMatchObject({
        statusCode: 500,
      });

      // Rechazo moneda EUR y faltante en executeGatewayCaptureIfNeeded y resolveSettlementContext
      const eurOutcome = await processor.executeGatewayCaptureIfNeeded('ORD-EUR', 'FRONTEND', {
        userId: 'u-1',
        ipAddress: '127.0.0.1',
      });
      expect(eurOutcome).toMatchObject({ rejected: true, code: 'PAYPAL_UNSUPPORTED_CURRENCY' });

      gateway.extractCapturedCurrency.mockReturnValueOnce('');
      const missingCurr = await processor.executeGatewayCaptureIfNeeded('ORD-NOCURR', 'FRONTEND', {
        userId: 'u-1',
        ipAddress: '127.0.0.1',
      });
      expect(missingCurr).toMatchObject({ rejected: true, code: 'PAYPAL_UNSUPPORTED_CURRENCY' });

      const whEur = processor.resolveSettlementContext({
        orderId: 'ORD-WH-EUR',
        captureSource: 'WEBHOOK',
        webhookResource: { custom_id: 'u-1', amount: { value: '20.00', currency_code: 'EUR' } },
      });
      expect(whEur).toEqual({ skip: true, reason: 'INVALID_WEBHOOK_PAYLOAD' });

      const whMissing = processor.resolveSettlementContext({
        orderId: 'ORD-WH-NONE',
        captureSource: 'WEBHOOK',
        webhookResource: { custom_id: 'u-1', amount: { value: '20.00' } },
      });
      expect(whMissing).toEqual({ skip: true, reason: 'INVALID_WEBHOOK_PAYLOAD' });
    });
  });

  // --- AdminAuthProxy MFA ---
  describe('AdminAuthProxy', () => {
    test('rechaza bypass app_metadata.aal=aal2 cuando el JWT no trae claim aal=aal2', async () => {
      const tokenAal1 = makeJwt({ sub: 'adm-1', aal: 'aal1' });
      jest.spyOn(supabase.auth, 'getUser').mockResolvedValue({
        data: { user: { id: 'adm-1', email: 'adm@solertis.io', app_metadata: { aal: 'aal2' } } },
        error: null,
      });
      jest.spyOn(supabase, 'from').mockImplementation(() => ({
        select: () => ({
          eq: () => ({
            eq: () => ({
              maybeSingle: async () => ({ data: { role: 'SUPER_ADMIN', mfa_required: true }, error: null }),
            }),
          }),
        }),
      }));

      const res = await AdminAuthProxy.verifyRbacAndMfa(
        { headers: { authorization: `Bearer ${tokenAal1}` } },
        ['SUPER_ADMIN']
      );
      expect(res.ok).toBe(false);
      expect(res.status).toBe(403);
      expect(res.body.code).toBe('MFA_REQUIRED');

      const tokenAal2 = makeJwt({ sub: 'adm-1', aal: 'aal2' });
      const okRes = await AdminAuthProxy.verifyRbacAndMfa(
        { headers: { authorization: `Bearer ${tokenAal2}` } },
        ['SUPER_ADMIN']
      );
      expect(okRes.ok).toBe(true);
      expect(okRes.adminUser.mfa_verified).toBe(true);
    });
  });

  // --- AvatarService ---
  describe('AvatarService', () => {
    test('rechaza PNG truncado (8 bytes) y JPEG truncado/sin EOI con 400 INVALID_IMAGE_STRUCTURE', async () => {
      const truncatedPng = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
      await expect(avatarService.validateAndSanitize(truncatedPng, 'image/png', 'u-1'))
        .rejects.toMatchObject({ statusCode: 400, code: 'INVALID_IMAGE_STRUCTURE' });

      const truncatedJpeg = Buffer.from([
        0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x00, 0x01,
        0x01, 0x01, 0x00, 0x48, 0x00, 0x48, 0x00, 0x00,
      ]); // Sin SOS ni EOI
      await expect(avatarService.validateAndSanitize(truncatedJpeg, 'image/jpeg', 'u-1'))
        .rejects.toMatchObject({ statusCode: 400, code: 'INVALID_IMAGE_STRUCTURE' });
      expect(avatarService.validate(truncatedJpeg, 'image/jpeg')).toMatchObject({
        valid: false,
        code: 'INVALID_IMAGE_STRUCTURE',
      });
    });
  });

  // --- Neo4jTenantRouter ---
  describe('Neo4jTenantRouter', () => {
    test('rechaza slugs con inyección de filtros PostgREST sin consultar Supabase', async () => {
      const mockSupa = {
        rpc: jest.fn(),
        from: jest.fn(),
      };
      const router = new Neo4jTenantRouter({
        supabase: mockSupa,
        redisCache: new RedisCache({ forceMemory: true }),
      });

      expect(await router.resolveRoute('foo,id.eq.bar')).toBeNull();
      expect(await router.resolveRoute('a.eq.1,b.eq.2')).toBeNull();
      expect(await router.resolveRoute('slug/traversal')).toBeNull();
      expect(mockSupa.rpc).not.toHaveBeenCalled();
      expect(mockSupa.from).not.toHaveBeenCalled();
    });
  });
});

// ============================================================================
// 4. D13 — BoundedLruMap & Consumers
// ============================================================================
describe('D13 — BoundedLruMap & Sprint 3.4 backend consumers', () => {
  afterEach(() => {
    jest.restoreAllMocks();
    jest.useRealTimers();
  });

  test('supports options object and positional constructor with LRU refresh and eviction', () => {
    const fromOpts = new BoundedLruMap({ maxSize: 2, ttlMs: 0 });
    fromOpts.set('a', 1);
    fromOpts.set('b', 2);
    expect(fromOpts.get('a')).toBe(1);
    fromOpts.set('c', 3);

    expect(fromOpts.has('b')).toBe(false);
    expect(fromOpts.get('a')).toBe(1);
    expect(fromOpts.get('c')).toBe(3);
    expect(fromOpts.size).toBe(2);

    const fromPos = new BoundedLruMap(2, 0);
    fromPos.set('x', 10).set('y', 20).set('z', 30);
    expect(Array.from(fromPos.keys())).toEqual(['y', 'z']);
    expect(Array.from(fromPos.values())).toEqual([20, 30]);
    expect(Array.from(fromPos.entries())).toEqual([['y', 20], ['z', 30]]);
    expect(fromPos.delete('y')).toBe(true);
    expect(fromPos.size).toBe(1);
    fromPos.clear();
    expect(fromPos.size).toBe(0);
  });

  test('expires entries according to default TTL and per-entry override', () => {
    jest.useFakeTimers();
    const map = new BoundedLruMap({ maxSize: 5, ttlMs: 1000 });

    map.set('short', 's', 200);
    map.set('default', 'd');
    map.set('forever', 'f', 0);

    expect(map.size).toBe(3);
    jest.advanceTimersByTime(250);
    expect(map.has('short')).toBe(false);
    expect(map.get('short')).toBeUndefined();
    expect(map.get('default')).toBe('d');
    expect(map.size).toBe(2);

    jest.advanceTimersByTime(900);
    expect(Array.from(map.entries())).toEqual([['forever', 'f']]);
    expect(map.pruneExpired()).toBe(0);
    expect(map.size).toBe(1);
  });

  test('ajvCache caches compiled schemas and enforces LRU cap of 250', () => {
    const schema = { type: 'object', properties: { ok: { type: 'boolean' } }, required: ['ok'] };
    const compileSpy = jest.spyOn(ajv, 'compile');

    const first = getCompiledSchema('p15_schema_0', schema);
    expect(getCompiledSchema('p15_schema_0', schema)).toBe(first);
    expect(first({ ok: true })).toBe(true);
    expect(first({ ok: 'nope' })).toBe(false);
    expect(compileSpy).toHaveBeenCalledTimes(1);

    for (let i = 1; i < 250; i++) {
      getCompiledSchema(`p15_schema_${i}`, schema);
    }
    expect(compileSpy).toHaveBeenCalledTimes(250);

    // Refrescar p15_schema_0 como MRU para que p15_schema_1 sea expulsado
    expect(getCompiledSchema('p15_schema_0', schema)).toBe(first);
    expect(compileSpy).toHaveBeenCalledTimes(250);

    // Insertar el #251 expulsa p15_schema_1
    getCompiledSchema('p15_schema_250', schema);
    expect(compileSpy).toHaveBeenCalledTimes(251);

    // p15_schema_0 sigue en caché; p15_schema_1 fue expulsado y se recompila
    expect(getCompiledSchema('p15_schema_0', schema)).toBe(first);
    expect(compileSpy).toHaveBeenCalledTimes(251);

    getCompiledSchema('p15_schema_1', schema);
    expect(compileSpy).toHaveBeenCalledTimes(252);
  });

  test('MemoryRateLimiter uses BoundedLruMap without per-request setTimeout timers', async () => {
    const setTimeoutSpy = jest.spyOn(global, 'setTimeout');
    try {
      const limiter = new MemoryRateLimiter();
      expect(limiter._counters).toBeInstanceOf(BoundedLruMap);
      expect(limiter._daily).toBeInstanceOf(BoundedLruMap);

      await limiter.checkLimit('user:1', { perMinute: 2, perDay: 5 });
      await limiter.checkLimit('user:1', { perMinute: 2, perDay: 5 });
      expect(setTimeoutSpy).not.toHaveBeenCalled();

      await expect(limiter.checkLimit('user:1', { perMinute: 2, perDay: 5 }))
        .rejects.toMatchObject({ statusCode: 429 });
    } finally {
      setTimeoutSpy.mockRestore();
    }
  });
});
