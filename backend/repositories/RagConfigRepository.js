'use strict';

/**
 * @file RagConfigRepository.js
 * @description Repositorio para la tabla `rag_configs`.
 *
 * Centraliza las queries de configuración de RAG nodes,
 * incluyendo credenciales de Neo4j/Pinecone y settings avanzados.
 */

const BaseRepository = require('./BaseRepository');
const { RAG_CONFIG_SAFE, RAG_CONFIG_CREDENTIALS } = require('../lib/queryHelpers');

class RagConfigRepository extends BaseRepository {
    constructor() {
        super('rag_configs', RAG_CONFIG_SAFE);
    }

    /**
     * Obtiene la configuración completa de un RAG (para operaciones del creador).
     * Incluye credenciales cifradas — usar solo en contextos autorizados.
     * @param {string} ragId
     * @returns {Promise<object|null>}
     */
    async findByRagId(ragId) {
        const { data, error } = await this.supabase
            .from(this.table)
            .select(RAG_CONFIG_CREDENTIALS)
            .eq('rag_id', ragId)
            .single();

        if (error && error.code === 'PGRST116') return null;
        this._throwIfError(error, `findByRagId(${ragId})`);
        return data;
    }

    /**
     * Obtiene el campo `advanced` de la configuración de un RAG.
     * Usado para resolución de modelos de ingesta, embedding, inferencia, etc.
     * @param {string} ragId
     * @returns {Promise<object|null>} El objeto advanced o null
     */
    async findAdvanced(ragId) {
        const { data, error } = await this.supabase
            .from(this.table)
            .select('advanced')
            .eq('rag_id', ragId)
            .single();

        if (error && error.code === 'PGRST116') return null;
        this._throwIfError(error, `findAdvanced(${ragId})`);
        return data?.advanced || null;
    }

    /**
     * Actualiza campos de configuración de un RAG.
     * @param {string} ragId
     * @param {object} updates
     * @returns {Promise<void>}
     */
    async update(ragId, updates) {
        await this.updateBy('rag_id', ragId, updates);
    }

    /**
     * Crea la configuración inicial de un RAG.
     * @param {object} payload - { rag_id, inference_model, embedding_model, ... }
     * @returns {Promise<object>}
     */
    async create(payload) {
        const { data, error } = await this.supabase
            .from(this.table)
            .insert(payload)
            .select('id, rag_id')
            .single();

        this._throwIfError(error, 'create');
        return data;
    }
}

module.exports = new RagConfigRepository();
