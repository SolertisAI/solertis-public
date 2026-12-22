'use strict';

/**
 * @file observationCleaner.js
 * @description Retención/TTL de `observation_records` (privacidad T7):
 *   1. Truncado de payloads (TTL ~7 días).
 *   2. Purga física de filas (TTL ~90 días).
 *
 * Módulo de Adquisición de Aprendizaje Continuo.
 * Uso: node cron/observationCleaner.js | DRY_RUN=true node cron/observationCleaner.js
 */

const ObservationRepository = require('../repositories/ObservationRepository');
const logger = require('../lib/logger');

const DRY_RUN_DEFAULT = process.env.DRY_RUN === 'true';
const DEFAULT_PAYLOAD_TTL_DAYS = parseInt(process.env.OBSERVATION_PAYLOAD_TTL_DAYS, 10) || 7;
const DEFAULT_PURGE_TTL_DAYS = parseInt(process.env.OBSERVATION_PURGE_TTL_DAYS, 10) || 90;
const DEFAULT_BATCH_SIZE = parseInt(process.env.OBSERVATION_PURGE_BATCH_SIZE, 10) || 500;

async function run(options = {}) {
  const payloadTtlDays = options.payloadTtlDays ?? DEFAULT_PAYLOAD_TTL_DAYS;
  const purgeTtlDays = options.purgeTtlDays ?? DEFAULT_PURGE_TTL_DAYS;
  const dryRun = options.dryRun ?? DRY_RUN_DEFAULT;
  const batchSize = options.batchSize ?? DEFAULT_BATCH_SIZE;

  const now = Date.now();
  const truncateCutoff = new Date(now - payloadTtlDays * 86400000);
  const purgeCutoff = new Date(now - purgeTtlDays * 86400000);

  logger.info({ dryRun, payloadTtlDays, purgeTtlDays }, '[ObservationCleaner] Inicio');

  if (dryRun) {
    const truncated = await ObservationRepository.countTruncatablePayloads(truncateCutoff);
    const deleted = await ObservationRepository.countPurgableRecords(purgeCutoff);
    return { truncated, deleted, dryRun: true };
  }

  let totalTruncated = 0;
  let hasMore = true;
  while (hasMore) {
    const res = await ObservationRepository.truncatePayloadsBefore(truncateCutoff, batchSize);
    totalTruncated += res.affected;
    hasMore = res.affected >= batchSize;
  }

  let totalDeleted = 0;
  hasMore = true;
  while (hasMore) {
    const res = await ObservationRepository.purgeBefore(purgeCutoff, batchSize);
    totalDeleted += res.affected;
    hasMore = res.affected >= batchSize;
  }

  return { truncated: totalTruncated, deleted: totalDeleted, dryRun: false };
}

if (require.main === module) {
  run()
    .then((r) => { console.log('✅ ObservationCleaner:', JSON.stringify(r, null, 2)); process.exit(0); })
    .catch((err) => { logger.error(err, '❌ ObservationCleaner falló'); process.exit(1); });
}

module.exports = { run };
