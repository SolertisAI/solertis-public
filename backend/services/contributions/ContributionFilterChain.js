'use strict';

/**
 * @file ContributionFilterChain.js
 * @description Patrón Chain of Responsibility (`IContributionFilter`) para validación
 * y saneamiento de contribuciones RLHF (CU14).
 *
 * Cadena por defecto:
 *   AntiGamingRateFilter -> ContentSanitizerFilter
 */

const crypto = require('crypto');
const supabase = require('../../lib/supabase');

class IContributionFilter {
    constructor() {
        this.nextFilter = null;
    }

    /**
     * Enlaza el siguiente filtro en la cadena y retorna dicho filtro para encadenamiento fluido.
     * @param {IContributionFilter} filter
     * @returns {IContributionFilter}
     */
    setNext(filter) {
        this.nextFilter = filter;
        return filter;
    }

    /**
     * Ejecuta el filtro actual y delega al siguiente si está permitido.
     * @param {object} context
     * @returns {Promise<object>}
     */
    async filter(context) {
        if (this.nextFilter) {
            return this.nextFilter.filter(context);
        }
        return { allowed: true, ...context };
    }
}

/**
 * Filtro anti-gaming: impide más de `maxPending` (default 5) contribuciones en estado
 * `pending` dentro de una ventana móvil de `windowMinutes` (default 15 min) por usuario y campaña.
 */
class AntiGamingRateFilter extends IContributionFilter {
    constructor({ maxPending = 5, windowMinutes = 15, supabaseClient = null } = {}) {
        super();
        this.maxPending = maxPending;
        this.windowMinutes = windowMinutes;
        this.supabaseClient = supabaseClient || supabase;
    }

    async checkPendingQuota(userId, campaignId) {
        if (!campaignId) return 0;
        const zombieCutoff = new Date(Date.now() - this.windowMinutes * 60 * 1000).toISOString();
        const { count, error } = await this.supabaseClient
            .from('contributions')
            .select('id', { count: 'exact', head: true })
            .eq('user_id', userId)
            .eq('campaign_id', campaignId)
            .eq('status', 'pending')
            .gte('created_at', zombieCutoff);

        if (error) {
            throw new Error(`Error verificando cuota anti-gaming: ${error.message}`);
        }
        return Number(count) || 0;
    }

    async filter(context) {
        const { userId, campaignId } = context;
        if (campaignId) {
            const pendingCount = await this.checkPendingQuota(userId, campaignId);
            if (pendingCount >= this.maxPending) {
                return {
                    allowed: false,
                    status: 429,
                    message: 'Límite de contribuciones en espera alcanzado. Espera 15 min antes de enviar otra contribución.',
                    pendingCount,
                };
            }
        }
        return super.filter(context);
    }
}

/**
 * Filtro de saneamiento: extrae texto plano estructurado desde `correction` (JSONB),
 * elimina caracteres de control y calcula el `contentHash` (SHA-256) para deduplicación.
 */
class ContentSanitizerFilter extends IContributionFilter {
    extractPlainText(correctionData) {
        const correction = correctionData || {};
        let content = '';

        if (Array.isArray(correction.answers)) {
            content = correction.answers
                .filter((a) => a && a.user_answer)
                .map((a) => `P: ${String(a.question || '').trim()}\nR: ${String(a.user_answer).trim()}`)
                .join('\n\n');
        }

        if (typeof correction.free_contribution === 'string' && correction.free_contribution.trim()) {
            content += (content ? '\n\n' : '') + correction.free_contribution.trim();
        }

        // Eliminar caracteres de control peligrosos preservando saltos de línea y tabs
        // eslint-disable-next-line no-control-regex
        return content.replace(/[\x00-\x08\x0B\x0C\x0E-\x1F\x7F]/g, '').trim();
    }

    computeContentHash(rawContent) {
        if (!rawContent) return null;
        const normalized = rawContent.toLowerCase().replace(/\s+/g, ' ').trim();
        return crypto.createHash('sha256').update(normalized, 'utf8').digest('hex');
    }

    async filter(context) {
        const rawContent = this.extractPlainText(context.correction);
        const contentHash = this.computeContentHash(rawContent);
        return super.filter({
            ...context,
            rawContent,
            contentHash,
        });
    }
}

/**
 * Construye la cadena por defecto: AntiGamingRateFilter -> ContentSanitizerFilter.
 */
function buildDefaultContributionFilterChain(deps = {}) {
    const antiGaming = new AntiGamingRateFilter(deps);
    const sanitizer = new ContentSanitizerFilter();
    antiGaming.setNext(sanitizer);
    return antiGaming;
}

module.exports = {
    IContributionFilter,
    AntiGamingRateFilter,
    ContentSanitizerFilter,
    buildDefaultContributionFilterChain,
};
