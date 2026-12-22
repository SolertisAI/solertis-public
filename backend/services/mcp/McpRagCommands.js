'use strict';

/**
 * @file McpRagCommands.js
 * @description Patrón Command (GoF) para las herramientas MCP expuestas por un RAG Node (CU12).
 *
 * Implementa la interfaz `IMcpToolCommand`:
 *   - `getToolDescriptor()` → `{ name, description, inputSchema, zodShape }`
 *   - `execute(args, sessionCtx)` → resultado nativo de dominio
 *
 * Comandos concretos:
 *   - `SearchContextCommand` (`search_context`)
 *   - `RunCypherCommand` (`run_cypher` → delega en `ReadOnlyCypherProxy`)
 *   - `GetSkillsCommand` (`get_skills`)
 *   - `ExecuteMcpToolCommand` (`execute_mcp_tool` → ejecuta nodo MCP adjunto al RAG)
 */

const { z } = require('zod');
const { buildCredentials } = require('../ragCredentials');
const { RagExecutionContext } = require('../rag/RagExecutionContext');
const { getVectorStore } = require('../VectorStoreFactory');
const defaultLLMHelper = require('../LLMHelper');
const { readOnlyCypherProxy: defaultCypherProxy } = require('../../proxies/ReadOnlyCypherProxy');
const { ragQueryCacheService } = require('../../middleware/ragTenantProtection');
const { validateAndNormalizePreComputedEmbedding } = require('../../lib/preComputedEmbedding');
const defaultSkillRepository = require('../../repositories/SkillRepository');
const defaultMcpToolRepository = require('../../repositories/McpToolRepository');
const defaultRagConfigRepository = require('../../repositories/RagConfigRepository');
const defaultRagNodeRepository = require('../../repositories/RagNodeRepository');
const defaultRegistry = require('../../config/modelRegistry');
const defaultModelCrypto = require('../../lib/modelCrypto');
const defaultLogger = require('../../lib/logger');

const httpError = (statusCode, message, code = null) => {
  const e = new Error(message);
  e.statusCode = statusCode;
  if (code) e.code = code;
  return e;
};

/**
 * Interfaz base `IMcpToolCommand`.
 */
class IMcpToolCommand {
  getToolDescriptor() {
    throw new Error('IMcpToolCommand.getToolDescriptor() debe ser implementado por subclases.');
  }

  async execute(_args, _sessionCtx) {
    throw new Error('IMcpToolCommand.execute() debe ser implementado por subclases.');
  }
}

/**
 * Comando: `search_context` — Búsqueda vectorial semántica sobre el grafo/store del RAG.
 */
class SearchContextCommand extends IMcpToolCommand {
  constructor(deps = {}) {
    super();
    this.ragConfigRepository = deps.ragConfigRepository || defaultRagConfigRepository;
    this.ragNodeRepository = deps.ragNodeRepository || defaultRagNodeRepository;
    this.llmHelper = deps.llmHelper || defaultLLMHelper;
    this.registry = deps.registry || defaultRegistry;
    this.modelCrypto = deps.modelCrypto || defaultModelCrypto;
    this.buildCredentials = deps.buildCredentials || buildCredentials;
    this.getVectorStore = deps.getVectorStore || getVectorStore;
    this.logger = deps.logger || defaultLogger;
  }

  getToolDescriptor() {
    return {
      name: 'search_context',
      description: 'Busca información en el grafo de conocimiento del RAG usando búsqueda vectorial semántica.',
      inputSchema: {
        type: 'object',
        properties: {
          query: { type: 'string', description: 'Texto de búsqueda para recuperar contexto relevante del grafo.' },
          preComputedEmbedding: {
            type: 'array',
            items: { type: 'number' },
            description: 'Embedding local (Edge AI 384d) pre-computado por el cliente.',
          },
        },
        required: ['query'],
      },
      zodShape: {
        query: z.string().describe('Texto de búsqueda para recuperar contexto relevante del grafo.'),
        preComputedEmbedding: z.array(z.number()).optional().describe('Embedding local (Edge AI 384d) pre-computado por el cliente.'),
      },
    };
  }

