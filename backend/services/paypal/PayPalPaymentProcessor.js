"use strict";

/**
 * @file PayPalPaymentProcessor.js
 * @description Patrón GoF Template Method (`AbstractPaymentProcessor` + `PayPalPaymentProcessor`)
 *   coordinando validación de estado (`IPaymentOrderState`), lock atómico multi-instancia
 *   (`atomic_claim_paypal_order`), captura en pasarela (`IPaymentGateway`) y liquidación
 *   transaccional ACID en 1 sola RPC (`atomic_settle_paypal_order`).
 *
 * Referencias:
 *   - Refactor CU20.md (§1, §2, §3, Modelo ER)
 *   - supabase/migrations/20261122_phase1c_expand_rpcs.sql (`atomic_settle_paypal_order`)
 *   - supabase/migrations/20261120_paypal_atomic_claim_rpc.sql (`atomic_claim_paypal_order`, `atomic_release_paypal_order`)
 */

const defaultSupabase = require("../../lib/supabase");
const defaultWalletService = require("../WalletService");
const defaultBadgeService = require("../BadgeService");
const defaultAuditLogService = require("../AuditLogService");
const { PayPalPaymentEntity } = require("./PayPalOrderStates");

const MAX_AMOUNT = 1_000_000;

function isValidAmount(amount) {
  return (
    typeof amount === "number" &&
    Number.isFinite(amount) &&
    amount > 0 &&
    amount <= MAX_AMOUNT
  );
}

/**
 * Detecta si un error de Supabase indica únicamente que la RPC aún no existe
 * en el esquema o no está mockeada en un test legacy (para fallback Expand-and-Contract).
 * Cualquier otro error real de BD/lógica NO coincide y se propaga siempre.
 *
 * @param {object|Error|null} error
 * @returns {boolean}
 */
function isRpcUnavailableError(error) {
  if (!error) return false;
  const code = String(error.code || "");
  const msg = String(error.message || "");
  return (
    code === "42883" ||
    code === "PGRST202" ||
    /not mocked/i.test(msg) ||
    /could not find the function/i.test(msg)
  );
}

/**
 * Clase base abstracta del patrón Template Method para liquidación idempotente de pagos.
 */
class AbstractPaymentProcessor {
  constructor() {
    /** @type {Set<string>} Lock en proceso complementario al lock ACID en Postgres */
    this.inFlightOrders = new Set();
  }

