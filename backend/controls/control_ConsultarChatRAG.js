'use strict';

/**
 * @file control_ConsultarChatRAG.js
 * @description Controlador BCE de Fabricación Pura (CU08 — Refactor CU08.md §1–§4):
 *   Orquesta la consulta de chat RAG con:
 *   - Autenticación dual (API Key `sk-rag-...` o JWT Bearer)
 *   - Persistencia opcional multi-turno en `chat_sessions` y `chat_messages`
 *     (`session_id` opcional para compatibilidad 100% cero-ruptura)
 *   - Retención y liquidación atómica de escrow vía `EscrowRepository`
 *     (`atomic_create_escrow_hold` / `atomic_settle_chat_escrow_with_fee` — 0 `UPDATE transactions`)
 *   - Streaming progresivo SSE (`SSEStreamObserver` con `AbortController`) o JSON síncrono (`BufferedJsonObserver`)
 *   - Listado de sesiones y mensajes históricos (`GET /:id/sessions`, `GET /:id/sessions/:sessionId/messages`)
 */

const RagInferenceService = require('../services/RagInferenceService');
const supabase = require('../lib/supabase');
const { InvalidApiKeyError } = require('../lib/errors');
const { extractJwtToken } = require('../lib/authHelpers');
const EscrowRepository = require('../repositories/EscrowRepository');
const RagConfigRepository = require('../repositories/RagConfigRepository');
const { ChatSession, ChatMessage } = require('../domain/DomainEntities');
const logger = require('../lib/logger');
const {
  ChatStreamSubject,
  SSEStreamObserver,
  BufferedJsonObserver,
} = require('../services/chat/ChatStreamSubject');

const MAX_HISTORY_MESSAGES = 20;

class ControlConsultarChatRAG {
  constructor(deps = {}) {
    this.supabase = deps.supabase || supabase;
    this.escrowRepository = deps.escrowRepository || EscrowRepository;
    this.ragConfigRepository = deps.ragConfigRepository || RagConfigRepository;
    this.ragInferenceService = deps.ragInferenceService || RagInferenceService;
  }

  /**
   * Autentica al consumidor por API Key (`sk-rag-...`) o JWT Bearer.
   */
  async autenticarConsumidor(req) {
    let apiKey = req.body?.api_key || req.body?.apiKey || req.headers?.['x-api-key'];
    const authHeader = req.headers?.['authorization'];

    if (!apiKey && authHeader) {
      if (authHeader.startsWith('Bearer ')) {
        const token = authHeader.split(' ')[1];
        if (token && token.startsWith('sk-rag-')) apiKey = token;
      } else {
        apiKey = authHeader.trim();
      }
    }

    let ragId = req.params?.id || req.body?.rag_id;
    let callerUserId = null;

    if (apiKey) {
      const ApiKeyRepository = require('../repositories/ApiKeyRepository');
      const keyRecord = await ApiKeyRepository.findByApiKey(apiKey);
      if (!keyRecord) throw new InvalidApiKeyError();

      if (keyRecord.status && keyRecord.status !== 'active') {
        throw new InvalidApiKeyError();
      }

      if (req.params?.id && req.params.id !== keyRecord.rag_id) {
        const error = new Error('Acceso denegado: esta clave no está asociada al RAG especificado.');
        error.statusCode = 401;
        throw error;
      }

      ragId = keyRecord.rag_id;
      callerUserId = keyRecord.user_id;
      return { callerUserId, ragId, entryPoint: 'api', apiKeyId: keyRecord.id || null };
    }

    const token = extractJwtToken(req);
    if (!token) {
      const error = new Error('Token de autenticación no proporcionado para el chat directo.');
      error.statusCode = 401;
      throw error;
    }

    const { data: { user }, error: authError } = await this.supabase.auth.getUser(token);
    if (authError || !user) {
      const error = new Error('Token JWT inválido o expirado.');
      error.statusCode = 401;
      throw error;
    }

    if (!ragId) {
      const error = new Error('El ID del RAG es requerido para consultas de chat directo.');
      error.statusCode = 400;
      throw error;
    }

    callerUserId = user.id;
    return { callerUserId, ragId, entryPoint: 'web', apiKeyId: null };
  }

  /**
   * Gestiona la retención idempotente en escrow para RAGs pagos.
   */
  async gestionarRetencionEscrow(callerUserId, rag, pricePerCall, idempotencyKey) {
    const estimatedMaxCostCents = Math.round(pricePerCall * 100);
    return this.escrowRepository.createHold(
      callerUserId,
      estimatedMaxCostCents,
      rag.id,
      `Escrow hold: ${rag.title || 'RAG'} (máx 1 query)`,
      idempotencyKey
    );
  }

