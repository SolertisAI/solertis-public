'use strict';

/**
 * @file MaintenanceRepository.js
 * @description Repositorio para tareas de mantenimiento operativo y refresco de
 * vistas materializadas vía RPCs controladas (D16 — Retención Anti-500 MB).
 */

const BaseRepository = require('./BaseRepository');

const ALLOWED_MATERIALIZED_VIEWS = new Set([
  'mv_monthly_revenue',
  'mv_monthly_kpis_by_type',
]);

class MaintenanceRepository extends BaseRepository {
  /**
   * @param {object|null} [supabaseClient=null] - Cliente Supabase opcional para DI en tests.
   */
  constructor(supabaseClient = null) {
    super('job_queue', 'id');
    if (supabaseClient) {
      this.supabase = supabaseClient;
    }
  }

  /**
   * Alias legible sobre `this.supabase` definido en BaseRepository.
   * @returns {object}
   */
  get client() {
    return this.supabase;
  }

  /**
   * Ejecuta un lote acotado de la RPC `purge_expired_operational_data`.
   *
   * @param {number} [batchSize=500] - Tamaño máximo de lote (acotado entre 1 y 5000).
   * @returns {Promise<object>} Conteos por operación devueltos por la RPC.
   */
  async purgeExpiredOperationalData(batchSize = 500) {
    const parsed = Number(batchSize);
    const normalizedBatchSize = Number.isFinite(parsed)
      ? Math.min(Math.max(Math.trunc(parsed), 1), 5000)
      : 500;

    const { data, error } = await this.client.rpc('purge_expired_operational_data', {
      p_batch_size: normalizedBatchSize,
    });

    this._throwIfError(error, `purgeExpiredOperationalData(${normalizedBatchSize})`);
    return data || {};
  }

  /**
   * Refresca una vista materializada permitida mediante la RPC `refresh_materialized_view`.
   *
   * @param {string} viewName - Nombre exacto de la MV (validado contra allowlist).
   * @returns {Promise<any>}
   */
  async refreshMaterializedView(viewName) {
    if (!ALLOWED_MATERIALIZED_VIEWS.has(viewName)) {
      const err = new Error(
        `[MaintenanceRepository] Vista materializada no permitida: ${String(viewName)}`
      );
      err.statusCode = 400;
      throw err;
    }

    const { data, error } = await this.client.rpc('refresh_materialized_view', {
      view_name: viewName,
    });

    this._throwIfError(error, `refreshMaterializedView(${viewName})`);
    return data;
  }
}

const maintenanceRepository = new MaintenanceRepository();
maintenanceRepository.MaintenanceRepository = MaintenanceRepository;
maintenanceRepository.ALLOWED_MATERIALIZED_VIEWS = ALLOWED_MATERIALIZED_VIEWS;

module.exports = maintenanceRepository;
