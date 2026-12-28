'use strict';

/**
 * @file RagCapabilityCommands.js
 * @description Patrón Command (CU03) para gestionar las capacidades de un Nodo RAG:
 *   - `ManageToolCommand`: validación anti-SSRF (`SsrfProtectionProxy.validateSafeUrl`)
 *     + cifrado AES-256-GCM en `tools.headers_enc` (`EncryptedToolHeadersDecorator`).
 *   - `ManageSkillCommand`: alta/eliminación de habilidades (.md skills).
 *   - `ManagePromptCommand`: alta/eliminación atómica de prompts por UUID vía RPCs
 *     `atomic_add_rag_prompt` / `atomic_remove_rag_prompt` (con `FOR UPDATE`, sin lost-update).
 *   - `AttachMcpCommand`: vinculación/desvinculación idempotente de servidores MCP comunitarios.
 */

const crypto = require('crypto');
const defaultSupabase = require('../../lib/supabase');
const defaultRagNodeRepository = require('../../repositories/RagNodeRepository');
const {
  RagNode,
  Tool,
  Skill,
  McpNode,
  RagMcpTool,
} = require('../../domain/DomainEntities');
const { ssrfProtectionProxy: defaultSsrfProxy } = require('../../proxies/SsrfProtectionProxy');
const {
  encryptedToolHeadersDecorator: defaultHeadersDecorator,
} = require('./EncryptedToolHeadersDecorator');
const catalogReadCacheProxy = require('../../proxies/CatalogReadCacheProxy');

const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * Interfaz base `ICapabilityCommand`.
 */
class ICapabilityCommand {
  constructor(deps = {}) {
    this.supabase = deps.supabaseClient || defaultSupabase;
    this.ragNodeRepository = deps.ragNodeRepository || defaultRagNodeRepository;
  }

  async _ensureOwnership(ragId, userId, skipOwnership = false) {
    if (skipOwnership) return;
    await RagNode.verifyOwnership(ragId, userId, {
      ragNodeRepository: this.ragNodeRepository,
    });
  }

  // eslint-disable-next-line no-unused-vars
  async validate(context) {
    return { valid: true };
  }

  // eslint-disable-next-line no-unused-vars
  async execute(context) {
    throw new Error('ICapabilityCommand.execute() debe ser implementado por subclases');
  }
}

/**
 * Comando para alta/eliminación de herramientas MCP privadas en `tools`.
 * Protegido por `SsrfProtectionProxy`, decorado con `EncryptedToolHeadersDecorator`
 * y persistido a través de la entidad `Tool`.
 */
class ManageToolCommand extends ICapabilityCommand {
  constructor(deps = {}) {
    super(deps);
    this.ssrfProxy = deps.ssrfProxy || defaultSsrfProxy;
    this.headersDecorator = deps.headersDecorator || defaultHeadersDecorator;
  }

  async validate(context) {
    const { action = 'add', payload = {}, toolId, ragId, userId } = context;

    if (action === 'delete') {
      if (!toolId) {
        const err = new Error('toolId es requerido para eliminar la herramienta.');
        err.statusCode = 400;
        throw err;
      }
      return { valid: true };
    }

    const rawUrl = String(payload.mcpUrl || payload.mcp_url || '').trim();
    if (!rawUrl) {
      const err = new Error('El campo mcpUrl es requerido para registrar una herramienta.');
      err.statusCode = 400;
      throw err;
    }

    // Protection Proxy anti-SSRF
    const parsedUrl = await this.ssrfProxy.validateSafeUrl(rawUrl, {
      ragId,
      userId,
      metadata: { source: 'ManageToolCommand', tool_name: payload.name || null },
    });

    context.normalizedUrl = parsedUrl ? parsedUrl.toString() : rawUrl;
    return { valid: true, normalizedUrl: context.normalizedUrl };
  }

  async execute(context) {
    const { ragId, userId, action = 'add', payload = {}, toolId, skipOwnership = false } = context;
    await this._ensureOwnership(ragId, userId, skipOwnership);

    if (action === 'delete') {
      const deleted = await Tool.delete(ragId, toolId, { supabase: this.supabase });
      await catalogReadCacheProxy.invalidateCatalog().catch(() => {});
      return deleted;
    }

    const rawUrl = context.normalizedUrl || String(payload.mcpUrl || payload.mcp_url || '').trim();
    const headersEnc = this.headersDecorator.prepareSecureHeaders(payload.headers);

    const toolEntity = await Tool.create(
      ragId,
      {
        name: payload.name || 'Sin Nombre',
        description: payload.description || '',
        mcp_url: rawUrl,
        headers_enc: headersEnc,
        status: payload.status || 'PROMOTED',
      },
      { supabase: this.supabase }
    );

    await catalogReadCacheProxy.invalidateCatalog().catch(() => {});
    return this.headersDecorator.sanitizeToolOutput(toolEntity.toJSON());
  }
}

/**
 * Comando para alta/eliminación de habilidades (.md) a través de la entidad `Skill`.
 */
