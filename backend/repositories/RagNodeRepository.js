'use strict';

/**
 * @file RagNodeRepository.js
 * @description Repositorio para la tabla `rag_nodes`.
 *
 * Centraliza las queries de acceso a datos de nodos RAG,
 * separando la lógica de persistencia de la lógica de negocio
 * en NodeManagerService.
 */

const BaseRepository = require('./BaseRepository');
const {
    RAG_NODE_SUMMARY,
    RAG_NODE_EXECUTION_FIELDS,
    RAG_DASHBOARD_NODE_FIELDS,
    RAG_DASHBOARD_PUBLIC_CONFIG_FIELDS,
    DATA_SOURCE_PUBLIC_FIELDS,
    TOOL_PUBLIC_CARD_FIELDS,
    TOOL_OWNER_CARD_FIELDS,
    EVALUATION_DASHBOARD_FIELDS,
    CAMPAIGN_SAFE_FIELDS,
    RAG_MCP_TOOL_CARD_FIELDS,
} = require('../lib/queryHelpers');

class RagNodeRepository extends BaseRepository {
    constructor() {
        super('rag_nodes', RAG_NODE_SUMMARY);
    }

    /**
     * Verifica que un RAG exista y pertenezca a un usuario.
     * Lanza 404 si no existe y 403 si no es el propietario.
     * @param {string} ragId
     * @param {string} userId
     * @returns {Promise<object>} El nodo RAG
     */
    async verifyOwnership(ragId, userId) {
        const { data, error } = await this.supabase
            .from(this.table)
            .select('id, creator_id')
            .eq('id', ragId)
            .single();

        if (error || !data) {
            const err = new Error(`RAG con ID ${ragId} no encontrado.`);
            err.statusCode = 404;
            throw err;
        }

        if (data.creator_id !== userId) {
            const err = new Error('No tienes permisos para modificar este RAG. Solo el creador puede hacerlo.');
            err.statusCode = 403;
            throw err;
        }

        return data;
    }

    /**
     * Obtiene el creator_id de un RAG (para checks de autorización ligeros).
     * @param {string} ragId
     * @returns {Promise<string|null>}
     */
    async getCreatorId(ragId) {
        const { data, error } = await this.supabase
            .from(this.table)
            .select('creator_id')
            .eq('id', ragId)
            .single();

        if (error && error.code === 'PGRST116') return null;
        this._throwIfError(error, `getCreatorId(${ragId})`);
        return data?.creator_id || null;
    }

    /**
     * Obtiene el resumen de un RAG para listados (sin campos sensibles).
     * @param {string} ragId
     * @returns {Promise<object|null>}
     */
    async findSummaryById(ragId) {
        const { data, error } = await this.supabase
            .from(this.table)
            .select(RAG_NODE_SUMMARY)
            .eq('id', ragId)
            .single();

        if (!error && data) return data;
        if (error && error.code !== 'PGRST116') {
            this._throwIfError(error, `findSummaryById(${ragId})`);
        }

        // Soporte transparente de ruteo por slug (/r/<slug> o chat por slug)
        const bySlug = await this.supabase
            .from(this.table)
            .select(RAG_NODE_SUMMARY)
            .eq('slug', String(ragId || '').toLowerCase())
            .maybeSingle?.();

        if (bySlug && !bySlug.error && bySlug.data) {
            return bySlug.data;
        }
        return null;
    }

    /**
     * Actualiza un campo específico de un RAG.
     * @param {string} ragId
     * @param {object} updates
     * @returns {Promise<void>}
     */
    async update(ragId, updates) {
        await this.updateBy('id', ragId, updates);
    }

