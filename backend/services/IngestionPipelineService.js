'use strict';

/**
 * @file IngestionPipelineService.js
 * @description Orquestador del Pipeline de Ingesta con ARoG.
 *
 * ⚠️  NOTA ARQUITECTÓNICA (Fase 5 — Decomposición de Monolitos):
 * Este archivo se ha descompuesto en sub-módulos bajo `ingestion/` (SRP):
 *   - ingestion/Chunker.js     → Segmentación de texto.
 *   - ingestion/Embedder.js    → Generación de embeddings provider-aware.
 *   - ingestion/Extractor.js   → Extracción de entidades y relaciones (ARoG).
 *   - ingestion/Neo4jWriter.js → Escritura en Neo4j y fusión semántica pos-ingesta.
 *
 * Mantiene la API original y re-exporta los helpers necesarios para compatibilidad de tests.
 */

const supabase = require('../lib/supabase');

// Importaciones de sub-servicios de ingesta
const { chunkText, DEFAULT_CHUNK_SIZE, DEFAULT_CHUNK_OVERLAP } = require('./ingestion/Chunker');
const { embedText, resolveEmbeddingConfig } = require('./ingestion/Embedder');
const { resolveIngestionConfig, extractWithARoG } = require('./ingestion/Extractor');
const { writeToNeo4j } = require('./ingestion/Neo4jWriter');
const { writeToPinecone } = require('./ingestion/PineconeWriter');
const { UnifiedIngestionPipeline } = require('./ingestion/UnifiedIngestionPipeline');
const { DimensionMismatchError, VectorDimensionGuard } = require('./ingestion/IngestionGuardChain');

const { limitConcurrency } = require('../utils/concurrency');
const CONCURRENT_BATCH_SIZE = 20;

// Helper para re-mapear MIDs sin duplicar código
const _remapMids = (mapping, globalMapping, midCounter) => {
    const midMap = {};
    let currentMidCounter = midCounter;
    if (mapping) {
        for (const [mid, realName] of Object.entries(mapping)) {
            if (!Object.values(globalMapping).includes(realName)) {
                currentMidCounter++;
                const newMid = `m.qb_${String(currentMidCounter).padStart(3, '0')}`;
                midMap[mid] = newMid;
                globalMapping[newMid] = realName;
            } else {
                const existingMid = Object.keys(globalMapping).find(k => globalMapping[k] === realName);
                midMap[mid] = existingMid;
            }
        }
    }
    return { midMap, midCounter: currentMidCounter };
};

// ── MID Mapping persistence ──────────────────────────────────────────────────

/**
 * Carga el MID mapping desde rag_configs en Supabase.
 * @param {string} ragId
 * @returns {Promise<object>}
 */
const loadMidMapping = async (ragId) => {
    try {
        const { data, error } = await supabase
            .from('rag_configs')
            .select('mid_mapping')
            .eq('rag_id', ragId)
            .single();
        if (error || !data) return {};
        return data.mid_mapping || {};
    } catch {
        return {};
    }
};

/**
 * Persiste el MID mapping en rag_configs en Supabase.
 * @param {string} ragId
 * @param {object} mapping
 */
const saveMidMapping = async (ragId, mapping) => {
    try {
        await supabase
            .from('rag_configs')
            .update({ mid_mapping: mapping })
            .eq('rag_id', ragId);
    } catch (err) {
        console.warn(`[IngestionPipeline] Error guardando mid_mapping en Supabase:`, err.message);
    }
};

// ── Main Pipeline ────────────────────────────────────────────────────────────

/**
 * Ejecuta el pipeline de ingesta para un archivo fuente.
 *
 * @param {object} config
 * @param {object} [opts]
 * @returns {Promise<object>}
 */
