'use strict';

/**
 * @file IngestionGuardChain.js
 * @description Patrón Chain of Responsibility (CU02 — DT4 y DT6) para las guardas
 *   de seguridad, deduplicación SHA-256 y validación dimensional en la ingesta:
 *   `OwnershipGuard → SsrfGuard → ContentHashDeduplicationGuard → VectorDimensionGuard`.
 */

const defaultSupabase = require('../../lib/supabase');
const defaultCrypto = require('../../lib/crypto');
const defaultRagNodeRepository = require('../../repositories/RagNodeRepository');
const { ssrfProtectionProxy: defaultSsrfProxy } = require('../../proxies/SsrfProtectionProxy');
const SsrfValidator = require('../SsrfValidator');
const { ChunkRecord } = require('../../domain/DomainEntities');

/**
 * Error 400 lanzado cuando un vector Edge AI no coincide con `rag_configs.embedding_dimension`.
 */
class DimensionMismatchError extends Error {
  /**
   * @param {number} actualDim
   * @param {number} expectedDim
   * @param {string} [chunkRef]
   */
  constructor(actualDim, expectedDim, chunkRef = '') {
    const suffix = chunkRef ? ` (chunk: ${chunkRef})` : '';
    super(
      `DimensionMismatchError: La dimensión del vector recibido (${actualDim}) no coincide con ` +
      `la dimensión configurada del nodo RAG (${expectedDim})${suffix}.`
    );
    this.name = 'DimensionMismatchError';
    this.code = 'DIMENSION_MISMATCH';
    this.statusCode = 400;
    this.actualDimension = actualDim;
    this.expectedDimension = expectedDim;
  }
}

/**
 * Interfaz base `IIngestionGuardHandler`.
 */
class BaseIngestionGuard {
  constructor() {
    this._next = null;
  }

  setNext(handler) {
    this._next = handler;
    return handler;
  }

  async _passToNext(context) {
    if (this._next) {
      return this._next.handle(context);
    }
    return { valid: true, context };
  }

  // eslint-disable-next-line no-unused-vars
  async handle(context) {
    throw new Error('BaseIngestionGuard.handle() debe ser implementado por subclases');
  }
}

/**
 * Guarda 1: Verifica propiedad del Nodo RAG (`rag_nodes.creator_id === userId`).
 */
class OwnershipGuard extends BaseIngestionGuard {
  constructor(deps = {}) {
    super();
    this.ragNodeRepository = deps.ragNodeRepository || defaultRagNodeRepository;
  }

  async handle(context) {
    if (!context.skipOwnership && context.ragId && context.userId) {
      await this.ragNodeRepository.verifyOwnership(context.ragId, context.userId);
    }
    return this._passToNext(context);
  }
}

/**
 * Guarda 2: Valida que el host SQL o URL externa no apunte a destinos privados (anti-SSRF).
 */
class SsrfGuard extends BaseIngestionGuard {
  constructor(deps = {}) {
    super();
    this.ssrfProxy = deps.ssrfProxy || defaultSsrfProxy;
    this.ssrfValidator = deps.ssrfValidator || SsrfValidator.defaultInstance;
  }

  _extractHost(connectionString) {
    try {
      const parsed = new URL(connectionString);
      return parsed.hostname;
    } catch {
      const match = String(connectionString || '').match(/@([^:@]+)(?::\d+)?(?:\/|$)/);
      return match ? match[1] : '';
    }
  }

  async handle(context) {
    if (context.sourceType === 'sql_db' && context.connectionString) {
      const host = this._extractHost(context.connectionString);
      if (!host) {
        const err = new Error('No se pudo extraer el host de la cadena de conexión SQL.');
        err.statusCode = 400;
        throw err;
      }
      await this.ssrfValidator.validateHost(host);
    } else if (context.externalUrl) {
      await this.ssrfProxy.validateSafeUrl(context.externalUrl, {
        ragId: context.ragId,
        userId: context.userId,
        metadata: { source: 'IngestionSsrfGuard' },
      });
    }

    return this._passToNext(context);
  }
}

/**
 * Guarda 3 (DT4): Calcula SHA-256 por chunk y filtra los ya existentes en `rag_chunk_hashes`.
 */
class ContentHashDeduplicationGuard extends BaseIngestionGuard {
  constructor(deps = {}) {
    super();
    this.supabase = deps.supabaseClient || defaultSupabase;
    this.crypto = deps.cryptoService || defaultCrypto;
  }

  computeSha256(content) {
    const normalized = String(content ?? '').trim();
    return this.crypto.hashSha256(normalized);
  }

