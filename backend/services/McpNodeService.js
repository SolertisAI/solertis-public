'use strict';

/**
 * @file McpNodeService.js
 * @description Fachada retrocompatible para invocación integrada de nodos MCP desde RAGs (CU09).
 *
 * Delega la ejecución completa al pipeline unificado (`control_InvocarHerramientaMCP`)
 * y las llamadas HTTP salientes protegidas a `SsrfProtectionProxy`, eliminando la duplicación
 * con `McpController.invokeMcpNode`.
 */

const { MemoryRateLimiter } = require('./RateLimiter');
const logger = require('../lib/logger');
const SsrfValidator = require('./SsrfValidator');
const { SsrfProtectionProxy, ssrfProtectionProxy } = require('../proxies/SsrfProtectionProxy');
const { McpInsufficientOwnerFundsError } = require('./mcp/McpBillingStrategies');
const { controlInvocarHerramientaMCP } = require('../controls/control_InvocarHerramientaMCP');

class McpNodeService {
  static RATE_LIMITS = {
    free: { perMinute: 10, perDay: 100 },
    paid: { perMinute: 60, perDay: 10000 },
  };

  static _rateLimiter = new MemoryRateLimiter();
  static ssrfValidator = SsrfValidator.defaultInstance;

  static buildRateLimiter() {
    const { RedisRateLimiter } = require('./RateLimiter');
    if (process.env.REDIS_URL) {
      try {
        const Redis = require('ioredis');
        const client = new Redis(process.env.REDIS_URL, {
          maxRetriesPerRequest: 2,
          lazyConnect: true,
        });
        client.on('error', (e) => logger.warn(e, 'Redis error in RateLimiter, falling back to memory'));
        this._rateLimiter = new RedisRateLimiter(client);
        return;
      } catch (e) {
        logger.warn(e, 'Could not initialize Redis rate limiter, using memory fallback');
      }
    }
    this._rateLimiter = new MemoryRateLimiter();
  }

  /**
   * Invocación integrada desde un RAG Node (delegada a `control_InvocarHerramientaMCP`).
   */
  static async execute(mcpNodeId, ragId, ragOwnerId, input, options = {}) {
    return controlInvocarHerramientaMCP.invocarDesdeRag(
      mcpNodeId,
      ragId,
      ragOwnerId,
      input || {},
      {
        callerUserId: options.callerUserId || null,
        ssrfValidator: options.ssrfValidator || (this.ssrfValidator !== SsrfValidator.defaultInstance ? this.ssrfValidator : null),
        rateLimiter: this._rateLimiter,
        sessionId: options.sessionId || null,
        clientIp: options.clientIp || null,
      }
    );
  }

  static async runExternalHttp(url, input, timeoutMs, validator = this.ssrfValidator) {
    return this._runExternalHttp(url, input, timeoutMs, validator);
  }

  static async _runExternalHttp(url, input, timeoutMs, validator = this.ssrfValidator) {
    const proxy = validator && validator !== ssrfProtectionProxy.validator
      ? new SsrfProtectionProxy({ validator })
      : ssrfProtectionProxy;

    return proxy.executeSafePost(url, input, { timeoutMs });
  }
}

McpNodeService.McpInsufficientOwnerFundsError = McpInsufficientOwnerFundsError;

module.exports = McpNodeService;