const ingestFile = async (config, opts = {}) => {
    const {
        ragId,
        sourceId,
        sourceName,
        sourceDesc,
        filePath: srcPath,
        concepts,
        neo4jConfig
    } = config;

    const chunkSize = opts.chunkSize || DEFAULT_CHUNK_SIZE;
    const chunkOverlap = opts.chunkOverlap || DEFAULT_CHUNK_OVERLAP;

    const ingConfig = await resolveIngestionConfig(ragId);

    // SEC-01 Fix: Nunca resolver ni leer rutas locales del sistema de archivos del servidor
    // a partir de `url`/`filePath` provistos por el usuario (previene LFI sobre backend/.env).
    // El texto de PDFs, Markdown y TXT es extraído en el cliente (pdfjs-dist / File.text) y recibido en `config.content`.
    let rawText = '';

    if (config.content && typeof config.content === 'string' && config.content.trim().length > 0) {
        rawText = config.content;
        console.log(`[IngestionPipeline] Ingeriendo contenido directo (${rawText.length} chars) para fuente: ${sourceName}`);
    } else {
        rawText = `${sourceName}\n${sourceDesc}`.trim();
        if (!rawText) rawText = 'Contenido de fuente estática procesado exitosamente.';
        console.log(`[IngestionPipeline] Usando metadatos como texto base para ingesta: ${sourceName}`);
    }

    const chunks = chunkText(rawText, chunkSize, chunkOverlap);
    console.log(`[IngestionPipeline] ${chunks.length} chunks generados.`);

    // Resolver embedding config UNA SOLA VEZ antes del loop de chunks
    const embeddingConfig = await resolveEmbeddingConfig(ragId);

    const existingMapping = await loadMidMapping(ragId);
    let midCounter = Object.keys(existingMapping).length;
    let globalMapping = { ...existingMapping };

    // Conceptos clave provistos por el usuario
    const userKeyConcepts = concepts ? concepts.split(',').map(c => c.trim()).filter(Boolean) : [];
    for (const kcName of userKeyConcepts) {
        const existingMid = Object.keys(globalMapping).find(k => globalMapping[k].toLowerCase() === kcName.toLowerCase());
        if (!existingMid) {
            midCounter++;
            const newMid = `m.qb_${String(midCounter).padStart(3, '0')}`;
            globalMapping[newMid] = kcName;
        }
    }

    const neo4jChunks = [];

    const processChunk = async (chunkTextContent, chunkIndex) => {
        console.log(`[IngestionPipeline] Procesando chunk ${chunkIndex + 1}/${chunks.length}...`);

        const extraction = await extractWithARoG(chunkTextContent, chunkIndex, ingConfig);

        if (extraction.mapping) {
            const { midMap, midCounter: updatedCounter } = _remapMids(extraction.mapping, globalMapping, midCounter);
            midCounter = updatedCounter;

            const remappedEntities = (extraction.entities || []).map(e => ({
                name: String(e.name || e.mid || 'unknown'),
                type: String(e.type || 'Concepto'),
                mid: String(midMap[e.mid] || e.mid || `m.auto_${Math.random().toString(36).slice(2, 8)}`)
            }));

            for (const kcName of userKeyConcepts) {
                const mid = Object.keys(globalMapping).find(k => globalMapping[k].toLowerCase() === kcName.toLowerCase());
                if (mid && !remappedEntities.some(e => e.mid === mid)) {
                    remappedEntities.push({ name: kcName, type: 'ConceptoClave', mid });
                }
            }

            const remappedRelations = (extraction.relations || []).map(r => ({
                sourceMid: String(midMap[r.sourceMid] || r.sourceMid || ''),
                type: String(r.type || 'RELACIONADO_CON'),
                targetMid: String(midMap[r.targetMid] || r.targetMid || '')
            })).filter(r => r.sourceMid && r.targetMid);

            const embedding = await embedText(ragId, chunkTextContent, embeddingConfig);

            return {
                chunkId: `${sourceId}_chunk_${chunkIndex}`,
                content: chunkTextContent,
                embedding,
                voi: 0.5 + (remappedEntities.length * 0.05),
                concepts: remappedEntities.map(e => ({ name: e.name, type: e.type || 'Concepto', mid: e.mid })),
                relations: remappedRelations
            };
        } else {
            const embedding = await embedText(ragId, chunkTextContent, embeddingConfig);
            const chunkConcepts = [];
            for (const kcName of userKeyConcepts) {
                const mid = Object.keys(globalMapping).find(k => globalMapping[k].toLowerCase() === kcName.toLowerCase());
                if (mid) {
                    chunkConcepts.push({ name: kcName, type: 'ConceptoClave', mid });
                }
            }

            return {
                chunkId: `${sourceId}_chunk_${chunkIndex}`,
                content: chunkTextContent,
                embedding,
                voi: 0.3,
                concepts: chunkConcepts,
                relations: []
            };
        }
    };

    const chunkResults = await limitConcurrency(
        chunks.map((item, idx) => () => processChunk(item, idx)),
        CONCURRENT_BATCH_SIZE
    );
    for (const result of chunkResults) {
        if (result && !result.error) {
            neo4jChunks.push(result);
        } else if (result && result.error) {
            throw new Error(result.error);
        }
    }

    // Embeddings de conceptos únicos deduplicados
    const uniqueConcepts = {};
    for (const chunk of neo4jChunks) {
        for (const c of (chunk.concepts || [])) {
            uniqueConcepts[c.name] = c;
        }
    }
    const uniqueConceptNames = Object.keys(uniqueConcepts);
    if (uniqueConceptNames.length > 0) {
        console.log(`[IngestionPipeline] Generando embeddings para ${uniqueConceptNames.length} conceptos únicos...`);
        const conceptEmbeddings = await limitConcurrency(
            uniqueConceptNames.map(cName => async () => {
                try {
                    return await embedText(ragId, cName, embeddingConfig);
                } catch (err) {
                    console.warn(`[IngestionPipeline] Error embebiendo concepto "${cName}":`, err.message);
                    return Array(384).fill(0);
                }
            }),
            50
        );
        uniqueConceptNames.forEach((name, idx) => {
            uniqueConcepts[name].embedding = conceptEmbeddings[idx];
        });
        for (const chunk of neo4jChunks) {
            for (const c of (chunk.concepts || [])) {
                c.embedding = uniqueConcepts[c.name]?.embedding || [];
            }
        }
    }

    await saveMidMapping(ragId, globalMapping);

    const mappingPath = `rag_configs.mid_mapping (Supabase)`;

    // Escribir en el vector store (Neo4j o Pinecone)
    try {
        const dbEngine = config.dbEngine || 'Neo4j';
        if (dbEngine === 'Pinecone') {
            await writeToPinecone(config.pineconeCreds, {
                source: { sourceId, name: sourceName, description: sourceDesc },
                chunks: neo4jChunks
            }, ragId);
        } else {
            await writeToNeo4j(neo4jConfig, {
                source: { sourceId, name: sourceName, description: sourceDesc },
                chunks: neo4jChunks
            }, ragId);
        }
    } catch (vectorErr) {
        console.warn(`[IngestionPipeline] Advertencia: Error escribiendo en ${config.dbEngine || 'Neo4j'} (se continua la ingesta de la fuente):`, vectorErr.message);
    }

    const nodesCreated = neo4jChunks.length + Object.keys(globalMapping).length;

    return {
        nodesCreated,
        midMappingPath: mappingPath,
        chunksProcessed: neo4jChunks.length,
        entitiesExtracted: Object.keys(globalMapping).length
    };
};

