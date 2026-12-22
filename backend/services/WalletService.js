"use strict";

/**
 * @file WalletService.js
 * @description Lógica de negocio para créditos y transacciones del usuario.
 * Las queries se delegan a TransactionRepository (Repository Pattern).
 */

const transactionRepository = require("../repositories/TransactionRepository");

class WalletService {
  /**
   * Obtiene el balance (credits) del usuario.
   * @param {string} userId
   * @returns {Promise<{credits: number}>}
   */
  async getBalance(userId) {
    // Reutiliza UserRepository indirectamente a través de la RPC atómica
    // (getCredits ya está en UserRepository, pero WalletService lo accede vía supabase directo
    //  para no crear dependencia circular si UserService ya importa WalletService)
    const supabase = transactionRepository.supabase;
    const { data, error } = await supabase
      .from("users")
      .select("credits")
      .eq("id", userId)
      .single();

    if (error) {
      if (error.code === 'PGRST116') {
        throw new Error("Usuario no encontrado en la base de datos");
      }
      throw new Error(`Error al obtener balance: ${error.message}`);
    }

    return { credits: data.credits };
  }

  /**
   * Deposita créditos para un usuario.
   * Registra en Transactions y actualiza Users vía RPC atómica.
   * @param {string} userId
   * @param {number} amount
   * @param {object} [options]
   * @param {string} [options.description]
   * @returns {Promise<{transaction: object, credits: null}>}
   */
  async deposit(userId, amount, options = {}) {
    // Validación server-side (defensa en profundidad): el monto debe ser un
    // número finito, > 0 y con tope máximo. Number.isFinite rechaza NaN/Infinity.
    if (!Number.isFinite(amount) || amount > 1_000_000) {
      throw new Error("El monto del depósito no es válido");
    }

    if (amount <= 0) {
      throw new Error("El monto del depósito debe ser mayor a 0");
    }

    const supabase = transactionRepository.supabase;
    const { data: transactions, error } = await supabase.rpc("atomic_deposit", {
      p_user_id: userId,
      p_amount: amount,
      p_description: options.description || `Depósito de ${amount} créditos`,
    });

    if (error) {
      throw new Error(`Error en depósito atómico: ${error.message}`);
    }

    const transaction = Array.isArray(transactions) ? transactions[0] : transactions;

    return {
      transaction,
      credits: null, // El frontend recarga el perfil tras depósito exitoso
    };
  }

  /**
   * Liquida de forma atómica una orden PayPal en 1 sola transacción ACID
   * (`atomic_settle_paypal_order`: paypal_payments + users.credits + transactions
   * + user_badges + audit_logs + financial_events_outbox).
   *
   * @param {object} params
   * @param {string} params.orderId
   * @param {string|null} params.captureId
   * @param {string} params.userId
   * @param {number} params.amount
   * @param {string|null} [params.badgeType=null]
   * @param {string|null} [params.idempotencyKey=null]
   * @param {object} [params.gatewayPayload={}]
   * @returns {Promise<object>}
   */
  async settlePayPalDeposit({
    orderId,
    captureId,
    userId,
    amount,
    badgeType = null,
    idempotencyKey = null,
    gatewayPayload = {},
  }) {
    if (!Number.isFinite(amount) || amount <= 0 || amount > 1_000_000) {
      throw new Error("El monto del depósito no es válido");
    }

    const supabase = transactionRepository.supabase;
    const { data, error } = await supabase.rpc("atomic_settle_paypal_order", {
      p_order_id: orderId,
      p_capture_id: captureId,
      p_user_id: userId,
      p_amount: amount,
      p_badge_type: badgeType,
      p_idempotency_key: idempotencyKey || `paypal-settle-${orderId}`,
      p_gateway_payload: gatewayPayload || {},
    });

    if (error) {
      throw new Error(`Error en RPC atomic_settle_paypal_order: ${error.message}`);
    }

    if (data && data.success === false) {
      throw new Error(data.message || "No se pudo liquidar el depósito PayPal");
    }

    // Wake-on-enqueue: `atomic_settle_paypal_order` inserta el evento financiero en
    // `financial_events_outbox` dentro de la transacción SQL; despertar al worker local.
    try {
      const { financialOutboxWorker } = require('../workers/FinancialOutboxWorker');
      financialOutboxWorker.wake();
    } catch (_) {
      // Non-fatal
    }

    return data;
  }

  /**
   * Obtiene el historial de transacciones del usuario.
   * @param {string} userId
   * @returns {Promise<object[]>}
   */
  async getTransactions(userId) {
    return transactionRepository.findByUser(userId);
  }

  /**
   * Bloquea créditos del usuario creador para una campaña de recompensas.
   * @param {string} userId
   * @param {number} amount
   * @param {string} campaignId
   * @returns {Promise<object>}
   */
  async lockCampaignFunds(userId, amount, campaignId) {
    if (!amount || amount <= 0) {
      throw new Error("El monto del pool debe ser mayor a 0");
    }

    const supabase = transactionRepository.supabase;
    const { data, error } = await supabase.rpc("atomic_lock_campaign_funds", {
      p_creator_id: userId,
      p_amount: amount,
      p_campaign_id: campaignId
    });

    if (error) {
      throw new Error(`Error en RPC atomic_lock_campaign_funds: ${error.message}`);
    }

    if (data && data.success === false) {
      throw new Error(data.message || "No se pudieron bloquear los fondos de la campaña");
    }

    return data;
  }

  /**
   * Distribuye las recompensas acumuladas y reembolsa el remanente al creador.
   * @param {string} campaignId
   * @param {object[]} distributions
   * @param {string} creatorId
   * @param {number} refund
   * @param {object} [options]
   * @param {string} [options.idempotencyKey]
   * @param {string|null} [options.settledBy]
   * @param {string} [options.strategy]
   * @returns {Promise<object>}
   */
  async settleCampaignRewards(campaignId, distributions, creatorId, refund, options = {}) {
    const supabase = transactionRepository.supabase;
    const {
      idempotencyKey = `settle-${campaignId}`,
      settledBy = creatorId || null,
      strategy = "delta_q_proportional_dust_refund",
    } = options;

    const { data, error } = await supabase.rpc("atomic_settle_campaign", {
      p_campaign_id: campaignId,
      p_distributions: distributions,
      p_creator_id: creatorId,
      p_refund: refund,
      p_idempotency_key: idempotencyKey,
      p_strategy: strategy,
      p_settled_by: settledBy,
    });

    if (error) {
      throw new Error(`Error en RPC atomic_settle_campaign: ${error.message}`);
    }

    if (data && data.success === false) {
      throw new Error(data.message || "No se pudo liquidar la campaña");
    }

    // Wake-on-enqueue: `atomic_settle_campaign` inserta eventos en
    // `financial_events_outbox` dentro de la transacción SQL.
    try {
      const { financialOutboxWorker } = require('../workers/FinancialOutboxWorker');
      financialOutboxWorker.wake();
    } catch (_) {
      // Non-fatal
    }

    return data;
  }
}

module.exports = new WalletService();
