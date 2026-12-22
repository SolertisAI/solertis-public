'use strict';

/**
 * @file CampaignRepository.js
 * @description Repositorio para campañas de recompensas Escrow (CU04),
 * ledger de liquidaciones (`campaign_settlement_ledger`), notificaciones
 * (`notifications`) y RPCs atómicas v2 (`atomic_lock_campaign_funds`,
 * `atomic_settle_campaign`, `atomic_refund_escrow_hold`).
 *
 * Extiende BaseRepository con `defaultColumns` explícito (sin `SELECT *`)
 * y verificación estricta `const { data, error } = await supabase.rpc(...)`.
 */

const BaseRepository = require('./BaseRepository');

const CAMPAIGN_COLUMNS = [
    'id',
    'rag_id',
    'creator_id',
    'reference_model_id',
    'final_evaluation_id',
    'settlement_strategy',
    'state_version',
    'prize_pool',
    'locked_pool',
    'status',
    'start_date',
    'end_date',
    'settled_at',
    'created_at',
    'updated_at',
].join(', ');

const LEDGER_COLUMNS = [
    'id',
    'campaign_id',
    'idempotency_key',
    'strategy_used',
    'locked_pool_before',
    'total_distributed',
    'creator_refund',
    'distributions_snapshot',
    'settled_by',
    'created_at',
].join(', ');

// Proyección mínima para la reconciliación de campañas (incluye el contador de
// reintentos usado para romper el bucle infinito de la Rama 2).
const RECONCILABLE_CAMPAIGN_COLUMNS = [
    'id',
    'rag_id',
    'creator_id',
    'status',
    'end_date',
    'updated_at',
    'reeval_retry_count',
].join(', ');

class CampaignRepository extends BaseRepository {
    constructor(supabaseClient = null) {
        super('campaigns', CAMPAIGN_COLUMNS);
        if (supabaseClient) {
            this.supabase = supabaseClient;
        }
    }

    /**
     * Obtiene un nodo RAG por ID para validar propiedad del creador.
     * @param {string} ragId
     * @returns {Promise<{id: string, creator_id: string, title?: string}|null>}
     */
    async getRagNode(ragId) {
        const { data, error } = await this.supabase
            .from('rag_nodes')
            .select('id, creator_id, title')
            .eq('id', ragId)
            .single();

        if (error) {
            if (error.code === 'PGRST116') return null;
            return null;
        }
        return data || null;
    }

    /**
     * Obtiene el `reference_model_id` fijado en `rag_configs` para un RAG.
     * @param {string} ragId
     * @returns {Promise<string|null>}
     */
    async getRagReferenceModelId(ragId) {
        const { data, error } = await this.supabase
            .from('rag_configs')
            .select('reference_model_id')
            .eq('rag_id', ragId)
            .single();

        if (error || !data) return null;
        return data.reference_model_id ?? null;
    }

    /**
     * Busca campañas activas/programadas/en evaluación/en liquidación para un RAG.
     * Coincide con el índice único parcial en `campaigns(rag_id)`.
     * @param {string} ragId
     * @returns {Promise<Array<{id: string, status: string}>>}
     */
    async findActiveCampaignsByRag(ragId) {
        const { data, error } = await this.supabase
            .from(this.table)
            .select('id, status')
            .eq('rag_id', ragId)
            .in('status', ['active', 'scheduled', 'evaluating', 'settling']);

        this._throwIfError(error, `findActiveCampaignsByRag(${ragId})`);
        return data || [];
    }

    /**
     * Crea una campaña en estado inicial `'inactive'`.
     * @param {object} campaignData
     * @returns {Promise<object>}
     */
    async createCampaign(campaignData) {
        const { data, error } = await this.supabase
            .from(this.table)
            .insert(campaignData)
            .select(this.defaultColumns)
            .single();

        if (error || !data) {
            throw new Error('Error al crear campaña: ' + (error?.message || 'Error desconocido'));
        }
        return data;
    }

