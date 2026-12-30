'use strict';

/**
 * @file ResponseStrategies.js
 * @description Patrón Strategy (CU11 — Refactor CU11.md §1–§3) para entrega de
 *   respuestas del Gateway OpenAI-Compatible (`/v1/chat/completions`):
 *   - `IResponseDeliveryStrategy`
 *   - `SSEStreamStrategy`: emite chunks `chat.completion.chunk`, keep-alive ping
 *     cada 5s con `clearInterval` garantizado (0 open handles), maneja `AbortController`
 *     y registra aborto vía `ObservationRecorderService.recordFromRagChatAborted`.
 *   - `JSONResponseStrategy`: entrega `chat.completion` único con metering real.
 */

const logger = require('../../lib/logger');

const DEFAULT_KEEP_ALIVE_MS = 5000;
const activeStreams = new Set();

class IResponseDeliveryStrategy {
  async executeAndDeliver(_res, _req, _targetCall, _adapter, _model, _meta) {
    throw new Error('IResponseDeliveryStrategy.executeAndDeliver() debe ser implementado por la subclase.');
  }
}

class SSEStreamStrategy extends IResponseDeliveryStrategy {
  /**
   * @param {object} [options]
   * @param {number} [options.keepAliveMs=5000]
   */
  constructor(options = {}) {
    super();
    this.keepAliveMs = options.keepAliveMs !== undefined ? options.keepAliveMs : DEFAULT_KEEP_ALIVE_MS;
  }

  /**
   * Inicia el keep-alive SSE cada 5s (con `unref()` para no bloquear teardown).
   */
  startKeepAlivePing(res, isAbortedFn) {
    if (this.keepAliveMs <= 0) return null;
    const interval = setInterval(() => {
      if (!isAbortedFn() && typeof res.write === 'function') {
        res.write(': ping\n\n');
      }
    }, this.keepAliveMs);
    if (typeof interval.unref === 'function') {
      interval.unref();
    }
    return interval;
  }

  /**
   * Registra observación abortada S8 (best-effort) cuando el cliente cierra el stream SSE.
   */
  handleClientAbort(ragId, userId, message) {
    if (!ragId) return;
    try {
      const ObservationRecorderService = require('../ObservationRecorderService');
      ObservationRecorderService.recordFromRagChatAborted(
        { entryPoint: 'openai_compat', userId, message },
        ragId
      );
    } catch (_) {
      /* best-effort, nunca debe romper el cierre */
    }
  }

  /**
   * Cierra ordenadamente todos los streams SSE activos de `/v1/chat/completions`.
   */
  static closeAllActiveStreams() {
    const streams = Array.from(activeStreams);
    activeStreams.clear();
    for (const res of streams) {
      try {
        if (res && !res.writableEnded && typeof res.end === 'function') {
          res.end();
        }
      } catch (_) {
        /* best-effort shutdown */
      }
    }
  }

  /**
   * Ejecuta la inferencia en modo streaming SSE OpenAI-compatible.
   */
  async executeAndDeliver(res, req, targetCall, adapter, model, meta = {}) {
    if (typeof res.setHeader === 'function') {
      res.setHeader('Content-Type', 'text/event-stream');
      res.setHeader('Cache-Control', 'no-cache');
      res.setHeader('Connection', 'keep-alive');
      res.setHeader('X-Accel-Buffering', 'no');
    }
    if (typeof res.flushHeaders === 'function') {
      res.flushHeaders();
    }

    const unregisterStream = () => {
      if (res) {
        activeStreams.delete(res);
        if (typeof res.removeListener === 'function') {
          res.removeListener('close', unregisterStream);
          res.removeListener('finish', unregisterStream);
        }
      }
    };
    if (res) {
      activeStreams.add(res);
      if (typeof res.on === 'function') {
        res.on('close', unregisterStream);
        res.on('finish', unregisterStream);
      }
    }

    let clientAborted = false;
    let emittedChars = 0;
    let hasErrorOccurred = false;
    let inferenceResult = null;
    const abortController = new AbortController();

    const onClose = () => {
      clientAborted = true;
      if (!abortController.signal.aborted) {
        abortController.abort();
      }
    };

    if (req && typeof req.on === 'function') {
      req.on('close', onClose);
    }

    const pingInterval = this.startKeepAlivePing(res, () => clientAborted);

    const onToken = (token) => {
      if (!clientAborted && token) {
        emittedChars += String(token).length;
        const chunk = adapter.toOpenAIStreamChunk(model, token);
        if (typeof res.write === 'function') {
          res.write(`data: ${JSON.stringify(chunk)}\n\n`);
        }
      }
    };

    try {
      inferenceResult = await targetCall({
        stream: true,
        onToken,
        signal: abortController.signal,
      });

      if (!clientAborted && typeof res.write === 'function') {
        res.write('data: [DONE]\n\n');
      }
    } catch (err) {
      hasErrorOccurred = true;
      logger.error({ err }, '[SSEStreamStrategy] Error mid-stream');
      if (!clientAborted && typeof res.write === 'function') {
        res.write(`data: ${JSON.stringify({ error: { message: err.message, type: 'server_error' } })}\n\n`);
      }
    } finally {
      if (pingInterval) clearInterval(pingInterval);
      if (req && typeof req.removeListener === 'function') {
        req.removeListener('close', onClose);
      }
      unregisterStream();
      if (clientAborted && meta.isRagModel && meta.ragId) {
        this.handleClientAbort(meta.ragId, meta.callerUserId, meta.userMessage);
      }
      if (typeof res.end === 'function') {
        res.end();
      }
    }

    const usage = adapter.computeUsageMetrics(
      inferenceResult,
      meta.userMessage || '',
      inferenceResult?.answer || '',
      emittedChars
    );

    return {
      emittedChars,
      hasErrorOccurred,
      clientAborted,
      promptTokens: usage.promptTokens,
      completionTokens: usage.completionTokens,
      totalTokens: usage.totalTokens,
      responsePayload: null,
    };
  }
}

class JSONResponseStrategy extends IResponseDeliveryStrategy {
  /**
   * Ejecuta la inferencia en modo síncrono y entrega `chat.completion` JSON.
   */
  async executeAndDeliver(res, _req, targetCall, adapter, model, meta = {}) {
    const inferenceResult = await targetCall({ stream: false });
    const answerText = typeof inferenceResult === 'string'
      ? inferenceResult
      : (inferenceResult?.answer || '');

    const emittedChars = answerText.length;
    const usage = adapter.computeUsageMetrics(
      typeof inferenceResult === 'object' ? inferenceResult : null,
      meta.userMessage || '',
      answerText,
      emittedChars
    );

    const responsePayload = adapter.toOpenAIChatCompletion(model, answerText, usage);
    res.status(200).json(responsePayload);

    return {
      emittedChars,
      hasErrorOccurred: false,
      clientAborted: false,
      promptTokens: usage.promptTokens,
      completionTokens: usage.completionTokens,
      totalTokens: usage.totalTokens,
      responsePayload,
    };
  }
}

module.exports = {
  IResponseDeliveryStrategy,
  SSEStreamStrategy,
  JSONResponseStrategy,
  DEFAULT_KEEP_ALIVE_MS,
  closeAllActiveStreams: SSEStreamStrategy.closeAllActiveStreams,
};
