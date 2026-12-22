"use strict";

/**
 * @file AuditedPaymentGatewayDecorator.js
 * @description Patrón GoF Decorator sobre `IPaymentGateway`.
 *   Envuelve una estrategia de pasarela de pago y registra de forma transversal
 *   cada intento y resultado de creación, captura y verificación de webhook en
 *   `AuditLogService.logEvent(...)`.
 *
 * Referencias:
 *   - Refactor CU20.md (§1, §2, §3 — DT7)
 *   - Plan_Implementacion_Refactorizacion.md (§1.2 contrato AuditLogService.logEvent)
 */

const { IPaymentGateway } = require("./PayPalGatewayStrategy");
const defaultAuditLogService = require("../AuditLogService");

class AuditedPaymentGatewayDecorator extends IPaymentGateway {
  /**
   * @param {IPaymentGateway} wrappedGateway
   * @param {object} [auditLogService]
   */
  constructor(wrappedGateway, auditLogService = defaultAuditLogService) {
    super();
    if (!wrappedGateway) {
      throw new Error("AuditedPaymentGatewayDecorator requiere un wrappedGateway válido");
    }
    this.wrappedGateway = wrappedGateway;
    this.auditLogService = auditLogService || defaultAuditLogService;
  }

  get providerName() {
    return this.wrappedGateway.providerName || "paypal";
  }

  /**
   * Crea una orden en la pasarela y audita el intento/resultado.
   * @param {number} amount
   * @param {string} userId
   * @param {object} [context]
   * @returns {Promise<object>}
   */
  async createGatewayOrder(amount, userId, context = {}) {
    const ipAddress = context.ipAddress || null;
    try {
      const order = await this.wrappedGateway.createGatewayOrder(amount, userId);

      await this.auditLogService.logEvent(
        userId || null,
        "PAYPAL_ORDER_CREATED",
        order?.id || null,
        ipAddress,
        {
          provider: this.providerName,
          amount,
          status: order?.status || "CREATED",
        }
      );

      return order;
    } catch (err) {
      await this.auditLogService.logEvent(
        userId || null,
        "PAYPAL_ORDER_CREATE_FAILED",
        null,
        ipAddress,
        {
          provider: this.providerName,
          amount,
          error: err?.message || String(err),
          code: err?.code || null,
        }
      );
      throw err;
    }
  }

  /**
   * Captura una orden en la pasarela y audita el resultado (éxito o fallo).
   * @param {string} orderId
   * @param {object} [context]
   * @returns {Promise<object>}
   */
  async captureGatewayOrder(orderId, context = {}) {
    const userId = context.userId || null;
    const ipAddress = context.ipAddress || null;
    const source = context.source || "FRONTEND";

    try {
      const captureData = await this.wrappedGateway.captureGatewayOrder(orderId);
      const captureId = this.extractCaptureId(captureData);
      const capturedAmount = this.extractCapturedAmount(captureData);
      const captureStatus = this.extractCaptureStatus(captureData);

      await this.auditLogService.logEvent(
        userId,
        "WALLET_DEPOSIT_PAYPAL",
        orderId,
        ipAddress,
        {
          provider: this.providerName,
          orderId,
          captureId,
          capturedAmount,
          captureStatus,
          source,
        }
      );

      return captureData;
    } catch (err) {
      await this.auditLogService.logEvent(
        userId,
        "PAYPAL_CAPTURE_FAILED",
        orderId,
        ipAddress,
        {
          provider: this.providerName,
          orderId,
          source,
          error: err?.message || String(err),
          code: err?.code || null,
        }
      );
      throw err;
    }
  }

  /**
   * Verifica un webhook de la pasarela y audita el resultado.
   * @param {object} headers
   * @param {Buffer|string} rawBody
   * @param {object} [context]
   * @returns {Promise<boolean>}
   */
  async verifyWebhook(headers, rawBody, context = {}) {
    const ipAddress = context.ipAddress || null;
    const transmissionId = headers?.["paypal-transmission-id"] || null;
    const algo = headers?.["paypal-auth-algo"] || null;

    const verified = await this.wrappedGateway.verifyWebhook(headers, rawBody);

    await this.auditLogService.logEvent(
      null,
      verified ? "PAYPAL_WEBHOOK_VERIFIED" : "PAYPAL_WEBHOOK_REJECTED",
      transmissionId,
      ipAddress,
      {
        provider: this.providerName,
        verified: Boolean(verified),
        algo,
      }
    );

    return verified;
  }

  extractCaptureStatus(captureData) {
    return this.wrappedGateway.extractCaptureStatus(captureData);
  }

  extractCapturedCurrency(captureData) {
    return this.wrappedGateway.extractCapturedCurrency(captureData);
  }

  extractCustomId(captureData) {
    return this.wrappedGateway.extractCustomId(captureData);
  }

  extractCapturedAmount(captureData) {
    return this.wrappedGateway.extractCapturedAmount(captureData);
  }

  extractCaptureId(captureData) {
    return this.wrappedGateway.extractCaptureId(captureData);
  }

  badgeForAmount(amount) {
    return this.wrappedGateway.badgeForAmount(amount);
  }
}

module.exports = {
  AuditedPaymentGatewayDecorator,
};
