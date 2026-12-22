/**
 * @file walletDeposit.test.js
 * @description Pruebas de seguridad para POST /api/wallet/deposit.
 *
 * Regresión del hueco de seguridad: cualquier usuario autenticado podía
 * auto-depositarse créditos ilimitados sin pagar (no había pasarela de pagos).
 * Ahora el depósito queda restringido a administradores reales vía
 * `adminAuthMiddleware` (header `x-admin-password`, el mismo del panel admin),
 * y el monto se valida estricto (número finito > 0 y <= 1_000_000).
 *
 * Cubre:
 *  - a) Autenticación (JWT) y gate de admin (x-admin-password).
 *  - b) Depósito exitoso con credenciales de admin.
 *  - c) amount inválido (0, negativo, no numérico, NaN, Infinity, > límite) -> 400.
 */

'use strict';

process.env.NODE_ENV = 'test';
process.env.ADMIN_PANEL_PASSWORD = 'test-admin-pass';

const request = require('supertest');
const app = require('../index');
const supabase = require('../lib/supabase');

// ── Helpers para JWT (patrón de campaign.test.js / api_key_chat.test.js) ─────
const createTestJwt = (payload) => {
  const header = Buffer.from(JSON.stringify({ alg: 'RS256', typ: 'JWT' })).toString('base64url');
  const body = Buffer.from(JSON.stringify(payload)).toString('base64url');
  return `${header}.${body}.fake_signature`;
};

const JWT_ADMIN = createTestJwt({ sub: 'user-admin', role: 'Tecnico', username: 'Admin' });
const JWT_CONSUMIDOR = createTestJwt({ sub: 'user-consumer', role: 'Consumidor', username: 'Consumer' });

const ADMIN_PASSWORD = 'test-admin-pass';

