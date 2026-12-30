/**
 * @file phase13.securityHardeningP0.test.js
 * @description Testing adversarial — Sprint 1.4 del Plan Fase 1 de Blindaje de Seguridad Crítica P0.
 *
 * Cubre:
 *   1. Anti-IDOR (D01): authorize(), extractOptionalUserId() y precedencia req.user.id > req.user.sub
 *      en RagNodeController, McpController, RagContributionController, control_ConsultarChatRAG
 *      y control_GestionarApiKeysConsumo.
 *   2. RBAC y Rate-Limit Depósito (D07-RBAC): AUDITOR -> 403, FINANCE/SUPER_ADMIN -> 200,
 *      y createAdminDepositLimiter({ enableInTests: true }) -> 10 OK, #11 -> 429.
 *   3. Matriz SSRF IPv6 / CGNAT / NAT64 / ULA / Link-Local, DNS Rebinding real contra node:http
 *      efímero local, Body Cap 2 MB contra node:http efímero + ReadableStream + mocks planos,
 *      BYODB Neo4j sync/async + legacy guard + Pinecone, y SQL externo + cero SELECT *.
 */

'use strict';

process.env.NODE_ENV = 'test';

const http = require('node:http');
const express = require('express');
const request = require('supertest');

// ── Mock unificado de Supabase para todos los módulos bajo prueba ───────────
const mockDb = {
  users: [],
  admin_roles: [],
  transactions: [],
  audit_logs: [],
  data_sources: [],
  sql_source_configs: [],
  mcp_security_audit_log: [],
};

const recordedSelectCalls = [];
const recordedInsertCalls = [];

jest.mock('../lib/supabase', () => {
  class MockQueryBuilder {
    constructor(tableName) {
      this.tableName = tableName;
      this.filters = [];
      this.insertData = null;
      this.updateData = null;
      this.isSingle = false;
      this.isMaybeSingle = false;
      this.selectedCols = null;
    }

    select(cols) {
      this.selectedCols = cols === undefined ? '*' : cols;
      recordedSelectCalls.push({ table: this.tableName, cols: this.selectedCols });
      return this;
    }

    eq(field, value) {
      this.filters.push({ field, value });
      return this;
    }

    in(field, values) {
      this.filters.push({ field, values, isIn: true });
      return this;
    }

    limit() { return this; }
    order() { return this; }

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
      recordedInsertCalls.push({ table: this.tableName, data });
      return this;
    }

    update(data) {
      this.updateData = data;
      return this;
    }

    delete() {
      return this;
    }

    async then(resolve) {
      try {
        if (!mockDb[this.tableName]) {
          mockDb[this.tableName] = [];
        }
        const table = mockDb[this.tableName];

        if (this.insertData) {
          const items = Array.isArray(this.insertData) ? this.insertData : [this.insertData];
          const inserted = items.map((item) => {
            const row = {
              id: item.id || `mock-${Math.random().toString(36).slice(2, 10)}`,
              created_at: new Date().toISOString(),
              ...item,
            };
            table.push(row);
            return row;
          });
          resolve({ data: Array.isArray(this.insertData) ? inserted : inserted[0], error: null });
          return;
        }

        const matches = (item) => this.filters.every((f) => {
          if (f.isIn) return Array.isArray(f.values) && f.values.includes(item[f.field]);
          return item[f.field] === f.value;
        });

        if (this.updateData) {
          const updated = [];
          for (const item of table) {
            if (matches(item)) {
              Object.assign(item, this.updateData);
              updated.push(item);
            }
          }
          if (this.isSingle) {
            resolve({ data: updated[0] || null, error: updated[0] ? null : { code: 'PGRST116', message: 'Not found' } });
          } else {
            resolve({ data: updated, error: null });
          }
          return;
        }

        const filtered = table.filter(matches);
        if (this.isSingle) {
          resolve({
            data: filtered[0] || null,
            error: filtered[0] ? null : { code: 'PGRST116', message: 'No rows found' },
          });
        } else if (this.isMaybeSingle) {
          resolve({ data: filtered[0] || null, error: null });
        } else {
          resolve({ data: filtered, error: null });
        }
      } catch (err) {
        resolve({ data: null, error: err });
      }
    }
  }

  return {
    auth: {
      getUser: jest.fn(),
    },
    from: jest.fn((tableName) => new MockQueryBuilder(tableName)),
    rpc: jest.fn(async (fnName, args) => {
      if (fnName === 'atomic_deposit') {
        const user = mockDb.users.find((u) => u.id === args.p_user_id);
        if (!user) return { data: null, error: { message: 'Usuario no encontrado' } };
        user.credits = (user.credits || 0) + args.p_amount;
        const tx = {
          id: `tx-${Math.random().toString(36).slice(2, 10)}`,
          user_id: args.p_user_id,
          type: 'deposit',
          amount: args.p_amount,
          description: args.p_description,
          created_at: new Date().toISOString(),
        };
        mockDb.transactions.push(tx);
        return { data: [tx], error: null };
      }
      return { data: null, error: { message: `RPC ${fnName} not mocked` } };
    }),
  };
});

const supabase = require('../lib/supabase');
const authorize = require('../middleware/authorize');
const { extractOptionalUserId } = require('../lib/securityHelpers');
const walletRoutes = require('../routes/wallet.routes');
const { encrypt } = require('../lib/crypto');
const { SQL_SOURCE_CONFIG_INGEST_FIELDS } = require('../lib/queryHelpers');

