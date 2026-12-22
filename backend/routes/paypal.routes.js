"use strict";

const express = require("express");
const router = express.Router();

const paypalController = require("../controllers/PayPalController");
const authorize = require("../middleware/authorize");
const rateLimiter = require("../middleware/rateLimiter");

// Rate limiters dedicados para proteger la cuota de API de PayPal y evitar abuso.
const createOrderLimiter = rateLimiter({
  windowMs: 15 * 60 * 1000,
  max: 15,
  prefix: 'paypal',
  message: "Demasiados intentos de creación de orden PayPal. Intenta nuevamente en unos minutos.",
  keyGenerator: (req) => `create:${req.user?.id || req.ip}`,
});

const captureOrderLimiter = rateLimiter({
  windowMs: 15 * 60 * 1000,
  max: 20,
  prefix: 'paypal',
  message: "Demasiados intentos de captura PayPal. Intenta nuevamente en unos minutos.",
  keyGenerator: (req) => `capture:${req.user?.id || req.ip}`,
});

const webhookLimiter = rateLimiter({
  windowMs: 15 * 60 * 1000,
  max: 120,
  prefix: 'paypal',
  message: "Demasiadas peticiones al webhook de PayPal.",
  keyGenerator: (req) => `webhook:${(req.ip || "unknown").replace(/^::ffff:/, "")}`,
});

// Rutas que requieren usuario autenticado (JWT de Supabase).
// El monto a acreditar se deriva del cobro REAL capturado en PayPal,
// nunca del valor declarado por el cliente.
router.post("/create-order", authorize(), createOrderLimiter, paypalController.createOrder);
router.post("/capture-order", authorize(), captureOrderLimiter, paypalController.captureOrder);

// Webhook: NO lleva JWT (lo llama PayPal server-to-server).
// Se autentica verificando la firma HS256 o SHA256withRSA con PAYPAL_WEBHOOK_ID.
router.post("/webhook", webhookLimiter, paypalController.handleWebhook);

module.exports = router;
