'use strict';

/**
 * @file SourceManagerService.js
 * @description Gestión de fuentes de datos (data_sources) de RAG Nodes.
 *
 * Extraído de NodeManagerService.js (Fase 5 — SRP).
 * Responsabilidades: addSource, deleteSource.
 */

const supabase = require('../lib/supabase');
const { encrypt } = require('../lib/crypto');
const logger = require('../lib/logger');
const ragNodeRepository = require('../repositories/RagNodeRepository');
const dataSourceRepository = require('../repositories/DataSourceRepository');
const { ingestionInfrastructureFactory } = require('./ingestion/IngestionInfrastructureFactory');
const catalogReadCacheProxy = require('../proxies/CatalogReadCacheProxy');
const SsrfValidator = require('./SsrfValidator');
const verifyOwnership = (ragId, userId) => ragNodeRepository.verifyOwnership(ragId, userId);

/**
 * Lee `vector_id` de `rag_chunk_hashes` paginando con `.range()` (evita el
 * truncamiento silencioso de 1,000 filas de PostgREST).
 */
const fetchVectorIdsBySource = async (ragId, dataSourceId) => {
    const ids = [];
    const PAGE = 1000;
    let offset = 0;
    while (true) {
        const { data, error } = await supabase
            .from('rag_chunk_hashes')
            .select('vector_id')
            .eq('rag_id', ragId)
            .eq('data_source_id', dataSourceId)
            .order('id', { ascending: true })
            .range(offset, offset + PAGE - 1);
        if (error) throw error;
        if (!Array.isArray(data) || data.length === 0) break;
        for (const r of data) {
            if (r && r.vector_id) ids.push(r.vector_id);
        }
        if (data.length < PAGE) break;
        offset += PAGE;
    }
    return ids;
};

/**
 * Añade una nueva fuente de datos a un RAG existente.
 *
 * Soporta:
 *   - 'static_file': encola automáticamente la ingesta en background.
 *   - 'sql_db': guarda credenciales encriptadas en sql_source_configs.
 *
 * @param {string} ragId
 * @param {string} userId
 * @param {object} sourceData
 * @returns {Promise<object>} La nueva fuente creada.
 */
const addSource = async (ragId, userId, sourceData) => {
    await verifyOwnership(ragId, userId);

    const sourceType = sourceData.type || 'static_file';

    // Validar fuente SQL (campos obligatorios + SSRF) ANTES de insertar en data_sources
    // para evitar filas huérfanas si falla la validación.
    if (sourceType === 'sql_db') {
        if (!sourceData.connectionString) {
            const error = new Error('connectionString es requerido para fuentes sql_db');
            error.statusCode = 400;
            throw error;
        }
        if (!Array.isArray(sourceData.tablesToIngest) || sourceData.tablesToIngest.length === 0) {
            const error = new Error('tablesToIngest es requerido y debe ser un array no vacío para fuentes sql_db');
            error.statusCode = 400;
            throw error;
        }
        await SsrfValidator.defaultInstance.validateSqlConnectionAsync(sourceData.connectionString);
    }

    const { data: newSource, error: insertError } = await supabase
        .from('data_sources')
        .insert({
            rag_id: ragId,
            type: sourceType,
            source_id: sourceData.source_id || '',
            name: sourceData.name || 'Sin Nombre',
            description: sourceData.description || '',
            concepts: sourceData.concepts || '',
            url: sourceData.url || '',
        })
        .select()
        .single();

    if (insertError) throw insertError;

    // Fuente SQL: guardar credenciales encriptadas (ya validadas arriba)
    if (sourceType === 'sql_db') {
        const encryptedConnString = encrypt(sourceData.connectionString);
        const { data: sqlConfig, error: sqlConfigErr } = await supabase
            .from('sql_source_configs')
            .insert({
                data_source_id: newSource.id,
                db_type: sourceData.dbType || 'postgresql',
                connection_string_enc: encryptedConnString,
                tables_to_ingest: sourceData.tablesToIngest,
                column_mapping: sourceData.columnMapping || null,
                ingestion_status: 'pending',
                last_ingested_vector_ids: [],
            })
            .select('id, db_type, tables_to_ingest, ingestion_status, column_mapping')
            .single();

        if (sqlConfigErr) throw sqlConfigErr;

        newSource.sql_source_config = {
            id: sqlConfig.id,
            db_type: sqlConfig.db_type,
            tables_to_ingest: sqlConfig.tables_to_ingest,
            ingestion_status: sqlConfig.ingestion_status,
            column_mapping: sqlConfig.column_mapping,
        };
    }

    // Fuente estática: encolar ingesta asíncrona
    if (sourceType === 'static_file') {
        const JobQueueService = require('./JobQueueService');
        await JobQueueService.enqueue('ingest-file', {
            ragId,
            filesToIngest: [{
                id: newSource.id,
                name: newSource.name,
                description: newSource.description,
                concepts: newSource.concepts,
                url: newSource.url,
                content: sourceData.content || null,
                type: 'static_file'
            }]
        });
    }

    await catalogReadCacheProxy.invalidateCatalog().catch(() => {});
    return newSource;
};

