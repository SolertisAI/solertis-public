'use strict';

/**
 * @file SystemMetricsCollector.js
 * @description Sensores internos livianos ($0, cero dependencias npm nuevas) para
 *   el sistema de monitoreo y autoprotección `SystemHealthGovernor`.
 *
 * Muestreo:
 *   - Cada 15 segundos en memoria (< 1 ms CPU): RSS vs `CONTAINER_MEMORY_LIMIT_MB`,
 *     Event Loop Lag p95 (`perf_hooks.monitorEventLoopDelay`), tráfico HTTP/SSE y
 *     tasas `5xx`/`429` en ventana móvil de 60s.
 *   - Cada 60 segundos para colas DB y dependencias: conteos `pending` y `dead_letter`
 *     en `job_queue`, `rag_sync_outbox` y `financial_events_outbox` (siempre
 *     `.select('id', { count: 'exact', head: true })`, nunca `SELECT *`), estado de
 *     Redis (`redisCache`), último `auraHeartbeatCron.lastStatus` y consumo diario
 *     subsidiado de `DEEPSEEK_API_KEY`.
 */

const { monitorEventLoopDelay } = require('node:perf_hooks');
const defaultSupabase = require('../../lib/supabase');
const { redisCache: defaultRedis } = require('../../lib/redisCache');
const defaultLogger = require('../../lib/logger');

const DEFAULT_MEMORY_SAMPLE_MS = 15 * 1000;
const DEFAULT_QUEUE_SAMPLE_MS = 60 * 1000;
const DEFAULT_CONTAINER_MEMORY_LIMIT_MB = Number(process.env.CONTAINER_MEMORY_LIMIT_MB) || 512;
const DEFAULT_DAILY_SUBSIDIZED_LLM_MAX_CALLS = Number(process.env.DAILY_SUBSIDIZED_LLM_MAX_CALLS) || 1000;
const DAILY_BUDGET_TTL_SECONDS = 26 * 3600; // 26h para cubrir desfases de zona horaria
const ROLLING_WINDOW_MS = 60 * 1000;

class SystemMetricsCollector {
  /**
   * @param {object} [deps]
   */
  constructor(deps = {}) {
    this.supabase = deps.supabase || defaultSupabase;
    this.redisCache = deps.redisCache || defaultRedis;
    this.logger = deps.logger || defaultLogger;
    this.auraHeartbeatCron = deps.auraHeartbeatCron || null;
    this.memoryLimitMb = Number(deps.memoryLimitMb || process.env.CONTAINER_MEMORY_LIMIT_MB || DEFAULT_CONTAINER_MEMORY_LIMIT_MB);
    this.dailySubsidizedLlmLimit = Number(
      deps.dailySubsidizedLlmLimit ?? process.env.DAILY_SUBSIDIZED_LLM_MAX_CALLS ?? DEFAULT_DAILY_SUBSIDIZED_LLM_MAX_CALLS
    );
    this.memorySampleIntervalMs = deps.memorySampleIntervalMs || DEFAULT_MEMORY_SAMPLE_MS;
    this.queueSampleIntervalMs = deps.queueSampleIntervalMs || DEFAULT_QUEUE_SAMPLE_MS;
    this.nowFn = deps.nowFn || (() => Date.now());
    // Caché en memoria de `getSubsidizedLlmUsage()` (5-10 min) para reducir GETs a Redis.
    this.llmUsageCacheTtlMs = deps.llmUsageCacheTtlMs || 5 * 60 * 1000;
    this._llmUsageCache = null;

    // Event loop delay histogram (nativo Node.js)
    this._eldHistogram = null;
    this._memoryTimer = null;
    this._queueTimer = null;
    this._started = false;

    // Contadores HTTP/SSE en vivo
    this._inFlightRequests = 0;
    this._activeSseStreams = 0;
    this._errors5xxTimestamps = [];
    this._errors429Timestamps = [];

    // Último snapshot combinado
    this._snapshot = {
      sampledAt: null,
      memory: {
        rssBytes: 0,
        rssMb: 0,
        heapUsedMb: 0,
        limitMb: this.memoryLimitMb,
        rssPercent: 0,
      },
      eventLoop: {
        p95Ms: 0,
        meanMs: 0,
        maxMs: 0,
      },
      http: {
        inFlightRequests: 0,
        activeSseStreams: 0,
        errors5xxPerMin: 0,
        errors429PerMin: 0,
      },
      queues: {
        sampledAt: null,
        jobQueue: { pending: 0, deadLetter: 0 },
        ragSyncOutbox: { pending: 0, deadLetter: 0 },
        financialOutbox: { pending: 0, deadLetter: 0 },
        totalDeadLetters: 0,
      },
      dependencies: {
        redis: { connected: false, mode: 'memory_fallback', status: 'memory_fallback' },
        auraHeartbeat: null,
      },
      llmBudget: {
        date: this._todayKeyDate(),
        count: 0,
        limit: this.dailySubsidizedLlmLimit,
        ratio: 0,
        remaining: this.dailySubsidizedLlmLimit,
      },
    };
  }

