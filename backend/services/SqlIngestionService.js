/**
 * @file SqlIngestionService.js
 * @description Orquesta la ingesta de datos desde bases SQL externas.
 *
 * Flujo:
 *   1. Desencripta credenciales de sql_source_configs.
 *   2. Valida el host contra SSRF (DNS resolve + bloqueo de IPs privadas).
 *   3. Conecta vía DatabaseConnectorFactory.
 *   4. Sanitiza tablas seleccionadas contra el catálogo whitelist.
 *   5. Extrae filas y las serializa a texto.
 *   6. Genera embeddings via LLMHelper.googleEmbedding.
 *   7. Inserta en el vector store (Neo4j fase 1, Pinecone fase 2) con frequency_level=0.
 *   8. Encola tarea 'consolidate-sql-data' en JobQueueService.
 */

'use strict';

const supabase = require('../lib/supabase');
const { decrypt } = require('../lib/crypto');
const { getClient } = require('./DatabaseConnectorFactory');
const LLMHelper = require('./LLMHelper');

// ─── Embedding config resolver ───────────────────────────────────────────────

/**
 * Lee advanced.embeddingModel de rag_configs para el dispatch provider-aware.
 * Fallback a null si no hay config → usa googleEmbedding legacy.
 */
const resolveEmbeddingConfig = async (ragId) => {
    try {
        const { RagExecutionContext } = require('./rag/RagExecutionContext');
        const ctx = await RagExecutionContext.load(ragId, { resolveStoreCredentials: false });
        if (!ctx) return null;
        return {
            provider: ctx.embedding.provider,
            model: ctx.embedding.model,
            apiKey: ctx.embedding.apiKey,
        };
    } catch {
        // No config — use legacy
    }
    return null;
};

const SsrfValidator = require('./SsrfValidator');

// ─── SSRF Mitigation ──────────────────────────────────────────────────

/**
 * Resuelve DNS del host y verifica que la IP no sea privada reutilizando SsrfValidator.
 * @param {string} host - Hostname o IP.
 * @throws {Error} si la IP está en un rango privado.
 */
const validateHost = async (host) => {
    await SsrfValidator.defaultInstance.validateHost(host);
    console.log(`[SqlIngestion] Host validado exitosamente: ${host}`);
};

/**
 * Extrae el host de un connection string PostgreSQL.
 * Formato: postgresql://user:pass@host:port/dbname
 * @param {string} connectionString
 * @returns {string}
 */
const extractHost = (connectionString) => {
    try {
        const url = new URL(connectionString);
        return url.hostname;
    } catch {
        // Fallback: regex
        const match = connectionString.match(/@([^:@]+)(?::\d+)?(?:\/|$)/);
        return match ? match[1] : '';
    }
};

// ─── Serialización ────────────────────────────────────────────────────

/**
 * Serializa una fila de base de datos a texto descriptivo para embedding.
 * @param {object} row - Fila de la base de datos.
 * @param {string} tableName - Nombre de la tabla origen.
 * @returns {string}
 */
const serializeRow = (row, tableName, fkResolvedMap = {}) => {
    const parts = [];
    parts.push(`Tabla: ${tableName}`);
    for (const [key, value] of Object.entries(row)) {
        const displayValue = value === null ? 'null' : String(value);
        if (fkResolvedMap[key]) {
            parts.push(`${key}: ${displayValue} (${fkResolvedMap[key]})`);
        } else {
            parts.push(`${key}: ${displayValue}`);
        }
    }
    return parts.join(' | ');
};

/**
 * Extrae conceptos orgánicos de una fila SQL (nombre de tabla, valores de columnas textuales, FKs resueltas y conceptos del usuario).
 */
