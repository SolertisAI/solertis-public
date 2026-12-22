'use strict';

/**
 * @file SignalExtractionService.js
 * @description Convierte un registro de observación crudo en señales S1–S8.
 *
 * Módulo de Adquisición de Aprendizaje Continuo.
 * Contrato: docs/continuous-learning-acquisition-technical/03-backend.md §4.
 *
 * S9–S11 (fiabilidad/solapamiento/repregunta de MCP) son responsabilidad de
 * McpVoteService (votos), para no contar la misma evidencia dos veces (04 §18).
 * S5 (veredicto del juez) lo emite UtilityJudgeService.
 */

const SignalRepository = require('../repositories/SignalRepository');

/**
 * Fiabilidad por señal (03-backend.md §4). "positive only" para S3/S4.
 */
const SIGNAL_WEIGHTS = {
    S1: { polarity: 'positive', weight: 0.10 },
    S2: { polarity: 'positive', weight: 0.30 },
    S3: { polarity: 'positive', weight: 0.60 },
    S4: { polarity: 'positive', weight: 0.80 },
    S5: { polarity: 'positive', weight: 0.85 },
    S6: { polarity: 'negative', weight: 0.50 },
    S7: { polarity: 'negative', weight: 0.60 },
    S8: { polarity: 'negative', weight: 0.20 },
    S9: { polarity: 'positive', weight: 1.00 },
    S10: { polarity: 'positive', weight: 0.50 },
    S11: { polarity: 'negative', weight: 0.40 },
};

const OVERLAP_THRESHOLD = 0.2;

// S6 — umbral de solapamiento para considerar "repregunta" entre mensajes consecutivos.
const REPROMPT_THRESHOLD = 0.5;

function tokenize(text) {
    return String(text || '')
        .toLowerCase()
        .split(/[^a-z0-9áéíóúñü]+/)
        .filter(Boolean);
}

/**
 * Ratio de solapamiento (Jaccard truncado) entre dos textos.
 * @returns {number} 0..1
 */
function overlapRatio(a, b) {
    const ta = new Set(tokenize(a));
    const tb = new Set(tokenize(b));
    if (ta.size === 0 || tb.size === 0) return 0;
    let inter = 0;
    for (const tok of ta) if (tb.has(tok)) inter++;
    return inter / Math.max(ta.size, tb.size);
}

/**
 * S6 — repregunta: el mensaje actual es una reformulación del anterior.
 * @param {string|null} previousMessage
 * @param {string|null} currentMessage
 * @param {number} [threshold]
 * @returns {boolean}
 */
function detectReprompted(previousMessage, currentMessage, threshold = REPROMPT_THRESHOLD) {
    if (!previousMessage || !currentMessage) return false;
    return overlapRatio(previousMessage, currentMessage) >= threshold;
}

// Patrones de negación/corrección para S7 (heurística; ampliable a un LLM barato).
const CORRECTION_PATTERNS = [
    /\bno es (?:correcto|así|eso|cierto)\b/i,
    /\b(?:corrígelo|corrígeme|corrige|corregir|corrección)\b/i,
    /\b(?:está|esta|estás|estas) (?:mal|equivocad[oa]|errad[oa])\b/i,
    /\b(?:incorrecto|equivocado|erróneo)\b/i,
    /\b(?:en realidad|mejor (?:di|dilo|así|dime)|no me refería|así no)\b/i,
];

/**
 * S7 — corrección/negación: el mensaje del usuario corrige o niega la respuesta previa.
 * @param {string|null} message
 * @returns {boolean}
 */
function detectCorrected(message) {
    const s = String(message || '');
    if (!s) return false;
    return CORRECTION_PATTERNS.some((re) => re.test(s));
}

/**
 * Extrae IDs citados de la respuesta (patrón [id] o data_id:<id>).
 * @param {string} answer
 * @returns {string[]}
 */
