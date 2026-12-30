"use strict";

const express = require('express');
const router = express.Router();
const authorize = require('../middleware/authorize');
const rateLimiter = require('../middleware/rateLimiter');
const campaignController = require('../controllers/CampaignController');

const createCampaignLimiter = (overrides = {}) =>
  rateLimiter({
    windowMs: 15 * 60 * 1000,
    max: 10,
    prefix: 'campaign-create',
    keyGenerator: (req) => `u:${req.user?.id || req.ip}`,
    ...overrides,
  });

const campaignCreateLimiter = createCampaignLimiter();

// Todas las rutas de campañas requieren estar autenticado (identidad pura).
// El ownership ya vive en el servicio: createCampaign exige
// `rag.creator_id === requestorId` y settleCampaign filtra SIEMPRE por
// `creator_id`. No se usa adminAuthMiddleware (las campañas son ownership,
// no admin).
router.post('/', authorize(), campaignCreateLimiter, campaignController.createCampaign);
router.post('/:id/settle', authorize(), campaignController.settleCampaign);

router.createCampaignLimiter = createCampaignLimiter;

module.exports = router;
