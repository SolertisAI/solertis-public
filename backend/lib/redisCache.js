'use strict';

/**
 * @file redisCache.js
 * @description Boundary transversal de caché y estado distribuido (`RedisCache`).
 *
 * Envuelve `ioredis` usando `process.env.REDIS_URL` y proporciona un fallback
 * seguro en memoria (Map con TTL y evicción perezosa, sin timers abiertos)
 * cuando `REDIS_URL` no está configurado o cuando `NODE_ENV === 'test'`.
 *
 * Contrato armonizado (Plan_Implementacion_Refactorizacion.md §1.2):
 *   - get(cacheKey)
 *   - setEx(cacheKey, ttlSeconds, payload)
 *   - del(cacheKey)
 *   - invalidatePrefix(prefix)
 *   - checkAndSetDedupKey(dedupKey, ttlSeconds)
 *   - incrementWindow(key, windowSeconds)
 *   - disconnect() / clear()
 */

const Redis = require('ioredis');
const logger = require('./logger');
const { shouldBypassCache } = require('./loadTestBypass');

const DEFAULT_MAX_MEMORY_ENTRIES = 10000;
const DEFAULT_L1_TTL_MS = 10000;
const DEFAULT_MAX_L1_ENTRIES = 1000;
const DEFAULT_MAX_L1_VALUE_BYTES = 262144;
const DEFAULT_L1_PREFIXES = [
    'catalog:',
    'rag:route:',
    'apikey:hash:',
    'rag:qemb:',
    'rag:qctx:',
    'mcp:session:',
    'docs:stats:',
];

function parseNonNegativeInt(raw, fallback) {
    if (raw === undefined || raw === null || raw === '') return fallback;
    const n = Number(raw);
    return Number.isFinite(n) && n >= 0 ? Math.floor(n) : fallback;
}

class RedisCache {
    /**
     * @param {object} [options]
     * @param {string} [options.redisUrl] - URL de Redis (default: process.env.REDIS_URL)
     * @param {boolean} [options.forceMemory] - Fuerza modo memoria (default: NODE_ENV === 'test')
     * @param {number} [options.maxMemoryEntries] - Límite de entradas en fallback memoria
     * @param {number} [options.l1TtlMs] - TTL de micro-caché L1 en ms (default: REDIS_L1_TTL_MS o 10000; 0 desactiva)
     * @param {number} [options.maxL1Entries] - Límite de entradas L1 (default: REDIS_L1_MAX_ENTRIES o 1000; 0 desactiva)
     * @param {number} [options.maxL1ValueBytes] - Tamaño máximo por valor en L1 (default: 262144)
     * @param {string[]} [options.l1Prefixes] - Prefijos elegibles para L1
     * @param {boolean} [options.l1Enabled] - Override explícito de L1
     * @param {object} [options.client] - Cliente ioredis inyectado (útil para tests unitarios)
     */
    constructor(options = {}) {
        this._memory = new Map();
        this._maxMemoryEntries = options.maxMemoryEntries || DEFAULT_MAX_MEMORY_ENTRIES;
        this._l1 = new Map();
        this._l1TtlMs = parseNonNegativeInt(options.l1TtlMs ?? process.env.REDIS_L1_TTL_MS, DEFAULT_L1_TTL_MS);
        this._maxL1Entries = parseNonNegativeInt(options.maxL1Entries ?? process.env.REDIS_L1_MAX_ENTRIES, DEFAULT_MAX_L1_ENTRIES);
        this._maxL1ValueBytes = options.maxL1ValueBytes || DEFAULT_MAX_L1_VALUE_BYTES;
        this._l1Prefixes = Array.isArray(options.l1Prefixes) ? options.l1Prefixes : DEFAULT_L1_PREFIXES;
        this._client = null;
        this._useRedis = false;

        if (options.client) {
            this._client = options.client;
            this._useRedis = true;
        } else {
            const isTest = process.env.NODE_ENV === 'test';
            const forceMemory = options.forceMemory !== undefined ? options.forceMemory : isTest;
            const redisUrl = options.redisUrl !== undefined ? options.redisUrl : process.env.REDIS_URL;

            if (!forceMemory && redisUrl && typeof redisUrl === 'string' && redisUrl.trim().length > 0) {
                try {
                    this._client = new Redis(redisUrl, {
                        maxRetriesPerRequest: 1,
                        enableOfflineQueue: false,
                        connectTimeout: 2000,
                        lazyConnect: false,
                    });

                    this._client.on('error', (err) => {
                        logger.warn(
                            { err: err.message },
                            '[RedisCache] Error de conexión con Redis; aplicando fallback en memoria'
                        );
                    });

                    this._useRedis = true;
                } catch (err) {
                    logger.warn(
                        { err: err.message },
                        '[RedisCache] No se pudo inicializar ioredis; usando fallback en memoria'
                    );
                    this._client = null;
                    this._useRedis = false;
                }
            }
        }

        this._l1Enabled =
            Boolean(this._useRedis) &&
            this._l1TtlMs > 0 &&
            this._maxL1Entries > 0 &&
            (options.l1Enabled !== undefined ? Boolean(options.l1Enabled) : !options.client);
    }

