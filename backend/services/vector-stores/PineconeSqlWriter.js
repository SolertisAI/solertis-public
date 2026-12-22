/**
 * @file PineconeSqlWriter.js
 * @description Adaptador Pinecone (fase 2) para ingesta de registros SQL.
 *
 * Serializa registros SQL a documentos de texto, genera embeddings y
 * los guarda en el namespace correspondiente al RAG.
 *
 * Los metadatos incluyen is_sql=true, frequency_level=0 (Staging) y
 * el nombre de la tabla origen.
 */

'use strict';

const pineconeHelper = require('./PineconeHelper');

const BATCH_SIZE = 100; // Pinecone upsert limit

/**
 * Inserta registros SQL en Pinecone como vectores en Staging.
 *
 * @param {object} credentials - { apiKey, indexHost }
 * @param {string} ragId - Usado como namespace.
 * @param {Array<{ chunkId: string, content: string, tableName: string, rowData: object, embedding: number[] }>} records
 * @returns {Promise<{ vectorsUpserted: number, vectorIds: string[] }>}
 */
const insertSqlRecords = async (credentials, ragId, records) => {
    if (!records || records.length === 0) {
        return { vectorsUpserted: 0, vectorIds: [] };
    }

    const vectors = records.map(r => ({
        id: r.chunkId,
        values: r.embedding,
        metadata: {
            content: r.content,
            source_table: r.tableName,
            is_sql: true,
            frequency_level: 0,
            rag_id: ragId,
            row_data: JSON.stringify(r.rowData),
        },
    }));

    for (let i = 0; i < vectors.length; i += BATCH_SIZE) {
        const batch = vectors.slice(i, i + BATCH_SIZE);
        await pineconeHelper.upsertVectors(credentials, ragId, batch);
    }

    console.log(`[PineconeSqlWriter] ${vectors.length} vectores SQL insertados en staging para RAG ${ragId}`);
    return { vectorsUpserted: vectors.length, vectorIds: vectors.map(v => v.id) };
};

module.exports = { insertSqlRecords };