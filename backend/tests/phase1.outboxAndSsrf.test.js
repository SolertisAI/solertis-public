'use strict';

/**
 * @file phase1.outboxAndSsrf.test.js
 * @description Tests unitarios y de integración (con boundaries mockeados) para Fase 1 Parte B:
 *   - RagSyncOutboxWorker (claim, Neo4j/Pinecone sync, retry backoff, dead_letter, purgeCompleted)
 *   - FinancialOutboxWorker (claim, atomic_apply_kpi_delta, retry backoff, dead_letter, purgeCompleted)
 *   - FinancialEventBus (publish durable en financial_events_outbox, idempotencia, observers)
 *   - SsrfProtectionProxy (validateSafeUrl, executeSafePost + audit + circuit breaker, invokeExternalTool)
 */

const { RagSyncOutboxWorker } = require('../workers/RagSyncOutboxWorker');
const { FinancialOutboxWorker } = require('../workers/FinancialOutboxWorker');
const { FinancialEventBus } = require('../services/FinancialEventBus');
const { SsrfProtectionProxy, CircuitBreakerOpenError } = require('../proxies/SsrfProtectionProxy');
const SsrfValidator = require('../services/SsrfValidator');
const cryptoService = require('../lib/crypto');

const createMockLogger = () => ({
  info: jest.fn(),
  warn: jest.fn(),
  error: jest.fn(),
  debug: jest.fn(),
});

/**
 * Crea un cliente Supabase mock con seguimiento de mutaciones por tabla y RPCs.
 */
function createMockSupabase({ rpcImpl, tables = {} } = {}) {
  const operations = [];

  const from = jest.fn((tableName) => {
    const tableHandlers = tables[tableName] || {};

    return {
      select: jest.fn(() => ({
        eq: jest.fn((col, val) => ({
          single: jest.fn(async () => {
            operations.push({ op: 'select', table: tableName, col, val });
            if (tableHandlers.selectSingle) {
              return tableHandlers.selectSingle(col, val);
            }
            return { data: null, error: null };
          }),
        })),
      })),
      insert: jest.fn((row) => {
        operations.push({ op: 'insert', table: tableName, row });
        const resultPromise = Promise.resolve(
          tableHandlers.insert ? tableHandlers.insert(row) : { data: { id: 'evt-new-1', ...row }, error: null }
        );
        return {
          then: (resolve, reject) => resultPromise.then(resolve, reject),
          select: jest.fn(() => ({
            single: jest.fn(() => resultPromise),
          })),
        };
      }),
      update: jest.fn((patch) => ({
        eq: jest.fn(async (col, val) => {
          operations.push({ op: 'update', table: tableName, patch, col, val });
          if (tableHandlers.update) {
            return tableHandlers.update(patch, col, val);
          }
          return { data: null, error: null };
        }),
      })),
      delete: jest.fn(() => ({
        eq: jest.fn((eqCol, eqVal) => ({
          lt: jest.fn((ltCol, ltVal) => ({
            select: jest.fn(async (selCols) => {
              operations.push({ op: 'delete', table: tableName, eqCol, eqVal, ltCol, ltVal, selCols });
              if (tableHandlers.delete) {
                return tableHandlers.delete({ eqCol, eqVal, ltCol, ltVal });
              }
              return { data: [{ id: 'old-1' }, { id: 'old-2' }], error: null };
            }),
          })),
        })),
      })),
    };
  });

  const rpc = jest.fn(async (fnName, params) => {
    operations.push({ op: 'rpc', fnName, params });
    if (rpcImpl) {
      return rpcImpl(fnName, params);
    }
    return { data: [], error: null };
  });

  return { from, rpc, operations };
}

