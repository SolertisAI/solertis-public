'use strict';

/**
 * @file McpPublishGuardChain.js
 * @description Patrón Chain of Responsibility (GoF) para validación de publicación,
 * actualización y eliminación de nodos MCP (CU07).
 *
 * Cadena:
 *   1. `OwnershipGuard` (solo en update/delete): valida `creator_id === userId`.
 *   2. `McpSchemaGuard`: valida campos requeridos y compila `input_schema` con AJV.
 *   3. `SsrfEndpointGuard`: valida `endpoint_url` vía `SsrfProtectionProxy.validateSafeUrl`
 *      y registra bloqueos SSRF en `AuditLogService` + `mcp_security_audit_log`.
 *   4. `ToolNameUniqueGuard` (solo en create): verifica unicidad de `tool_name`.
 */

const { getCompiledSchema } = require('../../lib/ajvCache');
const { ssrfProtectionProxy: defaultSsrfProxy } = require('../../proxies/SsrfProtectionProxy');
const { mcpNodeRepository: defaultMcpNodeRepo } = require('../../repositories/McpNodeRepository');
const defaultAuditLogService = require('../AuditLogService');

class IMcpPublishGuard {
  constructor() {
    this._next = null;
  }

  setNext(nextGuard) {
    this._next = nextGuard;
    return nextGuard;
  }

  async validate(context) {
    if (this._next) {
      return this._next.validate(context);
    }
    return context;
  }
}

class OwnershipGuard extends IMcpPublishGuard {
  constructor(mcpNodeRepository = defaultMcpNodeRepo) {
    super();
    this.mcpNodeRepository = mcpNodeRepository;
  }

  async validate(context) {
    const { nodeId, userId } = context;
    const creatorId = await this.mcpNodeRepository.findCreatorId(nodeId);

    if (!creatorId) {
      const err = new Error('MCP Node no encontrado.');
      err.statusCode = 404;
      throw err;
    }

    if (creatorId !== userId) {
      const err = new Error('No tienes permisos.');
      err.statusCode = 403;
      throw err;
    }

    context.creatorId = creatorId;
    return super.validate(context);
  }
}

class McpSchemaGuard extends IMcpPublishGuard {
  constructor(mode = 'create') {
    super();
    this.mode = mode;
  }

  async validate(context) {
    const body = context.rawBody || context.payload || {};

    if (this.mode === 'create') {
      const title = body.title;
      const toolName = body.tool_name || body.toolName;
      const toolDescription = body.tool_description || body.toolDescription;
      const inputSchema = body.input_schema || body.inputSchema;
      const endpointUrl = body.endpoint_url || body.endpointUrl;

      if (!title || !toolName || !toolDescription || !inputSchema || !endpointUrl) {
        const err = new Error('title, toolName, toolDescription, inputSchema y endpointUrl son requeridos.');
        err.statusCode = 400;
        err.code = 'INVALID_MCP_PAYLOAD';
        throw err;
      }

      this._validateJsonSchema(inputSchema, `publish:${toolName}`);
    } else if (this.mode === 'update') {
      const inputSchema = body.input_schema !== undefined ? body.input_schema : body.inputSchema;
      if (inputSchema !== undefined) {
        this._validateJsonSchema(inputSchema, `update:${context.nodeId || 'node'}:${Date.now()}`);
      }
    }

    return super.validate(context);
  }

  _validateJsonSchema(schema, cacheKey) {
    if (!schema || typeof schema !== 'object' || Array.isArray(schema)) {
      const err = new Error('input_schema debe ser un objeto JSON Schema válido.');
      err.statusCode = 400;
      err.code = 'INVALID_INPUT_SCHEMA';
      throw err;
    }

    try {
      getCompiledSchema(cacheKey, schema);
    } catch (schemaErr) {
      const err = new Error(`input_schema inválido: ${schemaErr.message}`);
      err.statusCode = 400;
      err.code = 'INVALID_INPUT_SCHEMA';
      throw err;
    }
  }
}

