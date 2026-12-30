'use strict';

/**
 * @file middleware/csrfOriginGuard.js
 * @description Defensa CSRF / Origin Guard para solicitudes mutantes autenticadas
 * mediante cookie HttpOnly (`solertis_session`).
 *
 * Reglas:
 *   - Kill-switch: `CSRF_ORIGIN_GUARD_ENABLED=false` desactiva el middleware.
 *   - Solo inspecciona métodos mutantes: POST, PUT, PATCH, DELETE.
 *   - Exenciones explícitas:
 *       1. `/api/paypal/webhook` (verificación criptográfica de firma PayPal).
 *       2. Solicitudes sin cookie `solertis_session`.
 *       3. Solicitudes con header explícito `Authorization: Bearer ...` o `X-API-Key` no vacío.
 *   - En el resto (mutación autenticada por cookie), exige `Origin` o `Referer`
 *     cuyo origen sea aceptado por `isAllowedOrigin(origin)`. En caso contrario
 *     responde `403` con `code: 'CSRF_ORIGIN_DENIED'`.
 */

const { SESSION_COOKIE_NAME } = require('../lib/authHelpers');

const MUTATING_METHODS = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);
const EXEMPT_PATHS = new Set(['/api/paypal/webhook']);

/**
 * Extrae el origen candidato desde `Origin` o, en su ausencia, desde `Referer`.
 * Devuelve `null` si no existe o si `Referer` no es una URL válida.
 *
 * @param {object} headers
 * @returns {string|null}
 */
function extractCandidateOrigin(headers = {}) {
  const rawOrigin = headers.origin || headers.Origin;
  if (typeof rawOrigin === 'string' && rawOrigin.trim().length > 0) {
    return rawOrigin.trim();
  }

  const rawReferer = headers.referer || headers.Referer;
  if (typeof rawReferer === 'string' && rawReferer.trim().length > 0) {
    try {
      const parsed = new URL(rawReferer.trim());
      return parsed.origin && parsed.origin !== 'null' ? parsed.origin : null;
    } catch (_) {
      return null;
    }
  }

  return null;
}

/**
 * Crea el middleware Express CSRF/Origin Guard.
 *
 * @param {{ isAllowedOrigin: (origin: string) => boolean }} options
 * @returns {import('express').RequestHandler}
 */
function createCsrfOriginGuard({ isAllowedOrigin } = {}) {
  return function csrfOriginGuard(req, res, next) {
    if (process.env.CSRF_ORIGIN_GUARD_ENABLED === 'false') {
      return next();
    }

    const method = String(req.method || '').toUpperCase();
    if (!MUTATING_METHODS.has(method)) {
      return next();
    }

    const rawPath = (req.originalUrl || '').split('?')[0];
    if (EXEMPT_PATHS.has(req.path) || EXEMPT_PATHS.has(rawPath)) {
      return next();
    }

    const sessionCookie = req.cookies && req.cookies[SESSION_COOKIE_NAME];
    if (!sessionCookie || typeof sessionCookie !== 'string' || !sessionCookie.trim()) {
      return next();
    }

    const headers = req.headers || {};
    const authHeader = headers.authorization || headers.Authorization;
    // Alineado con `authHelpers.extractJwtToken`: cuando existe `solertis_session`,
    // solo `Authorization: Bearer sk-rag-...` (API Key explícita) prevalece sobre la cookie.
    // Un Bearer arbitrario no puede desactivar la protección CSRF si la request se autentica por cookie.
    if (typeof authHeader === 'string' && /^Bearer\s+sk-rag-\S+/.test(authHeader.trim())) {
      return next();
    }

    const apiKeyHeader = headers['x-api-key'] || headers['X-API-Key'];
    if (typeof apiKeyHeader === 'string' && apiKeyHeader.trim().length > 0) {
      return next();
    }

    const candidateOrigin = extractCandidateOrigin(headers);
    const allowed =
      Boolean(candidateOrigin) &&
      typeof isAllowedOrigin === 'function' &&
      Boolean(isAllowedOrigin(candidateOrigin));

    if (!allowed) {
      return res.status(403).json({
        error: 'Origen no permitido para solicitud autenticada por cookie.',
        code: 'CSRF_ORIGIN_DENIED',
      });
    }

    return next();
  };
}

createCsrfOriginGuard.createCsrfOriginGuard = createCsrfOriginGuard;

module.exports = createCsrfOriginGuard;