  /**
   * Liquida el hold de escrow usando únicamente la RPC atómica
   * `atomic_settle_chat_escrow_with_fee` (vía EscrowRepository.settleHold).
   * Cero escrituras manuales / UPDATE sobre `transactions`.
   */
  async liquidarEscrowPostInferencia(holdRecord, result, rag, callerUserId, pricePerCall) {
    const grossCostCents = Math.round(pricePerCall * 100);
    const badgeService = require('../services/BadgeService');
    const {
      consumerChargeCents: realCostCents,
      platformFeeCents,
    } = await badgeService.resolveFeeBreakdown(grossCostCents, {
      creatorId: rag?.creator_id || null,
      consumerId: callerUserId || null,
    });

    await this.escrowRepository.settleHold(
      holdRecord.id,
      callerUserId,
      realCostCents,
      rag.id,
      platformFeeCents,
      result
    );

    return { realCostCents, platformFeeCents };
  }

  /**
   * Resuelve o crea una sesión persistente en `chat_sessions` (best-effort cuando se solicita).
   */
  async _resolveSessionAndHistory(ragId, callerUserId, requestedSessionId, entryPoint, message, persistSession) {
    if (!requestedSessionId && !persistSession) {
      return { sessionId: null, history: [] };
    }

    try {
      let sessionId = requestedSessionId || null;
      let history = [];

      if (sessionId) {
        let existingSession = null;
        try {
          existingSession = await ChatSession.findByIdAndRag(sessionId, ragId, { supabase: this.supabase });
        } catch (sessErr) {
          logger.warn({ err: sessErr, sessionId }, '[control_ConsultarChatRAG] Error consultando chat_sessions');
          return { sessionId: null, history: [] };
        }

        if (existingSession && existingSession.user_id && existingSession.user_id !== callerUserId) {
          const err = new Error('No tienes acceso a esta sesión de chat.');
          err.statusCode = 403;
          throw err;
        }

        if (existingSession) {
          const prevMsgs = await ChatMessage.listBySession(sessionId, MAX_HISTORY_MESSAGES, {
            supabase: this.supabase,
          });
          history = Array.isArray(prevMsgs) ? prevMsgs : [];
        } else {
          // Si el cliente envió un session_id inexistente, crear sesión nueva asociada
          try {
            const created = await ChatSession.create(
              {
                id: sessionId,
                rag_id: ragId,
                user_id: callerUserId,
                entry_point: entryPoint === 'api' ? 'api' : 'web',
                status: 'active',
                title: String(message || '').slice(0, 80) || 'Chat RAG',
              },
              { supabase: this.supabase }
            );
            if (created?.id) {
              sessionId = created.id;
            }
          } catch (_) {
            // Best-effort creation
          }
        }
      } else if (persistSession) {
        try {
          const created = await ChatSession.create(
            {
              rag_id: ragId,
              user_id: callerUserId,
              entry_point: entryPoint === 'api' ? 'api' : 'web',
              status: 'active',
              title: String(message || '').slice(0, 80) || 'Chat RAG',
            },
            { supabase: this.supabase }
          );
          if (created?.id) {
            sessionId = created.id;
          }
        } catch (_) {
          // Best-effort creation
        }
      }

      return { sessionId, history };
    } catch (err) {
      if (err?.statusCode === 403) throw err;
      logger.warn({ err }, '[control_ConsultarChatRAG] Fallback sin persistencia de sesión');
      return { sessionId: null, history: [] };
    }
  }

  /**
   * Persiste el par de mensajes (user + assistant) en `chat_messages` (esquema Phase 1a).
   */
  async _persistTurnMessages(sessionId, message, result, holdRecord, costCents) {
    if (!sessionId) return;
    try {
      const nowIso = new Date().toISOString();
      const userMsg = ChatMessage.new({
        session_id: sessionId,
        escrow_hold_id: null,
        role: 'user',
        content: String(message || ''),
        tool_calls: null,
        retrieved_context: null,
        react_iterations: 0,
        prompt_tokens: result?.metrics?.prompt_tokens ?? null,
        completion_tokens: null,
        total_tokens: null,
        cost_cents: null,
      });
      const assistantMsg = ChatMessage.new({
        session_id: sessionId,
        escrow_hold_id: holdRecord?.id || null,
        role: 'assistant',
        content: String(result?.answer || ''),
        tool_calls: Array.isArray(result?.tool_calls) && result.tool_calls.length > 0 ? result.tool_calls : null,
        retrieved_context: result?.retrieved_context || result?.context || null,
        react_iterations: Number(result?.react_iterations) || 0,
        prompt_tokens: result?.metrics?.prompt_tokens ?? null,
        completion_tokens: result?.metrics?.completion_tokens ?? null,
        total_tokens: result?.metrics?.tokens_used ?? null,
        cost_cents: Number.isFinite(costCents) ? costCents : null,
      });

      await ChatMessage.insertPair([userMsg, assistantMsg], { supabase: this.supabase });
      await ChatSession.touchUpdatedAt(sessionId, nowIso, { supabase: this.supabase });
    } catch (err) {
      logger.warn({ err, sessionId }, '[control_ConsultarChatRAG] Error best-effort persistiendo chat_messages');
    }
  }