class SsrfEndpointGuard extends IMcpPublishGuard {
  constructor(ssrfProxy = defaultSsrfProxy, auditLogService = defaultAuditLogService) {
    super();
    this.ssrfProxy = ssrfProxy;
    this.auditLogService = auditLogService;
  }

  async validate(context) {
    const body = context.rawBody || context.payload || {};
    const endpointUrl = body.endpoint_url !== undefined ? body.endpoint_url : body.endpointUrl;

    if (!endpointUrl) {
      return super.validate(context);
    }

    try {
      context.validatedUrl = await this.ssrfProxy.validateSafeUrl(endpointUrl, {
        userId: context.userId || null,
        ipAddress: context.clientIp || null,
        metadata: {
          action: context.mode || 'publish',
          tool_name: body.tool_name || body.toolName || null,
          mcp_node_id: context.nodeId || null,
        },
      });
    } catch (ssrfErr) {
      try {
        await this.auditLogService.logEvent(
          context.userId || null,
          'MCP_SSRF_BLOCKED',
          context.nodeId || body.tool_name || body.toolName || null,
          context.clientIp || null,
          { endpointUrl, reason: ssrfErr.message }
        );
      } catch (_) { /* best-effort */ }

      const err = new Error(ssrfErr.message);
      err.statusCode = ssrfErr.statusCode || 400;
      err.code = ssrfErr.code || 'SSRF_BLOCKED';
      throw err;
    }

    return super.validate(context);
  }
}

class ToolNameUniqueGuard extends IMcpPublishGuard {
  constructor(mcpNodeRepository = defaultMcpNodeRepo) {
    super();
    this.mcpNodeRepository = mcpNodeRepository;
  }

  async validate(context) {
    const body = context.rawBody || context.payload || {};
    const toolName = body.tool_name || body.toolName;
    if (!toolName) return super.validate(context);

    const exists = await this.mcpNodeRepository.existsByToolName(toolName, context.nodeId || null);
    if (exists) {
      const err = new Error(`El tool_name "${toolName}" ya existe.`);
      err.statusCode = 409;
      err.code = 'TOOL_NAME_CONFLICT';
      throw err;
    }

    return super.validate(context);
  }
}

class McpPublishGuardChain {
  /**
   * @param {object} [deps]
   * @param {object} [deps.ssrfProxy]
   * @param {object} [deps.mcpNodeRepository]
   * @param {object} [deps.auditLogService]
   */
  constructor(deps = {}) {
    this.ssrfProxy = deps.ssrfProxy || defaultSsrfProxy;
    this.mcpNodeRepository = deps.mcpNodeRepository || defaultMcpNodeRepo;
    this.auditLogService = deps.auditLogService || defaultAuditLogService;
  }

  async validateForCreate(context) {
    const schemaGuard = new McpSchemaGuard('create');
    const ssrfGuard = new SsrfEndpointGuard(this.ssrfProxy, this.auditLogService);
    const uniqueGuard = new ToolNameUniqueGuard(this.mcpNodeRepository);

    schemaGuard.setNext(ssrfGuard).setNext(uniqueGuard);
    return schemaGuard.validate({ ...context, mode: 'create' });
  }

  async validateForUpdate(context) {
    const ownershipGuard = new OwnershipGuard(this.mcpNodeRepository);
    const schemaGuard = new McpSchemaGuard('update');
    const ssrfGuard = new SsrfEndpointGuard(this.ssrfProxy, this.auditLogService);

    ownershipGuard.setNext(schemaGuard).setNext(ssrfGuard);
    return ownershipGuard.validate({ ...context, mode: 'update' });
  }

  async validateForDelete(context) {
    const ownershipGuard = new OwnershipGuard(this.mcpNodeRepository);
    return ownershipGuard.validate({ ...context, mode: 'delete' });
  }
}

module.exports = {
  IMcpPublishGuard,
  OwnershipGuard,
  McpSchemaGuard,
  SsrfEndpointGuard,
  ToolNameUniqueGuard,
  McpPublishGuardChain,
};