  async handle(context) {
    const rawChunks = Array.isArray(context.rawChunks) ? context.rawChunks : [];
    if (rawChunks.length === 0) {
      context.chunksToIngest = [];
      context.deduplicated = false;
      return this._passToNext(context);
    }

    // 1. Calcular SHA-256 y deduplicar dentro del mismo lote
    const seenInBatch = new Set();
    const hashedChunks = [];

    for (const chunk of rawChunks) {
      const content = String(chunk.content ?? chunk.text ?? '');
      const contentHash =
        chunk.content_hash && String(chunk.content_hash).length === 64
          ? String(chunk.content_hash).toLowerCase()
          : this.computeSha256(content);

      if (seenInBatch.has(contentHash)) {
        continue;
      }
      seenInBatch.add(contentHash);

      const chunkEntity = ChunkRecord.new({
        ...chunk,
        content,
        content_hash: contentHash,
        sha256_hash: contentHash,
      });

      hashedChunks.push(chunkEntity);
    }

    // 2. Consultar hashes existentes en `rag_chunk_hashes` para este `rag_id` vía entidad ChunkRecord
    const hashes = hashedChunks.map((c) => c.content_hash);
    const existingSet = new Set();

    if (hashes.length > 0 && context.ragId) {
      const existingHashes = await ChunkRecord.findExistingHashes(context.ragId, hashes, {
        supabase: this.supabase,
      });
      for (const h of existingHashes) {
        existingSet.add(h);
      }
    }

    const newChunks = hashedChunks.filter((c) => !existingSet.has(c.content_hash));

    context.allHashedChunks = hashedChunks;
    context.chunksToIngest = newChunks;
    context.deduplicatedCount = rawChunks.length - newChunks.length;
    context.deduplicated = newChunks.length === 0;

    return this._passToNext(context);
  }
}

/**
 * Guarda 4 (DT6): Valida la dimensionalidad de vectores precalculados (Edge AI)
 * contra `rag_configs.embedding_dimension` (o `rag_nodes.dimensions`).
 * Lanza `400 DimensionMismatchError` ante cualquier discrepancia.
 */
class VectorDimensionGuard extends BaseIngestionGuard {
  constructor(deps = {}) {
    super();
    this.supabase = deps.supabaseClient || defaultSupabase;
  }

  async _resolveExpectedDimension(context) {
    if (Number.isInteger(context.expectedDimension) && context.expectedDimension > 0) {
      return context.expectedDimension;
    }

    if (context.ragConfig && Number.isInteger(Number(context.ragConfig.embedding_dimension)) && Number(context.ragConfig.embedding_dimension) > 0) {
      return Number(context.ragConfig.embedding_dimension);
    }

    if (context.ragId) {
      const { data: cfg } = await this.supabase
        .from('rag_configs')
        .select('embedding_dimension')
        .eq('rag_id', context.ragId)
        .maybeSingle();

      if (cfg && Number.isInteger(Number(cfg.embedding_dimension)) && Number(cfg.embedding_dimension) > 0) {
        return Number(cfg.embedding_dimension);
      }

      const { data: node } = await this.supabase
        .from('rag_nodes')
        .select('dimensions')
        .eq('id', context.ragId)
        .maybeSingle();

      if (node && Number.isInteger(Number(node.dimensions)) && Number(node.dimensions) > 0) {
        return Number(node.dimensions);
      }
    }

    return null;
  }

  async handle(context) {
    const chunks = Array.isArray(context.chunksToIngest)
      ? context.chunksToIngest
      : Array.isArray(context.rawChunks)
        ? context.rawChunks
        : [];

    if (context.sourceType !== 'edge_ai' || chunks.length === 0) {
      return this._passToNext(context);
    }

    const expectedDim = await this._resolveExpectedDimension(context);

    for (let i = 0; i < chunks.length; i++) {
      const chunk = chunks[i];
      const vec = chunk.embedding || chunk.vector;
      if (!Array.isArray(vec) || vec.length === 0) {
        const err = new Error(
          `Vector de embedding inválido o vacío en el chunk "${chunk.chunkId || chunk.content || i}".`
        );
        err.statusCode = 400;
        throw err;
      }

      if (expectedDim !== null && vec.length !== expectedDim) {
        throw new DimensionMismatchError(vec.length, expectedDim, chunk.chunkId || `#${i}`);
      }
    }

    if (chunks.length > 0 && Array.isArray(chunks[0].embedding)) {
      context.detectedEmbeddingDimension = chunks[0].embedding.length;
    }

    return this._passToNext(context);
  }
}

/**
 * Construye la cadena completa de guardas de ingesta:
 * `OwnershipGuard → SsrfGuard → ContentHashDeduplicationGuard → VectorDimensionGuard`.
 */
const createIngestionGuardChain = (deps = {}) => {
  const ownership = new OwnershipGuard(deps);
  const ssrf = new SsrfGuard(deps);
  const dedup = new ContentHashDeduplicationGuard(deps);
  const dim = new VectorDimensionGuard(deps);

  ownership.setNext(ssrf).setNext(dedup).setNext(dim);
  return ownership;
};

module.exports = {
  DimensionMismatchError,
  BaseIngestionGuard,
  OwnershipGuard,
  SsrfGuard,
  ContentHashDeduplicationGuard,
  VectorDimensionGuard,
  createIngestionGuardChain,
};