/**
 * Ingiere una contribución RLHF enmascarando entidades.
 */
const ingestContribution = async (config) => {
    const {
        ragId,
        contributorId,
        contributorName,
        contributionId,
        content,
        neo4jConfig,
        dbEngine = 'Neo4j',
        pineconeCreds
    } = config;

    console.log(`[IngestionPipeline] Ingeriendo contribución de ${contributorName} (${dbEngine})...`);

    const ingConfig = await resolveIngestionConfig(ragId);
    const extraction = await extractWithARoG(content, 0, ingConfig);

    const existingMapping = await loadMidMapping(ragId);
    let midCounter = Object.keys(existingMapping).length;
    const globalMapping = { ...existingMapping };

    const { midMap, midCounter: updatedCounter } = _remapMids(extraction.mapping, globalMapping, midCounter);
    midCounter = updatedCounter;

    await saveMidMapping(ragId, globalMapping);

    const embedding = await embedText(ragId, content);
    const sourceId = `contrib_${contributorId}_${Date.now()}`;
    const safeConcepts = (extraction.entities || []).map(e => ({
        name: String(e.name || e.mid || 'unknown'),
        type: String(e.type || 'Concepto'),
        mid: String(midMap[e.mid] || e.mid || `m.auto_${Math.random().toString(36).slice(2, 8)}`)
    }));
    const safeRelations = (extraction.relations || []).map(r => ({
        sourceMid: String(midMap[r.sourceMid] || r.sourceMid || ''),
        type: String(r.type || 'RELACIONADO_CON'),
        targetMid: String(midMap[r.targetMid] || r.targetMid || '')
    })).filter(r => r.sourceMid && r.targetMid);

    const payload = {
        source: {
            sourceId,
            name: `Contribución: ${contributorName}`,
            description: `Contribución RLHF de ${contributorName} (${contributorId})`,
            contributorId,
            contributorName,
            contributionId: contributionId || null,
        },
        chunks: [{
            chunkId: `${sourceId}_chunk_0`,
            content,
            embedding,
            voi: 0.8,
            concepts: safeConcepts,
            relations: safeRelations,
            contributorId,
            contributorName,
            contributionId: contributionId || null,
        }]
    };

    if (dbEngine === 'Pinecone') {
        await writeToPinecone(pineconeCreds, payload, ragId);
    } else {
        await writeToNeo4j(neo4jConfig, payload, ragId);
    }

    return {
        sourceId,
        nodesCreated: 1 + Object.keys(extraction.mapping || {}).length,
        midMappingUpdated: Object.keys(globalMapping).length
    };
};

