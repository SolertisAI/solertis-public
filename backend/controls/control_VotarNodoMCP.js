'use strict';

/**
 * @file control_VotarNodoMCP.js
 * @description Controlador BCE de Fabricación Pura (CU15 — Votar Nodo MCP)
 *   estructurado como Fachada (GoF Facade). Centraliza la orquestación de
 *   agregados públicos del marketplace, votos propios, votos por RAG,
 *   estadísticas de creador y recálculo asíncrono con estrategia de scoring.
 */

const McpVoteService = require('../services/McpVoteService');
const McpToolRepository = require('../repositories/McpToolRepository');
const { ImplicitScoringStrategy } = require('../services/mcp/McpScoringStrategies');
const defaultRecalcObserver = require('../services/mcp/McpUsageVoteRecalcObserver');

class ControlVotarNodoMCP {
    /**
     * @param {object} [deps] - Inyección de dependencias para testing
     */
    constructor(deps = {}) {
        this.mcpVoteService = deps.mcpVoteService || McpVoteService;
        this.mcpToolRepository = deps.mcpToolRepository || McpToolRepository;
        this.scoringStrategy = deps.scoringStrategy || new ImplicitScoringStrategy();
        this.recalcObserver = deps.recalcObserver || defaultRecalcObserver;
    }

    /**
     * Lista agregados públicos del marketplace MCP vía SQL push-down.
     * @returns {Promise<object[]>}
     */
    async listarAgregadosPublicos() {
        const ids = await this.mcpToolRepository.findPublicMcpNodeIds();
        return this.mcpVoteService.getAggregates(ids, this.scoringStrategy);
    }

    /**
     * Obtiene los votos propios del usuario autenticado (privacidad T7).
     * @param {string} userId
     * @returns {Promise<object[]>}
     */
    async obtenerMisVotos(userId) {
        return this.mcpVoteService.getMyVotes(userId);
    }

    /**
     * Obtiene agregados de votos de los MCP adjuntos a un RAG (verificando propiedad).
     * @param {string} ragId
     * @param {string} userId
     * @returns {Promise<Record<string, object>>}
     */
    async obtenerVotosPorRag(ragId, userId) {
        return this.mcpVoteService.ragVotes(ragId, userId);
    }

    /**
     * Obtiene estadísticas agregadas + tendencia 30d para el creador del MCP (JWT + Ownership).
     * @param {string} mcpNodeId
     * @param {string} userId
     * @returns {Promise<object>}
     */
    async obtenerEstadisticasCreador(mcpNodeId, userId) {
        return this.mcpVoteService.getCreatorStats(mcpNodeId, userId);
    }

    /**
     * Recalcula votos de un nodo MCP usando la estrategia de scoring configurada y upsert batch.
     * @param {string} mcpNodeId
     * @param {object} [config]
     * @returns {Promise<{voted:number, skipped:number}>}
     */
    async recalcularVotosNodo(mcpNodeId, config) {
        return this.mcpVoteService.recalculateForNode(mcpNodeId, config, this.scoringStrategy);
    }

    /**
     * Notifica al observador de cierre de ventana de uso para encolar recálculos idempotentes.
     * @param {string|null} ragId
     * @param {string[]} mcpNodeIds
     * @param {string} [windowKey]
     * @param {object} [options]
     */
    async notificarCierreVentanaUso(ragId, mcpNodeIds, windowKey, options) {
        return this.recalcObserver.onUsageWindowClosed(ragId, mcpNodeIds, windowKey, options);
    }
}

const controlVotarNodoMCP = new ControlVotarNodoMCP();

module.exports = controlVotarNodoMCP;
module.exports.ControlVotarNodoMCP = ControlVotarNodoMCP;
