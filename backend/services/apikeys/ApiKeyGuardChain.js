'use strict';

/**
 * @file ApiKeyGuardChain.js
 * @description Patrón Chain of Responsibility (CU10 — Refactor CU10.md §3–§5):
 *   Cadena de guardas de emisión `IApiKeyIssuanceGuard`:
 *     1. `RagAccessGuard`       (anti-IDOR: existencia del RAG + visibilidad pública o propiedad)
 *     2. `KeyQuotaGuard`        (límite máximo de API keys activas por usuario y RAG)
 *     3. `ScopeValidationGuard` (validación y normalización de `name`, `scopes`, `rate_limit_rpm`, `expires_at`)
 */

const { assertRagVisibility } = require('../../lib/securityHelpers');

const DEFAULT_MAX_KEYS_PER_RAG = 20;
const ALLOWED_SCOPES = new Set(['chat', 'openai', 'mcp', '*']);
const DEFAULT_SCOPES = ['chat', 'openai', 'mcp'];
const DEFAULT_RATE_LIMIT_RPM = 60;
const MAX_RATE_LIMIT_RPM = 10000;

class IApiKeyIssuanceGuard {
  constructor() {
    /** @type {IApiKeyIssuanceGuard|null} */
    this.nextGuard = null;
  }

  /**
   * Encadena el siguiente guarda y lo retorna para composición fluida.
   * @param {IApiKeyIssuanceGuard} guard
   * @returns {IApiKeyIssuanceGuard}
   */
  setNext(guard) {
    this.nextGuard = guard;
    return guard;
  }

  async _callNext(context) {
    if (this.nextGuard) {
      return this.nextGuard.validate(context);
    }
    return context;
  }

  async validate(_context) {
    throw new Error('IApiKeyIssuanceGuard.validate() debe ser implementado por la subclase.');
  }
}

/**
 * Eslabón 1: Anti-IDOR — verifica que el nodo RAG exista y sea público o pertenezca al usuario.
 */
class RagAccessGuard extends IApiKeyIssuanceGuard {
  constructor(deps = {}) {
    super();
    this.assertRagVisibility = deps.assertRagVisibility || assertRagVisibility;
  }

  async validate(context) {
    const { userId, ragId } = context;
    const access = await this.assertRagVisibility(ragId, userId);
    if (!access.allowed) {
      const err = new Error(access.message || 'Sin acceso al nodo RAG.');
      err.statusCode = access.status || 403;
      throw err;
    }
    context.ragNode = access.rag || null;
    return this._callNext(context);
  }
}

/**
 * Eslabón 2: Cuota máxima de API keys activas por `(user_id, rag_id)`.
 */
class KeyQuotaGuard extends IApiKeyIssuanceGuard {
  constructor(deps = {}) {
    super();
    this.apiKeyStore = deps.apiKeyStore || null;
    this.maxKeysPerRag = Number(deps.maxKeysPerRag) > 0 ? Number(deps.maxKeysPerRag) : DEFAULT_MAX_KEYS_PER_RAG;
  }

  async validate(context) {
    const store = this.apiKeyStore || context.apiKeyStore;
    if (store && typeof store.countActiveByUserAndRag === 'function') {
      const activeCount = await store.countActiveByUserAndRag(context.userId, context.ragId);
      if (activeCount >= this.maxKeysPerRag) {
        const err = new Error(`Límite de API Keys activas alcanzado (máximo ${this.maxKeysPerRag} por nodo RAG).`);
        err.statusCode = 429;
        throw err;
      }
      context.activeKeyCount = activeCount;
    }
    return this._callNext(context);
  }
}

/**
 * Eslabón 3: Validación de `name`, `scopes`, `rate_limit_rpm` y `expires_at`.
 */
class ScopeValidationGuard extends IApiKeyIssuanceGuard {
  async validate(context) {
    const dto = context.keyRequestDto || {};

    // Validar name (opcional)
    let normalizedName = null;
    if (dto.name !== undefined && dto.name !== null && dto.name !== '') {
      if (typeof dto.name !== 'string' || dto.name.trim().length > 100) {
        const err = new Error('El nombre de la API Key debe ser un texto de máximo 100 caracteres.');
        err.statusCode = 400;
        throw err;
      }
      normalizedName = dto.name.trim();
    }

    // Validar scopes (opcional; por defecto ['chat', 'openai', 'mcp'])
    let normalizedScopes = [...DEFAULT_SCOPES];
    if (dto.scopes !== undefined && dto.scopes !== null) {
      if (!Array.isArray(dto.scopes) || dto.scopes.length === 0) {
        const err = new Error('scopes debe ser un arreglo no vacío de permisos válidos (chat, openai, mcp).');
        err.statusCode = 400;
        throw err;
      }
      const cleaned = [];
      for (const s of dto.scopes) {
        const scope = String(s || '').trim().toLowerCase();
        if (!ALLOWED_SCOPES.has(scope)) {
          const err = new Error(`Scope inválido: "${s}". Scopes permitidos: chat, openai, mcp.`);
          err.statusCode = 400;
          throw err;
        }
        if (!cleaned.includes(scope)) cleaned.push(scope);
      }
      normalizedScopes = cleaned;
    }

    // Validar rate_limit_rpm (opcional; por defecto 60)
    let normalizedRpm = DEFAULT_RATE_LIMIT_RPM;
    if (dto.rate_limit_rpm !== undefined && dto.rate_limit_rpm !== null) {
      const rpm = Number(dto.rate_limit_rpm);
      if (!Number.isInteger(rpm) || rpm < 1 || rpm > MAX_RATE_LIMIT_RPM) {
        const err = new Error(`rate_limit_rpm debe ser un entero entre 1 y ${MAX_RATE_LIMIT_RPM}.`);
        err.statusCode = 400;
        throw err;
      }
      normalizedRpm = rpm;
    }

    // Validar expires_at (opcional; debe ser fecha ISO futura)
    let normalizedExpiresAt = null;
    if (dto.expires_at !== undefined && dto.expires_at !== null && dto.expires_at !== '') {
      const parsedMs = Date.parse(dto.expires_at);
      if (!Number.isFinite(parsedMs) || parsedMs <= Date.now()) {
        const err = new Error('expires_at debe ser una fecha ISO-8601 futura válida.');
        err.statusCode = 400;
        throw err;
      }
      normalizedExpiresAt = new Date(parsedMs).toISOString();
    }

    context.validatedPayload = {
      ...dto,
      name: normalizedName,
      scopes: normalizedScopes,
      rate_limit_rpm: normalizedRpm,
      expires_at: normalizedExpiresAt,
    };

    return this._callNext(context);
  }
}

/**
 * Construye la cadena completa `RagAccessGuard -> KeyQuotaGuard -> ScopeValidationGuard`.
 */
function buildApiKeyIssuanceGuardChain(deps = {}) {
  const ragAccessGuard = new RagAccessGuard(deps);
  const keyQuotaGuard = new KeyQuotaGuard(deps);
  const scopeValidationGuard = new ScopeValidationGuard();

  ragAccessGuard.setNext(keyQuotaGuard).setNext(scopeValidationGuard);
  return ragAccessGuard;
}

module.exports = {
  IApiKeyIssuanceGuard,
  RagAccessGuard,
  KeyQuotaGuard,
  ScopeValidationGuard,
  buildApiKeyIssuanceGuardChain,
  DEFAULT_MAX_KEYS_PER_RAG,
  ALLOWED_SCOPES,
};
