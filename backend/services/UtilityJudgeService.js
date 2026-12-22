'use strict';

/**
 * @file UtilityJudgeService.js
 * @description Juez de utilidad (capa 2, muestreado): invoca el LLM juez del
 * propietario (advanced.judgeModel) para emitir veredictos por ítem.
 *
 * Módulo de Adquisición de Aprendizaje Continuo.
 * Contrato: docs/continuous-learning-acquisition-technical/03-backend.md §5.
 *
 * - Asíncrono (se ejecuta en cola `utility-judge`, no en el hot path).
 * - Respeta `advanced.utilityJudgeEnabled`.
 * - Nunca hardcodea un proveedor: resuelve judgeModel vía advanced + LLMHelper.
 */

const LLMHelper = require('./LLMHelper');
const llmParser = require('../utils/llmParser');
const SignalRepository = require('../repositories/SignalRepository');
const ObservationRepository = require('../repositories/ObservationRepository');
const UtilityLedgerRepository = require('../repositories/UtilityLedgerRepository');
const UtilityConfigService = require('./UtilityConfigService');
const crypto = require('../lib/crypto');
const logger = require('../lib/logger');

const JUDGE_WEIGHT = 0.85;

class UtilityJudgeService {
    /**
     * Resuelve el modelo juez del propietario desde advanced.judgeModel.
     * @param {object} advanced
     * @returns {{model:string, provider:string, apiKey:string}|null}
     */
    static resolveJudgeModel(advanced) {
        const judge = advanced?.judgeModel;
        const model = judge?.model || judge?.modelName;
        if (!judge || !model) return null;

        let apiKey = '';
        if (judge.api_key_enc) {
            try { apiKey = crypto.decrypt(judge.api_key_enc); } catch (_) { apiKey = ''; }
        }

        return {
            model,
            provider: judge.provider || 'deepseek',
            apiKey,
        };
    }

    /**
     * Construye el prompt del juez (puro y testeable).
     * @param {object} observation
     * @returns {{system:string, user:string}|null}
     */
    static buildJudgePrompt(observation) {
        const payload = observation?.payload || {};
        const contexts = Array.isArray(payload.contexts) ? payload.contexts : [];
        if (contexts.length === 0) return null;

        const items = contexts.map((c, i) => `[${i}] id=${c.id ?? i}\n${String(c.text || '').slice(0, 600)}`).join('\n\n');
        const answer = String(payload.answer || '').slice(0, 2000);
        const question = String(payload.message || '').slice(0, 500);

        return {
            system: 'Eres un juez de utilidad RAG. Devuelve JSON estricto: {"verdicts":[{"item_id":"...","verdict":"useful"|"not_useful"|"ambiguous"}]}. El campo item_id DEBE ser el id literal mostrado entre corchetes, copiado tal cual (no inventes ids).',
            user: `Pregunta del usuario:\n${question}\n\nContextos recuperados:\n${items}\n\nRespuesta del asistente:\n${answer}\n\nPara cada contexto, juzga si aporta información factualmente correcta y útil para responder correctamente la pregunta. Marca "not_useful" si el contexto es falso, irrelevante para la pregunta, o no contribuye a una respuesta correcta. Marca "ambiguous" solo si no puedes determinarlo.`,
        };
    }

    /**
     * Invoca al LLM juez y devuelve veredictos por ítem.
     * @param {object} observation
     * @param {object} advanced
     * @returns {Promise<Array<{itemId:string, verdict:string}>>}
     */
    static async judgeObservation(observation, advanced) {
        const judge = this.resolveJudgeModel(advanced);
        if (!judge) return [];
        if (!judge.apiKey && process.env.NODE_ENV !== 'test') return [];

        const prompt = this.buildJudgePrompt(observation);
        if (!prompt) return [];

        try {
            const parsed = await LLMHelper.deepseekJson(prompt.system, prompt.user, {
                model: judge.model,
                apiKey: judge.apiKey,
                provider: judge.provider,
                temperature: 0.2,
            });

            const verdicts = Array.isArray(parsed?.verdicts) ? parsed.verdicts : [];
            // M5: validar que item_id corresponda a un contexto real; si el juez
            // devolvió un índice numérico, mapear al id; si no, descartar.
            const payload = observation?.payload || {};
            const contexts = Array.isArray(payload.contexts) ? payload.contexts : [];
            const validIds = new Set(contexts.map((c) => String(c?.id ?? '')));

            return verdicts
                .filter((v) => v && v.item_id != null)
                .map((v) => {
                    const raw = String(v.item_id);
                    if (validIds.has(raw)) {
                        return { itemId: raw, verdict: String(v.verdict || 'ambiguous') };
                    }
                    const idx = Number(raw);
                    if (Number.isInteger(idx) && idx >= 0 && idx < contexts.length && contexts[idx]?.id != null) {
                        return { itemId: String(contexts[idx].id), verdict: String(v.verdict || 'ambiguous') };
                    }
                    return null; // id no reconocido → descartar
                })
                .filter(Boolean);
        } catch (err) {
            logger.warn({ err, obsId: observation.id }, '[UtilityJudge] Error del juez (no crítico)');
            return [];
        }
    }

