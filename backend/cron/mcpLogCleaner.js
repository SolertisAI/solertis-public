'use strict';

/**
 * @file mcpLogCleaner.js
 * @description Módulo de mantenimiento y purga automatizada de la tabla `mcp_usage_log`.
 *
 * Estrategia de Retención en 2 Capas (Privacidad & Auditoría):
 *   1. Truncado de Payloads (7 a 30 días): Pone en NULL `input_json` y `output_json` para eliminar PII.
 *   2. Purga Física (> 30 días): Elimina filas antiguas de la tabla `mcp_usage_log`.
 *
 * Uso:
 *   node cron/mcpLogCleaner.js                # Modo por defecto
 *   DRY_RUN=true node cron/mcpLogCleaner.js   # Simulación sin mutar base de datos
 */

const McpToolRepository = require('../repositories/McpToolRepository');
const logger = require('../lib/logger');

const DRY_RUN_DEFAULT = process.env.DRY_RUN === 'true';
const DEFAULT_RETENTION_DAYS = parseInt(process.env.MCP_LOG_RETENTION_DAYS, 10) || 30;
const DEFAULT_TRUNCATE_DAYS = parseInt(process.env.MCP_LOG_TRUNCATE_DAYS, 10) || 7;
const DEFAULT_BATCH_SIZE = parseInt(process.env.MCP_LOG_PURGE_BATCH_SIZE, 10) || 500;

async function run(options = {}) {
  const retentionDays = options.retentionDays ?? DEFAULT_RETENTION_DAYS;
  const truncateDays = options.truncateDays ?? DEFAULT_TRUNCATE_DAYS;
  const dryRun = options.dryRun ?? DRY_RUN_DEFAULT;
  const batchSize = options.batchSize ?? DEFAULT_BATCH_SIZE;

  const now = Date.now();
  const truncateCutoff = new Date(now - truncateDays * 86400000);
  const purgeCutoff = new Date(now - retentionDays * 86400000);

  logger.info(
    { dryRun, truncateDays, retentionDays, batchSize, truncateCutoff, purgeCutoff },
    'Iniciando limpieza automatizada de mcp_usage_log'
  );

  if (dryRun) {
    const truncatableCount = await McpToolRepository.countTruncatablePayloads(truncateCutoff);
    const purgableCount = await McpToolRepository.countPurgableLogs(purgeCutoff);

    logger.info(
      { dryRun: true, truncatableCount, purgableCount },
      '[McpLogCleaner DRY RUN] Conteo estimado de registros a modificar'
    );

    return { truncated: truncatableCount, deleted: purgableCount, dryRun: true };
  }

  // 1. Truncado de Payloads (input_json = null, output_json = null)
  let totalTruncated = 0;
  let hasMoreTruncate = true;

  while (hasMoreTruncate) {
    const res = await McpToolRepository.truncatePayloadsBefore(truncateCutoff, batchSize);
    totalTruncated += res.affected;
    if (res.affected < batchSize) {
      hasMoreTruncate = false;
    }
  }

  // 2. Purga Física de registros antiguos
  let totalDeleted = 0;
  let hasMoreDelete = true;

  while (hasMoreDelete) {
    const res = await McpToolRepository.purgeLogsBefore(purgeCutoff, batchSize);
    totalDeleted += res.affected;
    if (res.affected < batchSize) {
      hasMoreDelete = false;
    }
  }

  logger.info(
    { totalTruncated, totalDeleted, dryRun: false },
    'Limpieza automatizada de mcp_usage_log completada exitosamente'
  );

  return { truncated: totalTruncated, deleted: totalDeleted, dryRun: false };
}

if (require.main === module) {
  run()
    .then((result) => {
      console.log('✅ Resultado de limpieza:', JSON.stringify(result, null, 2));
      process.exit(0);
    })
    .catch((err) => {
      logger.error(err, '❌ Falló el proceso de limpieza de mcp_usage_log');
      process.exit(1);
    });
}

module.exports = { run };
