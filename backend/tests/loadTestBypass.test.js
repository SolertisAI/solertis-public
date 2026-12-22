'use strict';

const {
  isLoadTestBypassEnabled,
  isLoadTestBypassRequest,
  shouldBypassCache,
  loadTestBypassMiddleware,
} = require('../lib/loadTestBypass');
const ipPreLimiter = require('../middleware/ipPreLimiter');
const rateLimiter = require('../middleware/rateLimiter');
const { CatalogReadCacheProxy } = require('../proxies/CatalogReadCacheProxy');

const VALID_SECRET = 'solertis-load-test-secret-2026';

describe('loadTestBypass (fail-closed)', () => {
  const originalEnv = { ...process.env };

  afterEach(() => {
    process.env = { ...originalEnv };
    ipPreLimiter.clear();
  });

  it('permanece deshabilitado por defecto sin env vars', () => {
    delete process.env.ALLOW_LOAD_TEST_BYPASS;
    delete process.env.LOAD_TEST_SECRET;

    expect(isLoadTestBypassEnabled()).toBe(false);
    expect(isLoadTestBypassRequest({ headers: { 'x-bypass-cache': VALID_SECRET } })).toBe(false);
  });

  it('rechaza secretos menores a 16 caracteres', () => {
    process.env.ALLOW_LOAD_TEST_BYPASS = 'true';
    process.env.LOAD_TEST_SECRET = 'short-secret';

    expect(isLoadTestBypassEnabled()).toBe(false);
    expect(isLoadTestBypassRequest({ headers: { 'x-bypass-cache': 'short-secret' } })).toBe(false);
  });

  it('rechaza requests con header incorrecto o ausente aunque esté habilitado', () => {
    process.env.ALLOW_LOAD_TEST_BYPASS = 'true';
    process.env.LOAD_TEST_SECRET = VALID_SECRET;

    expect(isLoadTestBypassEnabled()).toBe(true);
    expect(isLoadTestBypassRequest({ headers: {} })).toBe(false);
    expect(isLoadTestBypassRequest({ headers: { 'x-bypass-cache': 'wrong-secret-value-1234' } })).toBe(false);
    expect(isLoadTestBypassRequest({ headers: { 'x-bypass-cache': VALID_SECRET } })).toBe(true);
  });

  it('propaga bypass por AsyncLocalStorage y saltea CatalogReadCacheProxy sin tocar Redis', async () => {
    process.env.ALLOW_LOAD_TEST_BYPASS = 'true';
    process.env.LOAD_TEST_SECRET = VALID_SECRET;

    const fakeCache = {
      get: jest.fn().mockResolvedValue({ from: 'redis' }),
      setEx: jest.fn().mockResolvedValue(true),
    };
    const proxy = new CatalogReadCacheProxy({ cache: fakeCache });
    const req = { headers: { 'x-bypass-cache': VALID_SECRET } };
    const res = { setHeader: jest.fn() };

    let result;
    await new Promise((resolve, reject) => {
      loadTestBypassMiddleware(req, res, async () => {
        try {
          expect(shouldBypassCache()).toBe(true);
          expect(req.loadTestBypass).toBe(true);
          expect(res.setHeader).toHaveBeenCalledWith('X-Load-Test-Bypass', 'active');
          result = await proxy.getOrFetchTopTrending(4, async () => [{ id: 'fresh-db' }]);
          resolve();
        } catch (err) {
          reject(err);
        }
      });
    });

    expect(result).toEqual([{ id: 'fresh-db' }]);
    expect(fakeCache.get).not.toHaveBeenCalled();
    expect(fakeCache.setEx).not.toHaveBeenCalled();
    expect(shouldBypassCache()).toBe(false);
  });

  it('saltea ipPreLimiter cuando el request trae el header autorizado', () => {
    process.env.ALLOW_LOAD_TEST_BYPASS = 'true';
    process.env.LOAD_TEST_SECRET = VALID_SECRET;

    const limiter = ipPreLimiter({ windowMs: 60000, max: 1, enableInTests: true });
    const res = { setHeader: jest.fn() };
    const nextNormal = jest.fn();
    const nextBlocked = jest.fn();
    const nextBypass = jest.fn();

    limiter({ ip: '1.2.3.4', headers: {} }, res, nextNormal);
    limiter({ ip: '1.2.3.4', headers: {} }, res, nextBlocked);
    limiter({ ip: '1.2.3.4', headers: { 'x-bypass-cache': VALID_SECRET } }, res, nextBypass);

    expect(nextNormal).toHaveBeenCalledWith();
    expect(nextBlocked).toHaveBeenCalledWith(expect.objectContaining({ statusCode: 429 }));
    expect(nextBypass).toHaveBeenCalledWith();
  });

  it('saltea rateLimiter cuando el request trae el header autorizado', async () => {
    process.env.ALLOW_LOAD_TEST_BYPASS = 'true';
    process.env.LOAD_TEST_SECRET = VALID_SECRET;

    const limiter = rateLimiter({ windowMs: 60000, max: 1, prefix: 'test-bypass', enableInTests: true });
    const res = { setHeader: jest.fn() };
    const nextNormal = jest.fn();
    const nextBlocked = jest.fn();
    const nextBypass = jest.fn();

    await limiter({ ip: '5.6.7.8', headers: {} }, res, nextNormal);
    await limiter({ ip: '5.6.7.8', headers: {} }, res, nextBlocked);
    await limiter({ ip: '5.6.7.8', headers: { 'x-bypass-cache': VALID_SECRET } }, res, nextBypass);

    expect(nextNormal).toHaveBeenCalledWith();
    expect(nextBlocked).toHaveBeenCalledWith(expect.objectContaining({ statusCode: 429 }));
    expect(nextBypass).toHaveBeenCalledWith();
  });
});