describe('Phase 1B — RagSyncOutboxWorker', () => {
  it('claims events atomically, syncs to Neo4j, marks outbox completed and updates data_sources.status = completed', async () => {
    const claimedEvent = {
      id: 'outbox-1',
      rag_id: 'rag-abc',
      data_source_id: 'ds-123',
      target_engine: 'neo4j',
      operation: 'upsert_chunks',
      payload: {
        credentials: { uri: 'neo4j+s://test.databases.neo4j.io', user: 'neo4j', password: 'secret' },
        source: { sourceId: 'ds-123', name: 'doc.pdf', description: 'test' },
        chunks: [{ chunkId: 'c1', content: 'hello', embedding: [0.1, 0.2], concepts: [] }],
      },
      attempts: 1,
      max_attempts: 5,
    };

    const mockSupabase = createMockSupabase({
      rpcImpl: async (fnName) => {
        if (fnName === 'claim_outbox_event_atomic') {
          return { data: [claimedEvent], error: null };
        }
        return { data: null, error: null };
      },
    });
    const mockNeo4j = { bulkInsertKnowledge: jest.fn().mockResolvedValue(undefined) };
    const worker = new RagSyncOutboxWorker({
      supabaseClient: mockSupabase,
      logger: createMockLogger(),
      neo4jHelper: mockNeo4j,
    });

    const stats = await worker.processBatch();

    expect(stats).toEqual({ claimed: 1, completed: 1, retried: 0, deadLettered: 0 });
    expect(mockSupabase.rpc).toHaveBeenCalledWith('claim_outbox_event_atomic', {
      p_table_name: 'rag_sync_outbox',
      p_lock_seconds: 120,
      p_batch_size: 10,
    });
    expect(mockNeo4j.bulkInsertKnowledge).toHaveBeenCalledTimes(1);

    const outboxUpdate = mockSupabase.operations.find(
      (o) => o.op === 'update' && o.table === 'rag_sync_outbox' && o.val === 'outbox-1'
    );
    expect(outboxUpdate.patch.status).toBe('completed');
    expect(outboxUpdate.patch.processed_at).toBeTruthy();
    expect(outboxUpdate.patch.locked_until).toBeNull();

    const dsUpdate = mockSupabase.operations.find(
      (o) => o.op === 'update' && o.table === 'data_sources' && o.val === 'ds-123'
    );
    expect(dsUpdate.patch.status).toBe('completed');
  });

  it('syncs upsert_chunks to Pinecone using upsertVectors', async () => {
    const claimedEvent = {
      id: 'outbox-pc-1',
      rag_id: 'rag-pc',
      data_source_id: 'ds-pc',
      target_engine: 'pinecone',
      operation: 'upsert_chunks',
      payload: {
        credentials: { apiKey: 'pc-key', indexHost: 'idx-test' },
        chunks: [{ content_hash: 'a'.repeat(64), content: 'chunk text', embedding: [0.5, 0.5] }],
      },
      attempts: 1,
      max_attempts: 5,
    };

    const mockSupabase = createMockSupabase({
      rpcImpl: async () => ({ data: [claimedEvent], error: null }),
    });
    const mockPinecone = { upsertVectors: jest.fn().mockResolvedValue(undefined) };
    const worker = new RagSyncOutboxWorker({
      supabaseClient: mockSupabase,
      logger: createMockLogger(),
      pineconeHelper: mockPinecone,
    });

    const stats = await worker.processBatch();

    expect(stats.completed).toBe(1);
    expect(mockPinecone.upsertVectors).toHaveBeenCalledWith(
      { apiKey: 'pc-key', indexHost: 'idx-test' },
      'rag-pc',
      [
        expect.objectContaining({
          id: 'a'.repeat(64),
          values: [0.5, 0.5],
        }),
      ]
    );
  });

  it('schedules exponential backoff retry on transient failure when attempts < max_attempts', async () => {
    const claimedEvent = {
      id: 'outbox-retry-1',
      rag_id: 'rag-abc',
      data_source_id: 'ds-retry',
      target_engine: 'neo4j',
      operation: 'upsert_chunks',
      payload: {
        credentials: { uri: 'neo4j+s://test.databases.neo4j.io', user: 'neo4j', password: 'secret' },
        chunks: [],
      },
      attempts: 2,
      max_attempts: 5,
    };

    const mockSupabase = createMockSupabase({
      rpcImpl: async () => ({ data: [claimedEvent], error: null }),
    });
    const mockNeo4j = {
      bulkInsertKnowledge: jest.fn().mockRejectedValue(new Error('Neo4j transient timeout')),
    };
    const worker = new RagSyncOutboxWorker({
      supabaseClient: mockSupabase,
      logger: createMockLogger(),
      neo4jHelper: mockNeo4j,
      baseDelayMs: 1000,
    });

    const before = Date.now();
    const stats = await worker.processBatch();

    expect(stats).toEqual({ claimed: 1, completed: 0, retried: 1, deadLettered: 0 });

    const outboxUpdate = mockSupabase.operations.find(
      (o) => o.op === 'update' && o.table === 'rag_sync_outbox'
    );
    expect(outboxUpdate.patch.status).toBe('failed');
    expect(outboxUpdate.patch.last_error).toContain('Neo4j transient timeout');
    expect(outboxUpdate.patch.locked_until).toBeNull();

    // 2^2 * 1000ms = 4000ms backoff
    const retryMs = new Date(outboxUpdate.patch.next_retry_at).getTime() - before;
    expect(retryMs).toBeGreaterThanOrEqual(3900);
    expect(retryMs).toBeLessThanOrEqual(5500);

    // data_sources should NOT be marked failed yet while retrying
    const dsUpdate = mockSupabase.operations.find(
      (o) => o.op === 'update' && o.table === 'data_sources'
    );
    expect(dsUpdate).toBeUndefined();
  });

  it('transitions to dead_letter and marks data_sources.status = failed when attempts >= max_attempts', async () => {
    const claimedEvent = {
      id: 'outbox-dlq-1',
      rag_id: 'rag-abc',
      data_source_id: 'ds-dlq',
      target_engine: 'neo4j',
      operation: 'upsert_chunks',
      payload: {
        credentials: { uri: 'neo4j+s://test.databases.neo4j.io', user: 'neo4j', password: 'secret' },
        chunks: [],
      },
      attempts: 5,
      max_attempts: 5,
    };

    const mockSupabase = createMockSupabase({
      rpcImpl: async () => ({ data: [claimedEvent], error: null }),
    });
    const mockNeo4j = {
      bulkInsertKnowledge: jest.fn().mockRejectedValue(new Error('Permanent AuraDB auth failure')),
    };
    const worker = new RagSyncOutboxWorker({
      supabaseClient: mockSupabase,
      logger: createMockLogger(),
      neo4jHelper: mockNeo4j,
    });

    const stats = await worker.processBatch();

    expect(stats).toEqual({ claimed: 1, completed: 0, retried: 0, deadLettered: 1 });

    const outboxUpdate = mockSupabase.operations.find(
      (o) => o.op === 'update' && o.table === 'rag_sync_outbox' && o.val === 'outbox-dlq-1'
    );
    expect(outboxUpdate.patch.status).toBe('dead_letter');
    expect(outboxUpdate.patch.next_retry_at).toBeNull();
    expect(outboxUpdate.patch.last_error).toContain('Permanent AuraDB auth failure');

    const dsUpdate = mockSupabase.operations.find(
      (o) => o.op === 'update' && o.table === 'data_sources' && o.val === 'ds-dlq'
    );
    expect(dsUpdate.patch.status).toBe('failed');
  });

  it('purges completed events older than N days via purgeCompleted', async () => {
    const mockSupabase = createMockSupabase();
    const worker = new RagSyncOutboxWorker({
      supabaseClient: mockSupabase,
      logger: createMockLogger(),
    });

    const purged = await worker.purgeCompleted(30);

    expect(purged).toBe(2);
    const delOp = mockSupabase.operations.find(
      (o) => o.op === 'delete' && o.table === 'rag_sync_outbox'
    );
    expect(delOp.eqCol).toBe('status');
    expect(delOp.eqVal).toBe('completed');
    expect(delOp.ltCol).toBe('processed_at');
  });

  it('starts and stops cleanly without leaving open handles', () => {
    const worker = new RagSyncOutboxWorker({
      supabaseClient: createMockSupabase(),
      logger: createMockLogger(),
      pollIntervalMs: 60000,
    });
    worker.start();
    expect(worker._timer).not.toBeNull();
    worker.stop();
    expect(worker._timer).toBeNull();
  });
});

