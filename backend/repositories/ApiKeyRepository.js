'use strict';

/**
 * @file ApiKeyRepository.js
 * @description Repositorio para la tabla `consumer_api_keys` (CU10 / CU11).
 *
 * Refactorizado en Fase 4:
 *   - Reemplaza `LRUCache` local por `lib/redisCache.js` (caché distribuida).
 *   - Soporta gobernanza completa: `name`, `status`, `scopes`, `rate_limit_rpm`,
 *     `expires_at`, `revoked_at`, `last_used_at`.
 *   - Expone `listSafeByUserAndRag`, `countActiveByUserAndRag`, `saveKey`,
 *     `revokeKey` (soft-revoke con validación de `rag_id` + invalidación Redis)
 *     y `findActiveByHash`.
 *   - Mantiene métodos retrocompatibles (`findByUserAndRag`, `createKey`,
 *     `deleteKeyById`, `findByApiKey`, `touchLastUsed`, `invalidateCache`).
 */

const BaseRepository = require('./BaseRepository');
const crypto = require('../lib/crypto');
const { CryptoService } = require('../lib/crypto');
const { redisCache } = require('../lib/redisCache');
const logger = require('../lib/logger');

const CACHE_PREFIX = 'apikey:hash:';
const CACHE_TTL_SECONDS = 60;
const KEY_PREFIX_LENGTH = 15;

const sha256 = (value) => CryptoService.hashSha256(value);

class ApiKeyRepository extends BaseRepository {
  constructor() {
    const { CONSUMER_API_KEY_SAFE } = require('../lib/queryHelpers');
    super('consumer_api_keys', CONSUMER_API_KEY_SAFE);
  }

  _decryptRowCredentials(row) {
    if (!row) return null;
    if (row.provider_api_key_encrypted) {
      try {
        row.provider_api_key = crypto.decrypt(row.provider_api_key_encrypted);
      } catch (_) {
        row.provider_api_key = '';
      }
    } else {
      row.provider_api_key = '';
    }
    return row;
  }

  /**
   * Obtiene el listado de API keys activas (o no revocadas) de un usuario para un RAG.
   * Proyección segura: devuelve `api_key_prefix`, NUNCA el valor plano ni el hash.
   */
  async findByUserAndRag(userId, ragId, includeCredentials = false) {
    const projection = includeCredentials
      ? require('../lib/queryHelpers').CONSUMER_API_KEY_WITH_CREDENTIALS
      : require('../lib/queryHelpers').CONSUMER_API_KEY_SAFE;

    const { data, error } = await this.supabase
      .from(this.table)
      .select(projection)
      .eq('user_id', userId)
      .eq('rag_id', ragId)
      .order('created_at', { ascending: false });

    this._throwIfError(error, `findByUserAndRag(${userId}, ${ragId})`);
    return (data || []).filter((k) => !k.status || k.status === 'active');
  }

  /**
   * Alias de contrato IApiKeyStore (CU10): listado seguro por prefijo.
   */
  async listSafeByUserAndRag(userId, ragId) {
    return this.findByUserAndRag(userId, ragId, false);
  }

  /**
   * Cuenta API keys activas para `(user_id, rag_id)` sin traer la tabla completa.
   */
  async countActiveByUserAndRag(userId, ragId) {
    const { data, count, error } = await this.supabase
      .from(this.table)
      .select('id, status', { count: 'exact' })
      .eq('user_id', userId)
      .eq('rag_id', ragId)
      .eq('status', 'active');

    this._throwIfError(error, `countActiveByUserAndRag(${userId}, ${ragId})`);
    if (typeof count === 'number') return count;
    return Array.isArray(data) ? data.length : 0;
  }

  /**
   * Persiste una entidad `ConsumerApiKey` construida por `ApiKeyFactory` (sin valor plano).
   */
  async saveKey(consumerApiKey) {
    const { CONSUMER_API_KEY_SAFE } = require('../lib/queryHelpers');
    const record = {
      user_id: consumerApiKey.user_id,
      rag_id: consumerApiKey.rag_id,
      name: consumerApiKey.name ?? null,
      api_key_hash: consumerApiKey.api_key_hash,
      api_key_prefix: consumerApiKey.api_key_prefix,
      provider_name: consumerApiKey.provider_name || 'mcp',
      provider_api_key_encrypted: consumerApiKey.provider_api_key_encrypted || '',
      status: consumerApiKey.status || 'active',
      scopes: Array.isArray(consumerApiKey.scopes) ? consumerApiKey.scopes : ['chat', 'openai', 'mcp'],
      rate_limit_rpm: Number(consumerApiKey.rate_limit_rpm) > 0 ? Number(consumerApiKey.rate_limit_rpm) : 60,
      expires_at: consumerApiKey.expires_at ?? null,
    };

    const { data, error } = await this.supabase
      .from(this.table)
      .insert(record)
      .select(CONSUMER_API_KEY_SAFE)
      .single();

    this._throwIfError(error, `saveKey(${record.user_id}, ${record.rag_id})`);
    logger.info({ userId: record.user_id, ragId: record.rag_id }, 'saveKey: API key creada (hash almacenado)');
    return data;
  }