  /**
   * Método plantilla (`Template Method`) que unifica el algoritmo de liquidación
   * tanto para captura síncrona (`FRONTEND`) como asíncrona (`WEBHOOK`).
   *
   * @param {object} params
   * @param {string} params.orderId
   * @param {string|null} [params.userId]
   * @param {'FRONTEND'|'WEBHOOK'} [params.captureSource='FRONTEND']
   * @param {object|null} [params.webhookResource]
   * @param {string|null} [params.ipAddress]
   * @param {string|null} [params.idempotencyKey]
   * @returns {Promise<object>}
   */
  async settlePayment({
    orderId,
    userId = null,
    captureSource = "FRONTEND",
    webhookResource = null,
    ipAddress = null,
    idempotencyKey = null,
  }) {
    // 1. Defensa rápida en proceso contra doble clic / carrera concurrente
    if (this.inFlightOrders.has(orderId)) {
      if (captureSource === "WEBHOOK") {
        return { success: true, skipped: true, reason: "IN_FLIGHT" };
      }
      const err = new Error(
        "Esta orden ya está siendo procesada. Intenta nuevamente en unos segundos."
      );
      err.statusCode = 409;
      err.code = "ORDER_CAPTURE_IN_PROGRESS";
      throw err;
    }

    this.inFlightOrders.add(orderId);
    let claimed = false;

    try {
      // 2. Cargar entidad y verificar idempotencia / estado válido (State Pattern)
      const paymentEntity = await this.findPaymentEntity(orderId);
      const context = this.resolveSettlementContext({
        orderId,
        userId,
        captureSource,
        webhookResource,
        paymentEntity,
        ipAddress,
        idempotencyKey,
      });

      if (context.skip) {
        return { success: true, skipped: true, reason: context.reason };
      }

      const idempotencyCheck = this.verifyIdempotency(paymentEntity, context.userId, captureSource);
      if (idempotencyCheck.alreadyCaptured) {
        return {
          success: true,
          alreadyCaptured: true,
          capturedAmount: idempotencyCheck.capturedAmount,
        };
      }
      if (idempotencyCheck.skip) {
        return { success: true, skipped: true, reason: idempotencyCheck.reason };
      }

      // 3. Adquirir lock atómico multi-instancia (atomic_claim_paypal_order)
      const claim = await this.claimOrder(orderId, {
        userId: context.userId,
        amount: context.initialAmount,
        badgeType: context.initialBadgeType,
      });

      if (claim.status === "FORBIDDEN") {
        const err = new Error("No tienes permiso para capturar esta orden de pago");
        err.statusCode = 403;
        err.code = "ORDER_FORBIDDEN";
        throw err;
      }

      if (claim.status === "CAPTURED") {
        return {
          success: true,
          alreadyCaptured: true,
          capturedAmount: Number(claim.amount || context.initialAmount || 0),
        };
      }

      if (!claim.claimed) {
        if (captureSource === "WEBHOOK") {
          return { success: true, skipped: true, reason: "ALREADY_CLAIMED" };
        }
        const err = new Error(
          "Esta orden ya está siendo procesada. Intenta nuevamente en unos segundos."
        );
        err.statusCode = 409;
        err.code = "ORDER_CAPTURE_IN_PROGRESS";
        throw err;
      }

      claimed = true;
      if (paymentEntity && paymentEntity.canCapture()) {
        paymentEntity.startCapture();
      }

      // 4. Ejecutar captura en la pasarela si corresponde y validar resultado
      const captureOutcome = await this.executeGatewayCaptureIfNeeded(
        orderId,
        captureSource,
        context
      );

      if (captureOutcome.rejected) {
        await this.releaseOrderClaim(orderId, captureOutcome.releaseStatus || "CREATED");
        claimed = false;
        const err = new Error(captureOutcome.message);
        err.statusCode = captureOutcome.statusCode || 400;
        err.code = captureOutcome.code || "CAPTURE_REJECTED";
        throw err;
      }

      const { amount, captureId, badgeType, gatewayPayload } = captureOutcome;
      const effectiveIdempotencyKey =
        context.idempotencyKey || `paypal-settle-${orderId}`;

      // 5. Liquidación ACID en 1 sola transacción vía `atomic_settle_paypal_order`
      const settlement = await this.settleOrderAtomic({
        orderId,
        captureId,
        userId: context.userId,
        amount,
        badgeType,
        idempotencyKey: effectiveIdempotencyKey,
        gatewayPayload,
      });

      let badgeAwarded = false;
      let transaction = null;

      if (settlement.settled) {
        claimed = false;
        if (paymentEntity && paymentEntity.status !== "CAPTURED") {
          paymentEntity.markCaptured(captureId);
        }

        if (settlement.data?.idempotent) {
          return {
            success: true,
            alreadyCaptured: true,
            capturedAmount: amount,
            badgeType,
            badgeAwarded: false,
          };
        }

        badgeAwarded = Boolean(badgeType);
        transaction = settlement.data?.transaction_id
          ? {
              id: settlement.data.transaction_id,
              amount,
              balance_after: settlement.data.balance_after,
            }
          : null;
      } else {
        // Fallback legacy (solo cuando la RPC no existe / no está mockeada)
        const deposit = await this.creditUserWallet(context.userId, amount);
        await this.markPaymentCapturedLegacy(orderId, captureId, paymentEntity);
        claimed = false;
        transaction = deposit.transaction;

        if (badgeType) {
          badgeAwarded = await this.awardSponsorBadge(context.userId, badgeType);
        }

        await this.recordLegacyAudit({
          userId: context.userId,
          captureSource,
          ipAddress,
          amount,
          orderId,
          captureId,
          badgeType,
        });
      }

      return {
        success: true,
        capturedAmount: amount,
        badgeType,
        badgeAwarded,
        transaction,
      };
    } catch (error) {
      if (claimed) {
        await this.releaseOrderClaim(orderId, "CREATED");
      }
      throw error;
    } finally {
      this.inFlightOrders.delete(orderId);
    }
  }

