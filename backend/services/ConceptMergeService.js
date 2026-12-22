/**
 * @file ConceptMergeService.js
 * @description Servicio de dominio para orquestar la fusión semántica de conceptos (Auto-Merge)
 * en la base de datos de Neo4j utilizando similitud de embeddings, sin depender de APOC.
 */

'use strict';

const { Worker } = require('worker_threads');
const path = require('path');
const supabase = require('../lib/supabase');
const Neo4jHelper = require('./Neo4jHelper');
const { RagExecutionContext } = require('./rag/RagExecutionContext');
const LLMHelper = require('./LLMHelper');
const { decrypt } = require('../lib/crypto');
const modelCrypto = require('../lib/modelCrypto');

const WORKER_PATH = path.join(__dirname, 'ingestion/workers/conceptClusteringWorker.js');
const MAX_CONCEPTS_PER_RUN = 2000;

/**
 * Ejecuta el clustering de conceptos en un worker thread separado.
 * @param {Array<{mid: string, name: string, embedding: number[]}>} concepts
 * @param {number} threshold
 * @returns {Promise<Array<Array<{mid: string, name: string}>>>} Grupos de merge [[canonical, ...duplicados]]
 */
const runClusteringInWorker = (concepts, threshold) => {
    return new Promise((resolve, reject) => {
        const worker = new Worker(WORKER_PATH, {
            workerData: { concepts, threshold }
        });
        worker.on('message', ({ mergeGroups }) => resolve(mergeGroups));
        worker.on('error', reject);
        worker.on('exit', (code) => {
            if (code !== 0) reject(new Error(`[ConceptMerge] Worker thread salió con código ${code}`));
        });
    });
};

