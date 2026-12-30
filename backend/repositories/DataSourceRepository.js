'use strict';

/**
 * @file DataSourceRepository.js
 * @description Repositorio de `data_sources` (CU02). Proyección explícita sin
 *   `SELECT *`, y limpieza ACID de fuentes `'uploading'` huérfanas vía RPC
 *   `cleanup_uploading_source` (Fase 2 — "Todo o Nada por Archivo").
 */

const BaseRepository = require('./BaseRepository');
const { SQL_SOURCE_CONFIG_INGEST_FIELDS } = require('../lib/queryHelpers');

const DATA_SOURCE_COLUMNS = [
    'id',
    'rag_id',
    'source_id',
    'type',
    'name',
    'description',
    'status',
    'url',
    'content_sha256',
    'chunk_count',
    'bytes_synced',
    'nodes_synced',
    'error',
    'created_at',
    'updated_at',
].join(', ');

class DataSourceRepository extends BaseRepository {
    constructor(supabaseClient = null) {
        super('data_sources', DATA_SOURCE_COLUMNS);
        if (supabaseClient) {
            this.supabase = supabaseClient;
        }
    }

    /**
     * Obtiene una fuente de datos verificando que pertenezca al `rag_id` indicado.
     * Mapea PGRST116 o ausencia de fila a un Error 404.
     * @param {string} sourceId
     * @param {string} ragId
     * @returns {Promise<{id: string, rag_id: string, type: string, name: string, concepts: string}>}
     */
    async findByIdAndRagId(sourceId, ragId) {
        const { data, error } = await this.supabase
            .from(this.table)
            .select('id, rag_id, type, name, concepts')
            .eq('id', sourceId)
            .eq('rag_id', ragId)
            .single();

        if (error) {
            if (error.code === 'PGRST116') {
                const notFound = new Error(`Fuente SQL no encontrada para ID ${sourceId} en RAG ${ragId}`);
                notFound.statusCode = 404;
                throw notFound;
            }
            this._throwIfError(error, 'findByIdAndRagId');
        }
        if (!data) {
            const notFound = new Error(`Fuente SQL no encontrada para ID ${sourceId} en RAG ${ragId}`);
            notFound.statusCode = 404;
            throw notFound;
        }
        return data;
    }

    /**
     * Verifica pertenencia de la fuente al RAG y recupera `sql_source_configs`
     * con proyección explícita (`SQL_SOURCE_CONFIG_INGEST_FIELDS`, sin `SELECT *`).
     * @param {string} sourceId
     * @param {string} ragId
     * @returns {Promise<{ dataSource: object, sqlConfig: object }>}
     */
    async findSqlConfigForRagSource(sourceId, ragId) {
        const dataSource = await this.findByIdAndRagId(sourceId, ragId);

        const { data: sqlConfig, error } = await this.supabase
            .from('sql_source_configs')
            .select(SQL_SOURCE_CONFIG_INGEST_FIELDS)
            .eq('data_source_id', sourceId)
            .single();

        if (error) {
            if (error.code === 'PGRST116') {
                const notFound = new Error(`Configuración SQL no encontrada para data_source_id=${sourceId}`);
                notFound.statusCode = 404;
                throw notFound;
            }
            this._throwIfError(error, 'findSqlConfigForRagSource');
        }
        if (!sqlConfig) {
            const notFound = new Error(`Configuración SQL no encontrada para data_source_id=${sourceId}`);
            notFound.statusCode = 404;
            throw notFound;
        }

        return { dataSource, sqlConfig };
    }

    /**
     * Busca fuentes `'uploading'` cuyo `updated_at` es anterior al cutoff (huérfanas).
     * @param {string} cutoffIso
     * @param {number} [limit=100]
     * @returns {Promise<Array<{id: string, rag_id: string, source_id: string}>>}
     */
    async findStaleUploading(cutoffIso, limit = 100) {
        const { data, error } = await this.supabase
            .from(this.table)
            .select('id, rag_id, source_id')
            .eq('status', 'uploading')
            .lt('updated_at', cutoffIso)
            .limit(limit);

        this._throwIfError(error, 'findStaleUploading');
        return data || [];
    }

    /**
     * Limpieza local ACID: borra eventos `rag_sync_outbox` de la fuente + la fila
     * `data_sources` (sin llamadas externas a Neo4j/Pinecone).
     * @param {string} dataSourceId
     * @returns {Promise<object>}
     */
    async cleanupUploadingSource(dataSourceId) {
        if (typeof this.supabase?.rpc === 'function') {
            const { data, error } = await this.supabase.rpc('cleanup_uploading_source', {
                p_data_source_id: dataSourceId,
            });
            if (!error && data && data.success !== false) {
                return data;
            }
            this._throwIfError(error, 'cleanupUploadingSource');
        }

        // Fallback sin RPC (best-effort, no transaccional).
        await this.supabase.from('rag_sync_outbox').delete().eq('data_source_id', dataSourceId);
        await this.supabase.from(this.table).delete().eq('id', dataSourceId);
        return { success: true, data_source_id: dataSourceId };
    }
}

const dataSourceRepository = new DataSourceRepository();
dataSourceRepository.DataSourceRepository = DataSourceRepository;

module.exports = dataSourceRepository;