    /**
     * Obtiene datos ligeros de un RAG para inferencia (sin campos pesados).
     * @param {string} ragId
     * @returns {Promise<object|null>}
     */
    async findByIdForInference(ragId) {
        const { data, error } = await this.supabase
            .from(this.table)
            .select(RAG_NODE_EXECUTION_FIELDS)
            .eq('id', ragId)
            .single();

        if (!error && data) return data;
        if (error && error.code !== 'PGRST116') {
            this._throwIfError(error, `findByIdForInference(${ragId})`);
        }

        const bySlug = await this.supabase
            .from(this.table)
            .select(RAG_NODE_EXECUTION_FIELDS)
            .eq('slug', String(ragId || '').toLowerCase())
            .maybeSingle?.();

        return (bySlug && !bySlug.error && bySlug.data) ? bySlug.data : null;
    }

    /**
     * Obtiene los forks públicos de un RAG padre (o los privados del propio solicitante).
     * Protegido por `RagVisibilityAccessProxy.assertCanRead` en el control (anti-IDOR).
     *
     * @param {string} parentRagId
     * @param {string|null} [requestingUserId=null]
     * @returns {Promise<object[]>}
     */
    async findPublicForksByParent(parentRagId, requestingUserId = null) {
        const selectFields = 'id, slug, creator_id, title, short_description, category, status, visibility, stars, forks, created_at, updated_at, creator:users!creator_id (id, username, avatar_seed, avatar_style, avatar_url)';

        const { data, error } = await this.supabase
            .from(this.table)
            .select(selectFields)
            .eq('parent_rag_id', parentRagId)
            .order('created_at', { ascending: false });

        this._throwIfError(error, `findPublicForksByParent(${parentRagId})`);

        const all = data || [];
        const visible = all.filter(
            (f) => f.visibility === 'public' || (Boolean(requestingUserId) && f.creator_id === requestingUserId)
        );

        const forksMap = {};
        const ids = visible.map((f) => f.id).filter(Boolean);
        if (ids.length > 0) {
            const { data: forkCounts, error: rpcError } = await this.supabase.rpc('get_fork_counts', { p_rag_ids: ids });
            if (!rpcError && Array.isArray(forkCounts)) {
                forkCounts.forEach((f) => { forksMap[f.rag_id] = Number(f.fork_count) || 0; });
            }
        }

        return visible.map((rag) => ({ ...rag, forks: forksMap[rag.id] || 0 }));
    }

    /**
     * Normaliza la configuración pública del dashboard de forma dual:
     *   - Compatible con `MockQueryBuilder` de Jest (donde `.select()` se ignora
     *     y `config.advanced` llega ya como objeto anidado).
     *   - Compatible con PostgREST real (donde los alias `adv_*` se proyectan a
     *     nivel raíz y se reconstruye `advanced` únicamente con claves no nulas).
     *
     * @param {object|object[]|null} rawConfig
     * @returns {object|null}
     */
    normalizeDashboardPublicConfig(rawConfig) {
        if (!rawConfig) return null;
        const cfg = Array.isArray(rawConfig) ? rawConfig[0] : rawConfig;
        if (!cfg || typeof cfg !== 'object') return cfg || null;

        if (cfg.advanced && typeof cfg.advanced === 'object') {
            return {
                id: cfg.id,
                inference_model: cfg.inference_model,
                embedding_model: cfg.embedding_model,
                privacy_mode: cfg.privacy_mode,
                advanced: cfg.advanced,
            };
        }

        const advanced = {};
        if (cfg.adv_pricingModel !== null && cfg.adv_pricingModel !== undefined) {
            advanced.pricingModel = cfg.adv_pricingModel;
        }
        if (cfg.adv_pricePerCall !== null && cfg.adv_pricePerCall !== undefined) {
            advanced.pricePerCall = cfg.adv_pricePerCall;
        }
        if (cfg.adv_license !== null && cfg.adv_license !== undefined) {
            advanced.license = cfg.adv_license;
        }
        if (cfg.adv_isAgnostic !== null && cfg.adv_isAgnostic !== undefined) {
            advanced.isAgnostic = cfg.adv_isAgnostic;
        }
        if (cfg.adv_dailyChatLimitPerUser !== null && cfg.adv_dailyChatLimitPerUser !== undefined) {
            advanced.dailyChatLimitPerUser = cfg.adv_dailyChatLimitPerUser;
        }
        if (cfg.adv_ingestionProvider != null || cfg.adv_ingestionModel != null) {
            const ingestionModel = {};
            if (cfg.adv_ingestionProvider != null) {
                ingestionModel.provider = cfg.adv_ingestionProvider;
            }
            if (cfg.adv_ingestionModel != null) {
                ingestionModel.model = cfg.adv_ingestionModel;
            }
            advanced.ingestionModel = ingestionModel;
        }

        return {
            id: cfg.id,
            inference_model: cfg.inference_model,
            embedding_model: cfg.embedding_model,
            privacy_mode: cfg.privacy_mode,
            advanced,
        };
    }

