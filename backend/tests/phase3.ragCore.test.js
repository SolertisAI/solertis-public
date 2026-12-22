'use strict';

/**
 * @file phase3.ragCore.test.js
 * @description Tests de integración y unidad para Fase 3 — Núcleo RAG (CU01, CU03, CU02):
 *   1. Creación atómica de Nodo RAG (`control_CrearConfigurarNodoRAG` + Guard Chain + `atomic_create_rag_aggregate`)
 *   2. Capacidades RAG (`control_ConfigurarCapacidadesRAG`): Tools con `headers_enc` + dual-read + anti-SSRF,
 *      Skills, MCP attach, y Prompts concurrentes vía `atomic_add_rag_prompt` / `atomic_remove_rag_prompt` por UUID
 *   3. Ingesta unificada (`control_IngestarFuentes` + `UnifiedIngestionPipeline`):
 *      - Deduplicación SHA-256 (`{ deduplicated: true }`)
 *      - Rechazo `400 DimensionMismatchError` en Edge AI cuando dimensión != `rag_configs.embedding_dimension`
 *      - Flujo completo Outbox: `control_IngestarFuentes` → `atomic_enqueue_ingestion_outbox` (`status = 'syncing'`)
 *        → `RagSyncOutboxWorker.processBatch()` → `status = 'completed'`
 *      - Tracking de `sql_source_configs.last_ingested_vector_ids`
 */

process.env.NODE_ENV = 'test';

const crypto = require('crypto');
const { CryptoService } = require('../lib/crypto');
const { ControlCrearConfigurarNodoRAG } = require('../controls/control_CrearConfigurarNodoRAG');
const { ControlConfigurarCapacidadesRAG } = require('../controls/control_ConfigurarCapacidadesRAG');
const { ControlIngestarFuentes } = require('../controls/control_IngestarFuentes');
const { EncryptedToolHeadersDecorator } = require('../services/rag/EncryptedToolHeadersDecorator');
const { RAGInfrastructureFactory } = require('../services/rag/RAGInfrastructureFactory');
const { SsrfProtectionProxy } = require('../proxies/SsrfProtectionProxy');
const SsrfValidator = require('../services/SsrfValidator');
const {
  DimensionMismatchError,
} = require('../services/ingestion/IngestionGuardChain');
const { UnifiedIngestionPipeline } = require('../services/ingestion/UnifiedIngestionPipeline');
const { RagSyncOutboxWorker } = require('../workers/RagSyncOutboxWorker');

/**
 * Crea un cliente Supabase in-memory realista con soporte para tablas y RPCs atómicas de Fase 1/3.
 */
