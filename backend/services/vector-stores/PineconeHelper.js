/**
 * @file PineconeHelper.js
 * @description Pinecone vector store implementation via official SDK.
 *
 * Implements the IVectorStore contract (verifyConnection, retrieveContext,
 * deleteRagData, countData) plus Pinecone-specific upsertVectors() for
 * the ingestion pipeline.
 *
 * Credentials shape:
 *   { apiKey: string, indexHost: string }  // indexHost = nombre del índice Pinecone (ej. "solertis-e2e-test")
 *
 * Namespace = ragId — each RAG gets its own isolated namespace.
 */

'use strict';

const { Pinecone } = require('@pinecone-database/pinecone');

const BATCH_SIZE = 100; // Pinecone upsert limit per call

class PineconeHelper {
    /**
     * Creates a Pinecone client from user-provided credentials.
     * @param {{ apiKey: string, indexHost: string }} credentials
     */
    getClient(credentials) {
        return new Pinecone({ apiKey: credentials.apiKey });
    }

    /**
     * Parses the index name from a Pinecone host URL or passes through a plain name.
     * Host format: "{indexName}-{id}.svc.{region}.pinecone.io"
     * Example: "solertis-e2e-test-dv9zg0w.svc.aped-4627-b74a.pinecone.io" → "solertis-e2e-test"
     */
    getIndexName(credentials) {
        const host = credentials.indexHost;
        if (!host.includes('.')) return host;
        const match = host.match(/^(.+?)-[a-z0-9]+\.svc\./);
        return match ? match[1] : host;
    }

    async getIndex(credentials) {
        const pc = this.getClient(credentials);
        return pc.index(this.getIndexName(credentials));
    }

    // ── IVectorStore contract ──────────────────────────────────────────────

    /**
     * Verifies connectivity by fetching index stats.
     * @returns {Promise<boolean>}
     */
    async verifyConnection(credentials) {
        const index = await this.getIndex(credentials);
        const stats = await index.describeIndexStats();
        return stats != null;
    }

    /**
     * Vector similarity search within a RAG's namespace.
     *
     * @param {{ apiKey: string, indexHost: string }} credentials
     * @param {number[]} embedding
     * @param {string} ragId - used as namespace
     * @param {number} topK
     * @returns {Promise<{ contexts: string[], nodeIds: string[] }>}
     */
    async retrieveContext(credentials, embedding, ragId, topK = 5, textQuery = '') {
        const index = await this.getIndex(credentials);
        const ns = index.namespace(ragId);

        const results = await ns.query({
            vector: embedding,
            topK,
            includeMetadata: true,
        });

        const matches = results?.matches || [];

        // Post-filter: exclude staging SQL nodes (frequency_level = 0),
        // keep static-file nodes (no frequency_level) and LTM nodes (>= 1)
        const filtered = matches.filter((m) => {
            const fl = m.metadata?.frequency_level;
            return fl === undefined || fl === null || fl >= 1;
        });

        const contexts = filtered.map((m) => m.metadata?.content || '');
        const nodeIds = filtered.map((m) => m.id);
        const contributors = filtered.map((m) => ({
            nodeId: m.id,
            contributorId: m.metadata?.contributor_id || m.metadata?.user_id || null,
            contributorName: m.metadata?.contributor_name || null,
            contributionId: m.metadata?.contribution_id || null,
            sourceId: m.metadata?.source_id || null,
            score: m.score ?? 0,
        }));

        return { contexts, nodeIds, contributors };
    }

    /**
     * Deletes all vectors in a RAG's namespace.
     */
    async deleteRagData(credentials, ragId) {
        const index = await this.getIndex(credentials);
        await index.namespace(ragId).deleteAll();
    }

    /**
     * Counts vectors in a RAG's namespace.
     * @returns {Promise<number>}
     */
    async countData(credentials, ragId) {
        const index = await this.getIndex(credentials);
        const stats = await index.describeIndexStats();
        return stats.namespaces?.[ragId]?.recordCount ?? stats.namespaces?.[ragId]?.vectorCount ?? 0;
    }

    // ── Pinecone-specific (outside IVectorStore) ───────────────────────────

    /**
     * Upserts chunk vectors into a RAG namespace.
     * Batches automatically (max 100 per call).
     *
     * @param {{ apiKey: string, indexHost: string }} credentials
     * @param {string} namespace - ragId
     * @param {Array<{ id: string, values: number[], metadata: object }>} vectors
     */
    async upsertVectors(credentials, namespace, vectors) {
        const index = await this.getIndex(credentials);

        for (let i = 0; i < vectors.length; i += BATCH_SIZE) {
            const batch = vectors.slice(i, i + BATCH_SIZE);
            await index.namespace(namespace).upsert({ records: batch });
        }
    }

    /**
     * Recupera vectores por ID de un namespace en Pinecone.
     * @param {{ apiKey: string, indexHost: string }} credentials
     * @param {string} namespace - ragId
     * @param {string[]} ids - IDs de vectores a recuperar
     */
    async fetchVectors(credentials, namespace, ids) {
        const index = await this.getIndex(credentials);
        return await index.namespace(namespace).fetch(ids);
    }

    /**
     * Actualiza los metadatos de un vector en Pinecone.
     * @param {{ apiKey: string, indexHost: string }} credentials
     * @param {string} namespace - ragId
     * @param {string} id - ID del vector
     * @param {object} metadata - Metadatos a actualizar
     */
    async updateVectorMetadata(credentials, namespace, id, metadata) {
        const index = await this.getIndex(credentials);
        await index.namespace(namespace).update({ id, setMetadata: metadata });
    }

    /**
     * Lista todos los IDs de vectores en un namespace de Pinecone usando la API paginada del SDK (Fix G1).
     * @param {{ apiKey: string, indexHost: string }} credentials
     * @param {string} namespace - ragId
     * @returns {Promise<string[]>}
     */
    async listVectorIds(credentials, namespace) {
        const index = await this.getIndex(credentials);
        const ns = index.namespace(namespace);
        const ids = [];
        let paginationToken;
        do {
            const response = await ns.listPaginated(paginationToken ? { paginationToken } : {});
            ids.push(...(response?.vectors?.map(v => v.id) || []));
            paginationToken = response?.pagination?.next;
        } while (paginationToken);
        return ids;
    }

    /**
     * Elimina vectores por ID en un namespace en Pinecone.
     * @param {{ apiKey: string, indexHost: string }} credentials
     * @param {string} namespace - ragId
     * @param {string[]} ids - IDs de vectores a eliminar
     */
    async deleteVectors(credentials, namespace, ids) {
        const index = await this.getIndex(credentials);
        const ns = index.namespace(namespace);
        // Fase 1.3: partir en lotes de máx. 1,000 IDs (límite de Pinecone Serverless).
        const allIds = Array.isArray(ids) ? ids.filter(Boolean) : [];
        for (let i = 0; i < allIds.length; i += 1000) {
            await ns.deleteMany(allIds.slice(i, i + 1000));
        }
    }
}

module.exports = new PineconeHelper();