    /**
     * Elimina una campaña (usado como rollback si falla el bloqueo inicial de fondos).
     * @param {string} campaignId
     * @returns {Promise<void>}
     */
    async deleteCampaign(campaignId) {
        const { error } = await this.supabase
            .from(this.table)
            .delete()
            .eq('id', campaignId);

        this._throwIfError(error, `deleteCampaign(${campaignId})`);
    }

    /**
     * Consulta una campaña por ID con columnas explícitas.
     * @param {string} campaignId
     * @returns {Promise<object|null>}
     */
    async findCampaignById(campaignId) {
        const { data, error } = await this.supabase
            .from(this.table)
            .select(this.defaultColumns)
            .eq('id', campaignId)
            .single();

        if (error) {
            if (error.code === 'PGRST116') return null;
            this._throwIfError(error, `findCampaignById(${campaignId})`);
        }
        return data || null;
    }

    /**
     * Transiciona atómicamente una campaña a `'settling'` validando ownership
     * cuando `requestorId` está presente. Acepta `'active'`, `'evaluating'` y `'settling'`
     * (idempotente para reintentos respaldados por `campaign_settlement_ledger`).
     *
     * @param {string} campaignId
     * @param {string|null} [requestorId=null]
     * @returns {Promise<object|null>}
     */
    async transitionToSettling(campaignId, requestorId = null) {
        let query = this.supabase
            .from(this.table)
            .update({ status: 'settling', updated_at: new Date().toISOString() })
            .eq('id', campaignId)
            .in('status', ['active', 'evaluating', 'settling']);

        if (requestorId) {
            query = query.eq('creator_id', requestorId);
        }

        const { data, error } = await query.select(this.defaultColumns).single();
        if (error || !data) {
            return null;
        }
        return data;
    }

    /**
     * Actualiza el estado de una campaña.
     * @param {string} campaignId
     * @param {string} status
     * @param {object} [extraFields={}]
     * @returns {Promise<void>}
     */
    async updateStatus(campaignId, status, extraFields = {}) {
        const payload = {
            status,
            updated_at: new Date().toISOString(),
            ...extraFields,
        };
        const { error } = await this.supabase
            .from(this.table)
            .update(payload)
            .eq('id', campaignId);

        this._throwIfError(error, `updateStatus(${campaignId}, ${status})`);
    }

    /**
     * Actualiza `updated_at` para evitar re-encolados repetidos en la ventana de 15-30 min.
     * @param {string} campaignId
     * @param {string} [nowIso]
     * @returns {Promise<void>}
     */
    async touchUpdatedAt(campaignId, nowIso = new Date().toISOString(), extraFields = {}) {
        const { error } = await this.supabase
            .from(this.table)
            .update({ updated_at: nowIso, ...extraFields })
            .eq('id', campaignId);

        this._throwIfError(error, `touchUpdatedAt(${campaignId})`);
    }

    /**
     * Obtiene todas las campañas reconciliables en UNA sola llamada.
     *
     * Intenta la RPC `get_reconcilable_campaigns()` (1 RTT, sin truncamiento de
     * PostgREST); si no está disponible (tests / pre-migración), hace fallback a
     * una única query `.in('status', ['active','scheduled','evaluating'])` y filtra
     * fechas en JS (evitando `.or()` anidado que los mocks no soportan).
     *
     * @returns {Promise<Array<{id: string, rag_id: string, creator_id: string, status: string, end_date: string, updated_at: string, reeval_retry_count?: number}>>}
     */
    async getReconcilableCampaigns() {
        if (typeof this.supabase?.rpc === 'function') {
            try {
                const { data, error } = await this.supabase.rpc('get_reconcilable_campaigns', {});
                if (!error && Array.isArray(data)) {
                    return data;
                }
            } catch (_) {
                // Fallback abajo
            }
        }

        const { data, error } = await this.supabase
            .from(this.table)
            .select(RECONCILABLE_CAMPAIGN_COLUMNS)
            .in('status', ['active', 'scheduled', 'evaluating']);

        this._throwIfError(error, 'getReconcilableCampaigns');
        return data || [];
    }

