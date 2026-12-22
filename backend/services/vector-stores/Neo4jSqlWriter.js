/**
 * @file Neo4jSqlWriter.js
 * @description Adaptador Neo4j para ingesta de registros SQL.
 *
 * Usa UNWIND para insertar masivamente registros SQL como nodos de grafo
 * con metadatos is_sql=true, frequency_level=0 (Staging).
 *
 * Los nodos SQL se crean con label :Dato para integrarse en el pipeline
 * de recuperación existente, pero con frecuency_level=0 para aislamiento
 * hasta que la consolidación los promueva a frequency_level=1 (LTM).
 */

'use strict';

const Neo4jHelper = require('../Neo4jHelper');

const BATCH_SIZE = 50;

/**
 * Inserta registros SQL masivamente en Neo4j como nodos :Dato en Staging.
 *
 * @param {object} neo4jConfig - { uri, user, password, database }
 * @param {string} ragId - ID del RAG destino.
 * @param {string} sourceName - Nombre de la fuente SQL (para el nodo :Fuente).
 * @param {Array<{ chunkId: string, content: string, tableName: string, rowData: object, embedding: number[] }>} records
 * @param {string} [sourceId] - ID de la fuente de datos (Supabase data_sources.id).
 * @returns {Promise<{ nodesCreated: number, sourceId: string }>}
 */
const insertSqlRecords = async (neo4jConfig, ragId, sourceName, records, sourceId) => {
    if (!records || records.length === 0) {
        return { nodesCreated: 0, sourceId: null };
    }

    const deterministicSourceId = sourceId || `sql_src_${ragId}`;
    const { driver, session } = Neo4jHelper.createConnection(neo4jConfig);
    try {
        await session.run(`
            MERGE (f:Fuente {source_id: $deterministicSourceId, rag_id: $ragId})
            SET f.source_name = $sourceName,
                f.is_sql = true,
                f.frequency_level = 1,
                f.updated_at = datetime()
        `, { deterministicSourceId, ragId, sourceName });

        // 1b. Si se re-ingesta la misma fuente, desvincular o limpiar nodos viejos conectados a esta Fuente
        await session.run(`
            MATCH (f:Fuente {source_id: $deterministicSourceId, rag_id: $ragId})-[r:CHUNK_N]->(d:Dato)
            DETACH DELETE d
        `, { deterministicSourceId, ragId });

        const firstRecWithEmb = records.find(r => Array.isArray(r?.embedding) && r.embedding.length > 0);
        const datoDims = Neo4jHelper.sanitizeVectorDim(firstRecWithEmb?.embedding?.length || 768);
        const datoLabels = datoDims ? `Dato:${Neo4jHelper.getDatoDimLabel(datoDims)}` : 'Dato';

        // 2. Insertar nodos :Dato (con etiqueta dimensional :Dato_<dim>) en lotes con UNWIND
        let nodesCreated = 0;
        for (let i = 0; i < records.length; i += BATCH_SIZE) {
            const batch = records.slice(i, i + BATCH_SIZE);
            const batchData = batch.map((r, idx) => ({
                chunkId: r.chunkId,
                content: r.content,
                tableName: r.tableName,
                rowData: JSON.stringify(r.rowData),
                embedding: r.embedding,
                order: i + idx,
                concepts: r.concepts || [],
            }));

            await session.run(`
                UNWIND $batch AS item
                CREATE (d:${datoLabels} {
                    chunk_id: item.chunkId,
                    rag_id: $ragId,
                    content: item.content,
                    embedding: item.embedding,
                    source_table: item.tableName,
                    row_data: item.rowData,
                    is_sql: true,
                    frequency_level: 0,
                    stability_score: 0.0,
                    created_at: datetime()
                })
                WITH d, item
                MATCH (f:Fuente {source_id: $deterministicSourceId, rag_id: $ragId})
                CREATE (f)-[:CHUNK_N {order: item.order}]->(d)
                
                WITH d, item
                UNWIND item.concepts AS cItem
                MERGE (c:Concepto {name: cItem.mid, rag_id: $ragId})
                ON CREATE SET c.display_name = cItem.name,
                              c.type = cItem.type,
                              c.abstract = true
                MERGE (d)-[:REFIERE_A]->(c)
                MERGE (d)-[:MENCIONA]->(c)
                MERGE (c)-[:RELACIONADO_CON]->(d)
            `, { batch: batchData, ragId, deterministicSourceId });

            nodesCreated += batch.length;
        }

        // 3. Asegurar que el vector index aislado por dimensión existe (DT1)
        await Neo4jHelper.ensureVectorIndexes(session, { datoDims });

        console.log(`[Neo4jSqlWriter] ${nodesCreated} nodos SQL insertados en staging para RAG ${ragId}`);
        return { nodesCreated, sourceId };
    } finally {
        await session.close();
    }
};

module.exports = { insertSqlRecords };