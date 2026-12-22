'use strict';

/**
 * @file UtilityConfigController.js
 * @description Endpoint PATCH /api/rags/:id/utility-config.
 *
 * Módulo de Adquisición de Aprendizaje Continuo.
 * Contrato: docs/continuous-learning-acquisition-technical/03-backend.md §11 / §13.
 */

const { control_GestionarAprendizajeContinuo } = require('../controls/control_GestionarAprendizajeContinuo');

class UtilityConfigController {
    static async update(req, res, next) {
        try {
            const config = await control_GestionarAprendizajeContinuo.actualizarConfiguracion(
                req.params.id, req.ragOwnership.userId, req.body || {}
            );
            return res.status(200).json({ data: config });
        } catch (err) { return next(err); }
    }

    static async get(req, res, next) {
        try {
            const config = await control_GestionarAprendizajeContinuo.obtenerConfiguracion(
                req.params.id, req.ragOwnership.userId
            );
            return res.status(200).json({ data: config });
        } catch (err) { return next(err); }
    }
}

module.exports = UtilityConfigController;
