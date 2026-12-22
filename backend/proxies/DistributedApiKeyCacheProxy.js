'use strict';

/**
 * @file DistributedApiKeyCacheProxy.js
 * @description Patrón Proxy (CU10 — Refactor CU10.md §3–§5):
 *   Implementa `IApiKeyStore` envolviendo a `ApiKeyRepository` con caché distribuida
 *   en Upstash Redis (`lib/redisCache.js`) en reemplazo de la antigua `LRUCache` local.
 *
 *   - `findActiveByHash(apiKeyHash)` / `findByApiKey(rawApiKey)`: consulta `redisCache.get(...)`
 *     y, en cache miss, delega al repositorio y almacena con `redisCache.setEx(...)`.
 *   - `revokeKey(keyId, userId, ragId)`: delega el soft-revoke al repositorio y ejecuta
 *     inmediatamente `redisCache.del("apikey:hash:" + apiKeyHash)` para invalidación
 *     consistente en todas las réplicas.
 */

const { redisCache: defaultRedisCache } = require('../lib/redisCache');
const { CryptoService } = require('../lib/crypto');
const { shouldBypassCache } = require('../lib/loadTestBypass');
const logger = require('../lib/logger');

const CACHE_PREFIX = 'apikey:hash:';
const DEFAULT_TTL_SECONDS = 60;

class DistributedApiKeyCacheProxy {
  /**
   * @param {object} [options]
   * @param {object} [options.repository] - ApiKeyRepository
   * @param {object} [options.redisCache] - Instancia de RedisCache (`lib/redisCache.js`)
   * @param {number} [options.ttlSeconds=60]
   */
  constructor(options = {}) {
    this._repository = options.repository || null;
    this.redisCache = options.redisCache || defaultRedisCache;
    this.ttlSeconds = Number(options.ttlSeconds) > 0 ? Number(options.ttlSeconds) : DEFAULT_TTL_SECONDS;
  }

  get repository() {
    if (!this._repository) {
      this._repository = require('../repositories/ApiKeyRepository');
    }
    return this._repository;
  }

  _cacheKey(apiKeyHash) {
    return `${CACHE_PREFIX}${apiKeyHash}`;
  }

  async listSafeByUserAndRag(userId, ragId) {
    if (typeof this.repository.listSafeByUserAndRag === 'function') {
      return this.repository.listSafeByUserAndRag(userId, ragId);
    }
    return this.repository.findByUserAndRag(userId, ragId);
  }

  async countActiveByUserAndRag(userId, ragId) {
    if (typeof this.repository.countActiveByUserAndRag === 'function') {
      return this.repository.countActiveByUserAndRag(userId, ragId);
    }
    return 0;
  }

  async saveKey(consumerApiKey) {
    return this.repository.saveKey(consumerApiKey);
  }

  /**
   * Ejecuta soft-revoke en el repositorio e invalida inmediatamente el hash en Redis.
   */
  async revokeKey(keyId, userId, ragId) {
    const revoked = await this.repository.revokeKey(keyId, userId, ragId);
    if (revoked?.api_key_hash) {
      await this.invalidateHash(revoked.api_key_hash);
    }
    return revoked;
  }

  /**
   * Busca una API key activa por su hash SHA-256 usando caché distribuida Redis.
   *
   * @param {string} apiKeyHash
   * @returns {Promise<object|null>}
   */
  async findActiveByHash(apiKeyHash) {
    if (!apiKeyHash) return null;
    if (shouldBypassCache()) {
      return typeof this.repository.findActiveByHash === 'function'
        ? this.repository.findActiveByHash(apiKeyHash)
        : null;
    }

    const cacheKey = this._cacheKey(apiKeyHash);

    try {
      const cached = await this.redisCache.get(cacheKey);
      if (cached) return cached;
    } catch (err) {
      logger.warn({ err: err.message }, '[DistributedApiKeyCacheProxy] Error leyendo Redis; fallback a BD');
    }

    const row = typeof this.repository.findActiveByHash === 'function'
      ? await this.repository.findActiveByHash(apiKeyHash)
      : null;

    if (!row) return null;

    try {
      await this.redisCache.setEx(cacheKey, this.ttlSeconds, row);
    } catch (err) {
      logger.warn({ err: err.message }, '[DistributedApiKeyCacheProxy] Error escribiendo Redis');
    }

    return row;
  }

  /**
   * Resuelve una API key cruda (`sk-rag-...`) pasando por la caché distribuida Redis.
   */
  async findByApiKey(rawApiKey) {
    if (!rawApiKey) return null;
    if (shouldBypassCache()) {
      return this.repository.findByApiKey(rawApiKey);
    }

    const apiKeyHash = CryptoService.hashSha256(rawApiKey);
    const cacheKey = this._cacheKey(apiKeyHash);

    try {
      const cached = await this.redisCache.get(cacheKey);
      if (cached) return cached;
    } catch (err) {
      logger.warn({ err: err.message }, '[DistributedApiKeyCacheProxy] Error leyendo Redis en findByApiKey');
    }

    const row = await this.repository.findByApiKey(rawApiKey);
    if (!row) return null;

    try {
      await this.redisCache.setEx(cacheKey, this.ttlSeconds, row);
    } catch (err) {
      logger.warn({ err: err.message }, '[DistributedApiKeyCacheProxy] Error cacheando key en Redis');
    }

    return row;
  }

  /**
   * Invalida el hash de una API Key en Upstash Redis (`del`).
   */
  async invalidateHash(apiKeyHash) {
    if (!apiKeyHash) return 0;
    try {
      return await this.redisCache.del(this._cacheKey(apiKeyHash));
    } catch (err) {
      logger.warn({ err: err.message }, '[DistributedApiKeyCacheProxy] Error invalidando hash en Redis');
      return 0;
    }
  }
}

const distributedApiKeyCacheProxy = new DistributedApiKeyCacheProxy();

module.exports = {
  DistributedApiKeyCacheProxy,
  distributedApiKeyCacheProxy,
  CACHE_PREFIX,
  DEFAULT_TTL_SECONDS,
};
