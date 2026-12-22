'use strict';

/**
 * @file RagExecutionContext.js
 * @description Fachada única + Factory Method para cargar y normalizar el contexto de
 * ejecución de un nodo RAG (credenciales multi-tenant Neo4j/Pinecone + especificación
 * de embeddings + metadatos de tier).
 *
 * Doble entrada:
 *  - `RagExecutionContext.load(ragIdOrSlug, deps)`: para workers, crons, MCP y servicios
 *    que solo reciben un `ragId` o `slug`.
 *      * Fast-path paralelo (1 RTT con `Promise.all`) cuando `ragIdOrSlug` es UUID canónico.
 *      * Ruta segura de 2 pasos cuando `ragIdOrSlug` es un `slug` o ID no-UUID.
 *  - `RagExecutionContext.fromLoaded(rag, config, deps)`: puro (0 queries a BD), para
 *    hot-paths (CU08 Chat, CU11 Gateway, CU06 Novelty) que ya cargaron `rag` y `config`.
 */

const defaultRagNodeRepository = require('../../repositories/RagNodeRepository');
const defaultRagConfigRepository = require('../../repositories/RagConfigRepository');
const { neo4jTenantRouter: defaultRouter } = require('./Neo4jTenantRouter');
const { buildCredentials: defaultBuildCredentials } = require('../ragCredentials');
const { resolveEmbeddingSpec: defaultResolveEmbeddingSpec } = require('./EmbeddingConfigResolver');

const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function isUuid(value) {
  return typeof value === 'string' && UUID_REGEX.test(value.trim());
}

class RagExecutionContext {
  /**
   * Construye un contexto de ejecución inmutable a partir de `rag` y `config` ya cargados
   * (0 queries a BD — ideal para hot-paths).
   *
   * Nota: congela el objeto de contexto, `embedding` y una copia de `storeCredentials`,
   * sin congelar profundamente `config.advanced` para no romper flujos que actualizan
   * `config.advanced` antes de persistir (ej. `persistMetrics`).
   *
   * @param {object} rag
   * @param {object} config
   * @param {object} [deps]
   * @returns {Readonly<object>}
   */
  static fromLoaded(rag, config, deps = {}) {
    if (!rag) {
      const err = new Error('RagExecutionContext.fromLoaded requiere un objeto `rag` válido.');
      err.statusCode = 404;
      throw err;
    }
    if (!config) {
      const err = new Error(`Configuración de RAG no encontrada: ${rag.id || 'desconocido'}`);
      err.statusCode = 404;
      throw err;
    }

    const router = deps.neo4jTenantRouter || defaultRouter;
    const buildCreds = deps.buildCredentials || defaultBuildCredentials;
    const resolveEmb = deps.resolveEmbeddingSpec || defaultResolveEmbeddingSpec;

    const dbEngine = rag.db_engine || 'Neo4j';
    const rawTier =
      rag.storage_tier ||
      config.storage_tier ||
      (config.advanced?.storageTier && config.advanced.storageTier !== 'aura_personal'
        ? config.advanced.storageTier
        : null);
    const storageTier = router.normalizeTier(rawTier, config);

    let storeCredentials = null;
    if (deps.resolveStoreCredentials !== false) {
      const resolved = buildCreds(dbEngine, config, rag);
      storeCredentials = resolved ? Object.freeze({ ...resolved }) : null;
    }

    const embedding = resolveEmb(config, rag, deps);

    return Object.freeze({
      rag,
      config,
      ragId: rag.id,
      dbEngine,
      storageTier,
      storeCredentials,
      embedding,
    });
  }

  /**
   * Carga `rag` y `config` desde Supabase y construye el contexto normalizado.
   *
   * @param {string} ragIdOrSlug
   * @param {object} [deps]
   * @param {boolean} [deps.required=false] - Si `true`, lanza 404 cuando falta `rag` o `config`
   * @returns {Promise<Readonly<object>|null>}
   */
  static async load(ragIdOrSlug, deps = {}) {
    const ragNodeRepo = deps.ragNodeRepository || defaultRagNodeRepository;
    const ragConfigRepo = deps.ragConfigRepository || defaultRagConfigRepository;
    const required = deps.required === true;

    let rag = null;
    let config = null;

    if (isUuid(ragIdOrSlug)) {
      // Fast-path paralelo (1 RTT para UUID canónico)
      [rag, config] = await Promise.all([
        ragNodeRepo.findByIdForInference(ragIdOrSlug),
        ragConfigRepo.findByRagId(ragIdOrSlug),
      ]);

      // Fallback defensivo si rag se resolvió con un id distinto
      if (rag && !config && rag.id && rag.id !== ragIdOrSlug) {
        config = await ragConfigRepo.findByRagId(rag.id);
      }
    } else {
      // Ruta segura de 2 pasos para slugs o IDs textuales (p. ej. 'ciberseguridad', 'inteligencia-militar')
      rag = await ragNodeRepo.findByIdForInference(ragIdOrSlug);
      if (rag) {
        config = await ragConfigRepo.findByRagId(rag.id || ragIdOrSlug);
      }
    }

    if (!rag || !config) {
      if (required) {
        const err = new Error(`RAG o configuración no encontrada: ${ragIdOrSlug}`);
        err.statusCode = 404;
        throw err;
      }
      return null;
    }

    return RagExecutionContext.fromLoaded(rag, config, deps);
  }
}

module.exports = {
  RagExecutionContext,
  isUuid,
};
