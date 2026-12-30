"use strict";

const express = require("express");
const router = express.Router();

const walletController = require("../controllers/WalletController");
const authorize = require("../middleware/authorize");
const { AdminAuthProxy } = require("../proxies/AdminAuthProxy");
const rateLimiter = require("../middleware/rateLimiter");

const createAdminDepositLimiter = (overrides = {}) =>
  rateLimiter({
    windowMs: 15 * 60 * 1000,
    max: 10,
    prefix: "admin-deposit",
    keyGenerator: (req) => `u:${req.user?.id || req.ip}`,
    ...overrides,
  });

const adminDepositLimiter = createAdminDepositLimiter();

// Todas las rutas de wallet requieren estar autenticado
router.use(authorize());

router.get("/", walletController.getBalance);

// Depósito restringido a administradores reales con rol SUPER_ADMIN o FINANCE (AUDITOR excluido):
// `authorize()` (router.use de arriba) aporta la identidad (`req.user.id`),
// `AdminAuthProxy.requireAdminRole(['SUPER_ADMIN', 'FINANCE'])` exige Bearer JWT +
// fila activa en `admin_roles` (RBAC + MFA AAL2) y `adminDepositLimiter` limita la tasa por usuario.
router.post(
  "/deposit",
  AdminAuthProxy.requireAdminRole(["SUPER_ADMIN", "FINANCE"]),
  adminDepositLimiter,
  walletController.deposit
);
router.get("/transactions", walletController.getTransactions);

router.createAdminDepositLimiter = createAdminDepositLimiter;

module.exports = router;