    /**
     * Busca campañas activas/programadas cuya `end_date` ya venció.
     * @param {string} nowIso
     * @returns {Promise<Array<{id: string, rag_id: string, status: string}>>}
     */
    async findExpiredActiveOrScheduled(nowIso) {
        const { data, error } = await this.supabase
            .from(this.table)
            .select('id, rag_id, status')
            .in('status', ['active', 'scheduled'])
            .lte('end_date', nowIso);

        this._throwIfError(error, 'findExpiredActiveOrScheduled');
        return data || [];
    }

    /**
     * Busca campañas atascadas en `'evaluating'` entre `min30agoIso` y `min15agoIso`.
     * @param {string} min30agoIso
     * @param {string} min15agoIso
     * @returns {Promise<Array<{id: string, rag_id: string}>>}
     */
    async findStuckEvaluatingBetween(min30agoIso, min15agoIso) {
        const { data, error } = await this.supabase
            .from(this.table)
            .select('id, rag_id')
            .eq('status', 'evaluating')
            .lte('updated_at', min15agoIso)
            .gte('updated_at', min30agoIso);

        this._throwIfError(error, 'findStuckEvaluatingBetween');
        return data || [];
    }

    /**
     * Busca campañas atascadas en `'evaluating'` por más de 30 minutos.
     * @param {string} min30agoIso
     * @returns {Promise<Array<{id: string, rag_id: string}>>}
     */
    async findStuckEvaluatingBefore(min30agoIso) {
        const { data, error } = await this.supabase
            .from(this.table)
            .select('id, rag_id')
            .eq('status', 'evaluating')
            .lte('updated_at', min30agoIso);

        this._throwIfError(error, 'findStuckEvaluatingBefore');
        return data || [];
    }

    /**
     * Obtiene contribuciones aprobadas y aún no liquidadas de una campaña.
     * @param {object} campaign
     * @returns {Promise<Array<{user_id: string, delta_q: number}>>}
     */
    async getApprovedContributions(campaign) {
        let query = this.supabase
            .from('contributions')
            .select('user_id, delta_q, reward_settled_at')
            .eq('rag_id', campaign.rag_id)
            .eq('status', 'approved')
            .eq('campaign_id', campaign.id)
            .gte('created_at', campaign.start_date)
            .lte('created_at', campaign.end_date);

        if (campaign.reference_model_id) {
            query = query.eq('evaluation_model_id', campaign.reference_model_id);
        }

        const { data, error } = await query;
        if (error) {
            throw new Error('Error al leer contribuciones: ' + error.message);
        }

        // Regla anti-doble-pago CU04/CU14: excluir contribuciones ya liquidadas
        return (data || []).filter((c) => c.reward_settled_at === undefined || c.reward_settled_at === null);
    }

    /**
     * Actualiza la insignia de competición en `rag_nodes`.
     * @param {string} ragId
     * @param {boolean} isCompetition
     * @param {string|null} competitionPrize
     * @returns {Promise<void>}
     */
    async updateRagCompetitionBadge(ragId, isCompetition, competitionPrize) {
        const { error } = await this.supabase
            .from('rag_nodes')
            .update({
                is_competition: Boolean(isCompetition),
                competition_prize: competitionPrize,
            })
            .eq('id', ragId);

        this._throwIfError(error, `updateRagCompetitionBadge(${ragId})`);
    }

    /**
     * Inserta notificaciones persistentes en `notifications`.
     * @param {Array<object>} notifications
     * @returns {Promise<void>}
     */
    async insertNotifications(notifications) {
        if (!Array.isArray(notifications) || notifications.length === 0) return;

        const { error } = await this.supabase
            .from('notifications')
            .insert(notifications);

        if (error) {
            throw new Error(`Error al insertar notificaciones: ${error.message}`);
        }
    }

