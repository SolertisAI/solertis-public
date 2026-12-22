"use strict";

/**
 * @file control_RecargarSaldoPayPal.js
 * @description Controlador BCE de Fabricación Pura para CU20 (Recargar Saldo PayPal).
 *   Orquesta `AuditedPaymentGatewayDecorator(PayPalGatewayStrategy)` y
 *   `PayPalPaymentProcessor` manteniendo a `PayPalController` como un adaptador
 *   HTTP delgado.
 *
 * Referencias:
 *   - Refactor CU20.md (§2 Diagrama de Clases, §3 Diagrama de Secuencia)
 *   - Plan_Implementacion_Refactorizacion.md (Fase 2 — CU20)
 */

const defaultAuditLogService = require("../services/AuditLogService");
const { PayPalGatewayStrategy } = require("../services/paypal/PayPalGatewayStrategy");
const { AuditedPaymentGatewayDecorator } = require("../services/paypal/AuditedPaymentGatewayDecorator");
const { PayPalPaymentEntity } = require("../services/paypal/PayPalOrderStates");
const {
  PayPalPaymentProcessor,
  isValidAmount,
  MAX_AMOUNT,
} = require("../services/paypal/PayPalPaymentProcessor");

// Formato estricto de Order ID de PayPal (previene path traversal / inyección).
const ORDER_ID_REGEX = /^[A-Za-z0-9_-]{5,64}$/;

class control_RecargarSaldoPayPal {
  /**
   * @param {object} [deps]
   * @param {object} [deps.gateway]
   * @param {object} [deps.processor]
   * @param {object} [deps.supabaseClient]
   * @param {object} [deps.walletService]
   * @param {object} [deps.badgeService]
   * @param {object} [deps.auditLogService]
   */
  constructor({
    gateway,
    processor,
    supabaseClient,
    walletService,
    badgeService,
    auditLogService,
  } = {}) {
    const resolvedAudit = auditLogService || defaultAuditLogService;
    this.gateway =
      gateway ||
      new AuditedPaymentGatewayDecorator(new PayPalGatewayStrategy(), resolvedAudit);

    this.processor =
      processor ||
      new PayPalPaymentProcessor({
        gateway: this.gateway,
        supabaseClient,
        walletService,
        badgeService,
        auditLogService: resolvedAudit,
      });
  }

  /**
   * Valida que el monto sea numérico, finito, > 0 y <= MAX_AMOUNT.
   * @param {unknown} amount
   * @returns {boolean}
   */
  validarMonto(amount) {
    return isValidAmount(amount);
  }

  /**
   * Valida el formato del Order ID de PayPal (previene path traversal / inyección).
   * @param {unknown} orderId
   * @returns {boolean}
   */
  validarOrderId(orderId) {
    return typeof orderId === "string" && ORDER_ID_REGEX.test(orderId.trim());
  }

  /**
   * Crea una orden en PayPal y persiste la intención inicial en estado `CREATED`.
   *
   * @param {number} amount
   * @param {string} userId
   * @param {object} [options]
   * @param {string|null} [options.ipAddress]
   * @param {string|null} [options.idempotencyKey]
   * @returns {Promise<{id: string, status: string}>}
   */
  async ejecutarCrearOrden(amount, userId, options = {}) {
    if (!this.validarMonto(amount)) {
      const error = new Error("El monto debe ser un número mayor a 0");
      error.statusCode = 400;
      throw error;
    }

    const order = await this.gateway.createGatewayOrder(amount, userId, {
      ipAddress: options.ipAddress || null,
    });
    const badgeType = this.gateway.badgeForAmount(amount);

    const paymentEntity = PayPalPaymentEntity.new({
      paypal_order_id: order.id,
      user_id: userId,
      amount: Number(amount),
      badge_type: badgeType,
      status: "CREATED",
      idempotency_key: options.idempotencyKey || null,
    });

    await this.processor.persistInitialOrder(paymentEntity);

    return {
      id: order.id,
      status: order.status,
    };
  }

  /**
   * Captura y liquida de forma idempotente y ACID una orden aprobada por el usuario.
   *
   * @param {string} rawOrderId
   * @param {string} userId
   * @param {object} [options]
   * @param {string|null} [options.ipAddress]
   * @param {string|null} [options.idempotencyKey]
   * @returns {Promise<object>}
   */
  async ejecutarCapturaOrden(rawOrderId, userId, options = {}) {
    if (!this.validarOrderId(rawOrderId)) {
      const error = new Error("orderId es requerido y debe tener un formato válido");
      error.statusCode = 400;
      throw error;
    }

    const orderId = rawOrderId.trim();
    return this.processor.settlePayment({
      orderId,
      userId,
      captureSource: "FRONTEND",
      ipAddress: options.ipAddress || null,
      idempotencyKey: options.idempotencyKey || null,
    });
  }

  /**
   * Verifica la firma de un webhook de PayPal y liquida la orden si es
   * `PAYMENT.CAPTURE.COMPLETED` en estado `COMPLETED` y moneda `USD`.
   *
   * @param {object} headers
   * @param {Buffer|string} rawBody
   * @param {object} [options]
   * @param {string|null} [options.ipAddress]
   * @param {string|null} [options.idempotencyKey]
   * @returns {Promise<{received: boolean}>}
   */
  async procesarWebhookCaptura(headers, rawBody, options = {}) {
    const verified = await this.gateway.verifyWebhook(headers, rawBody, {
      ipAddress: options.ipAddress || null,
    });

    if (!verified) {
      const error = new Error("Firma de webhook PayPal inválida");
      error.statusCode = 401;
      throw error;
    }

    const bodyStr = Buffer.isBuffer(rawBody) ? rawBody.toString("utf8") : String(rawBody);
    let payload;
    try {
      payload = JSON.parse(bodyStr);
    } catch (_err) {
      payload = null;
    }

    const eventType = payload?.event_type;
    if (eventType === "PAYMENT.CAPTURE.COMPLETED" && payload?.resource) {
      const resource = payload.resource;
      const resourceStatus = String(resource?.status || "").toUpperCase();
      const resourceCurrency = String(resource?.amount?.currency_code || "").toUpperCase();

      if (resourceStatus === "COMPLETED" && (!resourceCurrency || resourceCurrency === "USD")) {
        const orderId =
          resource?.supplementary_data?.related_ids?.order_id || resource?.id || null;

        if (orderId) {
          await this.processor.settlePayment({
            orderId,
            userId: null,
            captureSource: "WEBHOOK",
            webhookResource: resource,
            ipAddress: options.ipAddress || null,
            idempotencyKey: options.idempotencyKey || null,
          });
        }
      }
    }

    return { received: true };
  }

  __clearInMemoryStateForTests() {
    this.processor.clearInMemoryStateForTests();
  }
}

const defaultControl = new control_RecargarSaldoPayPal();
defaultControl.control_RecargarSaldoPayPal = control_RecargarSaldoPayPal;
defaultControl.MAX_AMOUNT = MAX_AMOUNT;
defaultControl.ORDER_ID_REGEX = ORDER_ID_REGEX;

module.exports = defaultControl;