    /**
     * Obtiene las filas públicas del dashboard sin `SELECT *` ni credenciales.
     * No filtra `tools.status` en SQL para preservar compatibilidad con `MockQueryBuilder`
     * y no excluir nodos sin herramientas.
     *
     * @returns {Promise<object[]>}
     */
    async findPublicDashboardRows() {
        const selectFields = `
            ${RAG_DASHBOARD_NODE_FIELDS},
            creator:users!creator_id (id, username, avatar_style, avatar_seed, avatar_url),
            config:rag_configs (${RAG_DASHBOARD_PUBLIC_CONFIG_FIELDS}),
            dataSources:data_sources (${DATA_SOURCE_PUBLIC_FIELDS}),
            tools:tools (${TOOL_PUBLIC_CARD_FIELDS})
        `;

        const { data, error } = await this.supabase
            .from(this.table)
            .select(selectFields)
            .eq('visibility', 'public')
            .order('created_at', { ascending: false });

        this._throwIfError(error, 'findPublicDashboardRows');

        return (data || []).map((row) => ({
            ...row,
            config: this.normalizeDashboardPublicConfig(row.config),
            dataSources: Array.isArray(row.dataSources)
                ? row.dataSources.filter((ds) => ds?.status !== 'uploading')
                : row.dataSources,
        }));
    }

    /**
     * Obtiene los nodos RAG de un creador específico proyectando únicamente
     * `RAG_DASHBOARD_PUBLIC_CONFIG_FIELDS` (cero `SELECT *`, cero credenciales).
     * Incluye RAGs privados solo cuando `includePrivate === true` (owner autenticado).
     *
     * @param {string} creatorId
     * @param {{ includePrivate?: boolean }} [options]
     * @returns {Promise<object[]>}
     */
    async findByCreatorId(creatorId, { includePrivate = false } = {}) {
        if (!creatorId) return [];

        const selectFields = `
            ${RAG_DASHBOARD_NODE_FIELDS},
            creator:users!creator_id (id, username, avatar_style, avatar_seed, avatar_url),
            config:rag_configs (${RAG_DASHBOARD_PUBLIC_CONFIG_FIELDS}),
            dataSources:data_sources (${DATA_SOURCE_PUBLIC_FIELDS}),
            tools:tools (${TOOL_PUBLIC_CARD_FIELDS})
        `;

        let query = this.supabase
            .from(this.table)
            .select(selectFields)
            .eq('creator_id', creatorId);

        if (!includePrivate) {
            query = query.eq('visibility', 'public');
        }

        const { data, error } = await query.order('created_at', { ascending: false });

        this._throwIfError(error, `findByCreatorId(${creatorId})`);

        return (data || []).map((row) => ({
            ...row,
            config: this.normalizeDashboardPublicConfig(row.config),
            dataSources: Array.isArray(row.dataSources)
                ? row.dataSources.filter((ds) => ds?.status !== 'uploading')
                : row.dataSources,
        }));
    }

