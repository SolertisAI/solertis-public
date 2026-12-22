'use strict';

/**
 * @file FeedbackController.js
 * @description Adaptador HTTP para feedback explícito (capa 4) + autoreporte opt-in (capa 3).
 *   Delega en el controlador BCE de Fabricación Pura `control_GestionarFeedbackYDocs`
 *   (Chain of Responsibility: visibilidad + anti-spam dedup, Strategy: señal S5,
 *   Observer: `UtilityEvidenceBridge` → `UtilityLedgerService.accumulateEvidence`).
 */

const controlGestionarFeedbackYDocs = require('../controls/control_GestionarFeedbackYDocs');
const { FEEDBACK_WEIGHT } = require('../services/feedback/FeedbackStrategies');

class FeedbackController {
    /**
     * Helper estático mantenido por retrocompatibilidad: delega en `control_GestionarFeedbackYDocs`.
     */
    static async _recordSignal(ragId, userId, itemId, polarity) {
        return controlGestionarFeedbackYDocs.registrarFeedbackRag(ragId, userId, {
            itemId: String(itemId),
            polarity,
            itemType: 'chunk',
            signalKey: 'S5',
            weight: FEEDBACK_WEIGHT,
        });
    }

    /**
     * POST /api/rags/:id/feedback — { messageId, helpful }.
     */
    static async create(req, res, next) {
        try {
            const userId = req.user?.id || req.user?.sub;
            const { messageId, helpful } = req.body || {};
            if (!messageId) {
                const err = new Error('messageId es requerido.');
                err.statusCode = 400;
                return next(err);
            }
            if (typeof helpful !== 'boolean') {
                const err = new Error('helpful debe ser booleano.');
                err.statusCode = 400;
                return next(err);
            }

            await FeedbackController._recordSignal(req.params.id, userId, messageId, helpful ? 'positive' : 'negative');
            return res.status(200).json({ message: 'Feedback registrado.' });
        } catch (err) { return next(err); }
    }

    /**
     * POST /api/rags/:id/report — autoreporte opt-in del LLM/usuario (capa 3).
     * Body: { itemId, polarity: 'positive'|'negative' }.
     */
    static async selfReport(req, res, next) {
        try {
            const userId = req.user?.id || req.user?.sub;
            const { itemId, polarity } = req.body || {};
            if (!itemId || !['positive', 'negative'].includes(polarity)) {
                const err = new Error('itemId y polarity (positive|negative) son requeridos.');
                err.statusCode = 400;
                return next(err);
            }

            await FeedbackController._recordSignal(req.params.id, userId, itemId, polarity);
            return res.status(200).json({ message: 'Autoreporte registrado.' });
        } catch (err) { return next(err); }
    }
}

module.exports = FeedbackController;
