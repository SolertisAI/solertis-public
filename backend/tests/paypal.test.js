/**
 * @file paypal.test.js
 * @description Pruebas de integración de PayPal (Orders API v2 + Webhook).
 *
 * Cubre:
 *  - a) POST /api/paypal/create-order (auth + validación de monto).
 *  - b) POST /api/paypal/capture-order (crédito + insignia + idempotencia).
 *  - c) POST /api/paypal/webhook (firma HS256 válida/inválida + idempotencia).
 *  - d) PayPalService.badgeForAmount (mapeo $20/$50/$300 → insignia).
 */

'use strict';

process.env.NODE_ENV = 'test';
process.env.PAYPAL_CLIENT_ID = 'test-client-id';
process.env.PAYPAL_CLIENT_SECRET = 'test-client-secret';
process.env.PAYPAL_WEBHOOK_ID = 'WEBHOOK123';
process.env.PAYPAL_WEBHOOK_SECRET = 'wh-secret';
process.env.PAYPAL_ENV = 'live';

const crypto = require('node:crypto');
const request = require('supertest');
const app = require('../index');
const supabase = require('../lib/supabase');

// ── Helpers JWT ──────────────────────────────────────────────────────────────
const createTestJwt = (payload) => {
  const header = Buffer.from(JSON.stringify({ alg: 'RS256', typ: 'JWT' })).toString('base64url');
  const body = Buffer.from(JSON.stringify(payload)).toString('base64url');
  return `${header}.${body}.fake_signature`;
};

const JWT_ADMIN = createTestJwt({ sub: 'user-admin', role: 'Tecnico', username: 'Admin' });
const JWT_CONSUMIDOR = createTestJwt({ sub: 'user-consumer', role: 'Consumidor', username: 'Consumer' });

// ── CRC-32 (mismo algoritmo que PayPalService para firmar webhooks) ──────────
function crc32(str) {
  const table = [];
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) {
      c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    table[n] = c;
  }
  const bytes = Buffer.from(str, 'utf8');
  let crc = 0 ^ -1;
  for (let i = 0; i < bytes.length; i++) {
    crc = (crc >>> 8) ^ table[(crc ^ bytes[i]) & 0xff];
  }
  return (crc ^ -1) >>> 0;
}

function webhookSignature({ transmissionId, timestamp, rawBody }) {
  const crc = crc32(rawBody);
  return crypto
    .createHmac('sha256', process.env.PAYPAL_WEBHOOK_SECRET)
    .update(`${transmissionId}|${timestamp}|${process.env.PAYPAL_WEBHOOK_ID}|${crc}`)
    .digest('base64');
}