  // Hooks a implementar por subclases concretas
  async findPaymentEntity(_orderId) {
    throw new Error("findPaymentEntity() debe ser implementado");
  }

  resolveSettlementContext(_params) {
    throw new Error("resolveSettlementContext() debe ser implementado");
  }

  verifyIdempotency(_paymentEntity, _userId, _captureSource) {
    throw new Error("verifyIdempotency() debe ser implementado");
  }

  async claimOrder(_orderId, _options) {
    throw new Error("claimOrder() debe ser implementado");
  }

  async releaseOrderClaim(_orderId, _newStatus) {
    throw new Error("releaseOrderClaim() debe ser implementado");
  }

  async executeGatewayCaptureIfNeeded(_orderId, _captureSource, _context) {
    throw new Error("executeGatewayCaptureIfNeeded() debe ser implementado");
  }

  async settleOrderAtomic(_params) {
    throw new Error("settleOrderAtomic() debe ser implementado");
  }

  async creditUserWallet(_userId, _amount) {
    throw new Error("creditUserWallet() debe ser implementado");
  }

  async awardSponsorBadge(_userId, _badgeType) {
    throw new Error("awardSponsorBadge() debe ser implementado");
  }

  async markPaymentCapturedLegacy(_orderId, _captureId, _paymentEntity) {
    throw new Error("markPaymentCapturedLegacy() debe ser implementado");
  }

  async recordLegacyAudit(_params) {
    throw new Error("recordLegacyAudit() debe ser implementado");
  }
}

/**
 * Procesador concreto para pagos PayPal (CU20).
 */
class PayPalPaymentProcessor extends AbstractPaymentProcessor {
  /**
   * @param {object} [deps]
   * @param {object} deps.gateway - `IPaymentGateway` (normalmente `AuditedPaymentGatewayDecorator`)
   * @param {object} [deps.supabaseClient]
   * @param {object} [deps.walletService]
   * @param {object} [deps.badgeService]
   * @param {object} [deps.auditLogService]
   */
  constructor({
    gateway,
    supabaseClient,
    walletService,
    badgeService,
    auditLogService,
  } = {}) {
    super();
    if (!gateway) {
      throw new Error("PayPalPaymentProcessor requiere una instancia de IPaymentGateway");
    }
    this.gateway = gateway;
    this.supabase = supabaseClient || defaultSupabase;
    this.walletService = walletService || defaultWalletService;
    this.badgeService = badgeService || defaultBadgeService;
    this.auditLogService = auditLogService || defaultAuditLogService;

    // Fallback en memoria para entornos/tests sin tabla migrada
    this.inMemoryPayments = new Map();
    this._dbWarningLogged = false;
  }

  _logDbFallbackOnce(op, err) {
    if (!this._dbWarningLogged) {
      this._dbWarningLogged = true;
      console.warn(
        `[PayPalPaymentProcessor] Fallo al operar sobre public.paypal_payments (${op}): ${err?.message || err}. ` +
          "Usando fallback en memoria. Ejecuta supabase/migrations/20261120_paypal_atomic_claim_rpc.sql."
      );
    }
  }

  clearInMemoryStateForTests() {
    this.inMemoryPayments.clear();
    this.inFlightOrders.clear();
  }

  /**
   * Persiste una orden recién creada en `paypal_payments` y en caché local.
   * En producción es fail-closed (propaga errores de BD sin fallback en memoria).
   * @param {PayPalPaymentEntity|object} paymentRecord
   */
  async persistInitialOrder(paymentRecord) {
    const row =
      typeof paymentRecord.toRecord === "function"
        ? paymentRecord.toRecord()
        : { ...paymentRecord };

    const isProd = process.env.NODE_ENV === "production";
    if (!isProd) {
      this.inMemoryPayments.set(row.paypal_order_id, { ...row });
    }

    try {
      const { error } = await this.supabase.from("paypal_payments").insert(row);
      if (error) throw error;
    } catch (err) {
      if (isProd) {
        throw err;
      }
      this._logDbFallbackOnce("insert", err);
    }
  }

