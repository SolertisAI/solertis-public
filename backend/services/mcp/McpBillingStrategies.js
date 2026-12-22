'use strict';

/**
 * @file McpBillingStrategies.js
 * @description Patrón Strategy (GoF) para facturación de invocaciones MCP (CU09).
 *
 * Estrategias:
 * - `FreeMcpBillingStrategy`: para nodos con `price_per_call_cents <= 0`.
 *   CERO llamadas a RPCs financieras (`atomic_direct_mcp_charge` / `atomic_mcp_charge` / `atomic_mcp_refund`).
 *   Solo registra uso en `mcp_usage_log`.
 * - `PaidAtomicMcpBillingStrategy`: para nodos con `price_per_call_cents > 0`.
 *   Calcula comisiones con `BadgeService`, cobra atómicamente vía RPC
 *   (`atomic_direct_mcp_charge` en modo directo, `atomic_mcp_charge` en modo integrado)
 *   y reembolsa atómicamente con `atomic_mcp_refund` si falla el endpoint externo.
 *   SIEMPRE verifica `const { data, error } = await supabase.rpc(...)`.
 */

const defaultSupabase = require('../../lib/supabase');
const { mcpNodeRepository: defaultMcpNodeRepo } = require('../../repositories/McpNodeRepository');
const defaultLogger = require('../../lib/logger');

class McpInsufficientOwnerFundsError extends Error {
  constructor(
    message = 'FONDOS_INSUFICIENTES_PROPIETARIO: El propietario del RAG Node no posee saldo suficiente para ejecutar esta herramienta MCP.'
  ) {
    super(message);
    this.name = 'McpInsufficientOwnerFundsError';
    this.statusCode = 402;
    this.code = 'INSUFFICIENT_RAG_OWNER_FUNDS';
  }
}

class IMcpBillingStrategy {
  async charge(_node, _payerCtx) {
    throw new Error('IMcpBillingStrategy.charge() debe ser implementado por subclases.');
  }

  async refund(_usageLogId, _errorMsg) {
    throw new Error('IMcpBillingStrategy.refund() debe ser implementado por subclases.');
  }
}

/**
 * Estrategia gratuita (`price_per_call_cents === 0`):
 * evita invocar RPCs financieras y elimina los falsos errores `402`.
 */
class FreeMcpBillingStrategy extends IMcpBillingStrategy {
  constructor(deps = {}) {
    super();
    this.mcpNodeRepository = deps.mcpNodeRepository || defaultMcpNodeRepo;
  }

  async charge(node, payerCtx = {}) {
    const usageLogId = await this.mcpNodeRepository.createFreeUsageLog({
      mcpNodeId: node.id,
      callerUserId: payerCtx.callerUserId || payerCtx.ragOwnerId || null,
      callerRagId: payerCtx.callerRagId || null,
      sessionId: payerCtx.sessionId || null,
      inputJson: payerCtx.input || {},
    });

    return {
      usageLogId,
      chargeCents: 0,
      platformFeeCents: 0,
      creatorEarningsCents: 0,
    };
  }

  async refund(usageLogId, errorMsg) {
    if (!usageLogId) return false;
    await this.mcpNodeRepository.markUsageLogFailed(usageLogId, errorMsg);
    return true;
  }
}

/**
 * Estrategia de pago atómica (`price_per_call_cents > 0`).
 */
class PaidAtomicMcpBillingStrategy extends IMcpBillingStrategy {
  constructor(deps = {}) {
    super();
    this.supabase = deps.supabaseClient || defaultSupabase;
    this.badgeService = deps.badgeService || null;
    this.logger = deps.logger || defaultLogger;
  }

  _getBadgeService() {
    return this.badgeService || require('../BadgeService');
  }

  async charge(node, payerCtx = {}) {
    const mode = payerCtx.mode || 'direct';
    const grossCharge = Number(node.price_per_call_cents) || 0;
    const hasExplicitConsumer = Boolean(payerCtx.callerUserId);
    const payerId = hasExplicitConsumer
      ? payerCtx.callerUserId
      : (mode === 'integrated' ? payerCtx.ragOwnerId : payerCtx.callerUserId);

    const badgeService = this._getBadgeService();
    const {
      consumerChargeCents: charge,
      platformFeeCents,
      creatorEarningsCents,
    } = await badgeService.resolveFeeBreakdown(grossCharge, {
      creatorId: node.creator_id || null,
      consumerId: payerId || null,
    });

    if (mode === 'integrated' && !hasExplicitConsumer) {
      const { data: logId, error: chargeError } = await this.supabase.rpc('atomic_mcp_charge', {
        p_rag_owner_id: payerCtx.ragOwnerId,
        p_rag_id: payerCtx.callerRagId,
        p_mcp_node_id: node.id,
        p_amount: charge,
        p_description: `Consumo de herramienta MCP: ${node.title}`,
      });

      if (chargeError) {
        if (chargeError.message && chargeError.message.includes('INSUFFICIENT_RAG_OWNER_FUNDS')) {
          throw new McpInsufficientOwnerFundsError();
        }
        const err = new Error(`Cobro denegado al propietario del RAG Node: ${chargeError.message}`);
        err.statusCode = 402;
        err.code = 'INSUFFICIENT_RAG_OWNER_FUNDS';
        throw err;
      }

      return {
        usageLogId: logId,
        chargeCents: charge,
        platformFeeCents,
        creatorEarningsCents,
      };
    }

    // Cobro directo al consumidor (tanto en invocación directa como cuando un consumidor dispara un MCP pago desde un RAG)
    const { data: logId, error: chargeError } = await this.supabase.rpc('atomic_direct_mcp_charge', {
      p_consumer_user_id: payerCtx.callerUserId,
      p_mcp_node_id: node.id,
      p_amount: charge,
      p_description: payerCtx.callerRagId
        ? `Consumo de herramienta MCP (${payerCtx.callerRagId}): ${node.title}`
        : `Consumo directo de herramienta MCP: ${node.title}`,
    });

    if (chargeError) {
      if (chargeError.message && chargeError.message.includes('INSUFFICIENT_CONSUMER_FUNDS')) {
        const err = new Error('Saldo insuficiente para ejecutar esta herramienta MCP.');
        err.statusCode = 402;
        err.code = 'INSUFFICIENT_CONSUMER_FUNDS';
        throw err;
      }
      const err = new Error(`Cobro denegado: ${chargeError.message}`);
      err.statusCode = 402;
      err.code = 'INSUFFICIENT_CONSUMER_FUNDS';
      throw err;
    }

    return {
      usageLogId: logId,
      chargeCents: charge,
      platformFeeCents,
      creatorEarningsCents,
    };
  }

  async refund(usageLogId, errorMsg) {
    if (!usageLogId) return false;

    const rpcRes = await this.supabase.rpc('atomic_mcp_refund', {
      p_usage_log_id: usageLogId,
      p_error_message: String(errorMsg || 'Fallo en ejecución de MCP Node externo').slice(0, 1000),
    });

    const refundError = rpcRes?.error || null;
    if (refundError) {
      this.logger.error(
        { err: refundError, usageLogId },
        '[PaidAtomicMcpBillingStrategy] Error ejecutando atomic_mcp_refund'
      );
      return false;
    }

    return true;
  }
}

module.exports = {
  IMcpBillingStrategy,
  FreeMcpBillingStrategy,
  PaidAtomicMcpBillingStrategy,
  McpInsufficientOwnerFundsError,
};
