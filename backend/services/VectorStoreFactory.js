/**
 * @file VectorStoreFactory.js
 * @description Unified IVectorStore / IVectorStoreWriter Factory & Adapters
 * for Neo4j and Pinecone (Phase 1 / CU02 / DT1).
 *
 * Open/Closed principle: the factory is the only place that knows about
 * concrete implementations. Services depend on the IVectorStore abstraction
 * instead of scattering `if (dbEngine === 'Pinecone')` conditionals.
 *
 * Preserves backward-compatible `getVectorStore(dbEngine)` alongside the new
 * `VectorStoreFactory.create(dbEngine, config)` factory method.
 */

'use strict';

const crypto = require('crypto');
const Neo4jHelper = require('./Neo4jHelper');
const neo4jVectorStore = require('./vector-stores/Neo4jVectorStore');
const pineconeHelper = require('./vector-stores/PineconeHelper');

const normalizeEngine = (dbEngine) => {
    const key = String(dbEngine || '').trim().toLowerCase();
    if (key === 'neo4j') return 'Neo4j';
    if (key === 'pinecone') return 'Pinecone';
    return null;
};

/**
 * Concrete IVectorStore / IVectorStoreWriter adapter backed by Neo4jHelper.
 */
class Neo4jVectorStoreAdapter {
    /**
     * @param {object} [config={}] - Neo4j credentials ({ uri, user, password, database })
     * @param {object} [deps={}]   - Optional dependency injection for testing
     */
    constructor(config = {}, deps = {}) {
        this.engine = 'Neo4j';
        this.config = config || {};
        this.neo4jHelper = deps.neo4jHelper || Neo4jHelper;
    }

    _resolveCreds(options) {
        return options?.credentials || options?.neo4jConfig || this.config;
    }

    // ── Unified IVectorStore / IVectorStoreWriter contract ──────────────────

    async upsertChunks(ragId, chunks = [], options = {}) {
        const creds = this._resolveCreds(options);
        return this.neo4jHelper.mergeChunksIdempotent(creds, ragId, chunks, options);
    }

    async queryVectors(ragId, embedding, options = {}) {
        const creds = this._resolveCreds(options);
        const topK = options.topK ?? 5;
        const textQuery = options.textQuery ?? '';
        return this.neo4jHelper.retrieveContext(creds, embedding, ragId, topK, textQuery);
    }

    async deleteBySource(ragId, sourceId, options = {}) {
        const creds = this._resolveCreds(options);
        if (!ragId || !sourceId) {
            return { deleted: 0, ragId, sourceId };
        }
        await this.neo4jHelper.runQuery(
            creds,
            `
            MATCH (f:Fuente {rag_id: $ragId})
            WHERE f.source_id = $sourceId OR f.chunk_id = $sourceId
            OPTIONAL MATCH (f)-[:CHUNK_N]->(d:Dato)
            DETACH DELETE d, f
            WITH count(*) AS _
            OPTIONAL MATCH (dr:DatoRAG { source_id: $sourceId, rag_id: $ragId })
            DETACH DELETE dr
            `,
            { ragId, sourceId }
        );
        return { ragId, sourceId, deleted: true };
    }

    async deleteByIds(ragId, ids = [], options = {}) {
        const creds = this._resolveCreds(options);
        if (!Array.isArray(ids) || ids.length === 0) {
            return { deleted: 0, ragId };
        }
        await this.neo4jHelper.deleteDataNodes(creds, ids, ragId);
        return { deleted: ids.length, ragId };
    }

    async healthCheck(options = {}) {
        const creds = this._resolveCreds(options);
        const retries = options.retries ?? 1;
        const delayMs = options.delayMs ?? 1000;
        const ok = await this.neo4jHelper.verifyConnection(creds, retries, delayMs);
        return { ok: Boolean(ok), engine: this.engine };
    }

    // ── Backward-compatible legacy IVectorStore methods ─────────────────────

    async verifyConnection(credentials = this.config) {
        return this.neo4jHelper.verifyConnection(credentials, 5, 5000);
    }

    async retrieveContext(credentials, embedding, ragId, topK, textQuery = '') {
        return this.neo4jHelper.retrieveContext(credentials || this.config, embedding, ragId, topK, textQuery);
    }

    async deleteRagData(credentials, ragId) {
        return this.neo4jHelper.deleteRagSubgraph(credentials || this.config, ragId);
    }

    async countData(credentials, ragId) {
        return this.neo4jHelper.countDataNodes(credentials || this.config, ragId);
    }
}

/**
 * Concrete IVectorStore / IVectorStoreWriter adapter backed by PineconeHelper.
 */
class PineconeVectorStoreAdapter {
    /**
     * @param {object} [config={}] - Pinecone credentials ({ apiKey, indexHost })
     * @param {object} [deps={}]   - Optional dependency injection for testing
     */
    constructor(config = {}, deps = {}) {
        this.engine = 'Pinecone';
        this.config = config || {};
        this.pineconeHelper = deps.pineconeHelper || pineconeHelper;
    }

    _resolveCreds(options) {
        return options?.credentials || this.config;
    }

    // ── Unified IVectorStore / IVectorStoreWriter contract ──────────────────