  async findPaymentEntity(orderId) {
    const isProd = process.env.NODE_ENV === "production";
    let row = null;
    try {
      const { data, error } = await this.supabase
        .from("paypal_payments")
        .select("*")
        .eq("paypal_order_id", orderId)
        .maybeSingle();
      if (error) throw error;
      row = isProd ? (data || null) : (data || this.inMemoryPayments.get(orderId) || null);
    } catch (err) {
      if (isProd) {
        throw err;
      }
      this._logDbFallbackOnce("select", err);
      row = this.inMemoryPayments.get(orderId) || null;
    }

    return row ? PayPalPaymentEntity.new(row) : null;
  }

  resolveSettlementContext({
    orderId,
    userId,
    captureSource,
    webhookResource,
    paymentEntity,
    ipAddress,
    idempotencyKey,
  }) {
    if (captureSource === "WEBHOOK") {
      const targetUserId = paymentEntity?.user_id || webhookResource?.custom_id || userId || null;
      const amount =
        Number(webhookResource?.amount?.value) || Number(paymentEntity?.amount) || 0;
      const currency = String(webhookResource?.amount?.currency_code || "").toUpperCase();

      if (!targetUserId || !isValidAmount(amount) || currency !== "USD") {
        return { skip: true, reason: "INVALID_WEBHOOK_PAYLOAD" };
      }

      return {
        skip: false,
        orderId,
        userId: targetUserId,
        initialAmount: amount,
        initialBadgeType: this.gateway.badgeForAmount(amount),
        webhookResource,
        ipAddress,
        idempotencyKey,
      };
    }

    return {
      skip: false,
      orderId,
      userId,
      initialAmount: paymentEntity?.amount || null,
      initialBadgeType: paymentEntity?.badge_type || null,
      webhookResource: null,
      ipAddress,
      idempotencyKey,
    };
  }

  /**
   * Verifica idempotencia y propiedad usando `IPaymentOrderState.canCapture()`.
   */
  verifyIdempotency(paymentEntity, userId, captureSource) {
    if (!paymentEntity) {
      return { alreadyCaptured: false, skip: false };
    }

    if (userId && paymentEntity.user_id && String(paymentEntity.user_id) !== String(userId)) {
      const err = new Error("No tienes permiso para capturar esta orden de pago");
      err.statusCode = 403;
      err.code = "ORDER_FORBIDDEN";
      throw err;
    }

    if (!paymentEntity.canCapture()) {
      if (paymentEntity.status === "CAPTURED") {
        return {
          alreadyCaptured: true,
          capturedAmount: Number(paymentEntity.amount || 0),
        };
      }
      if (captureSource === "WEBHOOK") {
        return { alreadyCaptured: false, skip: true, reason: `STATE_${paymentEntity.status}` };
      }
      // Delega el mensaje/código de rechazo al propio objeto State
      paymentEntity.startCapture();
    }

    return { alreadyCaptured: false, skip: false };
  }

  async claimOrder(orderId, { userId = null, amount = null, badgeType = null } = {}) {
    const isProd = process.env.NODE_ENV === "production";
    const { data, error } = await this.supabase.rpc("atomic_claim_paypal_order", {
      p_order_id: orderId,
      p_user_id: userId,
      p_amount: amount,
      p_badge_type: badgeType,
    });

    if (!error && data && typeof data.claimed === "boolean") {
      return { ...data, viaRpc: true };
    }

    if (isProd || (error && !isRpcUnavailableError(error))) {
      const err = new Error(`Error en RPC atomic_claim_paypal_order: ${error?.message || error || "respuesta inválida"}`);
      err.code = error?.code || "PAYPAL_CLAIM_RPC_ERROR";
      err.statusCode = 500;
      throw err;
    }

    // Fallback local (solo entornos no productivos) cuando la RPC aún no está disponible/mockeada
    const existing = await this.findPaymentEntity(orderId);
    if (existing && userId && existing.user_id && existing.user_id !== userId) {
      return {
        claimed: false,
        status: "FORBIDDEN",
        owner_id: existing.user_id,
        amount: existing.amount,
        viaRpc: false,
      };
    }
    if (existing && existing.status === "CAPTURED") {
      return {
        claimed: false,
        status: "CAPTURED",
        owner_id: existing.user_id,
        amount: existing.amount,
        viaRpc: false,
      };
    }

    return {
      claimed: true,
      status: "CAPTURING",
      owner_id: existing?.user_id || userId,
      amount: existing?.amount || amount,
      viaRpc: false,
    };
  }