  _todayKeyDate() {
    return new Date(this.nowFn()).toISOString().slice(0, 10);
  }

  getDailyLlmBudgetKey(dateStr = this._todayKeyDate()) {
    return `guard:llm:daily_subsidized_calls:${dateStr}`;
  }

  _pruneRollingArrays(now = this.nowFn()) {
    const cutoff = now - ROLLING_WINDOW_MS;
    while (this._errors5xxTimestamps.length > 0 && this._errors5xxTimestamps[0] < cutoff) {
      this._errors5xxTimestamps.shift();
    }
    while (this._errors429Timestamps.length > 0 && this._errors429Timestamps[0] < cutoff) {
      this._errors429Timestamps.shift();
    }
  }

  /**
   * Registra un código de respuesta HTTP en la ventana móvil de 60s.
   * @param {number} statusCode
   */
  recordHttpStatus(statusCode) {
    const now = this.nowFn();
    if (statusCode >= 500) {
      this._errors5xxTimestamps.push(now);
    } else if (statusCode === 429) {
      this._errors429Timestamps.push(now);
    }
    this._pruneRollingArrays(now);
  }

  /**
   * Middleware Express ultraliviano (< 0.05 ms) para medir tráfico en vivo,
   * streams SSE activos y tasas de errores 5xx/429.
   */
  createTrafficMiddleware() {
    const self = this;
    return function systemMetricsTrafficMiddleware(req, res, next) {
      self._inFlightRequests += 1;

      const acceptHeader = String(req.headers?.accept || '').toLowerCase();
      const urlPath = String(req.originalUrl || req.url || '');
      let trackedAsSse = acceptHeader.includes('text/event-stream') || urlPath.startsWith('/mcp/rags');
      if (trackedAsSse) {
        self._activeSseStreams += 1;
      }

      let finished = false;
      const finalize = () => {
        if (finished) return;
        finished = true;
        self._inFlightRequests = Math.max(0, self._inFlightRequests - 1);
        if (trackedAsSse) {
          self._activeSseStreams = Math.max(0, self._activeSseStreams - 1);
        }
        if (typeof res.statusCode === 'number') {
          self.recordHttpStatus(res.statusCode);
        }
      };

      res.on('finish', finalize);
      res.on('close', finalize);
      return next();
    };
  }

  /**
   * Muestreo rápido en memoria (CPU < 1 ms): RSS, Event Loop p95 y tráfico HTTP/SSE.
   */
  sampleFastMetrics() {
    const now = this.nowFn();
    this._pruneRollingArrays(now);

    const mem = process.memoryUsage();
    const rssMb = Math.round((mem.rss / (1024 * 1024)) * 100) / 100;
    const heapUsedMb = Math.round((mem.heapUsed / (1024 * 1024)) * 100) / 100;
    const limitMb = Math.max(1, this.memoryLimitMb);
    const rssPercent = Math.round((rssMb / limitMb) * 1000) / 10;

    let p95Ms = 0;
    let meanMs = 0;
    let maxMs = 0;
    if (this._eldHistogram) {
      const rawP95 = this._eldHistogram.percentile(95);
      const rawMean = this._eldHistogram.mean;
      const rawMax = this._eldHistogram.max;
      p95Ms = Number.isFinite(rawP95) ? Math.round((rawP95 / 1e6) * 100) / 100 : 0;
      meanMs = Number.isFinite(rawMean) ? Math.round((rawMean / 1e6) * 100) / 100 : 0;
      maxMs = Number.isFinite(rawMax) ? Math.round((rawMax / 1e6) * 100) / 100 : 0;
      this._eldHistogram.reset();
    }

    this._snapshot.sampledAt = new Date(now).toISOString();
    this._snapshot.memory = {
      rssBytes: mem.rss,
      rssMb,
      heapUsedMb,
      limitMb,
      rssPercent,
    };
    this._snapshot.eventLoop = {
      p95Ms,
      meanMs,
      maxMs,
    };
    this._snapshot.http = {
      inFlightRequests: this._inFlightRequests,
      activeSseStreams: this._activeSseStreams,
      errors5xxPerMin: this._errors5xxTimestamps.length,
      errors429PerMin: this._errors429Timestamps.length,
    };
    this._snapshot.dependencies.redis = this._getRedisStatus();

    const auraCron = this._resolveAuraHeartbeatCron();
    if (auraCron) {
      this._snapshot.dependencies.auraHeartbeat = auraCron.lastStatus || null;
    }

    return this.getSnapshot();
  }

