'use strict';

/**
 * @file control_GestionarAprendizajeContinuo.js
 * @description Controlador BCE de Fabricación Pura para CU06 (Gestionar Aprendizaje Continuo:
 * Utility Ledger, Configuración, Decisiones Reversibles y Cola de Pendientes).
 */

const crypto = require('crypto');
const supabase = require('../lib/supabase');
const UtilityConfigService = require('../services/UtilityConfigService');
const UtilityLedgerService = require('../services/UtilityLedgerService');
const { RagExecutionContext } = require('../services/rag/RagExecutionContext');
const Embedder = require('../services/ingestion/Embedder');
const {
    RagNode,
    UtilityLedgerEntry,
    UtilityDecision,
    PendingKnowledgeItem,
} = require('../domain/DomainEntities');
const {
    ObservationRecorderService,
    SignalExtractionObserver,
    LedgerAccumulationObserver,
} = require('../services/utility/ObservationRecorderService');
const { PendingItemStateFactory } = require('../services/utility/PendingItemStates');

function mapLedgerItem(entry) {
    const entity = entry instanceof UtilityLedgerEntry ? entry : UtilityLedgerEntry.new(entry);
    return {
        data_id: entity.item_id,
        lifecycle: entity.ux_state,
        benchmark_state: entity.benchmark_state,
        positive_evidence: Number(entity.pos_weighted) || 0,
        negative_evidence: Number(entity.neg_weighted) || 0,
        corroborating_users: entity.pos_users || 0,
        last_evidence_at: entity.last_signal_at || null,
        confidence: Number(entity.confidence) || 0,
        state_version: entity.state_version ?? 1,
        utility_score: entity.utility_score !== undefined ? Number(entity.utility_score) : undefined,
    };
}

class control_GestionarAprendizajeContinuo {
    /**
     * Registra una observación y notifica a los observadores de señales y ledger.
     */
    static async registrarObservacion(result, ctx, ragId) {
        const recorder = new ObservationRecorderService();
        recorder.attachObserver(new SignalExtractionObserver());
        recorder.attachObserver(new LedgerAccumulationObserver());
        return recorder.recordObservation(result, ctx, ragId);
    }

    static async obtenerConfiguracion(ragId, userId) {
        return UtilityConfigService.getConfig(ragId, userId);
    }

    static async actualizarConfiguracion(ragId, userId, updates) {
        return UtilityConfigService.updateConfig(ragId, userId, updates);
    }

    static async obtenerPanel(ragId, userId) {
        const config = await UtilityConfigService.getConfig(ragId, userId);
        const [entries, decisions] = await Promise.all([
            UtilityLedgerEntry.listByRag(ragId),
            UtilityDecision.listByRag(ragId, 'suggested'),
        ]);

        return {
            analyzed_at: new Date().toISOString(),
            items: (entries || []).map(mapLedgerItem),
            suggested_decisions: decisions || [],
            caps: { quorumK: config.utilityQuorumK, undoDays: config.utilityUndoWindowDays },
        };
    }

    static async obtenerLedger(ragId) {
        const entries = await UtilityLedgerEntry.listByRag(ragId);
        return (entries || []).map(mapLedgerItem);
    }

    static async obtenerDecisiones(ragId) {
        return (await UtilityDecision.listByRag(ragId)) || [];
    }

    static async obtenerAuditoria(ragId) {
        return (await UtilityDecision.listAudit(ragId)) || [];
    }

    /**
     * Ejecuta una decisión de utilidad (`approve` / `consolidate` o `prune`) vía `DecisionCommandInvoker`.
     */
    static async ejecutarDecisionUtilidad(ragId, decisionId, actionType, userId, opts = {}) {
        if (actionType === 'prune') {
            return UtilityLedgerService.applyPruneDecision(ragId, decisionId, userId, opts);
        }
        return UtilityLedgerService.approveDecision(ragId, decisionId, userId, opts);
    }

    /**
     * Revierte una decisión ejecutada dentro de su ventana vía `DecisionCommandInvoker`.
     */
    static async deshacerDecisionUtilidad(ragId, decisionId, userId, opts = {}) {
        return UtilityLedgerService.undoDecision(ragId, decisionId, userId, opts);
    }

    /**
     * Lista ítems pendientes de conocimiento sin exponer `provenance.user_id` (T7).
     */
    static async listarPendientes(ragId, userId) {
        const config = await UtilityConfigService.getConfig(ragId, userId);
        const items = await PendingKnowledgeItem.listByRag(ragId, 'untested');

        const safe = items.map((rawItem) => {
            const it = rawItem instanceof PendingKnowledgeItem ? rawItem : PendingKnowledgeItem.new(rawItem);
            return {
                id: it.id,
                rag_id: it.rag_id,
                content: it.content,
                lifecycle: it.status,
                state_version: it.state_version ?? 1,
                provenance: {
                    session_id: it.provenance?.session_id || null,
                    origin: it.provenance?.source || 'llm',
                    tool_id: it.provenance?.tool_id || null,
                    source_label: it.provenance?.source_label || null,
                },
                captured_at: it.created_at,
                age_days: Math.round((Date.now() - new Date(it.created_at).getTime()) / 86400000),
                priority: it.provenance?.priority ?? 0,
            };
        });

        return {
            items: safe,
            caps: { maxPending: config.pendingMaxItems, ttlDays: config.pendingExpirationDays },
            captureEnabled: config.autoCaptureEnabled,
        };
    }

