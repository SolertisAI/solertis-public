/**
 * @file rateLimiter.test.js
 * @description Pruebas unitarias para el middleware rateLimiter.
 */

'use strict';

const rateLimiter = require('../middleware/rateLimiter');

describe('Middleware: rateLimiter', () => {
  it('debe permitir solicitudes si están dentro del límite', async () => {
    const middleware = rateLimiter({ windowMs: 1000, max: 2, enableInTests: true });
    const req = { ip: '1.2.3.4' };
    const res = { setHeader: jest.fn() };
    const next = jest.fn();

    await middleware(req, res, next);
    expect(next).toHaveBeenCalledWith();
    expect(res.setHeader).toHaveBeenCalledWith('X-RateLimit-Limit', 2);
    expect(res.setHeader).toHaveBeenCalledWith('X-RateLimit-Remaining', 1);
  });

  it('debe bloquear solicitudes si exceden el límite', async () => {
    const middleware = rateLimiter({ windowMs: 1000, max: 1, enableInTests: true });
    const req = { ip: '1.2.3.5' };
    const res = { setHeader: jest.fn() };
    const next = jest.fn();

    await middleware(req, res, next); // Primera peticion - permitida
    await middleware(req, res, next); // Segunda peticion - bloqueada
    expect(next).toHaveBeenLastCalledWith(expect.objectContaining({ statusCode: 429 }));
  });

  it('aísla contadores por prefijo (evita colisión cruzada ratelimit:<ip>)', async () => {
    const limiterA = rateLimiter({ windowMs: 60000, max: 1, prefix: 'chat', enableInTests: true });
    const limiterB = rateLimiter({ windowMs: 60000, max: 5, prefix: 'ingest', enableInTests: true });
    const req = { ip: '9.9.9.9' };
    const res = { setHeader: jest.fn() };

    // limiterA agota su cuota (max 1)
    const nextA = jest.fn();
    await limiterA(req, res, nextA);
    await limiterA(req, res, nextA);
    expect(nextA).toHaveBeenLastCalledWith(expect.objectContaining({ statusCode: 429 }));

    // limiterB NO se ve afectado (prefijo distinto)
    const nextB = jest.fn();
    await limiterB(req, res, nextB);
    expect(nextB).toHaveBeenCalledWith();
  });

  it('clearMemoryRateLimits purga solo expiradas y conserva contadores vigentes', async () => {
    const middleware = rateLimiter({ windowMs: 60000, max: 1, enableInTests: true });
    const req = { ip: '10.0.0.1' };
    const res = { setHeader: jest.fn() };
    const next = jest.fn();

    await middleware(req, res, next); // cuenta = 1 (dentro de ventana)
    expect(next).toHaveBeenCalledWith();

    // No debe resetear el contador vigente (antes hacía Map.clear()).
    rateLimiter.clearMemoryRateLimits();

    next.mockClear();
    await middleware(req, res, next); // cuenta = 2 > max 1
    expect(next).toHaveBeenLastCalledWith(expect.objectContaining({ statusCode: 429 }));
  });
});
