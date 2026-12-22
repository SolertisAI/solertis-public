'use strict';

/**
 * @file SystemHealthGovernor.js
 * @description Máquina de Estados Autónoma con Histéresis (Patrón GoF State + Subject Observer)
 *   para autoprotección de costo $0 ante picos de carga o riesgo de OOMKilled.
 *
 * Estados operativos:
 *   - `NORMAL`:   RSS < 72%, Event Loop p95 < 120 ms, 5xx/min < 5.
 *   - `ELEVATED`: RSS 72%–84% O Event Loop p95 > 150 ms O job_queue.pending > 20.
 *                 Acciones: caché contexto 120s -> 1200s, rate-limit 20/120 -> 10/60,
 *                 pospone crons no urgentes (ContinuousLearningCron, AnalyticsAggregator).
 *   - `CRITICAL`: RSS >= 85% O Event Loop p95 > 350 ms O 5xx/min >= 15.
 *                 Acciones: JobQueueService.pause(), CommunityQuotaAndHardCapGuard
 *                 setRuntimeEmergencyFreeze(true) (503 Waitlist solo en escrituras/ingestas,
 *                 lecturas/chats 100% activos), caché contexto -> 3600s, maxPerIp anónimo -> 6/min,
 *                 limpieza de cachés locales + global.gc() si existe.
 *
 * Histéresis de recuperación:
 *   - Requiere 5 minutos continuos (300.000 ms) por debajo del umbral inferior antes
 *     de descender de nivel, evitando efecto ping-pong.
 */

const defaultLogger = require('../../lib/logger');
const { systemMetricsCollector: defaultCollector } = require('./SystemMetricsCollector');

const STATE_NAMES = Object.freeze({
  NORMAL: 'NORMAL',
  ELEVATED: 'ELEVATED',
  CRITICAL: 'CRITICAL',
});

const DEFAULT_RECOVERY_HYSTERESIS_MS = 5 * 60 * 1000; // 5 minutos continuos
const MAX_DECISION_HISTORY = 50;

/**
 * Evalúa si las métricas disparan el estado CRITICAL.
 */
function isCriticalMetrics(snapshot) {
  const rssPercent = Number(snapshot?.memory?.rssPercent || 0);
  const p95Ms = Number(snapshot?.eventLoop?.p95Ms || 0);
  const errors5xx = Number(snapshot?.http?.errors5xxPerMin || 0);
  const reasons = [];

  if (rssPercent >= 85) reasons.push(`RSS=${rssPercent}% (>=85%)`);
  if (p95Ms > 350) reasons.push(`EventLoop p95=${p95Ms}ms (>350ms)`);
  if (errors5xx >= 15) reasons.push(`5xx/min=${errors5xx} (>=15)`);

  return { triggered: reasons.length > 0, reasons };
}

/**
 * Evalúa si las métricas disparan el estado ELEVATED.
 */
function isElevatedMetrics(snapshot) {
  const rssPercent = Number(snapshot?.memory?.rssPercent || 0);
  const p95Ms = Number(snapshot?.eventLoop?.p95Ms || 0);
  const jobPending = Number(snapshot?.queues?.jobQueue?.pending || 0);
  const reasons = [];

  if (rssPercent >= 72 && rssPercent < 85) reasons.push(`RSS=${rssPercent}% (72%-84%)`);
  if (p95Ms > 150) reasons.push(`EventLoop p95=${p95Ms}ms (>150ms)`);
  if (jobPending > 20) reasons.push(`job_queue.pending=${jobPending} (>20)`);

  return { triggered: reasons.length > 0, reasons };
}

/**
 * Evalúa si todas las métricas están limpiamente dentro de la zona NORMAL.
 */
function isNormalMetrics(snapshot) {
  const rssPercent = Number(snapshot?.memory?.rssPercent || 0);
  const p95Ms = Number(snapshot?.eventLoop?.p95Ms || 0);
  const errors5xx = Number(snapshot?.http?.errors5xxPerMin || 0);
  const jobPending = Number(snapshot?.queues?.jobQueue?.pending || 0);

  return rssPercent < 72 && p95Ms < 120 && errors5xx < 5 && jobPending <= 20;
}

// ── Patrón GoF State ──────────────────────────────────────────────────────────

class HealthState {
  constructor(name) {
    this.name = name;
  }

  getPolicy() {
    throw new Error('getPolicy() debe implementarse en la subclase de estado.');
  }

