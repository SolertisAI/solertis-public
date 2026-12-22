'use strict';

const express = require('express');
const router = express.Router();
const DocController = require('../controllers/DocController');
const authorize = require('../middleware/authorize');
const rateLimiter = require('../middleware/rateLimiter');

const publicReadRateLimiter = rateLimiter({
  windowMs: 60 * 1000,
  max: 60,
  prefix: 'public-read',
  message: 'Demasiadas lecturas públicas. Intente de nuevo más tarde.',
});

// POST /api/docs/feedback — requiere autenticación (modo anónimo es solo lectura)
router.post('/feedback', authorize(), DocController.submitFeedback);

// GET /api/docs/feedback/stats — público (lectura de estadísticas protegida con rate limit)
router.get('/feedback/stats', publicReadRateLimiter, DocController.getFeedbackStats);

module.exports = router;
