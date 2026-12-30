'use strict';

/**
 * @file storageRetentionCron.js
 * @description Cron unificado de retención operativa por lotes anti-500 MB (D16).
 *
 * Delega la purga física y truncado de payloads en la RPC
 * `purge_expired_operational_data` vía MaintenanceRepository, respetando
 * SystemHealthGovernor y con guardia anti-reentrada.
 */

const defaultMaintenanceRepository = require('../repositories/MaintenanceRepository');
const { systemHealthGovernor: defaultGovernor } = require('../services/monitoring/SystemHealthGovernor');
const defaultLogger = require('../lib/logger');

const INITIAL_DELAY_MS = 3 * 60 * 1000;
const INTERVAL_MS = 6 * 60 * 60 * 1000;
const DEFAULT_MAX_BATCHES = 5;
const DEFAULT_BATCH_SIZE = 500;
const DEFAULT_PAUSE_MS = 200;

const COUNTER_KEYS = [
  'job_queue_completed_deleted',
  'job_queue_failed_deleted',
  'mcp_sessions_deleted',
  'notifications_deleted',
  'api_key_usage_logs_deleted',
  'pending_knowledge_items_deleted',
  'mcp_security_audit_log_deleted',
  'mcp_usage_log_truncated',
  'mcp_usage_log_deleted',
  'observation_records_truncated',
  'observation_records_deleted',
];

function defaultSleep(ms) {
  return new Promise((resolve) => {
    const t = setTimeout(resolve, ms);
    if (typeof t.unref === 'function') t.unref();
  });
}

class StorageRetentionCron {
  /**
   * @param {object} [deps={}]
   */
  constructor(deps = {}) {
    this.maintenanceRepository = deps.maintenanceRepository || defaultMaintenanceRepository;
    this.governor = deps.governor || defaultGovernor;
    this.logger = deps.logger || defaultLogger;
    this.sleepFn = deps.sleepFn || defaultSleep;

    this.isRunning = false;
    this._initialTimeout = null;
    this._interval = null;
  }

  /**
   * Ejecuta hasta `maxBatches` lotes encadenados de retención operativa.
   *
   * @param {object} [options={}]
   * @returns {Promise<object>}
   */
  async run(options = {}) {
    const maxBatches = options.maxBatches ?? DEFAULT_MAX_BATCHES;
    const batchSize = options.batchSize ?? DEFAULT_BATCH_SIZE;
    const pauseMs = options.pauseMs ?? DEFAULT_PAUSE_MS;

    if (!options.force && this.governor?.shouldDeferNonUrgentCrons?.()) {
      this.logger.info(
        { state: this.governor?.getStateName?.(), deferred: true },
        '[StorageRetentionCron] Corrida diferida por SystemHealthGovernor'
      );
      return { deferred: true, batches: 0, totalAffected: 0, totals: {} };
    }

    if (this.isRunning) {
      this.logger.warn(
        '[StorageRetentionCron] Corrida omitida: ejecución previa aún en curso'
      );
      return { skipped: true, reason: 'already_running', batches: 0, totalAffected: 0, totals: {} };
    }

    this.isRunning = true;
    const totals = {};
    let batches = 0;
    let totalAffected = 0;

    try {
      for (let i = 0; i < maxBatches; i++) {
        const result = await this.maintenanceRepository.purgeExpiredOperationalData(batchSize);
        batches += 1;

        if (!result || typeof result !== 'object') {
          break;
        }

        const opCounts = [];
        for (const key of Object.keys(result)) {
          if (key === 'total_affected' || key === 'batch_size') continue;
          const val = Number(result[key]);
          if (Number.isFinite(val)) {
            totals[key] = (totals[key] || 0) + val;
            opCounts.push(val);
          }
        }

        for (const key of COUNTER_KEYS) {
          if (totals[key] === undefined && result[key] !== undefined) {
            totals[key] = Number(result[key]) || 0;
          }
        }

        const batchTotal = Number.isFinite(Number(result.total_affected))
          ? Number(result.total_affected)
          : opCounts.reduce((acc, v) => acc + v, 0);

        totalAffected += batchTotal;

        const allZero = batchTotal === 0 || (opCounts.length > 0 && opCounts.every((v) => v === 0));
        const drainedAll = opCounts.length === 0 || opCounts.every((v) => v < batchSize);

        if (allZero || drainedAll) {
          break;
        }

        if (i < maxBatches - 1 && pauseMs > 0) {
          await this.sleepFn(pauseMs);
        }
      }

      this.logger.info(
        { batches, batchSize, totalAffected, totals },
        '[StorageRetentionCron] Retención operativa completada'
      );

      return { batches, batchSize, totalAffected, totals, deferred: false };
    } finally {
      this.isRunning = false;
    }
  }

  /**
   * Inicia el timer inicial (3 min) y el intervalo periódico (6 h), ambos con `.unref()`.
   * @param {object} [options={}]
   */
  start(options = {}) {
    this.stop();

    const initialDelayMs = options.initialDelayMs ?? INITIAL_DELAY_MS;
    const intervalMs = options.intervalMs ?? INTERVAL_MS;
    const runOptions = options.runOptions || {};

    this._initialTimeout = setTimeout(() => {
      this._initialTimeout = null;
      this.run(runOptions).catch((err) => {
        this.logger.error({ err }, '[StorageRetentionCron] Falló ejecución inicial');
      });
    }, initialDelayMs);
    if (typeof this._initialTimeout.unref === 'function') {
      this._initialTimeout.unref();
    }

    this._interval = setInterval(() => {
      this.run(runOptions).catch((err) => {
        this.logger.error({ err }, '[StorageRetentionCron] Falló ciclo periódico');
      });
    }, intervalMs);
    if (typeof this._interval.unref === 'function') {
      this._interval.unref();
    }
  }

  /**
   * Detiene los timers activos de forma idempotente.
   */
  stop() {
    if (this._initialTimeout) {
      clearTimeout(this._initialTimeout);
      this._initialTimeout = null;
    }
    if (this._interval) {
      clearInterval(this._interval);
      this._interval = null;
    }
  }
}

const storageRetentionCron = new StorageRetentionCron();
storageRetentionCron.StorageRetentionCron = StorageRetentionCron;

if (require.main === module) {
  storageRetentionCron
    .run()
    .then((result) => {
      console.log('✅ StorageRetentionCron:', JSON.stringify(result, null, 2));
      process.exit(0);
    })
    .catch((err) => {
      defaultLogger.error({ err }, '❌ StorageRetentionCron falló');
      process.exit(1);
    });
}

module.exports = storageRetentionCron;
