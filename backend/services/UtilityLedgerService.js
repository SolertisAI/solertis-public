'use strict';

/**
 * @file UtilityLedgerService.js
 * @description Libro mayor de utilidad + consolidación/poda (tabla de decisión
 * benchmark × UX, precedencia benchmark D3, quórum K, ventana de deshacer).
 *
 * Módulo de Adquisición de Aprendizaje Continuo.
 * Contrato: docs/continuous-learning-acquisition-technical/03-backend.md §6.
 *
 * INVARIANTE "solo-registro" (T6): por defecto las acciones son *sugerencias*
 * (`utility_decisions.status = 'suggested'`); solo se ejecutan si
 * `advanced.utilityAutoAction === true`.
 */

const UtilityLedgerRepository = require('../repositories/UtilityLedgerRepository');
const UtilityDecisionRepository = require('../repositories/UtilityDecisionRepository');
const SignalRepository = require('../repositories/SignalRepository');
const ObservationRepository = require('../repositories/ObservationRepository');
const SignalExtractionService = require('./SignalExtractionService');
const UtilityJudgeService = require('./UtilityJudgeService');
const UtilityConfigService = require('./UtilityConfigService');
const RagConfigRepository = require('../repositories/RagConfigRepository');
const ragNodeRepository = require('../repositories/RagNodeRepository');
const EvaluationRepository = require('../repositories/EvaluationRepository');
const { wilsonLowerBound } = require('../lib/wilson');
const logger = require('../lib/logger');
const {
    ConsolidateDecisionCommand,
    PruneDecisionCommand,
    DecisionCommandInvoker,
} = require('./utility/DecisionCommandInvoker');

class UtilityLedgerService {
    /**
     * ¿Una cantidad de usuarios corrobora? (quórum K o 1 confiable + juez).
     * @param {number} count - usuarios distintos
     * @param {boolean} hasJudge - confirmación del juez presente
     * @param {number} K
     * @returns {boolean}
     */
    static isCorroborated(count, hasJudge, K) {
        if (count >= K) return true;
        if (count >= 1 && hasJudge) return true;
        return false;
    }

    /**
     * Tabla de decisión benchmark × UX (D3). Pura y testeable.
     * @param {object} entry - fila del ledger
     * @param {object} config - config del nodo (UtilityConfigService.mergeDefaults)
     * @param {object} judge - { positive:boolean, negative:boolean } por item
     * @returns {{action:'hold'|'consolidate'|'prune'|'protected', reason:string}}
     */
    static decideForEntry(entry, config, judge = {}) {
        const K = config.utilityQuorumK;
        const benchmark = entry.benchmark_state || 'untested';

        if (benchmark === 'benchmark-useful') {
            // Retener siempre (protegido): los negativos UX jamás podan.
            return { action: 'protected', reason: 'benchmark_useful' };
        }

        if (benchmark === 'benchmark-rejected') {
            // Precedencia del benchmark: podar aunque haya positivos UX.
            return { action: 'prune', reason: 'benchmark_rejected' };
        }

        // untested
        // §3.6#2: el quórum usa conteos efectivos (negativos de baja confianza
        // pesan menos); si no existen, se degrada a los conteos crudos.
        const posCount = entry.pos_effective ?? entry.pos_users ?? 0;
        const negCount = entry.neg_effective ?? entry.neg_users ?? 0;
        const posCorr = this.isCorroborated(posCount, judge.positive === true, K);
        const negCorr = this.isCorroborated(negCount, judge.negative === true, K);

        if (posCorr && !negCorr) {
            return { action: 'consolidate', reason: 'positive_corroborated' };
        }
        if (negCorr && !posCorr) {
            return { action: 'prune', reason: 'negative_corroborated' };
        }
        return { action: 'hold', reason: 'weak_mixed_or_none' };
    }

    /**
     * Contrato canónico compartido con CU16 (`UtilityEvidenceBridge`) y CU06:
     * acumula evidencia de una señal en `utility_ledger_entries` vía la RPC atómica
     * `accumulate_ledger_evidence`.
     *
     * Soporta tanto firma de objeto `{ ragId, itemId, itemType, polarity, weight, userId }`
     * como firma posicional `(ragId, itemType, itemId, polarity, weight, userId)`.
     *
     * @param {string|object} ragIdOrEvidence
     * @param {string} [itemType]
     * @param {string} [itemId]
     * @param {string} [polarity]
     * @param {number} [weight]
     * @param {string|null} [userId]
     * @returns {Promise<{ok:boolean}>}
     */
    static async accumulateEvidence(ragIdOrEvidence, itemType, itemId, polarity, weight, userId = null) {
        const evidence = (typeof ragIdOrEvidence === 'object' && ragIdOrEvidence !== null)
            ? ragIdOrEvidence
            : {
                ragId: ragIdOrEvidence,
                itemType,
                itemId: String(itemId),
                polarity,
                weight: Number(weight) || 0,
                userId: userId || null,
            };

        await UtilityLedgerRepository.accumulateEvidence({
            ragId: evidence.ragId,
            itemId: String(evidence.itemId),
            itemType: evidence.itemType || 'chunk',
            polarity: evidence.polarity,
            weight: Number(evidence.weight) || 0,
            userId: evidence.userId || null,
        });

        return { ok: true };
    }

