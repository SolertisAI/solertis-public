'use strict';

/**
 * Nombre canónico de la cookie de sesión HttpOnly (DT10).
 */
const SESSION_COOKIE_NAME = 'solertis_session';

/**
 * Parsea un string de header `Cookie` (`k1=v1; k2=v2`) en un objeto plano seguro.
 *
 * @param {string} [cookieHeader]
 * @returns {Record<string, string>}
 */
function parseCookieHeader(cookieHeader) {
    const out = Object.create(null);
    if (!cookieHeader || typeof cookieHeader !== 'string') {
        return out;
    }

    const pairs = cookieHeader.split(';');
    for (const rawPair of pairs) {
        const trimmed = rawPair.trim();
        if (!trimmed) continue;
        const eqIdx = trimmed.indexOf('=');
        if (eqIdx <= 0) continue;

        const key = trimmed.slice(0, eqIdx).trim();
        let val = trimmed.slice(eqIdx + 1).trim();
        if (val.length >= 2 && val.startsWith('"') && val.endsWith('"')) {
            val = val.slice(1, -1);
        }
        try {
            out[key] = decodeURIComponent(val);
        } catch (_) {
            out[key] = val;
        }
    }
    return out;
}

/**
 * Middleware Express que puebla `req.cookies` a partir de `req.headers.cookie`
 * si aún no está poblado.
 *
 * @param {import('express').Request} req
 * @param {import('express').Response} _res
 * @param {import('express').NextFunction} next
 */
function cookieParserMiddleware(req, _res, next) {
    if (!req.cookies || typeof req.cookies !== 'object') {
        req.cookies = parseCookieHeader(req.headers && req.headers.cookie);
    }
    next();
}

/**
 * Extrae el token de sesión de la cookie HttpOnly (`solertis_session`),
 * buscando tanto en `req.cookies` como en `req.headers.cookie`.
 *
 * @param {object} [req]
 * @returns {string|null}
 */
function extractSessionCookieToken(req) {
    if (!req) return null;
    if (req.cookies && typeof req.cookies[SESSION_COOKIE_NAME] === 'string') {
        const t = req.cookies[SESSION_COOKIE_NAME].trim();
        if (t) return t;
    }
    const rawHeader = req.headers && (req.headers.cookie || req.headers.Cookie);
    if (typeof rawHeader === 'string' && rawHeader.trim()) {
        const parsed = parseCookieHeader(rawHeader);
        const t = parsed[SESSION_COOKIE_NAME];
        if (typeof t === 'string' && t.trim()) {
            return t.trim();
        }
    }
    return null;
}

/**
 * Extrae el JWT de autenticación de una request o contexto de autenticación.
 * Prioridad (DT10):
 *   1. Cookie HttpOnly `solertis_session` (salvo que `Authorization: Bearer sk-rag-...` sea una API Key explícita).
 *   2. Header `Authorization: Bearer <token>`.
 *
 * @param {object} [req]
 * @returns {string|null}
 */
function extractJwtToken(req) {
    if (!req) return null;
    const headers = req.headers || {};
    const authHeader = headers.authorization || headers.Authorization;

    let bearerToken = null;
    if (typeof authHeader === 'string' && authHeader.startsWith('Bearer ')) {
        const candidate = authHeader.slice(7).trim();
        if (candidate) {
            bearerToken = candidate;
        }
    }

    // Si el cliente envía explícitamente una API Key sk-rag-... en Authorization,
    // no la sobrescribimos aquí; para JWT puro damos prioridad a la cookie HttpOnly.
    if (bearerToken && bearerToken.startsWith('sk-rag-')) {
        return bearerToken;
    }

    const cookieToken = extractSessionCookieToken(req);
    if (cookieToken) {
        return cookieToken;
    }

    return bearerToken;
}

/**
 * Extrae la API key de una request HTTP, buscando primero en x-api-key
 * y luego en Authorization: Bearer <token>.
 *
 * @param {import('express').Request} req
 * @returns {string|null} La API key o null si no se encuentra
 */
const extractApiKey = (req) => {
    const headerKey = req.headers['x-api-key'];
    if (headerKey) return headerKey;

    const authHeader = req.headers.authorization;
    if (authHeader && authHeader.startsWith('Bearer ')) {
        return authHeader.replace('Bearer ', '').trim();
    }

    return null;
};

module.exports = {
    SESSION_COOKIE_NAME,
    parseCookieHeader,
    cookieParserMiddleware,
    extractSessionCookieToken,
    extractJwtToken,
    extractApiKey,
};
