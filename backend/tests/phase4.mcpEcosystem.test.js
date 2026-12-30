'use strict';

/**
 * @file phase4.mcpEcosystem.test.js
 * @description Tests de unidad e integración para Fase 4 (Parte B):
 *   - CU12: Consumir RAG como Servidor MCP (ReadOnlyCypherProxy, McpRagCommands,
 *           McpProtocolAdapter, McpSessionStore con RedisCache + mcp_sessions,
 *           control_ConsumirRagServidorMCP)
 *   - CU07: Publicar Nodo MCP (McpNodeBuilder whitelist, McpPublishGuardChain SSRF/Schema/Ownership,
 *           McpVisibilityProxy anti-IDOR, McpNodeRepository SQL .range() pagination)
 *   - CU09: Invocar Herramienta MCP (FreeMcpBillingStrategy 0 RPCs, PaidAtomicMcpBillingStrategy
 *           atomic charge + payout enqueue + refund on external failure + 402 insufficient funds,
 *           McpPayoutJobCommand)
 */

const { ReadOnlyCypherProxy } = require('../proxies/ReadOnlyCypherProxy');
const { McpSessionStore } = require('../lib/mcpSessionContext');
const { RedisCache } = require('../lib/redisCache');
const McpProtocolAdapter = require('../services/mcp/McpProtocolAdapter');
const {
  SearchContextCommand,
  RunCypherCommand,
  GetSkillsCommand,
  ExecuteMcpToolCommand,
} = require('../services/mcp/McpRagCommands');
const { ControlConsumirRagServidorMCP } = require('../controls/control_ConsumirRagServidorMCP');

const { McpNodeRepository } = require('../repositories/McpNodeRepository');
const McpNodeBuilder = require('../services/mcp/McpNodeBuilder');
const { McpPublishGuardChain } = require('../services/mcp/McpPublishGuardChain');
const { McpVisibilityProxy } = require('../proxies/McpVisibilityProxy');
const { ControlPublicarNodoMCP } = require('../controls/control_PublicarNodoMCP');

const {
  FreeMcpBillingStrategy,
  PaidAtomicMcpBillingStrategy,
  McpInsufficientOwnerFundsError,
} = require('../services/mcp/McpBillingStrategies');
const { McpPayoutJobCommand } = require('../services/mcp/McpPayoutJobCommand');
const { ControlInvocarHerramientaMCP } = require('../controls/control_InvocarHerramientaMCP');
const { SsrfProtectionProxy } = require('../proxies/SsrfProtectionProxy');
const SsrfValidator = require('../services/SsrfValidator');

const silentLogger = {
  info: jest.fn(),
  warn: jest.fn(),
  error: jest.fn(),
  debug: jest.fn(),
};