  /**
   * Aplica las acciones autónomas ($0) al entrar en este estado.
   * @param {SystemHealthGovernor} _governor
   * @returns {string[]} Lista legible de acciones ejecutadas
   */
  onEnter(_governor) {
    return [];
  }

  /**
   * Evalúa el siguiente estado según métricas e histéresis.
   * @param {object} _snapshot
   * @param {SystemHealthGovernor} _governor
   * @param {number} _nowMs
   * @returns {{ nextState: string|null, reason: string|null }}
   */
  evaluateNextState(_snapshot, _governor, _nowMs) {
    return { nextState: null, reason: null };
  }
}

class NormalState extends HealthState {
  constructor() {
    super(STATE_NAMES.NORMAL);
  }

  getPolicy() {
    return {
      contextCacheTtlSec: 120,
      maxPerIp: 20,
      maxPerRag: 120,
      anonMaxPerIp: null,
      pauseJobQueue: false,
      emergencyFreeze: false,
      deferNonUrgentCrons: false,
    };
  }

  onEnter(governor) {
    const actions = [];
    const policy = this.getPolicy();

    governor._applyProtectionPolicy(policy);
    actions.push('Caché de contexto restaurado a 120s y rate-limit estándar (20/min IP, 120/min RAG)');

    if (governor._resumeJobQueue()) {
      actions.push('JobQueueService reanudado');
    }
    if (governor._setEmergencyFreeze(false, null)) {
      actions.push('Waitlist de emergencia desactivada (ingestas gratuitas habilitadas)');
    }
    return actions;
  }

  evaluateNextState(snapshot, governor, _nowMs) {
    governor._recoverySinceMs = null;

    const crit = isCriticalMetrics(snapshot);
    if (crit.triggered) {
      return { nextState: STATE_NAMES.CRITICAL, reason: crit.reasons.join(', ') };
    }

    const elev = isElevatedMetrics(snapshot);
    if (elev.triggered) {
      return { nextState: STATE_NAMES.ELEVATED, reason: elev.reasons.join(', ') };
    }

    return { nextState: null, reason: null };
  }
}

class ElevatedState extends HealthState {
  constructor() {
    super(STATE_NAMES.ELEVATED);
  }

  getPolicy() {
    return {
      contextCacheTtlSec: 1200, // 20 minutos
      maxPerIp: 10,
      maxPerRag: 60,
      anonMaxPerIp: null,
      pauseJobQueue: false,
      emergencyFreeze: false,
      deferNonUrgentCrons: true,
    };
  }

  onEnter(governor, ctx = {}) {
    const actions = [];
    const policy = this.getPolicy();

    governor._applyProtectionPolicy(policy);
    actions.push('Modo ahorro: caché de contexto extendido a 1200s (20m) y rate-limit ajustado a 10/min IP, 60/min RAG');
    actions.push('Crons no urgentes (ContinuousLearningCron, AnalyticsAggregator) pospuestos');

    if (governor._resumeJobQueue()) {
      actions.push('JobQueueService reanudado');
    }
    if (governor._setEmergencyFreeze(false, null)) {
      actions.push('Waitlist de emergencia desactivada');
    }

    const isMemoryAscent =
      ctx.fromState === STATE_NAMES.NORMAL &&
      (Number(ctx.snapshot?.memory?.rssPercent || 0) >= 72 || /RSS=/i.test(String(ctx.reason || '')));
    if (isMemoryAscent) {
      const freed = governor._runMemoryReliefHooks();
      if (freed.length > 0) {
        actions.push(`Liberación preventiva de memoria ejecutada (${freed.join(', ')})`);
      }
    }
    return actions;
  }

  evaluateNextState(snapshot, governor, nowMs) {
    const crit = isCriticalMetrics(snapshot);
    if (crit.triggered) {
      governor._recoverySinceMs = null;
      return { nextState: STATE_NAMES.CRITICAL, reason: crit.reasons.join(', ') };
    }

    if (isNormalMetrics(snapshot)) {
      if (governor._recoverySinceMs === null) {
        governor._recoverySinceMs = nowMs;
        return { nextState: null, reason: null };
      }
      if (nowMs - governor._recoverySinceMs >= governor.recoveryHysteresisMs) {
        governor._recoverySinceMs = null;
        return {
          nextState: STATE_NAMES.NORMAL,
          reason: `Métricas estables por debajo de umbrales durante ${Math.round(governor.recoveryHysteresisMs / 60000)} min continuos`,
        };
      }
      return { nextState: null, reason: null };
    }

    // Sigue en zona ELEVATED -> reiniciar temporizador de recuperación
    governor._recoverySinceMs = null;
    return { nextState: null, reason: null };
  }
}

