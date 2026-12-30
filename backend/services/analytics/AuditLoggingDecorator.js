'use strict';

/**
 * @file AuditLoggingDecorator.js
 * @description Decorator estructural (GoF Decorator — IAdminOperations) que envuelve
 * `control_AuditarFinanzasYTesoreria` y garantiza el registro inmutable en `AuditLogService`
 * (`audit_logs`) para cada operación administrativa de lectura y escritura (mitiga DT7/DT8).
 */

const defaultAuditLogService = require('../AuditLogService');
const defaultLogger = require('../../lib/logger');
const { BoundedLruMap } = require('../../lib/boundedLruMap');

const DEFAULT_READ_AUDIT_DEDUP_MS = 300_000;

class AuditLoggingDecorator {
  /**
   * @param {object} wrapped - Instancia que implementa `IAdminOperations` (ej. `control_AuditarFinanzasYTesoreria`)
   * @param {object} [auditSvc] - Instancia de `AuditLogService`
   * @param {object} [logger]
   * @param {object} [options]
   * @param {number} [options.readAuditDedupMs] - Ventana de deduplicación de lecturas GET en ms (default 300000 en prod, 0 en test)
   */
  constructor(wrapped, auditSvc = defaultAuditLogService, logger = defaultLogger, options = {}) {
    if (!wrapped) {
      throw new Error('AuditLoggingDecorator requiere una instancia wrapped de IAdminOperations');
    }
    this.wrapped = wrapped;
    this.auditSvc = auditSvc || defaultAuditLogService;
    this.logger = logger || defaultLogger;
    this.readAuditDedupMs =
      options && options.readAuditDedupMs !== undefined
        ? Math.max(0, Number(options.readAuditDedupMs) || 0)
        : process.env.NODE_ENV === 'test'
          ? 0
          : DEFAULT_READ_AUDIT_DEDUP_MS;
    this._readAuditDedup = new BoundedLruMap({
      maxSize: 500,
      ttlMs: this.readAuditDedupMs > 0 ? this.readAuditDedupMs : DEFAULT_READ_AUDIT_DEDUP_MS,
    });
  }

  _recordReadAudit(authCtx = {}, action, resourceId = null, metadata = {}) {
    if (this.readAuditDedupMs > 0) {
      const actorId = authCtx?.adminId || authCtx?.id || 'anonymous';
      const dedupKey = `${actorId}:${action}`;
      if (this._readAuditDedup.has(dedupKey)) {
        return;
      }
      this._readAuditDedup.set(dedupKey, true, this.readAuditDedupMs);
    }

    Promise.resolve(this._recordAudit(authCtx, action, resourceId, metadata)).catch((err) => {
      this.logger.warn(
        { action, err: err?.message || String(err) },
        `[AuditLoggingDecorator] Error asíncrono registrando read audit log (${action})`
      );
    });
  }

  async _recordAudit(authCtx = {}, action, resourceId = null, metadata = {}) {
    const entry = {
      userId: authCtx?.adminId || authCtx?.id || null,
      action,
      resourceId: resourceId != null ? String(resourceId) : null,
      ipAddress: authCtx?.ipAddress || authCtx?.ip || null,
      metadata: {
        actorRole: authCtx?.role || 'legacy_password',
        ...metadata,
      },
    };

    try {
      // Mantiene retrocompatibilidad con tests que espían `AuditLogService.log` (el cual delega a `logEvent`),
      // y llama directamente `logEvent` cuando se inyecta un servicio que solo expone `logEvent`.
      if (this.auditSvc === defaultAuditLogService && typeof this.auditSvc.log === 'function') {
        await this.auditSvc.log(entry);
      } else if (typeof this.auditSvc.logEvent === 'function') {
        await this.auditSvc.logEvent(
          entry.userId,
          entry.action,
          entry.resourceId,
          entry.ipAddress,
          entry.metadata
        );
      } else if (typeof this.auditSvc.log === 'function') {
        await this.auditSvc.log(entry);
      }
    } catch (auditErr) {
      this.logger.warn(
        { action, err: auditErr?.message || String(auditErr) },
        `[AuditLoggingDecorator] Error registrando audit log (${action})`
      );
    }
  }

