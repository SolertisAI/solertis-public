'use strict';

/**
 * @file QueueAdminRepository.js
 * @description Repositorio administrativo para inspección y replay seguro de colas
 *   asíncronas fallidas / dead_letter (`job_queue`, `rag_sync_outbox`, `financial_events_outbox`).
 *
 * Cumple:
 *   - Herencia de `BaseRepository`.
 *   - Allowlist estricta de colas (`INVALID_QUEUE`, HTTP 400).
 *   - Proyección explícita de columnas por tabla (cero `SELECT *`).
 *   - Redacción recursiva de claves sensibles en `payload`.
 */

const BaseRepository = require('./BaseRepository');

const ALLOWED_QUEUES = Object.freeze([
    'job_queue',
    'rag_sync_outbox',
    'financial_events_outbox',
]);

const SENSITIVE_KEY_PATTERN = /key|secret|password|token|enc|authorization|cookie/i;

const QUEUE_CONFIGS = Object.freeze({
    job_queue: Object.freeze({
        columns: 'id, type, payload, status, progress, output, error, created_at, started_at, completed_at, rag_id, locked_by, locked_until, retry_count, next_retry_at',
        failedStatuses: Object.freeze(['failed']),
        orderBy: 'created_at',
        buildReplayPatch: () => ({
            status: 'created',
            retry_count: 0,
            locked_by: null,
            locked_until: null,
            completed_at: null,
            next_retry_at: null,
            error: null,
        }),
    }),
    rag_sync_outbox: Object.freeze({
        columns: 'id, rag_id, data_source_id, target_engine, operation, payload, idempotency_key, status, attempts, max_attempts, locked_until, next_retry_at, last_error, processed_at, created_at, updated_at',
        failedStatuses: Object.freeze(['dead_letter', 'failed']),
        orderBy: 'updated_at',
        buildReplayPatch: () => ({
            status: 'pending',
            attempts: 0,
            locked_until: null,
            next_retry_at: null,
            last_error: null,
            updated_at: new Date().toISOString(),
        }),
    }),
    financial_events_outbox: Object.freeze({
        columns: 'id, event_type, aggregate_type, aggregate_id, payload, idempotency_key, status, attempts, max_attempts, locked_until, next_retry_at, last_error, processed_at, created_at, updated_at',
        failedStatuses: Object.freeze(['dead_letter', 'failed']),
        orderBy: 'updated_at',
        buildReplayPatch: () => ({
            status: 'pending',
            attempts: 0,
            locked_until: null,
            next_retry_at: null,
            last_error: null,
            updated_at: new Date().toISOString(),
        }),
    }),
});

/**
 * Clona recursivamente objetos/arrays y reemplaza cualquier propiedad cuya clave
 * coincida con `SENSITIVE_KEY_PATTERN` por `'[REDACTED]'`.
 *
 * @param {any} value
 * @param {WeakSet<object>} [seen]
 * @returns {any}
 */
function redactSensitivePayload(value, seen = new WeakSet()) {
    if (value === null || value === undefined || typeof value !== 'object') {
        return value;
    }

    if (value instanceof Date) {
        return new Date(value.getTime());
    }

    if (seen.has(value)) {
        return '[CIRCULAR]';
    }
    seen.add(value);

    if (Array.isArray(value)) {
        return value.map((entry) => redactSensitivePayload(entry, seen));
    }

    const sanitized = {};
    for (const [key, val] of Object.entries(value)) {
        if (SENSITIVE_KEY_PATTERN.test(key)) {
            sanitized[key] = '[REDACTED]';
        } else {
            sanitized[key] = redactSensitivePayload(val, seen);
        }
    }
    return sanitized;
}

class QueueAdminRepository extends BaseRepository {
    constructor() {
        super('job_queue', QUEUE_CONFIGS.job_queue.columns);
    }

    /**
     * Valida que el nombre de cola esté dentro de `ALLOWED_QUEUES`.
     * @param {string} queue
     * @returns {string}
     * @private
     */
    _assertValidQueue(queue) {
        if (typeof queue !== 'string' || !ALLOWED_QUEUES.includes(queue)) {
            const err = new Error(
                `Cola inválida: "${queue}". Valores permitidos: ${ALLOWED_QUEUES.join(', ')}.`
            );
            err.statusCode = 400;
            err.code = 'INVALID_QUEUE';
            throw err;
        }
        return queue;
    }

