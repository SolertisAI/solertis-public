'use strict';

/**
 * @file McpVisibilityProxy.js
 * @description Patrón Protection Proxy (GoF) anti-IDOR y sanitización de búsqueda para nodos MCP (CU07 / CU09).
 *
 * Responsabilidades:
 * - Impone la política `visibility === 'public' || creator_id === requesterId`.
 * - Registra bloqueos de acceso privado en `AuditLogService`.
 * - Sanitiza búsquedas contra PostgREST Filter Injection (`escapePostgrestFilter`).
 * - Aplica paginación real acotada (`limit <= 50`) y enriquece agregados de votos.
 */

const { mcpNodeRepository: defaultMcpNodeRepo } = require('../repositories/McpNodeRepository');
const { escapePostgrestFilter } = require('../lib/securityHelpers');
const defaultAuditLogService = require('../services/AuditLogService');
const defaultLogger = require('../lib/logger');

const MAX_PAGE_LIMIT = 50;
const DEFAULT_PAGE_LIMIT = 20;

class McpVisibilityProxy {
  /**
   * @param {object} [deps]
   */
  constructor(deps = {}) {
    this.mcpNodeRepository = deps.mcpNodeRepository || defaultMcpNodeRepo;
    this.auditLogService = deps.auditLogService || defaultAuditLogService;
    this.voteService = deps.voteService || null;
    this.logger = deps.logger || defaultLogger;
  }

  _getVoteService() {
    if (this.voteService) return this.voteService;
    return require('../services/McpVoteService');
  }

  /**
   * Verifica la política de visibilidad (`visibility === 'public' || creator_id === requesterId`).
   * Lanza HTTP 403 y registra auditoría si se intenta acceder a un nodo privado sin ser propietario.
   *
   * @param {object} node
   * @param {string|null} requesterId
   * @param {object} [auditCtx]
   */
  async assertCanAccess(node, requesterId = null, auditCtx = {}) {
    if (!node) {
      const err = new Error('MCP Node no encontrado.');
      err.statusCode = 404;
      throw err;
    }

    const isPublic = node.visibility === 'public';
    const isOwner = Boolean(requesterId && node.creator_id && node.creator_id === requesterId);

    if (!isPublic && !isOwner) {
      try {
        await this.auditLogService.logEvent(
          requesterId || null,
          'MCP_IDOR_READ_BLOCKED',
          node.id || null,
          auditCtx.clientIp || null,
          { visibility: node.visibility || 'private' }
        );
      } catch (_) { /* best-effort */ }

      const err = new Error('No tienes acceso a este MCP Node privado.');
      err.statusCode = 403;
      err.code = 'MCP_PRIVATE_FORBIDDEN';
      throw err;
    }

    return true;
  }

  /**
   * Escapa caracteres de control de PostgREST para prevenir Filter Injection en `.or()`.
   * @param {string} rawQuery
   * @returns {string}
   */
  sanitizeSearchQuery(rawQuery) {
    return escapePostgrestFilter(rawQuery || '');
  }

  /**
   * Normaliza parámetros de paginación (`page >= 1`, `1 <= limit <= 50`).
   */
  _normalizePagination(page, limit) {
    const safePage = Math.max(parseInt(page, 10) || 1, 1);
    const safeLimit = Math.min(Math.max(parseInt(limit, 10) || DEFAULT_PAGE_LIMIT, 1), MAX_PAGE_LIMIT);
    const offset = (safePage - 1) * safeLimit;
    return { page: safePage, limit: safeLimit, offset };
  }

  async _enrichVotes(nodes) {
    if (!Array.isArray(nodes) || nodes.length === 0) return nodes;
    try {
      const voteService = this._getVoteService();
      const aggs = await voteService.listAggregates(nodes.map((n) => n.id));
      const byId = Object.fromEntries((aggs || []).map((a) => [a.mcp_node_id, a]));
      for (const n of nodes) {
        n.votes = byId[n.id] || null;
      }
    } catch (voteErr) {
      this.logger.warn({ err: voteErr }, '[McpVisibilityProxy] No se pudieron enriquecer votos');
    }
    return nodes;
  }

  /**
   * Obtiene el detalle completo de un nodo MCP aplicando la guarda anti-IDOR.
   */
  async getNodeDetail(nodeId, requesterId = null, clientIp = null) {
    const node = await this.mcpNodeRepository.findById(nodeId);
    if (!node) {
      const err = new Error('MCP Node no encontrado.');
      err.statusCode = 404;
      throw err;
    }

    await this.assertCanAccess(node, requesterId, { clientIp });

    const usageStats = await this.mcpNodeRepository.findRecentUsageStats(nodeId, 50);

    let votes = null;
    try {
      const voteService = this._getVoteService();
      votes = await voteService.summaryFor(nodeId);
    } catch (voteErr) {
      this.logger.warn({ err: voteErr }, '[McpVisibilityProxy] No se pudieron enriquecer votos');
    }

    return {
      ...node,
      total_calls: votes?.total_uses ?? 0,
      usage_stats: usageStats || [],
      votes,
    };
  }

  /**
   * Lista nodos MCP públicos con paginación SQL real y votos enriquecidos.
   */
  async listPublicNodes(page = 1, limit = DEFAULT_PAGE_LIMIT) {
    const { page: safePage, limit: safeLimit, offset } = this._normalizePagination(page, limit);
    const { rows, total } = await this.mcpNodeRepository.findPublicPaginated(safeLimit, offset);
    await this._enrichVotes(rows);

    return {
      data: rows,
      pagination: {
        page: safePage,
        limit: safeLimit,
        total,
        hasMore: offset + rows.length < total,
      },
    };
  }

  /**
   * Busca nodos MCP públicos con sanitización anti-Filter Injection y paginación real.
   */
  async searchPublicNodes(rawQuery, page = 1, limit = DEFAULT_PAGE_LIMIT) {
    const { page: safePage, limit: safeLimit, offset } = this._normalizePagination(page, limit);
    const safeTerm = this.sanitizeSearchQuery(rawQuery);
    const { rows, total } = await this.mcpNodeRepository.searchPublicPaginated(safeTerm, safeLimit, offset);
    await this._enrichVotes(rows);

    return {
      data: rows,
      pagination: {
        page: safePage,
        limit: safeLimit,
        total,
        hasMore: offset + rows.length < total,
      },
    };
  }
}

const mcpVisibilityProxy = new McpVisibilityProxy();

module.exports = {
  McpVisibilityProxy,
  mcpVisibilityProxy,
};
