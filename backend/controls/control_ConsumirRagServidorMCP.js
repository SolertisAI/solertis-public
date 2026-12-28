'use strict';

/**
 * @file control_ConsumirRagServidorMCP.js
 * @description Controlador BCE de Fabricación Pura (Facade) para CU12:
 *   Consumir RAG como Servidor MCP (`/mcp/rags/:ragId`).
 *
 * Coordina:
 * - Descubrimiento dinámico de herramientas (`descubrirHerramientas`)
 * - Registro y despacho polimórfico de comandos MCP (`IMcpToolCommand`)
 * - Adaptación de respuestas al estándar JSON-RPC 2.0 / Anthropic MCP (`McpProtocolAdapter`)
 * - Gestión de sesiones distribuidas (`mcpSessionContext` → `RedisCache` + `mcp_sessions`)
 * - Telemetría de observaciones (`registrarObservacion`)
 */

const { McpServer } = require('@modelcontextprotocol/sdk/server/mcp.js');
const { SSEServerTransport } = require('@modelcontextprotocol/sdk/server/sse.js');
const McpProtocolAdapter = require('../services/mcp/McpProtocolAdapter');
const {
  SearchContextCommand,
  RunCypherCommand,
  GetSkillsCommand,
  ExecuteMcpToolCommand,
} = require('../services/mcp/McpRagCommands');
const defaultRagNodeRepository = require('../repositories/RagNodeRepository');
const defaultRagConfigRepository = require('../repositories/RagConfigRepository');
const defaultMcpToolRepository = require('../repositories/McpToolRepository');
const defaultSessionStore = require('../lib/mcpSessionContext');
const defaultLogger = require('../lib/logger');

class ControlConsumirRagServidorMCP {
  /**
   * @param {object} [deps]
   */
  constructor(deps = {}) {
    this.ragNodeRepository = deps.ragNodeRepository || defaultRagNodeRepository;
    this.ragConfigRepository = deps.ragConfigRepository || defaultRagConfigRepository;
    this.mcpToolRepository = deps.mcpToolRepository || defaultMcpToolRepository;
    this.sessionStore = deps.sessionStore || defaultSessionStore;
    this.protocolAdapter = deps.protocolAdapter || McpProtocolAdapter;
    this.logger = deps.logger || defaultLogger;
    this.McpServerClass = deps.McpServerClass || McpServer;
    this.SSEServerTransportClass = deps.SSEServerTransportClass || SSEServerTransport;

    /** @type {Map<string, import('../services/mcp/McpRagCommands').IMcpToolCommand>} */
    this.commandRegistry = new Map();
    this.registerCommand(deps.searchContextCommand || new SearchContextCommand(deps));
    this.registerCommand(deps.runCypherCommand || new RunCypherCommand(deps));
    this.registerCommand(deps.getSkillsCommand || new GetSkillsCommand(deps));
    this.registerCommand(deps.executeMcpToolCommand || new ExecuteMcpToolCommand(deps));
  }

  registerCommand(command) {
    const desc = command.getToolDescriptor();
    this.commandRegistry.set(desc.name, command);
  }

  /**
   * Registra telemetría fire-and-forget de invocación MCP nativa.
   */
  registrarObservacion(toolName, ragId, callerUserId, result) {
    try {
      const store = this.sessionStore.getStore() || {};
      const ObservationRecorderService = require('../services/ObservationRecorderService');
      ObservationRecorderService.recordFromMcpRagTool(
        toolName,
        {
          entryPoint: 'mcp_native',
          userId: callerUserId || null,
          sessionId: store.sessionId,
        },
        ragId,
        result
      );
    } catch (_) {
      // Best-effort: nunca romper la ejecución de una tool MCP
    }
  }

