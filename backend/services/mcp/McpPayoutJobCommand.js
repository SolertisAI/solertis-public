'use strict';

/**
 * @file McpPayoutJobCommand.js
 * @description Patrón Command (GoF) para el pago asíncrono e idempotente de ganancias
 * al creador de un nodo MCP (CU09).
 *
 * Implementa `IAsyncJobCommand`:
 * - `getJobType()` → `'mcp-payout'`
 * - `getIdempotencyKey()` → `'mcp-payout:<usageLogId>'`
 * - `toPayload()` → payload normalizado para `job_queue`
 * - `enqueue(jobQueueService)` → encola en `job_queue` con clave de idempotencia
 * - `execute(payload)` → ejecuta la RPC `atomic_mcp_payout` verificando `{ data, error }`
 */

const defaultSupabase = require('../../lib/supabase');
const defaultLogger = require('../../lib/logger');

class IAsyncJobCommand {
  getJobType() {
    throw new Error('IAsyncJobCommand.getJobType() debe ser implementado.');
  }

  getIdempotencyKey() {
    throw new Error('IAsyncJobCommand.getIdempotencyKey() debe ser implementado.');
  }

  toPayload() {
    throw new Error('IAsyncJobCommand.toPayload() debe ser implementado.');
  }

  async execute(_payload) {
    throw new Error('IAsyncJobCommand.execute() debe ser implementado.');
  }
}

class McpPayoutJobCommand extends IAsyncJobCommand {
  /**
   * @param {object} params
   * @param {string} params.creatorId
   * @param {number} params.amountCents
   * @param {string} params.mcpNodeId
   * @param {string} params.usageLogId
   * @param {string} [params.description]
   * @param {object} [deps]
   */
  constructor(params = {}, deps = {}) {
    super();
    this.creatorId = params.creatorId;
    this.amountCents = Number(params.amountCents) || 0;
    this.mcpNodeId = params.mcpNodeId || null;
    this.usageLogId = params.usageLogId;
    this.description = params.description || 'Ingreso por uso de MCP Tool';
    this.supabase = deps.supabaseClient || defaultSupabase;
    this.logger = deps.logger || defaultLogger;
  }

  getJobType() {
    return 'mcp-payout';
  }

  getIdempotencyKey() {
    return `mcp-payout:${this.usageLogId}`;
  }

  toPayload() {
    return {
      creatorId: this.creatorId,
      amountCents: this.amountCents,
      mcpNodeId: this.mcpNodeId,
      usageLogId: this.usageLogId,
      description: this.description,
      idempotencyKey: this.getIdempotencyKey(),
    };
  }

  /**
   * Encola el comando en `JobQueueService` con `idempotencyKey`.
   * @param {object} [jobQueueService]
   * @returns {Promise<string>} jobId
   */
  async enqueue(jobQueueService) {
    const queue = jobQueueService || require('../JobQueueService');
    return queue.enqueue(this.getJobType(), this.toPayload(), this.getIdempotencyKey());
  }

  /**
   * Ejecuta la liquidación al creador vía RPC `atomic_mcp_payout`.
   * Respeta el contrato de `20261122_phase1c_expand_rpcs.sql`:
   *   `atomic_mcp_payout(p_creator_id, p_amount, p_description, p_usage_log_id)`
   *
   * @param {object} [overridePayload]
   * @returns {Promise<{ credited: boolean, skipped?: boolean, reason?: string, referenceId: string }>}
   */
  async execute(overridePayload = null) {
    const payload = overridePayload || this.toPayload();
    const { creatorId, amountCents, usageLogId, description } = payload;

    if (!creatorId) throw new Error('McpPayoutJobCommand: creatorId es requerido.');
    if (!usageLogId) throw new Error('McpPayoutJobCommand: usageLogId es requerido.');
    if (!Number.isFinite(Number(amountCents)) || Number(amountCents) <= 0) {
      throw new Error('McpPayoutJobCommand: amountCents debe ser > 0.');
    }

    const referenceId = String(usageLogId);
    const { error: rpcError } = await this.supabase.rpc('atomic_mcp_payout', {
      p_creator_id: creatorId,
      p_amount: Number(amountCents),
      p_description: description || 'Ingreso por uso de MCP Tool',
      p_usage_log_id: usageLogId,
    });

    if (rpcError) {
      if (rpcError.code === '23505' || (rpcError.message && rpcError.message.includes('duplicate key'))) {
        this.logger.warn({ usageLogId, referenceId }, '[McpPayoutJobCommand] Pago ya acreditado (idempotente)');
        return { credited: false, skipped: true, reason: 'already_paid', referenceId };
      }
      throw rpcError;
    }

    return { credited: true, referenceId };
  }
}

module.exports = {
  IAsyncJobCommand,
  McpPayoutJobCommand,
};
