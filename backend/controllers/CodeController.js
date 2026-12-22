"use strict";

/**
 * @file CodeController.js
 * @description Adaptador HTTP delgado para scripts comunitarios (CU13).
 * Delega visibilidad anti-IDOR, listados ligeros sin `content`, votos filtrados por `rag_id`
 * y toggles atómicos a `control_GestionarComunidadRAG`.
 */

const controlGestionarComunidadRAG = require('../controls/control_GestionarComunidadRAG');
const { extractOptionalUserId } = require('../lib/securityHelpers');

function handleControlError(error, res, next) {
    if (error && error.statusCode && error.statusCode >= 400 && error.statusCode < 500) {
        return res.status(error.statusCode).json({ message: error.message });
    }
    return next(error);
}

class CodeController {
    /**
     * GET /api/rags/:id/scripts?limit=25&offset=0
     * Get scripts for a RAG node (omits heavy `content` field).
     */
    static async getScripts(req, res, next) {
        try {
            const { id: ragId } = req.params;
            const requesterId = await extractOptionalUserId(req);
            const { limit, offset } = req.query || {};

            const { items, pagination } = await controlGestionarComunidadRAG.listarArtefactosPaginados(
                ragId,
                'script',
                requesterId,
                { limit, offset }
            );

            return res.status(200).json({
                message: "Scripts retrieved successfully",
                data: items,
                pagination,
            });
        } catch (error) {
            return handleControlError(error, res, next);
        }
    }

    /**
     * POST /api/rags/:id/scripts
     * Create a new script.
     */
    static async createScript(req, res, next) {
        try {
            const { id: ragId } = req.params;
            const { title, content } = req.body;
            const userId = req.user.id;

            const data = await controlGestionarComunidadRAG.crearArtefacto(
                ragId,
                'script',
                userId,
                { title, content }
            );

            return res.status(201).json({
                message: "Script created successfully",
                data,
            });
        } catch (error) {
            return handleControlError(error, res, next);
        }
    }

    /**
     * GET /api/rags/:id/scripts/:scriptId
     * Get a single script's content (read-only, anti-IDOR via RagVisibilityAccessProxy).
     */
    static async getScriptById(req, res, next) {
        try {
            const { id: ragId, scriptId } = req.params;
            const requesterId = await extractOptionalUserId(req);

            const script = await controlGestionarComunidadRAG.obtenerScriptDetalle(
                ragId,
                scriptId,
                requesterId
            );

            return res.status(200).json({
                message: "Script retrieved successfully",
                data: script,
            });
        } catch (error) {
            return handleControlError(error, res, next);
        }
    }

    /**
     * GET /api/rags/:id/scripts/votes
     * Returns the current user's vote status filtered by `rag_id`.
     */
    static async getVoteStatuses(req, res, next) {
        try {
            const { id: ragId } = req.params;
            const userId = req.user.id;

            const votedMap = await controlGestionarComunidadRAG.obtenerEstadoVotosPorRag(ragId, userId);
            return res.status(200).json({ data: votedMap });
        } catch (error) {
            return handleControlError(error, res, next);
        }
    }

    /**
     * POST /api/rags/:id/scripts/:scriptId/vote
     * Toggle vote for a script/notebook via `ToggleScriptVoteCommand`.
     */
    static async toggleScriptVote(req, res, next) {
        try {
            const { id: ragId, scriptId } = req.params;
            const userId = req.user.id;

            const result = await controlGestionarComunidadRAG.ejecutarToggleReaccion(
                ragId,
                scriptId,
                'script_vote',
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

    /**
     * DELETE /api/rags/:id/scripts/:scriptId
     * Delete a script (uploader or RAG creator only).
     */
    static async deleteScript(req, res, next) {
        try {
            const { id: ragId, scriptId } = req.params;
            const userId = req.user.id;

            await controlGestionarComunidadRAG.eliminarArtefacto(ragId, scriptId, 'script', userId);
            return res.status(200).json({ message: "Script deleted successfully" });
        } catch (error) {
            return handleControlError(error, res, next);
        }
    }
}

module.exports = CodeController;