function createInMemorySupabase(seed = {}) {
  const db = {
    users: [...(seed.users || [])],
    rag_nodes: [...(seed.rag_nodes || [])],
    rag_configs: [...(seed.rag_configs || [])],
    tools: [...(seed.tools || [])],
    skills: [...(seed.skills || [])],
    data_sources: [...(seed.data_sources || [])],
    sql_source_configs: [...(seed.sql_source_configs || [])],
    mcp_nodes: [...(seed.mcp_nodes || [])],
    rag_mcp_tools: [...(seed.rag_mcp_tools || [])],
    rag_evaluation_models: [...(seed.rag_evaluation_models || [])],
    rag_chunk_hashes: [...(seed.rag_chunk_hashes || [])],
    rag_sync_outbox: [...(seed.rag_sync_outbox || [])],
    mcp_security_audit_log: [...(seed.mcp_security_audit_log || [])],
  };

  class QueryBuilder {
    constructor(table) {
      this.table = table;
      this._filters = [];
      this._op = 'select';
      this._payload = null;
      this._single = false;
      this._maybeSingle = false;
      this._upsert = false;
    }

    select() {
      return this;
    }
    eq(col, val) {
      this._filters.push({ type: 'eq', col, val });
      return this;
    }
    in(col, vals) {
      this._filters.push({ type: 'in', col, vals });
      return this;
    }
    lt(col, val) {
      this._filters.push({ type: 'lt', col, val });
      return this;
    }
    order() {
      return this;
    }
    limit() {
      return this;
    }
    single() {
      this._single = true;
      return this;
    }
    maybeSingle() {
      this._maybeSingle = true;
      return this;
    }
    insert(payload) {
      this._op = 'insert';
      this._payload = payload;
      return this;
    }
    upsert(payload) {
      this._op = 'upsert';
      this._payload = payload;
      return this;
    }
    update(payload) {
      this._op = 'update';
      this._payload = payload;
      return this;
    }
    delete() {
      this._op = 'delete';
      return this;
    }

    _match(rows) {
      return rows.filter((row) =>
        this._filters.every((f) => {
          if (f.type === 'eq') return row[f.col] === f.val;
          if (f.type === 'in') return Array.isArray(f.vals) && f.vals.includes(row[f.col]);
          if (f.type === 'lt') return row[f.col] < f.val;
          return true;
        })
      );
    }

    async then(resolve) {
      if (!db[this.table]) db[this.table] = [];
      const rows = db[this.table];

      if (this._op === 'insert') {
        const items = Array.isArray(this._payload) ? this._payload : [this._payload];
        const inserted = items.map((item) => {
          const rec = { id: item.id || crypto.randomUUID(), created_at: new Date().toISOString(), ...item };
          rows.push(rec);
          return rec;
        });
        const data = this._single || !Array.isArray(this._payload) ? inserted[0] : inserted;
        return resolve({ data, error: null });
      }

      if (this._op === 'upsert') {
        const items = Array.isArray(this._payload) ? this._payload : [this._payload];
        for (const item of items) {
          const idx = rows.findIndex(
            (r) =>
              (item.rag_id && item.mcp_node_id && r.rag_id === item.rag_id && r.mcp_node_id === item.mcp_node_id) ||
              (item.id && r.id === item.id)
          );
          if (idx >= 0) {
            rows[idx] = { ...rows[idx], ...item };
          } else {
            rows.push({ ...item, added_at: new Date().toISOString() });
          }
        }
        return resolve({ data: items, error: null });
      }

      if (this._op === 'update') {
        const matched = this._match(rows);
        for (const row of matched) {
          Object.assign(row, this._payload);
        }
        const data = this._single || this._maybeSingle ? matched[0] || null : matched;
        return resolve({ data, error: null });
      }

      if (this._op === 'delete') {
        const matched = this._match(rows);
        const matchedSet = new Set(matched);
        db[this.table] = rows.filter((r) => !matchedSet.has(r));
        return resolve({ data: matched, error: null });
      }

      const matched = this._match(rows);
      if (this._single) {
        if (matched.length === 0) {
          return resolve({ data: null, error: { code: 'PGRST116', message: 'Not found' } });
        }
        return resolve({ data: matched[0], error: null });
      }
      if (this._maybeSingle) {
        return resolve({ data: matched[0] || null, error: null });
      }
      return resolve({ data: matched, error: null });
    }
  }

  const rpcCalls = [];

  const client = {
    __db: db,
    __rpcCalls: rpcCalls,
    from: jest.fn((table) => new QueryBuilder(table)),
    rpc: jest.fn(async (fnName, params) => {
      rpcCalls.push({ fnName, params });

      if (fnName === 'atomic_create_rag_aggregate') {
        const ragNode = params.p_rag_node || {};
        if (!ragNode.creator_id) {
          return { data: null, error: new Error('creator_id es obligatorio') };
        }
        const ragId = ragNode.id || `rag-${crypto.randomUUID().slice(0, 8)}`;
        const configId = crypto.randomUUID();

        db.rag_nodes.push({ ...ragNode, id: ragId });
        db.rag_configs.push({ ...(params.p_rag_config || {}), id: configId, rag_id: ragId });
        for (const t of params.p_tools || []) {
          db.tools.push({ id: crypto.randomUUID(), rag_id: ragId, ...t });
        }
        for (const s of params.p_skills || []) {
          db.skills.push({ id: crypto.randomUUID(), rag_id: ragId, ...s });
        }
        for (const ds of params.p_data_sources || []) {
          db.data_sources.push({ id: crypto.randomUUID(), rag_id: ragId, ...ds });
        }
        for (const m of params.p_mcp_tools || []) {
          db.rag_mcp_tools.push({ rag_id: ragId, ...m });
        }
        for (const em of params.p_eval_models || []) {
          db.rag_evaluation_models.push({ id: crypto.randomUUID(), resource_id: ragId, ...em });
        }

        return { data: { success: true, rag_id: ragId, config_id: configId }, error: null };
      }

      if (fnName === 'atomic_add_rag_prompt') {
        const node = db.rag_nodes.find((n) => n.id === params.p_rag_id);
        if (!node) return { data: null, error: new Error('RAG_NOT_FOUND') };
        const promptObj = {
          ...params.p_prompt_obj,
          id: params.p_prompt_obj?.id || crypto.randomUUID(),
        };
        node.prompts = [...(Array.isArray(node.prompts) ? node.prompts : []), promptObj];
        return { data: [...node.prompts], error: null };
      }

      if (fnName === 'atomic_remove_rag_prompt') {
        const node = db.rag_nodes.find((n) => n.id === params.p_rag_id);
        if (!node) return { data: null, error: new Error('RAG_NOT_FOUND') };
        node.prompts = (Array.isArray(node.prompts) ? node.prompts : []).filter(
          (p) => String(p?.id || '') !== String(params.p_prompt_id)
        );
        return { data: [...node.prompts], error: null };
      }

      if (fnName === 'atomic_enqueue_ingestion_outbox') {
        if (!['neo4j', 'pinecone'].includes(params.p_target_engine)) {
          return { data: { success: false, message: 'target_engine inválido.' }, error: null };
        }
        let insertedChunks = 0;
        for (const ch of params.p_chunks || []) {
          const exists = db.rag_chunk_hashes.some(
            (r) => r.rag_id === params.p_rag_id && r.content_hash === ch.content_hash
          );
          if (!exists && ch.content_hash && ch.content_hash.length === 64) {
            db.rag_chunk_hashes.push({
              id: crypto.randomUUID(),
              rag_id: params.p_rag_id,
              data_source_id: params.p_data_source_id,
              content_hash: ch.content_hash,
              vector_id: ch.vector_id,
              embedding_dimension: ch.embedding_dimension ?? params.p_embedding_dimension,
              embedding_model_version: ch.embedding_model_version ?? params.p_embedding_model_version,
            });
            insertedChunks += 1;
          }
        }

        let outboxRow = db.rag_sync_outbox.find((o) => o.idempotency_key === params.p_idempotency_key);
        if (!outboxRow) {
          outboxRow = {
            id: crypto.randomUUID(),
            rag_id: params.p_rag_id,
            data_source_id: params.p_data_source_id,
            target_engine: params.p_target_engine,
            operation: params.p_operation,
            payload: params.p_payload,
            idempotency_key: params.p_idempotency_key,
            status: 'pending',
            attempts: 0,
            max_attempts: 5,
            created_at: new Date().toISOString(),
          };
          db.rag_sync_outbox.push(outboxRow);
        }

        if (params.p_data_source_id) {
          const ds = db.data_sources.find((d) => d.id === params.p_data_source_id);
          if (ds) {
            ds.status = 'syncing';
            ds.chunk_count = (ds.chunk_count || 0) + insertedChunks;
          }
        }

        if (params.p_embedding_dimension) {
          const cfg = db.rag_configs.find((c) => c.rag_id === params.p_rag_id);
          if (cfg) {
            cfg.embedding_dimension = cfg.embedding_dimension || params.p_embedding_dimension;
            cfg.embedding_locked_at = cfg.embedding_locked_at || new Date().toISOString();
          }
        }

        return {
          data: { success: true, outbox_id: outboxRow.id, inserted_chunks: insertedChunks },
          error: null,
        };
      }

      if (fnName === 'claim_outbox_event_atomic') {
        const table = params.p_table_name;
        const batchSize = params.p_batch_size || 10;
        const claimed = [];
        for (const row of db[table] || []) {
          if (claimed.length >= batchSize) break;
          if (row.status === 'pending' && row.attempts < row.max_attempts) {
            row.status = 'processing';
            row.attempts += 1;
            claimed.push({ ...row });
          }
        }
        return { data: claimed, error: null };
      }

      return { data: null, error: null };
    }),
  };

  return client;
}

