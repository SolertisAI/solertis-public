'use strict';

/**
 * @file McpRagController.js
 * @description Adaptador HTTP delgado para el servidor MCP de RAG Nodes (CU12).
 * Delega la orquestación SSE, sesiones distribuidas, comandos y protocolo JSON-RPC
 * al controlador BCE de Fabricación Pura `control_ConsumirRagServidorMCP`.
 */

const { controlConsumirRagServidorMCP } = require('../controls/control_ConsumirRagServidorMCP');
const logger = require('../lib/logger');

const McpRagController = {
  /**
   * GET /mcp/rags/:ragId — Establece conexión SSE.
   */
  async handleGet(req, res) {
    const ragId = req.ragId;
    const callerUserId = req.callerUserId;
    try {
      await controlConsumirRagServidorMCP.establecerCanalSSE(ragId, callerUserId, res, {
        apiKeyId: req.apiKeyId || null,
        ipAddress: req.ip || req.headers?.['x-forwarded-for'] || null,
      });
    } catch (err) {
      logger.error({ err, ragId }, '[McpRagController] Error establishing SSE connection');
      if (!res.headersSent) {
        res.status(err.statusCode || 500).json({ error: err.message || 'Failed to establish MCP session.' });
      }
    }
  },

  /**
   * POST /mcp/rags/:ragId?sessionId=... — Recibe mensajes JSON-RPC.
   */
  async handlePost(req, res) {
    return controlConsumirRagServidorMCP.procesarMensajeRpc(req.query.sessionId, req, res);
  },

  /**
   * DELETE /mcp/rags/:ragId?sessionId=... — Cierra una sesión.
   */
  async handleDelete(req, res) {
    const sessionId = req.query.sessionId;
    if (!sessionId) {
      return res.status(400).json({ error: 'Missing sessionId query parameter.' });
    }

    await controlConsumirRagServidorMCP.cerrarSesion(sessionId);
    return res.status(200).json({ message: 'Session closed.' });
  },
};

module.exports = McpRagController;
