'use strict';

/**
 * @file AbstractMcpInvocationPipeline.js
 * @description Patrón Template Method (GoF) que unifica la invocación directa (`McpController.invokeMcpNode`)
 * y la invocación integrada desde RAG (`McpNodeService.execute`) eliminando ~120 líneas duplicadas (CU09).
 *
 * Esqueleto invariante `execute(invocationCtx)`:
 *   1. `loadNode(mcpNodeId)`
 *   2. `authorizeAccess(node, invocationCtx)`
 *   3. `validateInputSchema(node, input)`
 *   4. `applyRateLimit(node, invocationCtx)`
 *   5. Pre-flight SSRF ANTES de cobrar (`ssrfProxy.validateSafeUrl`)
 *   6. `resolveBillingStrategy(node)` → `FreeMcpBillingStrategy` (price <= 0) | `PaidAtomicMcpBillingStrategy` (price > 0)
 *   7. `billingStrategy.charge(node, payerCtx)`
 *   8. `ssrfProxy.executeSafePost(node.endpoint_url, input, ...)`
 *   9. Éxito → `completeSuccess(...)` (`updateUsageLogSuccess` + `incrementMetricsAtomic`)
 *      Fallo → `handleFailure(...)` (`billingStrategy.refund` + throw 502)
 */

const { getCompiledSchema } = require('../../lib/ajvCache');
const { mcpNodeRepository: defaultMcpNodeRepo } = require('../../repositories/McpNodeRepository');
const { mcpVisibilityProxy: defaultVisibilityProxy } = require('../../proxies/McpVisibilityProxy');
const { ssrfProtectionProxy: defaultSsrfProxy, SsrfProtectionProxy } = require('../../proxies/SsrfProtectionProxy');
const {
  FreeMcpBillingStrategy,
  PaidAtomicMcpBillingStrategy,
} = require('./McpBillingStrategies');

class AbstractMcpInvocationPipeline {
  /**
   * @param {object} [deps]
   */
  constructor(deps = {}) {
    this.mcpNodeRepository = deps.mcpNodeRepository || defaultMcpNodeRepo;
    this.visibilityProxy = deps.visibilityProxy || defaultVisibilityProxy;
    this.ssrfProxy = deps.ssrfProxy || defaultSsrfProxy;
    this.freeBillingStrategy = deps.freeBillingStrategy || new FreeMcpBillingStrategy({
      mcpNodeRepository: this.mcpNodeRepository,
    });
    this.paidBillingStrategy = deps.paidBillingStrategy || new PaidAtomicMcpBillingStrategy({
      supabaseClient: deps.supabaseClient,
      badgeService: deps.badgeService,
      logger: deps.logger,
    });
  }

  /**
   * Método plantilla (Template Method): coordina el flujo completo de invocación MCP.
   *
   * @param {object} invocationCtx
   * @param {string} invocationCtx.mcpNodeId
   * @param {string|null} [invocationCtx.callerUserId]
   * @param {string|null} [invocationCtx.callerRagId]
   * @param {string|null} [invocationCtx.ragOwnerId]
   * @param {object} [invocationCtx.input]
   * @param {string|null} [invocationCtx.sessionId]
   * @param {string|null} [invocationCtx.clientIp]
   * @param {object} [invocationCtx.ssrfValidator] - validador SSRF opcional (compatibilidad DI)
   * @returns {Promise<{ data: any, meta: object, node: object, billingResult: object }>}
   */
  async execute(invocationCtx) {
    const input = invocationCtx.input || {};
    const node = await this.loadNode(invocationCtx.mcpNodeId);

    await this.authorizeAccess(node, invocationCtx);
    this.validateInputSchema(node, input);
    await this.applyRateLimit(node, invocationCtx);

    const activeSsrfProxy = this._resolveSsrfProxy(invocationCtx);

    // Pre-flight SSRF ANTES de cualquier operación de facturación
    await activeSsrfProxy.validateSafeUrl(node.endpoint_url, {
      ragId: invocationCtx.callerRagId || null,
      userId: invocationCtx.callerUserId || invocationCtx.ragOwnerId || null,
      sessionId: invocationCtx.sessionId || null,
      ipAddress: invocationCtx.clientIp || null,
      metadata: {
        phase: 'pre_billing',
        mcp_node_id: node.id,
        tool_name: node.tool_name || null,
      },
    });

    const billingStrategy = this.resolveBillingStrategy(node);
    const billingResult = await billingStrategy.charge(node, {
      mode: this.getMode(),
      callerUserId: invocationCtx.callerUserId || null,
      callerRagId: invocationCtx.callerRagId || null,
      ragOwnerId: invocationCtx.ragOwnerId || null,
      sessionId: invocationCtx.sessionId || null,
      input,
    });

    const startTime = Date.now();
    let result;
    let success = false;
    let errorMsg = null;

    try {
      result = await activeSsrfProxy.executeSafePost(node.endpoint_url, input, {
        timeoutMs: node.timeout_ms,
        mcpNodeId: node.id,
        circuitKey: node.id,
        ragId: invocationCtx.callerRagId || null,
        userId: invocationCtx.callerUserId || invocationCtx.ragOwnerId || null,
        sessionId: invocationCtx.sessionId || null,
        ipAddress: invocationCtx.clientIp || null,
        toolName: node.tool_name || null,
      });
      success = true;
    } catch (execErr) {
      errorMsg = execErr.message || 'Unknown external execution error';
    }

    const durationMs = Date.now() - startTime;

    if (success) {
      await this.completeSuccess(node, billingResult, input, result, durationMs);
      return {
        data: result,
        meta: {
          duration_ms: durationMs,
          charge_cents: billingResult.chargeCents,
          status: 'success',
          usage_log_id: billingResult.usageLogId,
        },
        node,
        billingResult,
      };
    }

    await this.handleFailure(billingStrategy, billingResult.usageLogId, errorMsg);

    const err = new Error(`Fallo en ejecución de MCP Node externo: ${errorMsg}`);
    err.statusCode = 502;
    err.usageLogId = billingResult.usageLogId;
    throw err;
  }