// ── Mock de Supabase ─────────────────────────────────────────────────────────
jest.mock('../lib/supabase', () => {
  const mockDb = {
    users: [
      { id: 'user-admin', username: 'Admin', email: 'admin@test.com', preferred_role: 'Tecnico', credits: 500 },
      { id: 'user-consumer', username: 'Consumer', email: 'consumer@test.com', preferred_role: 'Consumidor', credits: 10 },
    ],
    transactions: [],
    audit_logs: [],
    user_badges: [],
    paypal_payments: [],
  };

  class MockQueryBuilder {
    constructor(tableName) {
      this.tableName = tableName;
      this.filters = [];
      this.insertData = null;
      this.updateData = null;
      this.mode = null; // 'single' | 'maybeSingle'
    }

    select() { return this; }
    eq(field, value) { this.filters.push({ field, value }); return this; }
    single() { this.mode = 'single'; return this; }
    maybeSingle() { this.mode = 'maybeSingle'; return this; }
    order() { return this; }
    insert(data) { this.insertData = data; return this; }
    update(data) { this.updateData = data; return this; }

    async then(resolve) {
      try {
        let result = { data: null, error: null };
        if (!mockDb[this.tableName]) mockDb[this.tableName] = [];
        const table = mockDb[this.tableName];

        if (this.insertData) {
          const items = Array.isArray(this.insertData) ? this.insertData : [this.insertData];
          const inserted = items.map((item) => {
            const newItem = { id: item.id || `mock-${Math.random().toString(36).substr(2, 9)}`, created_at: new Date().toISOString(), ...item };
            table.push(newItem);
            return newItem;
          });
          result.data = Array.isArray(this.insertData) ? inserted : inserted[0];
        } else if (this.updateData) {
          let filtered = [...table];
          for (const f of this.filters) {
            filtered = filtered.filter((item) => item[f.field] == f.value);
          }
          filtered.forEach((item) => Object.assign(item, this.updateData));
          result.data = filtered;
        } else {
          let filtered = [...table];
          for (const f of this.filters) {
            filtered = filtered.filter((item) => item[f.field] == f.value);
          }
          if (this.mode === 'single' || this.mode === 'maybeSingle') {
            result.data = filtered.length > 0 ? filtered[0] : null;
            if (!result.data && this.mode === 'single') {
              result.error = { code: 'PGRST116', message: 'No rows found' };
            }
          } else {
            result.data = filtered;
          }
        }
        resolve(result);
      } catch (err) {
        resolve({ data: null, error: err });
      }
    }
  }

  return {
    auth: {
      getUser: jest.fn(async (token) => {
        if (token === 'invalid-token') {
          return { data: { user: null }, error: new Error('Invalid token') };
        }
        try {
          const parts = token.split('.');
          const payload = JSON.parse(Buffer.from(parts[1], 'base64url').toString('utf-8'));
          return { data: { user: { id: payload.sub, email: payload.username + '@test.com', user_metadata: { role: payload.role } } }, error: null };
        } catch (err) {
          return { data: { user: null }, error: err };
        }
      }),
    },
    from: jest.fn((tableName) => new MockQueryBuilder(tableName)),
    rpc: jest.fn(async (fnName, params) => {
      if (fnName === 'atomic_deposit') {
        const user = mockDb.users.find((u) => u.id === params.p_user_id);
        if (!user) return { data: null, error: { message: 'Usuario no encontrado' } };
        user.credits = (user.credits || 0) + params.p_amount;
        const txn = {
          id: `tx-${Math.random().toString(36).substr(2, 9)}`,
          user_id: params.p_user_id,
          type: 'deposit',
          amount: params.p_amount,
          description: params.p_description,
          created_at: new Date().toISOString(),
        };
        mockDb.transactions.push(txn);
        return { data: [txn], error: null };
      }
      return { data: null, error: { message: `RPC ${fnName} not mocked` } };
    }),
    __mockDb: mockDb,
  };
});

// ── Mock de fetch (API REST de PayPal) ───────────────────────────────────────
function jsonResponse(data, status = 200) {
  return { ok: status >= 200 && status < 300, status, json: async () => data };
}

beforeAll(() => {
  global.fetch = jest.fn(async (url, _options = {}) => {
    const urlStr = String(url);
    if (urlStr.includes('/v1/oauth2/token')) {
      return jsonResponse({ access_token: 'test-token', expires_in: 3600 });
    }
    if (urlStr.includes('/v2/checkout/orders/') && urlStr.endsWith('/capture')) {
      return jsonResponse({
        id: 'ORDER123',
        status: 'COMPLETED',
        purchase_units: [
          {
            payments: {
              captures: [
                {
                  id: 'CAPTURE123',
                  status: 'COMPLETED',
                  amount: { currency_code: 'USD', value: '20.00' },
                  supplementary_data: { related_ids: { order_id: 'ORDER123' } },
                },
              ],
            },
          },
        ],
      });
    }
    if (urlStr.includes('/v2/checkout/orders')) {
      return jsonResponse({ id: 'ORDER123', status: 'CREATED' });
    }
    return jsonResponse({ message: 'unexpected fetch url', name: 'UNEXPECTED' }, 500);
  });
});

afterAll(() => {
  global.fetch.mockRestore?.();
});

beforeEach(() => {
  const mock = require('../lib/supabase');
  const paypalController = require('../controllers/PayPalController');
  paypalController.__clearInMemoryStateForTests?.();
  mock.__mockDb.users = [
    { id: 'user-admin', username: 'Admin', email: 'admin@test.com', preferred_role: 'Tecnico', credits: 500 },
    { id: 'user-consumer', username: 'Consumer', email: 'consumer@test.com', preferred_role: 'Consumidor', credits: 10 },
  ];
  mock.__mockDb.transactions.length = 0;
  mock.__mockDb.audit_logs.length = 0;
  mock.__mockDb.user_badges.length = 0;
  mock.__mockDb.paypal_payments.length = 0;
  global.fetch.mockClear?.();
});

