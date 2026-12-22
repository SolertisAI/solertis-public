'use strict';

/**
 * @file OperationalCostsStrategy.js
 * @description Estrategia concreta (GoF Strategy — IMetricAggregationStrategy)
 * para consolidar costos operativos: ETL de proveedores + gastos manuales (soft-delete aware)
 * + amortización de activos (soft-delete aware).
 */

const defaultSupabase = require('../../../lib/supabase');
const defaultExpenseRepo = require('../../../repositories/ExpenseRepository');
const defaultAssetRepo = require('../../../repositories/AssetRepository');

class OperationalCostsStrategy {
  constructor({ supabaseClient, expenseRepo, assetRepo } = {}) {
    this.supabase = supabaseClient || defaultSupabase;
    this.expenseRepo = expenseRepo || defaultExpenseRepo;
    this.assetRepo = assetRepo || defaultAssetRepo;
    this.key = 'operational_costs';
  }

  /**
   * Contrato `IMetricAggregationStrategy.calculate(period)`
   * @param {object} [period]
   */
  async calculate(period = {}) {
    return this.getOperationalCosts(period);
  }

  async getOperationalCosts({ months = 12 } = {}) {
    const startDate = new Date(Date.now() - months * 30 * 86400000).toISOString().slice(0, 10);

    // 1. ETL Costs (filtrando deleted_at IS NULL cuando esté disponible)
    let etlCosts = [];
    try {
      let query = this.supabase
        .from('operational_costs')
        .select('*');
      if (typeof query.is === 'function') {
        query = query.is('deleted_at', null);
      }
      const { data, error } = await query
        .gte('billing_period', startDate)
        .order('billing_period', { ascending: false });
      if (!error) {
        etlCosts = data || [];
      }
    } catch (_) {
      /* tabla efímera o no inicializada */
    }

    // 2. Manual Expenses vía ExpenseRepository (filtra deleted_at IS NULL)
    let manualExpenses = [];
    try {
      manualExpenses = await this.expenseRepo.getExpensesInPeriod({ startDate });
    } catch (_) {
      /* tabla manual_expenses no inicializada aún */
    }

    // 3. Asset Amortization vía AssetRepository (filtra deleted_at IS NULL)
    let companyAssets = [];
    try {
      companyAssets = await this.assetRepo.getAllAssets();
    } catch (_) {
      /* tabla company_assets no inicializada aún */
    }

    let assetAmortizationCents = 0;
    const assetItems = [];
    for (const asset of companyAssets) {
      const monthlyDepreciation = Math.round(
        (Number(asset.initial_cost_cents) * (Number(asset.annual_depreciation_rate_pct) / 100)) / 12
      );
      const totalDepreciationForAsset = monthlyDepreciation * months;
      assetAmortizationCents += totalDepreciationForAsset;
      assetItems.push({
        id: asset.id,
        name: asset.name,
        monthly_depreciation_cents: monthlyDepreciation,
        total_depreciation_cents: totalDepreciationForAsset,
      });
    }

    const etlTotal = etlCosts.reduce((s, r) => s + Number(r.amount_cents || 0), 0);
    const manualTotal = manualExpenses.reduce((s, r) => s + Number(r.amount_cents || 0), 0);
    const grandTotalCents = etlTotal + manualTotal + assetAmortizationCents;

    const byProvider = {};
    for (const r of etlCosts) {
      if (!byProvider[r.provider]) byProvider[r.provider] = { total_cents: 0, items: [] };
      byProvider[r.provider].total_cents += Number(r.amount_cents || 0);
      byProvider[r.provider].items.push(r);
    }
    for (const e of manualExpenses) {
      const provKey = e.provider || e.category || 'manual_expense';
      if (!byProvider[provKey]) byProvider[provKey] = { total_cents: 0, items: [] };
      byProvider[provKey].total_cents += Number(e.amount_cents || 0);
      byProvider[provKey].items.push(e);
    }
    if (assetAmortizationCents > 0) {
      byProvider['Amortización de Activos'] = {
        total_cents: assetAmortizationCents,
        items: assetItems,
      };
    }

    return {
      total_cents: grandTotalCents,
      etl_total_cents: etlTotal,
      manual_total_cents: manualTotal,
      asset_amortization_cents: assetAmortizationCents,
      by_provider: byProvider,
      items: [...etlCosts, ...manualExpenses],
    };
  }
}

module.exports = OperationalCostsStrategy;
