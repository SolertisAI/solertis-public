"use strict";

const express = require('express');
const router = express.Router();
const authorize = require('../middleware/authorize');
const campaignController = require('../controllers/CampaignController');

// Todas las rutas de campañas requieren estar autenticado (identidad pura).
// El ownership ya vive en el servicio: createCampaign exige
// `rag.creator_id === requestorId` y settleCampaign filtra SIEMPRE por
// `creator_id`. No se usa adminAuthMiddleware (las campañas son ownership,
// no admin).
router.post('/', authorize(), campaignController.createCampaign);
router.post('/:id/settle', authorize(), campaignController.settleCampaign);

module.exports = router;
