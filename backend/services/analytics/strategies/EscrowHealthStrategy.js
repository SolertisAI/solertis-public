'use strict';

/**
 * @file EscrowHealthStrategy.js
 * @description Estrategia concreta (GoF Strategy — IMetricAggregationStrategy)
 * para medir salud del escrow (settled vs expired_refunded y tasa de éxito).
 */

const defaultSupabase = require('../../../lib/supabase');

class EscrowHealthStrategy {
  constructor({ supabaseClient } = {}) {
    this.supabase = supabaseClient || defaultSupabase;
    this.key = 'escrow_health';
  }

  /**
   * Contrato `IMetricAggregationStrategy.calculate(period)`
   * @param {object} [period]
   */
  async calculate(period = {}) {
    return this.getEscrowHealth(period);
  }

  async getEscrowHealth({ months = 3 } = {}) {
    const since = new Date(Date.now() - months * 30 * 86400000).toISOString();
    const { data, error } = await this.supabase
      .from('escrow_holds')
      .select('status, created_at')
      .gte('created_at', since);
    if (error) throw error;

    const rows = data || [];
    const total = rows.length;
    const settled = rows.filter((r) => r.status === 'settled').length;
    const expired = rows.filter((r) => r.status === 'expired_refunded').length;

    return {
      total,
      settled,
      expired,
      success_rate_pct: total > 0 ? Number(((settled / total) * 100).toFixed(1)) : 0,
      period_months: months,
    };
  }
}

module.exports = EscrowHealthStrategy;
