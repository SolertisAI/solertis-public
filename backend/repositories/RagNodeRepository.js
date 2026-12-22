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
const { RAG_NODE_SUMMARY, RAG_NODE_EXECUTION_FIELDS } = require('../lib/queryHelpers');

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
}

module.exports = new RagNodeRepository();
