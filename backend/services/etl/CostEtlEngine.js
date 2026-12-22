const supabase = require('../../lib/supabase');
const logger = require('../../lib/logger');

/**
 * ETL Engine for operational costs.
 *
 * Adapter interface:
 *   class XxxAdapter {
 *     static get provider() { return 'xxx'; }
 *     async fetchBilling(period) // period: { year, month }
 *     // Returns: [{ service, amount_cents, currency, invoice_url, raw_data }]
 *   }
 */

class CostEtlEngine {
  constructor() {
    this.adapters = new Map();
  }

  registerAdapter(adapter) {
    if (this.adapters.has(adapter.provider)) {
      logger.warn({ provider: adapter.provider }, 'ETL adapter already registered, skipping');
      return;
    }
    this.adapters.set(adapter.provider, adapter);
    logger.info({ provider: adapter.provider }, 'ETL adapter registered');
  }

  async runOnce({ year, month, providers } = {}) {
    const period = { year: year || new Date().getUTCFullYear(), month: month || new Date().getUTCMonth() + 1 };
    const results = [];

    for (const [name, adapter] of this.adapters) {
      if (providers && !providers.includes(name)) continue;
      try {
        logger.info({ provider: name, period }, 'ETL: fetching billing');
        const items = await adapter.fetchBilling(period);
        for (const item of items) {
          const { error } = await supabase
            .from('operational_costs')
            .upsert({
              provider: name,
              service: item.service,
              billing_period: `${period.year}-${String(period.month).padStart(2, '0')}-01`,
              amount_cents: item.amount_cents,
              currency: item.currency || 'USD',
              invoice_url: item.invoice_url || null,
              raw_data: item.raw_data || {},
            }, {
              onConflict: 'provider, service, billing_period',
              ignoreDuplicates: false,
            });
          if (error) {
            logger.error({ provider: name, service: item.service, error }, 'ETL: upsert failed');
            results.push({ provider: name, service: item.service, status: 'error', error: error.message });
          } else {
            results.push({ provider: name, service: item.service, status: 'loaded', amount_cents: item.amount_cents });
          }
        }
        logger.info({ provider: name, items_loaded: items.length }, 'ETL: completed');
      } catch (err) {
        logger.error({ provider: name, error: err.message }, 'ETL: adapter failed');
        results.push({ provider: name, status: 'error', error: err.message });
      }
    }

    // Refresh materialized views
    await this._refreshViews();

    return { period, results };
  }

  async _refreshViews() {
    const allowedViews = ['mv_monthly_revenue', 'mv_monthly_kpis_by_type'];
    const refreshResults = [];

    for (const view of allowedViews) {
      try {
        const { error } = await supabase.rpc('refresh_materialized_view', { view_name: view });
        if (error) {
          logger.warn(
            { view, error: error.message || error, code: error.code },
            'Could not refresh materialized view via RPC'
          );
          refreshResults.push({ view, refreshed: false, error: error.message || String(error) });
        } else {
          refreshResults.push({ view, refreshed: true });
        }
      } catch (err) {
        logger.warn(
          { view, error: err.message || String(err) },
          'Exception refreshing materialized view via RPC'
        );
        refreshResults.push({ view, refreshed: false, error: err.message || String(err) });
      }
    }

    return refreshResults;
  }
}

module.exports = CostEtlEngine;
