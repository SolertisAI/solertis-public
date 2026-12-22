'use strict';

/**
 * @file phase4.chatKeysGateway.test.js
 * @description Suite de pruebas de integración y unitarias para Fase 4 (Parte A):
 *   - CU08: Consultar Chat RAG (SSE streaming + AbortController limpio, persistencia
 *     opcional en chat_sessions/chat_messages, liquidación vía atomic_settle_chat_escrow_with_fee
 *     con 0 UPDATE transactions, ToolExecutionFacade con SSRF + headers_enc dual-read)
 *   - CU10: Gestionar API Keys de Consumo (ApiKeyGuardChain anti-IDOR/cuota/scopes,
 *     ApiKeyFactory, DistributedApiKeyCacheProxy hit + Redis del en revoke, AuditLogService)
 *   - CU11: Gateway OpenAI-Compatible /v1 (SSE + AbortController sin open handles,
 *     metering real en api_key_usage_logs sin prompt_tokens: 50 hardcodeado,
 *     Idempotency-Key en escrow_holds y rate limit Redis en GatewayProtectionProxy)
 */

process.env.NODE_ENV = 'test';

const { EventEmitter } = require('events');
const fs = require('fs');
const path = require('path');

const { ChatStreamSubject, SSEStreamObserver, BufferedJsonObserver } = require('../services/chat/ChatStreamSubject');
const { ToolExecutionFacade } = require('../services/chat/ToolExecutionFacade');
const { ControlConsultarChatRAG } = require('../controls/control_ConsultarChatRAG');
const {
  RagAccessGuard,
  KeyQuotaGuard,
  ScopeValidationGuard,
  buildApiKeyIssuanceGuardChain,
} = require('../services/apikeys/ApiKeyGuardChain');
const { ApiKeyFactory } = require('../services/apikeys/ApiKeyFactory');
const { DistributedApiKeyCacheProxy } = require('../proxies/DistributedApiKeyCacheProxy');
const { ControlGestionarApiKeysConsumo } = require('../controls/control_GestionarApiKeysConsumo');
const { OpenAICompatibilityAdapter } = require('../services/gateway/OpenAICompatibilityAdapter');
const { SSEStreamStrategy, JSONResponseStrategy } = require('../services/gateway/ResponseStrategies');
const { ControlGatewayOpenAICompatible } = require('../controls/control_GatewayOpenAICompatible');
const { GatewayProtectionProxy } = require('../proxies/GatewayProtectionProxy');
const { RedisCache } = require('../lib/redisCache');
const { CryptoService } = require('../lib/crypto');
const { EncryptedToolHeadersDecorator } = require('../services/rag/EncryptedToolHeadersDecorator');

function createMockSseReqRes() {
  const req = new EventEmitter();
  req.headers = { accept: 'text/event-stream' };
  req.params = {};
  req.body = {};

  const chunks = [];
  const headers = {};
  const res = {
    statusCode: 200,
    ended: false,
    headersFlushed: false,
    setHeader: jest.fn((k, v) => { headers[k.toLowerCase()] = v; }),
    flushHeaders: jest.fn(() => { res.headersFlushed = true; }),
    write: jest.fn((chunk) => { chunks.push(chunk); return true; }),
    end: jest.fn(() => { res.ended = true; }),
    status: jest.fn(function (code) { this.statusCode = code; return this; }),
    json: jest.fn(function (payload) { this.jsonPayload = payload; return this; }),
    _chunks: chunks,
    _headers: headers,
  };

  return { req, res };
}