    /**
     * Extrae señales de observaciones pendientes y las acumula en el ledger
     * vía la RPC atómica `accumulate_ledger_evidence` (evita lost-update).
     * @param {string} ragId
     * @returns {Promise<{processed:number, signals:number}>}
     */
    static async accumulateFromObservations(ragId) {
        const observations = await ObservationRepository.getEligibleForSignalExtraction(ragId);

        let signals = 0;
        for (const obs of observations) {
            const count = await SignalExtractionService.extractAndPersist(obs);
            signals += count;

            const created = await SignalRepository.listSignalsByObservation(obs.id);
            for (const s of created) {
                // S5 lo acumula el juez en su propio flujo (M2).
                // S6/S7/S8 son banderas de sesión (no de ítem): no crean entradas
                // fantasma en el ledger (A5). Se conservan como señales de auditoría.
                if (s.signal_key === 'S5' || s.signal_key === 'S6' || s.signal_key === 'S7' || s.signal_key === 'S8') continue;
                await UtilityLedgerRepository.accumulateEvidence({
                    ragId: s.rag_id,
                    itemId: s.item_id,
                    itemType: s.item_type,
                    polarity: s.polarity,
                    weight: Number(s.weight) || 0,
                    userId: s.user_id,
                });
            }
            await ObservationRepository.markProcessed(obs.id);
        }

        return { processed: observations.length, signals };
    }

    /**
     * Recálculo idempotente de usuarios distintos, conteos efectivos y confianza
     * desde utility_signals (C1). Actualiza pos_users/neg_users y los conteos
     * efectivos pos_effective/neg_effective (§3.6#2, anti-troleo); los pesos
     * (pos_weighted/neg_weighted) los mantiene la RPC atómica en caliente.
     * @param {string} ragId
     * @returns {Promise<{items:number}>}
     */
    static async recountQuorum(ragId) {
        const aggregates = await SignalRepository.aggregateByItem(ragId);
        for (const a of aggregates) {
            await UtilityLedgerRepository.upsertEntry({
                rag_id: ragId,
                item_id: a.item_id,
                item_type: a.item_type,
                pos_users: a.pos_users,
                neg_users: a.neg_users,
                pos_effective: a.pos_effective,
                neg_effective: a.neg_effective,
                confidence: wilsonLowerBound(a.pos_effective, a.neg_effective),
                updated_at: new Date().toISOString(),
            });
        }
        return { items: aggregates.length };
    }