  /**
   * Crea una nueva API key (firma retrocompatible de 2, 4 o 5 args).
   */
  async createKey(userId, ragId, providerName = 'openai', encryptedProviderApiKey = '', options = {}) {
    const { CONSUMER_API_KEY_SAFE } = require('../lib/queryHelpers');
    const apiKey = `sk-rag-${CryptoService.generateSecureToken(24)}`;

    const payload = {
      user_id: userId,
      rag_id: ragId,
      api_key_hash: sha256(apiKey),
      api_key_prefix: apiKey.slice(0, KEY_PREFIX_LENGTH),
      provider_name: providerName || 'openai',
      provider_api_key_encrypted: encryptedProviderApiKey || '',
    };

    if (options && typeof options === 'object') {
      if (options.name !== undefined) payload.name = options.name;
      if (options.status !== undefined) payload.status = options.status;
      if (options.scopes !== undefined) payload.scopes = options.scopes;
      if (options.rate_limit_rpm !== undefined) payload.rate_limit_rpm = options.rate_limit_rpm;
      if (options.expires_at !== undefined) payload.expires_at = options.expires_at;
    }

    const { data, error } = await this.supabase
      .from(this.table)
      .insert(payload)
      .select(CONSUMER_API_KEY_SAFE)
      .single();

    this._throwIfError(error, `createKey(${userId}, ${ragId})`);
    logger.info({ userId, ragId }, 'createKey: API key creada (hash almacenado, valor plano show-once)');
    return { ...data, api_key: apiKey };
  }

  /**
   * Revocación lógica (soft-revoke CU10): valida pertenencia `(keyId, userId, ragId)`,
   * actualiza `status = 'revoked'` y `revoked_at = now()`, e invalida caché Redis.
   */
  async revokeKey(keyId, userId, ragId = null) {
    let query = this.supabase
      .from(this.table)
      .select('id, api_key_hash, user_id, rag_id, status')
      .eq('id', keyId);

    if (ragId) {
      query = query.eq('rag_id', ragId);
    }

    const { data: existing, error: findErr } = await query.maybeSingle();

    if (findErr && findErr.code !== 'PGRST116') {
      this._throwIfError(findErr, `revokeKey.find(${keyId})`);
    }
    if (!existing || existing.user_id !== userId || (ragId && existing.rag_id && existing.rag_id !== ragId)) {
      const err = new Error('API Key no encontrada o no pertenece al usuario.');
      err.statusCode = 404;
      throw err;
    }

    const revokedAt = new Date().toISOString();
    let updateQuery = this.supabase
      .from(this.table)
      .update({ status: 'revoked', revoked_at: revokedAt })
      .eq('id', keyId)
      .eq('user_id', userId);

    if (ragId) {
      updateQuery = updateQuery.eq('rag_id', ragId);
    }

    const { error: updErr } = await updateQuery;
    this._throwIfError(updErr, `revokeKey.update(${keyId})`);

    const hashToInvalidate = existing.api_key_hash || (existing.api_key ? sha256(existing.api_key) : null);
    await this.invalidateCache(hashToInvalidate);

    return {
      id: existing.id,
      rag_id: existing.rag_id || ragId,
      api_key_hash: hashToInvalidate,
      status: 'revoked',
      revoked_at: revokedAt,
    };
  }

  /**
   * Elimina una API key por su UUID (retrocompatible con tests legados).
   */
  async deleteKeyById(keyId, userId) {
    const { data: existing, error: findErr } = await this.supabase
      .from(this.table)
      .select('id, api_key_hash, user_id')
      .eq('id', keyId)
      .maybeSingle();

    if (findErr && findErr.code !== 'PGRST116') {
      this._throwIfError(findErr, `deleteKeyById.find(${keyId})`);
    }
    if (!existing || existing.user_id !== userId) {
      const err = new Error('API Key no encontrada o no pertenece al usuario.');
      err.statusCode = 404;
      throw err;
    }

    const { error: delErr } = await this.supabase
      .from(this.table)
      .delete()
      .eq('id', keyId)
      .eq('user_id', userId);

    this._throwIfError(delErr, `deleteKeyById.delete(${keyId})`);
    await this.invalidateCache(existing.api_key_hash || (existing.api_key ? sha256(existing.api_key) : null));
    return true;
  }

  /**
   * Busca una API key activa directamente por su hash SHA-256 (sin caché, usado por Proxy).
   */
  async findActiveByHash(apiKeyHash) {
    const { CONSUMER_API_KEY_WITH_CREDENTIALS } = require('../lib/queryHelpers');
    const { data, error } = await this.supabase
      .from(this.table)
      .select(CONSUMER_API_KEY_WITH_CREDENTIALS)
      .eq('api_key_hash', apiKeyHash)
      .maybeSingle();

    let row = data;
    if (error && (error.code === 'PGRST116' || error.code === 'PGRST117')) row = null;
    else this._throwIfError(error, `findActiveByHash(${String(apiKeyHash).slice(0, 8)}...)`);

    if (!row) return null;
    if (row.status && row.status !== 'active') return null;

    return this._decryptRowCredentials(row);
  }