  async execute(args = {}, sessionCtx = {}) {
    const { ragId, callerUserId } = sessionCtx;
    const query = args.query;
    this.logger.info({ ragId, callerUserId, toolName: 'search_context' }, '[MCP Server] Execution audit');

    const ctx = await RagExecutionContext.load(ragId, {
      ragNodeRepository: this.ragNodeRepository,
      ragConfigRepository: this.ragConfigRepository,
      buildCredentials: this.buildCredentials,
      registry: this.registry,
      modelCrypto: this.modelCrypto,
    });
    if (!ctx) throw httpError(404, 'RAG no encontrado.');

    const { rag, dbEngine, storeCredentials, embedding: embSpec } = ctx;
    const topK = args.topK || rag.top_k || 5;

    const hasPrecomputed = Array.isArray(args.preComputedEmbedding) && args.preComputedEmbedding.length > 0;

    // Fase 3: embedding pre-computado SOLO si embSpec.isLocal (Edge AI), con validación 384d.
    // Para consultas normales por texto, cachear el embedding en Redis (ragQueryCacheService).
    const embedding = hasPrecomputed
      ? validateAndNormalizePreComputedEmbedding(args.preComputedEmbedding, embSpec)
      : await ragQueryCacheService.getOrComputeEmbedding(
          embSpec.model,
          query,
          () => this.llmHelper.getEmbedding(query, {
            provider: embSpec.provider,
            model: embSpec.model,
            apiKey: embSpec.apiKey,
            role: 'query',
            priority: 'query',
          })
        );

    const store = this.getVectorStore(dbEngine);
    await store.verifyConnection(storeCredentials).catch(() => {});

    const computeContext = async () => {
      const result = await store.retrieveContext(storeCredentials, embedding, ctx.ragId, topK, query);
      return (result.contexts || []).map((content, i) => ({
        id: result.nodeIds?.[i] || i,
        text: content,
      }));
    };

    // Fase 3: cachear contexto SOLO para consultas normales por texto (no para
    // embeddings pre-computados, para evitar envenenamiento de caché multi-usuario).
    const contexts = hasPrecomputed
      ? await computeContext()
      : await ragQueryCacheService.getOrComputeContext(ctx.ragId, topK, query, computeContext);

    return {
      contexts,
      count: contexts.length,
    };
  }
}

/**
 * Comando: `run_cypher` — Ejecución segura de Cypher de solo lectura vía `ReadOnlyCypherProxy`.
 */
class RunCypherCommand extends IMcpToolCommand {
  constructor(deps = {}) {
    super();
    this.ragConfigRepository = deps.ragConfigRepository || defaultRagConfigRepository;
    this.ragNodeRepository = deps.ragNodeRepository || defaultRagNodeRepository;
    this.cypherProxy = deps.cypherProxy || defaultCypherProxy;
    this.buildCredentials = deps.buildCredentials || buildCredentials;
    this.logger = deps.logger || defaultLogger;
  }

  getToolDescriptor() {
    return {
      name: 'run_cypher',
      description: 'Ejecuta una consulta Cypher de solo lectura en el grafo Neo4j del RAG. Requiere filtro $ragId.',
      inputSchema: {
        type: 'object',
        properties: {
          query: { type: 'string', description: 'Consulta Cypher de solo lectura. Debe incluir filtro por rag_id usando $ragId.' },
        },
        required: ['query'],
      },
      zodShape: {
        query: z.string().describe('Consulta Cypher de solo lectura. Debe incluir filtro por rag_id usando $ragId.'),
      },
    };
  }

