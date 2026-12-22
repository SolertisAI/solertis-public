/**
 * Middleware: authorize
 *
 * Autenticación pura por JWT en el header `Authorization: Bearer <token>`.
 * Verifica el token contra Supabase Auth y adjunta el usuario autenticado en `req.user`.
 *
 * El control de acceso a recursos se delega a propiedad (`verifyOwnership` /
 * `requireCreator`), visibilidad (`visibility`) y reglas de negocio.
 * Los modos de vista UI (`consumidor` / `contribuidor` / `tecnico`) no restringen acceso.
 */

"use strict";

const supabase = require("../lib/supabase");
const { extractJwtToken } = require("../lib/authHelpers");

/**
 * Crea un middleware de autenticación JWT usando Supabase Auth.
 * Extrae el token prioritariamente de la cookie HttpOnly `solertis_session`
 * con fallback a `Authorization: Bearer <token>`.
 *
 * @returns {import('express').RequestHandler}
 */
const authorize = () => {
  return async (req, res, next) => {
    const token = extractJwtToken(req);

    // Verificar que exista un token JWT (cookie HttpOnly o Authorization: Bearer)
    if (!token) {
      const error = new Error("Token de autenticación no proporcionado");
      error.statusCode = 401;
      return next(error);
    }

    try {
      // Validar el JWT contra Supabase Auth
      const { data: { user }, error: authError } = await supabase.auth.getUser(token);

      if (authError || !user) {
        const error = new Error("Token JWT inválido o malformado");
        error.statusCode = 401;
        return next(error);
      }

      // Adjuntar el usuario al request (spread metadata al inicio para evitar sobreescribir campos clave)
      req.user = {
        ...user.user_metadata,
        id: user.id,
        email: user.email,
      };

      return next();
    } catch (err) {
      console.error('[authorize] Error al validar token:', err.message, err.code);
      const error = new Error("Error interno al validar token: " + err.message);
      error.statusCode = 500;
      return next(error);
    }
  };
};

module.exports = authorize;
