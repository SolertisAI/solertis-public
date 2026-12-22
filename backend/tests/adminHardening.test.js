/**
 * @file adminHardening.test.js
 * @description Pruebas de Fase 2B — Switch de Seguridad y Contabilidad Admin (CU17/CU18):
 *   1. adminAuthMiddleware (modo dual Expand-and-Contract: JWT + admin_roles activo, fallback x-admin-password, 503 fail-closed).
 *   2. ExpenseRepository y AssetRepository (soft-delete con deleted_at y filtrado .is('deleted_at', null)).
 *   3. TreasuryRepository.updateCashBalance (RPC atomic_update_treasury + 409 en VERSION_CONFLICT).
 *   4. AdminController.updateTreasury (409 en conflicto de versión + AuditLogService.log best-effort).
 */

'use strict';

process.env.NODE_ENV = 'test';

jest.mock('../lib/supabase', () => {
  const mockDb = {
    admin_roles: [],
    manual_expenses: [],
    company_assets: [],
    audit_logs: [],
  };

  const queryCalls = [];

  class MockQueryBuilder {
    constructor(tableName) {
      this.tableName = tableName;
      this.filters = [];
      this.isFilters = [];
      this.insertData = null;
      this.updateData = null;
      this.isDelete = false;
      this.isSingle = false;
      this.isMaybeSingle = false;
      queryCalls.push({ table: tableName, builder: this });
    }

    select() { return this; }
    eq(field, value) {
      this.filters.push({ field, value });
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
            const row = { id: item.id || `id-${Date.now()}-${idx}`, ...item };
            table.push(row);
            return row;
          });
          return resolve({
            data: Array.isArray(this.insertData) ? inserted : inserted[0],
            error: null,
          });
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

        const filtered = table.filter((item) => this._matches(item));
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

const supabase = require('../lib/supabase');
const adminAuthMiddleware = require('../middleware/adminAuthMiddleware');
const ExpenseRepository = require('../repositories/ExpenseRepository');
const AssetRepository = require('../repositories/AssetRepository');
const TreasuryRepository = require('../repositories/TreasuryRepository');
const AdminController = require('../controllers/AdminController');
const AuditLogService = require('../services/AuditLogService');

const makeRes = () => {
  const res = {};
  res.status = jest.fn().mockReturnValue(res);
  res.json = jest.fn().mockReturnValue(res);
  return res;
};

beforeEach(() => {
  jest.clearAllMocks();
  supabase.__mockDb.admin_roles = [];
  supabase.__mockDb.manual_expenses = [];
  supabase.__mockDb.company_assets = [];
  supabase.__mockDb.audit_logs = [];
  supabase.__queryCalls.length = 0;
  process.env.ADMIN_PANEL_PASSWORD = 'super-secret-admin-pass';
});

describe('Fase 7 — adminAuthMiddleware (JWT + admin_roles RBAC + MFA puro)', () => {
  const makeJwt = (payload) => {
    const h = Buffer.from(JSON.stringify({ alg: 'HS256', typ: 'JWT' })).toString('base64url');
    const p = Buffer.from(JSON.stringify(payload)).toString('base64url');
    return `${h}.${p}.sig`;
  };

  it('acepta JWT AAL2 válido con fila activa en admin_roles y adjunta req.adminUser', async () => {
    delete process.env.ADMIN_PANEL_PASSWORD;
    const tokenAal2 = makeJwt({ sub: 'admin-uuid-1', aal: 'aal2', amr: [{ method: 'totp' }] });
    supabase.auth.getUser.mockResolvedValue({
      data: { user: { id: 'admin-uuid-1', email: 'cfo@solertis.io' } },
      error: null,
    });
    supabase.__mockDb.admin_roles.push({
      user_id: 'admin-uuid-1',
      role: 'FINANCE',
      mfa_required: true,
      is_active: true,
    });

    const req = { headers: { authorization: `Bearer ${tokenAal2}` } };
    const res = makeRes();
    const next = jest.fn();

    await adminAuthMiddleware(req, res, next);

    expect(supabase.auth.getUser).toHaveBeenCalledWith(tokenAal2);
    expect(next).toHaveBeenCalledTimes(1);
    expect(req.adminUser).toEqual({
      id: 'admin-uuid-1',
      email: 'cfo@solertis.io',
      role: 'FINANCE',
      mfa_required: true,
      mfa_verified: true,
    });
    expect(req.adminAuthMethod).toBe('jwt_rbac');
    expect(res.status).not.toHaveBeenCalled();
  });

  it('rechaza con 403 ADMIN_ROLE_REQUIRED si el usuario JWT no tiene fila activa en admin_roles', async () => {
    supabase.auth.getUser.mockResolvedValue({
      data: { user: { id: 'regular-user', email: 'user@solertis.io' } },
      error: null,
    });
    supabase.__mockDb.admin_roles.push({
      user_id: 'regular-user',
      role: 'FINANCE',
      mfa_required: true,
      is_active: false, // revocado
    });

    const req = { headers: { authorization: 'Bearer user-jwt', 'x-admin-password': 'super-secret-admin-pass' } };
    const res = makeRes();
    const next = jest.fn();

    await adminAuthMiddleware(req, res, next);

    expect(next).not.toHaveBeenCalled();
    expect(res.status).toHaveBeenCalledWith(403);
    expect(res.json).toHaveBeenCalledWith(
      expect.objectContaining({ code: 'ADMIN_ROLE_REQUIRED' })
    );
  });

  it('rechaza con 401 ADMIN_AUTH_REQUIRED cuando solo se envía x-admin-password sin Bearer token', async () => {
    const req = { headers: { 'x-admin-password': 'super-secret-admin-pass' } };
    const res = makeRes();
    const next = jest.fn();

    await adminAuthMiddleware(req, res, next);

    expect(next).not.toHaveBeenCalled();
    expect(res.status).toHaveBeenCalledWith(401);
    expect(res.json).toHaveBeenCalledWith(
      expect.objectContaining({ code: 'ADMIN_AUTH_REQUIRED' })
    );
  });

  it('rechaza con 403 MFA_REQUIRED cuando mfa_required=true y el JWT es AAL1', async () => {
    const tokenAal1 = makeJwt({ sub: 'admin-uuid-2', aal: 'aal1' });
    supabase.auth.getUser.mockResolvedValue({
      data: { user: { id: 'admin-uuid-2', email: 'admin2@solertis.io' } },
      error: null,
    });
    supabase.__mockDb.admin_roles.push({
      user_id: 'admin-uuid-2',
      role: 'SUPER_ADMIN',
      mfa_required: true,
      is_active: true,
    });

    const req = { headers: { authorization: `Bearer ${tokenAal1}` } };
    const res = makeRes();
    const next = jest.fn();

    await adminAuthMiddleware(req, res, next);

    expect(next).not.toHaveBeenCalled();
    expect(res.status).toHaveBeenCalledWith(403);
    expect(res.json).toHaveBeenCalledWith(
      expect.objectContaining({ code: 'MFA_REQUIRED' })
    );
  });
});

describe('Fase 2B — Soft-delete en ExpenseRepository y AssetRepository', () => {
  it('ExpenseRepository.deleteExpense marca deleted_at (sin borrado físico) y getExpensesInPeriod filtra deleted_at IS NULL', async () => {
    supabase.__mockDb.manual_expenses.push(
      { id: 'exp-1', amount_cents: 5000, category: 'infra', expense_date: '2026-11-01', deleted_at: null },
      { id: 'exp-2', amount_cents: 2500, category: 'marketing', expense_date: '2026-11-02', deleted_at: null }
    );

    const delRes = await ExpenseRepository.deleteExpense('exp-1');
    expect(delRes.success).toBe(true);
    expect(delRes.deletedId).toBe('exp-1');
    expect(delRes.deleted_at).toBeTruthy();

    // Registro sigue existiendo en BD con deleted_at != null (no borrado físico)
    const exp1 = supabase.__mockDb.manual_expenses.find((e) => e.id === 'exp-1');
    expect(exp1).toBeDefined();
    expect(exp1.deleted_at).toBeTruthy();

    const updateCall = supabase.__queryCalls.find((c) => c.table === 'manual_expenses' && c.builder.updateData);
    expect(updateCall).toBeDefined();
    expect(updateCall.builder.isDelete).toBe(false);

    // Lectura filtra .is('deleted_at', null)
    const activeExpenses = await ExpenseRepository.getExpensesInPeriod({});
    expect(activeExpenses.map((e) => e.id)).toEqual(['exp-2']);

    const selectCall = supabase.__queryCalls.find((c) => c.table === 'manual_expenses' && c.builder.isFilters.length > 0);
    expect(selectCall).toBeDefined();
    expect(selectCall.builder.isFilters).toContainEqual({ field: 'deleted_at', value: null });
  });

  it('AssetRepository.deleteAsset marca deleted_at (sin borrado físico) y getAllAssets filtra deleted_at IS NULL', async () => {
    supabase.__mockDb.company_assets.push(
      { id: 'asset-1', name: 'GPU Server', initial_cost_cents: 100000, deleted_at: null },
      { id: 'asset-2', name: 'MacBook Pro', initial_cost_cents: 250000, deleted_at: null }
    );

    const delRes = await AssetRepository.deleteAsset('asset-1');
    expect(delRes.success).toBe(true);
    expect(delRes.deletedId).toBe('asset-1');
    expect(delRes.deleted_at).toBeTruthy();

    const asset1 = supabase.__mockDb.company_assets.find((a) => a.id === 'asset-1');
    expect(asset1).toBeDefined();
    expect(asset1.deleted_at).toBeTruthy();

    const updateCall = supabase.__queryCalls.find((c) => c.table === 'company_assets' && c.builder.updateData);
    expect(updateCall).toBeDefined();
    expect(updateCall.builder.isDelete).toBe(false);

    const activeAssets = await AssetRepository.getAllAssets();
    expect(activeAssets.map((a) => a.id)).toEqual(['asset-2']);

    const selectCall = supabase.__queryCalls.find((c) => c.table === 'company_assets' && c.builder.isFilters.length > 0);
    expect(selectCall).toBeDefined();
    expect(selectCall.builder.isFilters).toContainEqual({ field: 'deleted_at', value: null });
  });
});

describe('Fase 2B — TreasuryRepository.updateCashBalance y AdminController', () => {
  it('invoca atomic_update_treasury con los parámetros exactos y retorna la nueva versión', async () => {
    supabase.rpc.mockResolvedValue({
      data: {
        success: true,
        movement_id: 'mov-123',
        previous_balance_cents: 100000,
        new_balance_cents: 150000,
        delta_cents: 50000,
        version: 4,
      },
      error: null,
    });

    const result = await TreasuryRepository.updateCashBalance(150000, {
      expectedVersion: 3,
      actorId: 'admin-uuid-1',
      reason: 'capital_injection',
    });

    expect(supabase.rpc).toHaveBeenCalledWith('atomic_update_treasury', {
      p_new_balance_cents: 150000,
      p_expected_version: 3,
      p_reason: 'capital_injection',
      p_actor_id: 'admin-uuid-1',
      p_metadata: {},
    });
    expect(result.cash_balance_cents).toBe(150000);
    expect(result.version).toBe(4);
    expect(result.movement_id).toBe('mov-123');
  });

  it('pasa p_expected_version = null cuando un cliente legacy no envía versión', async () => {
    supabase.rpc.mockResolvedValue({
      data: {
        success: true,
        movement_id: 'mov-124',
        previous_balance_cents: 150000,
        new_balance_cents: 160000,
        delta_cents: 10000,
        version: 5,
      },
      error: null,
    });

    await TreasuryRepository.updateCashBalance(160000);

    expect(supabase.rpc).toHaveBeenCalledWith('atomic_update_treasury', {
      p_new_balance_cents: 160000,
      p_expected_version: null,
      p_reason: 'manual_adjustment',
      p_actor_id: null,
      p_metadata: {},
    });
  });

  it('propaga error con statusCode = 409 cuando atomic_update_treasury reporta VERSION_CONFLICT', async () => {
    supabase.rpc.mockResolvedValue({
      data: {
        success: false,
        code: 'VERSION_CONFLICT',
        message: 'Conflicto de versión en company_treasury.',
        current_version: 7,
      },
      error: null,
    });

    await expect(
      TreasuryRepository.updateCashBalance(200000, { expectedVersion: 5, actorId: 'admin-uuid-1', reason: 'audit_fix' })
    ).rejects.toMatchObject({
      statusCode: 409,
      code: 'VERSION_CONFLICT',
      currentVersion: 7,
    });
  });

  it('AdminController.updateTreasury responde HTTP 409 ante conflicto de versión y registra AuditLog en éxito', async () => {
    const auditSpy = jest.spyOn(AuditLogService, 'log').mockResolvedValue();

    // Caso 409
    supabase.rpc.mockResolvedValueOnce({
      data: {
        success: false,
        code: 'VERSION_CONFLICT',
        message: 'Conflicto de versión en company_treasury.',
        current_version: 9,
      },
      error: null,
    });

    const reqConflict = {
      body: { cash_balance_cents: 500000, version: 2, reason: 'closing' },
      adminUser: { id: 'admin-uuid-1', role: 'SUPER_ADMIN' },
      headers: {},
      ip: '127.0.0.1',
    };
    const resConflict = makeRes();
    const nextConflict = jest.fn();

    await AdminController.updateTreasury(reqConflict, resConflict, nextConflict);

    expect(resConflict.status).toHaveBeenCalledWith(409);
    expect(resConflict.json).toHaveBeenCalledWith(
      expect.objectContaining({ code: 'VERSION_CONFLICT', current_version: 9 })
    );
    expect(nextConflict).not.toHaveBeenCalled();

    // Caso éxito + AuditLogService.log
    supabase.rpc.mockResolvedValueOnce({
      data: {
        success: true,
        movement_id: 'mov-ok',
        previous_balance_cents: 400000,
        new_balance_cents: 500000,
        delta_cents: 100000,
        version: 10,
      },
      error: null,
    });

    const reqOk = {
      body: { cash_balance_cents: 500000, expected_version: 9, reason: 'closing' },
      adminUser: { id: 'admin-uuid-1', role: 'SUPER_ADMIN' },
      headers: {},
      ip: '127.0.0.1',
    };
    const resOk = makeRes();
    const nextOk = jest.fn();

    await AdminController.updateTreasury(reqOk, resOk, nextOk);

    expect(resOk.json).toHaveBeenCalledWith(expect.objectContaining({ version: 10, cash_balance_cents: 500000 }));
    expect(auditSpy).toHaveBeenCalledWith(
      expect.objectContaining({
        userId: 'admin-uuid-1',
        action: 'ADMIN_UPDATE_TREASURY',
        resourceId: 'mov-ok',
      })
    );

    auditSpy.mockRestore();
  });
});
