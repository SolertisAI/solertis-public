'use strict';

/**
 * @file OrphanUploadJanitor.js
 * @description Recolector de fuentes `data_sources` huérfanas en `status = 'uploading'`
 *   (Fase 2 — "Todo o Nada por Archivo", Decisión 1A). Cada 5-10 min busca filas con
 *   `updated_at < now() - interval '15 minutes'` (margen para móviles lentos) y ejecuta
 *   la limpieza local ACID vía `DataSourceRepository` (sin requerir `userId` de sesión).
 */

const defaultDataSourceRepository = require('../repositories/DataSourceRepository');
const defaultLogger = require('../lib/logger');

const UPLOAD_STALE_AFTER_MS = 15 * 60 * 1000; // 15 minutos
const SWEEP_LIMIT = 100;

class OrphanUploadJanitor {
    /**
     * @param {object} [deps]
     */
    constructor(deps = {}) {
        this.repository = deps.dataSourceRepository || defaultDataSourceRepository;
        this.logger = deps.logger || defaultLogger;
        this.nowFn = deps.nowFn || (() => Date.now());
    }

    /**
     * Busca y limpia fuentes 'uploading' huérfanas.
     * @returns {Promise<{swept: number, cleaned: number}>}
     */
    async sweep() {
        const cutoffIso = new Date(this.nowFn() - UPLOAD_STALE_AFTER_MS).toISOString();
        const stale = await this.repository.findStaleUploading(cutoffIso, SWEEP_LIMIT);

        let cleaned = 0;
        for (const src of stale) {
            try {
                await this.repository.cleanupUploadingSource(src.id);
                cleaned += 1;
            } catch (err) {
                this.logger.warn(
                    { err: err.message, sourceId: src.id, ragId: src.rag_id },
                    '[OrphanUploadJanitor] Error limpiando fuente uploading huérfana'
                );
            }
        }

        if (cleaned > 0) {
            this.logger.info({ cleaned }, '[OrphanUploadJanitor] Fuentes uploading huérfanas limpiadas');
        }
        return { swept: stale.length, cleaned };
    }
}

const orphanUploadJanitor = new OrphanUploadJanitor();
orphanUploadJanitor.OrphanUploadJanitor = OrphanUploadJanitor;

module.exports = orphanUploadJanitor;
