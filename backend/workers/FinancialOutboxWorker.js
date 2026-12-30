'use strict';

/**
 * @file FinancialOutboxWorker.js
 * @description Worker relé del Transactional Outbox `financial_events_outbox`.
 *
 * Responsabilidades:
 *   - Reclamar lotes atómicamente vía RPC `claim_outbox_event_atomic` (`FOR UPDATE SKIP LOCKED`).
 *   - Aplicar deltas incrementales sobre `kpi_monthly_projections` vía RPC `atomic_apply_kpi_delta`
 *     (que además marca el evento de outbox como `completed` en la misma transacción).
 *   - Reintentar errores transitorios con backoff exponencial (`next_retry_at = now + 2^attempts * baseDelay`).
 *   - Transicionar a `status = 'dead_letter'` cuando `attempts >= max_attempts`.
 *   - Purgar eventos `completed` con antigüedad mayor a 30 días (`purgeCompleted`).
 *
 * Referencias:
 *   - D_Componentes_Global_Refactorizado.md (§2–§5)
 *   - D_Entidad_Relacion_Refactorizado.md (§3.3)
 *   - supabase/migrations/20261122_phase1c_expand_rpcs.sql (`atomic_apply_kpi_delta`)
 */

const defaultSupabase = require('../lib/supabase');
const defaultLogger = require('../lib/logger');
const { AdaptivePollScheduler } = require('../lib/AdaptivePollScheduler');

const OUTBOX_TABLE = 'financial_events_outbox';
const DEFAULT_POLL_INTERVAL_MS = 5000;
const DEFAULT_MAX_POLL_INTERVAL_MS = 30000;
const DEFAULT_LOCK_SECONDS = 120;
const DEFAULT_BATCH_SIZE = 10;
const DEFAULT_BASE_DELAY_MS = 5000;
const DEFAULT_MAX_DELAY_MS = 3600000; // 1 hora

/**
 * Normaliza una fecha al primer día del mes (`YYYY-MM-01`) requerido por `p_period_month date`.
 *
 * @param {string|Date|undefined} value
 * @returns {string}
 */
function toPeriodMonthDate(value) {
  const date = value ? new Date(value) : new Date();
  const safeDate = Number.isNaN(date.getTime()) ? new Date() : date;
  const year = safeDate.getUTCFullYear();
  const month = String(safeDate.getUTCMonth() + 1).padStart(2, '0');
  return `${year}-${month}-01`;
}

/**
 * Convierte un valor numérico a entero seguro para parámetros BIGINT (`*_cents`).
 *
 * @param {*} value
 * @param {number} [fallback=0]
 * @returns {number}
 */
function toSafeInt(value, fallback = 0) {
  if (value === undefined || value === null || value === '') return fallback;
  const num = Number(value);
  return Number.isFinite(num) ? Math.round(num) : fallback;
}

class FinancialOutboxWorker {
  /**
   * @param {object} [options]
   * @param {object} [options.supabaseClient]
   * @param {object} [options.logger]
   * @param {number} [options.pollIntervalMs=5000]
   * @param {number} [options.lockSeconds=120]
   * @param {number} [options.batchSize=10]
   * @param {number} [options.baseDelayMs=5000]
   * @param {number} [options.maxDelayMs=3600000]
   */
  constructor(options = {}) {
    this.supabase = options.supabaseClient || defaultSupabase;
    this.logger = options.logger || defaultLogger;

    this.pollIntervalMs = options.pollIntervalMs ?? DEFAULT_POLL_INTERVAL_MS;
    this.maxPollIntervalMs = Math.max(
      options.maxPollIntervalMs ?? DEFAULT_MAX_POLL_INTERVAL_MS,
      this.pollIntervalMs
    );
    this.lockSeconds = options.lockSeconds ?? DEFAULT_LOCK_SECONDS;
    this.batchSize = options.batchSize ?? DEFAULT_BATCH_SIZE;
    this.baseDelayMs = options.baseDelayMs ?? DEFAULT_BASE_DELAY_MS;
    this.maxDelayMs = options.maxDelayMs ?? DEFAULT_MAX_DELAY_MS;

    this._scheduler = new AdaptivePollScheduler({
      minIntervalMs: this.pollIntervalMs,
      maxIntervalMs: this.maxPollIntervalMs,
    });
    this._started = false;
    this._isProcessing = false;
    this._inFlightPromise = null;
  }

  /**
   * Getter de compatibilidad para tests: refleja el timer del scheduler subyacente.
   */
  get _timer() {
    return this._scheduler ? this._scheduler._timer : null;
  }

  /**
   * Inicia el polling periódico (nunca se auto-inicia al hacer require).
   */
  start() {
    if (this._started) return;
    this._started = true;
    this._scheduler.start(async () => {
      const stats = await this.processBatch();
      return stats.claimed >= this.batchSize;
    });
    this.logger.info(
      { pollIntervalMs: this.pollIntervalMs, maxPollIntervalMs: this.maxPollIntervalMs, batchSize: this.batchSize },
      '[FinancialOutboxWorker] Iniciado'
    );
  }