    /**
     * Valida que el identificador de elemento sea una cadena no vacía.
     * @param {string} id
     * @returns {string}
     * @private
     */
    _assertValidId(id) {
        const normalized = typeof id === 'string' ? id.trim() : '';
        if (!normalized) {
            const err = new Error('El identificador del elemento de cola es requerido.');
            err.statusCode = 400;
            err.code = 'INVALID_ITEM_ID';
            throw err;
        }
        return normalized;
    }

    /**
     * Redacta las claves sensibles en `row.payload` sin mutar el objeto original.
     * @param {object} row
     * @returns {object}
     * @private
     */
    _sanitizeRow(row) {
        if (!row || typeof row !== 'object') return row;
        return {
            ...row,
            payload: redactSensitivePayload(row.payload),
        };
    }

    /**
     * Consulta los elementos fallidos / dead_letter de una cola específica.
     * @param {string} queue
     * @param {number} limit
     * @returns {Promise<object[]>}
     * @private
     */
    async _queryFailedForQueue(queue, limit) {
        const config = QUEUE_CONFIGS[queue];
        const { data, error } = await this.supabase
            .from(queue)
            .select(config.columns)
            .in('status', [...config.failedStatuses])
            .order(config.orderBy, { ascending: false })
            .limit(limit);

        this._throwIfError(error, `getFailedItems(${queue})`);
        return Array.isArray(data) ? data.map((row) => this._sanitizeRow(row)) : [];
    }

    /**
     * Obtiene elementos en estado terminal (`failed` / `dead_letter`).
     * Si `queue` se especifica, valida la allowlist y devuelve `{ [queue]: rows }`.
     * Si se omite, consulta las 3 colas permitidas.
     *
     * @param {object} [opts]
     * @param {string} [opts.queue]
     * @param {number} [opts.limit=50]
     * @returns {Promise<Record<string, object[]>>}
     */
    async getFailedItems({ queue, limit = 50 } = {}) {
        const safeLimit = Math.max(1, Math.min(Number.parseInt(limit, 10) || 50, 200));

        if (queue !== undefined && queue !== null && queue !== '') {
            const validQueue = this._assertValidQueue(queue);
            const rows = await this._queryFailedForQueue(validQueue, safeLimit);
            return { [validQueue]: rows };
        }

        const results = await Promise.all(
            ALLOWED_QUEUES.map(async (q) => [q, await this._queryFailedForQueue(q, safeLimit)])
        );

        return Object.fromEntries(results);
    }

    /**
     * Reencola atómicamente un elemento fallido / dead_letter si sigue en estado elegible.
     *
     * @param {string} queue
     * @param {string} id
     * @returns {Promise<{ queue: string, item: object }|null>}
     */
    async replayFailedItem(queue, id) {
        const validQueue = this._assertValidQueue(queue);
        const normalizedId = this._assertValidId(id);
        const config = QUEUE_CONFIGS[validQueue];

        const query = this.supabase
            .from(validQueue)
            .update(config.buildReplayPatch())
            .eq('id', normalizedId)
            .in('status', [...config.failedStatuses])
            .select(config.columns);

        const { data, error } = typeof query.maybeSingle === 'function'
            ? await query.maybeSingle()
            : await query;

        this._throwIfError(error, `replayFailedItem(${validQueue}, ${normalizedId})`);

        const row = Array.isArray(data) ? (data[0] || null) : data;
        if (!row) {
            return null;
        }

        return {
            queue: validQueue,
            item: this._sanitizeRow(row),
        };
    }
}

const queueAdminRepository = new QueueAdminRepository();
queueAdminRepository.QueueAdminRepository = QueueAdminRepository;
queueAdminRepository.ALLOWED_QUEUES = ALLOWED_QUEUES;
queueAdminRepository.QUEUE_CONFIGS = QUEUE_CONFIGS;
queueAdminRepository.redactSensitivePayload = redactSensitivePayload;

module.exports = queueAdminRepository;