const RagNodeController = require('../controllers/RagNodeController');
const McpController = require('../controllers/McpController');
const RagContributionController = require('../controllers/RagContributionController');

const { control_CrearConfigurarNodoRAG } = require('../controls/control_CrearConfigurarNodoRAG');
const { control_EvaluarRagasPodarGrafo } = require('../controls/control_EvaluarRagasPodarGrafo');
const { controlPublicarNodoMCP } = require('../controls/control_PublicarNodoMCP');
const { controlInvocarHerramientaMCP } = require('../controls/control_InvocarHerramientaMCP');
const { control_ContribuirRLHFExperiencias } = require('../controls/control_ContribuirRLHFExperiencias');
const { ControlConsultarChatRAG } = require('../controls/control_ConsultarChatRAG');
const { ControlGestionarApiKeysConsumo } = require('../controls/control_GestionarApiKeysConsumo');

const SsrfValidator = require('../services/SsrfValidator');
const { SsrfProtectionProxy } = require('../proxies/SsrfProtectionProxy');
const {
  validateByodbNeo4jUriSync,
  validatePineconeHostSync,
} = require('../services/validationService');
const { SchemaValidationGuard } = require('../services/rag/RagCreationGuardChain');
const Neo4jHelper = require('../services/Neo4jHelper');
const SourceManagerService = require('../services/SourceManagerService');
const ragNodeRepository = require('../repositories/RagNodeRepository');
const { SsrfGuard } = require('../services/ingestion/IngestionGuardChain');
const SqlIngestionService = require('../services/SqlIngestionService');

// ── Helpers ──────────────────────────────────────────────────────────────────
const buildTestJwt = (payload) => {
  const header = Buffer.from(JSON.stringify({ alg: 'RS256', typ: 'JWT' })).toString('base64url');
  const body = Buffer.from(JSON.stringify(payload)).toString('base64url');
  return `${header}.${body}.sig`;
};

const createMockRes = () => {
  const res = {
    statusCode: 200,
    body: null,
    status: jest.fn(function (code) {
      this.statusCode = code;
      return this;
    }),
    json: jest.fn(function (payload) {
      this.body = payload;
      return this;
    }),
  };
  return res;
};

const listenEphemeral = (server) => new Promise((resolve, reject) => {
  server.once('error', reject);
  server.listen(0, '127.0.0.1', () => {
    const addr = server.address();
    resolve(addr.port);
  });
});

const closeServer = (server) => new Promise((resolve) => {
  if (!server || !server.listening) return resolve();
  server.close(() => resolve());
});

const resetState = () => {
  mockDb.users = [
    { id: 'auditor-id', username: 'auditor', credits: 100 },
    { id: 'finance-id', username: 'finance', credits: 100 },
    { id: 'superadmin-id', username: 'superadmin', credits: 100 },
  ];
  mockDb.admin_roles = [
    { user_id: 'auditor-id', role: 'AUDITOR', mfa_required: true, is_active: true },
    { user_id: 'finance-id', role: 'FINANCE', mfa_required: true, is_active: true },
    { user_id: 'superadmin-id', role: 'SUPER_ADMIN', mfa_required: true, is_active: true },
  ];
  mockDb.transactions = [];
  mockDb.audit_logs = [];
  mockDb.data_sources = [];
  mockDb.sql_source_configs = [];
  mockDb.mcp_security_audit_log = [];
  recordedSelectCalls.length = 0;
  recordedInsertCalls.length = 0;
};

beforeEach(() => {
  jest.clearAllMocks();
  resetState();
});

