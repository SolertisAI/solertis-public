/**
 * @file authorize.test.js
 * @description Pruebas del middleware authorize (jerarquía de roles) + endpoints
 *   endurecidos por T4/T8 del plan de remediación de seguridad:
 *   - POST /api/wallet/deposit exige x-admin-password (401/503 sin él; 200 con él).
 *   - POST /api/campaigns no permite crear campañas sobre un RAG ajeno (403).
 *   - POST /api/campaigns/:id/settle no permite liquidar una campaña ajena (403).
 *   - POST /api/auth/profile exige token (401 sin él); deriva id del token y
 *     no acepta preferred_role.
 */

'use strict';

process.env.NODE_ENV = 'test';
process.env.ADMIN_PANEL_PASSWORD = 'test-admin-password';

const request = require('supertest');
const app = require('../index');
const supabase = require('../lib/supabase');
const authorize = require('../middleware/authorize');

// ── Helpers para JWT (patrón de campaign.test.js / walletDeposit.test.js) ─────
const createTestJwt = (payload) => {
  const header = Buffer.from(JSON.stringify({ alg: 'RS256', typ: 'JWT' })).toString('base64url');
  const body = Buffer.from(JSON.stringify(payload)).toString('base64url');
  return `${header}.${body}.fake_signature`;
};

const JWT_ADMIN = createTestJwt({ sub: 'user-admin', role: 'Tecnico', username: 'Admin' });
const JWT_OTHER = createTestJwt({ sub: 'user-other', role: 'Consumidor', username: 'Other' });
const JWT_NEW = createTestJwt({ sub: 'user-new', role: 'Tecnico', username: 'NewUser' });

const defaultGetUser = async (token) => {
  try {
    const parts = String(token || '').split('.');
    const payload = JSON.parse(Buffer.from(parts[1], 'base64url').toString('utf-8'));
    return { data: { user: { id: payload.sub, email: (payload.username || 'u') + '@test.com', user_metadata: { role: payload.role } } }, error: null };
  } catch (err) {
    return { data: { user: null }, error: err };
  }
};

