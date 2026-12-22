'use strict';

/**
 * @file McpVoteController.js
 * @description Adaptador HTTP delgado para votos MCP (CU15).
 *   Delega toda la orquestación al controlador BCE de Fabricación Pura
 *   `control_VotarNodoMCP`.
 */

const controlVotarNodoMCP = require('../controls/control_VotarNodoMCP');

class McpVoteController {
    /**
     * GET /api/mcp/votes — conteos agregados por MCP (community).
     */
    static async listAggregates(req, res, next) {
        try {
            const aggs = await controlVotarNodoMCP.listarAgregadosPublicos();
            return res.status(200).json({ data: aggs });
        } catch (err) { return next(err); }
    }

    /**
     * GET /api/mcp/votes/me — votos del usuario actual.
     */
    static async myVotes(req, res, next) {
        try {
            const userId = req.user?.id || req.user?.sub;
            if (!userId) {
                return res.status(401).json({ error: 'Usuario no autenticado.' });
            }
            const votes = await controlVotarNodoMCP.obtenerMisVotos(userId);
            return res.status(200).json({ data: votes });
        } catch (err) { return next(err); }
    }

    /**
     * GET /api/rags/:id/mcp-votes — votos de los MCP adjuntos al RAG (owner).
     */
    static async ragVotes(req, res, next) {
        try {
            const votes = await controlVotarNodoMCP.obtenerVotosPorRag(req.params.id, req.ragOwnership.userId);
            return res.status(200).json({ data: votes });
        } catch (err) { return next(err); }
    }

    /**
     * GET /api/mcp/:id/creator-stats — agregados + tendencia 30d (solo creador).
     */
    static async creatorStats(req, res, next) {
        try {
            const userId = req.user?.id || req.user?.sub;
            if (!userId) {
                return res.status(401).json({ error: 'Usuario no autenticado.' });
            }
            const stats = await controlVotarNodoMCP.obtenerEstadisticasCreador(req.params.id, userId);
            return res.status(200).json({ data: stats });
        } catch (err) { return next(err); }
    }
}

module.exports = McpVoteController;