const VALID_WIZARD_FORM = {
  name: 'RAG Arquitectura Fase 3',
  shortDescription: 'Nodo RAG con creación atómica',
  category: 'Tecnología',
  tags: ['rag', 'phase3'],
  visibility: 'public',
  dbEngine: 'Neo4j',
  neo4jUrl: 'neo4j+s://demo.databases.neo4j.io',
  neo4jUser: 'neo4j',
  neo4jPassword: 'super-secret-neo4j-pass',
  neo4jDatabase: 'neo4j',
  inferenceModel: { provider: 'deepseek', model: 'deepseek-chat', apiKey: 'sk-inf-123' },
  ingestionModel: { provider: 'deepseek', model: 'deepseek-chat', apiKey: 'sk-ing-123' },
  embeddingModel: { provider: 'edge-ai', model: 'edge-nomic-embed-text-v1.5', apiKey: '', dimensions: 768 },
  judgeModel: { provider: 'gemini', modelName: 'gemini-2.0-flash', apiKey: 'sk-judge-123' },
  benchmarks: [{ question: '¿Qué es Solertis?', idealAnswer: 'Plataforma RAG.' }],
  tools: [
    {
      name: 'Billing Tool',
      description: 'Consulta facturas',
      mcpUrl: 'https://api.example.com/mcp/billing',
      headers: { Authorization: 'Bearer super-secret-tool-token' },
    },
  ],
  skills: [{ name: 'Tono Formal', description: 'Estilo', content: 'Responde siempre de forma técnica.' }],
};

