'use strict';

/**
 * @file continuousLearningFixes.test.js
 * @description Tests de regresión post-fix para el Plan de Corrección y Alineación
 * Arquitectónica (v2) — Bugs #1, #3, #4, #5 y #6.
 */

const neo4j = require('neo4j-driver');

describe('Plan v2 — Regresión Bugs #1, #3, #4, #5 y #6', () => {
    afterEach(() => {
        jest.restoreAllMocks();
        jest.resetModules();
    });

    test('Bug #1: mergeChunksIdempotent coloca SET d:Dato:Dato_<dims> después de ON MATCH SET', async () => {
        const fs = require('fs');
        const path = require('path');
        const src = fs.readFileSync(path.join(__dirname, '../services/Neo4jHelper.js'), 'utf8');
        const fnStart = src.indexOf('const mergeChunksIdempotent =');
        const fnEnd = src.indexOf('const isNeo4jIntMap =', fnStart);
        const body = src.slice(fnStart, fnEnd);

        const idxMerge = body.indexOf('MERGE (d:DatoRAG');
        const idxOnCreate = body.indexOf('ON CREATE SET');
        const idxOnMatch = body.indexOf('ON MATCH SET');
        const idxSetLabels = body.indexOf('${setLabelsClause}', idxMerge);

        expect(idxMerge).toBeGreaterThan(-1);
        expect(idxOnCreate).toBeGreaterThan(idxMerge);
        expect(idxOnMatch).toBeGreaterThan(idxOnCreate);
        expect(idxSetLabels).toBeGreaterThan(idxOnMatch);
    });

    test('Bug #3a: IPendingItemState.toJSON() evita serialización circular de supabaseClient', () => {
        const { PromotedItemState, DiscardedItemState } = require('../services/utility/PendingItemStates');
        const circularClient = { name: 'supabase' };
        circularClient.self = circularClient;

        const promoted = new PromotedItemState({ supabase: circularClient });
        const discarded = new DiscardedItemState({ supabase: circularClient });

        expect(() => JSON.stringify({ itemId: 'p1', nextState: promoted })).not.toThrow();
        expect(JSON.parse(JSON.stringify(promoted))).toEqual({ state: 'confirmed' });
        expect(JSON.parse(JSON.stringify(discarded))).toEqual({ state: 'discarded' });
    });

    test('Bug #3b: PendingItemController proyecta DTO HTTP limpio en promote y discard', async () => {
        jest.doMock('../controls/control_GestionarAprendizajeContinuo', () => ({
            control_GestionarAprendizajeContinuo: {
                gestionarPendiente: jest.fn()
                    .mockResolvedValueOnce({
                        itemId: 'p1',
                        status: 'confirmed',
                        stateVersion: 2,
                        outboxId: 'out-123',
                        nextState: { supabaseClient: { circular: true } },
                    })
                    .mockResolvedValueOnce({
                        itemId: 'p2',
                        status: 'discarded',
                        stateVersion: 3,
                        nextState: { supabaseClient: { circular: true } },
                    }),
            },
        }));

        const PendingItemController = require('../controllers/PendingItemController');
        const makeRes = () => {
            const res = { statusCode: null, body: null };
            res.status = jest.fn((code) => { res.statusCode = code; return res; });
            res.json = jest.fn((payload) => { res.body = payload; return res; });
            return res;
        };

        const resPromote = makeRes();
        await PendingItemController.promote(
            { params: { id: 'rag1', pendingId: 'p1' }, ragOwnership: { userId: 'u1' }, body: { expectedVersion: 1 } },
            resPromote,
            jest.fn()
        );
        expect(resPromote.statusCode).toBe(200);
        expect(resPromote.body.data).toEqual({
            itemId: 'p1',
            status: 'confirmed',
            stateVersion: 2,
            outboxId: 'out-123',
        });
        expect(resPromote.body.data.nextState).toBeUndefined();

        const resDiscard = makeRes();
        await PendingItemController.discard(
            { params: { id: 'rag1', pendingId: 'p2' }, ragOwnership: { userId: 'u1' }, body: {} },
            resDiscard,
            jest.fn()
        );
        expect(resDiscard.statusCode).toBe(200);
        expect(resDiscard.body.data).toEqual({
            itemId: 'p2',
            status: 'discarded',
            stateVersion: 3,
        });
        expect(resDiscard.body.data.nextState).toBeUndefined();
    });

    test('Bug #3c: gestionarPendiente(promote) pre-calcula embedding (role: passage) y encola upsert_chunks en outbox', async () => {
        jest.dontMock('../controls/control_GestionarAprendizajeContinuo');
        const rpcMock = jest.fn().mockResolvedValue({ data: { success: true, outbox_id: 'ob-1' }, error: null });
        const embedMock = jest.fn().mockResolvedValue([0.1, 0.2, 0.3, 0.4]);
        const promoteMock = jest.fn().mockResolvedValue({ itemId: 'p1', status: 'confirmed', stateVersion: 2, nextState: {} });

        jest.doMock('../lib/supabase', () => ({ rpc: rpcMock }));
        jest.doMock('../domain/DomainEntities', () => ({
            RagNode: { verifyOwnership: jest.fn().mockResolvedValue(true) },
            UtilityLedgerEntry: {},
            UtilityDecision: {},
            PendingKnowledgeItem: {
                findById: jest.fn().mockResolvedValue({
                    id: 'p1',
                    rag_id: 'rag-1',
                    user_id: 'origin-u',
                    content: 'Conocimiento verificado',
                    status: 'untested',
                    setState: jest.fn(),
                }),
            },
        }));
        jest.doMock('../services/rag/RagExecutionContext', () => ({
            RagExecutionContext: {
                load: jest.fn().mockResolvedValue({
                    ragId: 'rag-1',
                    dbEngine: 'Neo4j',
                    embedding: { provider: 'edge-ai', model: 'bge-small-en-v1.5', apiKey: null },
                }),
            },
        }));
        jest.doMock('../services/ingestion/Embedder', () => ({ embedText: embedMock }));
        jest.doMock('../services/utility/PendingItemStates', () => ({
            PendingItemStateFactory: {
                fromStatus: jest.fn().mockReturnValue({ promote: promoteMock, discard: jest.fn() }),
            },
        }));

        const { control_GestionarAprendizajeContinuo } = require('../controls/control_GestionarAprendizajeContinuo');
        const result = await control_GestionarAprendizajeContinuo.gestionarPendiente('rag-1', 'p1', 'promote', 'owner-1');

        expect(embedMock).toHaveBeenCalledWith('rag-1', 'Conocimiento verificado', expect.objectContaining({
            provider: 'edge-ai',
            model: 'bge-small-en-v1.5',
            role: 'passage',
        }));
        expect(promoteMock).toHaveBeenCalledTimes(1);
        expect(rpcMock).toHaveBeenCalledWith('atomic_enqueue_ingestion_outbox', expect.objectContaining({
            p_rag_id: 'rag-1',
            p_data_source_id: null,
            p_target_engine: 'neo4j',
            p_operation: 'upsert_chunks',
            p_idempotency_key: 'promote-pending-p1',
            p_embedding_dimension: 4,
            p_embedding_model_version: 'bge-small-en-v1.5',
        }));
        expect(result.outboxId).toBe('ob-1');
    });

    test('Bug #4a: sanitizePropertiesForNeo4j desenvuelve {low,high}, reconstruye DateTime bottom-up y serializa MAP residual', () => {
        const { sanitizePropertiesForNeo4j } = require('../services/Neo4jHelper');
        const cleaned = sanitizePropertiesForNeo4j({
            intVal: { low: 42, high: 0 },
            dtVal: {
                year: { low: 2026, high: 0 },
                month: { low: 12, high: 0 },
                day: { low: 11, high: 0 },
                hour: { low: 10, high: 0 },
                minute: { low: 5, high: 0 },
                second: { low: 0, high: 0 },
                nanosecond: { low: 0, high: 0 },
                timeZoneOffsetSeconds: { low: 0, high: 0 },
            },
            embedding: [{ low: 1, high: 0 }, 0.5, -0.25],
            nestedMap: { a: 1, b: { c: 2 } },
            nilVal: null,
            undefVal: undefined,
        });

        expect(cleaned.intVal).toBe(42);
        expect(neo4j.isDateTime(cleaned.dtVal)).toBe(true);
        expect(cleaned.embedding).toEqual([1, 0.5, -0.25]);
        expect(typeof cleaned.nestedMap).toBe('string');
        expect(JSON.parse(cleaned.nestedMap)).toEqual({ a: 1, b: { c: 2 } });
        expect(cleaned.nilVal).toBeUndefined();
        expect(cleaned.undefVal).toBeUndefined();
    });

    test('Bug #4b: RagSyncOutboxWorker._executeNeo4jOperation(restore_nodes) invoca restoreNodesSnapshot(credentials, ragId, payload)', async () => {
        const { RagSyncOutboxWorker } = require('../workers/RagSyncOutboxWorker');
        const restoreMock = jest.fn().mockResolvedValue({ restoredNodes: 1, restoredRelationships: 0, ragId: 'rag-9' });
        const worker = new RagSyncOutboxWorker({
            neo4jHelper: { restoreNodesSnapshot: restoreMock },
            supabase: { rpc: jest.fn() },
        });

        const creds = { uri: 'bolt://test' };
        const payload = { nodes: [{ chunk_id: 'c1' }] };
        await worker._executeNeo4jOperation(creds, 'rag-9', 'restore_nodes', payload, { id: 'ev-1' });

        expect(restoreMock).toHaveBeenCalledWith(creds, 'rag-9', payload);
    });

    test('Hallazgo #5: PendingQueuePurger respeta SystemHealthGovernor (CU23), usa nowIso, pasa ragId y llama evictOverLimit', async () => {
        const shouldDeferMock = jest.fn().mockReturnValue(true);
        const expireBeforeMock = jest.fn().mockResolvedValue({ affected: 1 });
        const evictOverLimitMock = jest.fn().mockResolvedValue(2);
        const listByRagMock = jest.fn().mockResolvedValue([
            { id: 'old-1', expires_at: new Date(Date.now() - 60000).toISOString() },
            { id: 'fresh-1', expires_at: new Date(Date.now() + 86400000).toISOString() },
            { id: 'fresh-2', expires_at: new Date(Date.now() + 86400000).toISOString() },
        ]);

        jest.doMock('../services/monitoring/SystemHealthGovernor', () => ({
            systemHealthGovernor: { shouldDeferNonUrgentCrons: shouldDeferMock },
        }));
        jest.doMock('../repositories/PendingItemRepository', () => ({
            expireBefore: expireBeforeMock,
            evictOverLimit: evictOverLimitMock,
            listByRag: listByRagMock,
        }));
        jest.doMock('../repositories/RagConfigRepository', () => ({
            findAdvanced: jest.fn().mockResolvedValue({ pendingMaxItems: 1, pendingExpirationDays: 14 }),
        }));
        jest.doMock('../lib/supabase', () => ({
            from: jest.fn().mockReturnValue({
                select: jest.fn().mockResolvedValue({ data: [{ id: 'rag-a' }], error: null }),
            }),
        }));

        const { run } = require('../cron/pendingQueuePurger');

        // 1. Diferido por CU23 cuando SystemHealthGovernor está ELEVATED/CRITICAL
        const deferred = await run();
        expect(deferred).toEqual({ expired: 0, evicted: 0, dryRun: false, deferred: true });
        expect(expireBeforeMock).not.toHaveBeenCalled();

        // 2. dryRun con nowIso (item expirado hace 1 min cuenta como expirado; 2 frescos vs maxItems 1 => evicted 1)
        shouldDeferMock.mockReturnValue(false);
        const dry = await run({ dryRun: true });
        expect(dry).toEqual({ expired: 1, evicted: 1, dryRun: true });

        // 3. Ejecución real: pasa ragId a expireBefore y ejecuta evictOverLimit
        const real = await run({ dryRun: false, batchSize: 100 });
        expect(real).toEqual({ expired: 1, evicted: 2, dryRun: false });
        expect(expireBeforeMock).toHaveBeenCalledWith(expect.any(String), 100, 'rag-a');
        expect(evictOverLimitMock).toHaveBeenCalledWith('rag-a', 1);
    });
});
