'use strict';

/**
 * @file SafeSearchFilterBuilder.js
 * @description Patrón Builder + Specification (CU22 — Explorar Catálogo Global).
 *
 * Construye una especificación inmutable (`CatalogFilterSpec`) tras:
 * - Sanitizar `query` contra PostgREST Filter Injection (caracteres `,`, `(`, `)`, `*`
 *   y comodines SQL LIKE `\`, `%`, `_`, además de caracteres de control).
 * - Normalizar paginación con cota estricta `1 <= limit <= 50` y `offset >= 0`.
 * - Validar `type`, `sort`, `sortOrder` y `tags` contra allowlists estrictas.
 * - Derivar una `cacheKey` determinística vía SHA-256 para `CatalogReadCacheProxy`.
 */

const { escapePostgrestFilter } = require('../../lib/securityHelpers');
const { hashSha256 } = require('../../lib/crypto');

const MAX_LIMIT = 50;
const DEFAULT_LIMIT = 50;
const MAX_QUERY_LENGTH = 200;
const MAX_TAGS = 10;
const MAX_TAG_LENGTH = 50;

const ALLOWED_TYPES = Object.freeze(['rag', 'mcp']);
const ALLOWED_SORTS = Object.freeze(['created_at', 'stars', 'total_calls']);
const ALLOWED_SORT_ORDERS = Object.freeze(['asc', 'desc']);

class SafeSearchFilterBuilder {
    /**
     * Sanitiza un término de búsqueda para prevenir PostgREST Filter Injection y SQL LIKE abuse.
     *
     * @param {string|null|undefined} rawQuery
     * @returns {string}
     */
    static sanitizeQuery(rawQuery) {
        if (typeof rawQuery !== 'string') return '';
        // Eliminar caracteres de control ASCII antes de delegar en escapePostgrestFilter
        const noControl = rawQuery.replace(/[\x00-\x1f\x7f]/g, '');
        return escapePostgrestFilter(noControl, MAX_QUERY_LENGTH);
    }

    /**
     * Normaliza y acota los parámetros de paginación (`1 <= limit <= 50`, `offset >= 0`).
     *
     * @param {number|string|undefined} rawLimit
     * @param {number|string|undefined} rawOffset
     * @returns {{ limit: number, offset: number }}
     */
    static normalizePagination(rawLimit, rawOffset) {
        let limit = DEFAULT_LIMIT;
        if (rawLimit !== undefined && rawLimit !== null && rawLimit !== '') {
            const parsed = Number(rawLimit);
            if (Number.isFinite(parsed)) {
                limit = Math.min(Math.max(Math.floor(parsed), 1), MAX_LIMIT);
            }
        }

        let offset = 0;
        if (rawOffset !== undefined && rawOffset !== null && rawOffset !== '') {
            const parsed = Number(rawOffset);
            if (Number.isFinite(parsed)) {
                offset = Math.max(Math.floor(parsed), 0);
            }
        }

        return { limit, offset };
    }

    /**
     * Valida el filtro `type` contra la allowlist (`'rag'`, `'mcp'`, o `null` para unificado).
     * Tipos desconocidos o diferidos (p. ej. `'factory'`) se marcan como no soportados
     * para devolver vacío sin consultar tablas inexistentes.
     *
     * @param {string|null|undefined} rawType
     * @returns {{ type: string|null, isUnsupportedType: boolean }}
     */
    static validateType(rawType) {
        if (rawType === undefined || rawType === null || rawType === '' || rawType === 'all') {
            return { type: null, isUnsupportedType: false };
        }
        const normalized = String(rawType).trim().toLowerCase();
        if (normalized === '' || normalized === 'all') {
            return { type: null, isUnsupportedType: false };
        }
        if (ALLOWED_TYPES.includes(normalized)) {
            return { type: normalized, isUnsupportedType: false };
        }
        return { type: normalized, isUnsupportedType: true };
    }

