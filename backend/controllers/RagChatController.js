/**
 * @file RagChatController.js
 * @description Controlador HTTP ligero (Boundary Adapter) para endpoints de
 *   chat RAG (CU08) y API keys de consumo (CU10).
 *
 * Refactorizado en Fase 4:
 *   - Chat SSE/JSON y sesiones multi-turno delegados a `control_ConsultarChatRAG`
 *   - Gestión de API Keys delegada a `control_GestionarApiKeysConsumo`
 *   - CERO `UPDATE transactions` (liquidación exclusivamente vía `atomic_settle_chat_escrow_with_fee`).
 *   - Mantiene exports retrocompatibles (`chat`, `getApiKey`, `createApiKey`, `deleteApiKey`)
 *     + nuevos handlers de sesiones (`listSessions`, `getSessionMessages`).
 */

'use strict';

const { controlConsultarChatRAG } = require('../controls/control_ConsultarChatRAG');
const { controlGestionarApiKeysConsumo } = require('../controls/control_GestionarApiKeysConsumo');

/**
 * POST /api/rags/:id/chat or POST /api/rags/chat
 */
const chat = (req, res, next) => controlConsultarChatRAG.handleChat(req, res, next);

/**
 * GET /api/rags/:id/sessions
 */
const listSessions = (req, res, next) => controlConsultarChatRAG.handleListSessions(req, res, next);

/**
 * GET /api/rags/:id/sessions/:sessionId/messages
 */
const getSessionMessages = (req, res, next) => controlConsultarChatRAG.handleGetSessionMessages(req, res, next);

/**
 * GET /api/rags/:id/keys — delegador fino a control_GestionarApiKeysConsumo (CU10)
 */
const getApiKey = (req, res, next) => controlGestionarApiKeysConsumo.handleList(req, res, next);

/**
 * POST /api/rags/:id/keys — delegador fino a control_GestionarApiKeysConsumo (CU10)
 */
const createApiKey = (req, res, next) => controlGestionarApiKeysConsumo.handleCreate(req, res, next);

/**
 * DELETE /api/rags/:id/keys/:keyId — delegador fino a control_GestionarApiKeysConsumo (CU10)
 */
const deleteApiKey = (req, res, next) => controlGestionarApiKeysConsumo.handleRevoke(req, res, next);

module.exports = {
  chat,
  listSessions,
  getSessionMessages,
  getApiKey,
  createApiKey,
  deleteApiKey,
};