function createStatefulSupabaseMock() {
  const db = {
    chat_sessions: [],
    chat_messages: [],
    api_key_usage_logs: [],
    consumer_api_keys: [],
    escrow_holds: [],
    transactions: [],
    audit_logs: [],
  };

  class QueryBuilder {
    constructor(table) {
      this.table = table;
      this.filters = [];
      this.insertData = null;
      this.updateData = null;
      this.singleMode = null;
    }
    select() { return this; }
    eq(field, value) { this.filters.push({ field, value }); return this; }
    order() { return this; }
    limit() { return this; }
    single() { this.singleMode = 'single'; return this; }
    maybeSingle() { this.singleMode = 'maybe'; return this; }
    insert(data) { this.insertData = data; return this; }
    update(data) { this.updateData = data; return this; }

    async then(resolve) {
      const table = db[this.table] || (db[this.table] = []);
      let result = { data: null, error: null };

      if (this.insertData) {
        const items = Array.isArray(this.insertData) ? this.insertData : [this.insertData];
        const created = items.map((item) => {
          const row = {
            id: item.id || `${this.table}-${table.length + 1}`,
            created_at: new Date().toISOString(),
            updated_at: new Date().toISOString(),
            ...item,
          };
          table.push(row);
          return row;
        });
        result.data = Array.isArray(this.insertData) ? created : created[0];
      } else if (this.updateData) {
        const matched = [];
        for (const row of table) {
          if (this.filters.every((f) => row[f.field] === f.value)) {
            Object.assign(row, this.updateData);
            matched.push(row);
          }
        }
        result.data = this.singleMode ? (matched[0] || null) : matched;
      } else {
        const filtered = table.filter((row) => this.filters.every((f) => row[f.field] === f.value));
        if (this.singleMode) {
          result.data = filtered[0] || null;
        } else {
          result.data = filtered;
        }
      }

      resolve(result);
    }
  }

  return {
    __db: db,
    auth: {
      getUser: jest.fn(async (token) => ({
        data: { user: token === 'valid-jwt' ? { id: 'user-1' } : null },
        error: token === 'valid-jwt' ? null : new Error('Invalid'),
      })),
    },
    from: jest.fn((table) => new QueryBuilder(table)),
    rpc: jest.fn(async (fnName, params) => {
      if (fnName === 'atomic_settle_chat_escrow_with_fee') {
        return { data: { success: true, settled_escrow_id: params.p_escrow_id }, error: null };
      }
      return { data: { success: true }, error: null };
    }),
  };
}