  _resolveAuraHeartbeatCron() {
    if (this.auraHeartbeatCron) return this.auraHeartbeatCron;
    try {
      const { auraHeartbeatCron } = require('../../cron/auraHeartbeatCron');
      return auraHeartbeatCron;
    } catch (_) {
      return null;
    }
  }

  _getRedisStatus() {
    if (!this.redisCache) {
      return { connected: false, mode: 'unavailable', status: 'unavailable' };
    }
    const connected = typeof this.redisCache._isRedisReady === 'function'
      ? this.redisCache._isRedisReady()
      : false;
    const rawStatus = this.redisCache._client?.status || (connected ? 'ready' : 'memory_fallback');
    return {
      connected,
      mode: connected ? 'redis' : 'memory_fallback',
      status: rawStatus,
    };
  }

  /**
   * Ejecuta un conteo liviano `HEAD` sin `SELECT *`.
   * @param {string} table
   * @param {string|string[]} statuses
   * @returns {Promise<number>}
   */
  async _countTableByStatus(table, statuses) {
    try {
      let query = this.supabase
        .from(table)
        .select('id', { count: 'exact', head: true });

      if (Array.isArray(statuses)) {
        query = query.in('status', statuses);
      } else {
        query = query.eq('status', statuses);
      }

      const { count, error } = await query;
      if (error) {
        this.logger.warn({ table, statuses, err: error.message || error }, '[SystemMetricsCollector] Error contando cola');
        return 0;
      }
      return Number(count) || 0;
    } catch (err) {
      this.logger.warn({ table, statuses, err: err.message }, '[SystemMetricsCollector] Excepción contando cola');
      return 0;
    }
  }

  /**
   * Obtiene los 6 conteos de colas en 1 sola llamada: RPC `get_queue_health_counts()`
   * con fallback automático a los 6 `HEAD` count actuales (tests / pre-migración).
   *
   * @returns {Promise<{jobQueue: {pending: number, deadLetter: number}, ragSyncOutbox: {pending: number, deadLetter: number}, financialOutbox: {pending: number, deadLetter: number}}>}
   */
  async _getQueueHealthCounts() {
    if (typeof this.supabase?.rpc === 'function') {
      try {
        const { data, error } = await this.supabase.rpc('get_queue_health_counts', {});
        if (!error && data) {
          const row = Array.isArray(data) ? data[0] : data;
          if (row && typeof row === 'object') {
            const toInt = (v) => Number(v) || 0;
            return {
              jobQueue: {
                pending: toInt(row.job_queue_pending),
                deadLetter: toInt(row.job_queue_dead_letter),
              },
              ragSyncOutbox: {
                pending: toInt(row.rag_sync_outbox_pending),
                deadLetter: toInt(row.rag_sync_outbox_dead_letter),
              },
              financialOutbox: {
                pending: toInt(row.financial_events_outbox_pending),
                deadLetter: toInt(row.financial_events_outbox_dead_letter),
              },
            };
          }
        }
      } catch (err) {
        this.logger.warn(
          { err: err.message },
          '[SystemMetricsCollector] RPC get_queue_health_counts falló; fallback a HEAD counts'
        );
      }
    }

    const [
      jobPending,
      jobDeadLetter,
      ragOutboxPending,
      ragOutboxDeadLetter,
      finOutboxPending,
      finOutboxDeadLetter,
    ] = await Promise.all([
      this._countTableByStatus('job_queue', ['created', 'pending']),
      this._countTableByStatus('job_queue', ['failed', 'dead_letter']),
      this._countTableByStatus('rag_sync_outbox', 'pending'),
      this._countTableByStatus('rag_sync_outbox', 'dead_letter'),
      this._countTableByStatus('financial_events_outbox', 'pending'),
      this._countTableByStatus('financial_events_outbox', 'dead_letter'),
    ]);

    return {
      jobQueue: { pending: jobPending, deadLetter: jobDeadLetter },
      ragSyncOutbox: { pending: ragOutboxPending, deadLetter: ragOutboxDeadLetter },
      financialOutbox: { pending: finOutboxPending, deadLetter: finOutboxDeadLetter },
    };
  }