  /**
   * Wake-on-enqueue: despierta el poll local inmediatamente (no-op si no está iniciado).
   */
  wake() {
    if (!this._started) return;
    this._scheduler.wake();
  }

  /**
   * Detiene el polling de forma limpia.
   */
  stop() {
    this._scheduler.stop();
    this._started = false;
    this.logger.info('[FinancialOutboxWorker] Detenido');
  }

  /**
   * Detiene nuevos claims/polls y espera a que el lote en curso finalice o venza `timeoutMs`.
   * @param {number} [timeoutMs=10000]
   * @returns {Promise<{ drained: boolean, timedOut: boolean }>}
   */
  async drain(timeoutMs = 10000) {
    this.stop();
    if (!this._inFlightPromise && !this._isProcessing) {
      return { drained: true, timedOut: false };
    }

    const inFlight = this._inFlightPromise;
    let timer = null;
    let timedOut = false;

    try {
      if (inFlight) {
        const timeoutPromise = new Promise((resolve) => {
          timer = setTimeout(() => {
            timedOut = true;
            resolve();
          }, timeoutMs);
          if (typeof timer.unref === 'function') timer.unref();
        });
        await Promise.race([inFlight, timeoutPromise]);
      } else {
        const deadline = Date.now() + timeoutMs;
        while (this._isProcessing && Date.now() < deadline) {
          await new Promise((resolve) => {
            timer = setTimeout(resolve, 25);
            if (typeof timer.unref === 'function') timer.unref();
          });
        }
        timedOut = this._isProcessing;
      }

      if (timedOut) {
        this.logger.warn({ timeoutMs }, '[FinancialOutboxWorker] drain() alcanzó timeout con lote aún en vuelo');
      } else {
        this.logger.info('[FinancialOutboxWorker] drain() completado limpiamente');
      }

      return { drained: !timedOut, timedOut };
    } finally {
      if (timer) {
        clearTimeout(timer);
        timer = null;
      }
    }
  }

  /**
   * Reclama y procesa un lote de eventos pendientes de `financial_events_outbox`.
   *
   * @returns {Promise<{ claimed: number, completed: number, retried: number, deadLettered: number }>}
   */
  async processBatch() {
    if (this._isProcessing) {
      return { claimed: 0, completed: 0, retried: 0, deadLettered: 0 };
    }

    this._isProcessing = true;
    let resolveInFlight;
    this._inFlightPromise = new Promise((resolve) => {
      resolveInFlight = resolve;
    });
    const stats = { claimed: 0, completed: 0, retried: 0, deadLettered: 0 };

    try {
      const { data: events, error: claimError } = await this.supabase.rpc(
        'claim_outbox_event_atomic',
        {
          p_table_name: OUTBOX_TABLE,
          p_lock_seconds: this.lockSeconds,
          p_batch_size: this.batchSize,
        }
      );

      if (claimError) {
        this.logger.error(
          { err: claimError },
          '[FinancialOutboxWorker] Fallo al reclamar eventos vía claim_outbox_event_atomic'
        );
        throw claimError;
      }

      const batch = Array.isArray(events) ? events : [];
      stats.claimed = batch.length;

      for (const event of batch) {
        const outcome = await this._processSingleEvent(event);
        if (outcome === 'completed') stats.completed += 1;
        else if (outcome === 'dead_letter') stats.deadLettered += 1;
        else stats.retried += 1;
      }

      return stats;
    } finally {
      this._isProcessing = false;
      resolveInFlight();
      this._inFlightPromise = null;
    }
  }

  /**
   * Construye los parámetros exactos para `atomic_apply_kpi_delta`
   * (firma verificada en `20261122_phase1c_expand_rpcs.sql`).
   *
   * @param {object} event
   * @returns {object}
   */
  _buildKpiDeltaParams(event) {
    const payload = event.payload || {};
    const metricKey =
      payload.metric_key ||
      payload.metricKey ||
      String(event.event_type || 'financial_event').toLowerCase();

    const dimension =
      payload.dimension ||
      payload.rag_id ||
      'global';

    const gmvDelta = toSafeInt(
      payload.gmv_delta_cents ??
      payload.gmvDeltaCents ??
      payload.amount_cents ??
      payload.amountCents ??
      payload.total_distributed_cents,
      0
    );

    const platformFeeDelta = toSafeInt(
      payload.platform_fee_delta_cents ??
      payload.platformFeeDeltaCents ??
      payload.platform_fee_cents,
      0
    );

    const creatorEarningsDelta = toSafeInt(
      payload.creator_earnings_delta_cents ??
      payload.creatorEarningsDeltaCents ??
      payload.creator_earnings_cents,
      0
    );

    const operationalCostDelta = toSafeInt(
      payload.operational_cost_delta_cents ??
      payload.operationalCostDeltaCents ??
      payload.operational_cost_cents,
      0
    );

    const eventCountDelta = toSafeInt(
      payload.event_count_delta ?? payload.eventCountDelta,
      1
    );

    return {
      p_period_month: toPeriodMonthDate(payload.period_month || payload.periodMonth || event.created_at),
      p_metric_key: String(metricKey),
      p_dimension: String(dimension),
      p_gmv_delta_cents: gmvDelta,
      p_platform_fee_delta_cents: platformFeeDelta,
      p_creator_earnings_delta_cents: creatorEarningsDelta,
      p_operational_cost_delta_cents: operationalCostDelta,
      p_event_count_delta: eventCountDelta,
      p_outbox_event_id: event.id,
    };
  }