  async releaseOrderClaim(orderId, newStatus = "CREATED") {
    const memRow = this.inMemoryPayments.get(orderId);
    if (memRow && memRow.status !== "CAPTURED") {
      memRow.status = newStatus;
    }

    try {
      const { error } = await this.supabase.rpc("atomic_release_paypal_order", {
        p_order_id: orderId,
        p_new_status: newStatus,
      });
      if (error && !isRpcUnavailableError(error)) {
        console.warn(
          `[PayPalPaymentProcessor] Error liberando lock en atomic_release_paypal_order (${orderId}): ${error.message}`
        );
      }
    } catch (_err) {
      // Best-effort en liberación de lock para no enmascarar el error original
    }
  }

  async executeGatewayCaptureIfNeeded(orderId, captureSource, context) {
    if (captureSource === "WEBHOOK") {
      const resource = context.webhookResource;
      const amount = context.initialAmount;
      const captureId = resource?.id || null;
      const badgeType = this.gateway.badgeForAmount(amount);
      return {
        rejected: false,
        amount,
        captureId,
        badgeType,
        gatewayPayload: resource || {},
      };
    }

    // Vía FRONTEND: invocar captura en pasarela (envuelta por AuditedPaymentGatewayDecorator)
    const capture = await this.gateway.captureGatewayOrder(orderId, {
      userId: context.userId,
      ipAddress: context.ipAddress,
      source: "FRONTEND",
    });

    const captureStatus = this.gateway.extractCaptureStatus(capture);
    if (captureStatus !== "COMPLETED") {
      return {
        rejected: true,
        releaseStatus: "CREATED",
        statusCode: 400,
        code: "PAYPAL_CAPTURE_NOT_COMPLETED",
        message: `La captura en PayPal no se completó (estado: ${captureStatus || "DESCONOCIDO"})`,
      };
    }

    const currency = this.gateway.extractCapturedCurrency(capture);
    if (currency !== "USD") {
      return {
        rejected: true,
        releaseStatus: "FAILED",
        statusCode: 400,
        code: "PAYPAL_UNSUPPORTED_CURRENCY",
        message: `Moneda no soportada en captura PayPal: ${currency || "DESCONOCIDA"}`,
      };
    }

    const captureCustomId = this.gateway.extractCustomId(capture);
    if (captureCustomId && captureCustomId !== String(context.userId)) {
      return {
        rejected: true,
        releaseStatus: "CREATED",
        statusCode: 403,
        code: "ORDER_FORBIDDEN",
        message: "La orden de PayPal no pertenece al usuario autenticado",
      };
    }

    const amount = this.gateway.extractCapturedAmount(capture);
    if (!isValidAmount(amount)) {
      return {
        rejected: true,
        releaseStatus: "FAILED",
        statusCode: 400,
        code: "PAYPAL_INVALID_AMOUNT",
        message: "El monto capturado en PayPal no es válido",
      };
    }

    const captureId = this.gateway.extractCaptureId(capture);
    const badgeType = this.gateway.badgeForAmount(amount);

    return {
      rejected: false,
      amount,
      captureId,
      badgeType,
      gatewayPayload: capture,
    };
  }