    /**
     * Promueve o descarta un ítem pendiente usando el patrón State (`IPendingItemState`)
     * y la RPC atómica `atomic_transition_pending_item`.
     */
    static async gestionarPendiente(ragId, pendingId, operation, userId, opts = {}) {
        await RagNode.verifyOwnership(ragId, userId);
        const item = await PendingKnowledgeItem.findById(pendingId);
        if (!item || item.rag_id !== ragId) {
            const err = new Error('Pendiente no encontrado.');
            err.statusCode = 404;
            throw err;
        }

        const state = PendingItemStateFactory.fromStatus(item.status);
        item.setState(state);
        if (operation === 'promote') {
            if (item.status === 'untested' || item.status === 'flagged') {
                const ctx = await RagExecutionContext.load(ragId, { resolveStoreCredentials: false });
                if (!ctx) {
                    const err = new Error(`RAG o configuración no encontrada: ${ragId}`);
                    err.statusCode = 404;
                    throw err;
                }
                if (
                    (ctx.embedding.provider === 'gemini' || ctx.embedding.provider === 'openai') &&
                    !ctx.embedding.apiKey &&
                    process.env.NODE_ENV !== 'test'
                ) {
                    const err = new Error(
                        `[Embedding Error - ${ctx.embedding.provider}]: API Key de embeddings requerida (BYOK) para promover conocimiento al grafo.`
                    );
                    err.statusCode = 400;
                    err.code = 'BYOK_CREDENTIALS_REQUIRED';
                    throw err;
                }

                // Pre-calcular embedding (role: 'passage') antes de hacer COMMIT en pending_knowledge_items
                const embedding = await Embedder.embedText(ragId, item.content, {
                    provider: ctx.embedding.provider,
                    model: ctx.embedding.model,
                    apiKey: ctx.embedding.apiKey,
                    role: 'passage',
                });

                const result = await state.promote(item, userId, opts);

                // Encolar sincronización al grafo/vector store vía Transactional Outbox (Zero-Secrets R4)
                const contentHash = crypto
                    .createHash('sha256')
                    .update(String(item.content || '').trim(), 'utf8')
                    .digest('hex');
                const targetEngine = String(ctx.dbEngine || 'Neo4j').toLowerCase();
                const vectorId = `pending_${item.id}`;
                const embeddingDim = Array.isArray(embedding) ? embedding.length : null;

                const { data: outboxData, error: outboxErr } = await supabase.rpc('atomic_enqueue_ingestion_outbox', {
                    p_rag_id: ragId,
                    p_data_source_id: null,
                    p_target_engine: targetEngine,
                    p_operation: 'upsert_chunks',
                    p_chunks: [{
                        content_hash: contentHash,
                        vector_id: vectorId,
                        embedding_dimension: embeddingDim,
                        embedding_model_version: ctx.embedding.model || null,
                    }],
                    p_payload: {
                        source: {
                            sourceId: null,
                            name: 'continuous_learning_pending',
                            description: `Promoted pending item ${item.id}`,
                        },
                        chunks: [{
                            chunkId: vectorId,
                            chunk_id: vectorId,
                            vector_id: vectorId,
                            content_hash: contentHash,
                            content: item.content,
                            embedding,
                            source_id: null,
                            contributor_id: item.user_id || null,
                            metadata: {
                                pending_item_id: item.id,
                                validated_by: userId || null,
                                origin: 'continuous_learning_promote',
                            },
                        }],
                    },
                    p_idempotency_key: `promote-pending-${item.id}`,
                    p_embedding_dimension: embeddingDim,
                    p_embedding_model_version: ctx.embedding.model || null,
                });

                if (outboxErr || (outboxData && outboxData.success === false)) {
                    const err = new Error(
                        outboxErr?.message || outboxData?.message || 'Error encolando promoción en rag_sync_outbox.'
                    );
                    err.statusCode = outboxErr ? 500 : 400;
                    throw err;
                }

                // Wake-on-enqueue: arranca la sincronización en <1s (no-op en tests/sin start).
                try {
                    const { ragSyncOutboxWorker } = require('../workers/RagSyncOutboxWorker');
                    ragSyncOutboxWorker.wake();
                } catch (_) {
                    // Non-fatal
                }

                return {
                    ...result,
                    outboxId: outboxData?.outbox_id || null,
                };
            }
            return state.promote(item, userId, opts);
        }
        if (operation === 'discard') {
            return state.discard(item, userId, opts);
        }

        const err = new Error(`Operación no soportada para pendiente: ${operation}`);
        err.statusCode = 400;
        throw err;
    }
}

module.exports = {
    control_GestionarAprendizajeContinuo,
    mapLedgerItem,
};