    /**
     * Indica si una clave es elegible para la micro-caché L1 en RAM.
     * @param {string} cacheKey
     * @returns {boolean}
     */
    _isL1Eligible(cacheKey) {
        return this._l1Enabled && typeof cacheKey === 'string' && this._l1Prefixes.some((p) => cacheKey.startsWith(p));
    }

    /**
     * Almacena una entrada serializada en L1 respetando allowlist, tamaño máximo y LRU.
     * No almacena valores nulos (sin negative-caching).
     * @param {string} cacheKey
     * @param {string|null|undefined} serialized
     * @param {number} ttlSeconds
     */
    _setL1(cacheKey, serialized, ttlSeconds) {
        if (!this._isL1Eligible(cacheKey)) return;
        if (serialized === null || serialized === undefined || serialized === 'null') return;
        if (Buffer.byteLength(serialized, 'utf8') > this._maxL1ValueBytes) {
            this._l1.delete(cacheKey);
            return;
        }

        const effectiveTtlMs = Math.min(this._l1TtlMs, Math.max(1, Math.round(Number(ttlSeconds) * 1000)));
        this._l1.delete(cacheKey);
        this._l1.set(cacheKey, {
            raw: serialized,
            expiresAt: Date.now() + effectiveTtlMs,
        });

        if (this._l1.size > this._maxL1Entries) {
            const now = Date.now();
            for (const [k, entry] of this._l1.entries()) {
                if (entry.expiresAt <= now) {
                    this._l1.delete(k);
                }
            }
            while (this._l1.size > this._maxL1Entries) {
                const oldestKey = this._l1.keys().next().value;
                if (oldestKey === undefined) break;
                this._l1.delete(oldestKey);
            }
        }
    }

    /**
     * Indica si el cliente Redis está activo y listo para recibir comandos.
     * @returns {boolean}
     */
    _isRedisReady() {
        if (!this._useRedis || !this._client) return false;
        // Clientes mock inyectados pueden no definir `.status`; se asumen listos si existen.
        return this._client.status === undefined || this._client.status === 'ready';
    }

    /**
     * Serializa el payload preservando tipos JSON (objetos, strings, números, booleanos).
     * @param {*} payload
     * @returns {string}
     */
    _serialize(payload) {
        return JSON.stringify(payload);
    }

    /**
     * Deserializa un valor almacenado; si proviene de un escritor plano externo devuelve el string tal cual.
     * @param {string|null|undefined} raw
     * @returns {*}
     */
    _deserialize(raw) {
        if (raw === null || raw === undefined) return null;
        try {
            return JSON.parse(raw);
        } catch (_) {
            return raw;
        }
    }

