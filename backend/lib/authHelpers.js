'use strict';

const crypto = require('crypto');
const { BoundedLruMap } = require('./boundedLruMap');

/**
 * Nombre canónico de la cookie de sesión HttpOnly (DT10).
 */
const SESSION_COOKIE_NAME = 'solertis_session';

const JWT_CACHE_MAX_SIZE = 2000;
const MAX_JWT_CACHE_TTL_MS = 30_000;

// Micro-caché en RAM local de proceso para verificación JWT (nunca en Redis, nunca AdminAuthProxy)
const jwtAuthCache = new BoundedLruMap({ maxSize: JWT_CACHE_MAX_SIZE, ttlMs: MAX_JWT_CACHE_TTL_MS });
// Índice secundario userId -> Set<tokenHash> para invalidación O(tokens_del_usuario) en borrado GDPR
const userTokensIndex = new Map();
// Índice inverso tokenHash -> userId para limpieza exacta al invalidar o evictar
const tokenUserIndex = new Map();

function hashJwtToken(token) {
    return crypto.createHash('sha256').update(String(token)).digest('hex');
}

function detachJwtHashFromIndexes(tokenHash, explicitUserId = null) {
    const uid = explicitUserId != null ? String(explicitUserId) : tokenUserIndex.get(tokenHash);
    tokenUserIndex.delete(tokenHash);
    if (!uid) return;
    const set = userTokensIndex.get(uid);
    if (!set) return;
    set.delete(tokenHash);
    if (set.size === 0) {
        userTokensIndex.delete(uid);
    }
}

function pruneEvictedIndexEntries(now = Date.now()) {
    jwtAuthCache.pruneExpired(now);
    for (const tokenHash of Array.from(tokenUserIndex.keys())) {
        if (!jwtAuthCache._map.has(tokenHash)) {
            detachJwtHashFromIndexes(tokenHash);
        }
    }
}

function getJwtCacheTtlMs() {
    const raw = process.env.JWT_AUTH_CACHE_TTL_MS;
    if (raw === undefined || raw === null || String(raw).trim() === '') {
        return process.env.NODE_ENV === 'test' ? 0 : MAX_JWT_CACHE_TTL_MS;
    }
    const parsed = Number(raw);
    if (!Number.isFinite(parsed) || parsed <= 0) {
        return 0;
    }
    return Math.min(Math.floor(parsed), MAX_JWT_CACHE_TTL_MS);
}

function extractJwtExpMs(token) {
    if (!token || typeof token !== 'string') return null;
    const parts = token.split('.');
    if (parts.length !== 3 || !parts[1]) return null;
    try {
        const json = Buffer.from(parts[1], 'base64url').toString('utf8');
        const payload = JSON.parse(json);
        if (!payload || typeof payload.exp !== 'number' || !Number.isFinite(payload.exp)) {
            return null;
        }
        return payload.exp * 1000;
    } catch (_) {
        return null;
    }
}

/**
 * Verifica un JWT con micro-caché en RAM acotada (`<= 30s`).
 * Exige claim `exp` numérico futuro y limita el TTL a `min(configuredTtlMs, expMs - now)`.
 *
 * @param {string} token
 * @param {(token: string) => Promise<{ data?: { user?: object|null }, error?: any }>} verifierFn
 * @returns {Promise<{ data?: { user?: object|null }, error?: any }>}
 */
async function getVerifiedUserWithCache(token, verifierFn) {
    if (typeof verifierFn !== 'function') {
        throw new Error('getVerifiedUserWithCache requiere una función verifierFn');
    }
    if (!token || typeof token !== 'string') {
        return verifierFn(token);
    }

    const configuredTtlMs = getJwtCacheTtlMs();
    if (configuredTtlMs <= 0) {
        return verifierFn(token);
    }

    const now = Date.now();
    const expMs = extractJwtExpMs(token);
    if (expMs === null || expMs <= now) {
        return verifierFn(token);
    }

    const tokenHash = hashJwtToken(token);
    const cached = jwtAuthCache.get(tokenHash);
    if (cached && cached.user && cached.expMs > now) {
        return { data: { user: cached.user }, error: null };
    }
    if (cached) {
        jwtAuthCache.delete(tokenHash);
        detachJwtHashFromIndexes(tokenHash);
    }

    const result = await verifierFn(token);
    const user = result?.data?.user;
    if (!result?.error && user && user.id) {
        const writeNow = Date.now();
        const effectiveTtlMs = Math.min(configuredTtlMs, expMs - writeNow);
        if (effectiveTtlMs > 0) {
            // Limpiar índice de la entrada más antigua antes de una posible evicción LRU
            if (!jwtAuthCache._map.has(tokenHash) && jwtAuthCache._map.size >= jwtAuthCache.maxSize) {
                pruneEvictedIndexEntries(writeNow);
                while (jwtAuthCache._map.size >= jwtAuthCache.maxSize) {
                    const oldestHash = jwtAuthCache._map.keys().next().value;
                    if (oldestHash === undefined) break;
                    jwtAuthCache.delete(oldestHash);
                    detachJwtHashFromIndexes(oldestHash);
                }
            }

            const uid = String(user.id);
            jwtAuthCache.set(tokenHash, { user, expMs }, effectiveTtlMs);
            detachJwtHashFromIndexes(tokenHash);
            tokenUserIndex.set(tokenHash, uid);
            let userSet = userTokensIndex.get(uid);
            if (!userSet) {
                userSet = new Set();
                userTokensIndex.set(uid, userSet);
            }
            userSet.add(tokenHash);
        }
    }

    return result;
}

/**
 * Invalida un JWT específico de la micro-caché local (ej. logout).
 * @param {string|null|undefined} token
 * @returns {boolean}
 */
function invalidateJwtToken(token) {
    if (!token || typeof token !== 'string') return false;
    const tokenHash = hashJwtToken(token);
    const existed = jwtAuthCache.delete(tokenHash);
    detachJwtHashFromIndexes(tokenHash);
    return existed;
}

/**
 * Invalida todos los JWT cacheados de un usuario (ej. borrado GDPR).
 * @param {string|null|undefined} userId
 * @returns {number}
 */
function invalidateJwtUser(userId) {
    if (!userId) return 0;
    const uid = String(userId);
    const userSet = userTokensIndex.get(uid);
    if (!userSet || userSet.size === 0) {
        userTokensIndex.delete(uid);
        return 0;
    }
    let count = 0;
    for (const tokenHash of Array.from(userSet)) {
        if (jwtAuthCache.delete(tokenHash)) {
            count += 1;
        }
        tokenUserIndex.delete(tokenHash);
    }
    userTokensIndex.delete(uid);
    return count;
}

/**
 * Limpia completamente la micro-caché JWT y sus índices secundarios.
 */
function clearJwtAuthCache() {
    jwtAuthCache.clear();
    userTokensIndex.clear();
    tokenUserIndex.clear();
}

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
    getJwtCacheTtlMs,
    getVerifiedUserWithCache,
    invalidateJwtToken,
    invalidateJwtUser,
    clearJwtAuthCache,
};