describe('Phase 3 — Núcleo RAG (CU01, CU03, CU02)', () => {
  // ═══════════════════════════════════════════════════════════════════════════
  // 1. CU01 — Creación Atómica de Nodo RAG
  // ═══════════════════════════════════════════════════════════════════════════
  describe('CU01 — control_CrearConfigurarNodoRAG + GuardChain + atomic_create_rag_aggregate', () => {
    it('crea el agregado completo atómicamente vía atomic_create_rag_aggregate, cifra credenciales/headers y sanitiza la respuesta', async () => {
      const creatorId = '11111111-1111-4111-8111-111111111111';
      const mockSupabase = createInMemorySupabase({
        users: [{ id: creatorId, username: 'arquitecto', credits: 1000 }],
      });
      const mockBadgeService = { awardBadge: jest.fn().mockResolvedValue(true) };
      const mockWalletService = { getBalance: jest.fn().mockResolvedValue({ credits: 1000 }) };

      const ctrl = new ControlCrearConfigurarNodoRAG({
        supabaseClient: mockSupabase,
        badgeService: mockBadgeService,
        walletService: mockWalletService,
      });

      const res = await ctrl.ejecutarCreacionNodo(VALID_WIZARD_FORM, creatorId);

      expect(res.statusCode).toBe(201);
      expect(res.body.data.rag.id).toBeDefined();
      expect(res.body.data.rag.title).toBe('RAG Arquitectura Fase 3');

      // Verificar llamada exacta a RPC atómica
      const rpcCall = mockSupabase.__rpcCalls.find((c) => c.fnName === 'atomic_create_rag_aggregate');
      expect(rpcCall).toBeDefined();
      expect(rpcCall.params.p_rag_config.embedding_dimension).toBe(768);
      expect(rpcCall.params.p_rag_config.encryption_key_version).toBe(1);
      expect(rpcCall.params.p_rag_config.mid_mapping).toEqual({});
      expect(rpcCall.params.p_rag_config.neo4j_password_enc).toMatch(/^v1:/);

      // Tool headers cifrados en headers_enc y nunca en texto plano en headers
      expect(mockSupabase.__db.tools).toHaveLength(1);
      const savedTool = mockSupabase.__db.tools[0];
      expect(savedTool.headers).toBeNull();
      expect(savedTool.headers_enc).toMatch(/^v1:/);
      expect(savedTool.headers_enc).not.toContain('super-secret-tool-token');

      // Respuesta sanitizada (sin secretos)
      expect(res.body.data.config.neo4j_password_enc).toBeUndefined();
      expect(mockBadgeService.awardBadge).toHaveBeenCalledWith(creatorId, 'FIRST_RAG');
    });

    it('rechaza en WalletBalanceGuard cuando el creador no tiene créditos suficientes para el pool de campaña', async () => {
      const creatorId = '11111111-1111-4111-8111-111111111111';
      const mockSupabase = createInMemorySupabase();
      const mockWalletService = { getBalance: jest.fn().mockResolvedValue({ credits: 50 }) };

      const ctrl = new ControlCrearConfigurarNodoRAG({
        supabaseClient: mockSupabase,
        walletService: mockWalletService,
        badgeService: { awardBadge: jest.fn() },
      });

      const now = Date.now();
      const formWithCampaign = {
        ...VALID_WIZARD_FORM,
        rewardEnabled: true,
        campaignPrizePool: 500,
        campaignStartDate: new Date(now + 60_000).toISOString(),
        campaignEndDate: new Date(now + 7 * 24 * 3600_000).toISOString(),
        ragasMetrics: { faithfulness: 0.25, answerRelevance: 0.25, contextPrecision: 0.25, contextRecall: 0.25 },
      };

      const res = await ctrl.ejecutarCreacionNodo(formWithCampaign, creatorId);
      expect(res.statusCode).toBe(400);
      expect(res.body.message).toMatch(/Créditos insuficientes/i);
      expect(mockSupabase.rpc).not.toHaveBeenCalled();
    });

    it('rechaza en ModelRegistryGuard cuando el modelo de inferencia no existe en el registro', async () => {
      const creatorId = '11111111-1111-4111-8111-111111111111';
      const mockSupabase = createInMemorySupabase();
      const ctrl = new ControlCrearConfigurarNodoRAG({
        supabaseClient: mockSupabase,
        badgeService: { awardBadge: jest.fn() },
      });

      const formBadModel = {
        ...VALID_WIZARD_FORM,
        inferenceModel: { provider: 'openai', model: 'non-existent-model-999', apiKey: 'sk-test' },
      };

      const res = await ctrl.ejecutarCreacionNodo(formBadModel, creatorId);
      expect(res.statusCode).toBe(400);
      expect(res.body.message).toMatch(/no reconocido/i);
      expect(mockSupabase.rpc).not.toHaveBeenCalled();
    });

    it('RAGInfrastructureFactory resuelve conectores Neo4j y Pinecone y metadatos de embeddings', () => {
      const factory = new RAGInfrastructureFactory();
      const pineconeConn = factory.getVectorConnector('Pinecone');
      const cfg = pineconeConn.prepareConnectionConfig({
        pineconeApiKey: 'pk-secret-123',
        pineconeIndexHost: 'https://idx.pinecone.io',
      });
      expect(cfg.pinecone_api_key_enc).toMatch(/^v1:/);
      expect(cfg.pinecone_api_key_enc).not.toContain('pk-secret-123');
      expect(cfg.pinecone_index_host).toBe('https://idx.pinecone.io');
    });
  });

  // ═══════════════════════════════════════════════════════════════════════════
  // 2. CU03 — Capacidades RAG: EncryptedToolHeadersDecorator, SSRF, Prompts UUID
  // ═══════════════════════════════════════════════════════════════════════════
  describe('CU03 — control_ConfigurarCapacidadesRAG (Tools, Dual-Read, SSRF, Prompts atómicos)', () => {
    it('cifra tools.headers en headers_enc (nunca plaintext), soporta dual-read y rechaza URLs SSRF', async () => {
      const ownerId = '22222222-2222-4222-8222-222222222222';
      const ragId = 'rag-cu03-1';
      const mockSupabase = createInMemorySupabase({
        rag_nodes: [{ id: ragId, creator_id: ownerId, prompts: [] }],
      });

      // SsrfValidator con DNS mockeado: permite api.example.com (IP pública) y bloquea loopback/metadata
      const validator = new SsrfValidator({
        allowPrivateIp: false,
        dnsLookup: async (host) => {
          if (host === 'api.example.com') return ['93.184.216.34'];
          return ['127.0.0.1'];
        },
      });
      const ssrfProxy = new SsrfProtectionProxy({ validator, supabaseClient: mockSupabase });
      const decorator = new EncryptedToolHeadersDecorator();

      const ragNodeRepo = {
        verifyOwnership: jest.fn(async (id, uid) => {
          const n = mockSupabase.__db.rag_nodes.find((r) => r.id === id);
          if (!n || n.creator_id !== uid) {
            const e = new Error('Forbidden');
            e.statusCode = 403;
            throw e;
          }
          return n;
        }),
      };

      const ctrl = new ControlConfigurarCapacidadesRAG({
        supabaseClient: mockSupabase,
        ragNodeRepository: ragNodeRepo,
        ssrfProxy,
        headersDecorator: decorator,
      });

      // 1. SSRF rejection (loopback & cloud metadata)
      await expect(
        ctrl.configurarTool(ragId, ownerId, {
          name: 'Evil Tool',
          mcpUrl: 'http://127.0.0.1:8080/admin',
          headers: { Authorization: 'Bearer secret' },
        })
      ).rejects.toMatchObject({ statusCode: 400 });

      await expect(
        ctrl.configurarTool(ragId, ownerId, {
          name: 'Metadata Tool',
          mcpUrl: 'http://169.254.169.254/latest/meta-data/',
        })
      ).rejects.toMatchObject({ statusCode: 400 });

      expect(mockSupabase.__db.tools).toHaveLength(0);

      // 2. Creación válida: headers cifrados en `headers_enc`, nunca plaintext en DB ni en respuesta
      const created = await ctrl.configurarTool(ragId, ownerId, {
        name: 'CRM Lookup',
        description: 'Busca clientes',
        mcpUrl: 'https://api.example.com/tools/crm',
        headers: { Authorization: 'Bearer crm-secret-xyz', 'X-Tenant': 'acme' },
      });

      expect(created.name).toBe('CRM Lookup');
      expect(created.has_headers).toBe(true);
      expect(created.headers).toBeUndefined();
      expect(created.headers_enc).toBeUndefined();

      const stored = mockSupabase.__db.tools[0];
      expect(stored.headers ?? null).toBeNull();
      expect(stored.headers_enc).toMatch(/^v1:/);
      expect(stored.headers_enc).not.toContain('crm-secret-xyz');

      // 3. Dual-Read: descifra `headers_enc` primero
      expect(decorator.revealHeaders(stored)).toEqual({
        Authorization: 'Bearer crm-secret-xyz',
        'X-Tenant': 'acme',
      });

      // 4. Dual-Read fallback a plaintext `headers` para registros legados (fase Expand)
      expect(
        decorator.revealHeaders({ headers: { Authorization: 'Bearer legacy-plain' }, headers_enc: null })
      ).toEqual({ Authorization: 'Bearer legacy-plain' });
    });

    it('ejecuta altas concurrentes y borrado por UUID en Prompts sin lost-update (atomic_add_rag_prompt / atomic_remove_rag_prompt)', async () => {
      const ownerId = '22222222-2222-4222-8222-222222222222';
      const ragId = 'rag-prompts-1';
      const mockSupabase = createInMemorySupabase({
        rag_nodes: [{ id: ragId, creator_id: ownerId, prompts: [] }],
      });
      const ragNodeRepo = { verifyOwnership: jest.fn().mockResolvedValue({ id: ragId, creator_id: ownerId }) };

      const ctrl = new ControlConfigurarCapacidadesRAG({
        supabaseClient: mockSupabase,
        ragNodeRepository: ragNodeRepo,
      });

      // Dos altas concurrentes simultáneas
      const [resA, resB] = await Promise.all([
        ctrl.gestionarPrompt(ragId, ownerId, 'add', { label: 'Resumen', text: 'Resume el documento' }),
        ctrl.gestionarPrompt(ragId, ownerId, 'add', { label: 'Auditoría', text: 'Lista riesgos' }),
      ]);

      expect(resA.length).toBeGreaterThanOrEqual(1);
      expect(resB.length).toBe(2);

      const finalPrompts = mockSupabase.__db.rag_nodes[0].prompts;
      expect(finalPrompts).toHaveLength(2);
      expect(finalPrompts[0].id).toBeDefined();
      expect(finalPrompts[1].id).toBeDefined();
      expect(finalPrompts[0].id).not.toBe(finalPrompts[1].id);

      // Verificar que usó la firma exacta `p_prompt_obj` de atomic_add_rag_prompt
      const addCalls = mockSupabase.__rpcCalls.filter((c) => c.fnName === 'atomic_add_rag_prompt');
      expect(addCalls).toHaveLength(2);
      expect(addCalls[0].params).toHaveProperty('p_rag_id', ragId);
      expect(addCalls[0].params).toHaveProperty('p_prompt_obj');

      // Eliminar el primer prompt por su UUID estable
      const idToRemove = finalPrompts[0].id;
      const idToKeep = finalPrompts[1].id;
      const afterDelete = await ctrl.gestionarPrompt(ragId, ownerId, 'delete', { promptId: idToRemove });

      expect(afterDelete).toHaveLength(1);
      expect(afterDelete[0].id).toBe(idToKeep);

      const removeCall = mockSupabase.__rpcCalls.find((c) => c.fnName === 'atomic_remove_rag_prompt');
      expect(removeCall.params).toEqual({ p_rag_id: ragId, p_prompt_id: idToRemove });
    });
  });

  // ═══════════════════════════════════════════════════════════════════════════
  // 3. CU02 — Ingesta Unificada, Deduplicación SHA-256, Edge AI 400 y Outbox
  // ═══════════════════════════════════════════════════════════════════════════
  describe('CU02 — control_IngestarFuentes + UnifiedIngestionPipeline + RagSyncOutboxWorker', () => {
    it('retorna { deduplicated: true } cuando todos los chunks ya existen en rag_chunk_hashes (SHA-256)', async () => {
      const ownerId = '33333333-3333-4333-8333-333333333333';
      const ragId = 'rag-dedup-1';
      const chunkContent = 'La política de seguridad exige AES-256-GCM en reposo.';
      const existingHash = CryptoService.hashSha256(chunkContent);

      const mockSupabase = createInMemorySupabase({
        rag_nodes: [{ id: ragId, creator_id: ownerId, dimensions: 384 }],
        rag_configs: [{ rag_id: ragId, neo4j_uri: 'neo4j+s://demo.neo4j.io', embedding_dimension: 384 }],
        rag_chunk_hashes: [{ rag_id: ragId, content_hash: existingHash }],
      });
      const ragNodeRepo = { verifyOwnership: jest.fn().mockResolvedValue({ id: ragId, creator_id: ownerId }) };

      const ctrl = new ControlIngestarFuentes({
        supabaseClient: mockSupabase,
        ragNodeRepository: ragNodeRepo,
      });

      const result = await ctrl.ingestarChunksEdge(ragId, ownerId, {
        sourceId: 'edge-src-dedup',
        fileName: 'politica.md',
        chunks: [{ content: chunkContent, embedding: new Array(384).fill(0.25) }],
      });

      expect(result.deduplicated).toBe(true);
      expect(result.chunksProcessed).toBe(0);
      // No debe haber encolado ningún evento en outbox
      expect(mockSupabase.__db.rag_sync_outbox).toHaveLength(0);
    });

    it('rechaza con 400 DimensionMismatchError cuando la dimensión Edge AI difiere de rag_configs.embedding_dimension', async () => {
      const ownerId = '33333333-3333-4333-8333-333333333333';
      const ragId = 'rag-dim-1';

      const mockSupabase = createInMemorySupabase({
        rag_nodes: [{ id: ragId, creator_id: ownerId, dimensions: 768 }],
        rag_configs: [{ rag_id: ragId, neo4j_uri: 'neo4j+s://demo.neo4j.io', embedding_dimension: 768 }],
      });
      const ragNodeRepo = { verifyOwnership: jest.fn().mockResolvedValue({ id: ragId, creator_id: ownerId }) };

      const ctrl = new ControlIngestarFuentes({
        supabaseClient: mockSupabase,
        ragNodeRepository: ragNodeRepo,
      });

      await expect(
        ctrl.ingestarChunksEdge(ragId, ownerId, {
          sourceId: 'edge-wrong-dim',
          fileName: 'bad_vectors.md',
          chunks: [{ content: 'Chunk con 384d en nodo 768d', embedding: new Array(384).fill(0.1) }],
        })
      ).rejects.toThrow(DimensionMismatchError);

      try {
        await ctrl.ingestarChunksEdge(ragId, ownerId, {
          sourceId: 'edge-wrong-dim',
          chunks: [{ content: 'Chunk con 384d en nodo 768d', embedding: new Array(384).fill(0.1) }],
        });
      } catch (err) {
        expect(err.statusCode).toBe(400);
        expect(err.code).toBe('DIMENSION_MISMATCH');
        expect(err.actualDimension).toBe(384);
        expect(err.expectedDimension).toBe(768);
      }

      expect(mockSupabase.__db.rag_sync_outbox).toHaveLength(0);
    });

    it('flujo completo Outbox: control_IngestarFuentes → atomic_enqueue_ingestion_outbox (syncing) → RagSyncOutboxWorker.processBatch() (completed)', async () => {
      const ownerId = '33333333-3333-4333-8333-333333333333';
      const ragId = 'rag-outbox-e2e';
      const encryptedNeo4jPass = CryptoService.encrypt('neo4j-secret');

      const mockSupabase = createInMemorySupabase({
        rag_nodes: [{ id: ragId, creator_id: ownerId, dimensions: 384 }],
        rag_configs: [
          {
            rag_id: ragId,
            neo4j_uri: 'neo4j+s://demo.databases.neo4j.io',
            neo4j_user: 'neo4j',
            neo4j_password_enc: encryptedNeo4jPass,
            embedding_dimension: 384,
            embedding_model: 'edge-multilingual-e5-small',
          },
        ],
      });
      const ragNodeRepo = { verifyOwnership: jest.fn().mockResolvedValue({ id: ragId, creator_id: ownerId }) };

      // 1. Ingesta vía control_IngestarFuentes
      const ctrl = new ControlIngestarFuentes({
        supabaseClient: mockSupabase,
        ragNodeRepository: ragNodeRepo,
      });

      const ingestRes = await ctrl.ingestarChunksEdge(ragId, ownerId, {
        sourceId: 'edge-e2e-1',
        fileName: 'arquitectura.md',
        chunks: [
          { content: 'Primer chunk arquitectónico', embedding: new Array(384).fill(0.5) },
          { content: 'Segundo chunk arquitectónico', embedding: new Array(384).fill(0.6) },
        ],
      });

      expect(ingestRes.deduplicated).toBe(false);
      expect(ingestRes.chunksProcessed).toBe(2);
      expect(ingestRes.status).toBe('syncing');
      expect(ingestRes.outboxId).toBeDefined();

      // Estado intermedio en PostgreSQL tras atomic_enqueue_ingestion_outbox
      expect(mockSupabase.__db.rag_chunk_hashes).toHaveLength(2);
      expect(mockSupabase.__db.rag_sync_outbox).toHaveLength(1);
      expect(mockSupabase.__db.rag_sync_outbox[0].status).toBe('pending');
      expect(mockSupabase.__db.rag_sync_outbox[0].target_engine).toBe('neo4j');

      const dsBeforeWorker = mockSupabase.__db.data_sources.find((d) => d.id === ingestRes.sourceId);
      expect(dsBeforeWorker.status).toBe('syncing');

      // 2. Relay mediante RagSyncOutboxWorker.processBatch()
      const mockNeo4jHelper = {
        mergeChunksIdempotent: jest.fn().mockResolvedValue({ merged: 2 }),
      };

      const worker = new RagSyncOutboxWorker({
        supabaseClient: mockSupabase,
        neo4jHelper: mockNeo4jHelper,
        logger: { info: jest.fn(), warn: jest.fn(), error: jest.fn() },
      });

      const batchStats = await worker.processBatch();

      expect(batchStats).toEqual({
        claimed: 1,
        completed: 1,
        retried: 0,
        deadLettered: 0,
      });
      expect(mockNeo4jHelper.mergeChunksIdempotent).toHaveBeenCalledTimes(1);

      // Estado final: outbox completed y data_sources.status === 'completed'
      expect(mockSupabase.__db.rag_sync_outbox[0].status).toBe('completed');
      const dsAfterWorker = mockSupabase.__db.data_sources.find((d) => d.id === ingestRes.sourceId);
      expect(dsAfterWorker.status).toBe('completed');
    });

    it('UnifiedIngestionPipeline registra last_ingested_vector_ids en sql_source_configs para fuentes SQL', async () => {
      const ragId = 'rag-sql-outbox';
      const dsId = crypto.randomUUID();

      const mockSupabase = createInMemorySupabase({
        rag_nodes: [{ id: ragId, creator_id: 'owner-1', dimensions: 384 }],
        rag_configs: [{ rag_id: ragId, pinecone_api_key_enc: 'v1:enc', embedding_dimension: 384 }],
        data_sources: [{ id: dsId, rag_id: ragId, type: 'sql_db', status: 'pending' }],
        sql_source_configs: [{ id: crypto.randomUUID(), data_source_id: dsId, last_ingested_vector_ids: [] }],
      });

      const mockSqlClient = {
        connect: jest.fn().mockResolvedValue(),
        getTables: jest.fn().mockResolvedValue(['public.orders']),
        queryRows: jest.fn().mockResolvedValue([
          { id: 1, total: 99.5 },
          { id: 2, total: 149.0 },
        ]),
        disconnect: jest.fn().mockResolvedValue(),
      };

      const ssrfValidator = new SsrfValidator({
        allowPrivateIp: false,
        dnsLookup: async () => ['93.184.216.34'],
      });

      const pipeline = new UnifiedIngestionPipeline({
        supabaseClient: mockSupabase,
        ssrfValidator,
        infraFactory: {
          createRelationalClient: () => mockSqlClient,
          normalizeTargetEngine: () => 'pinecone',
        },
        resolveEmbeddingConfig: jest.fn().mockResolvedValue(null),
        embedText: jest.fn().mockResolvedValue(new Array(384).fill(0.42)),
      });

      const res = await pipeline.executeIngestion({
        ragId,
        dataSourceId: dsId,
        sourceId: dsId,
        sourceType: 'sql_db',
        skipOwnership: true,
        dbType: 'postgresql',
        connectionString: 'postgresql://user:pass@db.example.com:5432/shop',
        tablesToIngest: ['public.orders'],
      });

      expect(res.chunksProcessed).toBe(2);
      expect(res.status).toBe('syncing');
      expect(res.vectorIds).toHaveLength(2);

      const sqlCfg = mockSupabase.__db.sql_source_configs[0];
      expect(sqlCfg.last_ingested_vector_ids).toEqual(res.vectorIds);
      expect(sqlCfg.ingestion_status).toBe('syncing');
    });
  });
});