    /**
     * Limpia entradas expiradas y evita crecimiento ilimitado del Map en fallback memoria.
     */
    _evictExpiredIfNeeded() {
        const now = Date.now();
        if (this._memory.size <= this._maxMemoryEntries) return;

        for (const [k, entry] of this._memory.entries()) {
            if (entry.expiresAt !== null && entry.expiresAt <= now) {
                this._memory.delete(k);
            }
        }

        // Si aún excede el límite, elimina las entradas más antiguas (orden de inserción del Map)
        while (this._memory.size > this._maxMemoryEntries) {
            const oldestKey = this._memory.keys().next().value;
            if (oldestKey === undefined) break;
            this._memory.delete(oldestKey);
        }
    }

    /**
     * Lee un valor del caché.
     * @param {string} cacheKey
     * @returns {Promise<*>} Valor deserializado o `null` si no existe / expiró.
     */
    async get(cacheKey) {
        if (!cacheKey) return null;

        if (this._isL1Eligible(cacheKey) && !shouldBypassCache()) {
            const l1Entry = this._l1.get(cacheKey);
            if (l1Entry) {
                if (l1Entry.expiresAt <= Date.now()) {
                    this._l1.delete(cacheKey);
                } else {
                    // Re-insertar al final del Map para mantener orden LRU
                    this._l1.delete(cacheKey);
                    this._l1.set(cacheKey, l1Entry);
                    return this._deserialize(l1Entry.raw);
                }
            }
        }

        if (this._isRedisReady()) {
            try {
                const raw = await this._client.get(cacheKey);
                if (raw !== null && raw !== undefined) {
                    const val = this._deserialize(raw);
                    if (val !== null && val !== undefined && !shouldBypassCache()) {
                        this._setL1(cacheKey, raw, this._l1TtlMs / 1000);
                    }
                    return val;
                }
                return null;
            } catch (err) {
                logger.warn({ err: err.message, cacheKey }, '[RedisCache] Fallback a memoria en get()');
            }
        }

        const entry = this._memory.get(cacheKey);
        if (!entry) return null;

        if (entry.expiresAt !== null && entry.expiresAt <= Date.now()) {
            this._memory.delete(cacheKey);
            return null;
        }

        return this._deserialize(entry.raw);
    }

    /**
     * Almacena un valor con expiración en segundos (TTL).
     * @param {string} cacheKey
     * @param {number} ttlSeconds
     * @param {*} payload
     * @returns {Promise<boolean>}
     */
    async setEx(cacheKey, ttlSeconds, payload) {
        if (!cacheKey) return false;

        const ttl = Number(ttlSeconds);
        if (!Number.isFinite(ttl) || ttl <= 0) {
            throw new Error('ttlSeconds debe ser un número positivo.');
        }

        const serialized = this._serialize(payload);

        if (this._isRedisReady()) {
            try {
                if (typeof this._client.setex === 'function') {
                    await this._client.setex(cacheKey, Math.ceil(ttl), serialized);
                } else {
                    await this._client.set(cacheKey, serialized, 'EX', Math.ceil(ttl));
                }
                if (payload !== null && payload !== undefined) {
                    this._setL1(cacheKey, serialized, ttl);
                } else {
                    this._l1.delete(cacheKey);
                }
                return true;
            } catch (err) {
                logger.warn({ err: err.message, cacheKey }, '[RedisCache] Fallback a memoria en setEx()');
            }
        }

        this._memory.set(cacheKey, {
            raw: serialized,
            expiresAt: Date.now() + Math.round(ttl * 1000),
        });
        this._evictExpiredIfNeeded();
        return true;
    }

