'use strict';

/**
 * @file ChatStreamSubject.js
 * @description Patrón Observer / Stream (CU08 — Refactor CU08.md §1–§3, resuelve DT9):
 *   - `IChatStreamObserver`: interfaz con `onToken`, `onComplete`, `onError`
 *   - `ChatStreamSubject`: administra suscriptores y propaga eventos de streaming
 *   - `SSEStreamObserver`: emite eventos `text/event-stream` con `AbortController`
 *     y limpieza determinista de timers/listeners (0 open handles)
 *   - `BufferedJsonObserver`: acumula respuesta para compatibilidad JSON síncrona
 */

const activeStreams = new Set();
const activeObservers = new Set();

/**
 * Cierra ordenadamente todos los streams SSE activos de `/api/rags/:id/chat`.
 */
function closeAllActiveStreams() {
  const observers = Array.from(activeObservers);
  activeObservers.clear();
  for (const observer of observers) {
    try {
      if (!observer.aborted && !observer.ended) {
        observer.aborted = true;
        if (observer.abortController && !observer.abortController.signal.aborted) {
          observer.abortController.abort();
        }
      }
      observer.end();
    } catch (_) {
      /* best-effort shutdown */
    }
  }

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

class IChatStreamObserver {
  onToken(_token) {}
  onComplete(_result) {}
  onError(_error) {}
}

class ChatStreamSubject {
  constructor() {
    /** @type {Set<IChatStreamObserver>} */
    this.observers = new Set();
  }

  subscribe(observer) {
    if (observer) this.observers.add(observer);
    return () => this.unsubscribe(observer);
  }

  unsubscribe(observer) {
    this.observers.delete(observer);
  }

  notifyToken(token) {
    for (const observer of this.observers) {
      if (typeof observer.onToken === 'function') {
        observer.onToken(token);
      }
    }
  }

  notifyComplete(result) {
    for (const observer of this.observers) {
      if (typeof observer.onComplete === 'function') {
        observer.onComplete(result);
      }
    }
  }

  notifyError(error) {
    for (const observer of this.observers) {
      if (typeof observer.onError === 'function') {
        observer.onError(error);
      }
    }
  }
}

class SSEStreamObserver extends IChatStreamObserver {
  /**
   * @param {import('express').Request} req
   * @param {import('express').Response} res
   * @param {object} [options]
   * @param {number} [options.pingIntervalMs=5000] - Intervalo de keep-alive SSE (0 para desactivar)
   */
  constructor(req, res, options = {}) {
    super();
    this.req = req;
    this.res = res;
    this.abortController = new AbortController();
    this.aborted = false;
    this.ended = false;
    this.headersSent = false;
    this.emittedChars = 0;
    this._pingInterval = null;
    this._pingIntervalMs = options.pingIntervalMs !== undefined ? options.pingIntervalMs : 5000;

    this._onClose = () => {
      if (!this.ended) {
        this.aborted = true;
        if (!this.abortController.signal.aborted) {
          this.abortController.abort();
        }
        this.cleanup();
      }
    };

    this._onResTerminated = () => {
      this._unregisterStream();
    };

    if (this.req && typeof this.req.on === 'function') {
      this.req.on('close', this._onClose);
    }
  }

  _registerStream() {
    if (this.res) {
      activeStreams.add(this.res);
      if (typeof this.res.on === 'function') {
        this.res.on('close', this._onResTerminated);
        this.res.on('finish', this._onResTerminated);
      }
    }
    activeObservers.add(this);
  }

  _unregisterStream() {
    if (this.res) {
      activeStreams.delete(this.res);
      if (typeof this.res.removeListener === 'function') {
        this.res.removeListener('close', this._onResTerminated);
        this.res.removeListener('finish', this._onResTerminated);
      }
    }
    activeObservers.delete(this);
  }

  get signal() {
    return this.abortController.signal;
  }

  /**
   * Inicializa las cabeceras SSE (`text/event-stream`) e inicia el keep-alive ping.
   */
  openStream() {
    if (this.headersSent || this.aborted || this.ended) return;
    this.headersSent = true;

    if (typeof this.res.setHeader === 'function') {
      this.res.setHeader('Content-Type', 'text/event-stream');
      this.res.setHeader('Cache-Control', 'no-cache');
      this.res.setHeader('Connection', 'keep-alive');
      this.res.setHeader('X-Accel-Buffering', 'no');
    }
    if (typeof this.res.flushHeaders === 'function') {
      this.res.flushHeaders();
    }

    this._registerStream();

    if (this._pingIntervalMs > 0) {
      this._pingInterval = setInterval(() => {
        if (!this.aborted && !this.ended && typeof this.res.write === 'function') {
          this.res.write(': ping\n\n');
        }
      }, this._pingIntervalMs);
      if (typeof this._pingInterval.unref === 'function') {
        this._pingInterval.unref();
      }
    }
  }

  onToken(token) {
    if (this.aborted || this.ended || !token) return;
    if (!this.headersSent) this.openStream();
    this.emittedChars += String(token).length;
    if (typeof this.res.write === 'function') {
      this.res.write(`event: token\ndata: ${JSON.stringify({ token })}\n\n`);
    }
  }

  onComplete(result) {
    if (this.ended) return;
    if (!this.headersSent && !this.aborted) this.openStream();

    if (!this.aborted && typeof this.res.write === 'function') {
      this.res.write(`event: complete\ndata: ${JSON.stringify({ message: 'Inferencia exitosa.', data: result })}\n\n`);
      this.res.write('data: [DONE]\n\n');
    }
    this.end();
  }

  onError(error) {
    if (this.ended) return;
    const statusCode = error?.statusCode || 500;
    const message = error?.message || 'Error en inferencia RAG';

    if (!this.headersSent && !this.aborted) {
      this.cleanup();
      this.ended = true;
      return;
    }

    if (!this.aborted && typeof this.res.write === 'function') {
      this.res.write(`event: error\ndata: ${JSON.stringify({ error: message, statusCode })}\n\n`);
    }
    this.end();
  }

  cleanup() {
    if (this._pingInterval) {
      clearInterval(this._pingInterval);
      this._pingInterval = null;
    }
    if (this.req && typeof this.req.removeListener === 'function') {
      this.req.removeListener('close', this._onClose);
    }
    this._unregisterStream();
  }

  end() {
    if (this.ended) return;
    this.ended = true;
    this.cleanup();
    if (typeof this.res.end === 'function') {
      this.res.end();
    }
  }
}

class BufferedJsonObserver extends IChatStreamObserver {
  /**
   * @param {import('express').Response} [res]
   */
  constructor(res = null) {
    super();
    this.res = res;
    this.tokens = [];
    this.result = null;
    this.error = null;
    this.completed = false;
  }

  onToken(token) {
    if (token) this.tokens.push(token);
  }

  onComplete(result) {
    this.result = result;
    this.completed = true;
    if (this.res && typeof this.res.status === 'function' && typeof this.res.json === 'function') {
      this.res.status(200).json({ message: 'Inferencia exitosa.', data: result });
    }
  }

  onError(error) {
    this.error = error;
  }
}

ChatStreamSubject.closeAllActiveStreams = closeAllActiveStreams;
SSEStreamObserver.closeAllActiveStreams = closeAllActiveStreams;

module.exports = {
  IChatStreamObserver,
  ChatStreamSubject,
  SSEStreamObserver,
  BufferedJsonObserver,
  closeAllActiveStreams,
};
