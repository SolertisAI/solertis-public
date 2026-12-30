'use strict';

/**
 * @file llm/shared.js
 * @description Utilidades compartidas por todos los providers LLM.
 *
 * - fetchWithRetry: fetch con reintentos ante fallos de red.
 * - toQuotaExceededError: parsea errores HTTP de cuota/rate-limit.
 */

const { QuotaExceededError } = require('../../lib/errors');

const DEFAULT_LLM_REQUEST_TIMEOUT_MS = 45000;
const DEFAULT_LLM_STREAM_IDLE_TIMEOUT_MS = 30000;
const MAX_TIMEOUT_RETRIES = 1;

const createTimeoutError = (message) => {
    const err = new Error(message);
    err.name = 'TimeoutError';
    return err;
};

const createAbortError = (message = 'The operation was aborted.') => {
    const err = new Error(message);
    err.name = 'AbortError';
    return err;
};

const abortableDelay = (ms, signal) => new Promise((resolve, reject) => {
    if (signal?.aborted) {
        return reject(signal.reason || createAbortError());
    }
    const timer = setTimeout(() => {
        if (signal) signal.removeEventListener('abort', onAbort);
        resolve();
    }, ms);
    const onAbort = () => {
        clearTimeout(timer);
        reject(signal.reason || createAbortError());
    };
    if (signal) {
        signal.addEventListener('abort', onAbort, { once: true });
    }
});

/**
 * Ejecuta fetch con reintentos ante fallos de red transitorios (DNS, TCP, timeout).
 * - Usa siempre globalThis.fetch nativo (Node 22).
 * - Respeta options.signal (cancelación del cliente => 0 reintentos).
 * - Aplica AbortSignal.timeout(timeoutMs) por intento y limita reintentos por timeout a 1 máximo.
 *
 * @param {string} url
 * @param {object} [options={}] - Opciones de fetch (soporta timeoutMs y signal).
 * @param {number} [retries=3]
 * @param {number} [delay=2000] - Delay base en ms (se multiplica por attempt).
 * @returns {Promise<Response>}
 */
const fetchWithRetry = async (url, options = {}, retries = 3, delay = 2000) => {
    const {
        signal: callerSignal,
        timeoutMs: optionTimeoutMs,
        idleTimeoutMs: _idleTimeoutMs,
        ...fetchOptions
    } = options || {};

    const timeoutMs = Number(optionTimeoutMs ?? process.env.LLM_REQUEST_TIMEOUT_MS) || DEFAULT_LLM_REQUEST_TIMEOUT_MS;
    const maxAttempts = Math.max(1, Number(retries) || 1);
    let timeoutRetries = 0;

    for (let attempt = 1; attempt <= maxAttempts; attempt++) {
        if (callerSignal?.aborted) {
            throw callerSignal.reason || createAbortError();
        }

        const timeoutSignal = AbortSignal.timeout(timeoutMs);
        const combinedSignal = callerSignal
            ? AbortSignal.any([callerSignal, timeoutSignal])
            : timeoutSignal;

        try {
            return await globalThis.fetch(url, { ...fetchOptions, signal: combinedSignal });
        } catch (err) {
            if (callerSignal?.aborted) {
                throw err;
            }

            const isTimeout = timeoutSignal.aborted || err?.name === 'TimeoutError';
            if (err?.name === 'AbortError' && !isTimeout) {
                throw err;
            }

            if (isTimeout) {
                timeoutRetries += 1;
                if (timeoutRetries > MAX_TIMEOUT_RETRIES || attempt === maxAttempts) {
                    throw err;
                }
            } else if (attempt === maxAttempts) {
                throw err;
            }

            console.warn(`[LLM] Fetch failed (${attempt}/${maxAttempts}): ${err.message}. Retrying in ${delay * attempt}ms...`);
            await abortableDelay(delay * attempt, callerSignal);
        }
    }
};

/**
 * Parsea el body de una respuesta HTTP no-OK y construye un QuotaExceededError
 * si el error es de cuota (429 / RESOURCE_EXHAUSTED). Si no, retorna null.
 *
 * @param {string} errBody  Texto del body de error.
 * @param {string} provider Nombre del proveedor.
 * @param {number} status   Código de estado HTTP.
 * @returns {QuotaExceededError|null}
 */
const toQuotaExceededError = (errBody, provider, status) => {
    if (status !== 429 && status !== 403) return null;

    try {
        const parsed = JSON.parse(errBody);
        const errorObj = parsed.error || parsed;
        const statusField = errorObj.status || '';
        const message = errorObj.message || '';

        const isQuota = status === 429
            || statusField === 'RESOURCE_EXHAUSTED'
            || /quota|rate\s*limit|resource\s*exhausted/i.test(message);

        if (!isQuota) return null;

        let retryDelay = null;
        const quotaMetrics = [];

        if (Array.isArray(errorObj.details)) {
            for (const detail of errorObj.details) {
                if (detail['@type']?.includes('RetryInfo') && detail.retryDelay) {
                    const match = detail.retryDelay.match(/^(\d+(?:\.\d+)?)s$/);
                    if (match) retryDelay = parseFloat(match[1]);
                }
                if (detail['@type']?.includes('QuotaFailure') && Array.isArray(detail.violations)) {
                    for (const v of detail.violations) {
                        quotaMetrics.push(v.quotaMetric || v);
                    }
                }
            }
        }

        return new QuotaExceededError({
            message: `Cuota excedida en ${provider}. Reintenta en ${retryDelay ?? '?'}s.`,
            provider,
            retryDelay,
            quotaMetrics
        });
    } catch {
        return null;
    }
};

