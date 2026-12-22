'use strict';

/**
 * @file CaptureFunnelService.js
 * @description Embudo de captura (Parte 2): F1–F7 (etapa 0), extracción LLM
 * (etapa 1) y puerta embedding+dedup+dominio (etapa 2). Escribe `untested` en
 * pending_knowledge_items. `untested` JAMÁS escribe en el grafo.
 *
 * Módulo de Adquisición de Aprendizaje Continuo.
 * Contrato: docs/continuous-learning-acquisition-technical/03-backend.md §8.
 */

const PendingItemRepository = require('../repositories/PendingItemRepository');
const CaptureExtractionService = require('./CaptureExtractionService');
const UtilityConfigService = require('./UtilityConfigService');
const RagConfigRepository = require('../repositories/RagConfigRepository');
const ragNodeRepository = require('../repositories/RagNodeRepository');
const ObservationRepository = require('../repositories/ObservationRepository');
const crypto = require('crypto');
const logger = require('../lib/logger');

// F2 — umbral de similitud coseno por defecto para la puerta de novedad
// (configurable por nodo vía `noveltySimilarityThreshold`).
const NOVELTY_COSINE_THRESHOLD_DEFAULT = 0.9;

/**
 * F1 — payload no trivial (JSON con campos / longitud mínima).
 * @param {*} payload
 * @returns {boolean}
 */
function isNonTrivialPayload(payload) {
    if (payload == null) return false;
    const text = typeof payload === 'string' ? payload : JSON.stringify(payload);
    if (text.trim().length < 40) return false;
    if (typeof payload === 'object' && Object.keys(payload).length === 0) return false;
    return true;
}

/**
 * F5 — patrones PII/credenciales (exclusión).
 * @param {string} text
 * @returns {boolean} true si contiene PII/credenciales
 */
function containsPiiOrCredentials(text) {
    const s = String(text || '');
    const patterns = [
        /\b\d{3}[-.\s]?\d{2}[-.\s]?\d{4}\b/,                    // SSN
        /\b\d{13,19}\b/,                                          // tarjetas / números largos
        /\b(?:[A-Za-z0-9+/]{40,}={0,2})\b/,                       // claves/tokens base64
        /\b(?:AKIA|ASIA)[A-Z0-9]{16}\b/,                          // AWS keys
        /\bgh[pousr]_[A-Za-z0-9]{20,}\b/,                         // GitHub tokens
        /\bsk-[A-Za-z0-9]{20,}\b/,                                // OpenAI-style keys
        /\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b/,    // email
        /\b(?:\+?\d{1,3}[ -])?\(?\d{3}\)?[ -]?\d{3}[ -]?\d{4}\b/,// teléfono
    ];
    return patterns.some((p) => p.test(s));
}

/**
 * Normaliza un enunciado para el hash de dedup (dedup robusto).
 * @param {string} text
 * @returns {string}
 */
function normalizeStatement(text) {
    return String(text || '')
        .toLowerCase()
        .replace(/\s+/g, ' ')
        .trim();
}

/**
 * Hash de dedup por (rag, enunciado normalizado).
 * @param {string} ragId
 * @param {string} text
 * @returns {string}
 */
function dedupHash(ragId, text) {
    return crypto.createHash('sha256').update(`${ragId}::${normalizeStatement(text)}`).digest('hex').slice(0, 32);
}

/**
 * F6/F7 — prioridad por repetición/ seguimiento.
 * @param {{repeatCount?:number, followUp?:boolean}} provenance
 * @returns {number}
 */
function computePriority(provenance = {}) {
    let p = 0;
    if (provenance.repeatCount) p += Math.min(provenance.repeatCount, 5);
    if (provenance.followUp) p += 2;
    return p;
}