  /**
   * Muestreo de colas DB, dependencias y presupuesto LLM (cada 60s).
   */
  async sampleQueueAndDependencyMetrics() {
    const [queues, llmBudget] = await Promise.all([
      this._getQueueHealthCounts(),
      this.getSubsidizedLlmUsage(),
    ]);

    const totalDeadLetters = queues.ragSyncOutbox.deadLetter + queues.financialOutbox.deadLetter;

    this._snapshot.queues = {
      sampledAt: new Date(this.nowFn()).toISOString(),
      jobQueue: { ...queues.jobQueue },
      ragSyncOutbox: { ...queues.ragSyncOutbox },
      financialOutbox: { ...queues.financialOutbox },
      totalDeadLetters,
    };
    this._snapshot.dependencies.redis = this._getRedisStatus();

    const auraCron = this._resolveAuraHeartbeatCron();
    if (auraCron) {
      this._snapshot.dependencies.auraHeartbeat = auraCron.lastStatus || null;
    }
    this._snapshot.llmBudget = llmBudget;

    return this.getSnapshot();
  }

  /**
   * Consulta el uso diario actual de llamadas LLM subsidiadas (`DEEPSEEK_API_KEY`).
   */
  async getSubsidizedLlmUsage() {
    const date = this._todayKeyDate();
    const now = this.nowFn();

    // Caché en memoria (5-10 min) para no consultar Redis 1.440 veces/día en reposo.
    if (
      this._llmUsageCache &&
      this._llmUsageCache.date === date &&
      now - this._llmUsageCache.fetchedAtMs < this.llmUsageCacheTtlMs
    ) {
      return { ...this._llmUsageCache.value };
    }

    const key = this.getDailyLlmBudgetKey(date);
    const limit = Math.max(1, Number(process.env.DAILY_SUBSIDIZED_LLM_MAX_CALLS || this.dailySubsidizedLlmLimit) || 1000);

    let count = 0;
    try {
      const raw = await this.redisCache.get(key);
      count = Number(raw) || 0;
    } catch (_) {
      count = 0;
    }

    const ratio = Math.round((count / limit) * 1000) / 1000;
    const value = {
      date,
      key,
      count,
      limit,
      ratio,
      remaining: Math.max(0, limit - count),
    };
    this._llmUsageCache = { date, fetchedAtMs: now, value };
    return { ...value };
  }

  /**
   * Incrementa atómicamente el contador diario de llamadas subsidiadas en Redis (TTL 26h).
   * Retorna si la llamada está permitida y si cruzó el umbral de alerta (80% o 100%).
   */
  async consumeSubsidizedLlmCall() {
    const date = this._todayKeyDate();
    const key = this.getDailyLlmBudgetKey(date);
    const limit = Math.max(1, Number(process.env.DAILY_SUBSIDIZED_LLM_MAX_CALLS || this.dailySubsidizedLlmLimit) || 1000);

    let count = 0;
    try {
      count = await this.redisCache.incrementWindow(key, DAILY_BUDGET_TTL_SECONDS);
    } catch (err) {
      this.logger.warn({ err: err.message }, '[SystemMetricsCollector] Falló incremento de presupuesto LLM; fail-open');
      return {
        allowed: true,
        date,
        key,
        count: 0,
        limit,
        ratio: 0,
        remaining: limit,
        thresholdCrossed: null,
      };
    }

    const ratio = Math.round((count / limit) * 1000) / 1000;
    const allowed = count <= limit;
    const warnAt = Math.ceil(limit * 0.8);
    let thresholdCrossed = null;
    if (count >= limit) {
      thresholdCrossed = '100%';
    } else if (count === warnAt) {
      thresholdCrossed = '80%';
    }

    const budgetValue = {
      date,
      key,
      count,
      limit,
      ratio,
      remaining: Math.max(0, limit - count),
    };
    this._snapshot.llmBudget = budgetValue;
    // Mantener coherente la caché de `getSubsidizedLlmUsage()` (el enforcement real sigue en Redis).
    this._llmUsageCache = { date, fetchedAtMs: this.nowFn(), value: budgetValue };

    return {
      allowed,
      date,
      key,
      count,
      limit,
      ratio,
      remaining: Math.max(0, limit - count),
      thresholdCrossed,
    };
  }

