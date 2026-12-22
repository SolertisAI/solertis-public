'use strict';

/**
 * @file FeedbackGuardChain.js
 * @description Cadena de Responsabilidad (GoF Chain of Responsibility) para CU16:
 *   `RagVisibilityGuard` → `FeedbackDeduplicationGuard`.
 *
 * - `RagVisibilityGuard`: valida que el `ragId` exista y que el usuario tenga derecho
 *   a interactuar (`visibility === 'public' || creator_id === userId`).
 * - `FeedbackDeduplicationGuard`: anti-spam de baja latencia vía `RedisCache.checkAndSetDedupKey`
 *   y soporte para detección de duplicados persistentes (respaldado en BD por el índice
 *   único parcial `uq_utility_signals_user_feedback` → `23505` -> `409 Conflict`).
 */

const ragNodeRepository = require('../../repositories/RagNodeRepository');
const redisCache = require('../../lib/redisCache');

const DEFAULT_RAG_DEDUP_TTL_SECONDS = 86400; // 24h
const DEFAULT_DOCS_DEDUP_TTL_SECONDS = 3600; // 1h

class IFeedbackGuard {
    constructor() {
        /** @type {IFeedbackGuard|null} */
        this.nextGuard = null;
    }

    /**
     * Enlaza el siguiente eslabón de la cadena.
     * @param {IFeedbackGuard} guard
     * @returns {IFeedbackGuard}
     */
    setNext(guard) {
        this.nextGuard = guard;
        return guard;
    }

    /**
     * Valida el contexto actual y delega al siguiente eslabón si existe.
     * @param {object} context
     * @returns {Promise<{allowed:boolean}>}
     */
    async validate(context) {
        if (this.nextGuard) {
            return this.nextGuard.validate(context);
        }
        return { allowed: true };
    }
}

/**
 * Valida que el nodo RAG exista y sea accesible por el usuario (`public` o creador).
 */
class RagVisibilityGuard extends IFeedbackGuard {
    /**
     * @param {object} [deps]
     * @param {object} [deps.ragNodeRepository]
     * @param {function} [deps.getRagNodeVisibility]
     */
    constructor(deps = {}) {
        super();
        this.ragNodeRepository = deps.ragNodeRepository || ragNodeRepository;
        this.getRagNodeVisibility = deps.getRagNodeVisibility || null;
    }

    /**
     * @param {{ragId:string, userId:string, channel?:string}} context
     */
    async validate(context) {
        if (context?.channel === 'docs') {
            return super.validate(context);
        }

        const { ragId, userId } = context || {};
        if (!ragId) {
            const err = new Error('ragId es requerido.');
            err.statusCode = 400;
            throw err;
        }

        const ragNode = this.getRagNodeVisibility
            ? await this.getRagNodeVisibility(ragId)
            : await this.ragNodeRepository.findSummaryById(ragId);

        if (!ragNode) {
            const err = new Error('Acceso denegado al nodo RAG.');
            err.statusCode = 403;
            err.code = 'RAG_ACCESS_DENIED';
            throw err;
        }

        const isPublic = ragNode.visibility === 'public';
        const isOwner = Boolean(userId && ragNode.creator_id && ragNode.creator_id === userId);

        if (!isPublic && !isOwner) {
            const err = new Error('Acceso denegado al nodo RAG.');
            err.statusCode = 403;
            err.code = 'RAG_ACCESS_DENIED';
            throw err;
        }

        context.ragNode = ragNode;
        return super.validate(context);
    }
}

/**
 * Anti-spam y deduplicación vía `RedisCache.checkAndSetDedupKey`.
 * También expone helper `isUniqueViolation(err)` para mapear Postgres `23505`
 * (índice `uq_utility_signals_user_feedback`) a `409 Conflict`.
 */
class FeedbackDeduplicationGuard extends IFeedbackGuard {
    /**
     * @param {object} [deps]
     * @param {object} [deps.redisCache]
     * @param {number} [deps.ragTtlSeconds]
     * @param {number} [deps.docsTtlSeconds]
     */
    constructor(deps = {}) {
        super();
        this.redisCache = deps.redisCache || redisCache;
        this.ragTtlSeconds = deps.ragTtlSeconds || DEFAULT_RAG_DEDUP_TTL_SECONDS;
        this.docsTtlSeconds = deps.docsTtlSeconds || DEFAULT_DOCS_DEDUP_TTL_SECONDS;
    }

    /**
     * Construye la clave de deduplicación según el canal.
     * @param {object} context
     * @returns {{dedupKey:string, ttlSeconds:number, statusCode:number, message:string}}
     */
    _buildDedupSpec(context) {
        if (context?.channel === 'docs') {
            const actor = context.userId || 'anon';
            const pagePath = context.pagePath || '/docs';
            return {
                dedupKey: `docfb:${actor}:${pagePath}`,
                ttlSeconds: this.docsTtlSeconds,
                statusCode: 429,
                message: 'Ya enviaste feedback reciente para esta página.',
            };
        }

        const { ragId, userId, itemId, signalKey = 'S5' } = context || {};
        return {
            dedupKey: `fb:${ragId}:${userId || 'anon'}:${String(itemId)}:${signalKey}`,
            ttlSeconds: this.ragTtlSeconds,
            statusCode: 409,
            message: 'Feedback ya registrado para este ítem.',
        };
    }

    /**
     * @param {object} context
     */
    async validate(context) {
        const spec = this._buildDedupSpec(context);
        const isNewKey = await this.redisCache.checkAndSetDedupKey(spec.dedupKey, spec.ttlSeconds);

        if (!isNewKey) {
            const err = new Error(spec.message);
            err.statusCode = spec.statusCode;
            err.code = spec.statusCode === 409 ? 'DUPLICATE_FEEDBACK' : 'FEEDBACK_RATE_LIMITED';
            throw err;
        }

        context.dedupKey = spec.dedupKey;
        return super.validate(context);
    }

    /**
     * Detecta si un error de Supabase/PostgreSQL corresponde a violación de unicidad (`23505`)
     * sobre `uq_utility_signals_user_feedback`.
     * @param {Error|object} err
     * @returns {boolean}
     */
    static isUniqueViolation(err) {
        if (!err) return false;
        const code = err.code || err.cause?.code;
        if (code === '23505') return true;
        const msg = String(err.message || '');
        return msg.includes('23505')
            || msg.includes('uq_utility_signals_user_feedback')
            || msg.includes('duplicate key value violates unique constraint');
    }

    /**
     * Convierte un error `23505` en un error HTTP `409 Conflict` estándar.
     * @returns {Error}
     */
    static createConflictError() {
        const err = new Error('Feedback ya registrado para este ítem.');
        err.statusCode = 409;
        err.code = 'DUPLICATE_FEEDBACK';
        return err;
    }
}

/**
 * Construye la cadena por defecto para feedback RAG:
 * `RagVisibilityGuard` → `FeedbackDeduplicationGuard`.
 * @param {object} [deps]
 * @returns {RagVisibilityGuard}
 */
function createRagFeedbackGuardChain(deps = {}) {
    const visibilityGuard = new RagVisibilityGuard(deps);
    const dedupGuard = new FeedbackDeduplicationGuard(deps);
    visibilityGuard.setNext(dedupGuard);
    return visibilityGuard;
}

module.exports = {
    IFeedbackGuard,
    RagVisibilityGuard,
    FeedbackDeduplicationGuard,
    createRagFeedbackGuardChain,
};
