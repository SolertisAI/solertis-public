'use strict';

/**
 * @file FinancialEventBus.js
 * @description Bus de eventos financieros respaldado por Transactional Outbox
 *   (`financial_events_outbox`) con soporte Observer (`subscribe` / `publish`).
 *
 * Referencias:
 *   - D_Componentes_Global_Refactorizado.md (§2–§5)
 *   - D_Entidad_Relacion_Refactorizado.md (§3.1, §3.3 Outbox/DLQ)
 *   - Plan_Implementacion_Refactorizacion.md (Fase 1 §1.1.5)
 */

const crypto = require('node:crypto');
const defaultSupabase = require('../lib/supabase');
const defaultLogger = require('../lib/logger');

class FinancialEventBus {
  /**
   * @param {object} [deps]
   * @param {object} [deps.supabaseClient]
   * @param {object} [deps.logger]
   */
  constructor({ supabaseClient, logger } = {}) {
    this.supabase = supabaseClient || defaultSupabase;
    this.logger = logger || defaultLogger;
    /** @type {Map<string, Set<Function>>} */
    this.subscribers = new Map();
  }

  /**
   * Suscribe un observer a un `eventType` específico o al comodín `'*'`.
   *
   * @param {string} eventType
   * @param {Function} handler - async (eventRecord) => void
   * @returns {Function} función para cancelar la suscripción
   */
  subscribe(eventType, handler) {
    if (!eventType || typeof eventType !== 'string') {
      throw new Error('FinancialEventBus.subscribe requiere un eventType válido');
    }
    if (typeof handler !== 'function') {
      throw new Error('FinancialEventBus.subscribe requiere una función handler');
    }
    if (!this.subscribers.has(eventType)) {
      this.subscribers.set(eventType, new Set());
    }
    this.subscribers.get(eventType).add(handler);

    return () => this.unsubscribe(eventType, handler);
  }

  /**
   * Elimina una suscripción previa.
   *
   * @param {string} eventType
   * @param {Function} handler
   */
  unsubscribe(eventType, handler) {
    const handlers = this.subscribers.get(eventType);
    if (!handlers) return;
    handlers.delete(handler);
    if (handlers.size === 0) {
      this.subscribers.delete(eventType);
    }
  }

  /**
   * Encola un evento financiero de forma durable en `financial_events_outbox`
   * y notifica a los observers suscritos en proceso.
   *
   * Soporta dos formas de invocación:
   *   - `publish({ eventType, aggregateType, aggregateId, payload, idempotencyKey, maxAttempts })`
   *   - `publish(eventType, payload, options)`
   *
   * @param {string|object} eventOrType
   * @param {object} [maybePayload]
   * @param {object} [maybeOptions]
   * @returns {Promise<{ idempotent: boolean, event: object }>}
   */
  async publish(eventOrType, maybePayload, maybeOptions = {}) {
    let normalized;
    if (typeof eventOrType === 'string') {
      normalized = {
        eventType: eventOrType,
        payload: maybePayload || {},
        ...maybeOptions,
      };
    } else if (eventOrType && typeof eventOrType === 'object') {
      normalized = {
        ...eventOrType,
        ...(maybePayload && typeof maybePayload === 'object' ? maybePayload : {}),
      };
    } else {
      throw new Error('FinancialEventBus.publish requiere un evento válido');
    }

    const eventType = normalized.eventType || normalized.event_type;
    if (!eventType || typeof eventType !== 'string' || !eventType.trim()) {
      throw new Error('FinancialEventBus.publish: event_type es obligatorio');
    }

    const payload = normalized.payload && typeof normalized.payload === 'object'
      ? normalized.payload
      : {};

    const aggregateType = normalized.aggregateType || normalized.aggregate_type || 'financial';
    const aggregateId = String(
      normalized.aggregateId ||
      normalized.aggregate_id ||
      payload.aggregate_id ||
      payload.transaction_id ||
      payload.payment_id ||
      payload.campaign_id ||
      payload.id ||
      crypto.randomUUID()
    );

    const idempotencyKey = normalized.idempotencyKey || normalized.idempotency_key || null;
    const maxAttempts = Number.isInteger(normalized.maxAttempts || normalized.max_attempts)
      ? (normalized.maxAttempts || normalized.max_attempts)
      : 5;

    const row = {
      event_type: eventType.trim(),
      aggregate_type: aggregateType,
      aggregate_id: aggregateId,
      payload,
      status: 'pending',
      max_attempts: maxAttempts,
    };

    if (idempotencyKey) {
      row.idempotency_key = String(idempotencyKey);
    }

    const { data, error } = await this.supabase
      .from('financial_events_outbox')
      .insert(row)
      .select()
      .single();

    if (error) {
      // Idempotencia: clave única duplicada (PostgreSQL 23505)
      if (error.code === '23505') {
        this.logger.info(
          { eventType: row.event_type, idempotencyKey: row.idempotency_key },
          '[FinancialEventBus] Evento duplicado ignorado por idempotency_key'
        );
        return { idempotent: true, event: row };
      }
      this.logger.error(
        { err: error, eventType: row.event_type, aggregateId },
        '[FinancialEventBus] Error encolando evento en financial_events_outbox'
      );
      throw error;
    }

    const persistedEvent = data || row;

    // Wake-on-enqueue: despierta al FinancialOutboxWorker para latencia ~0 ms
    // (no-op si el worker no está arrancado, p. ej. en tests).
    try {
      const { financialOutboxWorker } = require('../workers/FinancialOutboxWorker');
      financialOutboxWorker.wake();
    } catch (_) {
      // Non-fatal
    }

    // Notificar observers en proceso sin romper la durabilidad del outbox
    await this.dispatchLocal(persistedEvent);

    return { idempotent: false, event: persistedEvent };
  }

  /**
   * Despacha un evento a los observers locales registrados (`event_type` y `'*'`).
   *
   * @param {object} eventRecord
   */
  async dispatchLocal(eventRecord) {
    const specific = this.subscribers.get(eventRecord.event_type);
    const wildcard = this.subscribers.get('*');
    const handlers = [
      ...(specific ? Array.from(specific) : []),
      ...(wildcard ? Array.from(wildcard) : []),
    ];

    for (const handler of handlers) {
      try {
        await handler(eventRecord);
      } catch (err) {
        this.logger.warn(
          { err, eventType: eventRecord.event_type, eventId: eventRecord.id },
          '[FinancialEventBus] Error en observer local de evento financiero'
        );
      }
    }
  }
}

const financialEventBus = new FinancialEventBus();

module.exports = {
  FinancialEventBus,
  financialEventBus,
};
