'use strict';

/**
 * @file ApiKeyFactory.js
 * @description Patrón Factory Method (CU10 — Refactor CU10.md §3–§5):
 *   Genera tokens criptográficos `sk-rag-<48hex>` apoyándose en `CryptoService`
 *   (`generateSecureToken`, `hashSha256`, `encrypt`), garantizando:
 *   - Persistencia exclusiva de `api_key_hash` + `api_key_prefix` (NUNCA valor plano)
 *   - Entrega *show-once* de `rawApiKey` exclusivamente en memoria
 *   - Soporte de gobernanza: `name`, `status`, `scopes`, `rate_limit_rpm`, `expires_at`
 */

const { CryptoService } = require('../../lib/crypto');
const { ConsumerApiKey } = require('../../domain/DomainEntities');

const KEY_PREFIX = 'sk-rag-';
const KEY_TOKEN_BYTES = 24; // 48 hex chars
const KEY_PREFIX_LENGTH = 15; // 'sk-rag-' (7) + 8 hex
const DEFAULT_SCOPES = ['chat', 'openai', 'mcp'];
const DEFAULT_RATE_LIMIT_RPM = 60;

class ApiKeyFactory {
  /**
   * @param {object} [deps]
   * @param {object} [deps.cryptoService]
   */
  constructor(deps = {}) {
    this.crypto = deps.cryptoService || CryptoService;
  }

  /**
   * Construye una entidad `ConsumerApiKey` lista para persistir (sin texto plano)
   * junto con el token `rawApiKey` show-once.
   *
   * @param {string} userId
   * @param {string} ragId
   * @param {object} [keyRequestDto]
   * @returns {{ consumerApiKey: object, rawApiKey: string }}
   */
  createShowOnceKey(userId, ragId, keyRequestDto = {}) {
    const rawToken = this.crypto.generateSecureToken(KEY_TOKEN_BYTES);
    const rawApiKey = `${KEY_PREFIX}${rawToken}`;
    const apiKeyHash = this.crypto.hashSha256(rawApiKey);
    const apiKeyPrefix = rawApiKey.slice(0, KEY_PREFIX_LENGTH);

    const targetProvider = String(keyRequestDto.provider_name || 'mcp').trim().toLowerCase() || 'mcp';
    const encryptedProviderKey = keyRequestDto.provider_api_key
      ? this.crypto.encrypt(String(keyRequestDto.provider_api_key))
      : '';

    const normalizedScopes = Array.isArray(keyRequestDto.scopes) && keyRequestDto.scopes.length > 0
      ? keyRequestDto.scopes
      : [...DEFAULT_SCOPES];

    const rateLimitRpm = Number.isInteger(Number(keyRequestDto.rate_limit_rpm)) && Number(keyRequestDto.rate_limit_rpm) > 0
      ? Number(keyRequestDto.rate_limit_rpm)
      : DEFAULT_RATE_LIMIT_RPM;

    const consumerApiKey = ConsumerApiKey.new({
      user_id: userId,
      rag_id: ragId,
      name: keyRequestDto.name ? String(keyRequestDto.name).trim() : null,
      api_key_hash: apiKeyHash,
      api_key_prefix: apiKeyPrefix,
      provider_name: targetProvider,
      provider_api_key_encrypted: encryptedProviderKey,
      status: 'active',
      scopes: normalizedScopes,
      rate_limit_rpm: rateLimitRpm,
      expires_at: keyRequestDto.expires_at || null,
    });

    return {
      consumerApiKey,
      rawApiKey,
    };
  }
}

const apiKeyFactory = new ApiKeyFactory();

module.exports = {
  ApiKeyFactory,
  apiKeyFactory,
  KEY_PREFIX_LENGTH,
  DEFAULT_SCOPES,
  DEFAULT_RATE_LIMIT_RPM,
};