  _resolveSsrfProxy(invocationCtx) {
    if (invocationCtx.ssrfValidator) {
      return new SsrfProtectionProxy({
        validator: invocationCtx.ssrfValidator,
        supabaseClient: this.ssrfProxy.supabase,
        logger: this.ssrfProxy.logger,
      });
    }
    return this.ssrfProxy;
  }

  getMode() {
    return 'direct';
  }

  async loadNode(mcpNodeId) {
    const node = await this.mcpNodeRepository.findByIdForInvocation(mcpNodeId);
    if (!node) {
      const err = new Error('MCP Node no encontrado.');
      err.statusCode = 404;
      throw err;
    }
    return node;
  }

  async authorizeAccess(_node, _invocationCtx) {
    // Hook sobreescrito por subclases
  }

  async applyRateLimit(_node, _invocationCtx) {
    // Hook sobreescrito por subclases
  }

  validateInputSchema(node, input) {
    let validate;
    try {
      validate = getCompiledSchema(`${node.id}_${node.updated_at || ''}`, node.input_schema);
    } catch (schemaErr) {
      const err = new Error(`Schema inválido en MCP Node: ${schemaErr.message}`);
      err.statusCode = 500;
      throw err;
    }

    if (!validate(input)) {
      const messages = validate.errors.map((e) => `${e.instancePath} ${e.message}`).join(', ');
      const err = new Error(`Input inválido: ${messages}`);
      err.statusCode = 400;
      throw err;
    }
  }

  resolveBillingStrategy(node) {
    const price = Number(node.price_per_call_cents) || 0;
    return price > 0 ? this.paidBillingStrategy : this.freeBillingStrategy;
  }

  async completeSuccess(node, billingResult, input, outputJson, durationMs) {
    const res = await this.mcpNodeRepository.updateUsageLogSuccess(billingResult.usageLogId, {
      outputJson,
      durationMs,
      inputJson: input,
      platformFeeCents: billingResult.platformFeeCents,
      creatorEarningsCents: billingResult.creatorEarningsCents,
    });

    const settled = typeof res?.settled === 'boolean' ? res.settled : true;
    billingResult.settled = settled;
    billingResult.currentStatus = res?.currentStatus || (settled ? 'success' : null);

    await this.mcpNodeRepository.incrementMetricsAtomic(
      node.id,
      settled ? billingResult.chargeCents : 0,
      node
    );

    return { settled, currentStatus: billingResult.currentStatus };
  }

  async handleFailure(billingStrategy, usageLogId, errorMsg) {
    await billingStrategy.refund(usageLogId, errorMsg);
  }
}

/**
 * Especialización para invocación directa (`POST /api/mcp/:id/invoke`).
 */
class DirectMcpInvocationPipeline extends AbstractMcpInvocationPipeline {
  getMode() {
    return 'direct';
  }

  async authorizeAccess(node, invocationCtx) {
    await this.visibilityProxy.assertCanAccess(node, invocationCtx.callerUserId, {
      clientIp: invocationCtx.clientIp || null,
    });
  }
}

/**
 * Especialización para invocación integrada desde un RAG Node (`McpNodeService.execute`).
 */
class IntegratedRagMcpInvocationPipeline extends AbstractMcpInvocationPipeline {
  constructor(deps = {}) {
    super(deps);
    this.rateLimiter = deps.rateLimiter || null;
    this.rateLimits = deps.rateLimits || {
      free: { perMinute: 10, perDay: 100 },
      paid: { perMinute: 60, perDay: 10000 },
    };
  }

  getMode() {
    return 'integrated';
  }

  async applyRateLimit(node, invocationCtx) {
    const limiter = invocationCtx.rateLimiter || this.rateLimiter;
    if (!limiter || typeof limiter.checkLimit !== 'function') return;

    const isFree = (Number(node.price_per_call_cents) || 0) === 0;
    const limits = isFree ? this.rateLimits.free : this.rateLimits.paid;
    const key = `${node.id}:${invocationCtx.callerRagId || 'global'}`;
    await limiter.checkLimit(key, limits);
  }
}

module.exports = {
  AbstractMcpInvocationPipeline,
  DirectMcpInvocationPipeline,
  IntegratedRagMcpInvocationPipeline,
};
