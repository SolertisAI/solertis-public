'use strict';

/**
 * @file pendingQueuePurger.js
 * @description Expira los pendientes `untested` caducados por inactividad
 * (pendingExpirationDays por nodo) y aplica el tope N por nodo.
 *
 * Módulo de Adquisición de Aprendizaje Continuo.
 * Uso: node cron/pendingQueuePurger.js | DRY_RUN=true node cron/pendingQueuePurger.js
 */

const PendingItemRepository = require('../repositories/PendingItemRepository');
const UtilityConfigService = require('../services/UtilityConfigService');
const RagConfigRepository = require('../repositories/RagConfigRepository');
const { systemHealthGovernor } = require('../services/monitoring/SystemHealthGovernor');
const supabase = require('../lib/supabase');
const logger = require('../lib/logger');

async function run(options = {}) {
  const dryRun = options.dryRun ?? (process.env.DRY_RUN === 'true');
  const batchSize = options.batchSize ?? 500;

  if (!options.force && systemHealthGovernor.shouldDeferNonUrgentCrons()) {
    logger.info({ dryRun, deferred: true }, '[PendingQueuePurger] Diferido por SystemHealthGovernor (CU23)');
    return { expired: 0, evicted: 0, dryRun, deferred: true };
  }

  const { data: rags } = await supabase.from('rag_nodes').select('id');
  const nowIso = new Date().toISOString();
  const nowMs = new Date(nowIso).getTime();

  let expired = 0;
  let evicted = 0;
  for (const rag of rags || []) {
    const advanced = await RagConfigRepository.findAdvanced(rag.id);
    const config = UtilityConfigService.mergeDefaults(advanced || {});

    if (dryRun) {
      const items = await PendingItemRepository.listByRag(rag.id, 'untested');
      const expiredCount = items.filter((i) => i.expires_at && new Date(i.expires_at).getTime() < nowMs).length;
      expired += expiredCount;
      const remaining = items.length - expiredCount;
      const maxItems = Number(config.pendingMaxItems);
      if (Number.isFinite(maxItems) && maxItems >= 0 && remaining > maxItems) {
        evicted += remaining - maxItems;
      }
      continue;
    }

    let hasMore = true;
    while (hasMore) {
      const res = await PendingItemRepository.expireBefore(nowIso, batchSize, rag.id);
      expired += res.affected;
      hasMore = res.affected >= batchSize;
    }

    evicted += await PendingItemRepository.evictOverLimit(rag.id, config.pendingMaxItems);
  }

  logger.info({ dryRun, expired, evicted }, '[PendingQueuePurger] Completado');
  return { expired, evicted, dryRun };
}

if (require.main === module) {
  run()
    .then((r) => { console.log('✅ PendingQueuePurger:', JSON.stringify(r, null, 2)); process.exit(0); })
    .catch((err) => { logger.error(err, '❌ PendingQueuePurger falló'); process.exit(1); });
}

module.exports = { run };