    async upsertChunks(ragId, chunks = [], options = {}) {
        const creds = this._resolveCreds(options);
        if (!Array.isArray(chunks) || chunks.length === 0) {
            return { upserted: 0, ragId };
        }

        const vectors = chunks.map((ch, idx) => {
            const content = ch.content ?? '';
            const contentHash = ch.content_hash
                || ch.contentHash
                || ch.sha256_hash
                || crypto.createHash('sha256').update(String(content), 'utf8').digest('hex');

            const id = ch.id || ch.chunk_id || ch.chunkId || `${ragId}_${contentHash.slice(0, 16)}_${idx}`;
            const values = ch.embedding || ch.values || [];
            const metadata = {
                ...(ch.metadata || {}),
                content,
                content_hash: contentHash,
                rag_id: ragId,
                source_id: ch.source_id || ch.sourceId || options.sourceId || ch.metadata?.source_id || '',
                // Fase 1.3 (Decisión 3A): escribir `frequency_level: 1` por defecto.
                frequency_level: 1,
            };
            return { id, values, metadata };
        });

        await this.pineconeHelper.upsertVectors(creds, ragId, vectors);
        return { upserted: vectors.length, ragId };
    }

    async queryVectors(ragId, embedding, options = {}) {
        const creds = this._resolveCreds(options);
        const topK = options.topK ?? 5;
        const textQuery = options.textQuery ?? '';
        return this.pineconeHelper.retrieveContext(creds, embedding, ragId, topK, textQuery);
    }

    async deleteBySource(ragId, sourceId, options = {}) {
        const creds = this._resolveCreds(options);
        if (!ragId || !sourceId) {
            return { deleted: 0, ragId, sourceId };
        }
        if (Array.isArray(options.vectorIds) && options.vectorIds.length > 0) {
            await this.pineconeHelper.deleteVectors(creds, ragId, options.vectorIds);
            return { deleted: options.vectorIds.length, ragId, sourceId };
        }
        const index = await this.pineconeHelper.getIndex(creds);
        await index.namespace(ragId).deleteMany({ source_id: { $eq: sourceId } });
        return { deleted: true, ragId, sourceId };
    }

    async deleteByIds(ragId, ids = [], options = {}) {
        const creds = this._resolveCreds(options);
        if (!Array.isArray(ids) || ids.length === 0) {
            return { deleted: 0, ragId };
        }
        await this.pineconeHelper.deleteVectors(creds, ragId, ids);
        return { deleted: ids.length, ragId };
    }

    async healthCheck(options = {}) {
        const creds = this._resolveCreds(options);
        const ok = await this.pineconeHelper.verifyConnection(creds);
        return { ok: Boolean(ok), engine: this.engine };
    }

    // ── Backward-compatible legacy IVectorStore methods ─────────────────────

    async verifyConnection(credentials = this.config) {
        return this.pineconeHelper.verifyConnection(credentials);
    }

    async retrieveContext(credentials, embedding, ragId, topK = 5, textQuery = '') {
        return this.pineconeHelper.retrieveContext(credentials || this.config, embedding, ragId, topK, textQuery);
    }

    async deleteRagData(credentials, ragId) {
        return this.pineconeHelper.deleteRagData(credentials || this.config, ragId);
    }

    async countData(credentials, ragId) {
        return this.pineconeHelper.countData(credentials || this.config, ragId);
    }
}

const LEGACY_STORES = {
    Neo4j: neo4jVectorStore,
    Pinecone: pineconeHelper,
};

class VectorStoreFactory {
    /**
     * Crea una instancia concreta de IVectorStore / IVectorStoreWriter con config ligada.
     *
     * @param {string} dbEngine - 'Neo4j' | 'Pinecone' (case-insensitive)
     * @param {object} [config={}] - Credenciales de conexión
     * @param {object} [deps={}] - Dependencias opcionales (DI para tests)
     * @returns {Neo4jVectorStoreAdapter|PineconeVectorStoreAdapter}
     */
    static create(dbEngine, config = {}, deps = {}) {
        const engine = normalizeEngine(dbEngine);
        if (engine === 'Neo4j') {
            return new Neo4jVectorStoreAdapter(config, deps);
        }
        if (engine === 'Pinecone') {
            return new PineconeVectorStoreAdapter(config, deps);
        }
        throw new Error(`Unsupported database engine: ${dbEngine}`);
    }

    /**
     * Retrocompatibilidad con callers existentes que invocan `getVectorStore(dbEngine)`.
     *
     * @param {string} dbEngine - 'Neo4j' | 'Pinecone'
     * @returns {import('../lib/interfaces/IVectorStore')}
     */
    static getVectorStore(dbEngine) {
        const engine = normalizeEngine(dbEngine);
        const store = engine ? LEGACY_STORES[engine] : null;
        if (!store) {
            throw new Error(`Unsupported database engine: ${dbEngine}`);
        }
        return store;
    }
}

module.exports = {
    VectorStoreFactory,
    Neo4jVectorStoreAdapter,
    PineconeVectorStoreAdapter,
    create: VectorStoreFactory.create,
    getVectorStore: VectorStoreFactory.getVectorStore,
};