    /**
     * Elimina una o varias claves del caché.
     * @param {string|string[]} cacheKey
     * @returns {Promise<number>} Cantidad de claves eliminadas
     */
    async del(cacheKey) {
        if (!cacheKey) return 0;
        const keys = Array.isArray(cacheKey) ? cacheKey.filter(Boolean) : [cacheKey];
        if (keys.length === 0) return 0;

        for (const k of keys) this._l1.delete(k);

        if (this._isRedisReady()) {
            try {
                const deleted = await this._client.del(...keys);
                for (const k of keys) this._memory.delete(k);
                return Number(deleted) || 0;
            } catch (err) {
                logger.warn({ err: err.message }, '[RedisCache] Fallback a memoria en del()');
            }
        }

        let count = 0;
        for (const k of keys) {
            if (this._memory.delete(k)) count += 1;
        }
        return count;
    }

    /**
     * Invalida todas las claves que comiencen con `prefix`.
     * En Redis usa `SCAN` no bloqueante (nunca `KEYS *`).
     * @param {string} prefix
     * @returns {Promise<number>} Cantidad de claves eliminadas
     */
    async invalidatePrefix(prefix) {
        if (!prefix || typeof prefix !== 'string') return 0;

        for (const k of Array.from(this._l1.keys())) {
            if (k.startsWith(prefix)) this._l1.delete(k);
        }

        let totalDeleted = 0;

        if (this._isRedisReady()) {
            try {
                let cursor = '0';
                const pattern = `${prefix}*`;
                do {
                    const [nextCursor, keys] = await this._client.scan(cursor, 'MATCH', pattern, 'COUNT', 100);
                    cursor = String(nextCursor);
                    if (Array.isArray(keys) && keys.length > 0) {
                        const deleted = typeof this._client.unlink === 'function'
                            ? await this._client.unlink(...keys)
                            : await this._client.del(...keys);
                        totalDeleted += Number(deleted) || keys.length;
                    }
                } while (cursor !== '0');

                // También limpia cualquier rastro local del mismo prefijo
                for (const k of this._memory.keys()) {
                    if (k.startsWith(prefix)) this._memory.delete(k);
                }
                return totalDeleted;
            } catch (err) {
                logger.warn({ err: err.message, prefix }, '[RedisCache] Fallback a memoria en invalidatePrefix()');
            }
        }

        for (const k of Array.from(this._memory.keys())) {
            if (k.startsWith(prefix)) {
                this._memory.delete(k);
                totalDeleted += 1;
            }
        }
        return totalDeleted;
    }

    /**
     * Registra atómicamente una clave de deduplicación si no existe (SET NX EX).
     * @param {string} dedupKey
     * @param {number} ttlSeconds
     * @returns {Promise<boolean>} `true` si se registró (nuevo), `false` si ya existía (duplicado)
     */
    async checkAndSetDedupKey(dedupKey, ttlSeconds) {
        if (!dedupKey) return false;

        const ttl = Number(ttlSeconds);
        if (!Number.isFinite(ttl) || ttl <= 0) {
            throw new Error('ttlSeconds debe ser un número positivo.');
        }

        if (this._isRedisReady()) {
            try {
                const res = await this._client.set(dedupKey, '1', 'EX', Math.ceil(ttl), 'NX');
                return res === 'OK';
            } catch (err) {
                logger.warn({ err: err.message, dedupKey }, '[RedisCache] Fallback a memoria en checkAndSetDedupKey()');
            }
        }

        const now = Date.now();
        const existing = this._memory.get(dedupKey);
        if (existing && (existing.expiresAt === null || existing.expiresAt > now)) {
            return false;
        }

        this._memory.set(dedupKey, {
            raw: '1',
            expiresAt: now + Math.round(ttl * 1000),
        });
        this._evictExpiredIfNeeded();
        return true;
    }

    /**
     * Incrementa un contador de ventana fija únicamente en el almacén local `_memory`.
     * @param {string} key
     * @param {number} windowSeconds
     * @returns {number}
     */
    _incrementMemoryWindow(key, windowSeconds) {
        const now = Date.now();
        const existing = this._memory.get(key);
        if (existing && (existing.expiresAt === null || existing.expiresAt > now)) {
            const nextCount = (Number(this._deserialize(existing.raw)) || 0) + 1;
            existing.raw = this._serialize(nextCount);
            return nextCount;
        }

        this._memory.set(key, {
            raw: this._serialize(1),
            expiresAt: now + Math.round(windowSeconds * 1000),
        });
        this._evictExpiredIfNeeded();
        return 1;
    }