// ── Mock de Supabase (patrón de campaign.test.js, extendido) ──────────────────
jest.mock('../lib/supabase', () => {
  const seedUsers = () => [
    { id: 'user_1', username: 'u1', preferred_role: 'Tecnico', credits: 500 },
    { id: 'user_2', username: 'u2', preferred_role: 'Tecnico', credits: 500 },
    { id: 'user_3', username: 'u3', preferred_role: 'Consumidor', credits: 10 },
    { id: 'user_4', username: 'u4', preferred_role: 'Tecnico', credits: 500 },
    { id: 'user_5', username: 'u5', preferred_role: 'Consumidor', credits: 10 },
    { id: 'user-admin', username: 'Admin', preferred_role: 'Tecnico', credits: 500 },
    { id: 'user-other', username: 'Other', preferred_role: 'Consumidor', credits: 10 },
  ];

  const mockDb = {
    users: seedUsers(),
    admin_roles: [
      { user_id: 'user-admin', role: 'SUPER_ADMIN', mfa_required: false, is_active: true }
    ],
    rag_nodes: [
      { id: 'rag-admin', creator_id: 'user-admin', title: 'RAG de Admin' }
    ],
    campaigns: [],
    contributions: [],
    transactions: [],
    audit_logs: [],
    rag_configs: [],
    notifications: [],
  };

  class MockQueryBuilder {
    constructor(tableName) {
      this.tableName = tableName;
      this.filters = [];
      this.insertData = null;
      this.updateData = null;
      this.isSingle = false;
      this.isMaybeSingle = false;
      this.isDelete = false;
      this.gteVal = null;
      this.lteVal = null;
    }

    select() { return this; }
    eq(field, value) {
      this.filters.push({ field, value });
      return this;
    }
    in(field, values) {
      this.filters.push({ field, values, in: true });
      return this;
    }
    gte(field, value) {
      this.gteVal = { field, value };
      return this;
    }
    lte(field, value) {
      this.lteVal = { field, value };
      return this;
    }
    single() {
      this.isSingle = true;
      return this;
    }
    maybeSingle() {
      this.isMaybeSingle = true;
      return this;
    }
    insert(data) {
      this.insertData = data;
      return this;
    }
    update(data) {
      this.updateData = data;
      return this;
    }
    delete() {
      this.isDelete = true;
      return this;
    }
    limit() { return this; }
    order() { return this; }

    async then(resolve) {
      try {
        let result = { data: null, error: null };
        let table = mockDb[this.tableName];
        if (!table) {
          mockDb[this.tableName] = [];
          table = mockDb[this.tableName];
        }

        if (this.isDelete) {
          let remaining = [...table];
          for (const filter of this.filters) {
            remaining = remaining.filter(item => item[filter.field] != filter.value);
          }
          mockDb[this.tableName] = remaining;
          result.data = [];
        } else if (this.insertData) {
          const items = Array.isArray(this.insertData) ? this.insertData : [this.insertData];
          // Simular unique violation (23505) si ya existe una fila con el mismo id
          const dup = items.find(item => item.id && table.some(existing => existing.id === item.id));
          if (dup) {
            result = { data: null, error: { code: '23505', message: 'duplicate key value violates unique constraint "users_pkey"' } };
          } else {
            const inserted = items.map(item => {
              const newItem = {
                id: item.id || `mock-${Math.random().toString(36).substr(2, 9)}`,
                created_at: new Date().toISOString(),
                ...item
              };
              table.push(newItem);
              return newItem;
            });
            result.data = Array.isArray(this.insertData) ? inserted : inserted[0];
          }
        } else if (this.updateData) {
          const updatedItems = [];
          table.forEach(item => {
            let match = true;
            for (const filter of this.filters) {
              if (filter.in) {
                if (!filter.values.includes(item[filter.field])) match = false;
              } else if (item[filter.field] != filter.value) {
                match = false;
              }
            }
            if (match) {
              Object.assign(item, this.updateData);
              updatedItems.push(item);
            }
          });
          if (this.isSingle) {
            result.data = updatedItems.length > 0 ? updatedItems[0] : null;
          } else {
            result.data = updatedItems;
          }
        } else {
          let filtered = [...table];
          for (const filter of this.filters) {
            if (filter.in) {
              filtered = filtered.filter(item => filter.values.includes(item[filter.field]));
            } else {
              filtered = filtered.filter(item => item[filter.field] == filter.value);
            }
          }
          if (this.isSingle || this.isMaybeSingle) {
            result.data = filtered.length > 0 ? filtered[0] : null;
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
      getUser: jest.fn(defaultGetUser),
    },
    from: jest.fn((tableName) => new MockQueryBuilder(tableName)),
    rpc: jest.fn((fnName, args) => {
      if (fnName === 'atomic_deposit') {
        const user = mockDb.users.find(u => u.id === args.p_user_id);
        if (!user) return Promise.resolve({ data: null, error: { message: 'Usuario no encontrado' } });
        user.credits = (user.credits || 0) + args.p_amount;
        const txn = {
          id: `tx-${Math.random().toString(36).substr(2, 9)}`,
          user_id: args.p_user_id,
          type: 'deposit',
          amount: args.p_amount,
          description: args.p_description,
          created_at: new Date().toISOString(),
        };
        mockDb.transactions.push(txn);
        return Promise.resolve({ data: [txn], error: null });
      }
      if (fnName === 'atomic_lock_campaign_funds') {
        const user = mockDb.users.find(u => u.id === args.p_creator_id);
        if (user) {
          user.credits -= args.p_amount;
          mockDb.transactions.push({
            user_id: args.p_creator_id,
            amount: -args.p_amount,
            type: 'campaign_lock'
          });
          const campaign = mockDb.campaigns.find(c => c.id === args.p_campaign_id);
          if (campaign) {
            campaign.locked_pool = args.p_amount;
            campaign.status = 'active';
          }
          return Promise.resolve({ data: { success: true }, error: null });
        }
      }
      if (fnName === 'atomic_settle_campaign') {
        const campaign = mockDb.campaigns.find(c => c.id === args.p_campaign_id);
        if (campaign) {
          campaign.locked_pool = 0;
          campaign.status = 'ended';
          args.p_distributions.forEach(d => {
            const u = mockDb.users.find(user => user.id === d.user_id);
            if (u) {
              u.credits += d.amount;
              mockDb.transactions.push({ user_id: d.user_id, amount: d.amount, type: 'campaign_payout' });
            }
          });
          if (args.p_refund > 0) {
            const creator = mockDb.users.find(u => u.id === args.p_creator_id);
            if (creator) {
              creator.credits += args.p_refund;
              mockDb.transactions.push({ user_id: args.p_creator_id, amount: args.p_refund, type: 'campaign_refund' });
            }
          }
          return Promise.resolve({ data: { success: true }, error: null });
        }
      }
      return Promise.resolve({ data: null, error: new Error(`RPC ${fnName} not mocked`) });
    }),
    __mockDb: mockDb,
    __seedUsers: seedUsers,
  };
});

const resetDb = () => {
  const mock = require('../lib/supabase');
  mock.__mockDb.users = mock.__seedUsers();
  mock.__mockDb.admin_roles = [
    { user_id: 'user-admin', role: 'SUPER_ADMIN', mfa_required: false, is_active: true }
  ];
  mock.__mockDb.campaigns = [];
  mock.__mockDb.contributions = [];
  mock.__mockDb.transactions = [];
  mock.__mockDb.audit_logs = [];
  mock.__mockDb.rag_configs = [];
  mock.__mockDb.notifications = [];
  // Restaurar la implementación por defecto de getUser (los tests unitarios la
  // sobrescriben con mockResolvedValue y no debe filtrarse entre tests).
  mock.auth.getUser.mockImplementation(defaultGetUser);
};

beforeEach(() => {
  jest.clearAllMocks();
  resetDb();
});

// ═══════════════════════════════════════════════════════════════════════════
// Middleware: authorize (unit)
// ═══════════════════════════════════════════════════════════════════════════
describe('Middleware: authorize', () => {
  const createMocks = (authHeader = null, activeRole = null) => {
    const headers = {};
    if (authHeader) headers.authorization = authHeader;
    if (activeRole) headers['x-active-role'] = activeRole;

    const req = { headers, path: '/api/rags' };
    const res = { status: jest.fn().mockReturnThis(), json: jest.fn() };
    const next = jest.fn();
    return { req, res, next };
  };

  it('debe llamar next con error 401 si no hay header Authorization', async () => {
    const { req, res, next } = createMocks(null);
    const middleware = authorize();
    await middleware(req, res, next);
    expect(next).toHaveBeenCalledWith(expect.objectContaining({ statusCode: 401 }));
  });

  it('debe llamar next con error 401 si el header no empieza con "Bearer "', async () => {
    const { req, res, next } = createMocks('Basic token123');
    const middleware = authorize();
    await middleware(req, res, next);
    expect(next).toHaveBeenCalledWith(expect.objectContaining({ statusCode: 401 }));
  });

  it('debe llamar next con error 401 si supabase retorna error de autenticación', async () => {
    supabase.auth.getUser.mockResolvedValue({ data: { user: null }, error: new Error('Invalid token') });
    const { req, res, next } = createMocks('Bearer token_falso');
    const middleware = authorize();
    await middleware(req, res, next);
    expect(next).toHaveBeenCalledWith(expect.objectContaining({ statusCode: 401 }));
  });

  it('debe llamar next() sin error con JWT válido y adjuntar req.user sin consultar la tabla users', async () => {
    supabase.auth.getUser.mockResolvedValue({
      data: { user: { id: 'user_1', email: 'a@b.com', user_metadata: { full_name: 'Alice' } } },
      error: null
    });

    const { req, res, next } = createMocks('Bearer token_valido');
    const middleware = authorize();
    await middleware(req, res, next);

    expect(next).toHaveBeenCalledWith();
    expect(req.user).toEqual({
      id: 'user_1',
      sub: 'user_1',
      email: 'a@b.com',
      metadata: { full_name: 'Alice' },
    });
    expect(supabase.from).not.toHaveBeenCalledWith('users');
  });

  it('debe ignorar el header X-Active-Role sin arrojar 403 ni consultar users', async () => {
    supabase.auth.getUser.mockResolvedValue({
      data: { user: { id: 'user_5', email: 'a@b.com', user_metadata: { preferred_role: 'consumidor' } } },
      error: null
    });

    const { req, res, next } = createMocks('Bearer token_valido', 'Tecnico');
    const middleware = authorize();
    await middleware(req, res, next);

    expect(next).toHaveBeenCalledWith();
    expect(req.user.id).toBe('user_5');
    expect(req.user.email).toBe('a@b.com');
    expect(req.user.actualRole).toBeUndefined();
    expect(supabase.from).not.toHaveBeenCalledWith('users');
  });

  it('debe permitir acceso con JWT válido independientemente del preferred_role del usuario', async () => {
    supabase.auth.getUser.mockResolvedValue({
      data: { user: { id: 'user_3', email: 'b@b.com', user_metadata: {} } },
      error: null
    });

    const { req, res, next } = createMocks('Bearer token_valido');
    const middleware = authorize();
    await middleware(req, res, next);

    expect(next).toHaveBeenCalledWith();
    expect(req.user).toEqual({
      id: 'user_3',
      sub: 'user_3',
      email: 'b@b.com',
      metadata: {},
    });
    expect(supabase.from).not.toHaveBeenCalledWith('users');
  });
});

// ═══════════════════════════════════════════════════════════════════════════
// T4 — POST /api/wallet/deposit (gate adminAuthMiddleware — JWT + admin_roles RBAC)
// ═══════════════════════════════════════════════════════════════════════════
describe('T4 — POST /api/wallet/deposit: identidad admin real (JWT + admin_roles RBAC)', () => {
  it('debe responder 401 si no se envía token de autenticación', async () => {
    const res = await request(app)
      .post('/api/wallet/deposit')
      .send({ amount: 100 });

    expect(res.status).toBe(401);
  });

  it('debe responder 403 si el usuario autenticado no tiene fila activa en admin_roles (incluso con x-admin-password)', async () => {
    const res = await request(app)
      .post('/api/wallet/deposit')
      .set('Authorization', `Bearer ${JWT_OTHER}`)
      .set('x-admin-password', 'test-admin-password')
      .send({ amount: 100 });

    expect(res.status).toBe(403);
    expect(res.body.code).toBe('ADMIN_ROLE_REQUIRED');
  });

  it('debe responder 403 MFA_REQUIRED si admin_roles exige MFA y el JWT es AAL1', async () => {
    const mock = require('../lib/supabase');
    mock.__mockDb.admin_roles = [
      { user_id: 'user-admin', role: 'SUPER_ADMIN', mfa_required: true, is_active: true }
    ];

    const res = await request(app)
      .post('/api/wallet/deposit')
      .set('Authorization', `Bearer ${JWT_ADMIN}`)
      .send({ amount: 100 });

    expect(res.status).toBe(403);
    expect(res.body.code).toBe('MFA_REQUIRED');
  });

  it('debe permitir el depósito y acreditar créditos con Bearer JWT + admin_roles activo', async () => {
    const mock = require('../lib/supabase');
    const res = await request(app)
      .post('/api/wallet/deposit')
      .set('Authorization', `Bearer ${JWT_ADMIN}`)
      .send({ amount: 100 });

    expect(res.status).toBe(200);
    expect(res.body.message).toContain('Depósito realizado correctamente');
    expect(res.body.data.transaction.amount).toBe(100);

    const admin = mock.__mockDb.users.find(u => u.id === 'user-admin');
    expect(admin.credits).toBe(600); // 500 + 100
    expect(mock.__mockDb.transactions.some(t => t.user_id === 'user-admin' && t.type === 'deposit')).toBe(true);
  });

  it('debe rechazar el depósito sin acreditar nada cuando el usuario no es admin', async () => {
    const mock = require('../lib/supabase');
    const res = await request(app)
      .post('/api/wallet/deposit')
      .set('Authorization', `Bearer ${JWT_OTHER}`)
      .send({ amount: 100 });

    expect(res.status).toBe(403);
    expect(mock.__mockDb.users.find(u => u.id === 'user-other').credits).toBe(10);
    expect(mock.__mockDb.transactions.length).toBe(0);
  });
});

// ═══════════════════════════════════════════════════════════════════════════
// T4 — POST /api/campaigns y /:id/settle (ownership, no rol)
// ═══════════════════════════════════════════════════════════════════════════
describe('T4 — POST /api/campaigns y /:id/settle: ownership obligatorio', () => {
  const nowIso = new Date().toISOString();
  const futureIso = new Date(Date.now() + 86400000).toISOString();

  it('debe rechazar con 403 crear una campaña sobre un RAG ajeno', async () => {
    const res = await request(app)
      .post('/api/campaigns')
      .set('Authorization', `Bearer ${JWT_OTHER}`)
      .send({
        ragId: 'rag-admin', // creado por user-admin
        startDate: nowIso,
        endDate: futureIso,
        prizePool: 100
      });

    expect(res.status).toBe(403);
    expect(res.body.message).toContain('Solo el creador del RAG');
  });

  it('debe crear una campaña sobre un RAG propio (201)', async () => {
    const mock = require('../lib/supabase');
    const res = await request(app)
      .post('/api/campaigns')
      .set('Authorization', `Bearer ${JWT_ADMIN}`)
      .send({
        ragId: 'rag-admin',
        startDate: nowIso,
        endDate: futureIso,
        prizePool: 100
      });

    expect(res.status).toBe(201);
    expect(res.body.data.creator_id).toBe('user-admin');
    expect(res.body.data.rag_id).toBe('rag-admin');
    // Fondos bloqueados vía RPC
    expect(mock.__mockDb.users.find(u => u.id === 'user-admin').credits).toBe(400);
  });

  it('debe rechazar con 403 liquidar una campaña ajena', async () => {
    const mock = require('../lib/supabase');
    mock.__mockDb.campaigns.push({
      id: 'campaign-foreign',
      rag_id: 'rag-admin',
      creator_id: 'user-admin',
      start_date: nowIso,
      end_date: futureIso,
      prize_pool: 100,
      locked_pool: 100,
      status: 'active'
    });

    const res = await request(app)
      .post('/api/campaigns/campaign-foreign/settle')
      .set('Authorization', `Bearer ${JWT_OTHER}`)
      .send();

    expect(res.status).toBe(403);
    // La campaña ajena no debe tocarse
    expect(mock.__mockDb.campaigns.find(c => c.id === 'campaign-foreign').status).toBe('active');
  });

  it('debe liquidar la campaña propia y distribuir recompensas (200)', async () => {
    const mock = require('../lib/supabase');
    mock.__mockDb.campaigns.push({
      id: 'campaign-own',
      rag_id: 'rag-admin',
      creator_id: 'user-admin',
      start_date: new Date(Date.now() - 3600000).toISOString(),
      end_date: futureIso,
      prize_pool: 100,
      locked_pool: 100,
      status: 'active'
    });
    mock.__mockDb.contributions.push(
      { id: 'c1', rag_id: 'rag-admin', campaign_id: 'campaign-own', user_id: 'user-other', status: 'approved', delta_q: 0.8, created_at: nowIso },
      { id: 'c2', rag_id: 'rag-admin', campaign_id: 'campaign-own', user_id: 'user-admin', status: 'approved', delta_q: 0.2, created_at: nowIso }
    );

    const res = await request(app)
      .post('/api/campaigns/campaign-own/settle')
      .set('Authorization', `Bearer ${JWT_ADMIN}`)
      .send();

    expect(res.status).toBe(200);
    expect(res.body.data.status).toBe('ended');
    expect(res.body.data.distributed).toBe(100);
    expect(res.body.data.refunded).toBe(0);
    expect(mock.__mockDb.campaigns.find(c => c.id === 'campaign-own').status).toBe('ended');
  });
});

// ═══════════════════════════════════════════════════════════════════════════
// T8 — POST /api/auth/profile (autenticado, sin mass-assignment ni eco PII)
// ═══════════════════════════════════════════════════════════════════════════
describe('T8 — POST /api/auth/profile', () => {
  it('debe responder 401 si no se envía token', async () => {
    const res = await request(app)
      .post('/api/auth/profile')
      .send({ email: 'new@test.com', username: 'NewUser' });

    expect(res.status).toBe(401);
  });

  it('debe crear el perfil con el id del token (ignora id y role del body)', async () => {
    const mock = require('../lib/supabase');
    const res = await request(app)
      .post('/api/auth/profile')
      .set('Authorization', `Bearer ${JWT_NEW}`)
      .send({
        id: 'id-ajeno-del-body',
        email: 'new@test.com',
        username: 'NewUser',
        role: 'Consumidor' // debe ser ignorado
      });

    expect(res.status).toBe(201);
    expect(res.body.data.id).toBe('user-new'); // del token, no del body

    const row = mock.__mockDb.users.find(u => u.id === 'user-new');
    expect(row).toBeDefined();
    expect(row.email).toBe('new@test.com');
    expect(row.preferred_role).toBeUndefined(); // no se escribe preferred_role

    // El audit log ya no incluye el rol
    const log = mock.__mockDb.audit_logs.find(l => l.action === 'USER_REGISTER');
    expect(log).toBeDefined();
    expect(log.metadata.role).toBeUndefined();
  });

  it('debe responder 200 sin fugar email ajeno si el usuario ya existía (23505)', async () => {
    // user-admin ya existe en el seed → el insert debe colisionar (23505)
    const res = await request(app)
      .post('/api/auth/profile')
      .set('Authorization', `Bearer ${JWT_ADMIN}`)
      .send({ email: 'admin@test.com', username: 'Admin' });

    expect(res.status).toBe(200);
    expect(res.body.message).toBe('El usuario ya estaba registrado');
    // Campos seguros: solo el id propio del token, sin email ajeno
    expect(res.body.data).toEqual({ id: 'user-admin' });
    expect(res.body.data.email).toBeUndefined();
  });
});

// ═══════════════════════════════════════════════════════════════════════════
// DT10 — Sesión HttpOnly (POST/DELETE /api/auth/session + cookie solertis_session)
// ═══════════════════════════════════════════════════════════════════════════
describe('DT10 — Sesión HttpOnly (solertis_session) y extracción prioritaria de cookie', () => {
  const { AdminAuthProxy } = require('../proxies/AdminAuthProxy');
  const { ControlConsultarChatRAG } = require('../controls/control_ConsultarChatRAG');

  afterEach(() => {
    delete process.env.COOKIE_DOMAIN;
  });

  it('POST /api/auth/session retorna 400 si access_token falta o no es un JWT válido', async () => {
    const resEmpty = await request(app).post('/api/auth/session').send({});
    expect(resEmpty.status).toBe(400);

    const resMalformed = await request(app).post('/api/auth/session').send({ access_token: 'not-a-jwt' });
    expect(resMalformed.status).toBe(400);
  });

  it('POST /api/auth/session retorna 401 si supabase.auth.getUser rechaza el JWT', async () => {
    supabase.auth.getUser.mockResolvedValueOnce({
      data: { user: null },
      error: new Error('Invalid JWT'),
    });

    const res = await request(app)
      .post('/api/auth/session')
      .send({ access_token: JWT_ADMIN });

    expect(res.status).toBe(401);
    expect(res.body).toEqual({
      error: 'Token de sesión inválido o expirado',
      code: 'INVALID_SESSION_TOKEN',
    });
    expect(res.headers['set-cookie']).toBeUndefined();
  });

  it('POST /api/auth/session acota Max-Age al rango [60, 86400] segundos', async () => {
    const resLow = await request(app)
      .post('/api/auth/session')
      .send({ access_token: JWT_ADMIN, expires_in: 5 });
    expect(resLow.status).toBe(200);
    expect(String(resLow.headers['set-cookie'])).toContain('Max-Age=60');

    const resHigh = await request(app)
      .post('/api/auth/session')
      .send({ access_token: JWT_ADMIN, expires_in: 999999 });
    expect(resHigh.status).toBe(200);
    expect(String(resHigh.headers['set-cookie'])).toContain('Max-Age=86400');
  });

  it('POST /api/auth/session setea cookie HttpOnly solertis_session con SameSite=Lax, Path=/ y Max-Age', async () => {
    const res = await request(app)
      .post('/api/auth/session')
      .send({ access_token: JWT_ADMIN, expires_in: 1800 });

    expect(res.status).toBe(200);
    expect(res.body).toEqual({ status: 'ok', authenticated: true });

    const setCookie = res.headers['set-cookie'];
    expect(setCookie).toBeDefined();
    const cookieStr = Array.isArray(setCookie) ? setCookie.join('; ') : String(setCookie);
    expect(cookieStr).toContain('solertis_session=');
    expect(cookieStr).toContain('HttpOnly');
    expect(cookieStr).toContain('SameSite=Lax');
    expect(cookieStr).toContain('Path=/');
    expect(cookieStr).toContain('Max-Age=1800');
    expect(cookieStr).not.toContain('Domain=');
  });

  it('POST /api/auth/session incluye Secure y Domain cuando COOKIE_DOMAIN está definido', async () => {
    process.env.COOKIE_DOMAIN = '.solertis.dev';
    const res = await request(app)
      .post('/api/auth/session')
      .send({ access_token: JWT_ADMIN });

    expect(res.status).toBe(200);
    const cookieStr = Array.isArray(res.headers['set-cookie'])
      ? res.headers['set-cookie'].join('; ')
      : String(res.headers['set-cookie']);
    expect(cookieStr).toContain('Secure');
    expect(cookieStr).toContain('Domain=.solertis.dev');
    expect(cookieStr).toContain('Max-Age=3600');
  });

  it('DELETE /api/auth/session limpia la cookie solertis_session con Max-Age=0', async () => {
    const res = await request(app).delete('/api/auth/session');
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ status: 'ok', authenticated: false });

    const cookieStr = Array.isArray(res.headers['set-cookie'])
      ? res.headers['set-cookie'].join('; ')
      : String(res.headers['set-cookie']);
    expect(cookieStr).toContain('solertis_session=');
    expect(cookieStr).toContain('Max-Age=0');
    expect(cookieStr).toContain('HttpOnly');
  });

  it('authorize(), AdminAuthProxy y ControlConsultarChatRAG aceptan cookie HttpOnly solertis_session', async () => {
    // 1. Endpoint protegido con authorize() + AdminAuthProxy usando Cookie sin header Authorization
    const resDeposit = await request(app)
      .post('/api/wallet/deposit')
      .set('Origin', 'https://www.solertis.dev')
      .set('Cookie', `solertis_session=${JWT_ADMIN}`)
      .send({ amount: 50 });
    expect(resDeposit.status).toBe(200);

    // 2. AdminAuthProxy.verifyRbacAndMfa con cookie directa
    const proxyRes = await AdminAuthProxy.verifyRbacAndMfa({
      headers: { cookie: `solertis_session=${JWT_ADMIN}` },
    });
    expect(proxyRes.ok).toBe(true);
    expect(proxyRes.adminUser.id).toBe('user-admin');

    // 4. ControlConsultarChatRAG.autenticarConsumidor con cookie y con API key sk-rag-...
    const ctrl = new ControlConsultarChatRAG({ supabase });
    const chatCookieAuth = await ctrl.autenticarConsumidor({
      params: { id: 'rag-admin' },
      headers: { cookie: `solertis_session=${JWT_ADMIN}` },
    });
    expect(chatCookieAuth).toEqual({
      callerUserId: 'user-admin',
      ragId: 'rag-admin',
      entryPoint: 'web',
      apiKeyId: null,
    });
  });
});