class CaptureFunnelService {
    /**
     * Ejecuta el embudo (etapa 0–2). Solo actúa si autoCaptureEnabled === true.
     * @param {string} ragId
     * @returns {Promise<{skipped?:boolean, candidates?:number, extracted?:number, written?:number}>}
     */
    static async run(ragId) {
        const advanced = await RagConfigRepository.findAdvanced(ragId);
        const config = UtilityConfigService.mergeDefaults(advanced || {});

        if (config.autoCaptureEnabled !== true) {
            return { skipped: true, reason: 'autoCaptureEnabled=false' };
        }

        // Etapa 0 — banderas (gratis). Fuente: mcp_usage_log output_json + observations.
        const candidates = await this._collectCandidates(ragId, config);
        if (candidates.length === 0) return { skipped: false, candidates: 0, extracted: 0, written: 0 };

        // Precarga del contexto para la puerta de novedad F2 (rag row + config completa con credenciales).
        let noveltyCtx = null;
        try {
            const [rag, fullConfig] = await Promise.all([
                ragNodeRepository.findByIdForInference(ragId),
                RagConfigRepository.findByRagId(ragId),
            ]);
            if (rag && fullConfig) noveltyCtx = { rag, fullConfig };
        } catch (err) {
            // F2 es una poda opcional: si no se puede precargar, se salta (fail-open).
            logger.warn({ err: err.message, ragId }, '[CaptureFunnel] No se pudo precargar contexto de novedad; se salta F2.');
        }

        // Etapa 1 — extracción LLM barata (solo supervivientes de F1/F5).
        const modelCfg = this._resolveExtractionModel(advanced || {});
        const statements = [];
        for (const c of candidates) {
            if (!isNonTrivialPayload(c.content)) continue;      // F1
            if (containsPiiOrCredentials(JSON.stringify(c.content))) continue; // F5
            const extracted = await CaptureExtractionService.extractStatements(
                typeof c.content === 'string' ? c.content : JSON.stringify(c.content),
                modelCfg
            );
            for (const e of extracted) {
                statements.push({ ...e, provenance: c.provenance });
            }
        }

        // Etapa 2 — dedup + escritura como untested.
        let written = 0;
        for (const s of statements) {
            if (containsPiiOrCredentials(s.statement)) continue; // F5 re-check
            const hash = dedupHash(ragId, s.statement);
            const existing = await PendingItemRepository.findByDedupHash(ragId, hash);
            if (existing) {
                // F6/F7: si el mismo dato reaparece y sigue en la cola, sube su prioridad
                // por repetición (F6) y, si reaparece en una sesión distinta, marca
                // seguimiento (F7, +2 en computePriority).
                if (existing.status === 'untested') {
                    const { repeatCount, followUp, sessions } = this._computeRepeatFollowUp(
                        existing.provenance,
                        s.provenance?.session_id
                    );
                    await PendingItemRepository.mergeProvenance(existing.id, {
                        repeatCount,
                        followUp,
                        sessions,
                        priority: computePriority({ ...existing.provenance, repeatCount, followUp }),
                    });
                }
                continue; // F2/etapa 2: casi-duplicado → no recapturar
            }

            // F2 — novedad vs. contenido ya existente del nodo (índice vectorial).
            // Descarta reformulaciones de un chunk ya presente en el grafo.
            if (noveltyCtx && !(await this._isNovel(noveltyCtx.rag, noveltyCtx.fullConfig, ragId, s.statement, config))) {
                continue;
            }

            await PendingItemRepository.create({
                rag_id: ragId,
                // C3: persistir el originador en user_id (para recompensas E3).
                user_id: s.provenance.origin_user_id || s.provenance.user_id || null,
                content: s.statement,
                provenance: {
                    ...s.provenance,
                    source: s.source || 'llm',
                    // A4: prioridad F6/F7 persistida para ordenar la evicción.
                    priority: computePriority(s.provenance),
                },
                domain_score: 0,
                dedup_hash: hash,
                status: 'untested',
                expires_at: new Date(Date.now() + config.pendingExpirationDays * 86400000).toISOString(),
            });
            written++;
        }

        // Higiene: respetar tope N por nodo.
        await PendingItemRepository.evictOverLimit(ragId, config.pendingMaxItems);

        return { skipped: false, candidates: candidates.length, extracted: statements.length, written };
    }

    /**
     * Recolecta candidatos crudos de mcp_usage_log (F1) y observation_records (F3/F4).
     * @param {string} ragId
     * @param {object} config
     * @returns {Promise<Array<{content:*, provenance:object}>>}
     */
    static async _collectCandidates(ragId, config) {
        const supabase = require('../lib/supabase');
        const since = new Date(Date.now() - 7 * 86400000).toISOString();

        // F1 — mcp_usage_log: outputs de herramientas.
        const { data: logs } = await supabase
            .from('mcp_usage_log')
            .select('id, caller_user_id, output_json, created_at')
            .eq('caller_rag_id', ragId)
            .gte('created_at', since)
            .not('output_json', 'is', null)
            .limit(200);

        const toolCandidates = (logs || []).map((l) => ({
            content: l.output_json,
            provenance: { session_id: l.id, user_id: l.caller_user_id, source: 'tool', origin_user_id: l.caller_user_id },
        }));

        // F3/F4 — observation_records: dato aportado por el usuario y afirmaciones
        // del asistente no sustentadas por los contextos recuperados.
        const { overlapRatio, OVERLAP_THRESHOLD } = require('./SignalExtractionService');
        const { data: observations } = await supabase
            .from('observation_records')
            .select('id, session_id, user_id, payload, created_at')
            .eq('rag_id', ragId)
            .gte('created_at', since)
            .not('payload', 'is', null)
            .limit(500);

        const obsCandidates = [];
        for (const o of (observations || [])) {
            const p = ObservationRepository.decryptPayload(o.payload) || {};

            // F3 — dato aportado por el usuario (mensaje no trivial).
            if (typeof p.message === 'string' && p.message.trim().length >= 40) {
                obsCandidates.push({
                    content: p.message,
                    provenance: { session_id: o.session_id || o.id, user_id: o.user_id, source: 'user', origin_user_id: o.user_id },
                });
            }

            // F4 — afirmación del asistente no sustentada por ningún contexto recuperado.
            const answer = typeof p.answer === 'string' ? p.answer : '';
            const contexts = Array.isArray(p.contexts) ? p.contexts : [];
            if (answer.trim().length >= 40 && contexts.length > 0) {
                const supported = contexts.some((c) => overlapRatio(answer, c.text || '') >= OVERLAP_THRESHOLD);
                if (!supported) {
                    obsCandidates.push({
                        content: answer,
                        provenance: { session_id: o.session_id || o.id, user_id: o.user_id, source: 'assistant_claim', origin_user_id: o.user_id },
                    });
                }
            }
        }

        return [...toolCandidates, ...obsCandidates];
    }