    /**
     * Sincroniza `benchmark_state` del ledger desde el último resultado RAGAS (A7/D3).
     * Heurística (punto de enganche documentado): por cada test case, los nodos
     * recuperados (`nodesRetrieved`) se marcan `benchmark-useful` si la precisión
     * de contexto es alta; si fueron recuperados pero con precisión baja, se
     * marcan `benchmark-rejected`. Un nodo útil en ALGÚN caso gana (protección).
     * Idempotente y NO crea entradas: solo actualiza las que ya existen.
     * @param {string} ragId
     * @returns {Promise<{results:number, synced:number}>}
     */
    static async syncBenchmarkState(ragId) {
        const CP_THRESHOLD = 0.5;
        // D3/A7 (retoque): benchmark-rejected solo con corroboración. Un único caso
        // de baja precisión de contexto NO prueba que el dato sea inútil
        // (contextPrecision mide relevancia del set recuperado, no utilidad por nodo).
        const REJECT_MIN_CASES = 2;
        const results = await EvaluationRepository.findResultsByRag(ragId, 'rag', 1);
        if (!results || results.length === 0) return { results: 0, synced: 0 };

        const detail = await EvaluationRepository.findResultDetail(ragId, results[0].id);
        const cases = Array.isArray(detail?.details) ? detail.details : [];
        if (cases.length === 0) return { results: 1, synced: 0 };

        // Por nodo: cuenta casos de alta precisión (útil) y de baja (no útil).
        // benchmark-useful gana siempre (protección); benchmark-rejected exige
        // ≥2 casos de baja precisión y 0 de alta para no podar por un falso negativo.
        const nodeStats = new Map();
        for (const c of cases) {
            const nodes = Array.isArray(c.nodesRetrieved) ? c.nodesRetrieved : [];
            const useful = Number(c.contextPrecision) >= CP_THRESHOLD;
            for (const nodeId of nodes) {
                if (!nodeId) continue;
                const key = String(nodeId);
                if (!nodeStats.has(key)) nodeStats.set(key, { useful: 0, low: 0 });
                const s = nodeStats.get(key);
                if (useful) s.useful++; else s.low++;
            }
        }
        if (nodeStats.size === 0) return { results: 1, synced: 0 };

        const nodeState = new Map();
        for (const [nodeId, s] of nodeStats.entries()) {
            if (s.useful > 0) nodeState.set(nodeId, 'benchmark-useful');
            else if (s.low >= REJECT_MIN_CASES) nodeState.set(nodeId, 'benchmark-rejected');
            // sin corroboración → no tocar (permanece untested)
        }

        const entries = await UtilityLedgerRepository.listByRag(ragId);
        const byItem = new Map(entries.map((e) => [String(e.item_id), e]));

        let synced = 0;
        for (const [nodeId, state] of nodeState.entries()) {
            const entry = byItem.get(nodeId);
            if (!entry || entry.benchmark_state === state) continue;
            await UtilityLedgerRepository.updateEntry(entry.id, {
                benchmark_state: state,
                updated_at: new Date().toISOString(),
            });
            synced++;
        }
        return { results: 1, synced };
    }

    /**
     * Aplica la tabla de decisión: registra decisiones (sugeridas por defecto)
     * y, si utilityAutoAction === true, las ejecuta.
     * @param {string} ragId
     * @returns {Promise<{decisions:number, executed:number}>}
     */
    static async consolidateAndPrune(ragId) {
        const advanced = await RagConfigRepository.findAdvanced(ragId);
        const config = UtilityConfigService.mergeDefaults(advanced || {});

        const entries = await UtilityLedgerRepository.listByRag(ragId);
        const judge = await this._judgeConfirmationByItem(ragId);

        // M1: detectar decisiones abiertas (suggested o executed sin expirar) para no duplicar.
        const existingDecisions = await UtilityDecisionRepository.listByRag(ragId);
        const now = new Date();
        const openKeys = new Set();
        for (const d of existingDecisions) {
            const stillOpen = d.status === 'suggested' ||
                (d.status === 'executed' && d.expires_at && new Date(d.expires_at) > now);
            if (stillOpen) openKeys.add(`${d.item_id}::${d.action}`);
        }

        let decisions = 0;
        let executed = 0;

        for (const entry of entries) {
            const decision = this.decideForEntry(entry, config, judge.get(entry.item_id) || {});

            if (decision.action === 'hold' || decision.action === 'protected') continue;

            // M1: respetar la máquina de estados (no re-consolidar ni re-podar).
            if (decision.action === 'consolidate' && entry.ux_state === 'confirmed') continue;
            if (decision.action === 'prune' && entry.ux_state === 'pruned') continue;

            const key = `${entry.item_id}::${decision.action}`;
            if (openKeys.has(key)) continue; // decisión abierta previa → no duplicar

            const status = config.utilityAutoAction === true ? 'executed' : 'suggested';
            const undoDays = config.utilityUndoWindowDays;

            // M7: evidencia con el resumen del quórum y veredicto del juez.
            const record = {
                rag_id: ragId,
                item_id: entry.item_id,
                item_type: entry.item_type,
                action: decision.action,
                status,
                evidence: [{
                    ledger_entry_id: entry.id,
                    pos_users: entry.pos_users,
                    neg_users: entry.neg_users,
                    reason: decision.reason,
                    judge: judge.get(entry.item_id) || {},
                }],
                restore_payload: decision.action === 'prune'
                    ? { ux_state_before: entry.ux_state, item_id: entry.item_id, item_type: entry.item_type }
                    : null,
                actor_user_id: null,
                created_at: now.toISOString(),
            };

            if (status === 'executed') {
                record.executed_at = now.toISOString();
                record.expires_at = new Date(now.getTime() + undoDays * 86400000).toISOString();
            }

            await UtilityDecisionRepository.recordDecision(record);
            decisions++;
            openKeys.add(key);

            if (status === 'executed') {
                await this._executeDecision(ragId, entry, decision, config);
                executed++;
            }
        }

        return { decisions, executed };
    }

