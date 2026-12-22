'use strict';

/**
 * @file mcpVote.routes.js
 * @description Rutas de votos MCP montadas en `/api/mcp` (agregados, propios,
 * estadísticas del creador). Se monta ANTES de mcp.routes.js.
 *
 * Contrato: docs/continuous-learning-acquisition-technical/03-backend.md §11.
 */

const express = require('express');
const router = express.Router();

const authorize = require('../middleware/authorize');
const rateLimiter = require('../middleware/rateLimiter');
const McpVoteController = require('../controllers/McpVoteController');

const publicReadRateLimiter = rateLimiter({
  windowMs: 60 * 1000,
  max: 60,
  prefix: 'public-read',
  message: 'Demasiadas lecturas públicas. Intente de nuevo más tarde.',
});

router.get('/votes', publicReadRateLimiter, McpVoteController.listAggregates);
router.get('/votes/me', authorize(), McpVoteController.myVotes);
router.get('/:id/creator-stats', authorize(), McpVoteController.creatorStats);

module.exports = router;
