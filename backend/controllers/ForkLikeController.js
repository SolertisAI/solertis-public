"use strict";

/**
 * @file ForkLikeController.js
 * @description Adaptador HTTP delgado para likes de forks (CU13).
 * Delega visibilidad anti-IDOR y toggle atómico (`atomic_toggle_fork_like`)
 * a la fachada BCE `control_GestionarComunidadRAG`.
 *
 * Endpoints:
 *   POST /api/rags/:id/forks/:forkId/like  – toggle like, returns { liked, likes }
 *   GET  /api/rags/:id/forks/:forkId/like  – check current like status for user
 */

const controlGestionarComunidadRAG = require('../controls/control_GestionarComunidadRAG');

function handleControlError(error, res, next) {
    if (error && error.statusCode && error.statusCode >= 400 && error.statusCode < 500) {
        return res.status(error.statusCode).json({ message: error.message });
    }
    return next(error);
}

class ForkLikeController {
    /**
     * GET /api/rags/:id/forks/:forkId/like
     * Returns whether the authenticated user has liked this fork and the total count.
     */
    static async getLikeStatus(req, res, next) {
        try {
            const { id: ragId, forkId } = req.params;
            const userId = req.user?.id || null;

            const result = await controlGestionarComunidadRAG.obtenerEstadoLikeFork(
                ragId,
                forkId,
                userId
            );

            return res.status(200).json({ data: result });
        } catch (error) {
            return handleControlError(error, res, next);
        }
    }

    /**
     * POST /api/rags/:id/forks/:forkId/like
     * Toggle like on a fork atomically via `atomic_toggle_fork_like`.
     */
    static async toggleLike(req, res, next) {
        try {
            const { id: ragId, forkId } = req.params;
            const userId = req.user.id;

            const result = await controlGestionarComunidadRAG.ejecutarToggleReaccion(
                ragId,
                forkId,
                'fork_like',
                userId,
                { clientIp: req.ip }
            );

            return res.status(200).json({
                data: {
                    liked: result.liked,
                    likes: result.likes,
                },
            });
        } catch (error) {
            return handleControlError(error, res, next);
        }
    }
}

module.exports = ForkLikeController;
