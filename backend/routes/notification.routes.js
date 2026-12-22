'use strict';

/**
 * @file notification.routes.js
 * @description Rutas autenticadas de notificaciones del usuario (`[[Refactor CU04]]`).
 *
 * Montadas en `/api/notifications`:
 *   - GET    /          → lista notificaciones del usuario autenticado + `unreadCount`
 *   - PATCH  /read-all  → marca todas las notificaciones no leídas como leídas
 *   - PATCH  /:id/read  → marca una notificación propia como leída
 */

const express = require('express');
const router = express.Router();
const authorize = require('../middleware/authorize');
const NotificationController = require('../controllers/NotificationController');

router.get('/', authorize(), NotificationController.getNotifications);
router.patch('/read-all', authorize(), NotificationController.markAllRead);
router.patch('/:id/read', authorize(), NotificationController.markRead);

module.exports = router;