// ═════════════════════════════════════════════════════════════════════════════
// 1. Anti-IDOR (D01)
// ═════════════════════════════════════════════════════════════════════════════
describe('D01 — Anti-IDOR: identidad sellada y precedencia req.user.id > req.user.sub', () => {
  const ATTACKER_USER = {
    id: 'attacker-id',
    email: 'attacker@test.local',
    user_metadata: { sub: 'victim-id', role: 'SUPER_ADMIN' },
  };

  it('authorize() sella req.user sin spread de user_metadata y evita escalación de sub/role', async () => {
    supabase.auth.getUser.mockResolvedValueOnce({
      data: { user: ATTACKER_USER },
      error: null,
    });

    const req = { headers: { authorization: 'Bearer test-jwt-value' } };
    const res = createMockRes();
    const next = jest.fn();

    await authorize()(req, res, next);

    expect(next).toHaveBeenCalledWith();
    expect(req.user.id).toBe('attacker-id');
    expect(req.user.sub).toBe('attacker-id');
    expect(req.user.role).toBeUndefined();
    expect(req.user.metadata.sub).toBe('victim-id');
  });

  it('authorize() no filtra err.message interno ante excepción 500 de getUser', async () => {
    const consoleErrSpy = jest.spyOn(console, 'error').mockImplementation(() => {});
    try {
      supabase.auth.getUser.mockRejectedValueOnce(new Error('INTERNAL_PG_SECRET_LEAK: conn refused'));

      const req = { headers: { authorization: 'Bearer test-jwt-value' } };
      const res = createMockRes();
      const next = jest.fn();

      await authorize()(req, res, next);

      expect(next).toHaveBeenCalledTimes(1);
      const err = next.mock.calls[0][0];
      expect(err.statusCode).toBe(500);
      expect(err.message).not.toContain('INTERNAL_PG_SECRET_LEAK');
      expect(err.message).toBe('Error interno al validar token');
    } finally {
      consoleErrSpy.mockRestore();
    }
  });

  it('extractOptionalUserId() siempre retorna attacker-id desde req.user y desde supabase.auth.getUser', async () => {
    const idFromReqUser = await extractOptionalUserId({
      user: { id: 'attacker-id', sub: 'victim-id', role: 'SUPER_ADMIN' },
      headers: {},
    });
    expect(idFromReqUser).toBe('attacker-id');

    const idFromReqMeta = await extractOptionalUserId({
      user: { id: 'attacker-id', metadata: { sub: 'victim-id', role: 'SUPER_ADMIN' } },
      headers: {},
    });
    expect(idFromReqMeta).toBe('attacker-id');

    supabase.auth.getUser.mockResolvedValueOnce({
      data: { user: ATTACKER_USER },
      error: null,
    });
    const idFromJwt = await extractOptionalUserId({
      headers: { authorization: 'Bearer test-jwt-value' },
    });
    expect(idFromJwt).toBe('attacker-id');
    expect(idFromJwt).not.toBe('victim-id');
  });

  it('RagNodeController prioriza req.user.id sobre req.user.sub y no accede a recursos de victim-id', async () => {
    const detailSpy = jest.spyOn(control_CrearConfigurarNodoRAG, 'obtenerDetalle')
      .mockResolvedValue({ id: 'rag-victim', owner: 'victim-id' });
    const evalSpy = jest.spyOn(control_EvaluarRagasPodarGrafo, 'obtenerDetalleEvaluacion')
      .mockResolvedValue({ statusCode: 403, body: { error: 'Forbidden' } });
    const createSpy = jest.spyOn(control_CrearConfigurarNodoRAG, 'ejecutarCreacionNodo')
      .mockResolvedValue({ statusCode: 201, body: { id: 'rag-new' } });

    try {
      const poisonedUser = { id: 'attacker-id', sub: 'victim-id' };

      const reqDetail = { params: { id: 'rag-victim' }, user: poisonedUser, headers: {} };
      await RagNodeController.getRagDetail(reqDetail, createMockRes(), jest.fn());
      expect(detailSpy).toHaveBeenCalledWith('rag-victim', 'attacker-id');
      expect(detailSpy).not.toHaveBeenCalledWith('rag-victim', 'victim-id');

      const reqEval = { params: { id: 'rag-victim', resultId: 'eval-1' }, user: poisonedUser, headers: {} };
      await RagNodeController.getEvalDetail(reqEval, createMockRes(), jest.fn());
      expect(evalSpy).toHaveBeenCalledWith('rag-victim', 'eval-1', 'attacker-id');

      const reqCreate = { body: { name: 'Test' }, user: poisonedUser, headers: {} };
      await RagNodeController.createRag(reqCreate, createMockRes(), jest.fn());
      expect(createSpy).toHaveBeenCalledWith({ name: 'Test' }, 'attacker-id');
    } finally {
      detailSpy.mockRestore();
      evalSpy.mockRestore();
      createSpy.mockRestore();
    }
  });

  it('McpController prioriza req.user.id sobre req.user.sub en lectura, update, delete e invoke', async () => {
    const getSpy = jest.spyOn(controlPublicarNodoMCP, 'consultarNodoMCP')
      .mockRejectedValue(Object.assign(new Error('Forbidden'), { statusCode: 403 }));
    const updateSpy = jest.spyOn(controlPublicarNodoMCP, 'actualizarNodoMCP')
      .mockRejectedValue(Object.assign(new Error('Forbidden'), { statusCode: 403 }));
    const deleteSpy = jest.spyOn(controlPublicarNodoMCP, 'eliminarNodoMCP')
      .mockRejectedValue(Object.assign(new Error('Forbidden'), { statusCode: 403 }));
    const invokeSpy = jest.spyOn(controlInvocarHerramientaMCP, 'invocarDirecto')
      .mockResolvedValue({ ok: true });

    try {
      const poisonedUser = { id: 'attacker-id', sub: 'victim-id' };
      const baseReq = { params: { id: 'mcp-victim' }, user: poisonedUser, headers: {}, body: { title: 'hijack' } };

      const resGet = createMockRes();
      await McpController.getMcpTool(baseReq, resGet, jest.fn());
      expect(getSpy).toHaveBeenCalledWith('mcp-victim', 'attacker-id', null);
      expect(resGet.statusCode).toBe(403);

      const resUpdate = createMockRes();
      await McpController.updateMcpNode(baseReq, resUpdate, jest.fn());
      expect(updateSpy).toHaveBeenCalledWith('attacker-id', 'mcp-victim', { title: 'hijack' }, null);
      expect(resUpdate.statusCode).toBe(403);

      const resDelete = createMockRes();
      await McpController.deleteMcpNode(baseReq, resDelete, jest.fn());
      expect(deleteSpy).toHaveBeenCalledWith('attacker-id', 'mcp-victim', null);
      expect(resDelete.statusCode).toBe(403);

      await McpController.invokeMcpNode(baseReq, createMockRes(), jest.fn());
      expect(invokeSpy).toHaveBeenCalledWith('mcp-victim', 'attacker-id', { title: 'hijack' }, { clientIp: null });
    } finally {
      getSpy.mockRestore();
      updateSpy.mockRestore();
      deleteSpy.mockRestore();
      invokeSpy.mockRestore();
    }
  });

  it('RagContributionController prioriza req.user.id sobre req.user.sub', async () => {
    const tasksSpy = jest.spyOn(control_ContribuirRLHFExperiencias, 'obtenerTareas').mockResolvedValue([]);
    const listSpy = jest.spyOn(control_ContribuirRLHFExperiencias, 'obtenerContribuciones').mockResolvedValue([]);
    const updateQSpy = jest.spyOn(control_ContribuirRLHFExperiencias, 'actualizarPreguntas').mockResolvedValue();
    const addSpy = jest.spyOn(control_ContribuirRLHFExperiencias, 'ejecutarContribucion').mockResolvedValue({ id: 'c-1' });

    try {
      const poisonedUser = { id: 'attacker-id', sub: 'victim-id' };

      await RagContributionController.getContributionTasks(
        { params: { id: 'rag-victim' }, user: poisonedUser, headers: {} },
        createMockRes(),
        jest.fn()
      );
      expect(tasksSpy).toHaveBeenCalledWith('rag-victim', 'attacker-id');

      await RagContributionController.getContributions(
        { params: { id: 'rag-victim' }, user: poisonedUser, headers: {} },
        createMockRes(),
        jest.fn()
      );
      expect(listSpy).toHaveBeenCalledWith('rag-victim', 'attacker-id');

      await RagContributionController.updateQuestions(
        { params: { id: 'rag-victim' }, body: { questions: [] }, user: poisonedUser, headers: {} },
        createMockRes(),
        jest.fn()
      );
      expect(updateQSpy).toHaveBeenCalledWith('rag-victim', 'attacker-id', []);

      await RagContributionController.addContribution(
        { params: { id: 'rag-victim' }, body: { answer: 'x' }, user: poisonedUser, headers: {} },
        createMockRes(),
        jest.fn()
      );
      expect(addSpy).toHaveBeenCalledWith('rag-victim', { answer: 'x' }, 'attacker-id');
    } finally {
      tasksSpy.mockRestore();
      listSpy.mockRestore();
      updateQSpy.mockRestore();
      addSpy.mockRestore();
    }
  });

  it('control_ConsultarChatRAG prioriza req.user.id sobre req.user.sub y aísla sesiones/mensajes', async () => {
    const chatCtrl = new ControlConsultarChatRAG({ supabase });
    const listSpy = jest.spyOn(chatCtrl, 'listarSesiones').mockResolvedValue([]);
    const msgSpy = jest.spyOn(chatCtrl, 'obtenerMensajesSesion')
      .mockRejectedValue(Object.assign(new Error('Sesión no encontrada'), { statusCode: 404 }));

    const poisonedUser = { id: 'attacker-id', sub: 'victim-id' };

    await chatCtrl.handleListSessions(
      { params: { id: 'rag-1' }, user: poisonedUser },
      createMockRes(),
      jest.fn()
    );
    expect(listSpy).toHaveBeenCalledWith('attacker-id', 'rag-1');
    expect(listSpy).not.toHaveBeenCalledWith('victim-id', 'rag-1');

    const next = jest.fn();
    await chatCtrl.handleGetSessionMessages(
      { params: { id: 'rag-1', sessionId: 'victim-session' }, user: poisonedUser },
      createMockRes(),
      next
    );
    expect(msgSpy).toHaveBeenCalledWith('attacker-id', 'rag-1', 'victim-session');
    expect(next).toHaveBeenCalledWith(expect.objectContaining({ statusCode: 404 }));
  });

  it('control_GestionarApiKeysConsumo prioriza req.user.id sobre req.user.sub y bloquea acceso a keys ajenas', async () => {
    const keysByOwner = new Map([
      ['victim-id', [{ id: 'key-victim', api_key_prefix: 'demo-v' }]],
      ['attacker-id', []],
    ]);

    const apiKeyStore = {
      listSafeByUserAndRag: jest.fn(async (uid) => keysByOwner.get(uid) || []),
      saveKey: jest.fn(async (entity) => ({ id: 'key-new', owner: entity.user_id })),
      revokeKey: jest.fn(async (keyId, uid) => {
        if (keyId === 'key-victim' && uid !== 'victim-id') {
          throw Object.assign(new Error('API key no encontrada'), { statusCode: 404 });
        }
        return { id: keyId, status: 'revoked', revoked_at: new Date().toISOString() };
      }),
    };
    const auditLogService = { logEvent: jest.fn().mockResolvedValue(undefined) };

    const apiKeysCtrl = new ControlGestionarApiKeysConsumo({
      apiKeyStore,
      auditLogService,
      issuanceGuardChain: { validate: jest.fn(async (ctx) => ({ validatedPayload: ctx.keyRequestDto })) },
      apiKeyFactory: {
        createShowOnceKey: jest.fn((userId, ragId) => ({
          consumerApiKey: { user_id: userId, rag_id: ragId },
          rawApiKey: 'demo-raw-token',
        })),
      },
    });

    const poisonedUser = { id: 'attacker-id', sub: 'victim-id' };

    const resList = createMockRes();
    await apiKeysCtrl.handleList({ params: { id: 'rag-1' }, user: poisonedUser }, resList, jest.fn());
    expect(apiKeyStore.listSafeByUserAndRag).toHaveBeenCalledWith('attacker-id', 'rag-1');
    expect(resList.body.data).toEqual([]);

    const resCreate = createMockRes();
    await apiKeysCtrl.handleCreate(
      { params: { id: 'rag-1' }, user: poisonedUser, body: {}, headers: {} },
      resCreate,
      jest.fn()
    );
    expect(resCreate.statusCode).toBe(201);
    expect(resCreate.body.data.owner).toBe('attacker-id');

    const nextRevoke = jest.fn();
    await apiKeysCtrl.handleRevoke(
      { params: { id: 'rag-1', keyId: 'key-victim' }, user: poisonedUser, headers: {} },
      createMockRes(),
      nextRevoke
    );
    expect(apiKeyStore.revokeKey).toHaveBeenCalledWith('key-victim', 'attacker-id', 'rag-1');
    expect(nextRevoke).toHaveBeenCalledWith(expect.objectContaining({ statusCode: 404 }));
  });
});

