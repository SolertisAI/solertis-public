/**
 * Middleware: errorHandler
 *
 * Manejador de errores global para Express. Intercepta cualquier error
 * propagado con `next(error)` y devuelve una respuesta JSON.
 *
 * En producción omite detalles internos (path, stack).
 */

"use strict";

const { QuotaExceededError } = require('../lib/errors');
const logger = require('../lib/logger');

/**
 * @param {Error} err - El objeto de error capturado.
 * @param {import('express').Request} req
 * @param {import('express').Response} res
 * @param {import('express').NextFunction} next
 */
const errorHandler = (err, req, res, next) => {
  const statusCode = err.statusCode || 500;
  const isDev = process.env.NODE_ENV === 'development' || process.env.NODE_ENV === 'test';

  // Mensaje: en producción, no filtrar detalles internos de DB/LLM
  let message = err.message || "Error interno del servidor";
  if (!isDev && statusCode >= 500) {
    message = "Error interno del servidor";
  }

  logger.error({ err, path: req.path, statusCode }, 'Error procesado por el middleware global');

  const response = {
    message,
    statusCode,
    timestamp: new Date().toISOString(),
  };

  if (err.code) {
    response.code = err.code;
  }
  if (err.apiKeyInvalid) {
    response.apiKeyInvalid = err.apiKeyInvalid;
  }
  if (err instanceof QuotaExceededError) {
    response.code = err.code;
    response.provider = err.provider;
    response.retryDelay = err.retryDelay;
    response.quotaMetrics = err.quotaMetrics;
  }
  // Solo en dev/test: exponer path y detalles
  if (isDev) {
    response.path = req.path;
    response.detail = err.message;
  }

  res.status(statusCode).json(response);
};

module.exports = errorHandler;