    /**
     * Mapea el veredicto del juez a polaridad (A1). `ambiguous` → null (descartar).
     * @param {string} verdict
     * @returns {'positive'|'negative'|null}
     */
    static polarityForVerdict(verdict) {
        if (verdict === 'useful') return 'positive';
        if (verdict === 'not_useful') return 'negative';
        return null;
    }

    /**
     * Lote muestreado: juzga observaciones elegibles de un RAG y persiste S5.
     * @param {string} ragId
     * @returns {Promise<{judged:number, signals:number}>}
     */
    static async runScheduled(ragId) {
        const advanced = await require('../repositories/RagConfigRepository').findAdvanced(ragId);
        const config = UtilityConfigService.mergeDefaults(advanced || {});

        if (config.utilityJudgeEnabled !== true) return { judged: 0, signals: 0 };

        const observations = await ObservationRepository.listForJudge(ragId, { samplingRate: config.utilitySamplingRate });

        // Muestreo simple: ~samplingRate del lote (determinista por índice).
        const rate = config.utilitySamplingRate;
        const sampled = observations.filter((_, i) => (i % Math.max(1, Math.round(1 / rate))) === 0);

        let judged = 0;
        let signals = 0;

        for (const obs of sampled) {
            // M2 idempotencia: si la observación ya tiene S5 (reintento tras un
            // corte entre createBatch y markProcessed), no re-juzgar ni re-acumular.
            const prior = await SignalRepository.listSignalsByObservation(obs.id);
            if (prior.some((s) => s.signal_key === 'S5')) {
                await ObservationRepository.markProcessed(obs.id);
                continue;
            }

            const verdicts = await this.judgeObservation(obs, advanced || {});
            if (verdicts.length === 0) continue;
            judged++;

            // A1: useful→positive, not_useful→negative, ambiguous→descarte (nunca positive).
            const toInsert = verdicts
                .filter((v) => v.verdict === 'useful' || v.verdict === 'not_useful')
                .map((v) => ({
                    observation_id: obs.id,
                    rag_id: obs.rag_id,
                    user_id: obs.user_id,
                    item_id: v.itemId,
                    item_type: 'chunk',
                    signal_key: 'S5',
                    polarity: this.polarityForVerdict(v.verdict),
                    weight: JUDGE_WEIGHT,
                    source: 'judge',
                    created_at: new Date().toISOString(),
                }));

            if (toInsert.length > 0) {
                await SignalRepository.createBatch(toInsert);
                signals += toInsert.length;

                // M2: el juez acumula S5 en el ledger en su propio flujo
                // (consistente con el salto de S5 en accumulateFromObservations).
                for (const s of toInsert) {
                    await UtilityLedgerRepository.accumulateEvidence({
                        ragId: s.rag_id,
                        itemId: s.item_id,
                        itemType: s.item_type,
                        polarity: s.polarity,
                        weight: s.weight,
                        userId: s.user_id,
                    });
                }
            }
            await ObservationRepository.markProcessed(obs.id);
        }

        return { judged, signals };
    }

    /**
     * Construye el prompt de auto-validación de un ítem aislado (E2 — P4.1).
     * @param {string} content
     * @returns {{system:string, user:string}|null}
     */
    static buildItemPrompt(content) {
        const text = String(content || '').trim();
        if (!text) return null;
        return {
            system: 'Eres un validador de datos para un grafo de conocimiento. Devuelve JSON estricto: {"verdict":"useful"|"not_useful"|"ambiguous"}.',
            user: `Contenido a validar:\n${text.slice(0, 2000)}\n\nJuzga si este contenido es factualmente correcto, útil y pertinente (no spam, no PII, no fuera de dominio). Responde "not_useful" si es falso, irrelevante o inseguro; "ambiguous" solo si no puedes determinarlo.`,
        };
    }

    /**
     * Auto-valida un ítem aislado (E2) con el juez multi-provider (P0.2).
     * @param {string} content
     * @param {object} advanced
     * @returns {Promise<'useful'|'not_useful'|'ambiguous'|null>}
     */
    static async judgeItemContent(content, advanced) {
        const judge = this.resolveJudgeModel(advanced);
        if (!judge) return null;

        const prompt = this.buildItemPrompt(content);
        if (!prompt) return null;

        try {
            const parsed = await LLMHelper.deepseekJson(prompt.system, prompt.user, {
                model: judge.model,
                apiKey: judge.apiKey,
                provider: judge.provider,
                temperature: 0.2,
            });
            const verdict = String(parsed?.verdict || 'ambiguous');
            return ['useful', 'not_useful', 'ambiguous'].includes(verdict) ? verdict : 'ambiguous';
        } catch (err) {
            logger.warn({ err }, '[UtilityJudge] Error auto-validando ítem (no crítico)');
            return null;
        }
    }
}

module.exports = UtilityJudgeService;
module.exports.JUDGE_WEIGHT = JUDGE_WEIGHT;