describe('Phase 1B — FinancialOutboxWorker', () => {
  it('claims events and invokes atomic_apply_kpi_delta with exact SQL parameter signature', async () => {
    const claimedEvent = {
      id: 'fin-evt-1',
      event_type: 'PAYPAL_DEPOSIT_SETTLED',
      aggregate_type: 'paypal_payment',
      aggregate_id: 'pay-999',
      payload: {
        period_month: '2026-11-15',
        metric_key: 'paypal_deposit',
        dimension: 'global',
        amount_cents: 2500,
        platform_fee_cents: 250,
        creator_earnings_cents: 0,
        operational_cost_cents: 50,
        event_count_delta: 1,
      },
      attempts: 1,
      max_attempts: 5,
      created_at: '2026-11-15T12:00:00Z',
    };

    const mockSupabase = createMockSupabase({
      rpcImpl: async (fnName) => {
        if (fnName === 'claim_outbox_event_atomic') {
          return { data: [claimedEvent], error: null };
        }
        if (fnName === 'atomic_apply_kpi_delta') {
          return { data: { success: true, projection_id: 'proj-1' }, error: null };
        }
        return { data: null, error: null };
      },
    });

    const worker = new FinancialOutboxWorker({
      supabaseClient: mockSupabase,
      logger: createMockLogger(),
    });

    const stats = await worker.processBatch();

    expect(stats).toEqual({ claimed: 1, completed: 1, retried: 0, deadLettered: 0 });
    expect(mockSupabase.rpc).toHaveBeenCalledWith('claim_outbox_event_atomic', {
      p_table_name: 'financial_events_outbox',
      p_lock_seconds: 120,
      p_batch_size: 10,
    });
    expect(mockSupabase.rpc).toHaveBeenCalledWith('atomic_apply_kpi_delta', {
      p_period_month: '2026-11-01',
      p_metric_key: 'paypal_deposit',
      p_dimension: 'global',
      p_gmv_delta_cents: 2500,
      p_platform_fee_delta_cents: 250,
      p_creator_earnings_delta_cents: 0,
      p_operational_cost_delta_cents: 50,
      p_event_count_delta: 1,
      p_outbox_event_id: 'fin-evt-1',
    });
  });

  it('retries with exponential backoff on atomic_apply_kpi_delta RPC error and moves to dead_letter at max_attempts', async () => {
    const transientEvent = {
      id: 'fin-evt-retry',
      event_type: 'CAMPAIGN_SETTLED',
      payload: { amount_cents: 1000 },
      attempts: 1,
      max_attempts: 5,
      created_at: '2026-11-23T00:00:00Z',
    };
    const finalAttemptEvent = {
      id: 'fin-evt-dlq',
      event_type: 'CAMPAIGN_SETTLED',
      payload: { amount_cents: 1000 },
      attempts: 5,
      max_attempts: 5,
      created_at: '2026-11-23T00:00:00Z',
    };

    const mockSupabase = createMockSupabase({
      rpcImpl: async (fnName) => {
        if (fnName === 'claim_outbox_event_atomic') {
          return { data: [transientEvent, finalAttemptEvent], error: null };
        }
        if (fnName === 'atomic_apply_kpi_delta') {
          return { data: null, error: { message: 'deadlock detected', code: '40P01' } };
        }
        return { data: null, error: null };
      },
    });

    const worker = new FinancialOutboxWorker({
      supabaseClient: mockSupabase,
      logger: createMockLogger(),
      baseDelayMs: 2000,
    });

    const stats = await worker.processBatch();

    expect(stats).toEqual({ claimed: 2, completed: 0, retried: 1, deadLettered: 1 });

    const retryUpdate = mockSupabase.operations.find(
      (o) => o.op === 'update' && o.table === 'financial_events_outbox' && o.val === 'fin-evt-retry'
    );
    expect(retryUpdate.patch.status).toBe('failed');
    expect(retryUpdate.patch.next_retry_at).toBeTruthy();
    expect(retryUpdate.patch.last_error).toContain('deadlock detected');

    const dlqUpdate = mockSupabase.operations.find(
      (o) => o.op === 'update' && o.table === 'financial_events_outbox' && o.val === 'fin-evt-dlq'
    );
    expect(dlqUpdate.patch.status).toBe('dead_letter');
    expect(dlqUpdate.patch.next_retry_at).toBeNull();
  });

  it('purges completed financial outbox rows older than 30 days', async () => {
    const mockSupabase = createMockSupabase();
    const worker = new FinancialOutboxWorker({
      supabaseClient: mockSupabase,
      logger: createMockLogger(),
    });

    const purged = await worker.purgeCompleted(30);
    expect(purged).toBe(2);
    const delOp = mockSupabase.operations.find(
      (o) => o.op === 'delete' && o.table === 'financial_events_outbox'
    );
    expect(delOp.eqVal).toBe('completed');
  });
});