describe('Phase 4B — CU12: RAG MCP Server', () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  describe('ReadOnlyCypherProxy', () => {
    it('bloquea Cypher mutante (CREATE / DELETE / MERGE) y audita en mcp_security_audit_log', async () => {
      const insertedAudits = [];
      const mockSupabase = {
        from: jest.fn((table) => {
          if (table === 'mcp_security_audit_log') {
            return {
              insert: jest.fn(async (row) => {
                insertedAudits.push(row);
                return { error: null };
              }),
            };
          }
          return {};
        }),
      };

      const mockNeo4j = {
        runReadOnlyQuery: jest.fn(),
      };

      const proxy = new ReadOnlyCypherProxy({
        neo4jHelper: mockNeo4j,
        supabaseClient: mockSupabase,
        logger: silentLogger,
      });

      await expect(
        proxy.executeSafeCypher(
          { uri: 'bolt://neo4j' },
          'rag-123',
          'MATCH (n) WHERE n.rag_id = $ragId DETACH DELETE n',
          { userId: 'user-1', sessionId: 'sess-1', ipAddress: '10.0.0.1' }
        )
      ).rejects.toMatchObject({ statusCode: 400, code: 'CYPHER_WRITE_BLOCKED' });

      expect(mockNeo4j.runReadOnlyQuery).not.toHaveBeenCalled();
      expect(insertedAudits).toHaveLength(1);
      expect(insertedAudits[0]).toMatchObject({
        rag_id: 'rag-123',
        user_id: 'user-1',
        session_id: 'sess-1',
        event_type: 'cypher_write_blocked',
        ip_address: '10.0.0.1',
        metadata: expect.objectContaining({ tool_name: 'run_cypher' }),
      });
    });

    it('rechaza consultas sin filtro de aislamiento $ragId', async () => {
      const insertedAudits = [];
      const mockSupabase = {
        from: jest.fn(() => ({
          insert: jest.fn(async (row) => {
            insertedAudits.push(row);
            return { error: null };
          }),
        })),
      };

      const proxy = new ReadOnlyCypherProxy({
        neo4jHelper: { runReadOnlyQuery: jest.fn() },
        supabaseClient: mockSupabase,
        logger: silentLogger,
      });

      await expect(
        proxy.executeSafeCypher({}, 'rag-123', 'MATCH (n:Dato) RETURN n')
      ).rejects.toMatchObject({ statusCode: 400, code: 'CYPHER_RAG_ID_REQUIRED' });

      expect(insertedAudits).toHaveLength(1);
      expect(insertedAudits[0].event_type).toBe('other');
    });

    it('ejecuta consultas de solo lectura válidas delegando en Neo4jHelper.runReadOnlyQuery', async () => {
      const fakeRecord = new Map([['title', 'Solertis Architecture']]);
      const mockNeo4j = {
        runReadOnlyQuery: jest.fn().mockResolvedValue([fakeRecord]),
      };

      const proxy = new ReadOnlyCypherProxy({
        neo4jHelper: mockNeo4j,
        supabaseClient: { from: jest.fn() },
        logger: silentLogger,
      });

      const res = await proxy.executeSafeCypher(
        { uri: 'bolt://neo4j' },
        'rag-123',
        'MATCH (d:Dato) WHERE d.rag_id = $ragId RETURN d.title AS title'
      );

      expect(mockNeo4j.runReadOnlyQuery).toHaveBeenCalledWith(
        { uri: 'bolt://neo4j' },
        'MATCH (d:Dato) WHERE d.rag_id = $ragId RETURN d.title AS title',
        { ragId: 'rag-123' }
      );
      expect(res).toEqual({
        results: [{ title: 'Solertis Architecture' }],
        count: 1,
      });
    });
  });

  describe('McpRagCommands & McpProtocolAdapter & control_ConsumirRagServidorMCP', () => {
    it('ejecuta SearchContextCommand, GetSkillsCommand, RunCypherCommand y ExecuteMcpToolCommand', async () => {
      const searchCmd = new SearchContextCommand({
        ragConfigRepository: { findByRagId: jest.fn().mockResolvedValue({ advanced: {} }) },
        ragNodeRepository: { findByIdForInference: jest.fn().mockResolvedValue({ id: 'rag-1', db_engine: 'Neo4j', top_k: 3 }) },
        llmHelper: { getEmbedding: jest.fn().mockResolvedValue([0.1, 0.2]) },
        buildCredentials: jest.fn().mockReturnValue({ uri: 'bolt://neo4j' }),
        getVectorStore: jest.fn().mockReturnValue({
          verifyConnection: jest.fn().mockResolvedValue(true),
          retrieveContext: jest.fn().mockResolvedValue({ contexts: ['chunk A'], nodeIds: ['n1'] }),
        }),
        logger: silentLogger,
      });

      const searchRes = await searchCmd.execute({ query: 'hola' }, { ragId: 'rag-1', callerUserId: 'u-1' });
      expect(searchRes).toEqual({ contexts: [{ id: 'n1', text: 'chunk A' }], count: 1 });

      const skillsCmd = new GetSkillsCommand({
        skillRepository: {
          findByRagId: jest.fn().mockResolvedValue([{ name: 's1', description: 'desc', content: 'body' }]),
        },
        logger: silentLogger,
      });
      const skillsRes = await skillsCmd.execute({}, { ragId: 'rag-1', callerUserId: 'u-1' });
      expect(skillsRes).toEqual({
        skills: [{ name: 's1', description: 'desc', content: 'body' }],
        count: 1,
      });

      const mockCypherProxy = {
        executeSafeCypher: jest.fn().mockResolvedValue({ results: [{ x: 1 }], count: 1 }),
      };
      const cypherCmd = new RunCypherCommand({
        ragConfigRepository: { findByRagId: jest.fn().mockResolvedValue({ advanced: { cypherRetrievalEnabled: true } }) },
        ragNodeRepository: { findByIdForInference: jest.fn().mockResolvedValue({ id: 'rag-1', db_engine: 'Neo4j' }) },
        cypherProxy: mockCypherProxy,
        buildCredentials: jest.fn().mockReturnValue({ uri: 'bolt://neo4j' }),
        logger: silentLogger,
      });
      const cypherRes = await cypherCmd.execute(
        { query: 'MATCH (d) WHERE d.rag_id = $ragId RETURN d' },
        { ragId: 'rag-1', callerUserId: 'u-1' }
      );
      expect(cypherRes).toEqual({ results: [{ x: 1 }], count: 1 });

      const execToolCmd = new ExecuteMcpToolCommand({
        ragNodeRepository: { findByIdForInference: jest.fn().mockResolvedValue({ id: 'rag-1', creator_id: 'owner-1' }) },
        mcpToolRepository: {
          findActiveMcpNodesByRagId: jest.fn().mockResolvedValue([{ id: 'mcp-1', tool_name: 'weather' }]),
        },
        mcpNodeService: { execute: jest.fn().mockResolvedValue({ temp: 20 }) },
        logger: silentLogger,
      });
      const toolRes = await execToolCmd.execute(
        { toolName: 'weather', input: { city: 'Lima' } },
        { ragId: 'rag-1', callerUserId: 'u-1' }
      );
      expect(toolRes).toEqual({ result: { temp: 20 } });

      // McpProtocolAdapter formatting
      const adaptedList = McpProtocolAdapter.toMcpToolList([searchCmd, skillsCmd]);
      expect(adaptedList.map((t) => t.name)).toEqual(['search_context', 'get_skills']);
      expect(McpProtocolAdapter.toMcpContentResponse({ ok: true })).toEqual({
        content: [{ type: 'text', text: JSON.stringify({ ok: true }, null, 2) }],
      });
      expect(McpProtocolAdapter.toMcpErrorResponse(-32001, 'Unauthorized')).toEqual({
        jsonrpc: '2.0',
        error: { code: -32001, message: 'Unauthorized' },
        id: null,
      });
    });

    it('control_ConsumirRagServidorMCP descubre herramientas dinámicas y despacha comandos', async () => {
      const ctrl = new ControlConsumirRagServidorMCP({
        ragNodeRepository: { findByIdForInference: jest.fn().mockResolvedValue({ id: 'rag-1', title: 'Test RAG', db_engine: 'Neo4j' }) },
        ragConfigRepository: { findByRagId: jest.fn().mockResolvedValue({ advanced: { cypherRetrievalEnabled: true } }) },
        mcpToolRepository: {
          findActiveMcpNodesByRagId: jest.fn().mockResolvedValue([
            { id: 'mcp-1', tool_name: 'calc', tool_description: 'Calculator', input_schema: { type: 'object', properties: { n: { type: 'number' } } } },
          ]),
        },
        skillRepository: { findByRagId: jest.fn().mockResolvedValue([]) },
        logger: silentLogger,
      });

      const discovery = await ctrl.descubrirHerramientas('rag-1');
      expect(discovery.cypherEnabled).toBe(true);
      expect(discovery.tools.map((t) => t.name)).toEqual(['search_context', 'run_cypher', 'get_skills', 'calc']);

      const skills = await ctrl.despacharToolCall('get_skills', {}, { ragId: 'rag-1', callerUserId: 'u-1' });
      expect(skills).toEqual({ skills: [], count: 0 });
    });
  });

  describe('Distributed mcpSessionContext (RedisCache + mcp_sessions)', () => {
    it('registra sesión en RedisCache y mcp_sessions, lee metadatos y cierra sesión', async () => {
      const cache = new RedisCache({ forceMemory: true });
      const dbSessions = new Map();

      const mockSupabase = {
        from: jest.fn((table) => {
          if (table !== 'mcp_sessions') return {};
          return {
            upsert: jest.fn(async (row) => {
              dbSessions.set(row.id, { ...row });
              return { error: null };
            }),
            select: jest.fn(() => ({
              eq: jest.fn((_col, id) => ({
                maybeSingle: jest.fn(async () => ({ data: dbSessions.get(id) || null, error: null })),
              })),
            })),
            update: jest.fn((patch) => ({
              eq: jest.fn(async (_col, id) => {
                const existing = dbSessions.get(id);
                if (existing) dbSessions.set(id, { ...existing, ...patch });
                return { error: null };
              }),
            })),
          };
        }),
      };

      const sessionStore = new McpSessionStore({
        redisCache: cache,
        supabaseClient: mockSupabase,
        logger: silentLogger,
        instanceId: 'inst-test-1',
        ttlSeconds: 300,
      });

      const mockTransport = { close: jest.fn() };
      const meta = await sessionStore.registerSession({
        sessionId: 'sess-abc',
        ragId: 'rag-99',
        userId: 'user-99',
        apiKeyId: 'key-99',
        transport: mockTransport,
      });

      expect(meta.id).toBe('sess-abc');
      expect(meta.instance_id).toBe('inst-test-1');
      expect(meta.status).toBe('active');
      expect(meta.last_heartbeat_at).toBeDefined();

      // Verifica lectura desde RedisCache
      const fromCache = await sessionStore.getSessionMetadata('sess-abc');
      expect(fromCache).toMatchObject({ id: 'sess-abc', rag_id: 'rag-99', status: 'active' });

      // Simula cache miss (otra instancia) -> fallback a mcp_sessions
      await cache.del('mcp:session:sess-abc');
      const fromDb = await sessionStore.getSessionMetadata('sess-abc');
      expect(fromDb).toMatchObject({ id: 'sess-abc', rag_id: 'rag-99', status: 'active' });

      // Cierre de sesión
      await sessionStore.closeSession('sess-abc');
      expect(mockTransport.close).toHaveBeenCalledTimes(1);
      expect(sessionStore.getLocalTransport('sess-abc')).toBeNull();
      expect(dbSessions.get('sess-abc').status).toBe('closed');
      expect(await sessionStore.getSessionMetadata('sess-abc')).toBeNull();
    });
  });
});