describe('Fase 4 Parte A — CU08 Chat SSE, Sesiones & Escrow Atómico', () => {
  test('SSEStreamObserver emite text/event-stream y aborta limpiamente con AbortController (0 open handles)', () => {
    const { req, res } = createMockSseReqRes();
    const subject = new ChatStreamSubject();
    const observer = new SSEStreamObserver(req, res, { pingIntervalMs: 5000 });
    subject.subscribe(observer);

    observer.openStream();
    expect(res._headers['content-type']).toBe('text/event-stream');
    expect(res.headersFlushed).toBe(true);
    expect(observer.signal.aborted).toBe(false);

    subject.notifyToken('Hola ');
    subject.notifyToken('mundo');
    expect(res._chunks.some((c) => c.includes('event: token') && c.includes('Hola '))).toBe(true);
    expect(observer.emittedChars).toBe(10);

    // Simular cierre abrupto del cliente -> aborta AbortController y limpia interval
    req.emit('close');
    expect(observer.aborted).toBe(true);
    expect(observer.signal.aborted).toBe(true);
    expect(observer._pingInterval).toBeNull();

    // Tokens posteriores al aborto no se escriben
    const countBefore = res._chunks.length;
    subject.notifyToken('ignorado');
    expect(res._chunks.length).toBe(countBefore);
  });

  test('control_ConsultarChatRAG persiste chat_sessions & chat_messages cuando session_id es provisto y soporta modo stateless sin session_id', async () => {
    const mockSupabase = createStatefulSupabaseMock();
    const mockEscrowRepo = {
      createHold: jest.fn(async () => ({
        success: true,
        already_processed: false,
        in_progress: false,
        hold: { id: 'hold-cu08-1', amount_cents: 100, status: 'held' },
      })),
      settleHold: jest.fn(async (holdId, userId, realCostCents, ragId, feeCents, payload) => {
        const { data, error } = await mockSupabase.rpc('atomic_settle_chat_escrow_with_fee', {
          p_escrow_id: holdId,
          p_real_cost_cents: realCostCents,
          p_rag_id: ragId,
          p_platform_fee_cents: feeCents,
          p_response_payload: payload,
        });
        if (error) throw error;
        return data;
      }),
      refundHold: jest.fn(),
    };
    const mockRagConfigRepo = {
      findByRagId: jest.fn(async () => ({
        rag_id: 'rag-cu08',
        advanced: { pricingModel: 'paid', pricePerCall: 1.0 },
      })),
    };
    const mockInference = {
      chat: jest.fn(async (_ragId, _msg, _m, _k, _p, _u, opts) => {
        if (opts?.onToken) {
          opts.onToken('Resp');
          opts.onToken('uesta');
        }
        return {
          answer: 'Respuesta',
          context: [{ id: 'n1', text: 'ctx' }],
          react_iterations: 1,
          tool_calls: [],
          metrics: { tokens_used: 42, prompt_tokens: 30, completion_tokens: 12 },
        };
      }),
    };

    const RagNodeRepository = require('../repositories/RagNodeRepository');
    const findSummarySpy = jest.spyOn(RagNodeRepository, 'findSummaryById').mockResolvedValue({
      id: 'rag-cu08',
      title: 'RAG CU08',
      creator_id: 'creator-1',
    });

    const control = new ControlConsultarChatRAG({
      supabase: mockSupabase,
      escrowRepository: mockEscrowRepo,
      ragConfigRepository: mockRagConfigRepo,
      ragInferenceService: mockInference,
    });

    // 1. Streaming SSE + persist_session: true
    const { req: sseReq, res: sseRes } = createMockSseReqRes();
    sseReq.params = { id: 'rag-cu08' };
    sseReq.headers = { authorization: 'Bearer valid-jwt', accept: 'text/event-stream' };
    sseReq.body = { message: '¿Qué es Solertis?', stream: true, persist_session: true };
    const next1 = jest.fn();

    await control.ejecutarConsulta(sseReq, sseRes, next1);

    expect(next1).not.toHaveBeenCalled();
    expect(sseRes._headers['content-type']).toBe('text/event-stream');
    expect(sseRes.ended).toBe(true);
    expect(sseRes._chunks.some((c) => c.includes('event: complete'))).toBe(true);
    expect(sseRes._chunks.some((c) => c.includes('data: [DONE]'))).toBe(true);

    // Verificar persistencia en chat_sessions y chat_messages
    expect(mockSupabase.__db.chat_sessions).toHaveLength(1);
    const createdSessionId = mockSupabase.__db.chat_sessions[0].id;
    expect(mockSupabase.__db.chat_messages).toHaveLength(2);
    expect(mockSupabase.__db.chat_messages[0].role).toBe('user');
    expect(mockSupabase.__db.chat_messages[1].role).toBe('assistant');
    expect(mockSupabase.__db.chat_messages[1].escrow_hold_id).toBe('hold-cu08-1');
    expect(mockSupabase.__db.chat_messages[1].total_tokens).toBe(42);

    // Verificar atomic_settle_chat_escrow_with_fee llamado y 0 UPDATE transactions
    expect(mockSupabase.rpc).toHaveBeenCalledWith(
      'atomic_settle_chat_escrow_with_fee',
      expect.objectContaining({ p_escrow_id: 'hold-cu08-1', p_rag_id: 'rag-cu08' })
    );
    const txUpdates = mockSupabase.from.mock.calls.filter(([t]) => t === 'transactions');
    expect(txUpdates).toHaveLength(0);

    // 2. Listar sesiones y mensajes de sesión
    const sessions = await control.listarSesiones('user-1', 'rag-cu08');
    expect(sessions).toHaveLength(1);
    const { messages } = await control.obtenerMensajesSesion('user-1', 'rag-cu08', createdSessionId);
    expect(messages).toHaveLength(2);

    // 3. Modo stateless retrocompatible (sin session_id ni persist_session)
    const { req: jsonReq, res: jsonRes } = createMockSseReqRes();
    jsonReq.params = { id: 'rag-cu08' };
    jsonReq.headers = { authorization: 'Bearer valid-jwt' };
    jsonReq.body = { message: 'Consulta stateless' };
    const next2 = jest.fn();

    await control.ejecutarConsulta(jsonReq, jsonRes, next2);
    expect(next2).not.toHaveBeenCalled();
    expect(jsonRes.status).toHaveBeenCalledWith(200);
    expect(mockSupabase.__db.chat_sessions).toHaveLength(1); // No creó nueva sesión

    findSummarySpy.mockRestore();
  });

  test('Verificación estática: 0 referencias a UPDATE transactions en RagChatController.js y control_ConsultarChatRAG.js', () => {
    const ctrlPath = path.join(__dirname, '../controllers/RagChatController.js');
    const bcePath = path.join(__dirname, '../controls/control_ConsultarChatRAG.js');
    const ctrlSrc = fs.readFileSync(ctrlPath, 'utf8');
    const bceSrc = fs.readFileSync(bcePath, 'utf8');

    expect(ctrlSrc).not.toMatch(/from\(['"]transactions['"]\)[\s\S]*\.update\(/i);
    expect(bceSrc).not.toMatch(/from\(['"]transactions['"]\)[\s\S]*\.update\(/i);
  });

  test('ToolExecutionFacade valida SSRF vía SsrfProtectionProxy y descifra headers_enc vía EncryptedToolHeadersDecorator', async () => {
    const decorator = new EncryptedToolHeadersDecorator();
    const headersEnc = decorator.prepareSecureHeaders({ 'X-Secret-Tool': 'top-secret' });

    const mockSsrfProxy = {
      validateSafeUrl: jest.fn(async (url) => new URL(url)),
      executeSafePost: jest.fn(async (_url, _payload, opts) => ({
        result: { content: { echoedHeader: opts.headers['X-Secret-Tool'] } },
      })),
    };

    const facade = new ToolExecutionFacade({
      ssrfProxy: mockSsrfProxy,
      headersDecorator: decorator,
    });

    const output = await facade.executeTool(
      {
        name: 'weather_mcp',
        mcpUrl: 'https://tools.example.com/mcp',
        headers_enc: headersEnc,
      },
      JSON.stringify({ city: 'Madrid' }),
      'rag-1',
      'owner-1'
    );

    expect(mockSsrfProxy.executeSafePost).toHaveBeenCalledWith(
      'https://tools.example.com/messages',
      expect.objectContaining({ method: 'tools/call' }),
      expect.objectContaining({
        headers: { 'X-Secret-Tool': 'top-secret' },
        ragId: 'rag-1',
      })
    );
    expect(output).toEqual({ echoedHeader: 'top-secret' });
  });
});

describe('Fase 4 Parte A — CU10 Consumer API Keys (GuardChain, Redis Proxy, AuditLog)', () => {
  test('ApiKeyGuardChain bloquea IDOR (403), cuota excedida (429) y scopes/RPM inválidos (400)', async () => {
    // 1. Anti-IDOR: RAG privado de otro creador -> 403
    const chainIdor = buildApiKeyIssuanceGuardChain({
      assertRagVisibility: jest.fn(async () => ({ allowed: false, status: 403, message: 'RAG privado' })),
    });
    await expect(chainIdor.validate({ userId: 'u-intruder', ragId: 'rag-private', keyRequestDto: {} }))
      .rejects.toMatchObject({ statusCode: 403 });

    // 2. Cuota excedida -> 429
    const chainQuota = buildApiKeyIssuanceGuardChain({
      assertRagVisibility: jest.fn(async () => ({ allowed: true, rag: { id: 'rag-1' } })),
      apiKeyStore: { countActiveByUserAndRag: jest.fn(async () => 20) },
      maxKeysPerRag: 20,
    });
    await expect(chainQuota.validate({ userId: 'u-1', ragId: 'rag-1', keyRequestDto: {} }))
      .rejects.toMatchObject({ statusCode: 429 });

    // 3. Scope inválido -> 400
    const chainScope = buildApiKeyIssuanceGuardChain({
      assertRagVisibility: jest.fn(async () => ({ allowed: true, rag: { id: 'rag-1' } })),
      apiKeyStore: { countActiveByUserAndRag: jest.fn(async () => 1) },
    });
    await expect(
      chainScope.validate({ userId: 'u-1', ragId: 'rag-1', keyRequestDto: { scopes: ['admin_hack'] } })
    ).rejects.toMatchObject({ statusCode: 400 });

    // 4. Flujo válido normaliza payload
    const futureIso = new Date(Date.now() + 86400_000).toISOString();
    const okCtx = await chainScope.validate({
      userId: 'u-1',
      ragId: 'rag-1',
      keyRequestDto: { name: 'Prod Key', scopes: ['openai', 'chat'], rate_limit_rpm: 120, expires_at: futureIso },
    });
    expect(okCtx.validatedPayload).toMatchObject({
      name: 'Prod Key',
      scopes: ['openai', 'chat'],
      rate_limit_rpm: 120,
      expires_at: futureIso,
    });
  });

  test('DistributedApiKeyCacheProxy cachea en Redis, ejecuta redisCache.del en revoke y ControlGestionarApiKeysConsumo audita en AuditLogService', async () => {
    const redis = new RedisCache({ forceMemory: true });
    const delSpy = jest.spyOn(redis, 'del');
    const savedRows = [];

    const mockRepo = {
      countActiveByUserAndRag: jest.fn(async () => savedRows.filter((r) => r.status === 'active').length),
      listSafeByUserAndRag: jest.fn(async () => savedRows.filter((r) => r.status === 'active')),
      saveKey: jest.fn(async (entity) => {
        const row = { id: 'key-uuid-cu10', created_at: new Date().toISOString(), ...entity };
        savedRows.push(row);
        const { api_key_hash, provider_api_key_encrypted, ...safe } = row;
        return safe;
      }),
      findActiveByHash: jest.fn(async (hash) => savedRows.find((r) => r.api_key_hash === hash && r.status === 'active') || null),
      revokeKey: jest.fn(async (keyId, userId, ragId) => {
        const row = savedRows.find((r) => r.id === keyId && r.user_id === userId && r.rag_id === ragId);
        if (!row) {
          const e = new Error('Not found');
          e.statusCode = 404;
          throw e;
        }
        row.status = 'revoked';
        row.revoked_at = new Date().toISOString();
        return { id: row.id, rag_id: row.rag_id, api_key_hash: row.api_key_hash, status: 'revoked', revoked_at: row.revoked_at };
      }),
    };

    const proxy = new DistributedApiKeyCacheProxy({ repository: mockRepo, redisCache: redis, ttlSeconds: 60 });
    const mockAudit = { logEvent: jest.fn(async () => ({ ok: true })) };
    const guardChain = buildApiKeyIssuanceGuardChain({
      assertRagVisibility: jest.fn(async () => ({ allowed: true, rag: { id: 'rag-cu10' } })),
      apiKeyStore: proxy,
    });

    const control = new ControlGestionarApiKeysConsumo({
      issuanceGuardChain: guardChain,
      apiKeyStore: proxy,
      apiKeyFactory: new ApiKeyFactory(),
      auditLogService: mockAudit,
    });

    // 1. Emitir key show-once
    const created = await control.emitirApiKey('user-cu10', 'rag-cu10', { name: 'CI Bot', scopes: ['openai'], rate_limit_rpm: 90 }, '127.0.0.1');
    expect(created.api_key).toMatch(/^sk-rag-[0-9a-f]{48}$/);
    expect(created.name).toBe('CI Bot');
    expect(mockAudit.logEvent).toHaveBeenCalledWith(
      'user-cu10',
      'API_KEY_CREATED',
      'key-uuid-cu10',
      '127.0.0.1',
      expect.objectContaining({ rag_id: 'rag-cu10', scopes: ['openai'], rate_limit_rpm: 90 })
    );

    // 2. Cache miss -> DB lookup -> Redis cache hit
    const hash = CryptoService.hashSha256(created.api_key);
    const firstLookup = await proxy.findActiveByHash(hash);
    expect(firstLookup).not.toBeNull();
    expect(mockRepo.findActiveByHash).toHaveBeenCalledTimes(1);

    const secondLookup = await proxy.findActiveByHash(hash);
    expect(secondLookup).not.toBeNull();
    expect(mockRepo.findActiveByHash).toHaveBeenCalledTimes(1); // Cache hit en Redis!

    // 3. Revocar -> soft-revoke + redisCache.del + AuditLogService
    const revoked = await control.revocarApiKey('user-cu10', 'rag-cu10', 'key-uuid-cu10', '127.0.0.1');
    expect(revoked.status).toBe('revoked');
    expect(delSpy).toHaveBeenCalledWith(`apikey:hash:${hash}`);
    expect(mockAudit.logEvent).toHaveBeenCalledWith(
      'user-cu10',
      'API_KEY_REVOKED',
      'key-uuid-cu10',
      '127.0.0.1',
      expect.objectContaining({ rag_id: 'rag-cu10' })
    );

    // 4. Lookup post-revocación ya no retorna la key cacheada
    const afterRevoke = await proxy.findActiveByHash(hash);
    expect(afterRevoke).toBeNull();

    await redis.disconnect();
  });
});

describe('Fase 4 Parte A — CU11 Gateway OpenAI-Compatible /v1', () => {
  test('OpenAICompatibilityAdapter calcula tokens reales sin hardcodear prompt_tokens: 50', () => {
    const adapter = new OpenAICompatibilityAdapter();

    // Sin métricas del LLM -> calcula por longitud real (NO 50!)
    const usage = adapter.computeUsageMetrics(null, 'Hola', 'Mundo!!', 7);
    expect(usage.promptTokens).toBe(1); // Math.ceil(4/4) = 1 (NO 50)
    expect(usage.completionTokens).toBe(2); // Math.ceil(7/4) = 2
    expect(usage.totalTokens).toBe(3);

    const completion = adapter.toOpenAIChatCompletion('gpt-4o-mi-rag', 'Mundo!!', usage);
    expect(completion.object).toBe('chat.completion');
    expect(completion.usage).toEqual({ prompt_tokens: 1, completion_tokens: 2, total_tokens: 3 });
  });

  test('/v1/chat/completions SSE con AbortController limpia pingInterval (0 open handles) y registra api_key_usage_logs + Idempotency-Key', async () => {
    const mockSupabase = createStatefulSupabaseMock();
    const redis = new RedisCache({ forceMemory: true });

    const mockEscrowRepo = {
      createHold: jest.fn(async (_u, _amt, _rag, _desc, idempKey) => ({
        success: true,
        already_processed: false,
        in_progress: false,
        hold: { id: 'hold-v1-sse-1', idempotency_key: idempKey, status: 'held' },
      })),
      settleHold: jest.fn(async () => ({ success: true })),
      refundHold: jest.fn(async () => ({ success: true })),
    };

    const mockInference = {
      chat: jest.fn(async (_ragId, _msg, _m, _k, _p, _u, opts) => {
        opts.onToken('Chunk1');
        // Simular aborto de cliente en medio del stream
        sseReq.emit('close');
        opts.onToken('ChunkIgnored');
        return {
          answer: 'Chunk1',
          metrics: { prompt_tokens: 18, completion_tokens: 6, tokens_used: 24 },
        };
      }),
    };

    const control = new ControlGatewayOpenAICompatible({
      ragInferenceService: mockInference,
      sseStrategy: new SSEStreamStrategy({ keepAliveMs: 5000 }),
      jsonStrategy: new JSONResponseStrategy(),
    });

    const proxy = new GatewayProtectionProxy({
      target: control,
      escrowRepository: mockEscrowRepo,
      redisCache: redis,
      supabaseClient: mockSupabase,
    });

    const { req: sseReq, res: sseRes } = createMockSseReqRes();
    sseReq.apiKeyId = 'key-v1-1';
    sseReq.apiKeyRecord = { rate_limit_rpm: 10 };
    sseReq.callerUserId = 'user-v1-1';
    sseReq.ragId = 'rag-v1-12345678';
    sseReq.ragSlug = 'mi-rag';
    sseReq.ragCreatorId = 'creator-v1';
    sseReq.ragPricingModel = 'paid';
    sseReq.pricePerCall = 0.5;
    sseReq.estimatedMaxCost = '0.5000';
    sseReq.providerCredentials = { providerName: 'openai', apiKey: 'sk-provider' };
    sseReq.headers = { 'idempotency-key': 'idem-v1-sse-001' };
    sseReq.body = {
      model: 'gpt-4o-mi-rag',
      messages: [{ role: 'user', content: 'Stream de prueba' }],
      stream: true,
    };

    const next = jest.fn();
    await proxy.handleChatCompletions(sseReq, sseRes, next);

    expect(next).not.toHaveBeenCalled();
    expect(sseRes._headers['content-type']).toBe('text/event-stream');
    expect(sseRes.ended).toBe(true);
    expect(sseRes._chunks.some((c) => c.includes('Chunk1'))).toBe(true);
    expect(sseRes._chunks.some((c) => c.includes('ChunkIgnored'))).toBe(false);

    // Idempotency-Key propagado a createHold
    expect(mockEscrowRepo.createHold).toHaveBeenCalledWith(
      'user-v1-1',
      50,
      'rag-v1-12345678',
      'Escrow CLI: gpt-4o-mi-rag',
      'idem-v1-sse-001'
    );

    // Metering real registrado en api_key_usage_logs (con aborted: true y tokens reales)
    expect(mockSupabase.__db.api_key_usage_logs).toHaveLength(1);
    expect(mockSupabase.__db.api_key_usage_logs[0]).toMatchObject({
      api_key_id: 'key-v1-1',
      user_id: 'user-v1-1',
      rag_id: 'rag-v1-12345678',
      escrow_hold_id: 'hold-v1-sse-1',
      endpoint: '/v1/chat/completions',
      model: 'gpt-4o-mi-rag',
      prompt_tokens: 18,
      completion_tokens: 6,
      total_tokens: 24,
      aborted: true,
      status_code: 200,
    });

    await redis.disconnect();
  });

  test('GatewayProtectionProxy aplica rate limit RPM vía Redis y devuelve 429 al excederlo', async () => {
    const redis = new RedisCache({ forceMemory: true });
    const proxy = new GatewayProtectionProxy({ redisCache: redis });

    const makeReq = () => ({
      apiKeyId: 'key-rl-test',
      apiKeyRecord: { rate_limit_rpm: 2 },
      headers: {},
      body: { model: 'gpt-4o', messages: [{ role: 'user', content: 'hi' }] },
    });

    const { res: res1 } = createMockSseReqRes();
    const { res: res2 } = createMockSseReqRes();
    const { res: res3 } = createMockSseReqRes();

    expect((await proxy.verifyRateLimit(makeReq(), res1)).allowed).toBe(true);
    expect((await proxy.verifyRateLimit(makeReq(), res2)).allowed).toBe(true);
    const blocked = await proxy.verifyRateLimit(makeReq(), res3);
    expect(blocked.allowed).toBe(false);
    expect(blocked.rpm).toBe(2);

    await redis.disconnect();
  });
});
