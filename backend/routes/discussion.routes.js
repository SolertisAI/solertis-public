"use strict";

const express = require('express');
const router = express.Router();
const authorize = require('../middleware/authorize');
const rateLimiter = require('../middleware/rateLimiter');
const DiscussionController = require('../controllers/DiscussionController');

const publicReadRateLimiter = rateLimiter({
  windowMs: 60 * 1000,
  max: 60,
  prefix: 'public-read',
  message: 'Demasiadas lecturas públicas. Intente de nuevo más tarde.',
});

/**
 * GET /api/discussions/:discussionId
 * Obtiene el detalle de una discusión (con comentarios)
 */
router.get('/:discussionId', publicReadRateLimiter, DiscussionController.getDiscussionDetail);

/**
 * POST /api/discussions/:discussionId/comments
 * Agrega un comentario a la discusión
 * Requiere autenticación
 */
router.post('/:discussionId/comments', authorize(), DiscussionController.addComment);

/**
 * POST /api/discussions/:discussionId/vote
 * Toggle de voto/like en la discusión
 * Requiere autenticación
 */
router.post('/:discussionId/vote', authorize(), DiscussionController.toggleVote);

module.exports = router;
