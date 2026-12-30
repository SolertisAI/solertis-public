'use strict';

/**
 * @file control_InvocarHerramientaMCP.js
 * @description Controlador BCE de Fabricación Pura (Facade) para CU09:
 *   Invocar Herramienta MCP (Directa e Integrada).
 *
 * Orquesta:
 * - Selección de pipeline (`DirectMcpInvocationPipeline` vs `IntegratedRagMcpInvocationPipeline`)
 * - Ejecución del Template Method (`AbstractMcpInvocationPipeline`)
 * - Encolado idempotente de ganancias del creador vía `McpPayoutJobCommand` → `JobQueueService`
 */

const {
  DirectMcpInvocationPipeline,
  IntegratedRagMcpInvocationPipeline,
} = require('../services/mcp/AbstractMcpInvocationPipeline');
const { McpPayoutJobCommand } = require('../services/mcp/McpPayoutJobCommand');
const defaultLogger = require('../lib/logger');

class ControlInvocarHerramientaMCP {
  /**
   * @param {object} [deps]
   */
  constructor(deps = {}) {
    this.directPipeline = deps.directPipeline || new DirectMcpInvocationPipeline(deps);
    this.integratedPipeline = deps.integratedPipeline || new IntegratedRagMcpInvocationPipeline(deps);
    this.jobQueueService = deps.jobQueueService || null;
    this.logger = deps.logger || defaultLogger;
  }

  /**
   * Selecciona el pipeline concreto según el modo de invocación.
   * @param {'direct'|'integrated'} invocationMode
   */
  seleccionarPipeline(invocationMode) {
    return invocationMode === 'integrated' ? this.integratedPipeline : this.directPipeline;
  }

  /**
   * Encola el payout asíncrono e idempotente al creador cuando `creatorEarningsCents > 0`.
   */
  async encolarPayoutCreador(node, usageLogId, creatorEarningsCents) {
    if (!creatorEarningsCents || creatorEarningsCents <= 0) return null;

    const command = new McpPayoutJobCommand({
      creatorId: node.creator_id,
      amountCents: creatorEarningsCents,
      mcpNodeId: node.id,
      usageLogId,
      description: `Ingreso por uso de MCP Tool: ${node.title}`,
    });

    try {
      const queue = this.jobQueueService || require('../services/JobQueueService');
      return await command.enqueue(queue);
    } catch (jobErr) {
      this.logger.warn(jobErr, '[control_InvocarHerramientaMCP] Failed to enqueue MCP payout, will need reconciliation');
      return null;
    }
  }

  /**
   * Flujo de invocación directa (`POST /api/mcp/:id/invoke`).
   */
  async invocarDirecto(mcpNodeId, callerUserId, input = {}, options = {}) {
    if (!callerUserId) {
      const err = new Error('Usuario no autenticado.');
      err.statusCode = 401;
      throw err;
    }

    const pipeline = this.seleccionarPipeline('direct');
    const outcome = await pipeline.execute({
      mcpNodeId,
      callerUserId,
      callerRagId: null,
      input,
      sessionId: options.sessionId || null,
      clientIp: options.clientIp || null,
      ssrfValidator: options.ssrfValidator || null,
    });

    if (outcome.billingResult.creatorEarningsCents > 0 && outcome.billingResult.settled !== false) {
      await this.encolarPayoutCreador(
        outcome.node,
        outcome.billingResult.usageLogId,
        outcome.billingResult.creatorEarningsCents
      );
    } else if (outcome.billingResult.creatorEarningsCents > 0 && outcome.billingResult.settled === false) {
      this.logger.warn(
        {
          mcpNodeId: outcome.node?.id,
          usageLogId: outcome.billingResult.usageLogId,
          currentStatus: outcome.billingResult.currentStatus || null,
        },
        '[control_InvocarHerramientaMCP] Payout MCP omitido: el hold expiró o fue reembolsado antes de liquidar'
      );
    }

    return {
      data: outcome.data,
      meta: outcome.meta,
    };
  }

  /**
   * Flujo de invocación integrada desde un RAG Node (`McpNodeService.execute`).
   */
  async invocarDesdeRag(mcpNodeId, ragId, ragOwnerId, input = {}, options = {}) {
    const pipeline = this.seleccionarPipeline('integrated');
    const outcome = await pipeline.execute({
      mcpNodeId,
      callerUserId: options.callerUserId || null,
      callerRagId: ragId,
      ragOwnerId,
      input,
      sessionId: options.sessionId || null,
      clientIp: options.clientIp || null,
      ssrfValidator: options.ssrfValidator || null,
      rateLimiter: options.rateLimiter || null,
    });

    if (outcome.billingResult.creatorEarningsCents > 0 && outcome.billingResult.settled !== false) {
      await this.encolarPayoutCreador(
        outcome.node,
        outcome.billingResult.usageLogId,
        outcome.billingResult.creatorEarningsCents
      );
    } else if (outcome.billingResult.creatorEarningsCents > 0 && outcome.billingResult.settled === false) {
      this.logger.warn(
        {
          mcpNodeId: outcome.node?.id,
          usageLogId: outcome.billingResult.usageLogId,
          currentStatus: outcome.billingResult.currentStatus || null,
        },
        '[control_InvocarHerramientaMCP] Payout MCP omitido (RAG): el hold expiró o fue reembolsado antes de liquidar'
      );
    }

    return outcome.data;
  }
}

const controlInvocarHerramientaMCP = new ControlInvocarHerramientaMCP();

module.exports = {
  ControlInvocarHerramientaMCP,
  controlInvocarHerramientaMCP,
};