describe('POST /api/paypal/create-order', () => {
  it('debe responder 401 sin token de autenticación', async () => {
    const res = await request(app).post('/api/paypal/create-order').send({ amount: 20 });
    expect(res.status).toBe(401);
  });

  it('debe crear la orden y registrar la intención de pago', async () => {
    const res = await request(app)
      .post('/api/paypal/create-order')
      .set('Authorization', `Bearer ${JWT_ADMIN}`)
      .send({ amount: 20 });

    expect(res.status).toBe(201);
    expect(res.body.data.id).toBe('ORDER123');

    const mock = require('../lib/supabase');
    const row = mock.__mockDb.paypal_payments.find((p) => p.paypal_order_id === 'ORDER123');
    expect(row).toBeDefined();
    expect(row.user_id).toBe('user-admin');
    expect(row.amount).toBe(20);
    expect(row.status).toBe('CREATED');
  });

  it.each([
    ['cero', 0],
    ['negativo', -50],
    ['no numérico', 'abc'],
    ['null', null],
    ['undefined', undefined],
  ])('debe responder 400 si amount es %s', async (_label, amount) => {
    const body = amount === undefined ? {} : { amount };
    const res = await request(app)
      .post('/api/paypal/create-order')
      .set('Authorization', `Bearer ${JWT_ADMIN}`)
      .send(body);

    expect(res.status).toBe(400);
  });
});