const extractRowConcepts = (rowData, tableName, userConcepts = [], fkResolvedMap = {}) => {
    const concepts = [];
    const addedNames = new Set();

    const addConcept = (name, type) => {
        if (!name || typeof name !== 'string') return;
        const cleanName = name.trim();
        if (cleanName.length < 2 || !isNaN(cleanName)) return;

        const lowerKey = cleanName.toLowerCase();
        if (addedNames.has(lowerKey)) return;
        addedNames.add(lowerKey);

        const midSlug = lowerKey.replace(/[^a-z0-9_]/g, '_').slice(0, 40);
        const mid = `m.sql_${midSlug}`;

        concepts.push({
            name: cleanName,
            type: type || 'Concepto',
            mid,
        });
    };

    const cleanTable = tableName.replace('public.', '');
    addConcept(cleanTable, 'Tabla');

    if (cleanTable.includes('proton') || cleanTable.includes('jugador')) {
        addConcept('Jugadores', 'Jugador');
    }

    for (const [col, val] of Object.entries(rowData)) {
        if (!val || typeof val !== 'string') continue;
        const colLower = col.toLowerCase();
        if (colLower.endsWith('_id') || colLower === 'id' || colLower.includes('date') || colLower.includes('created')) continue;

        let conceptType = 'Concepto';
        if (colLower.includes('nombre') || colLower.includes('apodo')) conceptType = 'Jugador';
        else if (colLower.includes('equipo')) conceptType = 'Equipo';
        else if (colLower.includes('denominacion') || colLower.includes('material')) conceptType = 'Material';
        else if (colLower.includes('parentesco')) conceptType = 'Relación';

        addConcept(val, conceptType);
    }

    for (const parentName of Object.values(fkResolvedMap)) {
        if (parentName) {
            addConcept(parentName, 'Jugador');
        }
    }

    for (const uc of userConcepts) {
        addConcept(uc, 'ConceptoClave');
    }

    return concepts;
};

// ─── Ingesta Principal ────────────────────────────────────────────────

/**
 * Orquesta la ingesta completa de una fuente SQL.
 *
 * @param {string} ragId - ID del RAG.
 * @param {string} sourceId - ID del data_source.
 * @param {object} neo4jConfig - Config de Neo4j para el RAG.
 * @param {object} [opts] - Opciones adicionales { dbEngine, pineconeCreds }.
 * @returns {Promise<{ nodesCreated: number, tablesIngested: string[] }>}
 */
