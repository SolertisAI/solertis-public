'use strict';

/**
 * @file AnalyticsRepository.js
 * @description Repositorio para consultas analíticas agregadas vía RPC en Supabase.
 * Encapsula la invocación a `public.get_admin_dashboard_snapshot` (100% read-only).
 */

const BaseRepository = require('./BaseRepository');

class AnalyticsRepository extends BaseRepository {
  /**
   * @param {object} [supabaseClient] - Cliente Supabase opcional (para DI en tests)
   */
  constructor(supabaseClient = null) {
    super('mv_monthly_revenue');
    if (supabaseClient) {
      this.supabase = supabaseClient;
    }
  }

  /**
   * Obtiene el snapshot completo del dashboard administrativo en un único round-trip SQL.
   *
   * @param {object} [options]
   * @param {number} [options.months=12]
   * @param {number} [options.startupMonths=12]
   * @returns {Promise<object|null>} Snapshot analítico o null si la RPC no está disponible
   */
  async getAdminDashboardSnapshot({ months = 12, startupMonths = 12 } = {}) {
    if (!this.supabase || typeof this.supabase.rpc !== 'function') {
      return null;
    }

    const pMonths = Number(months) > 0 ? Math.floor(Number(months)) : 12;
    const pStartupMonths = Number(startupMonths) > 0 ? Math.floor(Number(startupMonths)) : 12;

    const rpcResult = await this.supabase.rpc('get_admin_dashboard_snapshot', {
      p_months: pMonths,
      p_startup_months: pStartupMonths,
    });

    if (!rpcResult || typeof rpcResult !== 'object') {
      return null;
    }

    const { data, error } = rpcResult;

    if (error) {
      const err = new Error(`[AnalyticsRepository] get_admin_dashboard_snapshot: ${error.message}`);
      err.supabaseCode = error.code;
      err.statusCode = 500;
      throw err;
    }

    if (!data || typeof data !== 'object' || !data.snapshot) {
      return null;
    }

    return data;
  }
}

module.exports = new AnalyticsRepository();
module.exports.AnalyticsRepository = AnalyticsRepository;