describe('Phase 1B — FinancialEventBus', () => {
  it('enqueues financial event into financial_events_outbox and notifies subscribed observers', async () => {
    const mockSupabase = createMockSupabase();
    const bus = new FinancialEventBus({
      supabaseClient: mockSupabase,
      logger: createMockLogger(),
    });

    const specificHandler = jest.fn();
    const wildcardHandler = jest.fn();
    const unsub = bus.subscribe('PAYPAL_DEPOSIT_SETTLED', specificHandler);
    bus.subscribe('*', wildcardHandler);

    const res = await bus.publish({
      eventType: 'PAYPAL_DEPOSIT_SETTLED',
      aggregateType: 'paypal_payment',
      aggregateId: 'pay-001',
      idempotencyKey: 'evt-paypal-001',
      payload: { amount_cents: 5000 },
    });

    expect(res.idempotent).toBe(false);
    expect(res.event.event_type).toBe('PAYPAL_DEPOSIT_SETTLED');
    expect(mockSupabase.operations[0]).toEqual({
      op: 'insert',
      table: 'financial_events_outbox',
      row: expect.objectContaining({
        event_type: 'PAYPAL_DEPOSIT_SETTLED',
        aggregate_type: 'paypal_payment',
        aggregate_id: 'pay-001',
        idempotency_key: 'evt-paypal-001',
        status: 'pending',
        payload: { amount_cents: 5000 },
      }),
    });

    expect(specificHandler).toHaveBeenCalledTimes(1);
    expect(wildcardHandler).toHaveBeenCalledTimes(1);

    unsub();
    await bus.publish('PAYPAL_DEPOSIT_SETTLED', { amount_cents: 1000 });
    expect(specificHandler).toHaveBeenCalledTimes(1);
    expect(wildcardHandler).toHaveBeenCalledTimes(2);
  });

  it('handles duplicate idempotency_key (23505) idempotently without throwing', async () => {
    const mockSupabase = createMockSupabase({
      tables: {
        financial_events_outbox: {
          insert: () => ({ data: null, error: { code: '23505', message: 'duplicate key' } }),
        },
      },
    });
    const bus = new FinancialEventBus({
      supabaseClient: mockSupabase,
      logger: createMockLogger(),
    });

    const res = await bus.publish({
      eventType: 'CAMPAIGN_SETTLED',
      idempotencyKey: 'dup-key-1',
      payload: { campaign_id: 'camp-1' },
    });

    expect(res.idempotent).toBe(true);
  });
});

