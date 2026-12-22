"use strict";

/**
 * @file CampaignReconciliationService.js
 * @description Planificador periódico de reconciliación de campañas Escrow (CU04).
 * Delega la ejecución de las 3 ramas a `control_GestionarCampanaEscrow.reconciliarCampanasExpiradas()`.
 *
 * Fase 0: cadencia 60 s → 300 s (5 min) y logging con pino (sin console.*).
 */

const controlGestionarCampanaEscrow = require('../controls/control_GestionarCampanaEscrow');
const logger = require('../lib/logger');

const DEFAULT_RECONCILIATION_INTERVAL_MS = 300000; // 5 minutos

class CampaignReconciliationService {
    constructor() {
        this.interval = null;
        this._running = false;
    }

    start(intervalMs = DEFAULT_RECONCILIATION_INTERVAL_MS) {
        if (this.interval) return;
        logger.info({ intervalMs }, '[CampaignReconciliationService] Iniciado');

        this.interval = setInterval(async () => {
            if (this._running) return;
            this._running = true;
            try {
                await this.reconcileCampaigns();
            } catch (err) {
                logger.error({ err: err.message }, '[CampaignReconciliationService] Error durante conciliación');
            } finally {
                this._running = false;
            }
        }, intervalMs);
        if (this.interval.unref) this.interval.unref();
    }

    stop() {
        if (this.interval) {
            clearInterval(this.interval);
            this.interval = null;
            logger.info('[CampaignReconciliationService] Detenido.');
        }
    }

    async reconcileCampaigns() {
        return controlGestionarCampanaEscrow.reconciliarCampanasExpiradas();
    }
}

module.exports = new CampaignReconciliationService();
