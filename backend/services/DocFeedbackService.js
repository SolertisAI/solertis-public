'use strict';

/**
 * @file DocFeedbackService.js
 * @description Servicio de feedback de documentación (CU16).
 *   Usa `DocFeedbackRepository` (RPC SQL `get_docs_feedback_stats`) y cachea
 *   estadísticas en `RedisCache` (TTL 300s) con invalidación inmediata al escribir.
 */

const docFeedbackRepository = require('../repositories/DocFeedbackRepository');
const redisCache = require('../lib/redisCache');
const { shouldBypassCache } = require('../lib/loadTestBypass');

const CACHE_PREFIX = 'docs:stats:';
const ALL_STATS_CACHE_KEY = 'docs:stats:__all__';
const STATS_TTL_SECONDS = 300;

class DocFeedbackService {
    /**
     * Registra feedback de documentación, invalida caché en `RedisCache` y retorna
     * las estadísticas actualizadas desde SQL.
     *
     * @param {string} pagePath
     * @param {string|null} userId
     * @param {boolean} rating
     * @returns {Promise<{submitted:boolean, stats:{total:number, positive:number, negative:number}}>}
     */
    static async submitFeedback(pagePath, userId, rating) {
        const normalizedPath = pagePath || '/docs';
        await docFeedbackRepository.submit(normalizedPath, userId, rating);
        await redisCache.del([`${CACHE_PREFIX}${normalizedPath}`, ALL_STATS_CACHE_KEY]);
        const stats = await this.getPageStats(normalizedPath);
        return { submitted: true, stats };
    }

    /**
     * Obtiene estadísticas de una página (Cache-Aside en `RedisCache`, TTL 300s).
     * @param {string} pagePath
     * @returns {Promise<{total:number, positive:number, negative:number}>}
     */
    static async getPageStats(pagePath) {
        if (shouldBypassCache()) {
            return docFeedbackRepository.getStats(pagePath);
        }

        const cacheKey = `${CACHE_PREFIX}${pagePath}`;
        const cached = await redisCache.get(cacheKey);
        if (cached && typeof cached === 'object') {
            return cached;
        }

        const stats = await docFeedbackRepository.getStats(pagePath);
        await redisCache.setEx(cacheKey, STATS_TTL_SECONDS, stats);
        return stats;
    }

    /**
     * Obtiene estadísticas de todas las páginas (Cache-Aside en `RedisCache`, TTL 300s).
     * @returns {Promise<Record<string, {total:number, positive:number, negative:number}>>}
     */
    static async getAllStats() {
        if (shouldBypassCache()) {
            return docFeedbackRepository.getAllStats();
        }

        const cached = await redisCache.get(ALL_STATS_CACHE_KEY);
        if (cached && typeof cached === 'object') {
            return cached;
        }

        const stats = await docFeedbackRepository.getAllStats();
        await redisCache.setEx(ALL_STATS_CACHE_KEY, STATS_TTL_SECONDS, stats);
        return stats;
    }
}

module.exports = DocFeedbackService;
module.exports.CACHE_PREFIX = CACHE_PREFIX;
module.exports.ALL_STATS_CACHE_KEY = ALL_STATS_CACHE_KEY;
module.exports.STATS_TTL_SECONDS = STATS_TTL_SECONDS;