describe('Phase 4B — CU07: Publicar y Gestionar Nodo MCP', () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  it('McpNodeBuilder aplica whitelist estricta y descarta campos protegidos', () => {
    const updatePayload = McpNodeBuilder.buildUpdatePayload({
      title: 'Safe Tool',
      toolDescription: 'Updated desc',
      endpointUrl: 'https://api.safe.example/mcp',
      timeoutMs: 999999,
      visibility: 'public',
      // Campos protegidos que NO deben pasar
      id: 'evil-id',
      creator_id: 'attacker',
      creator_username: 'root',
      is_verified: true,
      total_calls: 9999,
      revenue_generated_cents: 8888,
      is_active: false,
      runtime: 'eval',
      price_per_call_cents: 500,
    });

    expect(updatePayload).toEqual({
      title: 'Safe Tool',
      tool_description: 'Updated desc',
      endpoint_url: 'https://api.safe.example/mcp',
      timeout_ms: 30000,
      visibility: 'public',
      runtime: 'external-http',
      price_per_call_cents: 0,
    });
    expect(updatePayload.creator_id).toBeUndefined();
    expect(updatePayload.is_verified).toBeUndefined();
    expect(updatePayload.total_calls).toBeUndefined();
    expect(updatePayload.revenue_generated_cents).toBeUndefined();
  });

  it('McpPublishGuardChain rechaza URLs SSRF (loopback / IMDS) con 400 SSRF_BLOCKED', async () => {
    const ssrfProxy = new SsrfProtectionProxy({
      validator: new SsrfValidator({ allowPrivateIp: false }),
      supabaseClient: { from: jest.fn(() => ({ insert: jest.fn().mockResolvedValue({ error: null }) })) },
      logger: silentLogger,
    });
    const auditLogService = { logEvent: jest.fn().mockResolvedValue({ ok: true }) };
    const mcpNodeRepository = { existsByToolName: jest.fn().mockResolvedValue(false) };

    const chain = new McpPublishGuardChain({ ssrfProxy, mcpNodeRepository, auditLogService });

    await expect(
      chain.validateForCreate({
        userId: 'u-1',
        clientIp: '1.2.3.4',
        rawBody: {
          title: 'Bad Tool',
          toolName: 'bad_tool',
          toolDescription: 'Attempts SSRF',
          inputSchema: { type: 'object', properties: {} },
          endpointUrl: 'http://169.254.169.254/latest/meta-data/',
        },
      })
    ).rejects.toMatchObject({ statusCode: 400, code: 'SSRF_BLOCKED' });

    expect(auditLogService.logEvent).toHaveBeenCalledWith(
      'u-1',
      'MCP_SSRF_BLOCKED',
      'bad_tool',
      '1.2.3.4',
      expect.objectContaining({ endpointUrl: 'http://169.254.169.254/latest/meta-data/' })
    );
  });

  it('McpVisibilityProxy bloquea lectura de nodo privado a terceros (403) y permite al creador', async () => {
    const privateNode = {
      id: 'mcp-priv',
      title: 'Private Tool',
      visibility: 'private',
      creator_id: 'owner-1',
    };
    const repo = {
      findById: jest.fn().mockResolvedValue(privateNode),
      findRecentUsageStats: jest.fn().mockResolvedValue([]),
    };
    const auditLogService = { logEvent: jest.fn().mockResolvedValue({ ok: true }) };
    const voteService = { summaryFor: jest.fn().mockResolvedValue({ likes: 1, dislikes: 0, total_uses: 3 }) };

    const proxy = new McpVisibilityProxy({
      mcpNodeRepository: repo,
      auditLogService,
      voteService,
      logger: silentLogger,
    });

    await expect(proxy.getNodeDetail('mcp-priv', null, '1.2.3.4')).rejects.toMatchObject({
      statusCode: 403,
      code: 'MCP_PRIVATE_FORBIDDEN',
    });

    await expect(proxy.getNodeDetail('mcp-priv', 'other-user', '1.2.3.4')).rejects.toMatchObject({
      statusCode: 403,
      code: 'MCP_PRIVATE_FORBIDDEN',
    });

    const ownerDetail = await proxy.getNodeDetail('mcp-priv', 'owner-1', '1.2.3.4');
    expect(ownerDetail.id).toBe('mcp-priv');
    expect(ownerDetail.total_calls).toBe(3);
  });

  it('McpNodeRepository.findPublicPaginated usa paginación SQL .range(offset, offset + limit - 1)', async () => {
    const rangeMock = jest.fn().mockResolvedValue({
      data: [{ id: 'mcp-1', title: 'Tool 1' }],
      count: 42,
      error: null,
    });

    const mockSupabase = {
      from: jest.fn(() => ({
        select: jest.fn().mockReturnThis(),
        eq: jest.fn().mockReturnThis(),
        order: jest.fn().mockReturnThis(),
        range: rangeMock,
      })),
    };

    const repo = new McpNodeRepository({ supabaseClient: mockSupabase });
    const proxy = new McpVisibilityProxy({
      mcpNodeRepository: repo,
      voteService: { listAggregates: jest.fn().mockResolvedValue([]) },
      logger: silentLogger,
    });
    const ctrl = new ControlPublicarNodoMCP({ mcpNodeRepository: repo, visibilityProxy: proxy });

    const res = await ctrl.listarNodosPublicos(2, 10);

    expect(rangeMock).toHaveBeenCalledWith(10, 19);
    expect(res.data).toHaveLength(1);
    expect(res.pagination).toEqual({
      page: 2,
      limit: 10,
      total: 42,
      hasMore: true,
    });
  });

  it('control_PublicarNodoMCP.publicarNodoMCP delega lectura de username en la entidad User e instancia McpNode.new', async () => {
    const mockGuardChain = { validateForCreate: jest.fn().mockResolvedValue(true) };
    const mockRepo = {
      create: jest.fn().mockResolvedValue({
        id: 'mcp-new-1',
        title: 'My Tool',
        tool_name: 'my_tool',
        creator_id: 'user-123',
        creator_username: 'alice',
        visibility: 'public',
      }),
    };
    const mockAudit = { logEvent: jest.fn().mockResolvedValue({ ok: true }) };
    const mockSupabase = {
      from: jest.fn((table) => {
        expect(table).toBe('users');
        return {
          select: jest.fn().mockReturnThis(),
          eq: jest.fn().mockReturnThis(),
          single: jest.fn().mockResolvedValue({ data: { username: 'alice' }, error: null }),
        };
      }),
    };

    const ctrl = new ControlPublicarNodoMCP({
      mcpNodeRepository: mockRepo,
      guardChain: mockGuardChain,
      auditLogService: mockAudit,
      supabaseClient: mockSupabase,
    });

    const created = await ctrl.publicarNodoMCP(
      'user-123',
      {
        title: 'My Tool',
        toolName: 'my_tool',
        toolDescription: 'Desc',
        inputSchema: { type: 'object' },
        endpointUrl: 'https://api.example.com/mcp',
      },
      '127.0.0.1'
    );

    expect(created).toMatchObject({
      id: 'mcp-new-1',
      creator_username: 'alice',
    });
    expect(mockRepo.create).toHaveBeenCalledWith(
      expect.objectContaining({
        creator_id: 'user-123',
        creator_username: 'alice',
      })
    );
  });
});

