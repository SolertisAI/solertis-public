/**
 * @file IVectorStore.js
 * @interface Unified vector store & writer contract (IVectorStore / IVectorStoreWriter).
 *
 * Every backend implementation (Neo4j, Pinecone, Qdrant, Weaviate, …)
 * must expose the unified methods below. Legacy methods are preserved
 * during Expand-and-Contract so existing services remain unaffected.
 *
 * Unified Methods (Phase 1 / CU02):
 *   upsertChunks(ragId, chunks, options)              → Promise<{ upserted: number, ragId: string }>
 *   queryVectors(ragId, embedding, options)           → Promise<{ contexts: string[], nodeIds: string[], contributors?: object[] }>
 *   deleteBySource(ragId, sourceId, options)          → Promise<{ deleted?: number, ragId: string, sourceId: string }>
 *   deleteByIds(ragId, ids, options)                  → Promise<{ deleted: number, ragId: string }>
 *   healthCheck(options)                              → Promise<{ ok: boolean, engine: string }>
 *
 * Legacy Methods (backward compatibility):
 *   verifyConnection(credentials)                     → Promise<boolean>
 *   retrieveContext(credentials, embedding, ragId, topK, textQuery) → Promise<{contexts, nodeIds}>
 *   deleteRagData(credentials, ragId)                 → Promise<void>
 *   countData(credentials, ragId)                     → Promise<number>
 */

'use strict';

const throwNotImplemented = (methodName) => {
    throw new Error(`IVectorStore.${methodName}() not implemented. Provide a concrete adapter.`);
};

module.exports = {
    // Unified IVectorStore / IVectorStoreWriter contract
    upsertChunks: () => throwNotImplemented('upsertChunks'),
    queryVectors: () => throwNotImplemented('queryVectors'),
    deleteBySource: () => throwNotImplemented('deleteBySource'),
    deleteByIds: () => throwNotImplemented('deleteByIds'),
    healthCheck: () => throwNotImplemented('healthCheck'),

    // Legacy contract (preserved during Expand-and-Contract)
    verifyConnection: () => throwNotImplemented('verifyConnection'),
    retrieveContext: () => throwNotImplemented('retrieveContext'),
    deleteRagData: () => throwNotImplemented('deleteRagData'),
    countData: () => throwNotImplemented('countData'),
};