  /**
   * Procesa un evento reclamado ejecutando `atomic_apply_kpi_delta`.
   *
   * @param {object} event
   * @returns {Promise<'completed'|'failed'|'dead_letter'>}
   */
  async _processSingleEvent(event) {
    try {
      const rpcParams = this._buildKpiDeltaParams(event);
      const { error: rpcError } = await this.supabase.rpc('atomic_apply_kpi_delta', rpcParams);

      if (rpcError) {
        throw rpcError;
      }

      return 'completed';
    } catch (err) {
      return await this._handleEventFailure(event, err);
    }
  }

  /**
   * Gestiona fallo de evento: backoff exponencial o transición a `dead_letter`.
   *
   * @param {object} event
   * @param {Error} err
   * @returns {Promise<'failed'|'dead_letter'>}
   */
  async _handleEventFailure(event, err) {
    const attempts = Number(event.attempts || 1);
    const maxAttempts = Number(event.max_attempts || 5);
    const errMsg = String(err?.message || err || 'Unknown error').slice(0, 1000);
    const nowIso = new Date().toISOString();

    if (attempts >= maxAttempts) {
      const { error: dlqErr } = await this.supabase
        .from(OUTBOX_TABLE)
        .update({
          status: 'dead_letter',
          locked_until: null,
          next_retry_at: null,
          last_error: errMsg,
          updated_at: nowIso,
        })
        .eq('id', event.id);

      if (dlqErr) {
        this.logger.error(
          { err: dlqErr, eventId: event.id },
          '[FinancialOutboxWorker] Error moviendo evento a dead_letter'
        );
      }

      this.logger.error(
        { eventId: event.id, eventType: event.event_type, attempts, maxAttempts, lastError: errMsg },
        '[FinancialOutboxWorker] Evento financiero movido a dead_letter (alerta operativa)'
      );
      return 'dead_letter';
    }

    const delayMs = Math.min(Math.pow(2, attempts) * this.baseDelayMs, this.maxDelayMs);
    const nextRetryAt = new Date(Date.now() + delayMs).toISOString();

    const { error: retryErr } = await this.supabase
      .from(OUTBOX_TABLE)
      .update({
        status: 'failed',
        locked_until: null,
        next_retry_at: nextRetryAt,
        last_error: errMsg,
        updated_at: nowIso,
      })
      .eq('id', event.id);

    if (retryErr) {
      this.logger.error(
        { err: retryErr, eventId: event.id },
        '[FinancialOutboxWorker] Error programando reintento en financial_events_outbox'
      );
    }

    this.logger.warn(
      { eventId: event.id, eventType: event.event_type, attempts, maxAttempts, nextRetryAt, lastError: errMsg },
      '[FinancialOutboxWorker] Fallo transitorio; programado reintento con backoff exponencial'
    );
    return 'failed';
  }

  /**
   * Purga eventos `completed` más antiguos que `olderThanDays` días.
   *
   * @param {number} [olderThanDays=30]
   * @returns {Promise<number>} cantidad de filas eliminadas
   */
  async purgeCompleted(olderThanDays = 30) {
    const cutoffIso = new Date(Date.now() - olderThanDays * 24 * 3600 * 1000).toISOString();
    const { data, error } = await this.supabase
      .from(OUTBOX_TABLE)
      .delete()
      .eq('status', 'completed')
      .lt('processed_at', cutoffIso)
      .select('id');

    if (error) {
      this.logger.error(
        { err: error, olderThanDays, cutoffIso },
        '[FinancialOutboxWorker] Error purgando eventos completados'
      );
      throw error;
    }

    const purgedCount = Array.isArray(data) ? data.length : 0;
    this.logger.info(
      { purgedCount, olderThanDays },
      '[FinancialOutboxWorker] Purga de eventos completados finalizada'
    );
    return purgedCount;
  }
}

const financialOutboxWorker = new FinancialOutboxWorker();

module.exports = {
  FinancialOutboxWorker,
  financialOutboxWorker,
};
