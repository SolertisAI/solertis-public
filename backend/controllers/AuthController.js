"use strict";

/**
 * @file controllers/AuthController.js
 * @description Adaptador HTTP Express para perfil propio (`/api/auth/me`) y avatar —
 * delega en la fachada BCE `control_GestionarPerfilYPrivacidadGDPR` (CU21).
 */

const controlPerfilGdpr = require("../controls/control_GestionarPerfilYPrivacidadGDPR");

function extractClientIp(req) {
  return req.ip || req.headers?.["x-forwarded-for"] || req.socket?.remoteAddress || null;
}

class AuthController {
  async getMe(req, res, next) {
    try {
      const userId = req.user.id;
      const profile = await controlPerfilGdpr.obtenerPerfilPropio(userId);

      res.status(200).json({
        data: profile,
      });
    } catch (error) {
      if (error.message === "Usuario no encontrado en la base de datos") {
        error.statusCode = 404;
      }
      next(error);
    }
  }

  async updateMe(req, res, next) {
    try {
      const userId = req.user.id;
      const updates = req.body;

      const updatedProfile = await controlPerfilGdpr.actualizarPerfilSeguro(
        userId,
        updates,
        extractClientIp(req)
      );

      res.status(200).json({
        data: updatedProfile,
        message: "Perfil actualizado correctamente",
      });
    } catch (error) {
      if (error.message === "No hay campos válidos para actualizar") {
        error.statusCode = 400;
      }
      next(error);
    }
  }

  /**
   * POST /api/auth/me/avatar
   * Sube una foto de perfil. Acepta multipart/form-data con campo 'avatar'.
   */
  async uploadAvatar(req, res, next) {
    try {
      if (!req.file) {
        const error = new Error("No se proporcionó ningún archivo.");
        error.statusCode = 400;
        error.code = "MISSING_FILE";
        return next(error);
      }

      const userId = req.user.id;
      const { buffer, mimetype } = req.file;

      const result = await controlPerfilGdpr.subirAvatarValidado(
        userId,
        buffer,
        mimetype,
        extractClientIp(req)
      );

      res.status(200).json({
        data: { avatarUrl: result.avatarUrl },
        message: "Avatar actualizado correctamente",
      });
    } catch (error) {
      next(error);
    }
  }

  /**
   * DELETE /api/auth/me/avatar
   * Elimina el avatar del usuario (reset a DiceBear).
   */
  async deleteAvatar(req, res, next) {
    try {
      const userId = req.user.id;

      await controlPerfilGdpr.eliminarAvatar(userId, extractClientIp(req));

      res.status(200).json({
        message: "Avatar eliminado correctamente",
      });
    } catch (error) {
      next(error);
    }
  }
}

module.exports = new AuthController();
