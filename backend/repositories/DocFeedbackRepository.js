'use strict';

/**
 * @file DocFeedbackRepository.js
 * @description Repositorio para la tabla `docs_feedback` (CU16).
 *   Empuja las agregaciones a la RPC SQL `get_docs_feedback_stats(p_page_path)`
 *   (definida en `20261122_phase1d_community_and_feedback.sql`) para erradicar
 *   la descarga de tabla completa y el truncamiento silencioso de 1,000 filas.
 */

const BaseRepository = require('./BaseRepository');

class DocFeedbackRepository extends BaseRepository {
    constructor() {
        super('docs_feedback');
    }

    /**
     * Inserta un voto de utilidad sobre una página de documentación.
     * @param {string} pagePath
     * @param {string|null} userId
     * @param {boolean} rating
     * @returns {Promise<{id:string}>}
     */
    async submit(pagePath, userId, rating) {
        const { data, error } = await this.supabase
            .from(this.table)
            .insert([{ page_path: pagePath, user_id: userId || null, rating }])
            .select('id')
            .single();

        this._throwIfError(error, `submit(${pagePath})`);
        return data;
    }

    /**
     * Estadísticas agregadas de una página vía RPC SQL `get_docs_feedback_stats`.
     * @param {string} pagePath
     * @returns {Promise<{total:number, positive:number, negative:number}>}
     */
    async getStats(pagePath) {
        const { data, error } = await this.supabase.rpc('get_docs_feedback_stats', {
            p_page_path: pagePath,
        });

        if (error) this._throwIfError(error, `getStats(${pagePath})`);
        const row = Array.isArray(data) ? data[0] : data;
        if (!row) {
            return { total: 0, positive: 0, negative: 0 };
        }
        return {
            total: Number(row.total) || 0,
            positive: Number(row.positive) || 0,
            negative: Number(row.negative) || 0,
        };
    }

    /**
     * Estadísticas agregadas de todas las páginas vía RPC SQL `get_docs_feedback_stats(NULL)`.
     * @returns {Promise<Record<string, {total:number, positive:number, negative:number}>>}
     */
    async getAllStats() {
        const { data, error } = await this.supabase.rpc('get_docs_feedback_stats', {
            p_page_path: null,
        });

        if (error) this._throwIfError(error, 'getAllStats');
        const byPage = {};
        for (const row of Array.isArray(data) ? data : []) {
            if (!row?.page_path) continue;
            byPage[row.page_path] = {
                total: Number(row.total) || 0,
                positive: Number(row.positive) || 0,
                negative: Number(row.negative) || 0,
            };
        }
        return byPage;
    }
}

module.exports = new DocFeedbackRepository();
module.exports.DocFeedbackRepository = DocFeedbackRepository;
