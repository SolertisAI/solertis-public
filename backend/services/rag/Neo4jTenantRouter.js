'use strict';

/**
 * @file Neo4jTenantRouter.js
 * @description Gestor de Ruteo Multi-Tenant y Pool de Conexiones Neo4j (2 Tiers):
 *   1. `render_community`: Neo4j Community Edition auto-hospedado en red privada / VPS.
 *   2. `byodb`: Instancia Neo4j / Pinecone externa propia aportada por el creador del RAG
 *      con credenciales cifradas en `rag_configs`.
 *
 * Seguridad:
 *   - Las credenciales de `render_community` se resuelven exclusivamente en el servidor
 *     (variables de entorno) y JAMÁS se persisten ni exponen en `rag_configs`.
 *   - Mantiene caché de ruteo en Upstash Redis (`rag:route:<slugOrId>`, TTL 5 min):
 *     `slug -> { rag_id, slug, target_db, status, size_bytes, node_count, visibility, creator_id }`.
 */

const defaultSupabase = require('../../lib/supabase');
const { redisCache: defaultRedis } = require('../../lib/redisCache');
const defaultCrypto = require('../../lib/crypto');
const Neo4jHelper = require('../Neo4jHelper');
const { validateByodbNeo4jUriSync } = require('../validationService');
const defaultLogger = require('../../lib/logger');

const ROUTE_CACHE_PREFIX = 'rag:route:';
const ROUTE_CACHE_TTL_SECONDS = 300; // 5 minutos

const VALID_TIERS = new Set(['render_community', 'byodb']);
const SAFE_SLUG_OR_ID_RE = /^[a-zA-Z0-9_-]{1,128}$/;

class Neo4jTenantRouter {
  /**
   * @param {object} [deps]
   */
  constructor(deps = {}) {
    this.supabase = deps.supabase || defaultSupabase;
    this.redis = deps.redisCache || defaultRedis;
    this.crypto = deps.crypto || defaultCrypto;
    this.neo4jHelper = deps.neo4jHelper || Neo4jHelper;
    this.logger = deps.logger || defaultLogger;
  }

  /**
   * Normaliza el tier de almacenamiento de un RAG.
   */
  normalizeTier(rawTier, config = null) {
    const t = String(rawTier || '').trim().toLowerCase();
    if (VALID_TIERS.has(t)) return t;
    if (config && !config.neo4j_uri && !config.pinecone_api_key_enc && config.storage_tier) {
      const ct = String(config.storage_tier).trim().toLowerCase();
      if (VALID_TIERS.has(ct)) return ct;
    }
    return 'byodb';
  }

  /**
   * Obtiene credenciales servidor de la Capa Comunitaria (`render_community`).
   */
  getRenderCommunityCredentials() {
    const uri = process.env.COMMUNITY_NEO4J_URI || '';
    const user = process.env.COMMUNITY_NEO4J_USER || 'neo4j';
    const password = process.env.COMMUNITY_NEO4J_PASSWORD || '';
    const database = process.env.COMMUNITY_NEO4J_DATABASE || 'neo4j';

    if (!uri || !password) {
      const err = new Error(
        'La instancia comunitaria de Neo4j (render_community) aún no está configurada o disponible en este entorno.'
      );
      err.statusCode = 503;
      err.code = 'COMMUNITY_NEO4J_UNAVAILABLE';
      throw err;
    }

    return { uri, user, password, database, targetDb: 'render_community' };
  }

  /**
   * Resuelve credenciales de motor vectorial/grafo a partir de `dbEngine`, `config` (`rag_configs`)
   * y metadatos del nodo (`rag_nodes.storage_tier`).
   *
   * @param {string} dbEngine - 'Neo4j' | 'Pinecone'
   * @param {object} config - Fila de `rag_configs`
   * @param {object|null} [rag] - Fila opcional de `rag_nodes` (con `storage_tier`)
   */
  resolveCredentials(dbEngine = 'Neo4j', config = {}, rag = null) {
    if (String(dbEngine).toLowerCase() === 'pinecone') {
      if (!config?.pinecone_api_key_enc) {
        throw new Error('Falta pinecone_api_key_enc en la configuración del RAG.');
      }
      return {
        apiKey: this.crypto.decrypt(config.pinecone_api_key_enc),
        indexHost: config.pinecone_index_host,
        targetDb: 'byodb',
      };
    }

    const rawTier = rag?.storage_tier || config?.storage_tier || config?.advanced?.storageTier || null;
    const tier = this.normalizeTier(rawTier, config);

    if (tier === 'render_community') {
      return this.getRenderCommunityCredentials();
    }

    // Fallback: si no tiene URI propia pero es un nodo marcado sin credenciales, revisar si era comunitario
    if (!config?.neo4j_uri && !config?.neo4j_password_enc) {
      const err = new Error('Credenciales BYODB de Neo4j ausentes para este nodo RAG.');
      err.statusCode = 400;
      throw err;
    }

    validateByodbNeo4jUriSync(config.neo4j_uri);

    let password;
    try {
      password = this.crypto.decrypt(config.neo4j_password_enc);
    } catch (_) {
      throw new Error(
        `No se pudo descifrar la contraseña de Neo4j para este RAG (${config.rag_id || rag?.id || 'desconocido'}).`
      );
    }

    return {
      uri: config.neo4j_uri,
      user: config.neo4j_user || 'neo4j',
      password,
      database: config.neo4j_database || this.neo4jHelper.getDbName(config.neo4j_uri),
      targetDb: 'byodb',
    };
  }

