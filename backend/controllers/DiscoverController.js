'use strict';

/**
 * @file DiscoverController.js
 * @description Controller HTTP para el endpoint de descubrimiento unificado (CU22).
 *
 * GET /api/discover?type=rag&query=...&tags=...&sort=created_at&limit=20&offset=0
 */

const controlExplorarCatalogoGlobal = require('../controls/control_ExplorarCatalogoGlobal');

class DiscoverController {

    /**
     * GET /api/discover
     */
    static async discover(req, res, next) {
        try {
            const filters = {
                query: req.query.query || null,
                type: req.query.type || null,
                tags: req.query.tags || null,
                sort: req.query.sort || null,
                sortOrder: req.query.sortOrder || req.query.order || null,
                limit: req.query.limit !== undefined ? req.query.limit : 50,
                offset: req.query.offset !== undefined ? req.query.offset : 0,
            };

            const result = await controlExplorarCatalogoGlobal.explorarCatalogoGlobal(filters);

            res.set('Cache-Control', 'public, max-age=60');
            return res.status(200).json({
                data: result.data,
                count: result.count,
                hasMore: Boolean(result.hasMore),
            });
        } catch (error) {
            return next(error);
        }
    }
}

module.exports = DiscoverController;
