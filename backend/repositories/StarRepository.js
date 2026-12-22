'use strict';

/**
 * @file StarRepository.js
 * @description Repositorio para la tabla `rag_stars`.
 * Centraliza las operaciones de estrellas (likes) sobre RAG nodes.
 */

const BaseRepository = require('./BaseRepository');

class StarRepository extends BaseRepository {
    constructor() {
        super('rag_stars');
    }

    /**
     * Verifica si un usuario ya dio estrella a un RAG.
     * @param {string} ragId
     * @param {string} userId
     * @returns {Promise<object|null>} El registro existente o null.
     */
    async findStar(ragId, userId) {
        const { data, error } = await this.supabase
            .from(this.table)
            .select('id')
            .eq('rag_id', ragId)
            .eq('user_id', userId)
            .maybeSingle();

        this._throwIfError(error, `findStar(${ragId}, ${userId})`);
        return data || null;
    }

    /**
     * Obtiene el contador actual de estrellas de un RAG.
     * @param {string} ragId
     * @returns {Promise<number>}
     */
    async getStarCount(ragId) {
        const { data, error } = await this.supabase
            .from('rag_nodes')
            .select('stars')
            .eq('id', ragId)
            .single();

        this._throwIfError(error, `getStarCount(${ragId})`);
        return data?.stars ?? 0;
    }
}

module.exports = new StarRepository();
