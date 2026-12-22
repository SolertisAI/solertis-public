'use strict';

/**
 * @file v1.routes.js
 * @description Rutas del Gateway OpenAI-Compatible (`/v1`, CU11).
 *   Protegidas por `solertisKeyAuth` + `v1RateLimiter` + `GatewayProtectionProxy`.
 */

const router = require('express').Router();
const { solertisKeyAuth } = require('../middleware/openRagKeyAuth');
const rateLimiter = require('../middleware/rateLimiter');
const V1ProxyController = require('../controllers/V1ProxyController');

const v1RateLimiter = rateLimiter({ windowMs: 60000, max: 60, prefix: 'v1' });

router.get('/models', solertisKeyAuth, V1ProxyController.listModels);
router.post('/chat/completions', v1RateLimiter, solertisKeyAuth, V1ProxyController.chatCompletions);

module.exports = router;