  /**
   * Devuelve una copia inmutable del último snapshot de métricas.
   */
  getSnapshot() {
    return {
      sampledAt: this._snapshot.sampledAt,
      memory: { ...this._snapshot.memory },
      eventLoop: { ...this._snapshot.eventLoop },
      http: { ...this._snapshot.http },
      queues: {
        sampledAt: this._snapshot.queues.sampledAt,
        jobQueue: { ...this._snapshot.queues.jobQueue },
        ragSyncOutbox: { ...this._snapshot.queues.ragSyncOutbox },
        financialOutbox: { ...this._snapshot.queues.financialOutbox },
        totalDeadLetters: this._snapshot.queues.totalDeadLetters,
      },
      dependencies: {
        redis: { ...this._snapshot.dependencies.redis },
        auraHeartbeat: this._snapshot.dependencies.auraHeartbeat
          ? { ...this._snapshot.dependencies.auraHeartbeat }
          : null,
      },
      llmBudget: { ...this._snapshot.llmBudget },
    };
  }

  /**
   * Inicia los sensores internos (15s en memoria, 60s para colas DB).
   * @param {{ onFastSample?: Function, onQueueSample?: Function }} [hooks]
   */
  start(hooks = {}) {
    if (this._started) return;
    this._started = true;

    try {
      this._eldHistogram = monitorEventLoopDelay({ resolution: 20 });
      this._eldHistogram.enable();
    } catch (_) {
      this._eldHistogram = null;
    }

    // Muestreo inicial en memoria
    const initialSnap = this.sampleFastMetrics();
    if (typeof hooks.onFastSample === 'function') {
      hooks.onFastSample(initialSnap);
    }

    this._memoryTimer = setInterval(() => {
      const snap = this.sampleFastMetrics();
      if (typeof hooks.onFastSample === 'function') {
        hooks.onFastSample(snap);
      }
    }, this.memorySampleIntervalMs);
    if (typeof this._memoryTimer.unref === 'function') this._memoryTimer.unref();

    this._queueTimer = setInterval(() => {
      this.sampleQueueAndDependencyMetrics()
        .then((snap) => {
          if (typeof hooks.onQueueSample === 'function') {
            hooks.onQueueSample(snap);
          }
        })
        .catch((err) => {
          this.logger.warn({ err: err.message }, '[SystemMetricsCollector] Error en ciclo de muestreo de colas');
        });
    }, this.queueSampleIntervalMs);
    if (typeof this._queueTimer.unref === 'function') this._queueTimer.unref();
  }

  /**
   * Detiene limpiamente todos los timers y el histograma de Event Loop (seguro para Jest).
   */
  stop() {
    this._started = false;
    if (this._memoryTimer) {
      clearInterval(this._memoryTimer);
      this._memoryTimer = null;
    }
    if (this._queueTimer) {
      clearInterval(this._queueTimer);
      this._queueTimer = null;
    }
    if (this._eldHistogram) {
      try {
        this._eldHistogram.disable();
      } catch (_) {
        // ignore
      }
      this._eldHistogram = null;
    }
  }
}

const systemMetricsCollector = new SystemMetricsCollector();

module.exports = {
  SystemMetricsCollector,
  systemMetricsCollector,
  DEFAULT_CONTAINER_MEMORY_LIMIT_MB,
  DEFAULT_DAILY_SUBSIDIZED_LLM_MAX_CALLS,
  DAILY_BUDGET_TTL_SECONDS,
};
