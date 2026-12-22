/**
 * Analytics Aggregator
 *
 * Corre diariamente: agrega user_monthly_revenue y refresca materialized views.
 *
 * Uso:
 *   node cron/analyticsAggregator.js              # dry run
 *   DRY_RUN=false node cron/analyticsAggregator.js # ejecuta
 */

const supabase = require('../lib/supabase');
const logger = require('../lib/logger');

const DRY_RUN = process.env.DRY_RUN !== 'false';

async function aggregateUserMonthlyRevenue() {
  logger.info({ dryRun: DRY_RUN }, 'Aggregating user monthly revenue');

  // Aggregate transactions per user per month
  const { data: tx, error } = await supabase
    .from('transactions')
    .select('user_id, amount, created_at, type')
    .gte('created_at', new Date(Date.now() - 93 * 86400000).toISOString()) // last 3 months
    .in('type', ['consumption', 'deposit', 'mcp_debit']);

  if (error) { logger.error(error, 'Failed to fetch transactions'); return; }

  const monthly = {};
  for (const t of tx || []) {
    const month = t.created_at.slice(0, 7) + '-01';
    const key = `${t.user_id}|${month}`;
    if (!monthly[key]) monthly[key] = { user_id: t.user_id, year_month: month, revenue_cents: 0, count: 0 };
    monthly[key].revenue_cents += Math.abs(Number(t.amount));
    monthly[key].count += 1;
  }

  const records = Object.values(monthly);
  logger.info({ records: records.length, dryRun: DRY_RUN }, 'Aggregated monthly revenue');

  if (DRY_RUN) return records;

  // Upsert in batches
  const batchSize = 100;
  for (let i = 0; i < records.length; i += batchSize) {
    const batch = records.slice(i, i + batchSize);
    const { error: upsertError } = await supabase
      .from('user_monthly_revenue')
      .upsert(batch.map(r => ({
        user_id: r.user_id,
        year_month: r.year_month,
        revenue_cents: r.revenue_cents,
        transactions_count: r.count,
      })), { onConflict: 'user_id, year_month' });
    if (upsertError) logger.error(upsertError, 'Batch upsert failed');
  }
}

async function refreshMaterializedViews() {
  logger.info({ dryRun: DRY_RUN }, 'Refreshing materialized views');
  if (DRY_RUN) return;

  for (const view of ['mv_monthly_revenue', 'mv_monthly_kpis_by_type', 'mv_active_resources']) {
    const { error } = await supabase.rpc('refresh_materialized_view', { view_name: view });
    if (error) {
      logger.warn({ view, error }, 'Could not refresh MV via RPC; running fallback probe');
      const { error: fallbackError } = await supabase.from(view).select('count').limit(1).maybeSingle();
      if (fallbackError) logger.warn({ view, error: fallbackError }, 'Could not refresh MV');
    } else {
      logger.info({ view }, 'Materialized view refreshed');
    }
  }
}

const mcpLogCleaner = require('./mcpLogCleaner');

async function run() {
  logger.info({ dryRun: DRY_RUN }, 'Analytics aggregator started');
  await aggregateUserMonthlyRevenue();
  await refreshMaterializedViews();
  try {
    await mcpLogCleaner.run({ dryRun: DRY_RUN });
  } catch (cleanErr) {
    logger.warn({ err: cleanErr }, 'Fallo el proceso de limpieza de mcp_usage_log dentro de AnalyticsAggregator');
  }
  logger.info('Analytics aggregator finished');
}

if (require.main === module) {
  run().then(() => process.exit(0)).catch(err => {
    logger.error(err, 'Analytics aggregator failed');
    process.exit(1);
  });
}

module.exports = { run, aggregateUserMonthlyRevenue };