  /**
   * Liquida una orden PayPal en 1 sola transacción ACID vía RPC `atomic_settle_paypal_order`.
   * SIEMPRE desestructura `{ data, error }` y propaga errores reales de BD sin silenciarlos.
   */
  async settleOrderAtomic({
    orderId,
    captureId,
    userId,
    amount,
    badgeType = null,
    idempotencyKey = null,
    gatewayPayload = {},
  }) {
    const { data, error } = await this.supabase.rpc("atomic_settle_paypal_order", {
      p_order_id: orderId,
      p_capture_id: captureId,
      p_user_id: userId,
      p_amount: amount,
      p_badge_type: badgeType,
      p_idempotency_key: idempotencyKey || `paypal-settle-${orderId}`,
      p_gateway_payload: gatewayPayload || {},
    });

    if (error) {
      if (process.env.NODE_ENV !== "production" && isRpcUnavailableError(error)) {
        return { settled: false, viaRpc: false, data: null };
      }
      const err = new Error(
        `Error en RPC atomic_settle_paypal_order: ${error.message || String(error)}`
      );
      err.code = error.code || "PAYPAL_SETTLE_RPC_ERROR";
      err.statusCode = error.code === "23505" ? 409 : 500;
      throw err;
    }

    if (data && data.success === true) {
      const capturedAt = new Date().toISOString();
      const memRow = this.inMemoryPayments.get(orderId) || {
        paypal_order_id: orderId,
        user_id: userId,
        amount,
      };
      memRow.status = "CAPTURED";
      memRow.capture_id = captureId;
      memRow.captured_at = capturedAt;
      this.inMemoryPayments.set(orderId, memRow);

      // Wake-on-enqueue: la RPC inserta el evento financiero en el outbox SQL.
      try {
        const { financialOutboxWorker } = require('../../workers/FinancialOutboxWorker');
        financialOutboxWorker.wake();
      } catch (_) {
        // Non-fatal
      }

      return { settled: true, viaRpc: true, data };
    }

    if (data && data.success === false) {
      const err = new Error(
        data.message || "atomic_settle_paypal_order rechazó la liquidación"
      );
      err.statusCode = 400;
      err.code = "PAYPAL_SETTLE_REJECTED";
      throw err;
    }

    // Respuesta inesperada (sin error y sin `success: true|false`)
    const err = new Error("Respuesta inválida de la RPC atomic_settle_paypal_order");
    err.statusCode = 500;
    err.code = "PAYPAL_SETTLE_INVALID_RESPONSE";
    throw err;
  }

  async creditUserWallet(userId, amount) {
    return this.walletService.deposit(userId, amount);
  }

  async awardSponsorBadge(userId, badgeType) {
    return this.badgeService.awardBadge(userId, badgeType);
  }

  async markPaymentCapturedLegacy(orderId, captureId, paymentEntity) {
    const capturedAt = new Date().toISOString();
    if (paymentEntity && paymentEntity.status !== "CAPTURED") {
      paymentEntity.markCaptured(captureId);
    }

    const memRow = this.inMemoryPayments.get(orderId) || { paypal_order_id: orderId };
    memRow.status = "CAPTURED";
    memRow.capture_id = captureId;
    memRow.captured_at = capturedAt;
    this.inMemoryPayments.set(orderId, memRow);

    try {
      const { error } = await this.supabase
        .from("paypal_payments")
        .update({ status: "CAPTURED", capture_id: captureId, captured_at: capturedAt })
        .eq("paypal_order_id", orderId);
      if (error) throw error;
    } catch (err) {
      this._logDbFallbackOnce("update", err);
    }
  }

  async recordLegacyAudit({
    userId,
    captureSource,
    ipAddress,
    amount,
    orderId,
    captureId,
    badgeType,
  }) {
    const action =
      captureSource === "WEBHOOK"
        ? "WALLET_DEPOSIT_PAYPAL_WEBHOOK"
        : "WALLET_DEPOSIT_PAYPAL";

    await this.auditLogService.logEvent(userId, action, orderId, ipAddress, {
      amount,
      orderId,
      captureId,
      badgeType,
      source: captureSource,
    });
  }
}

module.exports = {
  AbstractPaymentProcessor,
  PayPalPaymentProcessor,
  isValidAmount,
  isRpcUnavailableError,
  MAX_AMOUNT,
};
