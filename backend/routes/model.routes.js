/**
 * @file model.routes.js
 * @description Expone el Model Registry como endpoint JSON con soporte de
 * caché distribuida (CatalogReadCacheProxy + ETag SHA-256 + 304 Not Modified)
 * y filtro opcional por capability.
 */

'use strict';

const { Router } = require('express');
const controlExplorarCatalogoGlobal = require('../controls/control_ExplorarCatalogoGlobal');
const rateLimiter = require('../middleware/rateLimiter');

const router = Router();

const publicReadRateLimiter = rateLimiter({
  windowMs: 60 * 1000,
  max: 60,
  prefix: 'public-read',
  message: 'Demasiadas lecturas públicas. Intente de nuevo más tarde.',
});

/**
 * GET /api/models/registry
 *
 * Devuelve el catálogo completo de providers y modelos activos.
 * Soporta ?capability=chat|embedding|evaluation para filtrar.
 * Responde 304 Not Modified si el cliente tiene la versión actual (ETag).
 */
router.get('/registry', publicReadRateLimiter, async (req, res, next) => {
  try {
    const capability = req.query.capability;
    const result = await controlExplorarCatalogoGlobal.obtenerModelRegistry(
      capability || undefined,
      req.headers['if-none-match']
    );

    res.set('Cache-Control', result.cacheControl);
    res.set('ETag', result.etag);

    if (result.notModified) {
      return res.status(304).end();
    }

    return res.status(200).json(result.payload);
  } catch (error) {
    if (error.statusCode === 400) {
      return res.status(400).json({ error: error.message });
    }
    return next(error);
  }
});

module.exports = router;
