/**
 * @file errorHandler.test.js
 * @description Pruebas unitarias para el middleware errorHandler.
 */

'use strict';

process.env.NODE_ENV = 'test';

const errorHandler = require('../middleware/errorHandler');
const { QuotaExceededError } = require('../lib/errors');

const createMocks = (path = '/test') => {
  const jsonPayload = {};
  const req = { path };
  const res = {
    statusCode: 500,
    status: jest.fn().mockReturnThis(),
    json: jest.fn().mockImplementation((data) => { Object.assign(jsonPayload, data); }),
  };
  const next = jest.fn();
  return { req, res, next, jsonPayload };
};

describe('Middleware: errorHandler', () => {
  it('debe devolver la estructura con las claves requeridas', () => {
    const { req, res, next, jsonPayload } = createMocks('/api/rags');
    const err = new Error('Algo salió mal');
    err.statusCode = 422;

    errorHandler(err, req, res, next);

    expect(res.status).toHaveBeenCalledWith(422);
    expect(jsonPayload).toHaveProperty('message');
    expect(jsonPayload).toHaveProperty('statusCode');
    expect(jsonPayload).toHaveProperty('timestamp');
    // En test mode incluye path y detail
    expect(jsonPayload).toHaveProperty('path');
    expect(jsonPayload).toHaveProperty('detail');
  });

  it('debe usar statusCode 500 si el error no tiene statusCode propio', () => {
    const { req, res, next, jsonPayload } = createMocks('/api/test');
    const err = new Error('Error sin statusCode');

    errorHandler(err, req, res, next);

    expect(res.status).toHaveBeenCalledWith(500);
    expect(jsonPayload.statusCode).toBe(500);
  });

  it('debe reflejar el mensaje de error', () => {
    const { req, res, next, jsonPayload } = createMocks('/api/rags');
    const err = new Error('Recurso no encontrado');
    err.statusCode = 404;

    errorHandler(err, req, res, next);

    expect(jsonPayload.message).toBe('Recurso no encontrado');
  });

  it('debe incluir el path de la request en modo test', () => {
    const { req, res, next, jsonPayload } = createMocks('/api/rags/42/chat');
    const err = new Error('Not found');
    err.statusCode = 404;

    errorHandler(err, req, res, next);

    expect(jsonPayload.path).toBe('/api/rags/42/chat');
  });

  it('debe incluir un timestamp en formato ISO 8601 válido', () => {
    const { req, res, next, jsonPayload } = createMocks('/api/rags');
    const err = new Error('Test');
    err.statusCode = 400;

    errorHandler(err, req, res, next);

    const parsed = new Date(jsonPayload.timestamp);
    expect(parsed.toISOString()).toBe(jsonPayload.timestamp);
  });

  it('debe manejar un error sin mensaje usando mensaje por defecto', () => {
    const { req, res, next, jsonPayload } = createMocks('/api/rags');
    const err = {};

    errorHandler(err, req, res, next);

    expect(jsonPayload.statusCode).toBe(500);
    expect(typeof jsonPayload.message).toBe('string');
    expect(jsonPayload.message.length).toBeGreaterThan(0);
  });

  describe('QuotaExceededError', () => {
    it('debe responder con 429 y los campos de quota', () => {
      const { req, res, next, jsonPayload } = createMocks('/api/rags/42/chat');

      const err = new QuotaExceededError({
        provider: 'gemini',
        retryDelay: 41.57,
        quotaMetrics: ['generate_content_free_tier_input_token_count']
      });

      errorHandler(err, req, res, next);

      expect(res.status).toHaveBeenCalledWith(429);
      expect(jsonPayload.statusCode).toBe(429);
      expect(jsonPayload.code).toBe('QUOTA_EXCEEDED');
      expect(jsonPayload.provider).toBe('gemini');
      expect(jsonPayload.retryDelay).toBe(41.57);
      expect(jsonPayload.quotaMetrics).toEqual(['generate_content_free_tier_input_token_count']);
      expect(jsonPayload).toHaveProperty('timestamp');
    });

    it('debe usar valores por defecto si no se pasan opciones', () => {
      const { req, res, next, jsonPayload } = createMocks('/api/test');
      const err = new QuotaExceededError();

      errorHandler(err, req, res, next);

      expect(res.status).toHaveBeenCalledWith(429);
      expect(jsonPayload.code).toBe('QUOTA_EXCEEDED');
      expect(jsonPayload.provider).toBeNull();
      expect(jsonPayload.retryDelay).toBeNull();
      expect(jsonPayload.quotaMetrics).toEqual([]);
    });
  });

  describe('production mode', () => {
    it('debe ocultar mensajes de error 500+ en producción', () => {
      const originalEnv = process.env.NODE_ENV;
      process.env.NODE_ENV = 'production';
      const freshErrorHandler = require('../middleware/errorHandler');

      const { req, res, next, jsonPayload } = createMocks('/api/secret');
      const err = new Error('DB connection failed at 10.0.0.1:5432');
      err.statusCode = 500;

      freshErrorHandler(err, req, res, next);

      expect(jsonPayload.message).toBe('Error interno del servidor');
      expect(jsonPayload).not.toHaveProperty('path');
      expect(jsonPayload).not.toHaveProperty('detail');

      process.env.NODE_ENV = originalEnv;
      // Clear cached module
      delete require.cache[require.resolve('../middleware/errorHandler')];
    });
  });
});
