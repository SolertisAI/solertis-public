'use strict';

/**
 * @file NotificationRepository.js
 * @description Repositorio para la tabla `public.notifications` ([[Refactor CU04]]).
 *
 * Esquema exacto (`20261122_phase1a_expand_tables_and_columns.sql:243-252`):
 *   id UUID PK, user_id UUID NOT NULL, type TEXT NOT NULL DEFAULT 'info',
 *   title TEXT NOT NULL, message TEXT NOT NULL DEFAULT '',
 *   metadata JSONB NOT NULL DEFAULT '{}'::jsonb,
 *   read_at TIMESTAMPTZ, created_at TIMESTAMPTZ NOT NULL DEFAULT now().
 */

const BaseRepository = require('./BaseRepository');

const NOTIFICATION_COLUMNS = 'id, user_id, type, title, message, metadata, read_at, created_at';
const MAX_LIMIT = 50;
const DEFAULT_LIMIT = 20;

class NotificationRepository extends BaseRepository {
    /**
     * @param {object} [deps]
     * @param {object} [deps.supabaseClient]
     */
    constructor(deps = {}) {
        super('notifications', NOTIFICATION_COLUMNS);
        if (deps.supabaseClient) {
            this.supabase = deps.supabaseClient;
        }
    }

    /**
     * Lista notificaciones de un usuario con paginación SQL `.range(...)` y conteo exacto.
     *
     * @param {string} userId
     * @param {{ limit?: number, offset?: number, unreadOnly?: boolean }} [options]
     * @returns {Promise<{ data: object[], count: number }>}
     */
    async listByUser(userId, options = {}) {
        if (!userId) {
            const err = new Error('userId es requerido para listar notificaciones.');
            err.statusCode = 400;
            throw err;
        }

        const rawLimit = Number(options.limit);
        const limit = Number.isFinite(rawLimit) && rawLimit > 0
            ? Math.min(Math.floor(rawLimit), MAX_LIMIT)
            : DEFAULT_LIMIT;

        const rawOffset = Number(options.offset);
        const offset = Number.isFinite(rawOffset) && rawOffset >= 0
            ? Math.floor(rawOffset)
            : 0;

        let query = this.supabase
            .from(this.table)
            .select(NOTIFICATION_COLUMNS, { count: 'exact' })
            .eq('user_id', userId);

        if (options.unreadOnly) {
            query = query.is('read_at', null);
        }

        query = query
            .order('created_at', { ascending: false })
            .range(offset, offset + limit - 1);

        const { data, count, error } = await query;
        this._throwIfError(error, 'listByUser');

        const rows = data || [];
        return {
            data: rows,
            count: typeof count === 'number' ? count : rows.length,
        };
    }

    /**
     * Marca una notificación como leída verificando estrictamente la propiedad (`user_id`).
     *
     * @param {string} notificationId
     * @param {string} userId
     * @returns {Promise<object>} Notificación actualizada
     */
    async markAsRead(notificationId, userId) {
        if (!notificationId || !userId) {
            const err = new Error('notificationId y userId son requeridos.');
            err.statusCode = 400;
            throw err;
        }

        const readAt = new Date().toISOString();
        const { data, error } = await this.supabase
            .from(this.table)
            .update({ read_at: readAt })
            .eq('id', notificationId)
            .eq('user_id', userId)
            .select(NOTIFICATION_COLUMNS)
            .maybeSingle();

        this._throwIfError(error, `markAsRead(${notificationId})`);
        this._throwIfNotFound(data, 'Notificación no encontrada o sin permiso.');
        return data;
    }

    /**
     * Marca todas las notificaciones no leídas de un usuario como leídas.
     *
     * @param {string} userId
     * @returns {Promise<{ updated: number, read_at: string }>}
     */
    async markAllAsRead(userId) {
        if (!userId) {
            const err = new Error('userId es requerido.');
            err.statusCode = 400;
            throw err;
        }

        const readAt = new Date().toISOString();
        const { data, error } = await this.supabase
            .from(this.table)
            .update({ read_at: readAt })
            .eq('user_id', userId)
            .is('read_at', null)
            .select('id');

        this._throwIfError(error, 'markAllAsRead');
        return {
            updated: Array.isArray(data) ? data.length : 0,
            read_at: readAt,
        };
    }

    /**
     * Cuenta las notificaciones no leídas de un usuario usando `head: true` (sin traer filas).
     *
     * @param {string} userId
     * @returns {Promise<number>}
     */
    async countUnread(userId) {
        if (!userId) {
            const err = new Error('userId es requerido.');
            err.statusCode = 400;
            throw err;
        }

        const { count, error } = await this.supabase
            .from(this.table)
            .select('id', { count: 'exact', head: true })
            .eq('user_id', userId)
            .is('read_at', null);

        this._throwIfError(error, 'countUnread');
        return typeof count === 'number' ? count : 0;
    }
}

const notificationRepository = new NotificationRepository();

module.exports = notificationRepository;
module.exports.NotificationRepository = NotificationRepository;
module.exports.NOTIFICATION_COLUMNS = NOTIFICATION_COLUMNS;
