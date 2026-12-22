'use strict';

/**
 * @file NotificationController.js
 * @description Controlador HTTP para la API de notificaciones del usuario (`[[Refactor CU04]]`).
 *
 * Endpoints:
 *   - GET    /api/notifications           → `getNotifications`
 *   - PATCH  /api/notifications/:id/read  → `markRead`
 *   - PATCH  /api/notifications/read-all  → `markAllRead`
 */

const notificationRepository = require('../repositories/NotificationRepository');

function extractUserId(req) {
    return req?.user?.id || req?.user?.sub || null;
}

class NotificationController {
    /**
     * GET /api/notifications?limit=20&offset=0&unreadOnly=true
     */
    static async getNotifications(req, res, next) {
        try {
            const userId = extractUserId(req);
            if (!userId) {
                const err = new Error('Autenticación requerida.');
                err.statusCode = 401;
                return next(err);
            }

            const limit = req.query.limit !== undefined ? parseInt(req.query.limit, 10) : 20;
            const offset = req.query.offset !== undefined ? parseInt(req.query.offset, 10) : 0;
            const unreadOnly = req.query.unreadOnly === 'true' || req.query.unread === 'true';

            const [listResult, unreadCount] = await Promise.all([
                notificationRepository.listByUser(userId, { limit, offset, unreadOnly }),
                notificationRepository.countUnread(userId),
            ]);

            return res.status(200).json({
                data: listResult.data,
                count: listResult.count,
                unreadCount,
            });
        } catch (error) {
            return next(error);
        }
    }

    /**
     * PATCH /api/notifications/:id/read
     */
    static async markRead(req, res, next) {
        try {
            const userId = extractUserId(req);
            if (!userId) {
                const err = new Error('Autenticación requerida.');
                err.statusCode = 401;
                return next(err);
            }

            const notificationId = req.params.id;
            if (!notificationId) {
                const err = new Error('ID de notificación requerido.');
                err.statusCode = 400;
                return next(err);
            }

            const updated = await notificationRepository.markAsRead(notificationId, userId);
            return res.status(200).json({ data: updated });
        } catch (error) {
            return next(error);
        }
    }

    /**
     * PATCH /api/notifications/read-all
     */
    static async markAllRead(req, res, next) {
        try {
            const userId = extractUserId(req);
            if (!userId) {
                const err = new Error('Autenticación requerida.');
                err.statusCode = 401;
                return next(err);
            }

            const result = await notificationRepository.markAllAsRead(userId);
            return res.status(200).json(result);
        } catch (error) {
            return next(error);
        }
    }
}

module.exports = NotificationController;
