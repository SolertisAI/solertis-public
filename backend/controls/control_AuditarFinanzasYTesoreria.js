'use strict';

/**
 * @file control_AuditarFinanzasYTesoreria.js
 * @description Controlador BCE de Fabricación Pura para CU17 y CU18
 * (Auditar Dashboard Financiero, KPIs, Tesorería, Gastos, Activos y ETL de Costos).
 *
 * Implementa `IAdminOperations` coordinando:
 *   - `AnalyticsContext` (GoF Strategy — 5 estrategias de agregación)
 *   - `FinancialEventBus` (GoF Observer + Transactional Outbox — DT5)
 *   - `TreasuryRepository` (`atomic_update_treasury` con optimistic locking)
 *   - `ExpenseRepository` y `AssetRepository` (soft-delete `deleted_at`)
 *   - `CostEtlEngine` (CU19 fix: `mv_monthly_kpis_by_type` + manejo explícito `{ error }`)
 *   - `WalletService` (depósito administrativo CU18)
 */

const AnalyticsContext = require('../services/analytics/AnalyticsContext');
const { financialEventBus } = require('../services/FinancialEventBus');
const defaultTreasuryRepo = require('../repositories/TreasuryRepository');
const defaultExpenseRepo = require('../repositories/ExpenseRepository');
const defaultAssetRepo = require('../repositories/AssetRepository');
const defaultWalletService = require('../services/WalletService');
const CostEtlEngine = require('../services/etl/CostEtlEngine');
const SupabaseBillingAdapter = require('../services/etl/adapters/SupabaseBillingAdapter');
const Neo4jBillingAdapter = require('../services/etl/adapters/Neo4jBillingAdapter');
const RenderBillingAdapter = require('../services/etl/adapters/RenderBillingAdapter');
const CsvImportAdapter = require('../services/etl/adapters/CsvImportAdapter');
const defaultLogger = require('../lib/logger');

let defaultEtlEngine = null;
function getDefaultEtlEngine() {
  if (!defaultEtlEngine) {
    defaultEtlEngine = new CostEtlEngine();
    defaultEtlEngine.registerAdapter(new SupabaseBillingAdapter());
    defaultEtlEngine.registerAdapter(new Neo4jBillingAdapter());
    defaultEtlEngine.registerAdapter(new RenderBillingAdapter());
  }
  return defaultEtlEngine;
}

class control_AuditarFinanzasYTesoreria {
  constructor({
    analyticsCtx,
    eventBus,
    treasuryRepo,
    expenseRepo,
    assetRepo,
    walletService,
    etlEngine,
    csvAdapterFactory,
    logger,
  } = {}) {
    this.analyticsCtx = analyticsCtx || new AnalyticsContext();
    this.eventBus = eventBus || financialEventBus;
    this.treasuryRepo = treasuryRepo || defaultTreasuryRepo;
    this.expenseRepo = expenseRepo || defaultExpenseRepo;
    this.assetRepo = assetRepo || defaultAssetRepo;
    this.walletService = walletService || defaultWalletService;
    this._etlEngine = etlEngine || null;
    this.csvAdapterFactory = csvAdapterFactory || (() => new CsvImportAdapter());
    this.logger = logger || defaultLogger;
  }

  get etlEngine() {
    return this._etlEngine || getDefaultEtlEngine();
  }

  async _invalidateDashboardCacheBestEffort() {
    if (this.analyticsCtx && typeof this.analyticsCtx.invalidateDashboardCache === 'function') {
      try {
        await this.analyticsCtx.invalidateDashboardCache();
      } catch (err) {
        this.logger.warn(
          { err: err?.message || String(err) },
          '[control_AuditarFinanzasYTesoreria] Error invalidando caché de dashboard (best-effort)'
        );
      }
    }
  }

  async _publishFinancialEventBestEffort(eventInput) {
    if (!this.eventBus || typeof this.eventBus.publish !== 'function') return;
    try {
      await this.eventBus.publish(eventInput);
    } catch (err) {
      this.logger.warn(
        { eventType: eventInput.eventType, err: err?.message || String(err) },
        '[control_AuditarFinanzasYTesoreria] Error publicando evento financiero (best-effort)'
      );
    }
  }

  async getFinancialDashboard(_authCtx, period = {}) {
    return this.analyticsCtx.executeFullDashboard(period);
  }

  async getMetric(_authCtx, metricKey, params = {}) {
    return this.analyticsCtx.executeMetric(metricKey, params);
  }

  async getTreasury(_authCtx) {
    return this.treasuryRepo.getTreasury();
  }