// ═════════════════════════════════════════════════════════════════════════════
// 2. RBAC y Rate-Limit Depósito (D07-RBAC)
// ═════════════════════════════════════════════════════════════════════════════
describe('D07-RBAC — POST /api/wallet/deposit: RBAC y rate limit por usuario', () => {
  const createWalletTestApp = () => {
    const app = express();
    app.use(express.json());
    app.use('/api/wallet', walletRoutes);
    app.use((err, _req, res, _next) => {
      res.status(err.statusCode || 500).json({ error: err.message, code: err.code });
    });
    return app;
  };

  const mockTokenMap = {
    auditor: {
      token: buildTestJwt({ sub: 'auditor-id', aal: 'aal2' }),
      user: { id: 'auditor-id', email: 'auditor@test.local', aal: 'aal2', user_metadata: {} },
    },
    finance: {
      token: buildTestJwt({ sub: 'finance-id', aal: 'aal2' }),
      user: { id: 'finance-id', email: 'finance@test.local', aal: 'aal2', user_metadata: {} },
    },
    superAdmin: {
      token: buildTestJwt({ sub: 'superadmin-id', aal: 'aal2' }),
      user: { id: 'superadmin-id', email: 'superadmin@test.local', aal: 'aal2', user_metadata: {} },
    },
  };

  const wireAuthGetUser = () => {
    supabase.auth.getUser.mockImplementation(async (token) => {
      const entry = Object.values(mockTokenMap).find((x) => x.token === token);
      if (!entry) return { data: { user: null }, error: new Error('Invalid token') };
      return { data: { user: entry.user }, error: null };
    });
  };

  it('AUDITOR con AAL2 recibe 403 Forbidden en POST /api/wallet/deposit', async () => {
    wireAuthGetUser();
    const app = createWalletTestApp();

    const res = await request(app)
      .post('/api/wallet/deposit')
      .set('Authorization', `Bearer ${mockTokenMap.auditor.token}`)
      .send({ amount: 50 });

    expect(res.status).toBe(403);
    expect(res.body.code).toBe('INSUFFICIENT_ADMIN_ROLE');
    expect(mockDb.transactions).toHaveLength(0);
  });

  it('FINANCE y SUPER_ADMIN con AAL2 pasan RBAC y reciben 200 en POST /api/wallet/deposit', async () => {
    wireAuthGetUser();
    const app = createWalletTestApp();

    const resFinance = await request(app)
      .post('/api/wallet/deposit')
      .set('Authorization', `Bearer ${mockTokenMap.finance.token}`)
      .send({ amount: 25 });
    expect(resFinance.status).toBe(200);
    expect(mockDb.users.find((u) => u.id === 'finance-id').credits).toBe(125);

    const resSuperAdmin = await request(app)
      .post('/api/wallet/deposit')
      .set('Authorization', `Bearer ${mockTokenMap.superAdmin.token}`)
      .send({ amount: 40 });
    expect(resSuperAdmin.status).toBe(200);
    expect(mockDb.users.find((u) => u.id === 'superadmin-id').credits).toBe(140);
  });

  it('createAdminDepositLimiter({ enableInTests: true }) permite 10 peticiones y responde 429 en la #11', async () => {
    const app = express();
    const limiter = walletRoutes.createAdminDepositLimiter({ enableInTests: true });

    app.post(
      '/api/wallet/deposit',
      (req, _res, next) => {
        req.user = { id: req.headers['x-test-uid'] || 'rl-user-p13' };
        next();
      },
      limiter,
      (_req, res) => res.status(200).json({ ok: true })
    );

    for (let i = 1; i <= 10; i += 1) {
      const res = await request(app)
        .post('/api/wallet/deposit')
        .set('x-test-uid', 'rl-user-p13');
      expect(res.status).toBe(200);
    }

    const res11 = await request(app)
      .post('/api/wallet/deposit')
      .set('x-test-uid', 'rl-user-p13');
    expect(res11.status).toBe(429);

    // Otro usuario distinto tiene su propio bucket
    const resOtherUser = await request(app)
      .post('/api/wallet/deposit')
      .set('x-test-uid', 'rl-user-p13-other');
    expect(resOtherUser.status).toBe(200);
  });
});

