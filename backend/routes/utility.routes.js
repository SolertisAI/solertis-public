'use strict';

/**
 * @file utility.routes.js
 * @description Rutas del Módulo de Adquisición de Aprendizaje Continuo que
 * cuelgan de `/api/rags/:id/...` (panel de utilidad, cola de pendientes,
 * toggles de configuración, votos MCP adjuntos y feedback).
 *
 * Se monta con `mergeParams: true` en `app.use('/api/rags/:id', utilityRoutes)`.
 * Contrato: docs/continuous-learning-acquisition-technical/03-backend.md §11.
 */

const express = require('express');
const router = express.Router({ mergeParams: true });

const authorize = require('../middleware/authorize');
const validate = require('../middleware/validate');
const verifyOwnership = require('../middleware/verifyOwnership');
const rateLimiter = require('../middleware/rateLimiter');

const UtilityLedgerController = require('../controllers/UtilityLedgerController');
const UtilityConfigController = require('../controllers/UtilityConfigController');
const PendingItemController = require('../controllers/PendingItemController');
const McpVoteController = require('../controllers/McpVoteController');
const FeedbackController = require('../controllers/FeedbackController');

// S5: limitadores de escritura anti-abuso (fabricación de evidencia).
const feedbackRateLimiter = rateLimiter({ windowMs: 60 * 1000, max: 30, prefix: 'feedback', message: 'Demasiados feedbacks. Intente nuevamente en un minuto.' });
const actionRateLimiter = rateLimiter({ windowMs: 60 * 1000, max: 20, prefix: 'action', message: 'Demasiadas acciones. Intente nuevamente en un minuto.' });

// ── Panel de utilidad (owner) ──────────────────────────────────────────────
router.get('/utility', authorize(), verifyOwnership(), UtilityLedgerController.getPanel);
router.get('/utility/ledger', authorize(), verifyOwnership(), UtilityLedgerController.getLedger);
router.get('/utility/decisions', authorize(), verifyOwnership(), UtilityLedgerController.getDecisions);
router.get('/utility/audit', authorize(), verifyOwnership(), UtilityLedgerController.getAudit);
router.post('/utility/approve', authorize(), verifyOwnership(), actionRateLimiter, validate(['decisionId']), UtilityLedgerController.approveSuggestion);
router.post('/utility/prune/apply', authorize(), verifyOwnership(), actionRateLimiter, validate(['decisionId']), UtilityLedgerController.applyPrune);
router.post('/utility/undo', authorize(), verifyOwnership(), actionRateLimiter, validate(['decisionId']), UtilityLedgerController.undo);

// ── Config del módulo (owner) ──────────────────────────────────────────────
router.get('/utility-config', authorize(), verifyOwnership(), UtilityConfigController.get);
router.patch('/utility-config', authorize(), verifyOwnership(), UtilityConfigController.update);

// ── Cola de pendientes (owner) ─────────────────────────────────────────────
router.get('/pending', authorize(), verifyOwnership(), PendingItemController.list);
router.post('/pending/:pendingId/promote', authorize(), verifyOwnership(), actionRateLimiter, PendingItemController.promote);
router.post('/pending/:pendingId/discard', authorize(), verifyOwnership(), actionRateLimiter, PendingItemController.discard);

// ── Votos de los MCP adjuntos (owner) ──────────────────────────────────────
router.get('/mcp-votes', authorize(), verifyOwnership(), McpVoteController.ragVotes);

// ── Feedback y autoreporte (auth) ──────────────────────────────────────────
router.post('/feedback', authorize(), feedbackRateLimiter, validate(['messageId', 'helpful']), FeedbackController.create);
router.post('/report', authorize(), feedbackRateLimiter, validate(['itemId', 'polarity']), FeedbackController.selfReport);

module.exports = router;
