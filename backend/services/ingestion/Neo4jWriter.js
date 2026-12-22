'use strict';

/**
 * @file ingestion/Neo4jWriter.js
 * @description Inserción de datos ingestados y conceptos en Neo4j en lote.
 *
 * Utiliza Neo4jHelper.bulkInsertKnowledge para ejecutar UNWIND en el grafo.
 * Posteriormente, llama a ConceptMergeService.runSemanticMerge para la deduplicación
 * de conceptos.
 */

const supabase = require('../../lib/supabase');
const Neo4jHelper = require('../Neo4jHelper');

/**
 * Inserta chunks, conceptos y relaciones en el grafo Neo4j del RAG.
 * Llama automáticamente a ConceptMergeService para fusionar conceptos semánticos.
 *
 * @param {object} neo4jConfig - { uri, user, password, database }
 * @param {object} payload - { source: { sourceId, name, description }, chunks: [] }
 * @param {string} ragId
 * @returns {Promise<void>}
 */
const writeToNeo4j = async (neo4jConfig, payload, ragId) => {
    // Inserción en lote UNWIND
    await Neo4jHelper.bulkInsertKnowledge(neo4jConfig, payload, ragId);

    // Fusión semántica automática pos-ingesta
    try {
        const ConceptMergeService = require('../ConceptMergeService');
        
        const { data: configRow } = await supabase
            .from('rag_configs')
            .select('advanced')
            .eq('rag_id', ragId)
            .single();

        const threshold = configRow?.advanced?.semantic_merge_threshold || 0.85;
        console.log(`[Neo4jWriter] Iniciando fusión semántica pos-ingesta con threshold ${threshold}...`);
        await ConceptMergeService.runSemanticMerge(ragId, threshold);
    } catch (mergeErr) {
        console.error('[Neo4jWriter] Error durante la fusión semántica pos-ingesta:', mergeErr.message);
    }
};

module.exports = {
    writeToNeo4j
};
