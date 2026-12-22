'use strict';

/**
 * @file ObservationRecorderService.js
 * @description Captura el registro de observación en el punto de convergencia
 * de inferencia (fire-and-forget, FUERA del hot path).
 *
 * Módulo de Adquisición de Aprendizaje Continuo.
 * Contrato: docs/continuous-learning-acquisition-technical/03-backend.md §3.
 *
 * Se invoca DESPUÉS de la inferencia, sin `await`: la persistencia se difiere
 * con setImmediate y nunca lanza hacia el llamador (best-effort + log).
 */

const ObservationRepository = require('../repositories/ObservationRepository');
const SignalExtractionService = require('./SignalExtractionService');
const logger = require('../lib/logger');

const MAX_PAYLOAD_CHARS = 100000; // cap de payload (~100KB, 01 §8.2)

/**
 * Trunca el texto para no exceder el cap de payload.
 * @param {string} text
 * @returns {string}
 */
function truncate(text) {
    if (typeof text !== 'string') return text;
    if (text.length <= MAX_PAYLOAD_CHARS) return text;
    return text.slice(0, MAX_PAYLOAD_CHARS);
}

class ObservationRecorderService {
    /**
     * Construye el payload de observación (puro y testeable).
     * @param {object} result - { answer, context: Array<{id,text,content}> }
     * @param {object} ctx - { entryPoint, userId, sessionId, metadata? }
     * @param {string} ragId
     * @returns {object} record listo para persistir
     */
    static buildObservationRecord(result, ctx, ragId) {
        const contexts = Array.isArray(result?.context)
            ? result.context.map((c) => ({
                id: c?.id ?? null,
                text: truncate(c?.text ?? c?.content ?? ''),
            }))
            : [];

        return {
            session_id: ctx?.sessionId || `chat_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`,
            rag_id: ragId,
            entry_point: ctx?.entryPoint || 'chat_web',
            user_id: ctx?.userId || null,
            status: 'pending',
            payload: {
                message: truncate(ctx?.message ?? ''),
                answer: truncate(result?.answer ?? ''),
                contexts,
                tool_results: Array.isArray(result?.toolResults) ? result.toolResults.slice(0, 20) : [],
                metadata: ctx?.metadata || {},
            },
            verdicts: {},
        };
    }

    /**
     * Persistencia real (asíncrona). No lanza: loguea y devuelve null en error.
     * @param {object} record
     * @returns {Promise<object|null>}
     */
    static async persist(record) {
        try {
            return await ObservationRepository.create(record);
        } catch (err) {
            // R1: distinguir fallo de cifrado (ENCRYPTION_KEY ausente/inválida) para
            // no fallar en silencio: ese caso apaga todo el módulo de captura.
            const isCrypto = /ENCRYPTION_KEY|encrypt|decrypt|cipher/i.test(err?.message || '');
            const msg = isCrypto
                ? '[ObservationRecorder] ENCRYPTION_KEY ausente/inválida: no se puede cifrar la observación (configurar la clave)'
                : '[ObservationRecorder] No se pudo persistir observación (no crítico)';
            logger[isCrypto ? 'error' : 'warn']({ err, ragId: record?.rag_id, crypto: isCrypto }, msg);
            return null;
        }
    }

    /**
     * Registro de una sesión de chat web / openai_compat (fire-and-forget).
     * Enriquece el metadata con las banderas S6/S7/S8 (post-proceso).
     * @param {object} result
     * @param {object} ctx
     * @param {string} ragId
     */
    static recordFromRagChat(result, ctx, ragId) {
        if (!ragId || !ctx) return;
        setImmediate(async () => {
            try {
                const metadata = await this._computeChatMetadata(result, ctx, ragId);
                const record = this.buildObservationRecord(result, { ...ctx, metadata }, ragId);
                await this.persist(record);
            } catch (_) { /* el recorder nunca debe romper la inferencia */ }
        });
    }

    /**
     * Registro de una sesión abortada por el cliente (S8) — fire-and-forget.
     * @param {object} ctx - { entryPoint, userId, message, ... }
     * @param {string} ragId
     */
    static recordFromRagChatAborted(ctx, ragId) {
        if (!ragId || !ctx) return;
        setImmediate(async () => {
            try {
                const metadata = await this._computeChatMetadata({ answer: null }, { ...ctx, aborted: true }, ragId);
                const record = this.buildObservationRecord({ answer: null, context: [] }, { ...ctx, metadata }, ragId);
                await this.persist(record);
            } catch (_) { /* best-effort */ }
        });
    }

    /**
     * Calcula las banderas S6/S7/S8 y las fusiona en el metadata.
     * - S6 repregunta: solapamiento con el último mensaje del mismo usuario (DB).
     * - S7 corrección: heurística de negación/corrección sobre el mensaje.
     * - S8 aborto: cliente abortó (`ctx.aborted`) o la respuesta quedó vacía.
     *
     * @param {object} result
     * @param {object} ctx
     * @param {string} ragId
     * @returns {Promise<object>} metadata enriquecido
     */
    static async _computeChatMetadata(result, ctx, ragId) {
        const metadata = { ...(ctx?.metadata || {}) };

        // S7 — corrección/negación (heurística, sin DB).
        if (metadata.corrected !== true && SignalExtractionService.detectCorrected(ctx?.message)) {
            metadata.corrected = true;
        }

        // S8 — fin de sesión sin respuesta (aborto explícito o answer vacía).
        if (metadata.aborted !== true && (ctx?.aborted === true || !result?.answer)) {
            metadata.aborted = true;
        }

        // S6 — repregunta (similitud con el mensaje anterior del mismo usuario).
        if (metadata.reprompted !== true) {
            try {
                const prev = await ObservationRepository.getLastMessage(ragId, ctx?.userId || null);
                if (SignalExtractionService.detectReprompted(prev, ctx?.message)) {
                    metadata.reprompted = true;
                }
            } catch (_) { /* S6 es best-effort */ }
        }

        return metadata;
    }

    /**
     * Registro de una tool MCP nativa (fire-and-forget).
     * @param {string} toolName
     * @param {object} ctx
     * @param {string} ragId
     * @param {object} result
     */
    static recordFromMcpRagTool(toolName, ctx, ragId, result) {
        if (!ragId || !ctx) return;
        const record = this.buildObservationRecord(
            {
                answer: null,
                // A6: hits de search_context alimentan S1/S2 igual que el chat web.
                context: Array.isArray(result?.contexts) ? result.contexts : [],
                toolResults: [{ tool: toolName, result: truncate(JSON.stringify(result)) }],
            },
            { ...ctx, entryPoint: 'mcp_native' },
            ragId
        );
        setImmediate(() => {
            this.persist(record).catch(() => {});
        });
    }
}

module.exports = ObservationRecorderService;
