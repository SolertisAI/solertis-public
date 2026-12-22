"use strict";

/**
 * @file CampaignController.js
 * @description Adaptador HTTP delgado (Boundary) para CU04.
 * Delega la orquestación de negocio al controlador BCE `control_GestionarCampanaEscrow`.
 */

const controlGestionarCampanaEscrow = require('../controls/control_GestionarCampanaEscrow');

class CampaignController {
    /**
     * POST /api/campaigns
     * Inicia una nueva campaña de recompensas.
     */
    async createCampaign(req, res, next) {
        try {
            // T4: identidad real desde el token (req.user lo setea authorize()).
            const requestorId = req.user?.id;
            if (!requestorId) {
                const error = new Error("No autorizado: Faltan credenciales del usuario.");
                error.statusCode = 401;
                return next(error);
            }

            const { ragId, startDate, endDate, prizePool } = req.body;

            const campaign = await controlGestionarCampanaEscrow.ejecutarCrearCampana(
                ragId,
                startDate,
                endDate,
                Number(prizePool),
                requestorId
            );

            return res.status(201).json({
                message: "Campaña de recompensas iniciada exitosamente.",
                data: campaign
            });
        } catch (error) {
            return next(error);
        }
    }

    /**
     * POST /api/campaigns/:id/settle
     * Finaliza y liquida una campaña distribuyendo recompensas.
     * Soporta cabecera opcional `X-Idempotency-Key` / `Idempotency-Key`.
     */
    async settleCampaign(req, res, next) {
        try {
            // T4: identidad real desde el token (mismo criterio que createCampaign).
            const requestorId = req.user?.id;
            if (!requestorId) {
                const error = new Error("No autorizado: Faltan credenciales del usuario.");
                error.statusCode = 401;
                return next(error);
            }

            const { id } = req.params;
            const idempotencyKey =
                req.headers?.['x-idempotency-key'] ||
                req.headers?.['idempotency-key'] ||
                undefined;

            const result = await controlGestionarCampanaEscrow.ejecutarLiquidarCampana(
                id,
                requestorId,
                { idempotencyKey }
            );

            return res.status(200).json({
                message: "Campaña liquidada y recompensas distribuidas.",
                data: result
            });
        } catch (error) {
            return next(error);
        }
    }
}

module.exports = new CampaignController();