class CriticalState extends HealthState {
  constructor() {
    super(STATE_NAMES.CRITICAL);
  }

  getPolicy() {
    return {
      contextCacheTtlSec: 3600, // 1 hora
      maxPerIp: 10,
      maxPerRag: 60,
      anonMaxPerIp: 6,
      pauseJobQueue: true,
      emergencyFreeze: true,
      deferNonUrgentCrons: true,
    };
  }

  onEnter(governor) {
    const actions = [];
    const policy = this.getPolicy();

    if (governor._pauseJobQueue()) {
      actions.push('JobQueueService pausado en caliente (jobs seguros en PostgreSQL)');
    }
    if (governor._setEmergencyFreeze(true, 'Autoprotección CRITICAL por alta presión de recursos')) {
      actions.push('Waitlist temporal activada (503 en nuevas ingestas gratuitas; lecturas/chats 100% activos)');
    }

    governor._applyProtectionPolicy(policy);
    actions.push('Escudo máximo: caché de contexto 3600s (1h) y rate-limit anónimo 6/min IP');

    const freed = governor._runMemoryReliefHooks();
    if (freed.length > 0) {
      actions.push(`Liberación de memoria ejecutada (${freed.join(', ')})`);
    }
    return actions;
  }

  evaluateNextState(snapshot, governor, nowMs) {
    const crit = isCriticalMetrics(snapshot);
    if (crit.triggered) {
      governor._recoverySinceMs = null;
      return { nextState: null, reason: null };
    }

    // Por debajo de umbrales CRITICAL -> contar histéresis de recuperación
    if (governor._recoverySinceMs === null) {
      governor._recoverySinceMs = nowMs;
      return { nextState: null, reason: null };
    }

    if (nowMs - governor._recoverySinceMs >= governor.recoveryHysteresisMs) {
      governor._recoverySinceMs = null;
      if (isNormalMetrics(snapshot)) {
        return {
          nextState: STATE_NAMES.NORMAL,
          reason: `Recuperación estable a NORMAL tras ${Math.round(governor.recoveryHysteresisMs / 60000)} min continuos bajo umbrales`,
        };
      }
      return {
        nextState: STATE_NAMES.ELEVATED,
        reason: `Descenso gradual CRITICAL -> ELEVATED tras ${Math.round(governor.recoveryHysteresisMs / 60000)} min continuos fuera de zona crítica`,
      };
    }

    return { nextState: null, reason: null };
  }
}

// ── Contexto de la Máquina de Estados + Subject Observer ──────────────────────

class SystemHealthGovernor {
  /**
   * @param {object} [deps]
   */
  constructor(deps = {}) {
    this.collector = deps.collector || defaultCollector;
    this.logger = deps.logger || defaultLogger;
    this.jobQueueService = deps.jobQueueService || null;
    this.communityQuotaGuard = deps.communityQuotaGuard || null;
    this.ragTenantProtection = deps.ragTenantProtection || null;
    this.memoryCleanupHooks = Array.isArray(deps.memoryCleanupHooks) ? [...deps.memoryCleanupHooks] : [];
    this.recoveryHysteresisMs = Number(deps.recoveryHysteresisMs ?? DEFAULT_RECOVERY_HYSTERESIS_MS);
    this.nowFn = deps.nowFn || (() => Date.now());

    this._states = {
      [STATE_NAMES.NORMAL]: new NormalState(),
      [STATE_NAMES.ELEVATED]: new ElevatedState(),
      [STATE_NAMES.CRITICAL]: new CriticalState(),
    };

    this._currentState = this._states[STATE_NAMES.NORMAL];
    this._recoverySinceMs = null;
    this._manualOverride = null; // { state, reason, actor, setAt } | null
    this._observers = new Set();
    this._decisionHistory = [];
    this._started = false;
  }

  _getJobQueue() {
    if (this.jobQueueService) return this.jobQueueService;
    try {
      return require('../JobQueueService');
    } catch (_) {
      return null;
    }
  }

  _getCommunityGuard() {
    if (this.communityQuotaGuard) return this.communityQuotaGuard;
    try {
      const { communityQuotaGuard } = require('../rag/CommunityQuotaAndHardCapGuard');
      return communityQuotaGuard;
    } catch (_) {
      return null;
    }
  }