// ═════════════════════════════════════════════════════════════════════════════
// 3. Matriz SSRF IPv6 / DNS Pinning / Body Cap 2 MB / BYODB / SQL (D02)
// ═════════════════════════════════════════════════════════════════════════════
describe('D02 — Matriz SSRF IPv6 / CGNAT / NAT64 / ULA / Link-Local', () => {
  const validator = new SsrfValidator({ allowPrivateIp: false, allowVpcInternal: false });

  const blockedUrls = [
    'http://[::ffff:127.0.0.1]/',
    'http://[::FFFF:169.254.169.254]/',
    'http://[::ffff:7f00:1]/',
    'http://[fd12:3456::1]/',
    'http://[fc01::1]/',
    'http://[fe90::1]/',
    'http://[64:ff9b::127.0.0.1]/',
    'http://100.64.0.1/',
  ];

  it.each(blockedUrls)('rechaza con SsrfValidationError: %s', async (url) => {
    await expect(validator.validateUrl(url)).rejects.toThrow(SsrfValidator.SsrfValidationError);
  });
});

describe('D02 — DNS Rebinding real y Body Cap 2 MB contra servidores node:http efímeros', () => {
  let activeServers = [];

  afterEach(async () => {
    while (activeServers.length > 0) {
      const s = activeServers.pop();
      await closeServer(s);
    }
  });

  it('aborta DNS rebinding en socket TCP/HTTP antes de enviar bytes al servidor local (requestCount === 0)', async () => {
    let requestCount = 0;
    const server = http.createServer((_req, res) => {
      requestCount += 1;
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ pwned: true }));
    });
    activeServers.push(server);
    const port = await listenEphemeral(server);

    const dnsLookup = jest.fn().mockResolvedValue(['93.184.216.34']);
    const validator = new SsrfValidator({
      allowPrivateIp: false,
      allowVpcInternal: false,
      dnsLookup,
    });

    const proxy = new SsrfProtectionProxy({
      validator,
      supabaseClient: supabase,
      lookupImpl: (_hostname, _opts, cb) => cb(null, [{ address: '127.0.0.1', family: 4 }]),
      logger: { warn: jest.fn(), info: jest.fn(), error: jest.fn() },
    });

    await expect(
      proxy.executeSafePost(`http://rebind.test.invalid:${port}/webhook`, { ping: 1 })
    ).rejects.toThrow(SsrfValidator.SsrfValidationError);

    expect(dnsLookup).toHaveBeenCalledWith('rebind.test.invalid');
    expect(requestCount).toBe(0);
  });

  it('aborta respuestas streaming > 2 MB en invokeExternalTool/_pinnedHttpRequest con 502 MCP_RESPONSE_TOO_LARGE', async () => {
    const CHUNK_SIZE = 64 * 1024;
    const TOTAL_CHUNKS = 48; // 3 MB
    const chunkBuf = Buffer.alloc(CHUNK_SIZE, 'A');

    const server = http.createServer((req, res) => {
      res.on('error', () => { /* client aborted at cap */ });
      if (req.url === '/big') {
        res.writeHead(200, { 'Content-Type': 'text/plain' });
        let sent = 0;
        const pump = () => {
          while (sent < TOTAL_CHUNKS && !res.destroyed) {
            sent += 1;
            if (!res.write(chunkBuf)) {
              res.once('drain', pump);
              return;
            }
          }
          if (!res.destroyed) res.end();
        };
        pump();
        return;
      }

      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ ok: true, mode: 'small' }));
    });
    activeServers.push(server);
    const port = await listenEphemeral(server);

    const streamingTestValidator = new SsrfValidator({
      allowPrivateIp: false,
      allowVpcInternal: false,
    });
    const ipSpy = jest.spyOn(streamingTestValidator, 'isPrivateIp').mockReturnValue(false);

    try {
      const proxy = new SsrfProtectionProxy({
        validator: streamingTestValidator,
        supabaseClient: supabase,
        lookupImpl: (_hostname, _opts, cb) => cb(null, [{ address: '127.0.0.1', family: 4 }]),
        logger: { warn: jest.fn(), info: jest.fn(), error: jest.fn() },
      });

      await expect(
        proxy.invokeExternalTool(
          { id: 'tool-big', name: 'big-stream', mcp_url: `http://127.0.0.1:${port}/big` },
          { q: 'test' }
        )
      ).rejects.toMatchObject({
        statusCode: 502,
        code: 'MCP_RESPONSE_TOO_LARGE',
      });

      const smallRes = await proxy.invokeExternalTool(
        { id: 'tool-small', name: 'small-json', mcp_url: `http://127.0.0.1:${port}/small` },
        { q: 'ok' }
      );
      expect(smallRes).toEqual({ ok: true, mode: 'small' });
    } finally {
      ipSpy.mockRestore();
    }
  });

  it('_readBoundedBody aplica tope 2 MB en Web ReadableStream y mocks planos (text/json) y acepta < 2 MB', async () => {
    const proxy = new SsrfProtectionProxy({
      supabaseClient: supabase,
      logger: { warn: jest.fn(), info: jest.fn(), error: jest.fn() },
    });

    const threeMbBytes = 3 * 1024 * 1024;
    const chunkSize = 64 * 1024;
    let emitted = 0;

    const bigWebStream = new ReadableStream({
      pull(controller) {
        if (emitted >= threeMbBytes) {
          controller.close();
          return;
        }
        controller.enqueue(new Uint8Array(chunkSize).fill(65));
        emitted += chunkSize;
      },
    });

    await expect(proxy._readBoundedBody({ body: bigWebStream })).rejects.toMatchObject({
      statusCode: 502,
      code: 'MCP_RESPONSE_TOO_LARGE',
    });

    const bigTextResponse = {
      text: jest.fn().mockResolvedValue('B'.repeat(2 * 1024 * 1024 + 1)),
    };
    await expect(proxy._readBoundedBody(bigTextResponse)).rejects.toMatchObject({
      statusCode: 502,
      code: 'MCP_RESPONSE_TOO_LARGE',
    });

    const bigJsonResponse = {
      json: jest.fn().mockResolvedValue({ data: 'C'.repeat(2 * 1024 * 1024 + 10) }),
    };
    await expect(proxy._readBoundedBody(bigJsonResponse)).rejects.toMatchObject({
      statusCode: 502,
      code: 'MCP_RESPONSE_TOO_LARGE',
    });

    const validJsonResponse = {
      json: jest.fn().mockResolvedValue({ ok: true, count: 3 }),
    };
    await expect(proxy._readBoundedBody(validJsonResponse)).resolves.toEqual({ ok: true, count: 3 });

    const smallWebStream = new ReadableStream({
      start(controller) {
        controller.enqueue(new TextEncoder().encode(JSON.stringify({ ok: true, stream: true })));
        controller.close();
      },
    });
    await expect(proxy._readBoundedBody({ body: smallWebStream })).resolves.toEqual({ ok: true, stream: true });
  });
});