describe('POST /api/paypal/capture-order', () => {
  it('debe responder 401 sin token', async () => {
    const res = await request(app).post('/api/paypal/capture-order').send({ orderId: 'ORDER123' });
    expect(res.status).toBe(401);
  });

  it('debe acreditar créditos y otorgar la insignia según el monto capturado', async () => {
    const mock = require('../lib/supabase');

    // 1. Crear orden (registra la intención).
    await request(app)
      .post('/api/paypal/create-order')
      .set('Authorization', `Bearer ${JWT_ADMIN}`)
      .send({ amount: 20 });

    // 2. Capturar la orden.
    const res = await request(app)
      .post('/api/paypal/capture-order')
      .set('Authorization', `Bearer ${JWT_ADMIN}`)
      .send({ orderId: 'ORDER123' });

    expect(res.status).toBe(200);
    expect(res.body.data.success).toBe(true);
    expect(res.body.data.capturedAmount).toBe(20);
    expect(res.body.data.badgeType).toBe('CONTRIBUIDOR');

    const admin = mock.__mockDb.users.find((u) => u.id === 'user-admin');
    expect(admin.credits).toBe(520); // 500 + 20

    const badge = mock.__mockDb.user_badges.find((b) => b.user_id === 'user-admin' && b.badge_type === 'CONTRIBUIDOR');
    expect(badge).toBeDefined();

    const row = mock.__mockDb.paypal_payments.find((p) => p.paypal_order_id === 'ORDER123');
    expect(row.status).toBe('CAPTURED');
  });

  it('debe ser idempotente: una segunda captura no duplica créditos', async () => {
    const mock = require('../lib/supabase');

    await request(app)
      .post('/api/paypal/create-order')
      .set('Authorization', `Bearer ${JWT_ADMIN}`)
      .send({ amount: 20 });

    await request(app)
      .post('/api/paypal/capture-order')
      .set('Authorization', `Bearer ${JWT_ADMIN}`)
      .send({ orderId: 'ORDER123' });

    const res = await request(app)
      .post('/api/paypal/capture-order')
      .set('Authorization', `Bearer ${JWT_ADMIN}`)
      .send({ orderId: 'ORDER123' });

    expect(res.status).toBe(200);
    expect(res.body.data.alreadyCaptured).toBe(true);

    const admin = mock.__mockDb.users.find((u) => u.id === 'user-admin');
    expect(admin.credits).toBe(520); // sigue en 520, no 540

    const deposits = mock.__mockDb.transactions.filter((t) => t.user_id === 'user-admin');
    expect(deposits.length).toBe(1);
  });

  it('debe rechazar con 403 si otro usuario intenta capturar una orden ajena (anti-IDOR)', async () => {
    const mock = require('../lib/supabase');

    await request(app)
      .post('/api/paypal/create-order')
      .set('Authorization', `Bearer ${JWT_ADMIN}`)
      .send({ amount: 20 });

    const res = await request(app)
      .post('/api/paypal/capture-order')
      .set('Authorization', `Bearer ${JWT_CONSUMIDOR}`)
      .send({ orderId: 'ORDER123' });

    expect(res.status).toBe(403);
    const consumer = mock.__mockDb.users.find((u) => u.id === 'user-consumer');
    expect(consumer.credits).toBe(10); // sin cambios
  });

  it('debe rechazar con 400 un orderId con caracteres de path traversal', async () => {
    const res = await request(app)
      .post('/api/paypal/capture-order')
      .set('Authorization', `Bearer ${JWT_ADMIN}`)
      .send({ orderId: '../v1/oauth2/token' });

    expect(res.status).toBe(400);
  });

  it('debe rechazar con 400 si PayPal devuelve estado PENDING o moneda distinta de USD', async () => {
    const mock = require('../lib/supabase');

    await request(app)
      .post('/api/paypal/create-order')
      .set('Authorization', `Bearer ${JWT_ADMIN}`)
      .send({ amount: 20 });

    global.fetch.mockImplementationOnce(async () =>
      jsonResponse({
        id: 'ORDER123',
        status: 'PENDING',
        purchase_units: [
          {
            payments: {
              captures: [
                { id: 'CAP_PEND', status: 'PENDING', amount: { currency_code: 'USD', value: '20.00' } },
              ],
            },
          },
        ],
      })
    );

    const res = await request(app)
      .post('/api/paypal/capture-order')
      .set('Authorization', `Bearer ${JWT_ADMIN}`)
      .send({ orderId: 'ORDER123' });

    expect(res.status).toBe(400);
    const admin = mock.__mockDb.users.find((u) => u.id === 'user-admin');
    expect(admin.credits).toBe(500);
  });

  it('debe devolver 409 si la RPC atomic_claim_paypal_order indica que otra instancia está capturando', async () => {
    const mock = require('../lib/supabase');
    mock.rpc.mockImplementationOnce(async (fnName) => {
      if (fnName === 'atomic_claim_paypal_order') {
        return { data: { claimed: false, status: 'CAPTURING', owner_id: 'user-admin', amount: 20 }, error: null };
      }
      return { data: null, error: null };
    });

    const res = await request(app)
      .post('/api/paypal/capture-order')
      .set('Authorization', `Bearer ${JWT_ADMIN}`)
      .send({ orderId: 'ORDER123' });

    expect(res.status).toBe(409);
    const admin = mock.__mockDb.users.find((u) => u.id === 'user-admin');
    expect(admin.credits).toBe(500);
  });
});