  /**
   * Despacha polimórficamente una invocación de comando registrado y registra telemetría.
   *
   * @param {string} toolName
   * @param {object} args
   * @param {object} sessionCtx - `{ ragId, callerUserId, sessionId?, ipAddress? }`
   * @returns {Promise<any>} Resultado de dominio
   */
  async despacharToolCall(toolName, args = {}, sessionCtx = {}) {
    const command = this.commandRegistry.get(toolName);
    if (!command) {
      const err = new Error(`Herramienta MCP desconocida: ${toolName}`);
      err.statusCode = 404;
      throw err;
    }

    const store = this.sessionStore.getStore() || {};
    const mergedCtx = {
      ...sessionCtx,
      sessionId: sessionCtx.sessionId || store.sessionId || null,
    };

    const result = await command.execute(args, mergedCtx);

    const hasPreComputedEmbedding = toolName === 'search_context' && Array.isArray(args?.preComputedEmbedding);
    if (toolName !== 'get_skills' && !hasPreComputedEmbedding) {
      this.registrarObservacion(toolName, mergedCtx.ragId, mergedCtx.callerUserId, result);
    }

    return result;
  }

  /**
   * Descubre las herramientas habilitadas para un RAG Node (nativas + MCP adjuntas)
   * y las adapta al formato estándar MCP `tools/list`.
   *
   * @param {string} ragId
   * @returns {Promise<{ rag: object, config: object, cypherEnabled: boolean, mcpNodes: object[], tools: object[] }>}
   */
  async descubrirHerramientas(ragId) {
    const rag = await this.ragNodeRepository.findByIdForInference(ragId);
    const config = await this.ragConfigRepository.findByRagId(ragId);

    if (!rag || !config) {
      const e = new Error('RAG no encontrado.');
      e.statusCode = 404;
      throw e;
    }

    const dbEngine = rag.db_engine || 'Neo4j';
    const hasNeo4j = dbEngine === 'Neo4j';
    const cypherEnabled = config.advanced?.cypherRetrievalEnabled === true && hasNeo4j;

    const nativeCommands = [this.commandRegistry.get('search_context')];
    if (cypherEnabled) {
      nativeCommands.push(this.commandRegistry.get('run_cypher'));
    }
    nativeCommands.push(this.commandRegistry.get('get_skills'));

    const mcpNodes = (await this.mcpToolRepository.findActiveMcpNodesByRagId(ragId)) || [];
    const dynamicDescriptors = mcpNodes.map((node) => ({
      name: node.tool_name,
      description: node.tool_description || `Ejecuta la herramienta MCP: ${node.tool_name}`,
      inputSchema: typeof node.input_schema === 'string'
        ? (() => { try { return JSON.parse(node.input_schema); } catch { return { type: 'object', properties: {} }; } })()
        : (node.input_schema || { type: 'object', properties: {} }),
    }));

    const tools = this.protocolAdapter.toMcpToolList([
      ...nativeCommands.filter(Boolean),
      ...dynamicDescriptors,
    ]);

    return { rag, config, cypherEnabled, mcpNodes, tools };
  }

  /**
   * Construye un `McpServer` enlazado a los comandos del RAG.
   */
  async construirServidorMcp(ragId, callerUserId, ipAddress = null) {
    const { rag, cypherEnabled, mcpNodes } = await this.descubrirHerramientas(ragId);

    const server = new this.McpServerClass({
      name: `solertis-${rag.title || ragId}`,
      version: '1.0.0',
    });

    const baseCtx = { ragId, callerUserId, ipAddress };

    // 1. search_context
    const searchDesc = this.commandRegistry.get('search_context').getToolDescriptor();
    server.tool(searchDesc.name, searchDesc.description, searchDesc.zodShape, async ({ query }) => {
      try {
        const result = await this.despacharToolCall('search_context', { query }, baseCtx);
        return this.protocolAdapter.toMcpContentResponse(result);
      } catch (err) {
        return this.protocolAdapter.toMcpToolErrorResponse(`Error en búsqueda de contexto RAG: ${err.message}`);
      }
    });

    // 2. run_cypher (solo si Neo4j + cypherRetrievalEnabled)
    if (cypherEnabled) {
      const cypherDesc = this.commandRegistry.get('run_cypher').getToolDescriptor();
      server.tool(cypherDesc.name, cypherDesc.description, cypherDesc.zodShape, async ({ query }) => {
        try {
          const result = await this.despacharToolCall('run_cypher', { query }, baseCtx);
          return this.protocolAdapter.toMcpContentResponse(result);
        } catch (err) {
          return this.protocolAdapter.toMcpToolErrorResponse(`Error ejecutando consulta Cypher: ${err.message}`);
        }
      });
    }

    // 3. get_skills
    const skillsDesc = this.commandRegistry.get('get_skills').getToolDescriptor();
    server.tool(skillsDesc.name, skillsDesc.description, async () => {
      try {
        const result = await this.despacharToolCall('get_skills', {}, baseCtx);
        return this.protocolAdapter.toMcpContentResponse(result);
      } catch (err) {
        return this.protocolAdapter.toMcpToolErrorResponse(`Error al obtener habilidades (skills): ${err.message}`);
      }
    });

    // 4. Herramientas MCP dinámicas adjuntas al RAG
    for (const node of mcpNodes) {
      const zodShape = this.protocolAdapter.jsonSchemaToZodShape(node.input_schema);
      const handler = async (args) => {
        try {
          const result = await this.despacharToolCall(
            'execute_mcp_tool',
            { toolName: node.tool_name, input: args },
            baseCtx
          );
          return this.protocolAdapter.toMcpContentResponse(result);
        } catch (err) {
          return this.protocolAdapter.toMcpToolErrorResponse(
            `Error ejecutando herramienta MCP ${node.tool_name}: ${err.message}`
          );
        }
      };

      const desc = node.tool_description || `Ejecuta la herramienta MCP: ${node.tool_name}`;
      if (Object.keys(zodShape).length > 0) {
        server.tool(node.tool_name, desc, zodShape, handler);
      } else {
        server.tool(node.tool_name, desc, handler);
      }
    }

    return server;
  }