  _getRagTenantProtection() {
    if (this.ragTenantProtection) return this.ragTenantProtection;
    try {
      return require('../../middleware/ragTenantProtection');
    } catch (_) {
      return null;
    }
  }

  _pauseJobQueue() {
    const jq = this._getJobQueue();
    if (jq && typeof jq.pause === 'function') {
      jq.pause();
      return true;
    }
    return false;
  }

  _resumeJobQueue() {
    const jq = this._getJobQueue();
    if (jq && typeof jq.resume === 'function') {
      const wasPaused = typeof jq.isPaused === 'function' ? jq.isPaused() : true;
      jq.resume();
      return wasPaused;
    }
    return false;
  }

  _setEmergencyFreeze(enabled, reason) {
    const guard = this._getCommunityGuard();
    if (guard && typeof guard.setRuntimeEmergencyFreeze === 'function') {
      const prev = typeof guard.isRuntimeEmergencyFreezeActive === 'function'
        ? guard.isRuntimeEmergencyFreezeActive()
        : !enabled;
      guard.setRuntimeEmergencyFreeze(enabled, reason);
      return prev !== Boolean(enabled);
    }
    return false;
  }

  _applyProtectionPolicy(policy) {
    const rtp = this._getRagTenantProtection();
    if (rtp && typeof rtp.setRuntimeProtectionPolicy === 'function') {
      rtp.setRuntimeProtectionPolicy({
        contextCacheTtlSec: policy.contextCacheTtlSec,
        maxPerIp: policy.maxPerIp,
        maxPerRag: policy.maxPerRag,
        anonMaxPerIp: policy.anonMaxPerIp,
      });
    }
  }

  _runMemoryReliefHooks() {
    const executed = [];

    // 1. Limpiar mapa en memoria de rateLimiter.js si existe
    try {
      const rateLimiter = require('../../middleware/rateLimiter');
      if (rateLimiter && typeof rateLimiter.clearMemoryRateLimits === 'function') {
        rateLimiter.clearMemoryRateLimits();
        executed.push('memoryRateLimits');
      }
    } catch (_) {
      // non-fatal
    }

    // 2. Hooks registrados explícitamente (soporta síncronos y async sin unhandled rejections)
    for (const hook of this.memoryCleanupHooks) {
      try {
        if (typeof hook === 'function') {
          const res = hook();
          if (res && typeof res.catch === 'function') {
            res.catch((err) => {
              this.logger.warn({ err: err.message }, '[SystemHealthGovernor] Error asíncrono ejecutando memoryCleanupHook');
            });
          }
          executed.push(hook.name || 'customHook');
        }
      } catch (err) {
        this.logger.warn({ err: err.message }, '[SystemHealthGovernor] Error ejecutando memoryCleanupHook');
      }
    }

    // 3. Invocar GC manual si el runtime se arrancó con --expose-gc
    if (typeof global.gc === 'function') {
      try {
        global.gc();
        executed.push('global.gc');
      } catch (_) {
        // non-fatal
      }
    }

    return executed;
  }

  registerMemoryCleanupHook(fn) {
    if (typeof fn === 'function') {
      this.memoryCleanupHooks.push(fn);
    }
  }

  subscribe(observer) {
    if (observer && typeof observer.update === 'function') {
      this._observers.add(observer);
    }
  }

  unsubscribe(observer) {
    this._observers.delete(observer);
  }

  notifyObservers(event) {
    for (const observer of this._observers) {
      try {
        const res = observer.update(event);
        if (res && typeof res.catch === 'function') {
          res.catch((err) => {
            this.logger.warn({ err: err.message }, '[SystemHealthGovernor] Error asíncrono en observer');
          });
        }
      } catch (err) {
        this.logger.warn({ err: err.message }, '[SystemHealthGovernor] Error síncrono en observer');
      }
    }
  }

  getStateName() {
    return this._currentState.name;
  }

  getPolicy() {
    return this._currentState.getPolicy();
  }

  shouldDeferNonUrgentCrons() {
    return Boolean(this._currentState.getPolicy().deferNonUrgentCrons);
  }

  getDecisionHistory() {
    return [...this._decisionHistory];
  }

  _recordDecision(entry) {
    this._decisionHistory.unshift(entry);
    if (this._decisionHistory.length > MAX_DECISION_HISTORY) {
      this._decisionHistory.length = MAX_DECISION_HISTORY;
    }
  }

