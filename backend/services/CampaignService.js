"use strict";

/**
 * @file CampaignService.js
 * @description Fachada retrocompatible para callers existentes (`JobQueueService`,
 * `smokeTests.test.js`, etc.). Delega toda la lógica al controlador de fabricación
 * pura `control_GestionarCampanaEscrow` (CU04).
 */

const controlGestionarCampanaEscrow = require('../controls/control_GestionarCampanaEscrow');

class CampaignService {
    /**
     * Crea e inicia una campaña de recompensas RAGAS.
     */
    async createCampaign({ ragId, startDate, endDate, prizePool, requestorId }) {
        return controlGestionarCampanaEscrow.ejecutarCrearCampana(
            ragId,
            startDate,
            endDate,
            prizePool,
            requestorId
        );
    }

    /**
     * Finaliza la campaña de forma segura con bloqueo optimista atómico,
     * reparto entero vía Strategy, RPC v2 idempotente y Observers.
     */
    async settleCampaign(campaignId, requestorId, options = {}) {
        return controlGestionarCampanaEscrow.ejecutarLiquidarCampana(
            campaignId,
            requestorId,
            options
        );
    }
}

module.exports = new CampaignService();
