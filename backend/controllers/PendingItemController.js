'use strict';

/**
 * @file PendingItemController.js
 * @description Endpoints de la cola de pendientes (E1/E2) del propietario.
 *
 * Módulo de Adquisición de Aprendizaje Continuo.
 * Contrato: docs/continuous-learning-acquisition-technical/03-backend.md §11.
 */

const { control_GestionarAprendizajeContinuo } = require('../controls/control_GestionarAprendizajeContinuo');

class PendingItemController {
    static async list(req, res, next) {
        try {
            const data = await control_GestionarAprendizajeContinuo.listarPendientes(
                req.params.id, req.ragOwnership.userId
            );
            return res.status(200).json({ data });
        } catch (err) { return next(err); }
    }

    static async promote(req, res, next) {
        try {
            const result = await control_GestionarAprendizajeContinuo.gestionarPendiente(
                req.params.id,
                req.params.pendingId,
                'promote',
                req.ragOwnership.userId,
                { expectedVersion: req.body?.expectedVersion ?? req.body?.state_version ?? null }
            );
            return res.status(200).json({
                message: 'Pendiente promovido.',
                data: {
                    itemId: result.itemId,
                    status: result.status,
                    stateVersion: result.stateVersion,
                    ...(result.outboxId ? { outboxId: result.outboxId } : {}),
                },
            });
        } catch (err) { return next(err); }
    }

    static async discard(req, res, next) {
        try {
            const result = await control_GestionarAprendizajeContinuo.gestionarPendiente(
                req.params.id,
                req.params.pendingId,
                'discard',
                req.ragOwnership.userId,
                { expectedVersion: req.body?.expectedVersion ?? req.body?.state_version ?? null }
            );
            return res.status(200).json({
                message: 'Pendiente descartado.',
                data: {
                    itemId: result.itemId,
                    status: result.status,
                    stateVersion: result.stateVersion,
                },
            });
        } catch (err) { return next(err); }
    }
}

module.exports = PendingItemController;
