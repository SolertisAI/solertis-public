'use strict';

/**
 * @file DocController.js
 * @description Adaptador HTTP para feedback y estadísticas de documentación (CU16).
 *   Delega la orquestación al controlador BCE `control_GestionarFeedbackYDocs`.
 */

const controlGestionarFeedbackYDocs = require('../controls/control_GestionarFeedbackYDocs');

class DocController {
    static async submitFeedback(req, res, next) {
        try {
            const { pagePath, rating } = req.body || {};
            const userId = req.user?.id || req.user?.sub || null;

            if (typeof rating !== 'boolean') {
                const err = new Error('El campo "rating" debe ser booleano (true/false).');
                err.statusCode = 400;
                throw err;
            }

            const result = await controlGestionarFeedbackYDocs.registrarFeedbackDocs(
                pagePath || '/docs',
                userId,
                rating
            );
            res.status(200).json({ message: 'Feedback registrado exitosamente', data: result });
        } catch (error) {
            next(error);
        }
    }

    static async getFeedbackStats(req, res, next) {
        try {
            const { pagePath } = req.query || {};
            const stats = await controlGestionarFeedbackYDocs.obtenerEstadisticasDocs(pagePath || null);
            res.status(200).json({ data: stats });
        } catch (error) {
            next(error);
        }
    }
}

module.exports = DocController;
