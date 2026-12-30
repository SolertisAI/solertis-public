"use strict";

/**
 * @file controllers/UserController.js
 * @description Adaptador HTTP Express para perfil público, preferencias de autoreporte y
 * derechos GDPR — delega en la fachada BCE `control_GestionarPerfilYPrivacidadGDPR` (CU21).
 */

const controlPerfilGdpr = require("../controls/control_GestionarPerfilYPrivacidadGDPR");
const userRepository = require("../repositories/UserRepository");
const ragNodeRepository = require("../repositories/RagNodeRepository");
const { sanitizeRagNode } = require("../services/RagSanitizer");
const { extractOptionalUserId } = require("../lib/securityHelpers");

function extractClientIp(req) {
  return req.ip || req.headers?.["x-forwarded-for"] || req.socket?.remoteAddress || null;
}

class UserController {
  async getUserByUsername(req, res, next) {
    try {
      const { username } = req.params;
      const user = await controlPerfilGdpr.obtenerPerfilPublico(username);

      res.status(200).json({
        data: user,
      });
    } catch (error) {
      if (error.message === "Usuario no encontrado") {
        error.statusCode = 404;
      }
      next(error);
    }
  }

  /**
   * GET /api/users/:username/rags — listado ligero y seguro de RAGs del perfil.
   * Expone RAGs privados únicamente cuando el viewer autenticado es el dueño del perfil.
   */
  async getUserRags(req, res, next) {
    try {
      const { username } = req.params;
      const profileUser = await userRepository.findByUsername(username);
      if (!profileUser) {
        const err = new Error("Usuario no encontrado");
        err.statusCode = 404;
        throw err;
      }

      const viewerUserId = await extractOptionalUserId(req);
      const includePrivate = Boolean(viewerUserId && viewerUserId === profileUser.id);
      const rows = await ragNodeRepository.findByCreatorId(profileUser.id, { includePrivate });
      const rags = rows.map((row) => {
        const sanitized = sanitizeRagNode(row, { isOwner: includePrivate });
        sanitized.tools = (sanitized.tools || []).filter((t) => t.status === "PROMOTED");
        return sanitized;
      });

      res.status(200).json({ rags });
    } catch (error) {
      next(error);
    }
  }

  async acceptPrivacyConsent(req, res, next) {
    try {
      const userId = req.user.id;
      await controlPerfilGdpr.aceptarConsentimientoPrivacidad(userId, extractClientIp(req));

      res.status(200).json({
        message: "Consentimiento de privacidad registrado correctamente",
      });
    } catch (error) {
      next(error);
    }
  }

  async exportData(req, res, next) {
    try {
      const userId = req.user.id;
      const data = await controlPerfilGdpr.exportarDatosUsuario(userId, extractClientIp(req));

      res.status(200).json({
        data,
        message: "Datos personales exportados correctamente",
      });
    } catch (error) {
      next(error);
    }
  }

  async anonymizeProfile(req, res, next) {
    try {
      const userId = req.user.id;
      const idempotencyKey = req.headers?.["x-idempotency-key"] || undefined;
      const receipt = await controlPerfilGdpr.ejecutarDerechoAlOlvido(
        userId,
        extractClientIp(req),
        { idempotencyKey }
      );

      res.status(200).json({
        message: "Su perfil e información personal han sido anonimizados permanentemente",
        receipt,
      });
    } catch (error) {
      next(error);
    }
  }

  /**
   * GET /api/users/me/reporting — estado del opt-in de autoreporte (capa 3).
   */
  async getReporting(req, res, next) {
    try {
      const userId = req.user.id;
      const data = await controlPerfilGdpr.obtenerOptInAutoreporte(userId);
      res.status(200).json({ data });
    } catch (error) {
      next(error);
    }
  }

  /**
   * PATCH /api/users/me/reporting — toggle opt-in como fuente de captura.
   */
  async updateReporting(req, res, next) {
    try {
      const userId = req.user.id;
      const enabled = Boolean(req.body?.contributorMode);
      const data = await controlPerfilGdpr.actualizarOptInAutoreporte(
        userId,
        enabled,
        extractClientIp(req)
      );

      res.status(200).json({
        data,
        message: enabled ? "Modo contribuidor activado." : "Modo contribuidor desactivado.",
      });
    } catch (error) {
      next(error);
    }
  }
}

module.exports = new UserController();
