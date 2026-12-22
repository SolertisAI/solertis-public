/**
 * @file phase2.cu17_18.admin.test.js
 * @description Pruebas unitarias y de integración de Fase 2 — CU17/CU18 (+ fix CU19):
 *   1. RBAC en rutas `/api/admin/*` con `AdminAuthProxy.requireAdminRole(...)`:
 *      - `AUDITOR` permitido en GET, bloqueado (403) en POST/DELETE.
 *      - `FINANCE` y `SUPER_ADMIN` permitidos en lecturas y escrituras.
 *      - Compatibilidad con `x-admin-password` legacy (SUPER_ADMIN) y MFA AAL2.
 *   2. Optimistic locking en tesorería (`atomic_update_treasury` + 409 Conflict).
 *   3. Soft-delete (`deleted_at`) en `manual_expenses` y `company_assets`.
 *   4. `AuditLoggingDecorator` + `control_AuditarFinanzasYTesoreria` + `IncrementalKpiProjectionObserver`.
 *   5. Las 5 estrategias analíticas (`GmvMrrStrategy`, `UnitEconomicsStrategy`,
 *      `BurnRateRunwayStrategy`, `OperationalCostsStrategy`, `EscrowHealthStrategy`)
 *      + `AnalyticsContext` + RPC `get_revenue_concentration`.
 *   6. Fix CU19 en `CostEtlEngine`: refresca `'mv_monthly_kpis_by_type'` (no `'mv_platform_kpis'`)
 *      y maneja `{ error }` explícitamente sin `.catch()`.
 */

'use strict';

process.env.NODE_ENV = 'test';