  /**
   * Ejecuta la consulta de chat RAG (flujo principal CU08).
   */
  async ejecutarConsulta(req, res, next) {
    let callerUserId = null;
    let pricingModel = 'free';
    let holdRecord = null;
    let rag = null;
    let settleFailed = false;
    let sseObserver = null;
    const streamSubject = new ChatStreamSubject();

    const wantsStream =
      Boolean(req.body?.stream) ||
      String(req.headers?.accept || '').toLowerCase().includes('text/event-stream');

    try {
      const {
        message,
        consumer_model,
        consumer_api_key,
        session_id: requestedSessionId,
        persist_session: persistSession,
      } = req.body || {};

      if (!message) {
        const error = new Error('El mensaje es requerido.');
        error.statusCode = 400;
        return next(error);
      }

      const authCtx = await this.autenticarConsumidor(req);
      callerUserId = authCtx.callerUserId;
      const ragId = authCtx.ragId;

      const RagNodeRepository = require('../repositories/RagNodeRepository');
      const ragData = await RagNodeRepository.findSummaryById(ragId);
      if (!ragData) {
        const error = new Error('El RAG Node especificado no existe.');
        error.statusCode = 404;
        return next(error);
      }
      rag = ragData;

      const config = await this.ragConfigRepository.findByRagId(ragId);
      if (!config) {
        const error = new Error('La configuración del RAG Node no fue encontrada.');
        error.statusCode = 404;
        return next(error);
      }

      pricingModel = config.advanced?.pricingModel || 'free';
      const pricePerCall = Number(config.advanced?.pricePerCall) || 0;

      // Resolver sesión multi-turno opcional (session_id opcional)
      const { sessionId, history } = await this._resolveSessionAndHistory(
        ragId,
        callerUserId,
        requestedSessionId || null,
        authCtx.entryPoint,
        message,
        Boolean(persistSession)
      );

      if (pricingModel === 'paid') {
        const idempotencyKey = req.headers?.['x-idempotency-key'] || req.body?.idempotency_key || null;
        const holdResult = await this.gestionarRetencionEscrow(callerUserId, rag, pricePerCall, idempotencyKey);

        if (holdResult.already_processed && holdResult.status === 'settled') {
          return res.status(200).json(holdResult.hold.response_payload);
        }

        if (holdResult.in_progress) {
          return res.status(409).json({
            error: 'Inferencia idempotente en curso. Reintente en breve.',
            hold_id: holdResult.hold.id,
          });
        }

        holdRecord = holdResult.hold;
      }

      // Configurar Observer (SSEStreamObserver vs BufferedJsonObserver)
      let observer;
      if (wantsStream) {
        sseObserver = new SSEStreamObserver(req, res);
        sseObserver.openStream();
        observer = sseObserver;
      } else {
        observer = new BufferedJsonObserver(res);
      }
      streamSubject.subscribe(observer);

      const inferenceOpts = {
        ctx: {
          entryPoint: authCtx.entryPoint === 'api' ? 'api_key' : 'chat_web',
          userId: callerUserId || null,
          sessionId: sessionId || undefined,
        },
        history,
      };

      if (wantsStream) {
        inferenceOpts.onToken = (token) => streamSubject.notifyToken(token);
        inferenceOpts.signal = sseObserver.signal;
      }

      const result = await this.ragInferenceService.chat(
        ragId,
        message,
        consumer_model || null,
        consumer_api_key || null,
        req.body?.consumer_provider || null,
        callerUserId || null,
        inferenceOpts
      );

      // Si el cliente abortó la conexión SSE antes de emitir tokens, reembolsar escrow y terminar
      if (sseObserver && sseObserver.aborted) {
        if (holdRecord && pricingModel === 'paid' && sseObserver.emittedChars === 0) {
          try { await this.escrowRepository.refundHold(holdRecord.id); } catch (_) {}
        }
        sseObserver.cleanup();
        return;
      }

      // Badge "No verificado" (UtilityLedgerService) — best-effort
      try {
        const UtilityLedgerService = require('../services/UtilityLedgerService');
        result.retrieved_context = await UtilityLedgerService.buildRetrievedContext(ragId, result.context);
      } catch (_) { /* no romper la inferencia por el badge */ }

      if (sessionId) {
        result.session_id = sessionId;
      }

      let settledCostCents = 0;
      if (pricingModel === 'paid' && holdRecord) {
        try {
          const settlement = await this.liquidarEscrowPostInferencia(
            holdRecord,
            result,
            rag,
            callerUserId,
            pricePerCall
          );
          settledCostCents = settlement.realCostCents;
        } catch (settleErr) {
          // Fix C2: NO reembolsar si settleHold falla (posible settle ya ejecutado en Postgres)
          settleFailed = true;
          throw settleErr;
        }
      }

      if (sessionId) {
        await this._persistTurnMessages(sessionId, message, result, holdRecord, settledCostCents);
      }

      streamSubject.notifyComplete(result);
    } catch (error) {
      if (settleFailed) {
        console.error(
          `[control_ConsultarChatRAG] settleHold falló tras inferencia exitosa; NO se reembolsa ` +
          `(posible settle ya ejecutado). hold_id=${holdRecord?.id || 'N/A'} ` +
          `user_id=${callerUserId || 'N/A'} error=${error?.message || error}`
        );
      } else if (holdRecord && pricingModel === 'paid') {
        try {
          await this.escrowRepository.refundHold(holdRecord.id);
        } catch (refundErr) {
          console.error('[control_ConsultarChatRAG] Error al reembolsar escrow en catch:', refundErr.message);
        }
      }

      if (sseObserver && sseObserver.headersSent) {
        streamSubject.notifyError(error);
        return;
      }
      if (sseObserver) sseObserver.cleanup();

      return next(error);
    }
  }

