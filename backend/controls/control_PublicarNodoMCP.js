'use strict';

/**
 * @file control_PublicarNodoMCP.js
 * @description Controlador BCE de Fabricación Pura (Facade) para CU07:
 *   Publicar y Gestionar Nodo MCP (`/api/mcp`).
 *
 * Coordina:
 * - `McpPublishGuardChain` (Chain of Responsibility: Ownership + Schema + SSRF + ToolNameUnique)
 * - `McpNodeBuilder` (Builder con whitelist estricta anti-Mass Assignment)
 * - `McpVisibilityProxy` (Protection Proxy anti-IDOR + sanitización + paginación)
 * - `McpNodeRepository` (persistencia compartida con CU09)
 * - `AuditLogService` (auditoría append-only de ciclo de vida y seguridad)
 */

const defaultSupabase = require('../lib/supabase');
const McpNodeBuilder = require('../services/mcp/McpNodeBuilder');
const { McpPublishGuardChain } = require('../services/mcp/McpPublishGuardChain');
const { mcpVisibilityProxy: defaultVisibilityProxy } = require('../proxies/McpVisibilityProxy');
const { mcpNodeRepository: defaultMcpNodeRepo } = require('../repositories/McpNodeRepository');
const defaultAuditLogService = require('../services/AuditLogService');
const { User, McpNode } = require('../domain/DomainEntities');

class ControlPublicarNodoMCP {
  /**
   * @param {object} [deps]
   */
  constructor(deps = {}) {
    this.mcpNodeRepository = deps.mcpNodeRepository || defaultMcpNodeRepo;
    this.visibilityProxy = deps.visibilityProxy || defaultVisibilityProxy;
    this.guardChain = deps.guardChain || new McpPublishGuardChain({
      ssrfProxy: deps.ssrfProxy,
      mcpNodeRepository: this.mcpNodeRepository,
      auditLogService: deps.auditLogService || defaultAuditLogService,
    });
    this.auditLogService = deps.auditLogService || defaultAuditLogService;
    this.supabase = deps.supabaseClient || defaultSupabase;
  }

  /**
   * Publica un nuevo nodo MCP (`POST /api/mcp`).
   */
  async publicarNodoMCP(userId, rawBody, clientIp = null) {
    if (!userId) {
      const err = new Error('Usuario no autenticado.');
      err.statusCode = 401;
      throw err;
    }

    await this.guardChain.validateForCreate({ userId, rawBody, clientIp });

    const username = await User.getUsername(userId, { supabase: this.supabase });

    const sanitizedPayload = McpNodeBuilder.buildCreatePayload(rawBody, userId, username || 'unknown');
    const createdRow = await this.mcpNodeRepository.create(sanitizedPayload);
    const createdNode = createdRow ? McpNode.new(createdRow) : createdRow;

    await this.auditLogService.logEvent(
      userId,
      'MCP_NODE_CREATED',
      createdNode?.id || null,
      clientIp,
      { tool_name: sanitizedPayload.tool_name, visibility: sanitizedPayload.visibility }
    );

    return createdNode;
  }

  /**
   * Actualiza un nodo MCP existente aplicando ownership + whitelist estricta (`PATCH /api/mcp/:id`).
   */
  async actualizarNodoMCP(userId, nodeId, rawBody, clientIp = null) {
    if (!userId) {
      const err = new Error('Usuario no autenticado.');
      err.statusCode = 401;
      throw err;
    }

    const safeUpdates = McpNodeBuilder.buildUpdatePayload(rawBody);

    await this.guardChain.validateForUpdate({
      userId,
      nodeId,
      rawBody: safeUpdates,
      clientIp,
    });

    const updatedRow = await this.mcpNodeRepository.update(nodeId, safeUpdates);
    const updatedNode = updatedRow ? McpNode.new(updatedRow) : updatedRow;

    await this.auditLogService.logEvent(
      userId,
      'MCP_NODE_UPDATED',
      nodeId,
      clientIp,
      { updatedFields: Object.keys(safeUpdates) }
    );

    return updatedNode;
  }

  /**
   * Elimina un nodo MCP tras verificar ownership (`DELETE /api/mcp/:id`).
   */
  async eliminarNodoMCP(userId, nodeId, clientIp = null) {
    if (!userId) {
      const err = new Error('Usuario no autenticado.');
      err.statusCode = 401;
      throw err;
    }

    await this.guardChain.validateForDelete({ userId, nodeId, clientIp });
    await this.mcpNodeRepository.delete(nodeId);

    await this.auditLogService.logEvent(userId, 'MCP_NODE_DELETED', nodeId, clientIp, {});

    return { message: 'MCP Node eliminado.' };
  }

  /**
   * Consulta el detalle de un nodo MCP protegido por `McpVisibilityProxy` (`GET /api/mcp/:id`).
   */
  async consultarNodoMCP(nodeId, requesterId = null, clientIp = null) {
    return this.visibilityProxy.getNodeDetail(nodeId, requesterId, clientIp);
  }

  /**
   * Lista nodos públicos paginados (`GET /api/mcp`).
   */
  async listarNodosPublicos(page = 1, limit = 20) {
    return this.visibilityProxy.listPublicNodes(page, limit);
  }

  /**
   * Busca nodos públicos con sanitización anti-Filter Injection y paginación (`GET /api/mcp/search`).
   */
  async buscarNodosMCP(rawQuery, page = 1, limit = 20) {
    return this.visibilityProxy.searchPublicNodes(rawQuery, page, limit);
  }
}

const controlPublicarNodoMCP = new ControlPublicarNodoMCP();

module.exports = {
  ControlPublicarNodoMCP,
  controlPublicarNodoMCP,
};