describe('Phase 4B — CU09: Invocar Herramienta MCP', () => {
  const makeNode = (overrides = {}) => ({
    id: 'mcp-uuid-1',
    title: 'Weather MCP',
    tool_name: 'get_weather',
    input_schema: { type: 'object', properties: { city: { type: 'string' } }, required: ['city'] },
    endpoint_url: 'https://api.weather.example/run',
    timeout_ms: 5000,
    price_per_call_cents: 0,
    creator_id: 'creator-1',
    visibility: 'public',
    total_calls: 0,
    revenue_generated_cents: 0,
    ...overrides,
  });

  const makeSafeSsrfProxy = (fetchImpl) => {
    const validator = new SsrfValidator({
      allowPrivateIp: false,
      dnsLookup: jest.fn().mockResolvedValue(['93.184.216.34']),
    });
    return new SsrfProtectionProxy({
      validator,
      fetchImpl,
      supabaseClient: { from: jest.fn(() => ({ insert: jest.fn().mockResolvedValue({ error: null }) })) },
      logger: silentLogger,
    });
  };

  it('invocación gratuita (price = 0): CERO llamadas a RPCs de cobro, éxito y sin payout', async () => {
    const freeNode = makeNode({ price_per_call_cents: 0 });
    const mockSupabase = { rpc: jest.fn() };
    const mockRepo = {
      findByIdForInvocation: jest.fn().mockResolvedValue(freeNode),
      createFreeUsageLog: jest.fn().mockResolvedValue('free-log-1'),
      updateUsageLogSuccess: jest.fn().mockResolvedValue({ settled: true, currentStatus: 'success' }),
      incrementMetricsAtomic: jest.fn().mockResolvedValue({ atomic: true }),
      markUsageLogFailed: jest.fn().mockResolvedValue(undefined),
    };
    const mockJobQueue = { enqueue: jest.fn() };
    const ssrfProxy = makeSafeSsrfProxy(
      jest.fn().mockResolvedValue({ ok: true, status: 200, json: async () => ({ temp: 24 }) })
    );

    const ctrl = new ControlInvocarHerramientaMCP({
      mcpNodeRepository: mockRepo,
      ssrfProxy,
      supabaseClient: mockSupabase,
      jobQueueService: mockJobQueue,
      logger: silentLogger,
    });

    const outcome = await ctrl.invocarDirecto('mcp-uuid-1', 'consumer-1', { city: 'Madrid' });

    expect(outcome.data).toEqual({ temp: 24 });
    expect(outcome.meta).toMatchObject({
      charge_cents: 0,
      status: 'success',
      usage_log_id: 'free-log-1',
    });
    // CERO RPCs de cobro
    expect(mockSupabase.rpc).not.toHaveBeenCalledWith('atomic_direct_mcp_charge', expect.anything());
    expect(mockSupabase.rpc).not.toHaveBeenCalledWith('atomic_mcp_charge', expect.anything());
    expect(mockRepo.createFreeUsageLog).toHaveBeenCalledTimes(1);
    expect(mockRepo.incrementMetricsAtomic).toHaveBeenCalledWith('mcp-uuid-1', 0, freeNode);
    expect(mockJobQueue.enqueue).not.toHaveBeenCalled();
  });

  it('invocación de pago (price > 0): cobro atómico + POST exitoso + encola mcp-payout con idempotencyKey', async () => {
    const paidNode = makeNode({ price_per_call_cents: 100 });
    const mockSupabase = {
      rpc: jest.fn().mockResolvedValueOnce({ data: 'paid-log-99', error: null }),
    };
    const mockRepo = {
      findByIdForInvocation: jest.fn().mockResolvedValue(paidNode),
      updateUsageLogSuccess: jest.fn().mockResolvedValue({ settled: true, currentStatus: 'success' }),
      incrementMetricsAtomic: jest.fn().mockResolvedValue({ atomic: true }),
    };
    const mockBadgeService = {
      resolveFeeBreakdown: jest.fn().mockResolvedValue({
        consumerChargeCents: 100,
        platformFeeCents: 10,
        creatorEarningsCents: 90,
      }),
    };
    const mockJobQueue = { enqueue: jest.fn().mockResolvedValue('job-payout-1') };
    const ssrfProxy = makeSafeSsrfProxy(
      jest.fn().mockResolvedValue({ ok: true, status: 200, json: async () => ({ forecast: 'clear' }) })
    );

    const ctrl = new ControlInvocarHerramientaMCP({
      mcpNodeRepository: mockRepo,
      ssrfProxy,
      supabaseClient: mockSupabase,
      badgeService: mockBadgeService,
      jobQueueService: mockJobQueue,
      logger: silentLogger,
    });

    const outcome = await ctrl.invocarDirecto('mcp-uuid-1', 'consumer-1', { city: 'Bogota' });

    expect(mockSupabase.rpc).toHaveBeenCalledWith('atomic_direct_mcp_charge', {
      p_consumer_user_id: 'consumer-1',
      p_mcp_node_id: 'mcp-uuid-1',
      p_amount: 100,
      p_description: 'Consumo directo de herramienta MCP: Weather MCP',
    });
    expect(outcome.data).toEqual({ forecast: 'clear' });
    expect(outcome.meta.charge_cents).toBe(100);
    expect(mockJobQueue.enqueue).toHaveBeenCalledWith(
      'mcp-payout',
      expect.objectContaining({
        creatorId: 'creator-1',
        amountCents: 90,
        mcpNodeId: 'mcp-uuid-1',
        usageLogId: 'paid-log-99',
        idempotencyKey: 'mcp-payout:paid-log-99',
      }),
      'mcp-payout:paid-log-99'
    );
  });

  it('invocación de pago: si atomic_complete_mcp_usage retorna settled:false, omite el payout al creador', async () => {
    const paidNode = makeNode({ price_per_call_cents: 100 });
    const mockSupabase = {
      rpc: jest
        .fn()
        .mockResolvedValueOnce({ data: 'paid-log-expired', error: null }) // atomic_direct_mcp_charge
        .mockResolvedValueOnce({ data: { settled: false, current_status: 'refunded' }, error: null }) // atomic_complete_mcp_usage
        .mockResolvedValueOnce({ data: null, error: null }), // atomic_increment_mcp_metrics
    };
    const mockRepo = new McpNodeRepository({ supabaseClient: mockSupabase });
    jest.spyOn(mockRepo, 'findByIdForInvocation').mockResolvedValue(paidNode);
    const mockBadgeService = {
      resolveFeeBreakdown: jest.fn().mockResolvedValue({
        consumerChargeCents: 100,
        platformFeeCents: 10,
        creatorEarningsCents: 90,
      }),
    };
    const mockJobQueue = { enqueue: jest.fn() };
    const ssrfProxy = makeSafeSsrfProxy(
      jest.fn().mockResolvedValue({ ok: true, status: 200, json: async () => ({ forecast: 'late' }) })
    );

    const ctrl = new ControlInvocarHerramientaMCP({
      mcpNodeRepository: mockRepo,
      ssrfProxy,
      supabaseClient: mockSupabase,
      badgeService: mockBadgeService,
      jobQueueService: mockJobQueue,
      logger: silentLogger,
    });

    await ctrl.invocarDirecto('mcp-uuid-1', 'consumer-1', { city: 'Lima' });

    expect(mockSupabase.rpc).toHaveBeenCalledWith('atomic_complete_mcp_usage', expect.objectContaining({
      p_usage_log_id: 'paid-log-expired',
      p_output_json: { forecast: 'late' },
      p_platform_fee_cents: 10,
      p_creator_earnings_cents: 90,
    }));
    expect(mockJobQueue.enqueue).not.toHaveBeenCalled();
  });

  it('fallo externo en invocación de pago dispara atomic_mcp_refund y retorna 502', async () => {
    const paidNode = makeNode({ price_per_call_cents: 50 });
    const mockSupabase = {
      rpc: jest
        .fn()
        .mockResolvedValueOnce({ data: 'paid-log-fail', error: null }) // atomic_direct_mcp_charge
        .mockResolvedValueOnce({ data: null, error: null }), // atomic_mcp_refund
    };
    const mockRepo = {
      findByIdForInvocation: jest.fn().mockResolvedValue(paidNode),
      updateUsageLogSuccess: jest.fn(),
      incrementMetricsAtomic: jest.fn(),
    };
    const mockBadgeService = {
      resolveFeeBreakdown: jest.fn().mockResolvedValue({
        consumerChargeCents: 50,
        platformFeeCents: 5,
        creatorEarningsCents: 45,
      }),
    };
    const mockJobQueue = { enqueue: jest.fn() };
    const ssrfProxy = makeSafeSsrfProxy(
      jest.fn().mockResolvedValue({ ok: false, status: 500, text: async () => 'Internal Server Error' })
    );

    const ctrl = new ControlInvocarHerramientaMCP({
      mcpNodeRepository: mockRepo,
      ssrfProxy,
      supabaseClient: mockSupabase,
      badgeService: mockBadgeService,
      jobQueueService: mockJobQueue,
      logger: silentLogger,
    });

    await expect(
      ctrl.invocarDirecto('mcp-uuid-1', 'consumer-1', { city: 'Quito' })
    ).rejects.toMatchObject({ statusCode: 502 });

    expect(mockSupabase.rpc).toHaveBeenCalledWith('atomic_mcp_refund', {
      p_usage_log_id: 'paid-log-fail',
      p_error_message: expect.stringContaining('HTTP 500'),
    });
    expect(mockJobQueue.enqueue).not.toHaveBeenCalled();
  });

  it('créditos insuficientes retorna 402 Payment Required (directo e integrado)', async () => {
    const paidNode = makeNode({ price_per_call_cents: 500 });
    const mockBadgeService = {
      resolveFeeBreakdown: jest.fn().mockResolvedValue({
        consumerChargeCents: 500,
        platformFeeCents: 50,
        creatorEarningsCents: 450,
      }),
    };

    const directStrategy = new PaidAtomicMcpBillingStrategy({
      supabaseClient: {
        rpc: jest.fn().mockResolvedValue({
          data: null,
          error: { message: 'INSUFFICIENT_CONSUMER_FUNDS: Saldo insuficiente' },
        }),
      },
      badgeService: mockBadgeService,
      logger: silentLogger,
    });

    await expect(
      directStrategy.charge(paidNode, { mode: 'direct', callerUserId: 'broke-user' })
    ).rejects.toMatchObject({ statusCode: 402, code: 'INSUFFICIENT_CONSUMER_FUNDS' });

    const integratedStrategy = new PaidAtomicMcpBillingStrategy({
      supabaseClient: {
        rpc: jest.fn().mockResolvedValue({
          data: null,
          error: { message: 'INSUFFICIENT_RAG_OWNER_FUNDS: Saldo insuficiente' },
        }),
      },
      badgeService: mockBadgeService,
      logger: silentLogger,
    });

    await expect(
      integratedStrategy.charge(paidNode, { mode: 'integrated', ragOwnerId: 'broke-owner', callerRagId: 'rag-1' })
    ).rejects.toThrow(McpInsufficientOwnerFundsError);
  });

  it('McpPayoutJobCommand ejecuta atomic_mcp_payout con firma exacta e idempotencia 23505', async () => {
    const mockSupabase = {
      rpc: jest
        .fn()
        .mockResolvedValueOnce({ data: null, error: null })
        .mockResolvedValueOnce({ data: null, error: { code: '23505', message: 'duplicate key' } }),
    };

    const cmd = new McpPayoutJobCommand(
      {
        creatorId: 'creator-1',
        amountCents: 90,
        mcpNodeId: 'mcp-1',
        usageLogId: 'usage-77',
        description: 'Ingreso por uso de MCP Tool: Weather',
      },
      { supabaseClient: mockSupabase, logger: silentLogger }
    );

    expect(cmd.getJobType()).toBe('mcp-payout');
    expect(cmd.getIdempotencyKey()).toBe('mcp-payout:usage-77');

    const first = await cmd.execute();
    expect(first).toEqual({ credited: true, referenceId: 'usage-77' });
    expect(mockSupabase.rpc).toHaveBeenCalledWith('atomic_mcp_payout', {
      p_creator_id: 'creator-1',
      p_amount: 90,
      p_description: 'Ingreso por uso de MCP Tool: Weather',
      p_usage_log_id: 'usage-77',
    });

    const second = await cmd.execute();
    expect(second).toEqual({ credited: false, skipped: true, reason: 'already_paid', referenceId: 'usage-77' });
  });
});
