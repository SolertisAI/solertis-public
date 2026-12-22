'use strict';

/**
 * @file AdaptivePollScheduler.js
 * @description Scheduler reutilizable de polling con backoff exponencial acotado
 *   (`minIntervalMs` → `maxIntervalMs`), drenaje inmediato cuando hubo trabajo
 *   (`hadWork === true`), `wake()` seguro (no-op si `!started || paused`) y
 *   `stop()` determinístico sin *open handles*.
 *
 * Patrón Strategy/Scheduler (GoF) compartido por `JobQueueService`,
 * `RagSyncOutboxWorker` y `FinancialOutboxWorker` para eliminar el polling
 * agresivo en reposo contra Supabase (ver plan-reduccion-trafico-reposo-supabase).
 */

class AdaptivePollScheduler {
  /**
   * @param {object} [options]
   * @param {number} [options.minIntervalMs=1000] - Cadencia en actividad.
   * @param {number} [options.maxIntervalMs=15000] - Cadencia máxima en reposo.
   * @param {Function} [options.nowFn] - Reloj inyectable (tests con tiempo simulado).
   */
  constructor(options = {}) {
    this.minIntervalMs = options.minIntervalMs ?? 1000;
    this.maxIntervalMs = options.maxIntervalMs ?? 15000;
    this.nowFn = options.nowFn || (() => Date.now());

    /** @type {ReturnType<typeof setTimeout>|null} */
    this._timer = null;
    /** @type {Function|null} */
    this._task = null;
    this._started = false;
    this._paused = false;
    this._processing = false;
    this._pendingWake = false;
    this._nextDeadlineMs = 0;
    this._currentIntervalMs = this.minIntervalMs;
  }

  /** @returns {boolean} */
  get isStarted() {
    return this._started;
  }

  /** @returns {boolean} */
  get isPaused() {
    return this._paused;
  }

  /** @returns {boolean} */
  get isProcessing() {
    return this._processing;
  }

  /**
   * Inicia el ciclo de polling.
   *
   * @param {() => Promise<boolean>} task - Debe resolver `true` si hubo trabajo
   *   (drena de inmediato) o `false` si no (activa backoff exponencial).
   */
  start(task) {
    if (this._started) return;
    if (typeof task !== 'function') {
      throw new TypeError('AdaptivePollScheduler.start() requiere una función task');
    }
    this._started = true;
    this._paused = false;
    this._task = task;
    this._currentIntervalMs = this.minIntervalMs;
    this._nextDeadlineMs = 0;
    this._schedule(this.minIntervalMs);
  }

  /** Pausa el ciclo sin perder el estado (trabajos pendientes quedan en BD). */
  pause() {
    if (!this._started) return;
    this._paused = true;
    this._pendingWake = false;
    this._clearTimer();
  }

  /** Reanuda el ciclo con drenaje inmediato y backoff reseteado. */
  resume() {
    if (!this._started) return;
    this._paused = false;
    this._currentIntervalMs = this.minIntervalMs;
    this._nextDeadlineMs = 0;
    this._schedule(0);
  }

  /**
   * Despierta el ciclo de forma segura:
   *   - no-op estricto si `!started || paused`;
   *   - si está procesando, marca `_pendingWake` para que el `finally`
   *     reprograme a `0 ms` inmediato sin perder la señal;
   *   - en caso contrario, reprograma a `0 ms`.
   */
  wake() {
    if (!this._started || this._paused) return;
    this._nextDeadlineMs = 0;
    if (this._processing) {
      this._pendingWake = true;
      return;
    }
    this._schedule(0);
  }

  /**
   * Establece un deadline absoluto (epoch ms) antes del cual no se debe
   * despertar (p. ej. `next_retry_at` de un job). `0` lo limpia.
   *
   * @param {number} timestampMs
   */
  setNextDeadline(timestampMs) {
    const value = Number(timestampMs);
    this._nextDeadlineMs = Number.isFinite(value) && value > 0 ? value : 0;
  }

  _clearTimer() {
    if (this._timer) {
      clearTimeout(this._timer);
      this._timer = null;
    }
  }

  _schedule(delayMs, { applyDeadline = false } = {}) {
    this._clearTimer();
    let delay = Math.max(0, Number(delayMs) || 0);

    // En reposo (applyDeadline=true), acotar el backoff al deadline más próximo
    // (p. ej. `next_retry_at` en 5 s) sin frenar el drenaje inmediato (0 ms) de otros jobs.
    if (applyDeadline && this._nextDeadlineMs > 0) {
      const remaining = this._nextDeadlineMs - this.nowFn();
      if (remaining > 0) {
        delay = Math.min(delay, Math.max(100, remaining));
      } else {
        this._nextDeadlineMs = 0;
      }
    }

    this._timer = setTimeout(() => this._run(), delay);
    if (typeof this._timer.unref === 'function') {
      this._timer.unref();
    }
  }

  async _run() {
    if (!this._started || this._paused || this._processing) return;

    this._processing = true;
    this._pendingWake = false;
    let hadWork = false;

    try {
      hadWork = (await this._task()) === true;
    } catch (_err) {
      // La tarea gestiona sus propios errores; el scheduler no debe reventar
      // ni perder el ciclo de re-agendado.
      hadWork = false;
    } finally {
      this._processing = false;

      if (!this._started || this._paused) return;

      if (this._pendingWake) {
        this._pendingWake = false;
        this._currentIntervalMs = this.minIntervalMs;
        this._schedule(0);
        return;
      }

      if (hadWork) {
        // Drenar la ráfaga de inmediato hasta recibir `null`.
        this._currentIntervalMs = this.minIntervalMs;
        this._schedule(0);
        return;
      }

      // Backoff exponencial acotado en reposo (respetando `_nextDeadlineMs` como techo).
      this._currentIntervalMs = Math.min(this._currentIntervalMs * 2, this.maxIntervalMs);
      this._schedule(this._currentIntervalMs, { applyDeadline: true });
    }
  }

  /** Detiene el ciclo de forma determinística (sin timers remanentes). */
  stop() {
    this._started = false;
    this._paused = false;
    this._pendingWake = false;
    this._nextDeadlineMs = 0;
    this._currentIntervalMs = this.minIntervalMs;
    this._clearTimer();
    this._task = null;
  }
}

module.exports = { AdaptivePollScheduler };