describe('D02 — BYODB Neo4j sync + async + legacy guard + Pinecone', () => {
  it('validateByodbNeo4jUriSync en modo production aplica TLS, bloquea interno/privado/credenciales y respeta ALLOW_INSECURE_BYODB_BOLT', () => {
    const prevAllow = process.env.ALLOW_INSECURE_BYODB_BOLT;
    delete process.env.ALLOW_INSECURE_BYODB_BOLT;
    try {
      expect(() =>
        validateByodbNeo4jUriSync('bolt://example.databases.neo4j.io:7687', { env: 'production' })
      ).toThrow();

      process.env.ALLOW_INSECURE_BYODB_BOLT = 'true';
      expect(() =>
        validateByodbNeo4jUriSync('bolt://example.databases.neo4j.io:7687', { env: 'production' })
      ).not.toThrow();
      delete process.env.ALLOW_INSECURE_BYODB_BOLT;

      expect(() =>
        validateByodbNeo4jUriSync('bolt+s://solertis-neo4j-community:7687', { env: 'production' })
      ).toThrow(SsrfValidator.SsrfValidationError);

      expect(() =>
        validateByodbNeo4jUriSync('neo4j+s://127.0.0.1:7687', { env: 'production' })
      ).toThrow(SsrfValidator.SsrfValidationError);

      expect(() =>
        validateByodbNeo4jUriSync('neo4j+s://user:pass@abc.databases.neo4j.io', { env: 'production' })
      ).toThrow();

      expect(
        validateByodbNeo4jUriSync('neo4j+s://abc.databases.neo4j.io', { env: 'production' }).hostname
      ).toBe('abc.databases.neo4j.io');
    } finally {
      if (prevAllow === undefined) {
        delete process.env.ALLOW_INSECURE_BYODB_BOLT;
      } else {
        process.env.ALLOW_INSECURE_BYODB_BOLT = prevAllow;
      }
    }
  });

  it('SchemaValidationGuard rechaza payload legacy sin name y cierra el bypass legacy SSRF', async () => {
    const guard = new SchemaValidationGuard();

    const partialLegacy = await guard.handle({
      form: {
        title: 'X',
        neo4j_uri: 'bolt://solertis-neo4j-community:7687',
        db_engine: 'Neo4j',
        storage_tier: 'byodb',
      },
    });
    expect(partialLegacy.valid).toBe(false);
    expect(partialLegacy.status).toBe(400);

    const completeLegacySsrf = await guard.handle({
      form: {
        title: 'X',
        inference_model: 'deepseek-chat',
        embedding_model: 'gemini-embedding-001',
        neo4j_uri: 'bolt://solertis-neo4j-community:7687',
        neo4j_user: 'neo4j',
        privacy_mode: 'public',
        db_engine: 'Neo4j',
        storage_tier: 'byodb',
      },
    });
    expect(completeLegacySsrf.valid).toBe(false);
    expect(completeLegacySsrf.status).toBe(400);
    expect(completeLegacySsrf.message).toMatch(/SSRF|comunitaria/i);
  });

  it('Neo4jHelper.verifyByodbEndpointAsync rechaza DNS privado (127.0.0.1 / 169.254.169.254) y cachea host público', async () => {
    const loopbackValidator = new SsrfValidator({
      allowPrivateIp: false,
      allowVpcInternal: false,
      dnsLookup: jest.fn().mockResolvedValue(['127.0.0.1']),
    });
    await expect(
      Neo4jHelper.verifyByodbEndpointAsync(
        { uri: 'neo4j+s://evil-loop.databases.neo4j.io', targetDb: 'byodb' },
        { enforceDns: true, ssrfValidator: loopbackValidator }
      )
    ).rejects.toThrow(SsrfValidator.SsrfValidationError);

    const imdsValidator = new SsrfValidator({
      allowPrivateIp: false,
      allowVpcInternal: false,
      dnsLookup: jest.fn().mockResolvedValue(['169.254.169.254']),
    });
    await expect(
      Neo4jHelper.verifyByodbEndpointAsync(
        { uri: 'neo4j+s://evil-imds.databases.neo4j.io', targetDb: 'byodb' },
        { enforceDns: true, ssrfValidator: imdsValidator }
      )
    ).rejects.toThrow(SsrfValidator.SsrfValidationError);

    const publicHost = 'pub-cache-p13.databases.neo4j.io';
    const defaultValidateHostSpy = jest.spyOn(SsrfValidator.defaultInstance, 'validateHost')
      .mockResolvedValue(undefined);
    try {
      const ok1 = await Neo4jHelper.verifyByodbEndpointAsync(
        { uri: `neo4j+s://${publicHost}`, targetDb: 'byodb' },
        { enforceDns: true }
      );
      const ok2 = await Neo4jHelper.verifyByodbEndpointAsync(
        { uri: `neo4j+s://${publicHost}`, targetDb: 'byodb' },
        { enforceDns: true }
      );
      expect(ok1).toBe(true);
      expect(ok2).toBe(true);
      expect(defaultValidateHostSpy).toHaveBeenCalledTimes(1);
      expect(defaultValidateHostSpy).toHaveBeenCalledWith(publicHost);
    } finally {
      defaultValidateHostSpy.mockRestore();
    }
  });

  it('validatePineconeHostSync rechaza http://, 127.0.0.1 y host comunitario; acepta host Pinecone válido', () => {
    expect(() =>
      validatePineconeHostSync('http://idx.pinecone.io', { env: 'production' })
    ).toThrow();

    expect(() =>
      validatePineconeHostSync('127.0.0.1', { env: 'production' })
    ).toThrow(SsrfValidator.SsrfValidationError);

    expect(() =>
      validatePineconeHostSync('solertis-neo4j-community', { env: 'production' })
    ).toThrow(SsrfValidator.SsrfValidationError);

    expect(
      validatePineconeHostSync('my-index-abc.svc.us-east1.pinecone.io', { env: 'production' }).hostname
    ).toBe('my-index-abc.svc.us-east1.pinecone.io');
  });
});