  async execute(args = {}, sessionCtx = {}) {
    const { ragId, callerUserId, sessionId, ipAddress } = sessionCtx;
    const query = args.query;
    this.logger.info({ ragId, callerUserId, toolName: 'run_cypher' }, '[MCP Server] Execution audit');

    const ctx = await RagExecutionContext.load(ragId, {
      ragNodeRepository: this.ragNodeRepository,
      ragConfigRepository: this.ragConfigRepository,
      buildCredentials: this.buildCredentials,
      resolveStoreCredentials: false,
    });
    if (!ctx) throw httpError(404, 'RAG no encontrado.');

    const { rag, config, dbEngine } = ctx;
    if (dbEngine !== 'Neo4j') {
      throw httpError(400, 'run_cypher solo está disponible en RAGs con Neo4j.');
    }

    if (!config.advanced?.cypherRetrievalEnabled) {
      throw httpError(400, 'Cypher retrieval no está habilitado para este RAG.');
    }

    const credentials = this.buildCredentials(dbEngine, config, rag);
    return this.cypherProxy.executeSafeCypher(credentials, ctx.ragId, query, {
      userId: callerUserId || null,
      sessionId: sessionId || null,
      ipAddress: ipAddress || null,
    });
  }
}

/**
 * Comando: `get_skills` — Obtiene las habilidades (skills) asociadas al RAG.
 */
class GetSkillsCommand extends IMcpToolCommand {
  constructor(deps = {}) {
    super();
    this.skillRepository = deps.skillRepository || defaultSkillRepository;
    this.logger = deps.logger || defaultLogger;
  }

  getToolDescriptor() {
    return {
      name: 'get_skills',
      description: 'Obtiene las habilidades especializadas (skills) configuradas en este RAG.',
      inputSchema: {
        type: 'object',
        properties: {},
      },
      zodShape: null,
    };
  }

  async execute(_args = {}, sessionCtx = {}) {
    const { ragId, callerUserId } = sessionCtx;
    this.logger.info({ ragId, callerUserId, toolName: 'get_skills' }, '[MCP Server] Execution audit');

    const skills = await this.skillRepository.findByRagId(ragId);
    return {
      skills: (skills || []).map((s) => ({
        name: s.name,
        description: s.description,
        content: s.content,
      })),
      count: (skills || []).length,
    };
  }
}

/**
 * Comando: `execute_mcp_tool` — Invoca un nodo MCP adjunto al RAG (delegando en `McpNodeService` / CU09).
 */
class ExecuteMcpToolCommand extends IMcpToolCommand {
  constructor(deps = {}) {
    super();
    this.ragNodeRepository = deps.ragNodeRepository || defaultRagNodeRepository;
    this.mcpToolRepository = deps.mcpToolRepository || defaultMcpToolRepository;
    this.mcpNodeService = deps.mcpNodeService || null;
    this.logger = deps.logger || defaultLogger;
  }

  getToolDescriptor() {
    return {
      name: 'execute_mcp_tool',
      description: 'Ejecuta una herramienta MCP externa vinculada al RAG Node.',
      inputSchema: {
        type: 'object',
        properties: {
          toolName: { type: 'string', description: 'Nombre de la herramienta MCP adjunta al RAG.' },
          input: { type: 'object', description: 'Argumentos JSON para la herramienta.' },
        },
        required: ['toolName'],
      },
      zodShape: {
        toolName: z.string().describe('Nombre de la herramienta MCP adjunta al RAG.'),
        input: z.record(z.any()).optional().describe('Argumentos JSON para la herramienta.'),
      },
    };
  }

  async execute(args = {}, sessionCtx = {}) {
    const { ragId, callerUserId } = sessionCtx;
    const toolName = args.toolName;
    const input = args.input || {};
    this.logger.info({ ragId, callerUserId, toolName, mcpTool: toolName }, '[MCP Server] Execution audit');

    const rag = await this.ragNodeRepository.findByIdForInference(ragId);
    if (!rag) throw httpError(404, 'RAG no encontrado.');

    const mcpNodes = await this.mcpToolRepository.findActiveMcpNodesByRagId(ragId);
    const node = (mcpNodes || []).find((n) => n.tool_name === toolName);
    if (!node) throw httpError(404, `MCP tool "${toolName}" no encontrada en este RAG.`);

    const mcpNodeService = this.mcpNodeService || require('../McpNodeService');
    const result = await mcpNodeService.execute(node.id, ragId, rag.creator_id, input, {
      callerUserId,
      sessionId: sessionCtx.sessionId || null,
    });

    return { result };
  }
}

module.exports = {
  IMcpToolCommand,
  SearchContextCommand,
  RunCypherCommand,
  GetSkillsCommand,
  ExecuteMcpToolCommand,
};
