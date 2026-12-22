"use strict";

/**
 * @file PayPalController.js
 * @description Adaptador HTTP delgado para las rutas `/api/paypal/*`.
 *   Delega toda la lógica de negocio, auditoría, validación de estado y
 *   liquidación ACID al controlador BCE `controls/control_RecargarSaldoPayPal`.
 *
 * Referencias:
 *   - Refactor CU20.md
 *   - Plan_Implementacion_Refactorizacion.md (Fase 2 — CU20)
 */

const controlRecargarSaldoPayPal = require("../controls/control_RecargarSaldoPayPal");

function extractIdempotencyKey(req) {
  const raw = req.headers?.["x-idempotency-key"] || req.headers?.["X-Idempotency-Key"];
  if (typeof raw === "string" && raw.trim().length > 0) {
    return raw.trim();
  }
  return null;
}

function extractIpAddress(req) {
  return req.ip || req.socket?.remoteAddress || null;
}

class PayPalController {
  constructor(control = controlRecargarSaldoPayPal) {
    this.control = control;

    // Bind explícito porque `routes/paypal.routes.js` pasa referencias sueltas a Express
    this.createOrder = this.createOrder.bind(this);
    this.captureOrder = this.captureOrder.bind(this);
    this.handleWebhook = this.handleWebhook.bind(this);
  }

  /**
   * POST /api/paypal/create-order
   * Crea una orden de captura en PayPal y registra la intención de pago.
   */
  async createOrder(req, res, next) {
    try {
      const userId = req.user.id;
      const { amount } = req.body || {};

      const order = await this.control.ejecutarCrearOrden(amount, userId, {
        ipAddress: extractIpAddress(req),
        idempotencyKey: extractIdempotencyKey(req),
      });

      return res.status(201).json({
        data: {
          id: order.id,
          status: order.status,
        },
      });
    } catch (error) {
      return next(error);
    }
  }

  /**
   * POST /api/paypal/capture-order
   * Captura la orden aprobada y acredita créditos + insignia (idempotente ACID y anti-IDOR).
   */
  async captureOrder(req, res, next) {
    try {
      const userId = req.user.id;
      const rawOrderId = req.body?.orderId;

      const result = await this.control.ejecutarCapturaOrden(rawOrderId, userId, {
        ipAddress: extractIpAddress(req),
        idempotencyKey: extractIdempotencyKey(req),
      });

      return res.status(200).json({
        data: result,
      });
    } catch (error) {
      return next(error);
    }
  }

  /**
   * POST /api/paypal/webhook
   * Confirmación asíncrona de PayPal. Sin JWT: se autentica por firma HS256 o SHA256withRSA.
   */
  async handleWebhook(req, res, next) {
    try {
      const result = await this.control.procesarWebhookCaptura(req.headers, req.body, {
        ipAddress: extractIpAddress(req),
        idempotencyKey: extractIdempotencyKey(req),
      });

      // PayPal espera 200 para dejar de reintentar.
      return res.status(200).json(result);
    } catch (error) {
      return next(error);
    }
  }
}

const controller = new PayPalController();
controller.PayPalController = PayPalController;
controller.__clearInMemoryStateForTests = () => {
  controlRecargarSaldoPayPal.__clearInMemoryStateForTests();
};

module.exports = controller;