describe('Phase 1B — SsrfProtectionProxy', () => {
  const createPublicValidator = () =>
    new SsrfValidator({
      allowPrivateIp: false,
      dnsLookup: jest.fn(async (host) => {
        if (host === 'safe.partner.dev') return ['93.184.216.34'];
        if (host === 'internal.corp') return ['10.0.0.5'];
        return ['93.184.216.34'];
      }),
    });

  it('validateSafeUrl blocks loopback, IMDS, RFC1918 and non-HTTP schemes', async () => {
    const proxy = new SsrfProtectionProxy({
      validator: createPublicValidator(),
      supabaseClient: createMockSupabase(),
      logger: createMockLogger(),
    });

    await expect(proxy.validateSafeUrl('http://127.0.0.1:8080/admin')).rejects.toThrow(
      SsrfValidator.SsrfValidationError
    );
    await expect(proxy.validateSafeUrl('http://169.254.169.254/latest/meta-data/')).rejects.toThrow(
      SsrfValidator.SsrfValidationError
    );
    await expect(proxy.validateSafeUrl('http://metadata.google.internal/computeMetadata/v1/')).rejects.toThrow(
      SsrfValidator.SsrfValidationError
    );
    await expect(proxy.validateSafeUrl('http://internal.corp/api')).rejects.toThrow(
      SsrfValidator.SsrfValidationError
    );
    await expect(proxy.validateSafeUrl('file:///etc/passwd')).rejects.toThrow(
      SsrfValidator.SsrfValidationError
    );

    const parsed = await proxy.validateSafeUrl('https://safe.partner.dev/mcp');
    expect(parsed.hostname).toBe('safe.partner.dev');
  });

  it('executeSafePost logs SSRF block to mcp_security_audit_log and never calls fetch', async () => {
    const mockSupabase = createMockSupabase();
    const mockFetch = jest.fn();
    const proxy = new SsrfProtectionProxy({
      validator: createPublicValidator(),
      supabaseClient: mockSupabase,
      fetchImpl: mockFetch,
      logger: createMockLogger(),
    });

    await expect(
      proxy.executeSafePost('http://169.254.169.254/latest/meta-data/', { q: 'test' }, {
        ragId: 'rag-1',
        userId: 'user-1',
        sessionId: 'sess-1',
        ipAddress: '203.0.113.10',
      })
    ).rejects.toThrow(SsrfValidator.SsrfValidationError);

    expect(mockFetch).not.toHaveBeenCalled();

    const auditInsert = mockSupabase.operations.find(
      (o) => o.op === 'insert' && o.table === 'mcp_security_audit_log'
    );
    expect(auditInsert).toBeDefined();
    expect(auditInsert.row).toMatchObject({
      rag_id: 'rag-1',
      user_id: 'user-1',
      session_id: 'sess-1',
      event_type: 'ssrf_blocked',
      target_url: 'http://169.254.169.254/latest/meta-data/',
      ip_address: '203.0.113.10',
    });
  });

  it('executeSafePost trips per-host circuit breaker after consecutive failures and rejects with 503', async () => {
    const mockSupabase = createMockSupabase();
    const mockFetch = jest.fn().mockResolvedValue({
      ok: false,
      status: 503,
      text: async () => 'Service Unavailable',
    });

    const proxy = new SsrfProtectionProxy({
      validator: createPublicValidator(),
      supabaseClient: mockSupabase,
      fetchImpl: mockFetch,
      logger: createMockLogger(),
      failureThreshold: 3,
      resetTimeoutMs: 60000,
    });

    for (let i = 0; i < 3; i++) {
      await expect(
        proxy.executeSafePost('https://safe.partner.dev/mcp', { attempt: i })
      ).rejects.toThrow(/HTTP 503/);
    }

    expect(mockFetch).toHaveBeenCalledTimes(3);
    expect(proxy.getCircuitState('safe.partner.dev').state).toBe('OPEN');

    // 4th call must be rejected immediately by circuit breaker without calling fetch
    await expect(
      proxy.executeSafePost('https://safe.partner.dev/mcp', { attempt: 4 })
    ).rejects.toThrow(CircuitBreakerOpenError);

    expect(mockFetch).toHaveBeenCalledTimes(3);
  });

  it('executeSafePost blocks 3xx redirects to prevent redirect-based SSRF bypass', async () => {
    const mockSupabase = createMockSupabase();
    const mockFetch = jest.fn().mockResolvedValue({
      ok: false,
      status: 302,
      headers: { get: () => 'http://127.0.0.1/internal' },
    });

    const proxy = new SsrfProtectionProxy({
      validator: createPublicValidator(),
      supabaseClient: mockSupabase,
      fetchImpl: mockFetch,
      logger: createMockLogger(),
    });

    await expect(
      proxy.executeSafePost('https://safe.partner.dev/redirect', {})
    ).rejects.toThrow(SsrfValidator.SsrfValidationError);

    const auditInsert = mockSupabase.operations.find(
      (o) => o.op === 'insert' && o.table === 'mcp_security_audit_log'
    );
    expect(auditInsert.row.event_type).toBe('ssrf_blocked');
  });

  it('invokeExternalTool decrypts headers_enc, strips forbidden headers and succeeds on happy path', async () => {
    const mockSupabase = createMockSupabase();
    const mockFetch = jest.fn().mockResolvedValue({
      ok: true,
      status: 200,
      json: async () => ({ answer: 42 }),
    });

    const proxy = new SsrfProtectionProxy({
      validator: createPublicValidator(),
      supabaseClient: mockSupabase,
      cryptoService,
      fetchImpl: mockFetch,
      logger: createMockLogger(),
    });

    const encryptedHeaders = cryptoService.encrypt(
      JSON.stringify({
        Authorization: 'Bearer secret-token',
        Host: 'evil.override',
        'X-Custom': 'ok',
      })
    );

    const result = await proxy.invokeExternalTool(
      {
        id: 'tool-1',
        name: 'weather_api',
        mcp_url: 'https://safe.partner.dev/tools/weather',
        headers_enc: encryptedHeaders,
        timeout_ms: 5000,
      },
      { city: 'Madrid' },
      { ragId: 'rag-9', userId: 'user-9', sessionId: 'sess-9' }
    );

    expect(result).toEqual({ answer: 42 });
    expect(mockFetch).toHaveBeenCalledWith(
      'https://safe.partner.dev/tools/weather',
      expect.objectContaining({
        method: 'POST',
        redirect: 'manual',
        body: JSON.stringify({ city: 'Madrid' }),
        headers: {
          'Content-Type': 'application/json',
          Authorization: 'Bearer secret-token',
          'X-Custom': 'ok',
        },
      })
    );
  });

  it('invokeExternalTool rejects SSRF target URL and logs audit event', async () => {
    const mockSupabase = createMockSupabase();
    const mockFetch = jest.fn();
    const proxy = new SsrfProtectionProxy({
      validator: createPublicValidator(),
      supabaseClient: mockSupabase,
      fetchImpl: mockFetch,
      logger: createMockLogger(),
    });

    await expect(
      proxy.invokeExternalTool(
        { id: 'tool-bad', name: 'evil_tool', mcp_url: 'http://127.0.0.1:3001/internal' },
        { ping: true },
        { ragId: 'rag-9', userId: 'user-9' }
      )
    ).rejects.toThrow(SsrfValidator.SsrfValidationError);

    expect(mockFetch).not.toHaveBeenCalled();
    const auditInsert = mockSupabase.operations.find(
      (o) => o.op === 'insert' && o.table === 'mcp_security_audit_log'
    );
    expect(auditInsert.row.event_type).toBe('ssrf_blocked');
    expect(auditInsert.row.metadata.tool_name).toBe('evil_tool');
  });
});
