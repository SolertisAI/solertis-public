'use strict';

/**
 * @file services/utility/ObservationRecorderService.js
 * @description Patrón Observer (`IObservationObserver`) sobre la captura de observaciones
 * del módulo de Aprendizaje Continuo (CU06).
 *
 * - `ObservationRecorderService`: sujeto observable que persiste la observación y notifica
 *   a los observadores suscritos (`SignalExtractionObserver`, `LedgerAccumulationObserver`).
 * - Mantiene compatibilidad total con `services/ObservationRecorderService.js`.
 */

const LegacyObservationRecorder = require('../ObservationRecorderService');
const ObservationRepository = require('../../repositories/ObservationRepository');
const SignalExtractionService = require('../SignalExtractionService');
const SignalRepository = require('../../repositories/SignalRepository');
const UtilityLedgerRepository = require('../../repositories/UtilityLedgerRepository');
const logger = require('../../lib/logger');

class IObservationObserver {
    async onObservationRecorded(/* observation, context */) {
        throw new Error('IObservationObserver.onObservationRecorded() debe ser implementado.');
    }
}

/**
 * Extrae y persiste las señales S1–S8 de forma idempotente (`SignalRepository.createBatch`).
 */
class SignalExtractionObserver extends IObservationObserver {
    constructor(deps = {}) {
        super();
        this.signalExtractionService = deps.signalExtractionService || SignalExtractionService;
        this.signalRepository = deps.signalRepository || SignalRepository;
    }

    async onObservationRecorded(observation, context = {}) {
        if (!observation) return { signals: [] };
        const extracted = this.signalExtractionService.extractFromObservation(observation);
        if (!extracted || extracted.length === 0) {
            context.extractedSignals = [];
            return { signals: [] };
        }
        const persisted = await this.signalRepository.createBatch(extracted);
        context.extractedSignals = persisted;
        return { signals: persisted };
    }
}

/**
 * Acumula las señales de ítem (S1–S4) en `utility_ledger_entries` mediante la RPC atómica
 * `accumulate_ledger_evidence`.
 */
class LedgerAccumulationObserver extends IObservationObserver {
    constructor(deps = {}) {
        super();
        this.ledgerRepository = deps.ledgerRepository || UtilityLedgerRepository;
        this.signalRepository = deps.signalRepository || SignalRepository;
    }

    async onObservationRecorded(observation, context = {}) {
        if (!observation) return { accumulated: 0 };
        const signals = Array.isArray(context.extractedSignals)
            ? context.extractedSignals
            : await this.signalRepository.listSignalsByObservation(observation.id);

        let accumulated = 0;
        for (const s of signals || []) {
            if (['S5', 'S6', 'S7', 'S8'].includes(s.signal_key)) continue;
            await this.ledgerRepository.accumulateEvidence({
                ragId: s.rag_id,
                itemId: s.item_id,
                itemType: s.item_type,
                polarity: s.polarity,
                weight: Number(s.weight) || 0,
                userId: s.user_id,
            });
            accumulated++;
        }
        return { accumulated };
    }
}

class ObservationRecorderService {
    constructor(deps = {}) {
        this.observationRepository = deps.observationRepository || ObservationRepository;
        this.observers = Array.isArray(deps.observers) ? [...deps.observers] : [];
    }

    attachObserver(observer) {
        if (observer && typeof observer.onObservationRecorded === 'function') {
            if (!this.observers.includes(observer)) {
                this.observers.push(observer);
            }
        }
        return this;
    }

    detachObserver(observer) {
        this.observers = this.observers.filter((o) => o !== observer);
        return this;
    }

    async notifyObservers(observation) {
        const context = {};
        const results = [];
        for (const observer of this.observers) {
            try {
                const res = await observer.onObservationRecorded(observation, context);
                results.push({ observer: observer.constructor?.name || 'observer', ok: true, result: res });
            } catch (err) {
                logger.warn(
                    { err: err.message, observationId: observation?.id, observer: observer.constructor?.name },
                    '[ObservationRecorderService] Error en observador de observación (no crítico)'
                );
                results.push({ observer: observer.constructor?.name || 'observer', ok: false, error: err.message });
            }
        }
        return results;
    }

    /**
     * Construye, persiste la observación y notifica a todos los observadores suscritos.
     */
    async recordObservation(result, ctx, ragId) {
        const record = LegacyObservationRecorder.buildObservationRecord(result, ctx, ragId);
        const saved = await this.observationRepository.create(record);
        const observerResults = saved ? await this.notifyObservers(saved) : [];
        return { observation: saved, observerResults };
    }

    // Delegaciones estáticas para retrocompatibilidad con el módulo legacy
    static buildObservationRecord(result, ctx, ragId) {
        return LegacyObservationRecorder.buildObservationRecord(result, ctx, ragId);
    }

    static persist(record) {
        return LegacyObservationRecorder.persist(record);
    }

    static recordFromRagChat(result, ctx, ragId) {
        return LegacyObservationRecorder.recordFromRagChat(result, ctx, ragId);
    }

    static recordFromRagChatAborted(ctx, ragId) {
        return LegacyObservationRecorder.recordFromRagChatAborted(ctx, ragId);
    }

    static recordFromMcpRagTool(toolName, ctx, ragId, result) {
        return LegacyObservationRecorder.recordFromMcpRagTool(toolName, ctx, ragId, result);
    }
}

module.exports = {
    IObservationObserver,
    SignalExtractionObserver,
    LedgerAccumulationObserver,
    ObservationRecorderService,
};
