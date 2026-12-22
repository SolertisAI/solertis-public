'use strict';

const express = require('express');
const router = express.Router();
const McpController = require('../controllers/McpController');
const authorize = require('../middleware/authorize');
const rateLimiter = require('../middleware/rateLimiter');

const publicReadRateLimiter = rateLimiter({
  windowMs: 60 * 1000,
  max: 60,
  prefix: 'public-read',
  message: 'Demasiadas lecturas públicas. Intente de nuevo más tarde.',
});

router.get('/', publicReadRateLimiter, McpController.listMcpTools);
router.get('/search', publicReadRateLimiter, McpController.searchMcpTools);
router.post('/', authorize(), McpController.createMcpNode);
router.get('/:id', publicReadRateLimiter, McpController.getMcpTool);
router.post(
  '/:id/invoke',
  authorize(),
  rateLimiter({ windowMs: 60 * 1000, max: 30, prefix: 'mcp', message: 'Demasiadas llamadas a este MCP node. Intente nuevamente en un minuto.' }),
  McpController.invokeMcpNode
);
router.patch('/:id', authorize(), McpController.updateMcpNode);
router.delete('/:id', authorize(), McpController.deleteMcpNode);

module.exports = router;
