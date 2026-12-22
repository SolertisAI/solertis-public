'use strict';

/**
 * @file mcpRag.routes.js
 * @description Rutas para el endpoint MCP Streamable HTTP / SSE.
 *
 * GET  /mcp/rags/:ragId         → Establece sesión SSE
 * POST /mcp/rags/:ragId         → Procesa mensajes JSON-RPC
 * DELETE /mcp/rags/:ragId       → Cierra sesión
 */

const { Router } = require('express');
const mcpRagAuth = require('../middleware/mcpRagAuth');
const McpRagController = require('../controllers/McpRagController');
const rateLimiter = require('../middleware/rateLimiter');

const router = Router({ mergeParams: true });

// Rate limit: 120 req/min por usuario+RAG
const mcpRateLimit = rateLimiter({
    windowMs: 60000,
    max: 120,
    prefix: 'mcp-rag',
    keyGenerator: (req) => `${req.callerUserId || 'anon'}:${req.ragId || req.params.ragId}`,
    message: 'Rate limit exceeded (120 req/min per RAG). Please wait and retry.',
});

router.use('/:ragId', mcpRagAuth, mcpRateLimit);

router.get('/:ragId', (req, res) => McpRagController.handleGet(req, res));
router.post('/:ragId', (req, res) => McpRagController.handlePost(req, res));
router.delete('/:ragId', (req, res) => McpRagController.handleDelete(req, res));

module.exports = router;