jest.mock('../lib/supabase', () => {
  const mockDb = {
    admin_roles: [],
    company_treasury: [{ id: 1, cash_balance_cents: 500000, version: 3, updated_at: '2026-11-22T00:00:00Z' }],
    manual_expenses: [],
    company_assets: [],
    operational_costs: [],
    audit_logs: [],
    financial_events_outbox: [],
    kpi_monthly_projections: [],
    mv_monthly_revenue: [],
    mv_monthly_kpis_by_type: [],
    transactions: [],
    escrow_holds: [],
    rag_nodes: [],
    mcp_nodes: [],
    mcp_usage_log: [],
    user_monthly_revenue: [],
  };

  const queryCalls = [];

  class MockQueryBuilder {
    constructor(tableName) {
      this.tableName = tableName;
      this.filters = [];
      this.isFilters = [];
      this.neqFilters = [];
      this.insertData = null;
      this.updateData = null;
      this.upsertData = null;
      this.isDelete = false;
      this.isSingle = false;
      this.isMaybeSingle = false;
      this.limitVal = null;
      this.selectOpts = null;
      queryCalls.push({ table: tableName, builder: this });
    }

    select(_cols, opts) {
      this.selectOpts = opts || null;
      return this;
    }
    eq(field, value) {
      this.filters.push({ field, value });
      return this;
    }
    neq(field, value) {
      this.neqFilters.push({ field, value });
      return this;
    }
    in(field, values) {
      this.filters.push({ field, values, in: true });
      return this;
    }
    is(field, value) {
      this.isFilters.push({ field, value });
      return this;
    }
    gte() { return this; }
    lte() { return this; }
    order() { return this; }
    limit(n) {
      this.limitVal = n;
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
    insert(data) {
      this.insertData = data;
      return this;
    }
    update(data) {
      this.updateData = data;
      return this;
    }
    upsert(data) {
      this.upsertData = data;
      return this;
    }
    delete() {
      this.isDelete = true;
      return this;
    }

    _matches(item) {
      for (const f of this.filters) {
        if (f.in) {
          if (!f.values.includes(item[f.field])) return false;
        } else if (item[f.field] !== f.value) {
          return false;
        }
      }
      for (const f of this.neqFilters) {
        if (item[f.field] === f.value) return false;
      }
      for (const f of this.isFilters) {
        if (f.value === null) {
          if (item[f.field] !== null && item[f.field] !== undefined) return false;
        } else if (item[f.field] !== f.value) {
          return false;
        }
      }
      return true;
    }

    async then(resolve) {
      try {
        if (!mockDb[this.tableName]) {
          mockDb[this.tableName] = [];
        }
        const table = mockDb[this.tableName];

        if (this.isDelete) {
          mockDb[this.tableName] = table.filter((item) => !this._matches(item));
          return resolve({ data: [], error: null });
        }

        if (this.insertData) {
          const items = Array.isArray(this.insertData) ? this.insertData : [this.insertData];
          const inserted = items.map((item, idx) => {
            const row = { id: item.id || `id-${this.tableName}-${Date.now()}-${idx}`, ...item };
            table.push(row);
            return row;
          });
          return resolve({
            data: Array.isArray(this.insertData) ? inserted : inserted[0],
            error: null,
          });
        }

        if (this.upsertData) {
          const items = Array.isArray(this.upsertData) ? this.upsertData : [this.upsertData];
          for (const item of items) {
            table.push({ id: `upsert-${Date.now()}`, ...item });
          }
          return resolve({ data: items, error: null });
        }

        if (this.updateData) {
          const updated = [];
          for (const item of table) {
            if (this._matches(item)) {
              Object.assign(item, this.updateData);
              updated.push(item);
            }
          }
          return resolve({
            data: this.isSingle ? (updated[0] || null) : updated,
            error: null,
          });
        }

        let filtered = table.filter((item) => this._matches(item));
        if (this.limitVal !== null) {
          filtered = filtered.slice(0, this.limitVal);
        }

        if (this.selectOpts && this.selectOpts.head) {
          return resolve({ data: null, count: filtered.length, error: null });
        }

        if (this.isSingle || this.isMaybeSingle) {
          return resolve({ data: filtered[0] || null, error: null });
        }
        return resolve({ data: filtered, error: null });
      } catch (err) {
        return resolve({ data: null, error: err });
      }
    }
  }

  return {
    auth: {
      getUser: jest.fn(),
    },
    from: jest.fn((tableName) => new MockQueryBuilder(tableName)),
    rpc: jest.fn(),
    __mockDb: mockDb,
    __queryCalls: queryCalls,
  };
});

const express = require('express');
const request = require('supertest');
const supabase = require('../lib/supabase');
const adminRoutes = require('../routes/admin.routes');
const AnalyticsService = require('../services/AnalyticsService');
const AnalyticsContext = require('../services/analytics/AnalyticsContext');
const GmvMrrStrategy = require('../services/analytics/strategies/GmvMrrStrategy');
const UnitEconomicsStrategy = require('../services/analytics/strategies/UnitEconomicsStrategy');
const BurnRateRunwayStrategy = require('../services/analytics/strategies/BurnRateRunwayStrategy');
const OperationalCostsStrategy = require('../services/analytics/strategies/OperationalCostsStrategy');
const EscrowHealthStrategy = require('../services/analytics/strategies/EscrowHealthStrategy');
const AuditLoggingDecorator = require('../services/analytics/AuditLoggingDecorator');
const control_AuditarFinanzasYTesoreria = require('../controls/control_AuditarFinanzasYTesoreria');
const { FinancialEventBus } = require('../services/FinancialEventBus');
const CostEtlEngine = require('../services/etl/CostEtlEngine');

function makeJwt(payload) {
  const header = Buffer.from(JSON.stringify({ alg: 'HS256', typ: 'JWT' })).toString('base64url');
  const body = Buffer.from(JSON.stringify(payload)).toString('base64url');
  return `${header}.${body}.sig`;
}

function buildApp() {
  const app = express();
  app.use(express.json());
  app.use('/api/admin', adminRoutes);
  app.use((err, _req, res, _next) => {
    res.status(err.statusCode || 500).json({ error: err.message });
  });
  return app;
}

const app = buildApp();

beforeEach(() => {
  jest.clearAllMocks();
  for (const key of Object.keys(supabase.__mockDb)) {
    supabase.__mockDb[key] = [];
  }
  supabase.__mockDb.company_treasury = [
    { id: 1, cash_balance_cents: 500000, version: 3, updated_at: '2026-11-22T00:00:00Z' },
  ];
  supabase.__queryCalls.length = 0;
  process.env.ADMIN_PANEL_PASSWORD = 'legacy-admin-secret';
});

const setupAdminUser = (id, role, mfaRequired = true) => {
  supabase.auth.getUser.mockResolvedValue({
    data: { user: { id, email: `${role.toLowerCase()}@solertis.io` } },
    error: null,
  });
  supabase.__mockDb.admin_roles.push({
    user_id: id,
    role,
    mfa_required: mfaRequired,
    is_active: true,
  });
};

// ============================================================================
// 1. RBAC EN RUTAS /api/admin/* (AdminAuthProxy.requireAdminRole)
// ============================================================================
describe('Phase 2 CU17/CU18 — RBAC AdminAuthProxy en /api/admin/*', () => {

  it('AUDITOR (con AAL2) tiene acceso a rutas GET pero es BLOQUEADO (403) en rutas de escritura', async () => {
    setupAdminUser('auditor-1', 'AUDITOR', true);
    const aal2Token = makeJwt({ sub: 'auditor-1', aal: 'aal2', amr: [{ method: 'totp' }] });

    // GET permitido
    const getRes = await request(app)
      .get('/api/admin/treasury')
      .set('Authorization', `Bearer ${aal2Token}`);
    expect(getRes.status).toBe(200);
    expect(getRes.body.cash_balance_cents).toBe(500000);

    // POST /auth/verify permitido para AUDITOR
    const verifyRes = await request(app)
      .post('/api/admin/auth/verify')
      .set('Authorization', `Bearer ${aal2Token}`);
    expect(verifyRes.status).toBe(200);
    expect(verifyRes.body.role).toBe('AUDITOR');

    // POST /treasury BLOQUEADO (403)
    const postTreasury = await request(app)
      .post('/api/admin/treasury')
      .set('Authorization', `Bearer ${aal2Token}`)
      .send({ cash_balance_cents: 999999, expected_version: 3, reason: 'unauthorized' });
    expect(postTreasury.status).toBe(403);
    expect(postTreasury.body.code).toBe('INSUFFICIENT_ADMIN_ROLE');

    // POST /expenses BLOQUEADO (403)
    const postExpense = await request(app)
      .post('/api/admin/expenses')
      .set('Authorization', `Bearer ${aal2Token}`)
      .send({ amount_cents: 1000, category: 'infra' });
    expect(postExpense.status).toBe(403);

    // DELETE /assets/:id BLOQUEADO (403)
    const delAsset = await request(app)
      .delete('/api/admin/assets/asset-1')
      .set('Authorization', `Bearer ${aal2Token}`);
    expect(delAsset.status).toBe(403);

    // POST /etl/run BLOQUEADO (403)
    const runEtl = await request(app)
      .post('/api/admin/etl/run')
      .set('Authorization', `Bearer ${aal2Token}`)
      .send({});
    expect(runEtl.status).toBe(403);
  });

  it('AUDITOR con mfa_required=true y JWT AAL1 es bloqueado con 403 MFA_REQUIRED', async () => {
    setupAdminUser('auditor-mfa', 'AUDITOR', true);
    const aal1Token = makeJwt({ sub: 'auditor-mfa', aal: 'aal1' });

    const res = await request(app)
      .get('/api/admin/treasury')
      .set('Authorization', `Bearer ${aal1Token}`);
    expect(res.status).toBe(403);
    expect(res.body.code).toBe('MFA_REQUIRED');
  });

  it('FINANCE y SUPER_ADMIN pueden ejecutar escrituras (POST /treasury y POST /expenses)', async () => {
    setupAdminUser('finance-1', 'FINANCE', true);
    const financeToken = makeJwt({ sub: 'finance-1', aal: 'aal2' });

    supabase.rpc.mockResolvedValueOnce({
      data: {
        success: true,
        movement_id: 'mov-fin-1',
        previous_balance_cents: 500000,
        new_balance_cents: 650000,
        delta_cents: 150000,
        version: 4,
      },
      error: null,
    });

    const treasuryRes = await request(app)
      .post('/api/admin/treasury')
      .set('Authorization', `Bearer ${financeToken}`)
      .send({ cash_balance_cents: 650000, expected_version: 3, reason: 'q4_closing' });

    expect(treasuryRes.status).toBe(200);
    expect(treasuryRes.body.version).toBe(4);
    expect(supabase.rpc).toHaveBeenCalledWith('atomic_update_treasury', {
      p_new_balance_cents: 650000,
      p_expected_version: 3,
      p_reason: 'q4_closing',
      p_actor_id: 'finance-1',
      p_metadata: {},
    });

    // SUPER_ADMIN creando gasto
    supabase.__mockDb.admin_roles = [];
    setupAdminUser('super-1', 'SUPER_ADMIN', false);
    const superToken = makeJwt({ sub: 'super-1', aal: 'aal1' });

    const expRes = await request(app)
      .post('/api/admin/expenses')
      .set('Authorization', `Bearer ${superToken}`)
      .send({ amount_cents: 12000, category: 'marketing', provider: 'Meta Ads' });

    expect(expRes.status).toBe(201);
    expect(expRes.body.category).toBe('marketing');
    expect(expRes.body.created_by).toBe('super-1');
  });

  it('rechaza header x-admin-password retirado en Fase 7 (401 sin Bearer JWT)', async () => {
    const res = await request(app)
      .get('/api/admin/treasury')
      .set('x-admin-password', 'legacy-admin-secret');
    expect(res.status).toBe(401);
    expect(res.body.code).toBe('ADMIN_AUTH_REQUIRED');
  });
});

// ============================================================================
// 2. OPTIMISTIC LOCKING EN TESORERÍA (409 Conflict)
// ============================================================================
describe('Phase 2 CU17/CU18 — Optimistic Locking en atomic_update_treasury', () => {
  it('retorna 409 Conflict con current_version cuando expected_version está obsoleto', async () => {
    setupAdminUser('super-1', 'SUPER_ADMIN', false);
    const superToken = makeJwt({ sub: 'super-1', aal: 'aal1' });

    supabase.rpc.mockResolvedValueOnce({
      data: {
        success: false,
        code: 'VERSION_CONFLICT',
        message: 'Conflicto de versión en company_treasury.',
        current_version: 8,
      },
      error: null,
    });

    const res = await request(app)
      .post('/api/admin/treasury')
      .set('Authorization', `Bearer ${superToken}`)
      .send({ cash_balance_cents: 700000, expected_version: 3, reason: 'stale_update' });

    expect(res.status).toBe(409);
    expect(res.body).toMatchObject({
      code: 'VERSION_CONFLICT',
      current_version: 8,
    });
  });

  it('soporta fallback graceful (p_expected_version: null) cuando expected_version se omite', async () => {
    setupAdminUser('super-1', 'SUPER_ADMIN', false);
    const superToken = makeJwt({ sub: 'super-1', aal: 'aal1' });

    supabase.rpc.mockResolvedValueOnce({
      data: {
        success: true,
        movement_id: 'mov-expand-1',
        previous_balance_cents: 500000,
        new_balance_cents: 550000,
        delta_cents: 50000,
        version: 4,
      },
      error: null,
    });

    const res = await request(app)
      .post('/api/admin/treasury')
      .set('Authorization', `Bearer ${superToken}`)
      .send({ cash_balance_cents: 550000, reason: 'expand_compat' });

    expect(res.status).toBe(200);
    expect(supabase.rpc).toHaveBeenCalledWith('atomic_update_treasury', {
      p_new_balance_cents: 550000,
      p_expected_version: null,
      p_reason: 'expand_compat',
      p_actor_id: 'super-1',
      p_metadata: {},
    });
  });
});

// ============================================================================
// 3. SOFT-DELETE EN manual_expenses Y company_assets
// ============================================================================
describe('Phase 2 CU17/CU18 — Soft-delete en manual_expenses y company_assets', () => {
  it('DELETE /api/admin/expenses/:id realiza soft-delete (deleted_at) y GET lo excluye', async () => {
    setupAdminUser('super-1', 'SUPER_ADMIN', false);
    const superToken = makeJwt({ sub: 'super-1', aal: 'aal1' });

    supabase.__mockDb.manual_expenses.push(
      { id: 'exp-a', amount_cents: 4000, category: 'infra', expense_date: '2026-11-10', deleted_at: null },
      { id: 'exp-b', amount_cents: 8000, category: 'marketing', expense_date: '2026-11-12', deleted_at: null }
    );

    const delRes = await request(app)
      .delete('/api/admin/expenses/exp-a')
      .set('Authorization', `Bearer ${superToken}`);
    expect(delRes.status).toBe(200);
    expect(delRes.body.success).toBe(true);
    expect(delRes.body.deleted_at).toBeTruthy();

    // Fila preservada con deleted_at (no borrado físico)
    const expA = supabase.__mockDb.manual_expenses.find((e) => e.id === 'exp-a');
    expect(expA).toBeDefined();
    expect(expA.deleted_at).toBeTruthy();

    const listRes = await request(app)
      .get('/api/admin/expenses')
      .set('Authorization', `Bearer ${superToken}`);
    expect(listRes.status).toBe(200);
    expect(listRes.body.map((e) => e.id)).toEqual(['exp-b']);
  });

  it('DELETE /api/admin/assets/:id realiza soft-delete (deleted_at) y GET lo excluye', async () => {
    setupAdminUser('super-1', 'SUPER_ADMIN', false);
    const superToken = makeJwt({ sub: 'super-1', aal: 'aal1' });

    supabase.__mockDb.company_assets.push(
      { id: 'ast-1', name: 'Server A', initial_cost_cents: 120000, annual_depreciation_rate_pct: 25, purchase_date: '2026-01-01', deleted_at: null },
      { id: 'ast-2', name: 'Server B', initial_cost_cents: 240000, annual_depreciation_rate_pct: 20, purchase_date: '2026-02-01', deleted_at: null }
    );

    const delRes = await request(app)
      .delete('/api/admin/assets/ast-1')
      .set('Authorization', `Bearer ${superToken}`);
    expect(delRes.status).toBe(200);
    expect(delRes.body.deleted_at).toBeTruthy();

    const listRes = await request(app)
      .get('/api/admin/assets')
      .set('Authorization', `Bearer ${superToken}`);
    expect(listRes.status).toBe(200);
    expect(listRes.body.map((a) => a.id)).toEqual(['ast-2']);
  });
});

// ============================================================================
// 4. DECORATOR + CONTROL (KPI projections cubiertas en FinancialOutboxWorker)
// ============================================================================
describe('Phase 2 CU17/CU18 — AuditLoggingDecorator + control_AuditarFinanzasYTesoreria', () => {
  it('AuditLoggingDecorator invoca AuditLogService.logEvent en lecturas y escrituras', async () => {
    const mockAudit = { logEvent: jest.fn().mockResolvedValue({ ok: true }) };
    const mockControl = {
      getFinancialDashboard: jest.fn().mockResolvedValue({ snapshot: { gmv_cents: 1000 } }),
      createExpense: jest.fn().mockResolvedValue({ id: 'exp-99', amount_cents: 5000, category: 'infra' }),
    };

    const decorator = new AuditLoggingDecorator(mockControl, mockAudit);
    const authCtx = { adminId: 'admin-1', role: 'FINANCE', ipAddress: '10.0.0.1' };

    await decorator.getFinancialDashboard(authCtx, { months: 6 });
    expect(mockAudit.logEvent).toHaveBeenCalledWith(
      'admin-1',
      'VIEW_FINANCIAL_DASHBOARD',
      'dashboard',
      '10.0.0.1',
      expect.objectContaining({ actorRole: 'FINANCE' })
    );

    await decorator.createExpense(authCtx, { amount_cents: 5000, category: 'infra' });
    expect(mockAudit.logEvent).toHaveBeenCalledWith(
      'admin-1',
      'ADMIN_CREATE_EXPENSE',
      'exp-99',
      '10.0.0.1',
      expect.objectContaining({ amount_cents: 5000, category: 'infra' })
    );
  });

  it('control_AuditarFinanzasYTesoreria publica eventos financieros al crear gasto', async () => {
    const publishSpy = jest.fn().mockResolvedValue({ idempotent: false });
    const ctrl = new control_AuditarFinanzasYTesoreria({
      eventBus: { publish: publishSpy },
    });

    const created = await ctrl.createExpense(
      { adminId: 'fin-2', role: 'FINANCE' },
      { amount_cents: 9000, category: 'infra', expense_date: '2026-11-20' }
    );

    expect(created.amount_cents).toBe(9000);
    expect(publishSpy).toHaveBeenCalledWith(
      expect.objectContaining({
        eventType: 'EXPENSE_RECORDED',
        aggregateType: 'manual_expense',
        payload: expect.objectContaining({ operational_cost_delta_cents: 9000 }),
      })
    );
  });
});

// ============================================================================
// 5. LAS 5 ESTRATEGIAS ANALÍTICAS + get_revenue_concentration
// ============================================================================
describe('Phase 2 CU17/CU18 — 5 Analytics Strategies + AnalyticsContext + get_revenue_concentration', () => {
  it('1) GmvMrrStrategy calcula GMV (desde kpi_monthly_projections o mv_monthly_revenue) y MRR/ARR', async () => {
    supabase.__mockDb.mv_monthly_revenue = [
      { month: '2026-11-01', total_amount_cents: 100000, total_platform_fee_cents: 10000 },
      { month: '2026-10-01', total_amount_cents: 80000, total_platform_fee_cents: 8000 },
    ];
    supabase.__mockDb.mv_monthly_kpis_by_type = [
      { month: '2026-11-01', resource_type: 'rag', gmv_cents: 70000, platform_fee_cents: 7000 },
      { month: '2026-11-01', resource_type: 'mcp', gmv_cents: 30000, platform_fee_cents: 3000 },
    ];

    const strategy = new GmvMrrStrategy({ supabaseClient: supabase });
    const res = await strategy.calculate({ months: 6 });

    expect(res.gmv.total_cents).toBe(180000);
    expect(res.mrr.mrr_cents).toBe(9000);
    expect(res.mrr.arr_cents).toBe(108000);
    expect(res.gmv_by_type.rag.total_gmv_cents).toBe(70000);
    expect(res.gmv_by_type.mcp.total_gmv_cents).toBe(30000);
  });

  it('2) OperationalCostsStrategy consolida ETL + gastos manuales activos + amortización de activos', async () => {
    supabase.__mockDb.operational_costs = [
      { provider: 'supabase', service: 'db', billing_period: '2026-11-01', amount_cents: 2500, deleted_at: null },
    ];
    supabase.__mockDb.manual_expenses = [
      { id: 'e1', amount_cents: 3000, category: 'infra', provider: 'Vercel', expense_date: '2026-11-05', deleted_at: null },
      { id: 'e2', amount_cents: 9999, category: 'infra', provider: 'Deleted', expense_date: '2026-11-05', deleted_at: '2026-11-06T00:00:00Z' },
    ];
    supabase.__mockDb.company_assets = [
      { id: 'a1', name: 'GPU', initial_cost_cents: 120000, annual_depreciation_rate_pct: 10, purchase_date: '2026-01-01', deleted_at: null },
    ];

    const strategy = new OperationalCostsStrategy({ supabaseClient: supabase });
    const res = await strategy.calculate({ months: 6 });

    // Monthly depreciation = round((120000 * 0.10) / 12) = 1000; * 6 months = 6000
    expect(res.etl_total_cents).toBe(2500);
    expect(res.manual_total_cents).toBe(3000); // e2 excluido por soft-delete
    expect(res.asset_amortization_cents).toBe(6000);
    expect(res.total_cents).toBe(11500);
  });

  it('3) EscrowHealthStrategy calcula tasa de éxito de escrow_holds', async () => {
    supabase.__mockDb.escrow_holds = [
      { status: 'settled', created_at: '2026-11-20T00:00:00Z' },
      { status: 'settled', created_at: '2026-11-21T00:00:00Z' },
      { status: 'expired_refunded', created_at: '2026-11-22T00:00:00Z' },
      { status: 'settled', created_at: '2026-11-22T01:00:00Z' },
    ];

    const strategy = new EscrowHealthStrategy({ supabaseClient: supabase });
    const res = await strategy.calculate({ months: 3 });

    expect(res.total).toBe(4);
    expect(res.settled).toBe(3);
    expect(res.expired).toBe(1);
    expect(res.success_rate_pct).toBe(75);
  });

  it('4) BurnRateRunwayStrategy calcula net_burn y proyección Default Alive / Dead', async () => {
    supabase.__mockDb.mv_monthly_revenue = [
      { month: '2026-11-01', total_amount_cents: 200000, total_platform_fee_cents: 30000 },
      { month: '2026-10-01', total_amount_cents: 150000, total_platform_fee_cents: 30000 },
    ];
    supabase.__mockDb.operational_costs = [
      { provider: 'render', service: 'api', billing_period: '2026-11-01', amount_cents: 15000, deleted_at: null },
    ];

    const strategy = new BurnRateRunwayStrategy({
      operationalCostsStrategy: new OperationalCostsStrategy({ supabaseClient: supabase }),
      gmvMrrStrategy: new GmvMrrStrategy({ supabaseClient: supabase }),
    });
    const res = await strategy.calculate({ months: 3 });

    expect(res.burn_rate.avg_monthly_cost_cents).toBe(5000);
    expect(res.burn_rate.avg_monthly_revenue_cents).toBe(30000);
    expect(res.burn_rate.net_burn_cents).toBe(-25000);
    expect(res.default_projection.verdict).toBe('DEFAULT_ALIVE');
  });

  it('5) UnitEconomicsStrategy invoca RPC get_revenue_concentration y calcula take_rate / startup_metrics', async () => {
    supabase.__mockDb.transactions = [
      { user_id: 'u1', type: 'consumption', amount: -10000, platform_fee_cents: 1500, created_at: '2026-11-20T00:00:00Z' },
      { user_id: 'u2', type: 'mcp_debit', amount: -10000, platform_fee_cents: 1000, created_at: '2026-11-21T00:00:00Z' },
    ];

    supabase.rpc.mockResolvedValueOnce({
      data: {
        top_creators: [{ creator_id: 'c1', revenue_cents: 15000 }],
        top_n_percent_of_total: 75.0,
        total_revenue_cents: 20000,
      },
      error: null,
    });

    const strategy = new UnitEconomicsStrategy({ supabaseClient: supabase });
    const concentration = await strategy.getRevenueConcentration({ topN: 5, months: 6 });

    expect(supabase.rpc).toHaveBeenCalledWith('get_revenue_concentration', {
      p_months: 6,
      p_top_n: 5,
    });
    expect(concentration.top_n_percent_of_total).toBe(75.0);

    const takeRate = await strategy.getTakeRate({ months: 3 });
    expect(takeRate.total_gmv_cents).toBe(20000);
    expect(takeRate.total_platform_fee_cents).toBe(2500);
    expect(takeRate.take_rate_pct).toBe(12.5);
  });

  it('AnalyticsContext y AnalyticsService.getFullDashboard coordinan las 5 estrategias', async () => {
    supabase.__mockDb.mv_monthly_revenue = [
      { month: '2026-11-01', total_amount_cents: 100000, total_platform_fee_cents: 10000 },
    ];
    supabase.__mockDb.escrow_holds = [
      { status: 'settled', created_at: '2026-11-20T00:00:00Z' },
    ];

    const ctx = new AnalyticsContext({ supabaseClient: supabase });
    expect(ctx.strategies.size).toBe(5);

    const dashboard = await AnalyticsService.getFullDashboard();
    expect(dashboard.snapshot).toBeDefined();
    expect(dashboard.snapshot.gmv_cents).toBe(100000);
    expect(dashboard.snapshot.escrow_success_rate_pct).toBe(100);
    expect(dashboard.startup_metrics).toBeDefined();
  });
});

// ============================================================================
// 6. FIX CU19 EN CostEtlEngine
// ============================================================================
describe('Phase 2 Fix CU19 — CostEtlEngine._refreshViews', () => {
  it('invoca refresh_materialized_view con mv_monthly_revenue y mv_monthly_kpis_by_type (NUNCA mv_platform_kpis)', async () => {
    supabase.rpc.mockResolvedValue({ data: null, error: null });

    const engine = new CostEtlEngine();
    engine.registerAdapter({
      provider: 'test_provider',
      fetchBilling: jest.fn().mockResolvedValue([
        { service: 'compute', amount_cents: 1200, currency: 'USD' },
      ]),
    });

    const out = await engine.runOnce({ year: 2026, month: 11 });
    expect(out.results[0].status).toBe('loaded');

    const calledViews = supabase.rpc.mock.calls
      .filter(([fn]) => fn === 'refresh_materialized_view')
      .map(([, args]) => args.view_name);

    expect(calledViews).toEqual(['mv_monthly_revenue', 'mv_monthly_kpis_by_type']);
    expect(calledViews).not.toContain('mv_platform_kpis');
  });

  it('maneja { error } explícitamente en refresh_materialized_view sin depender de .catch()', async () => {
    supabase.rpc
      .mockResolvedValueOnce({ data: null, error: { message: 'view locked', code: '55P03' } })
      .mockResolvedValueOnce({ data: null, error: null });

    const engine = new CostEtlEngine();
    const refreshResults = await engine._refreshViews();

    expect(refreshResults).toEqual([
      { view: 'mv_monthly_revenue', refreshed: false, error: 'view locked' },
      { view: 'mv_monthly_kpis_by_type', refreshed: true },
    ]);
  });
});