  /**
   * Abre una sesión sobre el pool compartido de drivers (`driverCache`) para un `targetDb` o credenciales.
   */
  openPooledConnection(targetDbOrCreds) {
    if (typeof targetDbOrCreds === 'string') {
      if (targetDbOrCreds !== 'render_community') {
        const err = new Error(`Tier de conexión gestionada no soportado: ${targetDbOrCreds}`);
        err.statusCode = 400;
        throw err;
      }
      return this.neo4jHelper.createConnection(this.getRenderCommunityCredentials());
    }

    return this.neo4jHelper.createConnection(targetDbOrCreds);
  }

  /**
   * Resuelve el registro de ruteo `slug -> { rag_id, slug, target_db, status, size_bytes, node_count }`
   * consultando primero Upstash Redis y luego la RPC `resolve_rag_route_by_slug`.
   *
   * @param {string} slugOrId
   * @returns {Promise<object|null>}
   */
  async resolveRoute(slugOrId) {
    const normalized = String(slugOrId || '').trim().toLowerCase();
    if (!normalized || !SAFE_SLUG_OR_ID_RE.test(normalized)) return null;

    const cacheKey = `${ROUTE_CACHE_PREFIX}${normalized}`;
    try {
      const cached = await this.redis.get(cacheKey);
      if (cached) {
        return typeof cached === 'string' ? JSON.parse(cached) : cached;
      }
    } catch (_) {
      // Degradación limpia a Supabase
    }

    const { data, error } = await this.supabase.rpc('resolve_rag_route_by_slug', {
      p_slug_or_id: normalized,
    });

    if (error || !data) {
      // Fallback directo por tabla si la RPC no está mockeada en tests unitarios
      const { data: row } = await this.supabase
        .from('rag_nodes')
        .select('id, slug, storage_tier, status, size_bytes, node_count, visibility, creator_id, db_engine')
        .or(`slug.eq.${normalized},id.eq.${normalized}`)
        .maybeSingle();

      if (!row) return null;

      const routeEntry = {
        rag_id: row.id,
        slug: row.slug || row.id,
        target_db: row.storage_tier || 'byodb',
        status: ['online', 'active'].includes(String(row.status || '').toLowerCase())
          ? 'ACTIVE'
          : String(row.status || 'ACTIVE').toUpperCase(),
        size_bytes: Number(row.size_bytes || 0),
        node_count: Number(row.node_count || 0),
        visibility: row.visibility || 'public',
        creator_id: row.creator_id || null,
        db_engine: row.db_engine || 'Neo4j',
      };

      await this._cacheRouteEntry(routeEntry);
      return routeEntry;
    }

    await this._cacheRouteEntry(data);
    return data;
  }

  async _cacheRouteEntry(entry) {
    if (!entry) return;
    try {
      if (entry.slug) {
        await this.redis.setEx(`${ROUTE_CACHE_PREFIX}${String(entry.slug).toLowerCase()}`, ROUTE_CACHE_TTL_SECONDS, entry);
      }
      if (entry.rag_id) {
        await this.redis.setEx(`${ROUTE_CACHE_PREFIX}${String(entry.rag_id).toLowerCase()}`, ROUTE_CACHE_TTL_SECONDS, entry);
      }
    } catch (_) {
      // Non-fatal
    }
  }

  async invalidateRouteCache(slug, ragId) {
    const keys = [];
    if (slug) keys.push(`${ROUTE_CACHE_PREFIX}${String(slug).toLowerCase()}`);
    if (ragId) keys.push(`${ROUTE_CACHE_PREFIX}${String(ragId).toLowerCase()}`);
    if (keys.length > 0) {
      try {
        await this.redis.del(keys);
      } catch (_) {
        // Non-fatal
      }
    }
  }
}

const neo4jTenantRouter = new Neo4jTenantRouter();

module.exports = {
  Neo4jTenantRouter,
  neo4jTenantRouter,
  VALID_TIERS,
};