  /**
   * Actualiza tesorería atómicamente vía `atomic_update_treasury` con optimistic locking
   * (`expected_version`) y publica evento `TREASURY_UPDATED` en `FinancialEventBus`.
   */
  async updateTreasury(authCtx, cashBalanceOrParams, options = {}) {
    const isObjectInput = cashBalanceOrParams && typeof cashBalanceOrParams === 'object';
    const cashBalanceCents = isObjectInput
      ? Number(cashBalanceOrParams.cashBalanceCents ?? cashBalanceOrParams.cash_balance_cents)
      : Number(cashBalanceOrParams);

    const expectedVersion = isObjectInput
      ? (cashBalanceOrParams.expectedVersion ?? cashBalanceOrParams.expected_version)
      : (options.expectedVersion ?? options.expected_version);

    const reason = isObjectInput
      ? (cashBalanceOrParams.reason || 'manual_adjustment')
      : (options.reason || 'manual_adjustment');

    const actorId = authCtx?.adminId || authCtx?.id || options.actorId || null;

    const result = await this.treasuryRepo.updateCashBalance(cashBalanceCents, {
      expectedVersion,
      actorId,
      reason,
    });

    await this._publishFinancialEventBestEffort({
      eventType: 'TREASURY_UPDATED',
      aggregateType: 'company_treasury',
      aggregateId: result?.movement_id || '1',
      payload: {
        metric_key: 'treasury_updated',
        dimension: 'global',
        movement_id: result?.movement_id || null,
        previous_balance_cents: result?.previous_balance_cents ?? null,
        new_balance_cents: result?.cash_balance_cents ?? cashBalanceCents,
        delta_cents: result?.delta_cents ?? 0,
        version: result?.version ?? null,
        reason,
      },
    });

    await this._invalidateDashboardCacheBestEffort();
    return result;
  }

  async getExpenses(_authCtx, filter = {}) {
    return this.expenseRepo.getExpensesInPeriod(filter);
  }

  async createExpense(authCtx, expenseDto) {
    const payload = { ...expenseDto };
    const actorId = authCtx?.adminId || authCtx?.id || null;
    if (actorId && actorId !== 'legacy-admin') {
      payload.created_by = actorId;
    }

    const expense = await this.expenseRepo.createExpense(payload);

    await this._publishFinancialEventBestEffort({
      eventType: 'EXPENSE_RECORDED',
      aggregateType: 'manual_expense',
      aggregateId: expense?.id || 'manual_expense',
      payload: {
        metric_key: 'manual_expense',
        dimension: expense?.category || expenseDto?.category || 'global',
        expense_id: expense?.id || null,
        amount_cents: Number(expense?.amount_cents ?? expenseDto?.amount_cents ?? 0),
        operational_cost_delta_cents: Number(expense?.amount_cents ?? expenseDto?.amount_cents ?? 0),
        expense_date: expense?.expense_date || expenseDto?.expense_date,
      },
    });

    await this._invalidateDashboardCacheBestEffort();
    return expense;
  }

  async deleteExpense(_authCtx, id) {
    const result = await this.expenseRepo.deleteExpense(id);
    await this._invalidateDashboardCacheBestEffort();
    return result;
  }

  async getAssets(_authCtx) {
    return this.assetRepo.getAllAssets();
  }

  async createAsset(authCtx, assetDto) {
    const payload = { ...assetDto };
    const actorId = authCtx?.adminId || authCtx?.id || null;
    if (actorId && actorId !== 'legacy-admin') {
      payload.created_by = actorId;
    }

    const asset = await this.assetRepo.createAsset(payload);

    await this._publishFinancialEventBestEffort({
      eventType: 'ASSET_RECORDED',
      aggregateType: 'company_asset',
      aggregateId: asset?.id || 'company_asset',
      payload: {
        metric_key: 'company_asset',
        dimension: 'global',
        asset_id: asset?.id || null,
        initial_cost_cents: Number(asset?.initial_cost_cents ?? assetDto?.initial_cost_cents ?? 0),
        operational_cost_delta_cents: 0,
      },
    });

    await this._invalidateDashboardCacheBestEffort();
    return asset;
  }

  async deleteAsset(_authCtx, id) {
    const result = await this.assetRepo.deleteAsset(id);
    await this._invalidateDashboardCacheBestEffort();
    return result;
  }

  async runCostEtl(_authCtx, periodParams = {}) {
    const result = await this.etlEngine.runOnce(periodParams);

    const totalLoadedCents = (result?.results || [])
      .filter((r) => r.status === 'loaded')
      .reduce((sum, r) => sum + Number(r.amount_cents || 0), 0);

    await this._publishFinancialEventBestEffort({
      eventType: 'COST_ETL_COMPLETED',
      aggregateType: 'operational_costs',
      aggregateId: `${result?.period?.year || ''}-${result?.period?.month || ''}`,
      payload: {
        metric_key: 'operational_costs_etl',
        dimension: 'global',
        operational_cost_delta_cents: totalLoadedCents,
        period: result?.period,
      },
    });

    await this._invalidateDashboardCacheBestEffort();
    return result;
  }

  async importCsv(_authCtx, filePath) {
    const adapter = this.csvAdapterFactory();
    const result = await adapter.importAndPersist(filePath);
    await this._invalidateDashboardCacheBestEffort();
    return result;
  }

  async depositAdmin(_authCtx, targetUserId, amount) {
    const result = await this.walletService.deposit(targetUserId, amount);

    await this._publishFinancialEventBestEffort({
      eventType: 'TRANSACTION_SETTLED',
      aggregateType: 'wallet_deposit',
      aggregateId: String(targetUserId),
      payload: {
        metric_key: 'admin_wallet_deposit',
        dimension: 'global',
        amount_cents: Math.round(Number(amount || 0)),
      },
    });

    return result;
  }
}

module.exports = control_AuditarFinanzasYTesoreria;
