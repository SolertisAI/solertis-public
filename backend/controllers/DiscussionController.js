"use strict";

/**
 * @file DiscussionController.js
 * @description Adaptador HTTP delgado para discusiones comunitarias (CU13).
 * Delega la lógica de negocio, visibilidad anti-IDOR, paginación y RPC atómica
 * `atomic_add_discussion_reply` a la fachada BCE `control_GestionarComunidadRAG`.
 */

const controlGestionarComunidadRAG = require('../controls/control_GestionarComunidadRAG');
const { extractOptionalUserId } = require('../lib/securityHelpers');

function handleControlError(error, res, next) {
    if (error && error.statusCode && error.statusCode >= 400 && error.statusCode < 500) {
        return res.status(error.statusCode).json({ message: error.message });
    }
    return next(error);
}

class DiscussionController {
    /**
     * GET /api/rags/:id/discussions?limit=25&offset=0
     * Obtener discusiones de un nodo RAG con paginación.
     */
    static async getDiscussions(req, res, next) {
        try {
            const { id: ragId } = req.params;
            const requesterId = await extractOptionalUserId(req);
            const { limit, offset } = req.query || {};

            const { items, pagination } = await controlGestionarComunidadRAG.listarDiscusionesPaginadas(
                ragId,
                requesterId,
                { limit, offset }
            );

            return res.status(200).json({
                message: "Discusiones recuperadas exitosamente",
                data: items,
                pagination,
            });
        } catch (error) {
            return handleControlError(error, res, next);
        }
    }

    /**
     * POST /api/rags/:id/discussions
     * Crear una nueva discusión.
     */
    static async createDiscussion(req, res, next) {
        try {
            const { id: ragId } = req.params;
            const { title, description, tags } = req.body;
            const userId = req.user.id;

            const data = await controlGestionarComunidadRAG.crearDiscusion(ragId, userId, {
                title,
                description,
                tags,
            });

            return res.status(201).json({
                message: "Discusión creada exitosamente",
                data,
            });
        } catch (error) {
            return handleControlError(error, res, next);
        }
    }

    /**
     * GET /api/discussions/:discussionId?limit=25&offset=0
     * Obtener una discusión y sus comentarios paginados.
     */
    static async getDiscussionDetail(req, res, next) {
        try {
            const { discussionId } = req.params;
            const requesterId = await extractOptionalUserId(req);
            const { limit, offset } = req.query || {};

            const { discussion, comments, pagination } =
                await controlGestionarComunidadRAG.obtenerDetalleDiscusion(
                    discussionId,
                    requesterId,
                    { limit, offset }
                );

            return res.status(200).json({
                message: "Detalle recuperado exitosamente",
                data: {
                    discussion,
                    comments,
                },
                pagination,
            });
        } catch (error) {
            return handleControlError(error, res, next);
        }
    }

    /**
     * POST /api/discussions/:discussionId/comments
     * Agregar un comentario a una discusión de forma atómica (`atomic_add_discussion_reply`).
     */
    static async addComment(req, res, next) {
        try {
            const { discussionId } = req.params;
            const { content } = req.body;
            const userId = req.user.id;

            const { reply, replies_count } =
                await controlGestionarComunidadRAG.crearRespuestaDiscusion(
                    discussionId,
                    userId,
                    content
                );

            return res.status(201).json({
                message: "Comentario agregado exitosamente",
                data: reply,
                replies_count,
            });
        } catch (error) {
            return handleControlError(error, res, next);
        }
    }

    /**
     * POST /api/discussions/:discussionId/vote
     * Votar en una discusión (Like).
     */
    static async toggleVote(req, res, next) {
        try {
            const { discussionId } = req.params;
            const userId = req.user.id;

            const result = await controlGestionarComunidadRAG.ejecutarToggleReaccion(
                null,
                discussionId,
                'discussion_vote',
                userId,
                { clientIp: req.ip }
            );

            return res.status(200).json({
                message: result.message || (result.voted ? "Voto agregado" : "Voto removido"),
                votes: result.votes,
                voted: result.voted,
            });
        } catch (error) {
            return handleControlError(error, res, next);
        }
    }
}

module.exports = DiscussionController;
