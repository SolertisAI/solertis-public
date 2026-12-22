'use strict';

/**
 * @file ipPreLimiter.js
 * @description Pre-limiter anti-DoS barato por IP en memoria local (0 comandos Upstash),
 *   que corre ANTES de `authorize()` para proteger GoTrue de avalanchas. Techo holgado
 *   para NAT (default 300 req/min). Síncrono, sin timers abiertos salvo la purga periódica.
 */

const { isLoadTestBypassRequest } = require('../lib/loadTestBypass');

const memory = new Map();

const MAX_MEMORY_ENTRIES = 10000;
const DEFAULT_WINDOW_MS = 60 * 1000;
const DEFAULT_MAX = 300;
const CLEANUP_INTERVAL_MS = 60 * 1000;

function evictIfOverCap() {
    while (memory.size > MAX_MEMORY_ENTRIES) {
        const oldestKey = memory.keys().next().value;
        if (oldestKey === undefined) break;
        memory.delete(oldestKey);
    }
}

function purgeExpired(now) {
    for (const [key, entry] of memory.entries()) {
        const valid = entry.timestamps.filter((ts) => now - ts < entry.windowMs);
        if (valid.length > 0) {
            entry.timestamps = valid;
        } else {
            memory.delete(key);
        }
    }
    evictIfOverCap();
}

const cleanupTimer = setInterval(() => purgeExpired(Date.now()), CLEANUP_INTERVAL_MS);
cleanupTimer.unref();

/**
 * @param {object} [options]
 * @param {number} [options.windowMs=60000]
 * @param {number} [options.max=300]
 * @param {boolean} [options.enableInTests=false]
 * @returns {import('express').RequestHandler}
 */
const ipPreLimiter = (options = {}) => {
    const windowMs = options.windowMs || DEFAULT_WINDOW_MS;
    const max = options.max || DEFAULT_MAX;

    return (req, res, next) => {
        if (process.env.NODE_ENV === 'test' && !options.enableInTests) {
            return next();
        }
        if (isLoadTestBypassRequest(req)) {
            return next();
        }

        const ip = String(req.ip || req.socket?.remoteAddress || 'unknown').replace(/^::ffff:/, '');
        const now = Date.now();
        const existing = memory.get(ip);
        const valid = existing ? existing.timestamps.filter((ts) => now - ts < windowMs) : [];

        if (valid.length >= max) {
            const err = new Error('Demasiadas peticiones desde esta IP. Intente de nuevo más tarde.');
            err.statusCode = 429;
            return next(err);
        }

        valid.push(now);
        memory.delete(ip);
        memory.set(ip, { windowMs, timestamps: valid });
        if (memory.size > MAX_MEMORY_ENTRIES) {
            evictIfOverCap();
        }
        return next();
    };
};

ipPreLimiter.clear = () => memory.clear();

module.exports = ipPreLimiter;
