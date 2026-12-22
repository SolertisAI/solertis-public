"use strict";

/**
 * Middleware: requireCreator
 *
 * Verifica que el request tenga un usuario autenticado con ID válido
 * para usar como creator_id en operaciones de creación de rag_nodes.
 *
 * Debe ejecutarse DESPUÉS de `authorize()` (que settea req.user.id).
 * Si no hay creator_id disponible, propaga un error 401 al errorHandler global.
 */
const requireCreator = (req, res, next) => {
  const creator_id = req.user?.id || req.user?.sub;

  if (!creator_id) {
    const error = new Error(
      "No se pudo determinar el ID del creador desde el token JWT. " +
      "Asegúrate de enviar un token de autenticación válido."
    );
    error.statusCode = 401;
    error.code = "MISSING_CREATOR_ID";
    return next(error);
  }

  // Adjuntar creator_id limpio al request para uso en controladores
  req.creator_id = creator_id;
  return next();
};

module.exports = requireCreator;