  /**
   * Establece el canal SSE para un cliente MCP y persiste la sesión en `mcp_sessions` + `RedisCache`.
   */
  async establecerCanalSSE(ragId, callerUserId, res, options = {}) {
    const server = await this.construirServidorMcp(ragId, callerUserId, options.ipAddress || null);
    const endpoint = `/mcp/rags/${ragId}`;
    const transport = new this.SSEServerTransportClass(endpoint, res);
    const sessionId = transport.sessionId;

    await server.connect(transport);

    await this.sessionStore.registerSession({
      sessionId,
      ragId,
      userId: callerUserId || null,
      apiKeyId: options.apiKeyId || null,
      transport,
      server,
      transportType: 'sse',
      metadata: { endpoint },
    });

    if (typeof res.on === 'function') {
      res.on('close', () => {
        this.sessionStore.closeSession(sessionId, 'closed').catch(() => {});
        this.logger.info({ sessionId, ragId }, '[control_ConsumirRagServidorMCP] SSE connection closed by client');
      });
    }

    return { sessionId, transport, server };
  }

  /**
   * Procesa un mensaje JSON-RPC entrante vía POST `/mcp/rags/:ragId?sessionId=...`.
   */
  async procesarMensajeRpc(sessionId, req, res) {
    if (!sessionId) {
      return res.status(400).json(
        this.protocolAdapter.toMcpErrorResponse(-32602, 'Missing sessionId query parameter.')
      );
    }

    const { local, metadata } = await this.sessionStore.getSession(sessionId);
    if (!local) {
      const msg = metadata
        ? 'Session is active on another instance or transport disconnected. Reconnect via GET.'
        : 'Session not found or expired. Reconnect via GET.';
      return res.status(404).json(this.protocolAdapter.toMcpErrorResponse(-32001, msg));
    }

    await this.sessionStore.touchSession(sessionId, metadata);

    try {
      await this.sessionStore.run(
        {
          sessionId,
          ragId: local.ragId,
          callerUserId: local.userId || req.callerUserId || null,
          apiKeyId: local.apiKeyId || req.apiKeyId || null,
        },
        async () => {
          await local.transport.handlePostMessage(req, res, req.body);
        }
      );
    } catch (err) {
      this.logger.error({ err, sessionId }, '[control_ConsumirRagServidorMCP] Error handling POST message');
      if (!res.headersSent) {
        return res.status(500).json(
          this.protocolAdapter.toMcpErrorResponse(-32603, 'Internal error processing message.')
        );
      }
    }
  }

  /**
   * Cierra explícitamente una sesión MCP (DELETE `/mcp/rags/:ragId?sessionId=...`).
   */
  async cerrarSesion(sessionId) {
    await this.sessionStore.closeSession(sessionId, 'closed');
  }
}

const controlConsumirRagServidorMCP = new ControlConsumirRagServidorMCP();

module.exports = {
  ControlConsumirRagServidorMCP,
  controlConsumirRagServidorMCP,
};