    /**
     * Valida criterio de ordenamiento y dirección contra allowlists.
     *
     * @param {string|null|undefined} rawSort
     * @param {string|null|undefined} rawOrder
     * @returns {{ sort: string, sortOrder: 'asc'|'desc' }}
     */
    static validateSort(rawSort, rawOrder) {
        const normalizedSort = typeof rawSort === 'string' ? rawSort.trim().toLowerCase() : '';
        const sort = ALLOWED_SORTS.includes(normalizedSort) ? normalizedSort : 'created_at';

        const normalizedOrder = typeof rawOrder === 'string' ? rawOrder.trim().toLowerCase() : '';
        const sortOrder = ALLOWED_SORT_ORDERS.includes(normalizedOrder) ? normalizedOrder : 'desc';

        return { sort, sortOrder };
    }

    /**
     * Normaliza etiquetas de filtrado (acepta array o string separado por comas).
     *
     * @param {string[]|string|null|undefined} rawTags
     * @returns {string[]}
     */
    static normalizeTags(rawTags) {
        if (!rawTags) return [];
        const list = Array.isArray(rawTags)
            ? rawTags
            : typeof rawTags === 'string'
                ? rawTags.split(',')
                : [];

        const seen = new Set();
        const cleaned = [];
        for (const item of list) {
            if (typeof item !== 'string') continue;
            const tag = item
                .replace(/[\x00-\x1f\x7f,()*]/g, '')
                .trim()
                .slice(0, MAX_TAG_LENGTH);
            if (!tag) continue;
            const key = tag.toLowerCase();
            if (!seen.has(key)) {
                seen.add(key);
                cleaned.push(tag);
            }
            if (cleaned.length >= MAX_TAGS) break;
        }
        return cleaned;
    }

    /**
     * Construye un objeto inmutable `CatalogFilterSpec` a partir de un objeto de filtros
     * o argumentos posicionales `(rawQuery, type, tags, limit, offset)`.
     *
     * @param {object|string|null} [input]
     * @param {string|null} [typeArg]
     * @param {string[]|string|null} [tagsArg]
     * @param {number|string} [limitArg]
     * @param {number|string} [offsetArg]
     * @returns {Readonly<{
     *   sanitizedQuery: string,
     *   type: string|null,
     *   isUnsupportedType: boolean,
     *   tags: string[],
     *   sort: string,
     *   sortOrder: 'asc'|'desc',
     *   limit: number,
     *   offset: number,
     *   cacheKey: string
     * }>}
     */
    static buildSafeSpec(input = {}, typeArg, tagsArg, limitArg, offsetArg) {
        const isObj = input !== null && typeof input === 'object' && !Array.isArray(input);
        const rawQuery = isObj ? input.query : input;
        const rawType = isObj ? input.type : typeArg;
        const rawTags = isObj ? input.tags : tagsArg;
        const rawLimit = isObj ? input.limit : limitArg;
        const rawOffset = isObj ? input.offset : offsetArg;
        const rawSort = isObj ? input.sort : undefined;
        const rawOrder = isObj ? (input.sortOrder || input.order) : undefined;

        const sanitizedQuery = SafeSearchFilterBuilder.sanitizeQuery(rawQuery);
        const { type, isUnsupportedType } = SafeSearchFilterBuilder.validateType(rawType);
        const tags = SafeSearchFilterBuilder.normalizeTags(rawTags);
        const { sort, sortOrder } = SafeSearchFilterBuilder.validateSort(rawSort, rawOrder);
        const { limit, offset } = SafeSearchFilterBuilder.normalizePagination(rawLimit, rawOffset);

        const canonicalPayload = JSON.stringify({
            q: sanitizedQuery,
            t: type,
            u: isUnsupportedType,
            tags: [...tags].map((t) => t.toLowerCase()).sort(),
            s: sort,
            o: sortOrder,
            l: limit,
            off: offset,
        });

        const cacheKey = `catalog:discover:v1:${hashSha256(canonicalPayload).slice(0, 24)}`;

        return Object.freeze({
            sanitizedQuery,
            type,
            isUnsupportedType,
            tags: Object.freeze(tags),
            sort,
            sortOrder,
            limit,
            offset,
            cacheKey,
        });
    }
}

module.exports = {
    SafeSearchFilterBuilder,
    MAX_LIMIT,
    DEFAULT_LIMIT,
    ALLOWED_TYPES,
    ALLOWED_SORTS,
    ALLOWED_SORT_ORDERS,
};