describe('POST /api/paypal/webhook', () => {
  const transmissionId = 'trans-123';
  const freshTimestamp = () => new Date().toISOString();
  const rawBody = JSON.stringify({
    event_type: 'PAYMENT.CAPTURE.COMPLETED',
    resource: {
      id: 'CAPTURE123',
      status: 'COMPLETED',
      amount: { currency_code: 'USD', value: '20.00' },
      supplementary_data: { related_ids: { order_id: 'ORDER123' } },
    },
  });

  it('debe responder 401 con firma inválida', async () => {
    const res = await request(app)
      .post('/api/paypal/webhook')
      .set('Content-Type', 'application/json')
      .set('paypal-auth-algo', 'HS256')
      .set('paypal-transmission-id', transmissionId)
      .set('paypal-transmission-time', freshTimestamp())
      .set('paypal-transmission-sig', 'invalid-signature')
      .send(rawBody);

    expect(res.status).toBe(401);
  });

  it('debe rechazar con 401 un webhook con timestamp expirado (anti-replay)', async () => {
    const expiredTs = '2020-01-01T00:00:00Z';
    const signature = webhookSignature({ transmissionId, timestamp: expiredTs, rawBody });

    const res = await request(app)
      .post('/api/paypal/webhook')
      .set('Content-Type', 'application/json')
      .set('paypal-auth-algo', 'HS256')
      .set('paypal-transmission-id', transmissionId)
      .set('paypal-transmission-time', expiredTs)
      .set('paypal-transmission-sig', signature)
      .send(rawBody);

    expect(res.status).toBe(401);
  });

  it('debe acreditar con firma válida y ser idempotente', async () => {
    const mock = require('../lib/supabase');

    // Crear la orden primero (el webhook resuelve el usuario vía paypal_payments).
    await request(app)
      .post('/api/paypal/create-order')
      .set('Authorization', `Bearer ${JWT_ADMIN}`)
      .send({ amount: 20 });

    const timestamp = freshTimestamp();
    const signature = webhookSignature({ transmissionId, timestamp, rawBody });

    const res = await request(app)
      .post('/api/paypal/webhook')
      .set('Content-Type', 'application/json')
      .set('paypal-auth-algo', 'HS256')
      .set('paypal-transmission-id', transmissionId)
      .set('paypal-transmission-time', timestamp)
      .set('paypal-transmission-sig', signature)
      .send(rawBody);

    expect(res.status).toBe(200);
    expect(res.body.received).toBe(true);

    const admin = mock.__mockDb.users.find((u) => u.id === 'user-admin');
    expect(admin.credits).toBe(520);

    // Segunda entrega del mismo webhook: no duplica créditos.
    await request(app)
      .post('/api/paypal/webhook')
      .set('Content-Type', 'application/json')
      .set('paypal-auth-algo', 'HS256')
      .set('paypal-transmission-id', transmissionId)
      .set('paypal-transmission-time', timestamp)
      .set('paypal-transmission-sig', signature)
      .send(rawBody);

    const adminAfter = mock.__mockDb.users.find((u) => u.id === 'user-admin');
    expect(adminAfter.credits).toBe(520);
  });

  it('debe responder 401 con algoritmo de firma desconocido', async () => {
    const res = await request(app)
      .post('/api/paypal/webhook')
      .set('Content-Type', 'application/json')
      .set('paypal-auth-algo', 'UNKNOWN')
      .set('paypal-transmission-sig', 'whatever')
      .send(rawBody);

    expect(res.status).toBe(401);
  });

  it('debe responder 401 con RSA y certificado de dominio no-PayPal o HTTP inseguro (guard SSRF)', async () => {
    const res = await request(app)
      .post('/api/paypal/webhook')
      .set('Content-Type', 'application/json')
      .set('paypal-auth-algo', 'SHA256withRSA')
      .set('paypal-transmission-id', transmissionId)
      .set('paypal-transmission-time', freshTimestamp())
      .set('paypal-cert-url', 'https://evil.example.com/cert.pem')
      .set('paypal-transmission-sig', 'whatever')
      .send(rawBody);

    expect(res.status).toBe(401);

    const resHttp = await request(app)
      .post('/api/paypal/webhook')
      .set('Content-Type', 'application/json')
      .set('paypal-auth-algo', 'SHA256withRSA')
      .set('paypal-transmission-id', transmissionId)
      .set('paypal-transmission-time', freshTimestamp())
      .set('paypal-cert-url', 'http://api.paypal.com/cert.pem')
      .set('paypal-transmission-sig', 'whatever')
      .send(rawBody);

    expect(resHttp.status).toBe(401);
  });
});

describe('PayPalService.badgeForAmount', () => {
  const paypalService = require('../services/PayPalService');

  it('debe mapear $20 → CONTRIBUIDOR, $50 → INVERSOR, $300 → DIGNATARIO', () => {
    expect(paypalService.badgeForAmount(20)).toBe('CONTRIBUIDOR');
    expect(paypalService.badgeForAmount(50)).toBe('INVERSOR');
    expect(paypalService.badgeForAmount(300)).toBe('DIGNATARIO');
  });

  it('debe devolver null para montos que no son nivel de insignia', () => {
    expect(paypalService.badgeForAmount(10)).toBeNull();
    expect(paypalService.badgeForAmount(100)).toBeNull();
  });
});