    /**
     * Incrementa un contador de ventana fija (helper para rate limiting RPM).
     * @param {string} key
     * @param {number} windowSeconds
     * @returns {Promise<number>} Conteo actual dentro de la ventana
     */
    async incrementWindow(key, windowSeconds) {
        if (!key) return 0;

        const win = Number(windowSeconds);
        if (!Number.isFinite(win) || win <= 0) {
            throw new Error('windowSeconds debe ser un número positivo.');
        }

        if (this._isRedisReady()) {
            try {
                return await this.incrementWindowAtomic(key, win);
            } catch (err) {
                logger.warn({ err: err.message, key }, '[RedisCache] Fallback a memoria en incrementWindow()');
            }
        }

        return this._incrementMemoryWindow(key, win);
    }

    /**
     * Incrementa atómicamente `(ipKey, nodeKey)` en 1 RTT vía script Lua con cortocircuito:
     * si `ipCount > maxPerIp`, retorna `{ ipCount, nodeCount: -1 }` sin tocar `nodeKey`.
     *
     * @param {string} ipKey
     * @param {string} nodeKey
     * @param {number} windowSeconds
     * @param {number} maxPerIp
     * @returns {Promise<{ ipCount: number, nodeCount: number }>}
     */
    async incrementDualWindowAtomic(ipKey, nodeKey, windowSeconds, maxPerIp) {
        const win = Number(windowSeconds);
        if (!Number.isFinite(win) || win <= 0) {
            throw new Error('windowSeconds debe ser un número positivo.');
        }
        const limitIp = Number(maxPerIp);
        if (!Number.isFinite(limitIp)) {
            throw new Error('maxPerIp debe ser un número finito.');
        }

        if (!this._isRedisReady()) {
            throw new Error('RedisCache: Redis no disponible para incrementDualWindowAtomic');
        }

        const winSec = Math.ceil(win);
        const lua =
            'local ip = redis.call("INCR", KEYS[1]); ' +
            'if ip == 1 then redis.call("EXPIRE", KEYS[1], ARGV[1]) end; ' +
            'if ip > tonumber(ARGV[2]) then return {ip, -1} end; ' +
            'local node = redis.call("INCR", KEYS[2]); ' +
            'if node == 1 then redis.call("EXPIRE", KEYS[2], ARGV[1]) end; ' +
            'return {ip, node}';

        let res;
        if (typeof this._client.eval === 'function') {
            res = await this._client.eval(lua, 2, ipKey, nodeKey, String(winSec), String(limitIp));
        } else {
            const ipCount = Number(await this._client.incr(ipKey));
            if (ipCount === 1) {
                await this._client.expire(ipKey, winSec);
            }
            if (ipCount > limitIp) {
                return { ipCount, nodeCount: -1 };
            }
            const nodeCount = Number(await this._client.incr(nodeKey));
            if (nodeCount === 1) {
                await this._client.expire(nodeKey, winSec);
            }
            return { ipCount, nodeCount };
        }

        return { ipCount: Number(res[0]), nodeCount: Number(res[1]) };
    }