// ── Mock de Supabase (patrón de campaign.test.js) ─────────────────────────────
jest.mock('../lib/supabase', () => {
  const mockDb = {
    users: [
      { id: 'user-admin', username: 'Admin', preferred_role: 'Tecnico', credits: 500 },
      { id: 'user-consumer', username: 'Consumer', preferred_role: 'Consumidor', credits: 10 },
    ],
    admin_roles: [
      { user_id: 'user-admin', role: 'SUPER_ADMIN', mfa_required: false, is_active: true },
    ],
    transactions: [],
    audit_logs: [],
  };

  class MockQueryBuilder {
    constructor(tableName) {
      this.tableName = tableName;
      this.filters = [];
      this.insertData = null;
      this.isSingle = false;
    }

    select() { return this; }
    eq(field, value) {
      this.filters.push({ field, value });
      return this;
    }
    single() {
      this.isSingle = true;
      return this;
    }
    insert(data) {
      this.insertData = data;
      return this;
    }

    async then(resolve) {
      try {
        let result = { data: null, error: null };
        const table = mockDb[this.tableName];
        if (!table) {
          mockDb[this.tableName] = [];
          resolve({ data: null, error: null });
          return;
        }

        if (this.insertData) {
          const items = Array.isArray(this.insertData) ? this.insertData : [this.insertData];
          const inserted = items.map((item) => {
            const newItem = { id: item.id || `mock-${Math.random().toString(36).substr(2, 9)}`, created_at: new Date().toISOString(), ...item };
            table.push(newItem);
            return newItem;
          });
          result.data = Array.isArray(this.insertData) ? inserted : inserted[0];
        } else {
          let filtered = [...table];
          for (const filter of this.filters) {
            filtered = filtered.filter((item) => item[filter.field] == filter.value);
          }
          if (this.isSingle) {
            result.data = filtered.length > 0 ? filtered[0] : null;
            if (!result.data) result.error = { code: 'PGRST116', message: 'No rows found' };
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

beforeEach(() => {
  const mock = require('../lib/supabase');
  mock.__mockDb.users = [
    { id: 'user-admin', username: 'Admin', preferred_role: 'Tecnico', credits: 500 },
    { id: 'user-consumer', username: 'Consumer', preferred_role: 'Consumidor', credits: 10 },
  ];
  mock.__mockDb.admin_roles = [
    { user_id: 'user-admin', role: 'SUPER_ADMIN', mfa_required: false, is_active: true },
  ];
  mock.__mockDb.transactions.length = 0;
  mock.__mockDb.audit_logs.length = 0;
});

describe('POST /api/wallet/deposit — Seguridad del depósito', () => {
  describe('a) Autenticación y gate de admin (JWT + admin_roles RBAC)', () => {
    it('debe responder 401 si no se envía token de autenticación (incluso con x-admin-password)', async () => {
      const res = await request(app)
        .post('/api/wallet/deposit')
        .set('x-admin-password', ADMIN_PASSWORD)
        .send({ amount: 100 });

      expect(res.status).toBe(401);
    });

    it('debe responder 401 si el token es inválido', async () => {
      const res = await request(app)
        .post('/api/wallet/deposit')
        .set('Authorization', 'Bearer invalid-token')
        .send({ amount: 100 });

      expect(res.status).toBe(401);
    });

    it('debe responder 403 si el usuario autenticado no tiene fila activa en admin_roles (incluso con x-admin-password)', async () => {
      const res = await request(app)
        .post('/api/wallet/deposit')
        .set('Authorization', `Bearer ${JWT_CONSUMIDOR}`)
        .set('x-admin-password', ADMIN_PASSWORD)
        .send({ amount: 100 });

      expect(res.status).toBe(403);
      expect(res.body.code).toBe('ADMIN_ROLE_REQUIRED');
    });

    it('debe responder 403 MFA_REQUIRED si admin_roles exige MFA y el JWT es AAL1', async () => {
      const mock = require('../lib/supabase');
      mock.__mockDb.admin_roles = [
        { user_id: 'user-admin', role: 'SUPER_ADMIN', mfa_required: true, is_active: true },
      ];

      const res = await request(app)
        .post('/api/wallet/deposit')
        .set('Authorization', `Bearer ${JWT_ADMIN}`)
        .send({ amount: 100 });

      expect(res.status).toBe(403);
      expect(res.body.code).toBe('MFA_REQUIRED');
    });

    it('no debe modificar créditos ni registrar transacciones cuando el usuario no es admin', async () => {
      const mock = require('../lib/supabase');
      const before = mock.__mockDb.users.find((u) => u.id === 'user-consumer').credits;

      const res = await request(app)
        .post('/api/wallet/deposit')
        .set('Authorization', `Bearer ${JWT_CONSUMIDOR}`)
        .send({ amount: 999999 });

      expect(res.status).toBe(403);
      const after = mock.__mockDb.users.find((u) => u.id === 'user-consumer').credits;
      expect(after).toBe(before);
      expect(mock.__mockDb.transactions.length).toBe(0);
    });

    it('debe seguir exigiendo admin_roles aunque se envíe X-Active-Role (no hay bypass por rol)', async () => {
      const res = await request(app)
        .post('/api/wallet/deposit')
        .set('Authorization', `Bearer ${JWT_CONSUMIDOR}`)
        .set('X-Active-Role', 'Tecnico')
        .send({ amount: 100 });

      expect(res.status).toBe(403);
    });

    it('CORS preflight no expone X-Active-Role ni x-admin-password en Access-Control-Allow-Headers', async () => {
      const res = await request(app)
        .options('/api/wallet/deposit')
        .set('Origin', 'https://www.solertis.dev')
        .set('Access-Control-Request-Method', 'POST');

      const allowed = String(res.headers['access-control-allow-headers'] || '').toLowerCase();
      expect(allowed).not.toContain('x-active-role');
      expect(allowed).not.toContain('x-admin-password');
    });
  });

  describe('b) Depósito exitoso con credenciales de admin', () => {
    it('debe permitir el depósito y acreditar los créditos', async () => {
      const mock = require('../lib/supabase');
      const res = await request(app)
        .post('/api/wallet/deposit')
        .set('Authorization', `Bearer ${JWT_ADMIN}`)
        .send({ amount: 100 });

      expect(res.status).toBe(200);
      expect(res.body.message).toContain('Depósito realizado correctamente');
      expect(res.body.data.transaction).toBeDefined();
      expect(res.body.data.transaction.type).toBe('deposit');
      expect(res.body.data.transaction.amount).toBe(100);

      const admin = mock.__mockDb.users.find((u) => u.id === 'user-admin');
      expect(admin.credits).toBe(600); // 500 + 100

      const txn = mock.__mockDb.transactions.find((t) => t.user_id === 'user-admin' && t.type === 'deposit');
      expect(txn).toBeDefined();
      expect(txn.amount).toBe(100);
    });

    it('debe registrar el depósito en el audit log (WALLET_DEPOSIT)', async () => {
      await request(app)
        .post('/api/wallet/deposit')
        .set('Authorization', `Bearer ${JWT_ADMIN}`)
        .send({ amount: 50 });

      const mock = require('../lib/supabase');
      const log = mock.__mockDb.audit_logs.find((l) => l.action === 'WALLET_DEPOSIT');
      expect(log).toBeDefined();
      expect(log.user_id).toBe('user-admin');
      expect(log.metadata.amount).toBe(50);
    });
  });

  describe('c) Validación del monto (400)', () => {
    it.each([
      ['cero', 0],
      ['negativo', -50],
      ['decimal no válido (string)', 'abc'],
      ['null', null],
      ['undefined (body vacío)', undefined],
      ['superior al límite', 1_000_001],
    ])('debe responder 400 si amount es %s', async (_label, amount) => {
      const body = amount === undefined ? {} : { amount };
      const res = await request(app)
        .post('/api/wallet/deposit')
        .set('Authorization', `Bearer ${JWT_ADMIN}`)
        .send(body);

      expect(res.status).toBe(400);
      // No debe acreditarse nada
      const mock = require('../lib/supabase');
      const admin = mock.__mockDb.users.find((u) => u.id === 'user-admin');
      expect(admin.credits).toBe(500);
      expect(mock.__mockDb.transactions.length).toBe(0);
    });

    it('debe responder 400 si amount es NaN (JSON no puede transportarlo)', async () => {
      // NaN no es JSON válido → express.json falla con 400 en el body-parser.
      const res = await request(app)
        .post('/api/wallet/deposit')
        .set('Authorization', `Bearer ${JWT_ADMIN}`)
        .set('Content-Type', 'application/json')
        .send('{"amount": NaN}');

      expect(res.status).toBe(400);
    });
  });
});

describe('WalletService.deposit — validación server-side (defensa en profundidad)', () => {
  const walletService = require('../services/WalletService');

  it.each([
    ['NaN', NaN],
    ['Infinity', Infinity],
    ['superior al límite', 1_000_001],
  ])('debe lanzar error para amount = %s', async (_label, amount) => {
    await expect(walletService.deposit('user-admin', amount)).rejects.toThrow('El monto del depósito no es válido');
  });

  it('debe lanzar error para amount <= 0', async () => {
    await expect(walletService.deposit('user-admin', 0)).rejects.toThrow('El monto del depósito debe ser mayor a 0');
  });
});