  /**
   * Busca una API key por su valor raw usando caché distribuida Redis y descifrado.
   * Mantiene lookup dual (hash -> fallback legacy plano) durante la fase Expand.
   */
  async findByApiKey(rawApiKey) {
    const { CONSUMER_API_KEY_WITH_CREDENTIALS } = require('../lib/queryHelpers');
    const apiKeyHash = sha256(rawApiKey);
    const cacheKey = `${CACHE_PREFIX}${apiKeyHash}`;

    const cached = await redisCache.get(cacheKey);
    if (cached) return cached;

    // 1. Lookup canónico por hash
    const { data, error } = await this.supabase
      .from(this.table)
      .select(CONSUMER_API_KEY_WITH_CREDENTIALS)
      .eq('api_key_hash', apiKeyHash)
      .maybeSingle();

    let row = data;
    if (error && (error.code === 'PGRST116' || error.code === 'PGRST117')) row = null;
    else this._throwIfError(error, `findByApiKey(${rawApiKey.slice(0, 8)}...)`);

    // 2. Fallback legacy (Expand): keys planas previas a la migración
    if (!row) {
      const legacy = await this.supabase
        .from(this.table)
        .select(CONSUMER_API_KEY_WITH_CREDENTIALS)
        .eq('api_key', rawApiKey)
        .maybeSingle();

      if (legacy.error && (legacy.error.code === 'PGRST116' || legacy.error.code === 'PGRST117')) row = null;
      else this._throwIfError(legacy.error, `findByApiKey.legacy(${rawApiKey.slice(0, 8)}...)`);
      row = legacy.data;
    }

    if (!row) return null;
    if (row.status && row.status !== 'active') return null;

    this._decryptRowCredentials(row);
    await redisCache.setEx(cacheKey, CACHE_TTL_SECONDS, row);
    return row;
  }

  /**
   * Actualiza `last_used_at` de forma ligera (pensado para invocaciones throttled).
   */
  async touchLastUsed(keyId) {
    if (!keyId) return;
    const { error } = await this.supabase
      .from(this.table)
      .update({ last_used_at: new Date().toISOString() })
      .eq('id', keyId);

    if (error) {
      logger.warn({ err: error, keyId }, '[ApiKeyRepository] Error actualizando last_used_at');
    }
  }

  /**
   * Lista metadatos seguros de API keys del usuario (para exportación GDPR — CU21).
   * Nunca retorna valores planos ni hashes.
   * @param {string} userId
   * @returns {Promise<Array<object>>}
   */
  async findActiveByUserId(userId) {
    const { CONSUMER_API_KEY_SAFE } = require('../lib/queryHelpers');
    const { data, error } = await this.supabase
      .from(this.table)
      .select(CONSUMER_API_KEY_SAFE)
      .eq('user_id', userId);

    this._throwIfError(error, `findActiveByUserId(${userId})`);
    return (data || []).filter((k) => !k.status || k.status === 'active');
  }

  /**
   * Revoca todas las `consumer_api_keys` del usuario (`status = 'revoked'`, `revoked_at = now()`)
   * e invalida sus hashes en `RedisCache` (CU21 — Derecho al Olvido GDPR).
   * @param {string} userId
   * @returns {Promise<{ revokedCount: number, revokedAt: string }>}
   */
  async revokeAllByUserId(userId) {
    const { data: existingKeys, error: selectErr } = await this.supabase
      .from(this.table)
      .select('id, api_key_hash, status')
      .eq('user_id', userId);

    if (selectErr && selectErr.code !== 'PGRST116') {
      this._throwIfError(selectErr, `revokeAllByUserId.select(${userId})`);
    }

    const activeKeys = (existingKeys || []).filter((k) => !k.status || k.status === 'active');
    const revokedAt = new Date().toISOString();

    const { error: updateErr } = await this.supabase
      .from(this.table)
      .update({ status: 'revoked', revoked_at: revokedAt })
      .eq('user_id', userId);

    this._throwIfError(updateErr, `revokeAllByUserId.update(${userId})`);

    // Invalidar cada hash en RedisCache para impedir reutilización de claves en caché
    for (const key of activeKeys) {
      const hashToInvalidate = key.api_key_hash || (key.api_key ? sha256(key.api_key) : null);
      if (hashToInvalidate) {
        await this.invalidateCache(hashToInvalidate);
      }
    }

    return {
      revokedCount: activeKeys.length,
      revokedAt,
    };
  }

  async invalidateCache(cacheKey) {
    if (cacheKey) {
      const normalizedKey = String(cacheKey).startsWith(CACHE_PREFIX)
        ? cacheKey
        : `${CACHE_PREFIX}${cacheKey}`;
      await redisCache.del(normalizedKey);
    }
  }
}

module.exports = new ApiKeyRepository();