  /**
   * Ejecuta la transición de estado, aplica acciones autónomas y notifica observadores.
   */
  _transitionTo(targetStateName, reason, snapshot, options = {}) {
    const nextStateObj = this._states[targetStateName];
    if (!nextStateObj) {
      throw new Error(`Estado de salud desconocido: ${targetStateName}`);
    }

    const fromState = this._currentState.name;
    if (fromState === targetStateName && !options.forceReapply) {
      return null;
    }

    this._currentState = nextStateObj;
    const effectiveSnapshot = snapshot || this.collector.getSnapshot();
    const effectiveReason = reason || 'Evaluación periódica';
    const actionsTaken = nextStateObj.onEnter(this, {
      fromState,
      reason: effectiveReason,
      snapshot: effectiveSnapshot,
    });
    const timestamp = new Date(this.nowFn()).toISOString();

    const event = {
      type: 'state_transition',
      incidentKey: `state_transition:${fromState}->${targetStateName}`,
      fromState,
      toState: targetStateName,
      reason: effectiveReason,
      actionsTaken,
      manual: Boolean(options.manual),
      actor: options.actor || null,
      requiresHumanAction: targetStateName === STATE_NAMES.CRITICAL,
      snapshot: effectiveSnapshot,
      timestamp,
    };

    this._recordDecision({
      timestamp,
      fromState,
      toState: targetStateName,
      reason: event.reason,
      actionsTaken,
      manual: event.manual,
      actor: event.actor,
    });

    this.logger.warn(
      { fromState, toState: targetStateName, reason: event.reason, actionsTaken, manual: event.manual },
      '[SystemHealthGovernor] Transición de estado ejecutada'
    );

    this.notifyObservers(event);
    return event;
  }

  /**
   * Evalúa un snapshot de métricas y aplica transiciones/histéresis.
   * @param {object} [snapshot]
   * @param {number} [nowMs]
   */
  evaluate(snapshot = this.collector.getSnapshot(), nowMs = this.nowFn()) {
    if (this._manualOverride) {
      return {
        state: this._currentState.name,
        transitioned: false,
        manualOverride: this._manualOverride,
      };
    }

    const { nextState, reason } = this._currentState.evaluateNextState(snapshot, this, nowMs);
    if (nextState && nextState !== this._currentState.name) {
      const event = this._transitionTo(nextState, reason, snapshot);
      return {
        state: this._currentState.name,
        transitioned: true,
        event,
      };
    }

    return {
      state: this._currentState.name,
      transitioned: false,
    };
  }

  /**
   * Evalúa señales de colas/dependencias (dead letters y AuraHeartbeatCron).
   * @param {object} [snapshot]
   */
  evaluateAuxiliaryAlerts(snapshot = this.collector.getSnapshot()) {
    const totalDeadLetters = Number(snapshot?.queues?.totalDeadLetters || 0);
    if (totalDeadLetters > 0) {
      this.notifyObservers({
        type: 'outbox_dead_letter',
        incidentKey: 'outbox_dead_letter',
        state: this._currentState.name,
        reason: `Outboxes con ${totalDeadLetters} evento(s) en dead_letter (rag_sync=${snapshot.queues.ragSyncOutbox.deadLetter}, financial=${snapshot.queues.financialOutbox.deadLetter})`,
        actionsTaken: ['Los eventos permanecen retenidos en PostgreSQL para inspección/reproceso seguro'],
        requiresHumanAction: true,
        snapshot,
        timestamp: new Date(this.nowFn()).toISOString(),
      });
    }

    const auraStatus = snapshot?.dependencies?.auraHeartbeat;
    if (auraStatus && auraStatus.ok === false && !auraStatus.skipped) {
      this.notifyObservers({
        type: 'aura_heartbeat_failed',
        incidentKey: 'aura_heartbeat_failed',
        state: this._currentState.name,
        reason: `Fallo en AuraHeartbeatCron: ${auraStatus.error || 'error desconocido'}`,
        actionsTaken: ['Ninguna acción destructiva; reintento automático en el próximo ciclo'],
        requiresHumanAction: true,
        snapshot,
        timestamp: new Date(this.nowFn()).toISOString(),
      });
    }
  }

