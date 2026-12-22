'use strict';

/**
 * @file RagVisibilityAccessProxy.js
 * @description Patrón Protection Proxy (GoF) anti-IDOR para operaciones de Comunidad RAG (CU13).
 *
 * Unifica la política de acceso `visibility === 'public' || creator_id === requesterId`
 * (equivalente a `assertRagVisibility` en `lib/securityHelpers.js`) en todas las lecturas
 * y escrituras comunitarias (estrellas, fork likes, discusiones, comentarios, scripts y notebooks).
 */

const defaultSupabase = require('../lib/supabase');
const defaultAuditLogService = require('../services/AuditLogService');
const defaultLogger = require('../lib/logger');
const { RagNode } = require('../domain/DomainEntities');

class RagVisibilityAccessProxy {
    /**
     * @param {object} [deps]
     * @param {object} [deps.supabase]
     * @param {object} [deps.auditLogService]
     * @param {object} [deps.logger]
     */
    constructor(deps = {}) {
        this.supabase = deps.supabase || defaultSupabase;
        this.auditLogService = deps.auditLogService || defaultAuditLogService;
        this.logger = deps.logger || defaultLogger;
    }

    /**
     * Evalúa si `requesterUserId` puede acceder al nodo RAG `ragId`.
     * Contrato compatible con `assertRagVisibility(ragId, requesterUserId)`.
     *
     * @param {string} ragId
     * @param {string|null} [requesterUserId=null]
     * @returns {Promise<{ allowed: boolean, status?: number, message?: string, rag?: object }>}
     */
    async checkAccess(ragId, requesterUserId = null) {
        if (!ragId) {
            return { allowed: false, status: 400, message: 'ID de RAG requerido.' };
        }

        const rag = await RagNode.getVisibility(ragId, { supabase: this.supabase });

        if (!rag) {
            return { allowed: false, status: 404, message: 'RAG Node no encontrado.' };
        }

        const isPublic = rag.visibility === 'public';
        const isOwner = Boolean(requesterUserId && rag.creator_id && rag.creator_id === requesterUserId);

        if (isPublic || isOwner) {
            return { allowed: true, rag };
        }

        return {
            allowed: false,
            status: 403,
            message: 'No tienes acceso a este RAG Node privado.',
        };
    }

    /**
     * Verifica permiso de lectura sobre un nodo RAG.
     * Lanza error HTTP 400/403/404 si el acceso es denegado.
     *
     * @param {string} ragId
     * @param {string|null} [requesterUserId=null]
     * @param {object} [auditCtx={}]
     * @returns {Promise<object>} Fila mínima del nodo RAG `{ id, visibility, creator_id }`
     */
    async assertCanRead(ragId, requesterUserId = null, auditCtx = {}) {
        const access = await this.checkAccess(ragId, requesterUserId);
        if (!access.allowed) {
            if (access.status === 403) {
                try {
                    if (this.auditLogService?.logEvent) {
                        await this.auditLogService.logEvent(
                            requesterUserId || null,
                            'RAG_COMMUNITY_IDOR_BLOCKED',
                            ragId || null,
                            auditCtx.clientIp || null,
                            { action: auditCtx.action || 'read' }
                        );
                    }
                } catch (_) {
                    // Best-effort audit logging
                }
            }

            const err = new Error(access.message);
            err.statusCode = access.status;
            err.code =
                access.status === 404
                    ? 'RAG_NOT_FOUND'
                    : access.status === 400
                        ? 'RAG_ID_REQUIRED'
                        : 'RAG_PRIVATE_FORBIDDEN';
            throw err;
        }

        return access.rag;
    }

    /**
     * Verifica permiso de interacción/escritura comunitaria sobre un nodo RAG.
     * Exige usuario autenticado (`requesterUserId`) además de la política de visibilidad.
     *
     * @param {string} ragId
     * @param {string} requesterUserId
     * @param {object} [auditCtx={}]
     * @returns {Promise<object>} Fila mínima del nodo RAG `{ id, visibility, creator_id }`
     */
    async assertCanInteract(ragId, requesterUserId, auditCtx = {}) {
        if (!requesterUserId) {
            const err = new Error('Autenticación requerida para interactuar con la comunidad.');
            err.statusCode = 401;
            err.code = 'AUTH_REQUIRED';
            throw err;
        }

        return this.assertCanRead(ragId, requesterUserId, {
            ...auditCtx,
            action: auditCtx.action || 'interact',
        });
    }

    /**
     * Verifica que el solicitante sea el autor del artefacto (script/notebook)
     * o el creador del nodo RAG propietario.
     *
     * @param {string} ragId
     * @param {{ id: string, user_id: string }} artifact
     * @param {string} requesterUserId
     * @param {string} [artifactLabel='artifact']
     * @returns {Promise<object>} Fila del nodo RAG
     */
    async assertCanDeleteArtifact(ragId, artifact, requesterUserId, artifactLabel = 'artifact') {
        const rag = await this.assertCanInteract(ragId, requesterUserId, { action: `delete_${artifactLabel}` });
        if (!artifact) {
            const err = new Error(`${artifactLabel} not found`);
            err.statusCode = 404;
            err.code = 'ARTIFACT_NOT_FOUND';
            throw err;
        }

        if (artifact.user_id !== requesterUserId && rag.creator_id !== requesterUserId) {
            const err = new Error(`Forbidden: not the ${artifactLabel} uploader or RAG owner`);
            err.statusCode = 403;
            err.code = 'ARTIFACT_DELETE_FORBIDDEN';
            throw err;
        }

        return rag;
    }
}

const ragVisibilityAccessProxy = new RagVisibilityAccessProxy();

module.exports = {
    RagVisibilityAccessProxy,
    ragVisibilityAccessProxy,
};
