/**
 * Cost ETL Runner
 *
 * Corre mensualmente: fetch billing data from all registered providers.
 *
 * Uso:
 *   node cron/costEtlRunner.js                              # current month
 *   YEAR=2026 MONTH=6 node cron/costEtlRunner.js             # specific month
 *   PROVIDERS=supabase,render node cron/costEtlRunner.js     # specific providers
 */

const CostEtlEngine = require('../services/etl/CostEtlEngine');
const SupabaseBillingAdapter = require('../services/etl/adapters/SupabaseBillingAdapter');
const Neo4jBillingAdapter = require('../services/etl/adapters/Neo4jBillingAdapter');
const RenderBillingAdapter = require('../services/etl/adapters/RenderBillingAdapter');
const logger = require('../lib/logger');

async function run() {
  const year = parseInt(process.env.YEAR) || new Date().getUTCFullYear();
  const month = parseInt(process.env.MONTH) || new Date().getUTCMonth() + 1;
  const providers = process.env.PROVIDERS ? process.env.PROVIDERS.split(',') : undefined;

  const engine = new CostEtlEngine();
  engine.registerAdapter(new SupabaseBillingAdapter());
  engine.registerAdapter(new Neo4jBillingAdapter());
  engine.registerAdapter(new RenderBillingAdapter());

  logger.info({ year, month, providers }, 'Cost ETL started');
  const result = await engine.runOnce({ year, month, providers });
  logger.info({ result }, 'Cost ETL finished');

  console.log(JSON.stringify(result, null, 2));
}

if (require.main === module) {
  run().then(() => process.exit(0)).catch(err => {
    logger.error(err, 'Cost ETL failed');
    process.exit(1);
  });
}

module.exports = { run };
