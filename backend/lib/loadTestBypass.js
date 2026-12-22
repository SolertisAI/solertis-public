'use strict';

/**
 * @file loadTestBypass.js
 * @description Mecanismo único y fail-closed para pruebas de carga (k6) controladas.
 *
 * Permite saltear caché Redis (`CatalogReadCacheProxy`, `DistributedApiKeyCacheProxy`,
 * `DocFeedbackService`) y rate limiters (`ipPreLimiter`, `rateLimiter`) ÚNICAMENTE
 * cuando se cumplen las tres condiciones simultáneamente:
 *   1. `process.env.ALLOW_LOAD_TEST_BYPASS === 'true'`
 *   2. `process.env.LOAD_TEST_SECRET` tiene al menos 16 caracteres
 *   3. El request incluye el header `X-Bypass-Cache` coincidiendo en tiempo constante
 *
 * Para desactivarlo al terminar las pruebas basta eliminar `ALLOW_LOAD_TEST_BYPASS`
 * (y `LOAD_TEST_SECRET`) en Render.
 */

const crypto = require('node:crypto');
const { AsyncLocalStorage } = require('node:async_hooks');

const BYPASS_HEADER = 'x-bypass-cache';
const MIN_SECRET_LENGTH = 16;

const bypassStorage = new AsyncLocalStorage();

/**
 * @returns {boolean}
 */
function isLoadTestBypassEnabled() {
  if (process.env.ALLOW_LOAD_TEST_BYPASS !== 'true') return false;
  const secret = process.env.LOAD_TEST_SECRET;
  return typeof secret === 'string' && secret.trim().length >= MIN_SECRET_LENGTH;
}

/**
 * Comparación en tiempo constante para evitar timing attacks sobre `LOAD_TEST_SECRET`.
 * @param {string} provided
 * @param {string} expected
 * @returns {boolean}
 */
function safeEqual(provided, expected) {
  const a = Buffer.from(String(provided), 'utf8');
  const b = Buffer.from(String(expected), 'utf8');
  if (a.length !== b.length) return false;
  return crypto.timingSafeEqual(a, b);
}

/**
 * Evalúa si un request HTTP entrante está autorizado para bypass de carga.
 * @param {import('express').Request} req
 * @returns {boolean}
 */
function isLoadTestBypassRequest(req) {
  if (!req) return false;
  if (req.loadTestBypass === true) return true;
  if (!isLoadTestBypassEnabled()) return false;

  const headerValue = req.headers && (req.headers[BYPASS_HEADER] || req.headers['X-Bypass-Cache']);
  if (typeof headerValue !== 'string' || headerValue.length === 0) return false;

  return safeEqual(headerValue.trim(), process.env.LOAD_TEST_SECRET.trim());
}

/**
 * Indica si el contexto asíncrono actual tiene activo el bypass de caché.
 * @returns {boolean}
 */
function shouldBypassCache() {
  const store = bypassStorage.getStore();
  return Boolean(store && store.bypassCache === true);
}

/**
 * Middleware Express que propaga el flag de bypass por `AsyncLocalStorage`.
 * Debe montarse ANTES de `ipPreLimiter` y de los routers.
 */
function loadTestBypassMiddleware(req, res, next) {
  if (!isLoadTestBypassRequest(req)) {
    return next();
  }

  req.loadTestBypass = true;
  res.setHeader('X-Load-Test-Bypass', 'active');
  return bypassStorage.run({ bypassCache: true }, () => next());
}

/**
 * Helper para tests unitarios: ejecuta `fn` con el contexto de bypass activo.
 * @template T
 * @param {() => T} fn
 * @returns {T}
 */
function runWithBypassContext(fn) {
  return bypassStorage.run({ bypassCache: true }, fn);
}

module.exports = {
  BYPASS_HEADER,
  MIN_SECRET_LENGTH,
  isLoadTestBypassEnabled,
  isLoadTestBypassRequest,
  shouldBypassCache,
  loadTestBypassMiddleware,
  runWithBypassContext,
};