/**
 * Elimina una fuente de datos de un RAG.
 * Limpia también los datos externos (Neo4j subgrafo, vectores Pinecone).
 *
 * @param {string} ragId
 * @param {string} sourceId
 * @param {string} userId
 * @returns {Promise<boolean>}
 */
const deleteSource = async (ragId, sourceId, userId) => {
    await verifyOwnership(ragId, userId);

    // Proyección explícita (sin SELECT *).
    const { data: source, error: sourceError } = await supabase
        .from('data_sources')
        .select('id, rag_id, source_id, status, bytes_synced, nodes_synced')
        .eq('id', sourceId)
        .eq('rag_id', ragId)
        .single();

    if (sourceError || !source) {
        const error = new Error(`Fuente de datos no encontrada para ID ${sourceId} en RAG ${ragId}`);
        error.statusCode = 404;
        throw error;
    }

    // Fase 2: fuente aún en 'uploading' → limpieza local ACID (0 llamadas externas).
    if (source.status === 'uploading') {
        await dataSourceRepository.cleanupUploadingSource(source.id);
        await catalogReadCacheProxy.invalidateCatalog().catch(() => {});
        return true;
    }

    // Fuente ya sincronizada: cancelar eventos outbox pendientes/failed de esa fuente.
    try {
        await supabase
            .from('rag_sync_outbox')
            .delete()
            .eq('data_source_id', source.id)
            .in('status', ['pending', 'failed']);
    } catch (_) {
        // Non-fatal
    }

    // Limpieza externa (soft-fail controlado pero con rollback del DELETE local).
    let externalOk = true;
    try {
        const { getRagNeo4jConfig } = require('./RagCrudService');
        const dbConfig = await getRagNeo4jConfig(ragId);

        if (dbConfig.dbEngine === 'Pinecone') {
            const vectorIds = await fetchVectorIdsBySource(ragId, source.id);
            if (vectorIds.length > 0) {
                const PineconeHelper = require('./vector-stores/PineconeHelper');
                await PineconeHelper.deleteVectors(dbConfig.pineconeCreds, ragId, vectorIds);
            }
            // Decrementar size_bytes/node_count con los valores reales sincronizados.
            const bytes = Number(source.bytes_synced) || 0;
            const nodes = Number(source.nodes_synced) || 0;
            if (bytes > 0 || nodes > 0) {
                await supabase.rpc('atomic_increment_rag_storage_usage', {
                    p_rag_id: ragId,
                    p_bytes_delta: -bytes,
                    p_nodes_delta: -nodes,
                });
            }
        } else {
            const credentials = dbConfig.neo4jConfig;
            const writer = ingestionInfrastructureFactory.createVectorWriter(dbConfig.dbEngine, credentials);
            await writer.deleteBySource(ragId, sourceId, { credentials });
            const Neo4jHelper = require('./Neo4jHelper');
            await Neo4jHelper.cleanOrphans(dbConfig.neo4jConfig, ragId);
            const bytes = Number(source.bytes_synced) || 0;
            const nodes = Number(source.nodes_synced) || 0;
            if (bytes > 0 || nodes > 0) {
                await supabase.rpc('atomic_increment_rag_storage_usage', {
                    p_rag_id: ragId,
                    p_bytes_delta: -bytes,
                    p_nodes_delta: -nodes,
                });
            }
        }
    } catch (dbErr) {
        externalOk = false;
        logger.warn({ err: dbErr.message, sourceId, ragId }, '[SourceManagerService] Error limpiando vectores externos');
    }

    // Solo borrar data_sources si la limpieza externa tuvo éxito (evita perder el
    // manifiesto rag_chunk_hashes por ON DELETE CASCADE).
    if (!externalOk) {
        const err = new Error('No se pudo limpiar la fuente externa (Neo4j/Pinecone). Reintenta más tarde.');
        err.statusCode = 502;
        throw err;
    }

    const { error: deleteError } = await supabase
        .from('data_sources')
        .delete()
        .eq('id', sourceId)
        .eq('rag_id', ragId);

    if (deleteError) throw deleteError;
    await catalogReadCacheProxy.invalidateCatalog().catch(() => {});
    return true;
};

module.exports = { addSource, deleteSource };
