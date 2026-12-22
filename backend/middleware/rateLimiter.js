/**
 * Middleware: rateLimiter
 *
 * Limitador de tasa (rate limiting) distribuido con ioredis y fallback gracioso
 * a almacenamiento en memoria si Redis no está disponible o falla.
 *
 * Fase 0 (plan-reduccion-trafico-reposo-supabase):
 *  - Reutiliza la instancia única de `ioredis` de `redisCache` (sin conexiones TLS duplicadas).
 *  - Ventana fija atómica vía script Lua (`INCR` + `EXPIRE` solo en `count === 1`, 1 RTT).
 *  - `options.prefix` único por limiter aplicado tanto en Redis como en el fallback en memoria.
 *  - `clearMemoryRateLimits()` purga solo entradas expiradas + tope LRU (no `Map.clear()`).
 */

"use strict";

const logger = require('../lib/logger');
const { redisCache } = require('../lib/redisCache');
const { isLoadTestBypassRequest } = require('../lib/loadTestBypass');

const memoryRateLimits = new Map();

// Tope LRU del fallback en memoria (evita crecimiento ilimitado ante un pico de IPs).
const MAX_MEMORY_ENTRIES = 10000;

/**
 * Purga solo las entradas expiradas del fallback en memoria y aplica un tope LRU.
 * Se reutiliza desde el timer periódico y desde `clearMemoryRateLimits()`.
 */
const purgeExpiredMemoryEntries = () => {
    const now = Date.now();
    for (const [key, entry] of memoryRateLimits.entries()) {
        const valid = entry.timestamps.filter((ts) => now - ts < entry.windowMs);
        if (valid.length > 0) {
            entry.timestamps = valid;
        } else {
            memoryRateLimits.delete(key);
        }
    }

    while (memoryRateLimits.size > MAX_MEMORY_ENTRIES) {
        const oldestKey = memoryRateLimits.keys().next().value;
        if (oldestKey === undefined) break;
        memoryRateLimits.delete(oldestKey);
    }
};

// Limpieza periódica de entradas expiradas en memoria (una sola vez a nivel de módulo).
// .unref() permite que Jest/el proceso salgan sin bloquearse por el timer.
const MEMORY_CLEANUP_INTERVAL_MS = 60 * 1000;
const memoryCleanupTimer = setInterval(purgeExpiredMemoryEntries, MEMORY_CLEANUP_INTERVAL_MS);
memoryCleanupTimer.unref();

/**
 * Genera un middleware de rate limiting.
 *
 * @param {object} options
 * @param {number} options.windowMs - Ventana de tiempo en milisegundos (default: 15 minutos).
 * @param {number} options.max - Máximo de peticiones permitidas en la ventana (default: 100).
 * @param {string} options.message - Mensaje de error a retornar cuando se excede el límite.
 * @param {boolean} options.enableInTests - Si es true, habilita el rate limit en entornos de test.
 * @param {string} [options.prefix] - Prefijo único por instancia (ej. 'chat', 'ingest').
 * @param {Function} [options.keyGenerator] - Genera la clave de identidad a partir de `req`.
 * @returns {import('express').RequestHandler}
 */
const rateLimiter = (options = {}) => {
    const windowMs = options.windowMs || 15 * 60 * 1000;
    const max = options.max || 100;
    const message = options.message || "Demasiadas peticiones desde esta IP. Por favor, intente de nuevo más tarde.";
    const prefix = typeof options.prefix === 'string' && options.prefix.length > 0
        ? options.prefix
        : null;
    // Tras `app.set('trust proxy', 1)` en index.js, Express resuelve `req.ip`
    // desde el primer X-Forwarded-For de confianza (el IP real del cliente que
    // inyecta el proxy de Render). NO se usa el header crudo `x-forwarded-for`
    // como key: un cliente podría variarlo para eludir el límite. Se normaliza
    // el prefijo IPv4-mapped IPv6 (`::ffff:1.2.3.4`) para que la key sea estable
    // entre peticiones del mismo cliente.
    const keyGenerator = options.keyGenerator || ((req) => {
        const ip = req.ip || req.socket.remoteAddress || "unknown";
        return ip.replace(/^::ffff:/, "");
    });

    return async (req, res, next) => {
        if (process.env.NODE_ENV === 'test' && !options.enableInTests) {
            return next();
        }
        if (isLoadTestBypassRequest(req)) {
            return next();
        }

        const rateLimitKey = keyGenerator(req);
        const key = prefix ? `ratelimit:${prefix}:${rateLimitKey}` : `ratelimit:${rateLimitKey}`;

        // 1. Intentar usar Redis (instancia única de redisCache, ventana fija atómica).
        if (redisCache && typeof redisCache._isRedisReady === 'function' && redisCache._isRedisReady()) {
            try {
                const windowSeconds = Math.max(1, Math.ceil(windowMs / 1000));
                const current = await redisCache.incrementWindowAtomic(key, windowSeconds);

                res.setHeader("X-RateLimit-Limit", max);
                res.setHeader("X-RateLimit-Remaining", Math.max(0, max - current));

                if (current > max) {
                    const error = new Error(message);
                    error.statusCode = 429;
                    return next(error);
                }
                return next();
            } catch (err) {
                logger.warn({ err: err.message, key: rateLimitKey }, '[RateLimiter] Falló Redis en ejecución, recurriendo a memoria local');
            }
        }

        // 2. Fallback en Memoria Local (Ventana Deslizante, síncrono).
        const now = Date.now();
        const existing = memoryRateLimits.get(key);
        const validRequests = existing
            ? existing.timestamps.filter((timestamp) => now - timestamp < windowMs)
            : [];

        if (validRequests.length >= max) {
            const error = new Error(message);
            error.statusCode = 429;
            return next(error);
        }

        validRequests.push(now);
        memoryRateLimits.delete(key);
        memoryRateLimits.set(key, { windowMs, timestamps: validRequests });
        if (memoryRateLimits.size > MAX_MEMORY_ENTRIES) {
            const oldestKey = memoryRateLimits.keys().next().value;
            if (oldestKey !== undefined) memoryRateLimits.delete(oldestKey);
        }

        res.setHeader("X-RateLimit-Limit", max);
        res.setHeader("X-RateLimit-Remaining", max - validRequests.length);

        return next();
    };
};

// Purgar solo entradas expiradas + tope LRU (no resetea contadores vigentes de atacantes).
rateLimiter.clearMemoryRateLimits = purgeExpiredMemoryEntries;

module.exports = rateLimiter;
