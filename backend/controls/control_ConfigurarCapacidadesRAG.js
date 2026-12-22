'use strict';

/**
 * @file control_ConfigurarCapacidadesRAG.js
 * @description Controlador BCE de Fabricación Pura (CU03 — Configurar Tools, Skills,
 *   Prompts y MCP adjuntos) actuando como Facade con registro polimórfico de comandos
 *   (`Map<string, ICapabilityCommand>`).
 *
 * Autorización sin roles UI: depende estrictamente de JWT (`userId`) + Ownership
 * sobre el Nodo RAG (`ragNodeRepository.verifyOwnership`).
 */

const {
  ManageToolCommand,
  ManageSkillCommand,
  ManagePromptCommand,
  AttachMcpCommand,
} = require('../services/rag/RagCapabilityCommands');

class ControlConfigurarCapacidadesRAG {
  /**
   * @param {object} [deps] - Inyección de dependencias para testing
   */
  constructor(deps = {}) {
    const toolCmd = deps.toolCommand || new ManageToolCommand(deps);
    const skillCmd = deps.skillCommand || new ManageSkillCommand(deps);
    const promptCmd = deps.promptCommand || new ManagePromptCommand(deps);
    const mcpCmd = deps.mcpCommand || new AttachMcpCommand(deps);

    /** @type {Map<string, import('../services/rag/RagCapabilityCommands').ICapabilityCommand>} */
    this.commandRegistry = new Map([
      ['tool', toolCmd],
      ['tool:add', toolCmd],
      ['tool:delete', toolCmd],
      ['skill', skillCmd],
      ['skill:add', skillCmd],
      ['skill:delete', skillCmd],
      ['prompt', promptCmd],
      ['prompt:add', promptCmd],
      ['prompt:delete', promptCmd],
      ['mcp', mcpCmd],
      ['mcp:attach', mcpCmd],
      ['mcp:detach', mcpCmd],
    ]);
  }

  /**
   * Despacha polimórficamente un comando de capacidad: `validate(context)` → `execute(context)`.
   *
   * @param {string} capabilityKey
   * @param {object} context
   * @returns {Promise<any>}
   */
  async despacharComando(capabilityKey, context) {
    const command = this.commandRegistry.get(capabilityKey);
    if (!command) {
      const err = new Error(`Comando de capacidad no registrado: ${capabilityKey}`);
      err.statusCode = 400;
      throw err;
    }

    await command.validate(context);
    return command.execute(context);
  }

  // ── Fachada cohesiva por tipo de capacidad ────────────────────────────────

  async configurarTool(ragId, userId, toolPayload, action = 'add') {
    const key = action === 'delete' ? 'tool:delete' : 'tool:add';
    return this.despacharComando(key, {
      ragId,
      userId,
      action,
      payload: action === 'add' ? toolPayload : {},
      toolId: action === 'delete' ? toolPayload : undefined,
    });
  }

  async eliminarTool(ragId, toolId, userId) {
    return this.despacharComando('tool:delete', {
      ragId,
      userId,
      action: 'delete',
      toolId,
    });
  }

  async configurarSkill(ragId, userId, skillPayload, action = 'add') {
    const key = action === 'delete' ? 'skill:delete' : 'skill:add';
    return this.despacharComando(key, {
      ragId,
      userId,
      action,
      payload: action === 'add' ? skillPayload : {},
      skillId: action === 'delete' ? skillPayload : undefined,
    });
  }

  async eliminarSkill(ragId, skillId, userId) {
    return this.despacharComando('skill:delete', {
      ragId,
      userId,
      action: 'delete',
      skillId,
    });
  }

  async gestionarPrompt(ragId, userId, action, promptPayload) {
    const key = action === 'delete' ? 'prompt:delete' : 'prompt:add';
    return this.despacharComando(key, {
      ragId,
      userId,
      action,
      payload: action === 'add' ? promptPayload : {},
      promptId:
        action === 'delete'
          ? (typeof promptPayload === 'object' ? promptPayload?.promptId : promptPayload)
          : undefined,
    });
  }

  async vincularMcpComunitario(ragId, userId, mcpNodeId, action = 'attach') {
    const key = action === 'detach' ? 'mcp:detach' : 'mcp:attach';
    return this.despacharComando(key, {
      ragId,
      userId,
      action,
      mcpNodeId,
    });
  }

  async desvincularMcpComunitario(ragId, userId, mcpNodeId) {
    return this.despacharComando('mcp:detach', {
      ragId,
      userId,
      action: 'detach',
      mcpNodeId,
    });
  }
}

const control_ConfigurarCapacidadesRAG = new ControlConfigurarCapacidadesRAG();

module.exports = {
  ControlConfigurarCapacidadesRAG,
  control_ConfigurarCapacidadesRAG,
};
