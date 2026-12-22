/**
 * @file paypal-env.test.js
 * @description Resolución del entorno de PayPal (sandbox vs live).
 *
 * Regresión del bug que dejaba el botón de PayPal inservible en producción:
 * `PAYPAL_ENV` valía "live" (o faltaba) mientras las credenciales eran de
 * sandbox, así que el backend llamaba a la API live, PayPal respondía
 * `invalid_client`, `createOrder` fallaba y la ventana de checkout se cerraba
 * al instante con un genérico "PayPal no está disponible en este momento".
 */

'use strict';

process.env.NODE_ENV = 'test';
process.env.PAYPAL_CLIENT_ID = 'sandbox-client-id';
process.env.PAYPAL_CLIENT_SECRET = 'sandbox-client-secret';

const LIVE_BASE = 'https://api-m.paypal.com';
const SANDBOX_BASE = 'https://api-m.sandbox.paypal.com';

const jsonResponse = (body, status = 200) => ({
  ok: status >= 200 && status < 300,
  status,
  json: async () => body,
});

const invalidClient = () =>
  jsonResponse({ error: 'invalid_client', error_description: 'Client Authentication failed' }, 401);

describe('PayPalService · resolución del entorno', () => {
  let originalFetch;

  beforeEach(() => {
    originalFetch = global.fetch;
    jest.resetModules();
  });

  afterEach(() => {
    global.fetch = originalFetch;
    jest.resetModules();
    delete process.env.PAYPAL_ENV;
  });

  it('corrige el entorno cuando PAYPAL_ENV no coincide con las credenciales', async () => {
    process.env.PAYPAL_ENV = 'live'; // declarado MAL a propósito (credenciales de sandbox)

    const calls = [];
    global.fetch = jest.fn(async (url) => {
      const target = String(url);
      calls.push(target);
      return target.startsWith(LIVE_BASE) ? invalidClient() : jsonResponse({ access_token: 'tok', expires_in: 3600 });
    });

    const service = require('../services/PayPalService');
    await service.getAccessToken();

    expect(calls[0]).toContain(LIVE_BASE); // respeta lo declarado en el primer intento
    expect(calls[1]).toContain(SANDBOX_BASE); // y corrige al detectar invalid_client

    expect(service.getDeclaredEnv()).toBe('live');
    expect(service.getActiveEnv()).toBe('sandbox');
    expect(service.getApiBase()).toBe(SANDBOX_BASE);
    expect(service.getEnvOverrideNote()).toMatch(/no coincide con las credenciales/);
    expect(service.isEnvResolved()).toBe(true);
  });

  it('NO cambia de entorno ante un fallo que no sea invalid_client (red / 5xx)', async () => {
    process.env.PAYPAL_ENV = 'live';

    global.fetch = jest.fn(async () => jsonResponse({ error: 'server_error' }, 500));

    const service = require('../services/PayPalService');
    await expect(service.getAccessToken()).rejects.toThrow(/Error de autenticación PayPal \(live\)/);

    expect(global.fetch).toHaveBeenCalledTimes(1); // no se probó el entorno alterno
    expect(service.getActiveEnv()).toBe('live');
  });

  it('detecta el entorno desde las credenciales cuando PAYPAL_ENV no está definido', async () => {
    delete process.env.PAYPAL_ENV; // el hosting no la define

    const calls = [];
    global.fetch = jest.fn(async (url) => {
      calls.push(String(url));
      return jsonResponse({ access_token: 'tok', expires_in: 3600 });
    });

    const service = require('../services/PayPalService');
    await service.getAccessToken();

    expect(service.getDeclaredEnv()).toBeNull();
    expect(service.getActiveEnv()).toBe('sandbox'); // default seguro: nunca live a ciegas
    expect(calls).toHaveLength(1);
    expect(calls[0]).toContain(SANDBOX_BASE);
  });

  it('warmUp no lanza ni llama a la red si faltan credenciales', async () => {
    const { PAYPAL_CLIENT_ID: id, PAYPAL_CLIENT_SECRET: secret } = process.env;
    delete process.env.PAYPAL_CLIENT_ID;
    delete process.env.PAYPAL_CLIENT_SECRET;

    global.fetch = jest.fn();

    try {
      const service = require('../services/PayPalService');
      expect(service.isConfigured()).toBe(false);
      await expect(service.warmUp()).resolves.toBeUndefined();
      expect(global.fetch).not.toHaveBeenCalled();
    } finally {
      process.env.PAYPAL_CLIENT_ID = id;
      process.env.PAYPAL_CLIENT_SECRET = secret;
    }
  });
});