  /**
   * GET /api/rags/:id/sessions — lista las sesiones de chat del usuario para un RAG.
   */
  async listarSesiones(userId, ragId) {
    try {
      return await ChatSession.listByUserAndRag(userId, ragId, 50, { supabase: this.supabase });
    } catch (error) {
      const err = new Error(`Error listando sesiones de chat: ${error.message}`);
      err.statusCode = 500;
      throw err;
    }
  }

  /**
   * GET /api/rags/:id/sessions/:sessionId/messages — lista mensajes de una sesión verificando propiedad.
   */
  async obtenerMensajesSesion(userId, ragId, sessionId) {
    let session = null;
    try {
      session = await ChatSession.findByIdAndRag(sessionId, ragId, {
        supabase: this.supabase,
        fields: 'id, rag_id, user_id',
      });
    } catch (sessErr) {
      if (sessErr && sessErr.code !== 'PGRST116') {
        const err = new Error(`Error consultando sesión: ${sessErr.message}`);
        err.statusCode = 500;
        throw err;
      }
    }

    if (!session || session.user_id !== userId) {
      const err = new Error('Sesión de chat no encontrada o sin permisos de acceso.');
      err.statusCode = 404;
      throw err;
    }

    try {
      const messages = await ChatMessage.listDetailedBySession(sessionId, 200, {
        supabase: this.supabase,
      });
      return { session, messages: messages || [] };
    } catch (msgErr) {
      const err = new Error(`Error consultando mensajes de sesión: ${msgErr.message}`);
      err.statusCode = 500;
      throw err;
    }
  }

  handleChat = (req, res, next) => this.ejecutarConsulta(req, res, next);

  handleListSessions = async (req, res, next) => {
    try {
      const userId = req.user?.sub || req.user?.id;
      if (!userId) {
        const err = new Error('Usuario no autenticado.');
        err.statusCode = 401;
        return next(err);
      }
      const sessions = await this.listarSesiones(userId, req.params.id);
      return res.status(200).json({ data: sessions });
    } catch (error) {
      return next(error);
    }
  };

  handleGetSessionMessages = async (req, res, next) => {
    try {
      const userId = req.user?.sub || req.user?.id;
      if (!userId) {
        const err = new Error('Usuario no autenticado.');
        err.statusCode = 401;
        return next(err);
      }
      const result = await this.obtenerMensajesSesion(userId, req.params.id, req.params.sessionId);
      return res.status(200).json({ data: result.messages, session: result.session });
    } catch (error) {
      return next(error);
    }
  };
}

const controlConsultarChatRAG = new ControlConsultarChatRAG();

module.exports = {
  ControlConsultarChatRAG,
  controlConsultarChatRAG,
};