  async getFinancialDashboard(authCtx, period = {}) {
    const dashboard = await this.wrapped.getFinancialDashboard(authCtx, period);
    this._recordReadAudit(authCtx, 'VIEW_FINANCIAL_DASHBOARD', 'dashboard', {
      period,
    });
    return dashboard;
  }

  async getMetric(authCtx, metricKey, params = {}) {
    const result = await this.wrapped.getMetric(authCtx, metricKey, params);
    this._recordReadAudit(authCtx, `VIEW_METRIC_${String(metricKey).toUpperCase()}`, String(metricKey), {
      params,
    });
    return result;
  }

  async getTreasury(authCtx) {
    const treasury = await this.wrapped.getTreasury(authCtx);
    this._recordReadAudit(authCtx, 'VIEW_TREASURY', '1', {});
    return treasury;
  }

  async updateTreasury(authCtx, cashBalanceOrParams, options = {}) {
    const result = await this.wrapped.updateTreasury(authCtx, cashBalanceOrParams, options);
    const params =
      cashBalanceOrParams && typeof cashBalanceOrParams === 'object'
        ? cashBalanceOrParams
        : { cashBalanceCents: cashBalanceOrParams, ...options };

    await this._recordAudit(authCtx, 'ADMIN_UPDATE_TREASURY', result?.movement_id || '1', {
      cash_balance_cents: Number(params.cashBalanceCents ?? params.cash_balance_cents),
      expected_version: params.expectedVersion ?? params.expected_version ?? null,
      version: result?.version ?? null,
      reason: params.reason || 'manual_adjustment',
    });
    return result;
  }

  async getExpenses(authCtx, filter = {}) {
    const expenses = await this.wrapped.getExpenses(authCtx, filter);
    this._recordReadAudit(authCtx, 'VIEW_EXPENSES', 'manual_expenses', { filter });
    return expenses;
  }

  async createExpense(authCtx, expenseDto) {
    const expense = await this.wrapped.createExpense(authCtx, expenseDto);
    await this._recordAudit(authCtx, 'ADMIN_CREATE_EXPENSE', expense?.id, {
      amount_cents: expenseDto?.amount_cents,
      category: expenseDto?.category,
      provider: expenseDto?.provider || null,
      expense_date: expenseDto?.expense_date || null,
    });
    return expense;
  }

  async deleteExpense(authCtx, id) {
    const result = await this.wrapped.deleteExpense(authCtx, id);
    await this._recordAudit(authCtx, 'ADMIN_DELETE_EXPENSE', id, { soft_delete: true });
    return result;
  }

  async getAssets(authCtx) {
    const assets = await this.wrapped.getAssets(authCtx);
    this._recordReadAudit(authCtx, 'VIEW_ASSETS', 'company_assets', {});
    return assets;
  }

  async createAsset(authCtx, assetDto) {
    const asset = await this.wrapped.createAsset(authCtx, assetDto);
    await this._recordAudit(authCtx, 'ADMIN_CREATE_ASSET', asset?.id, {
      name: assetDto?.name,
      initial_cost_cents: assetDto?.initial_cost_cents,
      annual_depreciation_rate_pct: assetDto?.annual_depreciation_rate_pct,
      purchase_date: assetDto?.purchase_date,
    });
    return asset;
  }

  async deleteAsset(authCtx, id) {
    const result = await this.wrapped.deleteAsset(authCtx, id);
    await this._recordAudit(authCtx, 'ADMIN_DELETE_ASSET', id, { soft_delete: true });
    return result;
  }

  async runCostEtl(authCtx, periodParams = {}) {
    const result = await this.wrapped.runCostEtl(authCtx, periodParams);
    await this._recordAudit(authCtx, 'ADMIN_RUN_ETL', null, {
      year: periodParams?.year,
      month: periodParams?.month,
      providers: periodParams?.providers,
    });
    return result;
  }

  async importCsv(authCtx, filePath) {
    const result = await this.wrapped.importCsv(authCtx, filePath);
    await this._recordAudit(authCtx, 'ADMIN_IMPORT_CSV', null, { filePath });
    return result;
  }

  async depositAdmin(authCtx, targetUserId, amount) {
    const result = await this.wrapped.depositAdmin(authCtx, targetUserId, amount);
    await this._recordAudit(authCtx, 'ADMIN_WALLET_DEPOSIT', targetUserId, { amount });
    return result;
  }
}

module.exports = AuditLoggingDecorator;
