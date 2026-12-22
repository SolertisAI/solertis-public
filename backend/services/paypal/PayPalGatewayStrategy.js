"use strict";

/**
 * @file PayPalGatewayStrategy.js
 * @description Patrón Strategy / Bridge (`IPaymentGateway` + `PayPalGatewayStrategy`)
 *   para desacoplar CU20 (Recargar Saldo PayPal) de la API REST v2 de PayPal.
 *
 * Referencias:
 *   - Refactor CU20.md (§1, §2, §3)
 *   - Plan_Implementacion_Refactorizacion.md (Fase 2 — CU20)
 */

const defaultPayPalService = require("../PayPalService");

/**
 * Interfaz abstracta de pasarela de pagos (`IPaymentGateway`).
 */
class IPaymentGateway {
  get providerName() {
    return "unknown";
  }

  async createGatewayOrder(_amount, _userId) {
    throw new Error("IPaymentGateway.createGatewayOrder() debe ser implementado por una estrategia concreta");
  }

  async captureGatewayOrder(_orderId) {
    throw new Error("IPaymentGateway.captureGatewayOrder() debe ser implementado por una estrategia concreta");
  }

  async verifyWebhook(_headers, _rawBody) {
    throw new Error("IPaymentGateway.verifyWebhook() debe ser implementado por una estrategia concreta");
  }
}

/**
 * Normaliza errores de comunicación con la pasarela PayPal preservando
 * statusCode y adjuntando un código de error semántico.
 *
 * @param {Error|unknown} err
 * @param {string} code
 * @param {number} [defaultStatusCode=502]
 * @returns {Error}
 */
function normalizeGatewayError(err, code, defaultStatusCode = 502) {
  const normalized = err instanceof Error ? err : new Error(String(err || "Error de pasarela PayPal"));
  if (!normalized.code) {
    normalized.code = code;
  }
  if (!normalized.statusCode) {
    normalized.statusCode = defaultStatusCode;
  }
  normalized.provider = "paypal";
  return normalized;
}

/**
 * Estrategia concreta de pasarela de pago para PayPal Orders API v2.
 */
class PayPalGatewayStrategy extends IPaymentGateway {
  /**
   * @param {object} [deps]
   * @param {object} [deps.paypalService]
   */
  constructor({ paypalService } = {}) {
    super();
    this.paypalService = paypalService || defaultPayPalService;
  }

  get providerName() {
    return "paypal";
  }

  /**
   * Crea una orden en PayPal Orders API v2.
   * @param {number} amount
   * @param {string} userId
   * @returns {Promise<{id: string, status: string, links?: Array}>}
   */
  async createGatewayOrder(amount, userId) {
    try {
      return await this.paypalService.createOrder(amount, userId);
    } catch (err) {
      throw normalizeGatewayError(err, "PAYPAL_CREATE_ORDER_ERROR", 502);
    }
  }

  /**
   * Captura una orden previamente aprobada en PayPal Orders API v2.
   * @param {string} orderId
   * @returns {Promise<object>}
   */
  async captureGatewayOrder(orderId) {
    try {
      return await this.paypalService.captureOrder(orderId);
    } catch (err) {
      throw normalizeGatewayError(err, "PAYPAL_CAPTURE_ORDER_ERROR", 502);
    }
  }

  /**
   * Verifica la firma criptográfica de un webhook de PayPal (HS256 o SHA256withRSA).
   * @param {object} headers
   * @param {Buffer|string} rawBody
   * @returns {Promise<boolean>}
   */
  async verifyWebhook(headers, rawBody) {
    try {
      return await this.paypalService.verifyWebhook(headers, rawBody);
    } catch (err) {
      throw normalizeGatewayError(err, "PAYPAL_WEBHOOK_VERIFY_ERROR", 502);
    }
  }

  extractCaptureStatus(captureData) {
    return this.paypalService.extractCaptureStatus(captureData);
  }

  extractCapturedCurrency(captureData) {
    return this.paypalService.extractCapturedCurrency(captureData);
  }

  extractCustomId(captureData) {
    return this.paypalService.extractCustomId(captureData);
  }

  extractCapturedAmount(captureData) {
    return this.paypalService.extractCapturedAmount(captureData);
  }

  extractCaptureId(captureData) {
    if (typeof this.paypalService.extractCaptureId === "function") {
      return this.paypalService.extractCaptureId(captureData);
    }
    return captureData?.purchase_units?.[0]?.payments?.captures?.[0]?.id || captureData?.id || null;
  }

  badgeForAmount(amount) {
    return this.paypalService.badgeForAmount(amount);
  }
}

module.exports = {
  IPaymentGateway,
  PayPalGatewayStrategy,
  normalizeGatewayError,
};
