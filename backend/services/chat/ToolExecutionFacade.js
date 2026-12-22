'use strict';

/**
 * @file ToolExecutionFacade.js
 * @description Facade para la ejecución segura de herramientas durante el bucle ReAct (CU08):
 *   - Herramientas MCP nativas del Marketplace (`McpNodeService.execute`)
 *   - Herramientas REST custom y MCP JSON-RPC protegidas por `SsrfProtectionProxy`
 *     y descifrado dual-read de cabeceras vía `EncryptedToolHeadersDecorator`.
 */

const { ssrfProtectionProxy } = require('../../proxies/SsrfProtectionProxy');
const { encryptedToolHeadersDecorator } = require('../rag/EncryptedToolHeadersDecorator');

class ToolExecutionFacade {
  /**
   * @param {object} [deps]
   * @param {object} [deps.ssrfProxy]
   * @param {object} [deps.headersDecorator]
   * @param {Function} [deps.fetchImpl]
   */
  constructor(deps = {}) {
    this.ssrfProxy = deps.ssrfProxy || ssrfProtectionProxy;
    this.headersDecorator = deps.headersDecorator || encryptedToolHeadersDecorator;
    this.fetchImpl = deps.fetchImpl || null;
  }

  /**
   * Ejecuta una herramienta (MCP nativa, REST custom o MCP JSON-RPC) con protección SSRF
   * y descifrado dual-read (`headers_enc` -> fallback `headers`).
   *
   * @param {object} toolDef
   * @param {string|object} rawArgs
   * @param {string} ragId
   * @param {string} ragOwnerId
   * @param {object} [opts]
   * @returns {Promise<any>}
   */
  async executeTool(toolDef, rawArgs, ragId, ragOwnerId, opts = {}) {
    let args;
    try {
      args = typeof rawArgs === 'string' ? JSON.parse(rawArgs) : (rawArgs || {});
    } catch {
      args = { query: rawArgs };
    }

    // 1. Herramienta MCP nativa del marketplace (paga siempre el consumidor cuando existe callerUserId)
    if (toolDef._nativeMcpNodeId) {
      const McpNodeService = require('../McpNodeService');
      const consumerUserId = opts.userId || opts.ctx?.userId || null;
      return await McpNodeService.execute(toolDef._nativeMcpNodeId, ragId, ragOwnerId, args, {
        sessionId: opts.sessionId || opts.ctx?.sessionId || null,
        clientIp: opts.ipAddress || null,
        callerUserId: consumerUserId,
      });
    }

    const rawUrl = toolDef.mcpUrl || toolDef.mcp_url;
    if (rawUrl) {
      // Dual-read de headers (headers_enc AES-256-GCM o headers legado)
      const resolvedHeaders = this.headersDecorator.revealHeaders(toolDef);
      const auditContext = {
        ragId,
        userId: opts.userId || ragOwnerId || null,
        sessionId: opts.sessionId || null,
        ipAddress: opts.ipAddress || null,
        toolName: toolDef.name || null,
      };

      const isRestApi = !rawUrl.includes('/mcp') && !rawUrl.includes('/sse') && !rawUrl.includes('/messages');

      if (isRestApi) {
        const url = new URL(rawUrl);
        for (const [k, v] of Object.entries(args)) {
          url.searchParams.set(k, String(v));
        }

        // Validar URL anti-SSRF antes de salir a red
        const safeUrl = await this.ssrfProxy.validateSafeUrl(url.toString(), auditContext);
        let defaultFetch = globalThis.fetch;
        try {
          defaultFetch = require('cross-fetch');
        } catch {
          defaultFetch = globalThis.fetch;
        }
        const fetchFn = this.fetchImpl || defaultFetch;
        const res = await fetchFn(safeUrl.toString(), {
          method: 'GET',
          headers: { Accept: 'application/json, text/plain', ...resolvedHeaders },
          redirect: 'manual',
          signal: opts.signal || AbortSignal.timeout(10000),
        });

        const rawBody = await res.text();
        if (!res.ok) throw new Error(`REST Tool HTTP ${res.status}: ${rawBody.slice(0, 200)}`);
        try {
          return JSON.parse(rawBody);
        } catch {
          return { response: rawBody };
        }
      }

      // MCP JSON-RPC POST vía SsrfProtectionProxy (valida SSRF, bloquea redirects, circuit breaker, audit log)
      const messagesUrl = rawUrl.replace(/\/sse$/, '/messages').replace(/\/mcp$/, '/messages');
      const data = await this.ssrfProxy.executeSafePost(
        messagesUrl,
        {
          jsonrpc: '2.0',
          id: `call-${Date.now()}`,
          method: 'tools/call',
          params: { name: toolDef.name, arguments: args },
        },
        {
          headers: resolvedHeaders,
          timeoutMs: opts.timeoutMs || 10000,
          ragId,
          userId: auditContext.userId,
          sessionId: auditContext.sessionId,
          ipAddress: auditContext.ipAddress,
          toolName: toolDef.name,
        }
      );

      if (typeof data === 'string') return { response: data };
      return data?.result?.content || data;
    }

    throw new Error(`Definición de herramienta no soportada: ${toolDef?.name || 'unknown'}`);
  }
}

const toolExecutionFacade = new ToolExecutionFacade();

module.exports = {
  ToolExecutionFacade,
  toolExecutionFacade,
};
