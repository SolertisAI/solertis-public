'use strict';

/**
 * @file llm/shared.js
 * @description Utilidades compartidas por todos los providers LLM.
 *
 * - fetchWithRetry: fetch con reintentos ante fallos de red.
 * - toQuotaExceededError: parsea errores HTTP de cuota/rate-limit.
 */

let fetch = globalThis.fetch;
try {
    fetch = require('cross-fetch');
} catch {
    fetch = globalThis.fetch;
}
const { QuotaExceededError } = require('../../lib/errors');

/**
 * Ejecuta fetch con reintentos ante fallos de red transitorios (DNS, TCP, timeout).
 * Respeta AbortError para no reintentar si la petición fue cancelada.
 *
 * @param {string} url
 * @param {object} options - Opciones de fetch.
 * @param {number} [retries=3]
 * @param {number} [delay=2000] - Delay base en ms (se multiplica por attempt).
 * @returns {Promise<Response>}
 */
const fetchWithRetry = async (url, options, retries = 3, delay = 2000) => {
    for (let attempt = 1; attempt <= retries; attempt++) {
        try {
            return await fetch(url, options);
        } catch (err) {
            if (err.name === 'AbortError') throw err;
            if (attempt === retries) throw err;
            console.warn(`[LLM] Fetch failed (${attempt}/${retries}): ${err.message}. Retrying in ${delay * attempt}ms...`);
            await new Promise(r => setTimeout(r, delay * attempt));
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
  const response = await fetch(url, options);
  if (!response.ok) {
    const errorText = await response.text();
    throw new Error(`HTTP Error ${response.status}: ${errorText}`);
  }

  const reader = response.body.getReader();
  const decoder = new TextDecoder('utf-8');
  let buffer = '';

  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    if (options.signal?.aborted) break;

    buffer += decoder.decode(value, { stream: true });
    const lines = buffer.split('\n');
    buffer = lines.pop() || '';

    for (const line of lines) {
      const trimmed = line.trim();
      if (!trimmed || trimmed.startsWith(':')) continue;
      if (trimmed === 'data: [DONE]') return;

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
}

module.exports = { fetchWithRetry, fetchStream, toQuotaExceededError };