  /**
   * Notifica eventos de presupuesto diario de LLM subsidiado (80% / 100%).
   */
  reportLlmBudgetEvent(budgetResult) {
    if (!budgetResult || !budgetResult.thresholdCrossed) return;
    const isExhausted = budgetResult.thresholdCrossed === '100%' || !budgetResult.allowed;
    this.notifyObservers({
      type: isExhausted ? 'llm_budget_exhausted' : 'llm_budget_warning',
      incidentKey: isExhausted ? `llm_budget_100:${budgetResult.date}` : `llm_budget_80:${budgetResult.date}`,
      state: this._currentState.name,
      reason: `Consumo diario de DEEPSEEK_API_KEY subsidiado alcanzó ${budgetResult.count}/${budgetResult.limit} (${Math.round(budgetResult.ratio * 100)}%)`,
      actionsTaken: isExhausted
        ? ['Bloqueo automático 429 SUBSIDIZED_LLM_DAILY_LIMIT activado para consultas sin BYOK; saldo protegido al 100%']
        : ['Monitoreo preventivo activo; al 100% se activará exigencia BYOK automática'],
      requiresHumanAction: false,
      snapshot: this.collector.getSnapshot(),
      timestamp: new Date(this.nowFn()).toISOString(),
    });
  }

  /**
   * Permite a un administrador forzar manualmente un estado o volver a `AUTO`.
   * @param {'NORMAL'|'ELEVATED'|'CRITICAL'|'AUTO'} targetState
   * @param {{ reason?: string, actor?: string }} [meta]
   */
  forceState(targetState, meta = {}) {
    const normalized = String(targetState || '').toUpperCase();
    if (normalized === 'AUTO') {
      this._manualOverride = null;
      this._recoverySinceMs = null;
      return {
        state: this._currentState.name,
        manualOverride: null,
        policy: this.getPolicy(),
      };
    }

    if (!this._states[normalized]) {
      const err = new Error(`Estado inválido: "${targetState}". Valores permitidos: NORMAL, ELEVATED, CRITICAL, AUTO.`);
      err.statusCode = 400;
      throw err;
    }

    this._manualOverride = {
      state: normalized,
      reason: meta.reason || 'Override manual desde panel administrativo',
      actor: meta.actor || 'admin',
      setAt: new Date(this.nowFn()).toISOString(),
    };
    this._recoverySinceMs = null;

    this._transitionTo(normalized, this._manualOverride.reason, this.collector.getSnapshot(), {
      manual: true,
      actor: this._manualOverride.actor,
      forceReapply: true,
    });

    return {
      state: this._currentState.name,
      manualOverride: this._manualOverride,
      policy: this.getPolicy(),
    };
  }

  /**
   * Estado completo para `GET /api/admin/watchdog`.
   */
  getStatusReport() {
    const jq = this._getJobQueue();
    const guard = this._getCommunityGuard();

    return {
      state: this._currentState.name,
      policy: this.getPolicy(),
      manualOverride: this._manualOverride,
      recoveryPendingSince: this._recoverySinceMs ? new Date(this._recoverySinceMs).toISOString() : null,
      recoveryHysteresisMs: this.recoveryHysteresisMs,
      workers: {
        jobQueuePaused: jq && typeof jq.isPaused === 'function' ? jq.isPaused() : false,
        jobQueueProcessing: jq && typeof jq.isProcessing === 'function' ? jq.isProcessing() : false,
        communityEmergencyFreeze: guard && typeof guard.isRuntimeEmergencyFreezeActive === 'function'
          ? guard.isRuntimeEmergencyFreezeActive()
          : false,
      },
      metrics: this.collector.getSnapshot(),
      recentDecisions: this.getDecisionHistory(),
    };
  }

  start() {
    if (this._started) return;
    this._started = true;

    this.collector.start({
      onFastSample: (snap) => {
        this.evaluate(snap);
      },
      onQueueSample: (snap) => {
        this.evaluate(snap);
        this.evaluateAuxiliaryAlerts(snap);
      },
    });

    this.logger.info(
      {
        state: this._currentState.name,
        memoryLimitMb: this.collector.memoryLimitMb,
        recoveryHysteresisMs: this.recoveryHysteresisMs,
      },
      '[SystemHealthGovernor] Watchdog autónomo iniciado'
    );
  }

  stop() {
    this._started = false;
    this.collector.stop();
  }
}

const systemHealthGovernor = new SystemHealthGovernor();

module.exports = {
  SystemHealthGovernor,
  systemHealthGovernor,
  STATE_NAMES,
  NormalState,
  ElevatedState,
  CriticalState,
  DEFAULT_RECOVERY_HYSTERESIS_MS,
};