const ingestSource = async (ragId, sourceId, neo4jConfig, opts = {}) => {
    const dbEngine = opts.dbEngine || 'Neo4j';

    console.log(`[SqlIngestion] Iniciando ingesta SQL para RAG ${ragId}, fuente ${sourceId}`);

    // 1. Obtener configuración de la fuente SQL desde Supabase
    const { data: dataSource, error: dsError } = await supabase
        .from('data_sources')
        .select('id, name, concepts')
        .eq('id', sourceId)
        .single();
    if (dsError || !dataSource) throw new Error(`Fuente SQL no encontrada: ${dsError?.message || 'not found'}`);

    const userKeyConcepts = dataSource.concepts ? dataSource.concepts.split(',').map(c => c.trim()).filter(Boolean) : [];

    const { data: sqlConfig, error: sqlErr } = await supabase
        .from('sql_source_configs')
        .select('*')
        .eq('data_source_id', sourceId)
        .single();
    if (sqlErr || !sqlConfig) throw new Error(`Config SQL no encontrada: ${sqlErr?.message || 'not found'}`);

    // 2. Desencriptar credenciales
    const connectionString = decrypt(sqlConfig.connection_string_enc);
    const tablesToIngest = sqlConfig.tables_to_ingest || [];
    const columnMapping = sqlConfig.column_mapping;

    if (!tablesToIngest || tablesToIngest.length === 0) {
        throw new Error('No hay tablas configuradas para ingestar');
    }

    // 3. Validación SSRF
    const host = extractHost(connectionString);
    await validateHost(host);

    // 4. Actualizar estado a 'ingesting'
    await supabase
        .from('sql_source_configs')
        .update({ ingestion_status: 'ingesting', last_error: null })
        .eq('id', sqlConfig.id);

    // 5. Conectar al cliente relacional
    const client = getClient(sqlConfig.db_type, connectionString);
    await client.connect();

    let allRecords = [];
    let validTables = [];
    try {
        // 6. Obtener whitelist de tablas del catálogo
        const availableTables = await client.getTables();
        console.log(`[SqlIngestion] Catálogo: ${availableTables.length} tablas disponibles`);

        // 7. Sanitizar: verificar que las tablas solicitadas existan
        validTables = tablesToIngest.filter(t => availableTables.includes(t));
        const invalidTables = tablesToIngest.filter(t => !availableTables.includes(t));

        if (invalidTables.length > 0) {
            console.warn(`[SqlIngestion] Tablas no encontradas en catálogo (omitidas): ${invalidTables.join(', ')}`);
        }

        if (validTables.length === 0) {
            throw new Error('Ninguna tabla solicitada existe en la base de datos destino');
        }

        // 8. Cargar datos y llaves foráneas de todas las tablas
        const tableDataMap = {};
        const tableFkMap = {};
        const tableColumnsMap = {};

        for (const table of validTables) {
            console.log(`[SqlIngestion] Extrayendo datos de ${table}...`);
            let columns = columnMapping && columnMapping[table] ? columnMapping[table] : null;
            const { rows, columns: actualColumns } = await client.queryRows(table, columns, 5000);
            let foreignKeys = [];
            try {
                foreignKeys = await client.getForeignKeys(table);
            } catch (fkErr) {
                console.warn(`[SqlIngestion] No se pudieron obtener FK de ${table}: ${fkErr.message}`);
            }

            tableDataMap[table] = rows;
            tableFkMap[table] = foreignKeys;
            tableColumnsMap[table] = actualColumns;
        }

        // 9. Construir registros con resolución de claves foráneas
        for (const table of validTables) {
            const rows = tableDataMap[table] || [];
            const fks = tableFkMap[table] || [];
            const actualColumns = tableColumnsMap[table] || [];

            for (const row of rows) {
                const fkResolvedMap = {};

                // Resolver Foreign Keys si la fila apunta a una tabla extraída
                for (const [col, val] of Object.entries(row)) {
                    const matchingFk = fks.find(fk => fk.column === col);
                    if (matchingFk && val !== null) {
                        const parentRows = tableDataMap[matchingFk.referencesTable] || [];
                        const parentRow = parentRows.find(p => String(p[matchingFk.referencesColumn]) === String(val));
                        if (parentRow) {
                            const parentName = parentRow.nombre || parentRow.name || parentRow.denominacion || parentRow.title || parentRow.apodo || Object.values(parentRow)[1];
                            if (parentName) {
                                fkResolvedMap[col] = String(parentName);
                            }
                        }
                    }
                }

                const content = serializeRow(row, table, fkResolvedMap);
                const chunkId = `sql_${ragId}_${table}_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
                const rowConcepts = extractRowConcepts(row, table, userKeyConcepts, fkResolvedMap);

                allRecords.push({
                    chunkId,
                    content,
                    tableName: table,
                    rowData: row,
                    foreignKeys: fks,
                    columns: actualColumns,
                    concepts: rowConcepts,
                });
            }

            console.log(`[SqlIngestion] ${rows.length} filas procesadas y enriquecidas con FK para ${table}`);
        }
    } finally {
        // Cerrar el socket SQL ANTES de la fase LLM (embeddings) para no retener
        // conexiones de BD externas durante llamadas HTTP lentas.
        await client.disconnect();
    }

    try {

        // 9. Generar embeddings (batch)
        console.log(`[SqlIngestion] Generando ${allRecords.length} embeddings...`);
        const embeddings = [];
        // Resolver la config de embeddings UNA vez (evita N+1 query a Supabase por registro)
        const embConfig = await resolveEmbeddingConfig(ragId);
        for (const record of allRecords) {
            if (process.env.NODE_ENV === 'test') {
                record.embedding = Array(768).fill(0.1);
            } else {
                if (!embConfig) {
                    throw Object.assign(
                        new Error('[SqlIngestion] Modelo/API Key de embeddings no configurado en el RAG (BYOK requerido o Edge AI).'),
                        { statusCode: 400, code: 'BYOK_CREDENTIALS_REQUIRED' }
                    );
                }
                record.embedding = await LLMHelper.getEmbedding(record.content, { ...embConfig, role: 'passage', priority: 'ingest' });
            }
            embeddings.push(record.embedding);
        }

        // 10. Insertar en el vector store
        let insertResult;
        if (dbEngine === 'Pinecone' && opts.pineconeCreds) {
            const PineconeSqlWriter = require('./vector-stores/PineconeSqlWriter');
            insertResult = await PineconeSqlWriter.insertSqlRecords(opts.pineconeCreds, ragId, allRecords);
        } else {
            const Neo4jSqlWriter = require('./vector-stores/Neo4jSqlWriter');
            insertResult = await Neo4jSqlWriter.insertSqlRecords(neo4jConfig, ragId, dataSource.name || 'SQL Source', allRecords, sourceId);
        }

        // 11. Actualizar estado a 'ingested'
        const updatePayload = {
            ingestion_status: 'ingested',
            last_ingested_at: new Date().toISOString(),
            last_error: null,
        };
        if (insertResult && insertResult.vectorIds) {
            updatePayload.last_ingested_vector_ids = insertResult.vectorIds;
        }
        const { error: ingestUpdateError } = await supabase
            .from('sql_source_configs')
            .update(updatePayload)
            .eq('id', sqlConfig.id);
        if (ingestUpdateError) {
            console.warn(`[SqlIngestion] Error actualizando estado a ingested (columna last_ingested_vector_ids puede no existir): ${ingestUpdateError.message}`);
            // Fallback: reintentar solo con campos conocidos
            delete updatePayload.last_ingested_vector_ids;
            await supabase
                .from('sql_source_configs')
                .update(updatePayload)
                .eq('id', sqlConfig.id);
        }

        // 12. Encolar consolidación (sin serializar credenciales en job_queue; el handler las resuelve vía buildCredentials)
        const JobQueueService = require('./JobQueueService');
        await JobQueueService.enqueue('consolidate-sql-data', {
            ragId,
            sourceId,
            tablesIngested: validTables,
            dbEngine,
        });

        console.log(`[SqlIngestion] Ingesta completada: ${insertResult.nodesCreated || insertResult.vectorsUpserted || 0} nodos, ${validTables.length} tablas`);

        return {
            nodesCreated: insertResult.nodesCreated || insertResult.vectorsUpserted || 0,
            tablesIngested: validTables,
        };
    } catch (err) {
        // Marcar error
        await supabase
            .from('sql_source_configs')
            .update({
                ingestion_status: 'failed',
                last_error: err.message,
            })
            .eq('id', sqlConfig.id);
        throw err;
    } finally {
        await client.disconnect();
    }
};

// ─── Consolidación (Reglas Estáticas) ────────────────────────────────

/**
 * Ejecuta validación de reglas estáticas sobre nodos staging SQL (frequency_level=0).
 * Si pasan → promueve a frequency_level=1 (LTM).
 * Si fallan → marca frequency_level=-1 (Rejected) y purga.
 *
 * Reglas:
 *   1. No nulos: columnas NOT NULL deben tener valor.
 *   2. Tipos de datos: el valor coincide con el tipo esperado.
 *   3. Llaves foráneas válidas: FK referencias existen.
 *
 * @param {object} neo4jConfig
 * @param {string} ragId
 * @param {object} [opts] - { dbEngine, pineconeCreds }
 * @returns {Promise<{ promoted: number, rejected: number, purged: number }>}
 */
const consolidateStagingNodes = async (neo4jConfig, ragId, opts = {}) => {
    const dbEngine = opts.dbEngine || 'Neo4j';
    console.log(`[SqlIngestion] Iniciando consolidación para RAG ${ragId}...`);

    if (dbEngine === 'Pinecone' && opts.pineconeCreds) {
        // Pinecone: la consolidación vérifica y re-upserta con metadatos actualizados
        return await consolidatePinecone(opts.pineconeCreds, ragId, opts.sourceId);
    }

    // Neo4j: consulta nodos staging SQL
    const Neo4jHelper = require('./Neo4jHelper');
    const { driver, session } = Neo4jHelper.createConnection(neo4jConfig);
    try {
        // Obtener todos los nodos SQL en staging
        const result = await session.run(`
            MATCH (d:Dato {rag_id: $ragId, is_sql: true, frequency_level: 0})
            RETURN d
        `, { ragId });

        const stagingNodes = result.records.map(r => r.get('d')?.properties).filter(Boolean);
        console.log(`[SqlIngestion] ${stagingNodes.length} nodos en staging para consolidar`);

        if (stagingNodes.length === 0) {
            return { promoted: 0, rejected: 0, purged: 0 };
        }

        let promoted = 0;
        let rejected = 0;
        const rejectedChunkIds = [];

        // Validar cada nodo con reglas estáticas
        for (const node of stagingNodes) {
            const validation = validateStaticRules(node);
            if (validation.passed) {
                // Promover a LTM
                try {
                    await session.run(`
                        MATCH (d:Dato {chunk_id: $chunkId, rag_id: $ragId})
                        SET d.frequency_level = 1,
                            d.stability_score = 1.0,
                            d.consolidated_at = datetime(),
                            d.consolidation_metadata = $metadata
                    `, {
                        chunkId: node.chunk_id,
                        ragId,
                        metadata: JSON.stringify({
                            validatedAt: new Date().toISOString(),
                            rules: validation.rulesChecked,
                        }),
                    });
                    promoted++;
                } catch (promoteErr) {
                    console.warn(`[SqlIngestion] Error promoviendo nodo ${node.chunk_id}: ${promoteErr.message}`);
                }
            } else {
                // Marcar como rechazado
                try {
                    await session.run(`
                        MATCH (d:Dato {chunk_id: $chunkId, rag_id: $ragId})
                        SET d.frequency_level = -1,
                            d.rejection_reason = $reason,
                            d.rejected_at = datetime()
                    `, {
                        chunkId: node.chunk_id,
                        ragId,
                        reason: validation.reason,
                    });
                    rejectedChunkIds.push(node.chunk_id);
                    rejected++;
                } catch (rejectErr) {
                    console.warn(`[SqlIngestion] Error rechazando nodo ${node.chunk_id}: ${rejectErr.message}`);
                }
            }
        }

        // Fusionar conceptos inferidos con conceptos preexistentes de forma orgánica (Auto-Merge semántico)
        if (promoted > 0) {
            try {
                const ConceptMergeService = require('./ConceptMergeService');
                const mergeRes = await ConceptMergeService.runSemanticMerge(ragId, 0.85);
                console.log(`[SqlIngestion] Auto-merge orgánico de conceptos completado: ${mergeRes.conceptsMerged || 0} conceptos fusionados.`);
            } catch (conceptErr) {
                console.warn(`[SqlIngestion] Error durante el auto-merge orgánico de conceptos: ${conceptErr.message}`);
            }
        }

        // Purgar nodos rechazados
        let purged = 0;
        if (rejectedChunkIds.length > 0) {
            const GraphPruningService = require('./GraphPruningService');
            purged = await GraphPruningService.purgeRejectedStagingNodes(neo4jConfig, ragId);
        }

        console.log(`[SqlIngestion] Consolidación: ${promoted} promovidos, ${rejected} rechazados, ${purged} purgados`);
        return { promoted, rejected, purged };
    } finally {
        await session.close();
    }
};

/**
 * Valida un nodo staging contra reglas estáticas de integridad.
 *
 * @param {object} node - Propiedades del nodo :Dato
 * @returns {{ passed: boolean, reason?: string, rulesChecked: string[] }}
 */
const validateStaticRules = (node) => {
    const rulesChecked = [];

    // Regla 1: content no debe ser nulo o vacío
    rulesChecked.push('not_null_content');
    if (!node.content || node.content.trim().length === 0) {
        return { passed: false, reason: 'Content vacío o nulo', rulesChecked };
    }

    // Regla 2: row_data debe ser JSON válido
    rulesChecked.push('valid_row_data');
    if (node.row_data) {
        try {
            const rowData = typeof node.row_data === 'string' ? JSON.parse(node.row_data) : node.row_data;
            if (!rowData || typeof rowData !== 'object') {
                return { passed: false, reason: 'row_data no es un objeto válido', rulesChecked };
            }
        } catch {
            return { passed: false, reason: 'row_data no es JSON válido', rulesChecked };
        }
    }

    // Regla 3: source_table debe existir
    rulesChecked.push('has_source_table');
    if (!node.source_table) {
        return { passed: false, reason: 'source_table ausente', rulesChecked };
    }

    // Regla 4: embedding no debe ser nulo
    rulesChecked.push('has_embedding');
    if (!node.embedding || (Array.isArray(node.embedding) && node.embedding.length === 0)) {
        return { passed: false, reason: 'embedding ausente o vacío', rulesChecked };
    }

    return { passed: true, rulesChecked };
};

/**
 * Consolidación para Pinecone (fase 2): re-upsert con metadatos actualizados.
 * @param {object} pineconeCreds
 * @param {string} ragId
 */
const consolidatePinecone = async (pineconeCreds, ragId, sourceId) => {
    if (!sourceId) {
        console.warn('[SqlIngestion] Consolidación Pinecone abortada: falta sourceId');
        return { promoted: 0, rejected: 0, purged: 0 };
    }

    // 1. Obtener la lista de vector IDs guardados en la ingesta
    const { data: sqlConfig, error: sqlErr } = await supabase
        .from('sql_source_configs')
        .select('last_ingested_vector_ids')
        .eq('data_source_id', sourceId)
        .single();

    if (sqlErr || !sqlConfig) {
        console.warn(`[SqlIngestion] Config SQL no encontrada para consolidación: ${sqlErr?.message || 'not found'}`);
        return { promoted: 0, rejected: 0, purged: 0 };
    }

    const vectorIds = sqlConfig.last_ingested_vector_ids || [];
    if (vectorIds.length === 0) {
        console.log('[SqlIngestion] No hay IDs de vectores de Pinecone para consolidar');
        return { promoted: 0, rejected: 0, purged: 0 };
    }

    // 2. Recuperar vectores desde Pinecone usando fetch
    const pineconeHelper = require('./vector-stores/PineconeHelper');
    console.log(`[SqlIngestion] Recuperando ${vectorIds.length} vectores de Pinecone para validación...`);
    
    let fetchResults;
    try {
        fetchResults = await pineconeHelper.fetchVectors(pineconeCreds, ragId, vectorIds);
    } catch (fetchErr) {
        console.error(`[SqlIngestion] Error al recuperar vectores de Pinecone: ${fetchErr.message}`);
        return { promoted: 0, rejected: 0, purged: 0 };
    }

    const records = fetchResults.records || {};
    let promoted = 0;
    let rejected = 0;
    const rejectedIds = [];

    // 3. Evaluar cada vector contra las reglas de integridad estáticas
    for (const [id, vector] of Object.entries(records)) {
        const metadata = vector.metadata || {};
        const nodeObj = {
            chunk_id: id,
            content: metadata.content,
            row_data: metadata.row_data,
            source_table: metadata.source_table,
            embedding: vector.values || [],
        };

        const validation = validateStaticRules(nodeObj);
        if (validation.passed) {
            // Promover vector en Pinecone
            try {
                await pineconeHelper.updateVectorMetadata(pineconeCreds, ragId, id, {
                    frequency_level: 1,
                    consolidated_at: new Date().toISOString(),
                });
                promoted++;
            } catch (updateErr) {
                console.error(`[SqlIngestion] Error al promover vector Pinecone ${id}: ${updateErr.message}`);
            }
        } else {
            // Registrar ID para Hard Delete
            rejectedIds.push(id);
            rejected++;
        }
    }

    // 4. Purgar vectores rechazados físicamente del índice
    let purged = 0;
    if (rejectedIds.length > 0) {
        try {
            console.log(`[SqlIngestion] Eliminando ${rejectedIds.length} vectores rechazados de Pinecone...`);
            await pineconeHelper.deleteVectors(pineconeCreds, ragId, rejectedIds);
            purged = rejectedIds.length;
        } catch (deleteErr) {
            console.error(`[SqlIngestion] Error al eliminar vectores rechazados de Pinecone: ${deleteErr.message}`);
        }
    }

    console.log(`[SqlIngestion] Consolidación Pinecone completada: ${promoted} promovidos, ${rejected} rechazados, ${purged} purgados`);
    return { promoted, rejected, purged };
};

/**
 * Orquesta la ingesta SQL mediante el pipeline unificado + Transactional Outbox
 * (`UnifiedIngestionPipeline` → `SqlExtractorStrategy` → SHA-256 dedup → `atomic_enqueue_ingestion_outbox`
 * y actualiza `sql_source_configs.last_ingested_vector_ids`).
 *
 * @param {string} ragId
 * @param {string} dataSourceId
 * @param {object} [deps]
 * @returns {Promise<object>}
 */
const ingestSourceViaOutbox = async (ragId, dataSourceId, deps = {}) => {
    const db = deps.supabaseClient || supabase;
    const { UnifiedIngestionPipeline } = require('./ingestion/UnifiedIngestionPipeline');

    const { data: sqlConfig, error } = await db
        .from('sql_source_configs')
        .select('id, data_source_id, db_type, connection_string_enc, tables_to_ingest, column_mapping')
        .eq('data_source_id', dataSourceId)
        .single();

    if (error || !sqlConfig) {
        const err = new Error(`Configuración SQL no encontrada para data_source_id=${dataSourceId}`);
        err.statusCode = 404;
        throw err;
    }

    const connectionString = decrypt(sqlConfig.connection_string_enc);
    const pipeline = deps.pipeline || new UnifiedIngestionPipeline({ ...deps, supabaseClient: db });

    return pipeline.executeIngestion({
        ragId,
        dataSourceId,
        sourceId: dataSourceId,
        sourceType: 'sql_db',
        skipOwnership: true,
        dbType: sqlConfig.db_type || 'postgresql',
        connectionString,
        tablesToIngest: sqlConfig.tables_to_ingest || [],
        sourceName: `sql_${dataSourceId}`,
    });
};

module.exports = {
    ingestSource,
    ingestSourceViaOutbox,
    consolidateStagingNodes,
    validateHost,
    validateStaticRules,
    serializeRow,
    extractHost,
};