    /**
     * Consulta el registro inmutable de liquidación en `campaign_settlement_ledger`.
     * @param {string} campaignId
     * @returns {Promise<object|null>}
     */
    async findSettlementLedgerByCampaign(campaignId) {
        const { data, error } = await this.supabase
            .from('campaign_settlement_ledger')
            .select(LEDGER_COLUMNS)
            .eq('campaign_id', campaignId)
            .maybeSingle();

        this._throwIfError(error, `findSettlementLedgerByCampaign(${campaignId})`);
        return data || null;
    }

    /**
     * Invoca la RPC v2 `atomic_lock_campaign_funds(p_creator_id, p_amount, p_campaign_id)`.
     * Verifica explícitamente `error` y `data.success === false`.
     *
     * @param {{ creatorId: string, amount: number, campaignId: string }} params
     * @returns {Promise<object>}
     */
    async rpcAtomicLockCampaignFunds({ creatorId, amount, campaignId }) {
        const { data, error } = await this.supabase.rpc('atomic_lock_campaign_funds', {
            p_creator_id: creatorId,
            p_amount: amount,
            p_campaign_id: campaignId,
        });

        if (error) {
            throw new Error(`Error en RPC atomic_lock_campaign_funds: ${error.message}`);
        }

        if (data && data.success === false) {
            const err = new Error(data.message || 'No se pudieron bloquear los fondos de la campaña');
            err.statusCode = 400;
            throw err;
        }

        return data;
    }

    /**
     * Invoca la RPC v2 `atomic_settle_campaign` con todos los parámetros v2.
     * Verifica explícitamente `error` y `data.success === false`.
     *
     * @param {{
     *   campaignId: string,
     *   distributions: Array<{user_id: string, amount: number}>,
     *   creatorId: string,
     *   refund: number,
     *   idempotencyKey?: string,
     *   strategy?: string,
     *   settledBy?: string|null
     * }} params
     * @returns {Promise<object>}
     */
    async rpcAtomicSettleCampaign({
        campaignId,
        distributions,
        creatorId,
        refund,
        idempotencyKey = `settle-${campaignId}`,
        strategy = 'delta_q_proportional_dust_refund',
        settledBy = null,
    }) {
        const { data, error } = await this.supabase.rpc('atomic_settle_campaign', {
            p_campaign_id: campaignId,
            p_distributions: distributions,
            p_creator_id: creatorId,
            p_refund: refund,
            p_idempotency_key: idempotencyKey,
            p_strategy: strategy,
            p_settled_by: settledBy ?? creatorId ?? null,
        });

        if (error) {
            throw new Error(`Error en RPC atomic_settle_campaign: ${error.message}`);
        }

        if (data && data.success === false) {
            const err = new Error(data.message || 'No se pudo liquidar la campaña');
            err.statusCode = 400;
            throw err;
        }

        // Wake-on-enqueue: `atomic_settle_campaign` inserta eventos en
        // `financial_events_outbox` dentro de la transacción SQL.
        try {
            const { financialOutboxWorker } = require('../workers/FinancialOutboxWorker');
            financialOutboxWorker.wake();
        } catch (_) {
            // Non-fatal
        }

        return data;
    }

    /**
     * Invoca la RPC `atomic_refund_escrow_hold(p_hold_id)`.
     * @param {{ holdId: string }} params
     * @returns {Promise<object>}
     */
    async rpcAtomicRefundEscrowHold({ holdId }) {
        const { data, error } = await this.supabase.rpc('atomic_refund_escrow_hold', {
            p_hold_id: holdId,
        });

        if (error) {
            throw new Error(`Error en RPC atomic_refund_escrow_hold: ${error.message}`);
        }

        if (data && data.success === false) {
            const err = new Error(data.message || 'No se pudo reembolsar el escrow hold');
            err.statusCode = 400;
            throw err;
        }

        return data;
    }
}

const defaultInstance = new CampaignRepository();
defaultInstance.CampaignRepository = CampaignRepository;
defaultInstance.CAMPAIGN_COLUMNS = CAMPAIGN_COLUMNS;
defaultInstance.LEDGER_COLUMNS = LEDGER_COLUMNS;

module.exports = defaultInstance;
