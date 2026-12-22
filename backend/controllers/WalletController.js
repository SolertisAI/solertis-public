"use strict";

const walletService = require("../services/WalletService");

// Límite máximo de un depósito (evita overflow / cantidades absurdas).
// Mientras no exista pasarela de pagos, el depósito queda restringido a
// administradores reales (gate `adminAuthMiddleware` con Bearer JWT + admin_roles
// en la ruta; `req.user.id` es la identidad que recibe los créditos).
const MAX_DEPOSIT_AMOUNT = 1_000_000;

class WalletController {
  async getBalance(req, res, next) {
    try {
      const userId = req.user.id;
      const balance = await walletService.getBalance(userId);
      
      res.status(200).json({
        data: balance,
      });
    } catch (error) {
      if (error.message === "Usuario no encontrado en la base de datos") {
        error.statusCode = 404;
      }
      next(error);
    }
  }

  async deposit(req, res, next) {
    try {
      const userId = req.user.id;
      const { amount } = req.body;

      // Validación estricta del monto: número finito, mayor a 0 y con tope máximo.
      if (
        typeof amount !== "number" ||
        !Number.isFinite(amount) ||
        amount <= 0 ||
        amount > MAX_DEPOSIT_AMOUNT
      ) {
        const error = new Error(
          `El monto del depósito debe ser un número mayor a 0 y no superar ${MAX_DEPOSIT_AMOUNT}`
        );
        error.statusCode = 400;
        return next(error);
      }

      const result = await walletService.deposit(userId, amount);

      // Audit Log
      const AuditLogService = require("../services/AuditLogService");
      await AuditLogService.log({
        userId,
        action: "WALLET_DEPOSIT",
        ipAddress: req.ip || req.headers["x-forwarded-for"] || req.socket.remoteAddress,
        metadata: { amount }
      });
      
      res.status(200).json({
        data: result,
        message: "Depósito realizado correctamente",
      });
    } catch (error) {
      if (error.message === "El monto del depósito debe ser mayor a 0") {
        error.statusCode = 400;
      }
      next(error);
    }
  }

  async getTransactions(req, res, next) {
    try {
      const userId = req.user.id;
      const transactions = await walletService.getTransactions(userId);
      
      res.status(200).json({
        data: transactions,
      });
    } catch (error) {
      next(error);
    }
  }
}

module.exports = new WalletController();