/**
 * Ingiere chunks pre-vectorizados provenientes de Edge AI en el cliente.
 *
 * Orden de escritura (plan §3.7.3): el upsert de `data_sources` ocurre ANTES de
 * escribir al store, y el `source_id` del nodo/vector es `data_sources.id` (PK),
 * NO el valor enviado por el cliente. Si el write al store falla, se compensa
 * marcando `data_sources.status = 'failed'` para no dejar una fila `completed`
 * apuntando a nada.
 *
 * El engine se resuelve con el criterio canónico de `getRagNeo4jConfig`
 * (presencia de credenciales en rag_configs, no `rag_nodes.db_engine`), y el
 * `neo4jConfig` usa `uri:` con `database` derivada del URI (plan §3.7.2).
 *
 * @param {string} ragId
 * @param {string} userId
 * @param {object} payload - { sourceId, fileName, chunks: [{ content, embedding, concepts }] }
 * @returns {Promise<{ chunksProcessed: number, nodesCreated: number, sourceId: string }>}
 */
const ingestEdgeChunks = async (ragId, userId, payload) => {
    const { sourceId = `edge_src_${Date.now()}`, fileName = 'edge_ingest.txt', chunks } = payload;

    if (!Array.isArray(chunks) || chunks.length === 0) {
        throw new Error('No se proporcionaron chunks para la ingesta Edge AI.');
    }

    const invalidChunk = chunks.find(c => !Array.isArray(c.embedding || c.vector) || (c.embedding || c.vector).length === 0);
    if (invalidChunk) {
        throw new Error(`Vector de embedding inválido o vacío en el chunk "${invalidChunk.chunkId || invalidChunk.content || 'unknown'}".`);
    }

    // Validación de dimensionalidad Edge AI (DT6)
    const dimGuard = new VectorDimensionGuard();
    await dimGuard.handle({
        ragId,
        sourceType: 'edge_ai',
        chunksToIngest: chunks.map((c, idx) => ({
            chunkId: c.chunkId || `chunk_${idx}`,
            content: c.content || c.text || '',
            embedding: c.embedding || c.vector || [],
        })),
    });

    // ── Paso 1: upsert de data_sources ANTES de escribir al store ──────────────
    // El source_id del nodo pasa a ser data_sources.id (PK) para que deleteSource
    // (que matchea por data_sources.id) alcance también las fuentes Edge.
    let dataSourceId;
    try {
        const { data: existingSource } = await supabase
            .from('data_sources')
            .select('id')
            .eq('rag_id', ragId)
            .eq('source_id', sourceId)
            .maybeSingle();

        if (existingSource) {
            dataSourceId = existingSource.id;
            await supabase.from('data_sources').update({
                name: fileName,
                status: 'completed',
                updated_at: new Date().toISOString(),
            }).eq('id', existingSource.id);
        } else {
            const { data: inserted, error: insertError } = await supabase.from('data_sources').insert({
                rag_id: ragId,
                type: 'static_file',
                source_id: sourceId,
                name: fileName,
                description: `Edge AI Ingest: ${fileName}`,
                status: 'completed',
            }).select('id').single();
            if (insertError) throw insertError;
            dataSourceId = inserted.id;
        }

        await supabase
            .from('rag_nodes')
            .update({ updated_at: new Date().toISOString() })
            .eq('id', ragId);
    } catch (dbErr) {
        // Sin data_sources.id no hay forma de rastrear/borrar la fuente después:
        // propagar el error en lugar de escribir un subgrafo huérfano.
        console.warn(`[IngestionPipelineService] No se pudo upsertar data_sources para ingesta Edge: ${dbErr.message}`);
        throw dbErr;
    }

    // ── Paso 2: escribir al store usando data_sources.id como source_id ────────
    const formattedChunks = chunks.map((c, idx) => ({
        chunkId: `${dataSourceId}_chunk_${idx}`,
        content: c.content || c.text || '',
        embedding: c.embedding || c.vector || [],
        concepts: c.concepts || [],
        relations: c.relations || [],
    }));

    // Engine canónico: presencia de credenciales en rag_configs (plan §3.7.2)
    const { getRagNeo4jConfig } = require('./RagCrudService');
    const dbConfig = await getRagNeo4jConfig(ragId);

    try {
        if (dbConfig.dbEngine === 'Pinecone') {
            await writeToPinecone(dbConfig.pineconeCreds, {
                source: { sourceId: dataSourceId, name: fileName, description: `Edge AI Ingest: ${fileName}` },
                chunks: formattedChunks,
            }, ragId);
        } else {
            await writeToNeo4j(dbConfig.neo4jConfig, {
                source: { sourceId: dataSourceId, name: fileName, description: `Edge AI Ingest: ${fileName}` },
                chunks: formattedChunks,
            }, ragId);
        }
    } catch (writeErr) {
        // ── Compensación: no dejar una fila data_sources "completed" huérfana ──
        try {
            await supabase.from('data_sources').update({
                status: 'failed',
                updated_at: new Date().toISOString(),
            }).eq('id', dataSourceId);
        } catch (compErr) {
            console.warn(`[IngestionPipelineService] No se pudo marcar data_sources ${dataSourceId} como failed: ${compErr.message}`);
        }
        throw writeErr;
    }

    return {
        chunksProcessed: formattedChunks.length,
        nodesCreated: formattedChunks.length,
        sourceId: dataSourceId,
    };
};

module.exports = {
    ingestFile,
    ingestContribution,
    ingestEdgeChunks,
    chunkText,
    loadMidMapping,
    saveMidMapping,
    UnifiedIngestionPipeline,
    DimensionMismatchError,
};