class ConceptMergeService {
    /**
     * Ejecuta la fusión semántica de conceptos para un RAG Node específico.
     * 
     * @param {string} ragId ID del RAG Node
     * @param {number} [threshold=0.85] Umbral de similitud coseno para fusionar
     * @returns {Promise<{ conceptsMerged: number, totalClusters: number }>}
     */
    static async runSemanticMerge(ragId, threshold = 0.85) {
        console.log(`[ConceptMerge] Iniciando fusión semántica para RAG ${ragId} (Threshold: ${threshold})...`);

        // 1. Obtener contexto unificado (credenciales multi-tenant + especificación de embeddings)
        const ctx = await RagExecutionContext.load(ragId);
        if (!ctx) {
            throw new Error(`[ConceptMerge] Configuración de RAG no encontrada para: ${ragId}`);
        }

        const neo4jConfig = ctx.storeCredentials;
        const embSpec = ctx.embedding;

        // 2. Obtener todos los conceptos de Neo4j (lectura)
        const readSession = Neo4jHelper.createConnection(neo4jConfig).session;
        let concepts;
        try {
            const result = await readSession.run(`
                MATCH (c:Concepto {rag_id: $ragId})
                RETURN c.name as mid, c.display_name as name, c.embedding as embedding
            `, { ragId });

            concepts = result.records.map(r => ({
                mid: r.get('mid'),
                name: r.get('name'),
                embedding: r.get('embedding')
            }));
        } finally {
            await readSession.close();
        }

        console.log(`[ConceptMerge] Encontrados ${concepts.length} conceptos en Neo4j.`);
        if (concepts.length <= 1) {
            return { conceptsMerged: 0, totalClusters: 0 };
        }

        // Asegurar que todos tengan embeddings (si no, generarlos en lote)
        // ANTES de abrir la sesión de escritura — no retener sockets Bolt durante llamadas LLM.
        const missingEmbList = concepts.filter(c => !c.embedding || c.embedding.length === 0);
        if (missingEmbList.length > 0) {
            console.log(`[ConceptMerge] Generando embeddings faltantes para ${missingEmbList.length} conceptos...`);
            const newlyEmbedded = [];
            for (const c of missingEmbList) {
                try {
                    const vec = await LLMHelper.getEmbedding(c.name, {
                        provider: embSpec.provider,
                        model: embSpec.model,
                        apiKey: embSpec.apiKey,
                        priority: 'cron',
                    });
                    if (Array.isArray(vec) && vec.length > 0) {
                        c.embedding = vec;
                        newlyEmbedded.push(c);
                    }
                } catch (embErr) {
                    console.warn(`[ConceptMerge] No se pudo generar embedding para concept ${c.name} (se omite del clustering):`, embErr.message);
                    c.embedding = null;
                }
            }
            // Escribir únicamente los embeddings generados válidamente (nunca vectores cero)
            if (newlyEmbedded.length > 0) {
                try {
                    const { session: writeSession } = Neo4jHelper.createConnection(neo4jConfig);
                    try {
                        for (const c of newlyEmbedded) {
                            await writeSession.run(`
                                MATCH (c:Concepto {name: $mid, rag_id: $ragId})
                                SET c.embedding = $embedding
                            `, { mid: c.mid, ragId, embedding: c.embedding });
                        }
                    } finally {
                        await writeSession.close();
                    }
                } catch (writeErr) {
                    console.warn(`[ConceptMerge] No se pudieron persistir embeddings faltantes:`, writeErr.message);
                }
            }
            // Excluir del clustering los conceptos sin embedding válido
            concepts = concepts.filter(c => Array.isArray(c.embedding) && c.embedding.length > 0);
            if (concepts.length <= 1) {
                return { conceptsMerged: 0, totalClusters: 0 };
            }
        }

        let conceptsMergedCount = 0;
        let totalClusters = 0;

        // Sesión de escritura para la fase de fusiones (la sesión de lectura ya se cerró)
        const { session: writeSession } = Neo4jHelper.createConnection(neo4jConfig);
        const session = writeSession;

        try {
            // 3. Clustering en worker thread — no bloquea el event loop
            if (concepts.length > MAX_CONCEPTS_PER_RUN) {
                console.warn(`[ConceptMerge] Demasiados conceptos (${concepts.length} > ${MAX_CONCEPTS_PER_RUN}). Procesando solo los primeros ${MAX_CONCEPTS_PER_RUN}.`);
                concepts = concepts.slice(0, MAX_CONCEPTS_PER_RUN);
            }

            // Delegar el O(n²) al worker thread
            const mergeGroups = await runClusteringInWorker(concepts, threshold);

            // Reconstruir clusters como arrays de objetos concepto completos
            // mergeGroups: [[{mid, name}, ...], ...] — cada grupo es [canonical, ...duplicados]
            const conceptMap = new Map(concepts.map(c => [c.mid, c]));
            const clusters = mergeGroups.map(group => {
                // Ordenar por mid lexicográficamente (canonical = menor mid)
                group.sort((a, b) => a.mid.localeCompare(b.mid));
                return group.map(g => conceptMap.get(g.mid)).filter(Boolean);
            });

            totalClusters = clusters.length;
            console.log(`[ConceptMerge] Detectados ${totalClusters} clusters de conceptos similares para fusionar.`);

            // 4. Cargar mid_mapping desde rag_configs (Supabase)
            let midMapping = {};
            try {
                const { data: mappingData } = await supabase
                    .from('rag_configs')
                    .select('mid_mapping')
                    .eq('rag_id', ragId)
                    .single();
                if (mappingData?.mid_mapping) {
                    midMapping = mappingData.mid_mapping;
                }
            } catch (err) {
                console.warn(`[ConceptMerge] Error cargando mid_mapping desde Supabase:`, err.message);
            }

            // 5. Procesar fusiones en Neo4j
            for (const cluster of clusters) {
                // Seleccionar canonical como el MID lexicográficamente menor (para mantener consistencia histórica)
                cluster.sort((a, b) => a.mid.localeCompare(b.mid));
                const canonical = cluster[0];
                const duplicates = cluster.slice(1);

                console.log(`[ConceptMerge] Fusionando en canonical [${canonical.mid}] "${canonical.name}" los duplicados:`, duplicates.map(d => `[${d.mid}] "${d.name}"`).join(', '));

                for (const dup of duplicates) {
                    // a. Redirigir relaciones :REFIERE_A de nodos :Dato al canonical
                    //    (el lado :Dato scoped por rag_id — plan §3.3, R4)
                    await session.run(`
                        MATCH (d:Dato {rag_id: $ragId})-[r:REFIERE_A]->(dup:Concepto {name: $dupMid, rag_id: $ragId})
                        MATCH (can:Concepto {name: $canMid, rag_id: $ragId})
                        MERGE (d)-[:REFIERE_A]->(can)
                        DELETE r
                    `, { dupMid: dup.mid, canMid: canonical.mid, ragId });

                    // b. Buscar relaciones salientes entre conceptos del duplicado
                    const outgoingRes = await session.run(`
                        MATCH (dup:Concepto {name: $dupMid, rag_id: $ragId})-[r]->(target:Concepto {rag_id: $ragId})
                        RETURN type(r) as relType, target.name as targetMid
                    `, { dupMid: dup.mid, ragId });

                    for (const row of outgoingRes.records) {
                        const relType = row.get('relType');
                        const targetMid = row.get('targetMid');
                        if (targetMid !== canonical.mid) {
                            const safeType = relType.replace(/[^A-Z0-9_]/gi, '');
                            await session.run(`
                                MATCH (can:Concepto {name: $canMid, rag_id: $ragId})
                                MATCH (target:Concepto {name: $targetMid, rag_id: $ragId})
                                MERGE (can)-[:${safeType}]->(target)
                            `, { canMid: canonical.mid, targetMid, ragId });
                        }
                    }

                    // c. Buscar relaciones entrantes entre conceptos del duplicado
                    const incomingRes = await session.run(`
                        MATCH (source:Concepto {rag_id: $ragId})-[r]->(dup:Concepto {name: $dupMid, rag_id: $ragId})
                        RETURN type(r) as relType, source.name as sourceMid
                    `, { dupMid: dup.mid, ragId });

                    for (const row of incomingRes.records) {
                        const relType = row.get('relType');
                        const sourceMid = row.get('sourceMid');
                        if (sourceMid !== canonical.mid) {
                            const safeType = relType.replace(/[^A-Z0-9_]/gi, '');
                            await session.run(`
                                MATCH (source:Concepto {name: $sourceMid, rag_id: $ragId})
                                MATCH (can:Concepto {name: $canMid, rag_id: $ragId})
                                MERGE (source)-[:${safeType}]->(can)
                            `, { sourceMid, canMid: canonical.mid, ragId });
                        }
                    }

                    // d. Eliminar el nodo duplicado
                    await session.run(`
                        MATCH (dup:Concepto {name: $dupMid, rag_id: $ragId})
                        DETACH DELETE dup
                    `, { dupMid: dup.mid, ragId });

                    // e. Actualizar midMapping eliminando el MID duplicado para evitar colisiones
                    delete midMapping[dup.mid];
                    conceptsMergedCount++;
                }
            }

            // Guardar midMapping actualizado en Supabase
            if (Object.keys(midMapping).length > 0) {
                try {
                    await supabase
                        .from('rag_configs')
                        .update({ mid_mapping: midMapping })
                        .eq('rag_id', ragId);
                } catch (err) {
                    console.warn(`[ConceptMerge] Error guardando mid_mapping en Supabase:`, err.message);
                }
            }

            console.log(`[ConceptMerge] Fusión finalizada. ${conceptsMergedCount} conceptos fusionados.`);
        } finally {
            await session.close();
        }
        return {
            conceptsMerged: conceptsMergedCount,
            totalClusters
        };
    }
}

module.exports = ConceptMergeService;
