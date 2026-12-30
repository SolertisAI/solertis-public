/**
 * Analytics Aggregator
 *
 * Corre diariamente: agrega user_monthly_revenue y refresca materialized views.
 *
 * Uso:
 *   node cron/analyticsAggregator.js             # ejecuta
 *   DRY_RUN=true node cron/analyticsAggregator.js # dry run
 */

const supabase = require('../lib/supabase');
const logger = require('../lib/logger');
const maintenanceRepository = require('../repositories/MaintenanceRepository');

const REFRESHABLE_MATERIALIZED_VIEWS = [
  'mv_monthly_revenue',
  'mv_monthly_kpis_by_type',
];

function resolveDryRun(options = {}) {
  return options.dryRun ?? (process.env.DRY_RUN === 'true');
}

async function aggregateUserMonthlyRevenue(options = {}) {
  const dryRun = resolveDryRun(options);
  logger.info({ dryRun }, 'Aggregating user monthly revenue');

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
  logger.info({ records: records.length, dryRun }, 'Aggregated monthly revenue');

  if (dryRun) return records;

  // Upsert in batches
  const batchSize = 100;
  for (let i = 0; i < records.length; i += batchSize) {
    const batch = records.slice(i, i + batchSize);
    const { error: upsertError } = await supabase
      .from('user_monthly_revenue')
      .upsert(batch.map(r => ({
        user_id: r.user_id,
        year_month: r.year_month,
        revenue_cents: Math.round(r.revenue_cents),
        transactions_count: r.count,
      })), { onConflict: 'user_id, year_month' });
    if (upsertError) logger.error(upsertError, 'Batch upsert failed');
  }
}

async function refreshMaterializedViews(options = {}) {
  const dryRun = resolveDryRun(options);
  logger.info({ dryRun }, 'Refreshing materialized views');
  if (dryRun) return;

  for (const viewName of REFRESHABLE_MATERIALIZED_VIEWS) {
    try {
      await maintenanceRepository.refreshMaterializedView(viewName);
      logger.info({ view: viewName }, 'Materialized view refreshed');
    } catch (error) {
      logger.warn({ view: viewName, err: error }, 'Could not refresh MV via RPC');
    }
  }
}

async function run(options = {}) {
  const dryRun = resolveDryRun(options);
  logger.info({ dryRun }, 'Analytics aggregator started');
  await aggregateUserMonthlyRevenue({ dryRun });
  await refreshMaterializedViews({ dryRun });
  logger.info('Analytics aggregator finished');
}

if (require.main === module) {
  run().then(() => process.exit(0)).catch(err => {
    logger.error(err, 'Analytics aggregator failed');
    process.exit(1);
  });
}

module.exports = { run, aggregateUserMonthlyRevenue, refreshMaterializedViews };