function extractCitedIds(answer) {
    if (!answer) return [];
    const ids = new Set();
    const bracket = String(answer).match(/\[([a-zA-Z0-9._\-:]+)\]/g) || [];
    for (const m of bracket) ids.add(m.replace(/^\[|\]$/g, ''));
    const dataId = String(answer).match(/data_id[:=]\s*["']?([a-zA-Z0-9._\-:]+)/g) || [];
    for (const m of dataId) ids.add(m.replace(/^data_id[:=]\s*["']?/, ''));
    return [...ids].slice(0, 50);
}

class SignalExtractionService {
    /**
     * Genera las señales S1–S8 a partir de una observación (sin persistir).
     * @param {object} observation - fila de observation_records (con payload).
     * @returns {object[]} señales listas para insertar en utility_signals
     */
    static extractFromObservation(observation) {
        const payload = observation?.payload || {};
        const contexts = Array.isArray(payload.contexts) ? payload.contexts : [];
        const answer = payload.answer || '';
        const meta = payload.metadata || {};
        const signals = [];
        const retainedIds = Array.isArray(meta.retainedIds) && meta.retainedIds.length
            ? new Set(meta.retainedIds)
            : null;

        const pushSignal = (signalKey, itemId, itemType, polarity, weight) => {
            if (!itemId && signalKey !== 'S8') return; // S8 no requiere item
            signals.push({
                observation_id: observation.id,
                rag_id: observation.rag_id,
                user_id: observation.user_id,
                item_id: itemId != null ? String(itemId) : 'session',
                item_type: itemType,
                signal_key: signalKey,
                polarity,
                weight,
                source: 'implicit',
                created_at: new Date().toISOString(),
            });
        };

        for (const c of contexts) {
            const itemId = c.id != null ? c.id : null;
            if (itemId == null) continue;

            // S1 — hit de recuperación (exposición).
            pushSignal('S1', itemId, 'chunk', 'positive', SIGNAL_WEIGHTS.S1.weight);

            // S2 — retención en el prompt final (default: todo lo recuperado).
            if (!retainedIds || retainedIds.has(String(itemId))) {
                pushSignal('S2', itemId, 'chunk', 'positive', SIGNAL_WEIGHTS.S2.weight);
            }

            // S3 — solapamiento respuesta↔chunk (solo positivo, nunca negativo).
            if (answer && overlapRatio(answer, c.text || '') >= OVERLAP_THRESHOLD) {
                pushSignal('S3', itemId, 'chunk', 'positive', SIGNAL_WEIGHTS.S3.weight);
            }
        }

        // S4 — citación explícita.
        for (const citedId of extractCitedIds(answer)) {
            pushSignal('S4', citedId, 'chunk', 'positive', SIGNAL_WEIGHTS.S4.weight);
        }

        // S6 / S7 / S8 — banderas de post-proceso (repregunta / corrección / aborto).
        if (meta.reprompted === true) {
            pushSignal('S6', 'session', 'chunk', 'negative', SIGNAL_WEIGHTS.S6.weight);
        }
        if (meta.corrected === true) {
            pushSignal('S7', 'session', 'chunk', 'negative', SIGNAL_WEIGHTS.S7.weight);
        }
        if (meta.aborted === true) {
            pushSignal('S8', 'session', 'chunk', 'negative', SIGNAL_WEIGHTS.S8.weight);
        }

        return signals;
    }

    /**
     * Extrae y persiste las señales de una observación (idempotente por
     * observación: si ya hay señales, no se duplican).
     * @param {object} observation
     * @returns {Promise<number>} cantidad de señales persistidas
     */
    static async extractAndPersist(observation) {
        const existing = await SignalRepository.listSignalsByObservation(observation.id);
        if (existing.length > 0) return 0;

        const signals = this.extractFromObservation(observation);
        if (signals.length === 0) return 0;
        await SignalRepository.createBatch(signals);
        return signals.length;
    }
}

module.exports = SignalExtractionService;
module.exports.SIGNAL_WEIGHTS = SIGNAL_WEIGHTS;
module.exports.OVERLAP_THRESHOLD = OVERLAP_THRESHOLD;
module.exports.REPROMPT_THRESHOLD = REPROMPT_THRESHOLD;
module.exports.tokenize = tokenize;
module.exports.overlapRatio = overlapRatio;
module.exports.detectReprompted = detectReprompted;
module.exports.detectCorrected = detectCorrected;
