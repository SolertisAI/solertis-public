'use strict';

/**
 * @file GmvMrrStrategy.js
 * @description Estrategia concreta (GoF Strategy — IMetricAggregationStrategy)
 * para cálculo de GMV, MRR/ARR, Platform KPIs y GMV por tipo de recurso.
 *
 * Lee proyecciones preagregadas (`kpi_monthly_projections` / `mv_monthly_revenue` /
 * `mv_monthly_kpis_by_type`) evitando descargar filas crudas a Node.js.
 */

const defaultSupabase = require('../../../lib/supabase');

class GmvMrrStrategy {
  constructor({ supabaseClient } = {}) {
    this.supabase = supabaseClient || defaultSupabase;
    this.key = 'gmv_mrr';
  }

  /**
   * Contrato `IMetricAggregationStrategy.calculate(period)`
   * @param {object} [period]
   * @returns {Promise<{ gmv: object, mrr: object, kpis: Array, gmv_by_type: object }>}
   */
  async calculate(period = {}) {
    const months = Number(period.months) || 6;
    const kpiMonths = Number(period.kpiMonths) || 12;

    const [gmv, mrr, kpis, gmvByType] = await Promise.all([
      this.getGMV({ months }),
      this.getMRR(),
      this.getPlatformKPI({ months: kpiMonths }),
      this.getGmvByType({ months }),
    ]);

    return {
      gmv,
      mrr,
      kpis,
      gmv_by_type: gmvByType,
    };
  }

  async getGMV({ months = 6 } = {}) {
    // Prefer incremental projections when populated; fallback to mv_monthly_revenue during Expand phase
    try {
      const { data: projData, error: projError } = await this.supabase
        .from('kpi_monthly_projections')
        .select('period_month, gmv_cents, platform_fee_cents, creator_earnings_cents, event_count')
        .eq('dimension', 'global')
        .order('period_month', { ascending: false })
        .limit(months);

      if (!projError && Array.isArray(projData) && projData.length > 0) {
        const monthly = projData.map((r) => ({
          month: r.period_month,
          total_amount_cents: Number(r.gmv_cents || 0),
          total_platform_fee_cents: Number(r.platform_fee_cents || 0),
          total_creator_earnings_cents: Number(r.creator_earnings_cents || 0),
          transaction_count: Number(r.event_count || 0),
          source: 'kpi_monthly_projections',
        }));
        const total = monthly.reduce((s, r) => s + Number(r.total_amount_cents), 0);
        return { monthly, total_cents: total };
      }
    } catch (_) {
      // Fallback to materialized view
    }

    const { data, error } = await this.supabase
      .from('mv_monthly_revenue')
      .select('*')
      .order('month', { ascending: false })
      .limit(months);
    if (error) throw error;
    const rows = data || [];
    const total = rows.reduce((s, r) => s + Number(r.total_amount_cents || 0), 0);
    return { monthly: rows, total_cents: total };
  }

  async getMRR() {
    const { data, error } = await this.supabase
      .from('mv_monthly_revenue')
      .select('month, total_platform_fee_cents')
      .order('month', { ascending: false })
      .limit(3);
    if (error || !data || data.length === 0) {
      return { mrr_cents: 0, arr_cents: 0 };
    }
    const avg3 = Math.round(
      data.reduce((s, r) => s + Number(r.total_platform_fee_cents || 0), 0) / data.length
    );
    return { mrr_cents: avg3, arr_cents: avg3 * 12 };
  }

  async getPlatformKPI({ months = 12 } = {}) {
    const { data, error } = await this.supabase
      .from('mv_monthly_kpis_by_type')
      .select('*')
      .order('month', { ascending: false })
      .limit(months);
    if (error) throw error;
    return data || [];
  }

  async getGmvByType({ months = 6 } = {}) {
    const { data, error } = await this.supabase
      .from('mv_monthly_kpis_by_type')
      .select('*')
      .order('month', { ascending: false })
      .limit(months * 3);
    if (error) throw error;
    const byType = {};
    for (const r of data || []) {
      if (!byType[r.resource_type]) {
        byType[r.resource_type] = { total_gmv_cents: 0, total_fee_cents: 0, months: [] };
      }
      byType[r.resource_type].total_gmv_cents += Number(r.gmv_cents || 0);
      byType[r.resource_type].total_fee_cents += Number(r.platform_fee_cents || 0);
      byType[r.resource_type].months.push(r);
    }
    return byType;
  }
}

module.exports = GmvMrrStrategy;
