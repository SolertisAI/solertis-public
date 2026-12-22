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

const DEFAULT_MAX_MEMORY_ENTRIES = 10000;

class RedisCache {
    /**
     * @param {object} [options]
     * @param {string} [options.redisUrl] - URL de Redis (default: process.env.REDIS_URL)
     * @param {boolean} [options.forceMemory] - Fuerza modo memoria (default: NODE_ENV === 'test')
     * @param {number} [options.maxMemoryEntries] - Límite de entradas en fallback memoria
     * @param {object} [options.client] - Cliente ioredis inyectado (útil para tests unitarios)
     */
    constructor(options = {}) {
        this._memory = new Map();
        this._maxMemoryEntries = options.maxMemoryEntries || DEFAULT_MAX_MEMORY_ENTRIES;
        this._client = null;
        this._useRedis = false;

        if (options.client) {
            this._client = options.client;
            this._useRedis = true;
            return;
        }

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

        if (this._isRedisReady()) {
            try {
                const raw = await this._client.get(cacheKey);
                return this._deserialize(raw);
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

        const now = Date.now();
        const existing = this._memory.get(key);
        if (existing && (existing.expiresAt === null || existing.expiresAt > now)) {
            const nextCount = (Number(this._deserialize(existing.raw)) || 0) + 1;
            existing.raw = this._serialize(nextCount);
            return nextCount;
        }

        this._memory.set(key, {
            raw: this._serialize(1),
            expiresAt: now + Math.round(win * 1000),
        });
        this._evictExpiredIfNeeded();
        return 1;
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
    }

    /**
     * Cierra la conexión Redis si existe y limpia el almacén en memoria.
     * @returns {Promise<void>}
     */
    async disconnect() {
        this._memory.clear();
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
    clear: () => redisCache.clear(),
    disconnect: () => redisCache.disconnect(),
};