    /**
     * Incrementa `(ipKey, nodeKey)` en ventana fija con cortocircuito anti-noisy-neighbor
     * y fallback automático a `_memory`.
     *
     * @param {string} ipKey
     * @param {string} nodeKey
     * @param {number} windowSeconds
     * @param {number} maxPerIp
     * @returns {Promise<{ ipCount: number, nodeCount: number }>}
     */
    async incrementDualWindow(ipKey, nodeKey, windowSeconds, maxPerIp) {
        const win = Number(windowSeconds);
        if (!Number.isFinite(win) || win <= 0) {
            throw new Error('windowSeconds debe ser un número positivo.');
        }
        const limitIp = Number(maxPerIp);
        if (!Number.isFinite(limitIp)) {
            throw new Error('maxPerIp debe ser un número finito.');
        }

        if (this._isRedisReady()) {
            try {
                return await this.incrementDualWindowAtomic(ipKey, nodeKey, win, limitIp);
            } catch (err) {
                logger.warn({ err: err.message, ipKey, nodeKey }, '[RedisCache] Fallback a memoria en incrementDualWindow()');
            }
        }

        const ipCount = this._incrementMemoryWindow(ipKey, win);
        if (ipCount > limitIp) {
            return { ipCount, nodeCount: -1 };
        }
        const nodeCount = this._incrementMemoryWindow(nodeKey, win);
        return { ipCount, nodeCount };
    }

    /**
     * Incrementa un contador de ventana fija de forma ATÓMICA en Redis vía script Lua
     * (`INCR` + `EXPIRE` solo cuando `count === 1`, en 1 RTT). A diferencia de
     * `incrementWindow`, **no** tiene fallback en memoria: si Redis no está listo,
     * lanza para que el caller aplique su propio fallback local.
     *
     * @param {string} key
     * @param {number} windowSeconds
     * @returns {Promise<number>} Conteo actual dentro de la ventana
     */
    async incrementWindowAtomic(key, windowSeconds) {
        if (!key) return 0;

        const win = Number(windowSeconds);
        if (!Number.isFinite(win) || win <= 0) {
            throw new Error('windowSeconds debe ser un número positivo.');
        }

        if (!this._isRedisReady()) {
            throw new Error('RedisCache: Redis no disponible para incrementWindowAtomic');
        }

        const lua =
            'local c = redis.call("INCR", KEYS[1]); ' +
            'if c == 1 then redis.call("EXPIRE", KEYS[1], ARGV[1]) end; ' +
            'return c';

        let result;
        if (typeof this._client.eval === 'function') {
            result = await this._client.eval(lua, 1, key, String(Math.ceil(win)));
        } else {
            // Fallback para clientes sin EVAL (compatibilidad con mocks/Upstash legacy).
            result = await this._client.incr(key);
            if (Number(result) === 1) {
                await this._client.expire(key, Math.ceil(win));
            }
        }

        return Number(result);
    }

    /**
     * Limpia el almacén en memoria (útil para teardown en tests).
     */
    clear() {
        this._memory.clear();
        this._l1.clear();
    }

    /**
     * Cierra la conexión Redis si existe y limpia el almacén en memoria.
     * @returns {Promise<void>}
     */
    async disconnect() {
        this._memory.clear();
        this._l1.clear();
        if (this._client) {
            try {
                if (typeof this._client.quit === 'function') {
                    await this._client.quit();
                } else if (typeof this._client.disconnect === 'function') {
                    this._client.disconnect();
                }
            } catch (_) {
                // Ignorar errores al cerrar durante teardown
            } finally {
                this._client = null;
                this._useRedis = false;
            }
        }
    }
}

const redisCache = new RedisCache();

module.exports = {
    RedisCache,
    redisCache,
    get: (...args) => redisCache.get(...args),
    setEx: (...args) => redisCache.setEx(...args),
    del: (...args) => redisCache.del(...args),
    invalidatePrefix: (...args) => redisCache.invalidatePrefix(...args),
    checkAndSetDedupKey: (...args) => redisCache.checkAndSetDedupKey(...args),
    incrementWindow: (...args) => redisCache.incrementWindow(...args),
    incrementWindowAtomic: (...args) => redisCache.incrementWindowAtomic(...args),
    incrementDualWindow: (...args) => redisCache.incrementDualWindow(...args),
    incrementDualWindowAtomic: (...args) => redisCache.incrementDualWindowAtomic(...args),
    clear: () => redisCache.clear(),
    disconnect: () => redisCache.disconnect(),
};
