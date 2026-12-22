'use strict';

/**
 * @file McpController.js
 * @description Adaptador HTTP delgado para el catálogo, publicación e invocación de nodos MCP (CU07 & CU09).
 *
 * Delega la lógica de negocio a los controladores BCE de Fabricación Pura:
 * - `control_PublicarNodoMCP` (CU07: CRUD, whitelist, SSRF, anti-IDOR, paginación)
 * - `control_InvocarHerramientaMCP` (CU09: pipeline unificado, billing strategies, payout)
 */

const { controlPublicarNodoMCP } = require('../controls/control_PublicarNodoMCP');
const { controlInvocarHerramientaMCP } = require('../controls/control_InvocarHerramientaMCP');
const { extractOptionalUserId } = require('../lib/securityHelpers');

function getClientIp(req) {
  return req.ip || req.headers?.['x-forwarded-for'] || null;
}

function sendKnownHttpError(res, err, next) {
  if (err && err.statusCode) {
    const body = { error: err.message };
    if (err.code) body.code = err.code;
    if (err.usageLogId) body.usage_log_id = err.usageLogId;
    return res.status(err.statusCode).json(body);
  }
  return next(err);
}

class McpController {
  static async listMcpTools(req, res, next) {
    try {
      const result = await controlPublicarNodoMCP.listarNodosPublicos(req.query?.page, req.query?.limit);
      return res.status(200).json(result);
    } catch (err) {
      return sendKnownHttpError(res, err, next);
    }
  }

  static async searchMcpTools(req, res, next) {
    try {
      const result = await controlPublicarNodoMCP.buscarNodosMCP(
        req.query?.q || '',
        req.query?.page,
        req.query?.limit
      );
      return res.status(200).json(result);
    } catch (err) {
      return sendKnownHttpError(res, err, next);
    }
  }

  static async getMcpTool(req, res, next) {
    try {
      const requesterId = await extractOptionalUserId(req);
      const data = await controlPublicarNodoMCP.consultarNodoMCP(
        req.params.id,
        requesterId,
        getClientIp(req)
      );
      return res.status(200).json({ data });
    } catch (err) {
      return sendKnownHttpError(res, err, next);
    }
  }

  static async createMcpNode(req, res, next) {
    try {
      const userId = req.user?.sub || req.user?.id;
      const node = await controlPublicarNodoMCP.publicarNodoMCP(userId, req.body, getClientIp(req));
      return res.status(201).json({ data: node });
    } catch (err) {
      return sendKnownHttpError(res, err, next);
    }
  }

  static async updateMcpNode(req, res, next) {
    try {
      const userId = req.user?.sub || req.user?.id;
      const data = await controlPublicarNodoMCP.actualizarNodoMCP(
        userId,
        req.params.id,
        req.body,
        getClientIp(req)
      );
      return res.status(200).json({ data });
    } catch (err) {
      return sendKnownHttpError(res, err, next);
    }
  }

  static async deleteMcpNode(req, res, next) {
    try {
      const userId = req.user?.sub || req.user?.id;
      const result = await controlPublicarNodoMCP.eliminarNodoMCP(
        userId,
        req.params.id,
        getClientIp(req)
      );
      return res.status(200).json(result);
    } catch (err) {
      return sendKnownHttpError(res, err, next);
    }
  }

  static async invokeMcpNode(req, res, next) {
    try {
      const userId = req.user?.sub || req.user?.id;
      const outcome = await controlInvocarHerramientaMCP.invocarDirecto(
        req.params.id,
        userId,
        req.body || {},
        { clientIp: getClientIp(req) }
      );
      return res.status(200).json(outcome);
    } catch (err) {
      return sendKnownHttpError(res, err, next);
    }
  }
}

module.exports = McpController;