/**
 * Streaming fetch que parsea Server-Sent Events (SSE) en caliente.
 * Soporta formatos OpenAI (choices[0].delta.content), Gemini (candidates[0].content.parts[0].text)
 * y el marcador [DONE].
 *
 * @param {string} url
 * @param {object} options - Opciones de fetch (headers, body, signal, etc.)
 * @param {function(string):void} onToken - Callback por cada token recibido
 * @returns {Promise<void>}
 */
async function fetchStream(url, options = {}, onToken) {
  const {
    signal: callerSignal,
    timeoutMs: optionTimeoutMs,
    idleTimeoutMs: optionIdleTimeoutMs,
    ...fetchOptions
  } = options || {};

  const connectTimeoutMs = Number(optionTimeoutMs ?? process.env.LLM_REQUEST_TIMEOUT_MS) || DEFAULT_LLM_REQUEST_TIMEOUT_MS;
  const idleMs = Number(optionIdleTimeoutMs ?? process.env.LLM_STREAM_IDLE_TIMEOUT_MS) || DEFAULT_LLM_STREAM_IDLE_TIMEOUT_MS;

  const streamController = new AbortController();
  const onCallerAbort = () => {
    streamController.abort(callerSignal.reason || createAbortError('LLM stream aborted by caller'));
  };

  if (callerSignal) {
    if (callerSignal.aborted) {
      onCallerAbort();
    } else {
      callerSignal.addEventListener('abort', onCallerAbort, { once: true });
    }
  }

  let connectTimer = setTimeout(() => {
    streamController.abort(createTimeoutError(`LLM stream connection timed out after ${connectTimeoutMs}ms`));
  }, connectTimeoutMs);

  let idleTimer = null;
  let reader = null;
  let completedCleanly = false;

  const clearConnectTimer = () => {
    if (connectTimer !== null) {
      clearTimeout(connectTimer);
      connectTimer = null;
    }
  };

  const clearIdleTimer = () => {
    if (idleTimer !== null) {
      clearTimeout(idleTimer);
      idleTimer = null;
    }
  };

  const readWithIdleTimeout = () => new Promise((resolve, reject) => {
    let settled = false;

    const cleanup = () => {
      clearIdleTimer();
      streamController.signal.removeEventListener('abort', onStreamAbort);
    };

    const fail = (err) => {
      if (settled) return;
      settled = true;
      cleanup();
      reject(err);
    };

    const onStreamAbort = () => {
      fail(streamController.signal.reason || createAbortError('LLM stream aborted'));
    };

    if (streamController.signal.aborted) {
      return onStreamAbort();
    }

    streamController.signal.addEventListener('abort', onStreamAbort, { once: true });

    idleTimer = setTimeout(() => {
      const timeoutErr = createTimeoutError(`LLM stream idle timeout after ${idleMs}ms`);
      streamController.abort(timeoutErr);
      Promise.resolve(reader.cancel(timeoutErr)).catch(() => {});
      fail(timeoutErr);
    }, idleMs);

    reader.read().then(
      (result) => {
        if (settled) return;
        settled = true;
        cleanup();
        resolve(result);
      },
      (err) => {
        fail(streamController.signal.aborted && streamController.signal.reason
          ? streamController.signal.reason
          : err);
      }
    );
  });

  try {
    let response;
    try {
      response = await globalThis.fetch(url, { ...fetchOptions, signal: streamController.signal });
    } catch (err) {
      if (streamController.signal.aborted && streamController.signal.reason) {
        throw streamController.signal.reason;
      }
      throw err;
    } finally {
      clearConnectTimer();
    }

    if (!response.ok) {
      const errorText = await response.text();
      throw new Error(`HTTP Error ${response.status}: ${errorText}`);
    }

    if (!response.body) {
      throw new Error('LLM stream response has no body');
    }

    reader = response.body.getReader();
    const decoder = new TextDecoder('utf-8');
    let buffer = '';

    while (true) {
      const { done, value } = await readWithIdleTimeout();
      if (done) {
        completedCleanly = true;
        break;
      }
      if (streamController.signal.aborted) {
        throw streamController.signal.reason || createAbortError('LLM stream aborted');
      }

      buffer += decoder.decode(value, { stream: true });
      const lines = buffer.split('\n');
      buffer = lines.pop() || '';

      for (const line of lines) {
        const trimmed = line.trim();
        if (!trimmed || trimmed.startsWith(':')) continue;
        if (trimmed === 'data: [DONE]') {
          completedCleanly = true;
          return;
        }

        if (trimmed.startsWith('data: ')) {
          try {
            const json = JSON.parse(trimmed.slice(6));
            const token = json.choices?.[0]?.delta?.content
              || json.candidates?.[0]?.content?.parts?.[0]?.text || '';
            if (token && onToken) onToken(token);
          } catch (_) {}
        }
      }
    }
  } finally {
    clearConnectTimer();
    clearIdleTimer();
    if (callerSignal) {
      callerSignal.removeEventListener('abort', onCallerAbort);
    }
    if (reader) {
      if (!completedCleanly) {
        await Promise.resolve(reader.cancel()).catch(() => {});
      }
      if (typeof reader.releaseLock === 'function') {
        reader.releaseLock();
      }
    }
  }
}

module.exports = { fetchWithRetry, fetchStream, toQuotaExceededError };