class ManageSkillCommand extends ICapabilityCommand {
  async validate(context) {
    const { action = 'add', payload = {}, skillId } = context;
    if (action === 'delete') {
      if (!skillId) {
        const err = new Error('skillId es requerido para eliminar la habilidad.');
        err.statusCode = 400;
        throw err;
      }
      return { valid: true };
    }

    if (!payload.name || !String(payload.name).trim()) {
      const err = new Error('El nombre del skill es obligatorio.');
      err.statusCode = 400;
      throw err;
    }
    if (!payload.content || !String(payload.content).trim()) {
      const err = new Error('El contenido del skill es obligatorio.');
      err.statusCode = 400;
      throw err;
    }
    return { valid: true };
  }

  async execute(context) {
    const { ragId, userId, action = 'add', payload = {}, skillId, skipOwnership = false } = context;
    await this._ensureOwnership(ragId, userId, skipOwnership);

    if (action === 'delete') {
      return Skill.delete(ragId, skillId, { supabase: this.supabase });
    }

    const skillEntity = await Skill.create(
      ragId,
      {
        name: String(payload.name).trim(),
        description: payload.description || '',
        content: payload.content,
      },
      { supabase: this.supabase }
    );

    return skillEntity.toJSON();
  }
}

/**
 * Comando para alta/eliminación atómica de prompts JSONB a través de la entidad `RagNode`
 * (`RagNode.addPromptAtomic` / `RagNode.removePromptAtomic` con `FOR UPDATE`).
 */
class ManagePromptCommand extends ICapabilityCommand {
  async validate(context) {
    const { action = 'add', payload = {}, promptId } = context;

    if (action === 'delete') {
      const identifier = promptId ?? payload.promptId ?? payload.id ?? payload.index;
      if (identifier === undefined || identifier === null || String(identifier).trim() === '') {
        const err = new Error('Se requiere promptId (UUID) o índice válido para eliminar el prompt.');
        err.statusCode = 400;
        throw err;
      }
      return { valid: true };
    }

    if (!payload || typeof payload !== 'object') {
      const err = new Error('Payload de prompt inválido.');
      err.statusCode = 400;
      throw err;
    }

    return { valid: true };
  }

  async execute(context) {
    const { ragId, userId, action = 'add', payload = {}, promptId, skipOwnership = false } = context;
    await this._ensureOwnership(ragId, userId, skipOwnership);

    if (action === 'add') {
      const promptObj = {
        id: payload.id && String(payload.id).trim() ? String(payload.id).trim() : crypto.randomUUID(),
        label: payload.label || '',
        text: payload.text || '',
      };

      return RagNode.addPromptAtomic(ragId, promptObj, { supabase: this.supabase });
    }

    const rawIdentifier = promptId ?? payload.promptId ?? payload.id ?? payload.index;
    return RagNode.removePromptAtomic(ragId, rawIdentifier, { supabase: this.supabase });
  }
}

/**
 * Comando para vincular/desvincular servidores MCP comunitarios a través de las entidades
 * `McpNode` y `RagMcpTool`.
 */
class AttachMcpCommand extends ICapabilityCommand {
  async validate(context) {
    const mcpNodeId = String(context.mcpNodeId || '').trim();
    if (!mcpNodeId) {
      const err = new Error('El campo mcpNodeId es obligatorio.');
      err.statusCode = 400;
      throw err;
    }
    if (!UUID_REGEX.test(mcpNodeId)) {
      const err = new Error('Formato UUID inválido para mcpNodeId.');
      err.statusCode = 400;
      throw err;
    }
    context.mcpNodeId = mcpNodeId;
    return { valid: true };
  }

  async execute(context) {
    const { ragId, userId, mcpNodeId, action = 'attach', skipOwnership = false } = context;
    await this._ensureOwnership(ragId, userId, skipOwnership);

    if (action === 'detach') {
      const detached = await RagMcpTool.deleteAttachment(ragId, mcpNodeId, { supabase: this.supabase });
      await catalogReadCacheProxy.invalidateCatalog().catch(() => {});
      return detached;
    }

    const mcpNode = await McpNode.findById(mcpNodeId, { supabase: this.supabase });

    if (!mcpNode) {
      const error = new Error('Herramienta MCP no encontrada.');
      error.statusCode = 404;
      throw error;
    }

    if (mcpNode.visibility !== 'public' && mcpNode.creator_id !== userId) {
      const error = new Error('No tienes permisos para adjuntar esta herramienta MCP.');
      error.statusCode = 403;
      throw error;
    }

    const attached = await RagMcpTool.upsertAttachment(ragId, mcpNodeId, { supabase: this.supabase });
    await catalogReadCacheProxy.invalidateCatalog().catch(() => {});
    return attached;
  }
}

module.exports = {
  ICapabilityCommand,
  ManageToolCommand,
  ManageSkillCommand,
  ManagePromptCommand,
  AttachMcpCommand,
};