    /**
     * Modelo de extracción: reusa judgeModel del owner; fallback a inferenceModel.
     * @param {object} advanced
     * @returns {{model:string, provider:string, apiKey:string}|null}
     */
    static _resolveExtractionModel(advanced) {
        const judge = advanced?.judgeModel;
        const model = judge?.model || judge?.modelName;
        if (model) {
            let apiKey = '';
            if (judge.api_key_enc) {
                try { apiKey = require('../lib/crypto').decrypt(judge.api_key_enc); } catch (_) {}
            }
            return { model, provider: judge.provider || 'deepseek', apiKey };
        }
        return null;
    }

    /**
     * F6/F7 — calcula repetición y seguimiento cuando un dato ya presente en cola
     * reaparece. `followUp` se marca cuando reaparece en una sesión distinta a las
     * ya vistas (≥2 sesiones), sumando +2 en `computePriority`.
     *
     * @param {object} existingProvenance
     * @param {string|null} incomingSessionId
     * @returns {{repeatCount:number, followUp:boolean, sessions:string[]}}
     */
    static _computeRepeatFollowUp(existingProvenance = {}, incomingSessionId = null) {
        const prov = existingProvenance || {};
        const priorSessions = Array.isArray(prov.sessions) ? prov.sessions : [];
        const seenSessions = new Set([prov.session_id, ...priorSessions].filter(Boolean));
        const isNewSession = Boolean(incomingSessionId) && !seenSessions.has(incomingSessionId);

        const repeatCount = (Number(prov.repeatCount) || 0) + 1;
        const followUp = prov.followUp === true || isNewSession;
        const sessions = isNewSession
            ? [...new Set([...priorSessions, incomingSessionId])].slice(-20)
            : priorSessions;

        return { repeatCount, followUp, sessions };
    }

    /**
     * F2 — novedad vs. contenido ya existente del nodo.
     * Compara el enunciado contra el índice vectorial `dato_embeddings` (Neo4j) con
     * similitud coseno: si el mejor resultado supera el umbral, es una reformulación
     * de un chunk ya existente y debe descartarse.
     *
     * Fail-open: solo aplica a Neo4j; ante cualquier error de embedding/vectorial,
     * devuelve `true` (novedoso) para no bloquear la captura.
     *
     * @param {object} rag - fila del nodo RAG (db_engine, top_k, id)
     * @param {object} fullConfig - fila completa de rag_configs (credenciales + embedding)
     * @param {string} ragId
     * @param {string} statement
     * @param {object} config - config fusionada del módulo (noveltySimilarityThreshold)
     * @returns {Promise<boolean>} true si el enunciado es novedoso
     */
    static async _isNovel(rag, fullConfig, ragId, statement, config) {
        if (rag?.db_engine !== 'Neo4j') return true; // gate solo para índice dato_embeddings (Neo4j)

        try {
            const LLMHelper = require('./LLMHelper');
            const Neo4jHelper = require('./Neo4jHelper');
            const { RagExecutionContext } = require('./rag/RagExecutionContext');

            const ctx = RagExecutionContext.fromLoaded(rag, fullConfig);
            const defaultThreshold = /e5/i.test(String(ctx.embedding?.model || ''))
                ? 0.92
                : NOVELTY_COSINE_THRESHOLD_DEFAULT;
            const threshold = typeof config?.noveltySimilarityThreshold === 'number'
                ? config.noveltySimilarityThreshold
                : defaultThreshold;

            const embedding = await LLMHelper.getEmbedding(statement, {
                provider: ctx.embedding.provider,
                model: ctx.embedding.model,
                apiKey: ctx.embedding.apiKey,
                role: 'query',
                priority: 'cron',
            });
            const results = await Neo4jHelper.vectorSearch(ctx.storeCredentials, embedding, ragId, 1, statement);

            const top = results && results[0];
            if (!top || top.score == null) return true; // sin contenido previo → novedoso
            return (Number(top.score) || 0) < threshold;
        } catch (err) {
            logger.warn({ err: err.message, ragId }, '[CaptureFunnel] Puerta de novedad F2 falló (fail-open)');
            return true;
        }
    }
}

module.exports = CaptureFunnelService;
module.exports.isNonTrivialPayload = isNonTrivialPayload;
module.exports.containsPiiOrCredentials = containsPiiOrCredentials;
module.exports.normalizeStatement = normalizeStatement;
module.exports.dedupHash = dedupHash;
module.exports.computePriority = computePriority;