    /**
     * Obtiene todos los nodos RAG (públicos y privados) pertenecientes a un propietario
     * para superponer su vista `{ isOwner: true }` sobre el snapshot público cacheado.
     *
     * @param {string} ownerUserId
     * @returns {Promise<object[]>}
     */
    async findOwnedDashboardRows(ownerUserId) {
        if (!ownerUserId) return [];

        const selectFields = `
            ${RAG_DASHBOARD_NODE_FIELDS},
            creator:users!creator_id (id, username, avatar_style, avatar_seed, avatar_url),
            config:rag_configs (id, inference_model, embedding_model, advanced, privacy_mode),
            dataSources:data_sources (${DATA_SOURCE_PUBLIC_FIELDS}, error),
            tools:tools (${TOOL_OWNER_CARD_FIELDS})
        `;

        const { data, error } = await this.supabase
            .from(this.table)
            .select(selectFields)
            .eq('creator_id', ownerUserId)
            .order('created_at', { ascending: false });

        this._throwIfError(error, `findOwnedDashboardRows(${ownerUserId})`);
        return data || [];
    }

    /**
     * Obtiene en un único `Promise.all` paralelo los mapas de enriquecimiento
     * del dashboard (forks, evaluaciones, campañas y MCPs comunitarios).
     *
     * @param {string[]} ragIds
     * @returns {Promise<{ forksMap: object, evalMap: object, campaignMap: object, mcpMap: object }>}
     */
    async fetchDashboardEnrichmentMaps(ragIds) {
        if (!Array.isArray(ragIds) || ragIds.length === 0) {
            return { forksMap: {}, evalMap: {}, campaignMap: {}, mcpMap: {} };
        }

        const [forkRes, evalRes, campaignRes, mcpRes] = await Promise.all([
            this.supabase.rpc('get_fork_counts', { p_rag_ids: ragIds }),
            this.supabase
                .from('rag_evaluation_results')
                .select(EVALUATION_DASHBOARD_FIELDS)
                .in('resource_id', ragIds)
                .eq('resource_type', 'rag')
                .order('evaluated_at', { ascending: false }),
            this.supabase
                .from('campaigns')
                .select(CAMPAIGN_SAFE_FIELDS)
                .in('rag_id', ragIds)
                .order('created_at', { ascending: false }),
            this.supabase
                .from('rag_mcp_tools')
                .select(RAG_MCP_TOOL_CARD_FIELDS)
                .in('rag_id', ragIds)
                .eq('is_active', true),
        ]);

        const forksMap = {};
        if (!forkRes?.error && Array.isArray(forkRes?.data)) {
            forkRes.data.forEach((f) => {
                forksMap[f.rag_id] = Number(f.fork_count) || 0;
            });
        }

        const evalMap = {};
        if (Array.isArray(evalRes?.data)) {
            evalRes.data.forEach((r) => {
                if (!evalMap[r.resource_id]) evalMap[r.resource_id] = [];
                evalMap[r.resource_id].push(r);
            });
        }

        // Ordenado por created_at DESC: nunca sobrescribe una campaña más nueva con una vieja;
        // si la más reciente no es 'active', prioriza la 'active' más reciente.
        const campaignMap = {};
        if (Array.isArray(campaignRes?.data)) {
            campaignRes.data.forEach((c) => {
                if (!campaignMap[c.rag_id]) {
                    campaignMap[c.rag_id] = c;
                } else if (c.status === 'active' && campaignMap[c.rag_id].status !== 'active') {
                    campaignMap[c.rag_id] = c;
                }
            });
        }

        const mcpMap = {};
        if (Array.isArray(mcpRes?.data)) {
            mcpRes.data.forEach((assoc) => {
                if (!assoc?.mcp_nodes) return;
                if (!mcpMap[assoc.rag_id]) mcpMap[assoc.rag_id] = [];
                mcpMap[assoc.rag_id].push(assoc.mcp_nodes);
            });
        }

        return { forksMap, evalMap, campaignMap, mcpMap };
    }
}

module.exports = new RagNodeRepository();
