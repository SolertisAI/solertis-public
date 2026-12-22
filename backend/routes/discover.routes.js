'use strict';

/**
 * @file discover.routes.js
 * @description Rutas de descubrimiento polimórfico.
 *
 * GET /api/discover — endpoint unificado (público, sin JWT).
 */

const express = require('express');
const router = express.Router();
const DiscoverController = require('../controllers/DiscoverController');
const rateLimiter = require('../middleware/rateLimiter');

const publicReadRateLimiter = rateLimiter({
  windowMs: 60 * 1000,
  max: 60,
  prefix: 'public-read',
  message: 'Demasiadas lecturas públicas. Intente de nuevo más tarde.',
});

router.get('/', publicReadRateLimiter, DiscoverController.discover);

module.exports = router;