describe('D02 — SQL externo: SSRF pre-insert, SsrfGuard, ownership 404 y cero SELECT *', () => {
  it('SourceManagerService.addSource rechaza ?host=127.0.0.1 sin insertar en data_sources', async () => {
    const ownershipSpy = jest.spyOn(ragNodeRepository, 'verifyOwnership').mockResolvedValue(true);
    try {
      await expect(
        SourceManagerService.addSource('rag-1', 'owner-1', {
          type: 'sql_db',
          name: 'External SQL',
          connectionString: 'postgresql://pub.host.com/db?host=127.0.0.1',
          tablesToIngest: ['public.users'],
        })
      ).rejects.toThrow(SsrfValidator.SsrfValidationError);

      const dsInserts = recordedInsertCalls.filter((c) => c.table === 'data_sources');
      expect(dsInserts).toHaveLength(0);
    } finally {
      ownershipSpy.mockRestore();
    }
  });

  it('IngestionGuardChain SsrfGuard bloquea ?hostaddr, ?options y multi-host con coma', async () => {
    const guard = new SsrfGuard();
    const evilStrings = [
      'postgresql://pub.host.com/db?hostaddr=127.0.0.1',
      'postgresql://pub.host.com/db?options=-c%20search_path=public',
      'postgresql://pub.host.com,127.0.0.1/db',
    ];

    for (const connectionString of evilStrings) {
      await expect(
        guard.handle({ sourceType: 'sql_db', connectionString })
      ).rejects.toThrow(SsrfValidator.SsrfValidationError);
    }
  });

  it('SqlIngestionService.ingestSource y ingestSourceViaOutbox lanzan 404 cross-RAG y jamás usan SELECT * en sql_source_configs', async () => {
    // dataSource pertenece a rag-owner, NO a rag-attacker
    mockDb.data_sources.push({
      id: 'ds-cross',
      rag_id: 'rag-owner',
      type: 'sql_db',
      name: 'Owner SQL',
      concepts: '',
    });
    mockDb.sql_source_configs.push({
      id: 'cfg-cross',
      data_source_id: 'ds-cross',
      db_type: 'postgresql',
      connection_string_enc: encrypt('postgresql://user:pass@secure.example.com:5432/appdb'),
      tables_to_ingest: ['public.items'],
    });

    await expect(
      SqlIngestionService.ingestSource('rag-attacker', 'ds-cross', { uri: 'neo4j+s://abc.databases.neo4j.io' })
    ).rejects.toMatchObject({ statusCode: 404 });

    await expect(
      SqlIngestionService.ingestSourceViaOutbox('rag-attacker', 'ds-cross', { supabaseClient: supabase })
    ).rejects.toMatchObject({ statusCode: 404 });

    // Confirmar también en ruta válida (rag-owner) que sql_source_configs usa proyección explícita, no '*'
    recordedSelectCalls.length = 0;
    const mockPipeline = { executeIngestion: jest.fn().mockResolvedValue({ ok: true }) };
    const mockValidator = { validateSqlConnectionAsync: jest.fn().mockResolvedValue(true) };

    const out = await SqlIngestionService.ingestSourceViaOutbox('rag-owner', 'ds-cross', {
      supabaseClient: supabase,
      pipeline: mockPipeline,
      ssrfValidator: mockValidator,
    });
    expect(out).toEqual({ ok: true });

    const sqlConfigSelects = recordedSelectCalls.filter((c) => c.table === 'sql_source_configs');
    expect(sqlConfigSelects.length).toBeGreaterThan(0);
    for (const call of sqlConfigSelects) {
      expect(call.cols).not.toBe('*');
      expect(call.cols).toBe(SQL_SOURCE_CONFIG_INGEST_FIELDS);
    }
  });
});