    /**
     * Confirmación del juez (S5) por item.
     * @param {string} ragId
     * @returns {Promise<Map<string, {positive:boolean, negative:boolean}>>}
     */
    static async _judgeConfirmationByItem(ragId) {
        const map = new Map();
        const signals = await this._listJudgeSignals(ragId);
        for (const s of signals) {
            const cur = map.get(s.item_id) || { positive: false, negative: false };
            if (s.polarity === 'positive') cur.positive = true;
            if (s.polarity === 'negative') cur.negative = true;
            map.set(s.item_id, cur);
        }
        return map;
    }

    static async _listJudgeSignals(ragId) {
        const { data, error } = await require('../lib/supabase')
            .from('utility_signals')
            .select('item_id, polarity')
            .eq('rag_id', ragId)
            .eq('signal_key', 'S5');
        if (error) return [];
        return data || [];
    }

    /**
     * Confirma una sugerencia `consolidate`/`promote` (owner) vía `DecisionCommandInvoker`
     * + RPC atómica `atomic_execute_utility_decision`. Idempotente y con optimistic locking.
     * @param {string} ragId
     * @param {string} decisionId
     * @param {string} userId
     * @param {object} [opts] - { expectedVersion, idempotencyKey }
     * @returns {Promise<object>}
     */
    static async approveDecision(ragId, decisionId, userId, opts = {}) {
        await ragNodeRepository.verifyOwnership(ragId, userId);
        const invoker = new DecisionCommandInvoker();
        const cmd = new ConsolidateDecisionCommand({
            ragId,
            decisionId,
            actorUserId: userId,
            expectedVersion: opts.expectedVersion ?? null,
            idempotencyKey: opts.idempotencyKey || null,
        });
        return invoker.runCommand(cmd);
    }

    /**
     * Aplica una poda sugerida (owner) con ventana de deshacer vía `DecisionCommandInvoker`
     * + RPC atómica `atomic_execute_utility_decision`.
     * @param {string} ragId
     * @param {string} decisionId
     * @param {string} userId
     * @param {object} [opts] - { expectedVersion, idempotencyKey }
     * @returns {Promise<object>}
     */
    static async applyPruneDecision(ragId, decisionId, userId, opts = {}) {
        await ragNodeRepository.verifyOwnership(ragId, userId);
        const invoker = new DecisionCommandInvoker();
        const cmd = new PruneDecisionCommand({
            ragId,
            decisionId,
            actorUserId: userId,
            expectedVersion: opts.expectedVersion ?? null,
            idempotencyKey: opts.idempotencyKey || null,
        });
        return invoker.runCommand(cmd);
    }

    /**
     * Deshace una acción ejecutada dentro de la ventana de deshacer vía `DecisionCommandInvoker`
     * + RPC atómica `atomic_undo_utility_decision` (restaurando `restore_payload->>'ux_state_before'`).
     * @param {string} ragId
     * @param {string} decisionId
     * @param {string} userId
     * @param {object} [opts] - { expectedVersion, reason }
     * @returns {Promise<object>}
     */
    static async undoDecision(ragId, decisionId, userId, opts = {}) {
        await ragNodeRepository.verifyOwnership(ragId, userId);
        const invoker = new DecisionCommandInvoker();
        const cmd = new PruneDecisionCommand({
            ragId,
            decisionId,
            actorUserId: userId,
            expectedVersion: opts.expectedVersion ?? null,
            reason: opts.reason || null,
        });
        return invoker.undoCommand(cmd);
    }

    /**
     * Ejecuta una decisión (solo cuando utilityAutoAction === true).
     * El grafo/vector se escribe ÚNICAMENTE vía GraphPruningService (no Cypher
     * generado desde input de usuario/LLM).
     * @param {string} ragId
     * @param {object} entry
     * @param {{action:string}} decision
     * @param {object} config
     */
    static async _executeDecision(ragId, entry, decision, config) {
        try {
            if (decision.action === 'consolidate') {
                await UtilityLedgerRepository.updateEntry(entry.id, {
                    ux_state: 'confirmed',
                    updated_at: new Date().toISOString(),
                });
                // Consolidación (promoción de ranking/frecuencia) vía GraphPruningService/IngestionPipelineService.
                // En "solo-registro" no se alcanza este camino (utilityAutoAction=false).
            } else if (decision.action === 'prune') {
                await UtilityLedgerRepository.updateEntry(entry.id, {
                    ux_state: 'pruned',
                    updated_at: new Date().toISOString(),
                });
                // La poda real (grafo/vector) se materializa al expirar la ventana de
                // deshacer (job de purga) vía GraphPruningService. Ver cron/continuousLearningCron.js.
            }
        } catch (err) {
            logger.error({ err, ragId, itemId: entry.item_id }, '[UtilityLedger] Error ejecutando decisión (no crítico)');
        }
    }

