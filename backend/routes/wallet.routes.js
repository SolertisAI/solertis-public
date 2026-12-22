"use strict";

const express = require("express");
const router = express.Router();

const walletController = require("../controllers/WalletController");
const authorize = require("../middleware/authorize");
const adminAuthMiddleware = require("../middleware/adminAuthMiddleware");

// Todas las rutas de wallet requieren estar autenticado
router.use(authorize());

router.get("/", walletController.getBalance);

// Depósito restringido a administradores reales: `authorize()` (router.use de
// arriba) aporta la identidad (`req.user.id`) y `adminAuthMiddleware` exige
// Bearer JWT + fila activa en `admin_roles` (RBAC + MFA AAL2). Sin rol admin
// activo, ningún usuario autenticado puede auto-depositarse créditos ilimitados
// (regresión del mint de créditos sin pasarela de pagos).
router.post("/deposit", adminAuthMiddleware, walletController.deposit);
router.get("/transactions", walletController.getTransactions);

module.exports = router;