    /**
     * Construye `retrieved_context` para el chat (P4.1): por cada nodo de
     * contexto devuelto, expone su estado de ciclo de vida y benchmark.
     * @param {string} ragId
     * @param {Array<{id:string, text?:string, content?:string, nodeId?:string}>} contextNodes
     * @returns {Promise<Array<{data_id:string|null, content:string, lifecycle:string, benchmark_state:string}>>}
     */
    static async buildRetrievedContext(ragId, contextNodes) {
        const nodes = Array.isArray(contextNodes) ? contextNodes : [];
        if (nodes.length === 0) return [];

        const ids = [...new Set(
            nodes.map((c) => c?.id ?? c?.nodeId ?? null)
                .filter((id) => id != null)
                .map((id) => String(id))
        )];

        let entries = [];
        if (ids.length > 0) {
            try { entries = await UtilityLedgerRepository.listByItems(ragId, ids); }
            catch (_) { entries = []; /* best-effort */ }
        }
        const byItem = new Map(entries.map((e) => [String(e.item_id), e]));

        return nodes.map((c) => {
            const id = c?.id ?? c?.nodeId ?? null;
            const entry = id != null ? byItem.get(String(id)) : undefined;
            return {
                data_id: id,
                content: c?.text ?? c?.content ?? '',
                lifecycle: entry?.ux_state || 'untested',
                benchmark_state: entry?.benchmark_state || 'untested',
            };
        });
    }

    /**
     * Auto-validación E2 (P4.1): ítems `untested` (sin benchmark) se juzgan con
     * el LLM multi-provider → `useful` ⇒ `confirmed`, `not_useful` ⇒ `flagged`,
     * `ambiguous` ⇒ sin cambios. Opt-in vía `utilityJudgeEnabled`, con tope de lote.
     * @param {string} ragId
     * @param {{maxItems?:number, getItemContent?: (itemId:string)=>Promise<string|null>}} [options]
     * @returns {Promise<{validated:number, confirmed:number, flagged:number}>}
     */
    static async autoValidateUntested(ragId, options = {}) {
        const advanced = await RagConfigRepository.findAdvanced(ragId);
        const config = UtilityConfigService.mergeDefaults(advanced || {});
        if (config.utilityJudgeEnabled !== true) return { validated: 0, confirmed: 0, flagged: 0 };

        const maxItems = Number(options.maxItems) || 10;
        const entries = await UtilityLedgerRepository.listUntested(ragId, maxItems);
        if (entries.length === 0) return { validated: 0, confirmed: 0, flagged: 0 };

        // R2: leer las observaciones UNA sola vez y construir Map<item_id, text>,
        // en lugar de re-consultar `listRecent` por cada ítem untested.
        let contentMap = null;
        if (options.getItemContent) {
            // getItemContent inyectado (tests): se respeta tal cual.
        } else {
            const rows = await ObservationRepository.listRecent(ragId, 200);
            contentMap = new Map();
            for (const row of rows) {
                const contexts = Array.isArray(row?.payload?.contexts) ? row.payload.contexts : [];
                for (const c of contexts) {
                    if (c?.id != null && c?.text && !contentMap.has(String(c.id))) {
                        contentMap.set(String(c.id), c.text);
                    }
                }
            }
        }
        const getItemContent = options.getItemContent
            || (async (itemId) => (contentMap ? contentMap.get(String(itemId)) || null : null));

        let confirmed = 0;
        let flagged = 0;
        let validated = 0;

        for (const entry of entries) {
            const content = await getItemContent(entry.item_id);
            if (!content) continue;

            const verdict = await UtilityJudgeService.judgeItemContent(content, advanced || {});
            if (verdict === 'useful') {
                await UtilityLedgerRepository.updateEntry(entry.id, {
                    ux_state: 'confirmed',
                    updated_at: new Date().toISOString(),
                });
                confirmed++;
                validated++;
            } else if (verdict === 'not_useful') {
                await UtilityLedgerRepository.updateEntry(entry.id, {
                    ux_state: 'flagged',
                    updated_at: new Date().toISOString(),
                });
                flagged++;
                validated++;
            }
            // ambiguous → no tocar (permanece untested).
        }

        return { validated, confirmed, flagged };
    }
}

module.exports = UtilityLedgerService;
