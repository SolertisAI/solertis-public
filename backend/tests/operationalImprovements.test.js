'use strict';

/**
 * @file operationalImprovements.test.js
 * @description Suite integral de pruebas unitarias para el Plan Maestro v3 (Mejoras M1–M7).
 */

describe('Plan Maestro v3 — Mejoras Operativas y Calidad RAG (M1–M7)', () => {
    afterEach(() => {
        jest.restoreAllMocks();
        delete process.env.EDGE_AI_E5_PREFIXES_ENABLED;
        delete process.env.EDGE_AI_ONNX_THREADS;
        delete process.env.EDGE_AI_PIPELINE_TTL_MS;
    });

    // ── M1: ONNX session_options, acquireEdgePipeline inFlight race guard & SystemHealthGovernor ──
    describe('M1 — Gestión de memoria ONNX nativa y SystemHealthGovernor', () => {
        test('LLMHelper pasa session_options con intraOpNumThreads y protege inFlight durante carga inicial antes de dispose()', async () => {
            process.env.EDGE_AI_ONNX_THREADS = '2';
            process.env.EDGE_AI_PIPELINE_TTL_MS = '60000';

            let resolvePipeline;
            const disposeMock = jest.fn().mockResolvedValue(undefined);
            const extractorMock = jest.fn().mockResolvedValue({ data: new Float32Array([0.1, 0.2, 0.3]) });
            extractorMock.dispose = disposeMock;

            const pipelineMock = jest.fn().mockImplementation(
                () => new Promise((resolve) => { resolvePipeline = resolve; })
            );

            let LLMHelper;
            jest.isolateModules(() => {
                jest.doMock('@huggingface/transformers', () => ({ pipeline: pipelineMock }), { virtual: true });
                LLMHelper = require('../services/LLMHelper');
            });

            // Iniciar adquisición (promesa de carga aún pendiente)
            const acquirePromise = LLMHelper.acquireEdgePipeline('Xenova/multilingual-e5-small');
            // Esperar un microtick para que pipeline() sea invocado
            await Promise.resolve();

            expect(pipelineMock).toHaveBeenCalledWith('feature-extraction', 'Xenova/multilingual-e5-small', {
                dtype: 'q8',
                session_options: { intraOpNumThreads: 2, interOpNumThreads: 1 },
            });

            // Llamar releaseEdgePipelines MIENTRAS la promesa de carga aún no resuelve (inFlight === 1)
            await LLMHelper.releaseEdgePipelines();
            expect(disposeMock).not.toHaveBeenCalled();

            // Resolver la carga del pipeline y ejecutar release()
            resolvePipeline(extractorMock);
            const { extractor, release } = await acquirePromise;
            expect(extractor).toBe(extractorMock);
            expect(disposeMock).not.toHaveBeenCalled();

            // Al liberar, como disposePending === true e inFlight baja a 0, debe invocar dispose() una sola vez
            release();
            await new Promise((r) => setImmediate(r));
            expect(disposeMock).toHaveBeenCalledTimes(1);

            // Idempotencia: segunda llamada a release no duplica dispose
            release();
            await new Promise((r) => setImmediate(r));
            expect(disposeMock).toHaveBeenCalledTimes(1);
        });

        test('SystemHealthGovernor captura rechazos async en hooks, dispara en NORMAL->ELEVATED por RSS y NO en job_queue.pending ni CRITICAL->ELEVATED', async () => {
            const { SystemHealthGovernor, STATE_NAMES } = require('../services/monitoring/SystemHealthGovernor');

            const loggerMock = { info: jest.fn(), warn: jest.fn(), error: jest.fn() };
            const asyncFailingHook = jest.fn().mockRejectedValue(new Error('ONNX dispose failed'));
            const syncHook = jest.fn();

            const makeSnap = (overrides = {}) => ({
                memory: { rssMb: 200, limitMb: 512, rssPercent: 39, heapUsedMb: 120, ...(overrides.memory || {}) },
                eventLoop: { p95Ms: 15, ...(overrides.eventLoop || {}) },
                db: { activePool: 1, maxPool: 5, latencyMs: 10, ...(overrides.db || {}) },
                queues: { jobQueue: { pending: 0, ...(overrides.jobQueue || {}) } },
                http: { error5xxRate: 0, errors5xxPerMin: 0, rate429PerMin: 0, ...(overrides.http || {}) },
            });

            let now = 1_700_000_000_000;

            // Caso 1: NORMAL -> ELEVATED por job_queue.pending > 20 (NO debe disparar memory relief hooks)
            const govQueue = new SystemHealthGovernor({
                memoryCleanupHooks: [syncHook],
                nowFn: () => now,
                logger: loggerMock,
                jobQueueService: { pause: jest.fn(), resume: jest.fn(), isPaused: () => false },
                communityQuotaGuard: { setRuntimeEmergencyFreeze: jest.fn(), isRuntimeEmergencyFreezeActive: () => false },
                ragTenantProtection: { setRuntimeProtectionPolicy: jest.fn() },
            });
            govQueue.evaluate(makeSnap({ jobQueue: { pending: 25 }, memory: { rssPercent: 45 } }), now);
            expect(govQueue.getStateName()).toBe(STATE_NAMES.ELEVATED);
            expect(syncHook).not.toHaveBeenCalled();

            // Caso 2: NORMAL -> ELEVATED por RSS >= 72% (SÍ dispara hooks y captura rechazo async)
            const govMem = new SystemHealthGovernor({
                memoryCleanupHooks: [asyncFailingHook, syncHook],
                recoveryHysteresisMs: 60_000,
                nowFn: () => now,
                logger: loggerMock,
                jobQueueService: { pause: jest.fn(), resume: jest.fn(), isPaused: () => false },
                communityQuotaGuard: { setRuntimeEmergencyFreeze: jest.fn(), isRuntimeEmergencyFreezeActive: () => false },
                ragTenantProtection: { setRuntimeProtectionPolicy: jest.fn() },
            });

            govMem.evaluate(makeSnap({ memory: { rssPercent: 75 } }), now);
            expect(govMem.getStateName()).toBe(STATE_NAMES.ELEVATED);
            expect(asyncFailingHook).toHaveBeenCalledTimes(1);
            expect(syncHook).toHaveBeenCalledTimes(1);

            await new Promise((r) => setImmediate(r));
            expect(loggerMock.warn).toHaveBeenCalledWith(
                { err: 'ONNX dispose failed' },
                '[SystemHealthGovernor] Error asíncrono ejecutando memoryCleanupHook'
            );

            // Escalar a CRITICAL (dispara hooks de nuevo -> 2 veces)
            now += 10_000;
            govMem.evaluate(makeSnap({ memory: { rssPercent: 88 } }), now);
            expect(govMem.getStateName()).toBe(STATE_NAMES.CRITICAL);
            expect(syncHook).toHaveBeenCalledTimes(2);

            // Descenso CRITICAL -> ELEVATED tras histéresis (NO debe disparar hooks de nuevo -> sigue en 2)
            const elevatedSnap = makeSnap({ memory: { rssPercent: 74 } });
            now += 10_000;
            govMem.evaluate(elevatedSnap, now);
            now += 65_000;
            govMem.evaluate(elevatedSnap, now);
            expect(govMem.getStateName()).toBe(STATE_NAMES.ELEVATED);
            expect(syncHook).toHaveBeenCalledTimes(2);
        });
    });

    // ── M2: SignalRepository.createBatch con RPC, fallback 42883/PGRST202 y preservación de 23505 ──
    describe('M2 — SignalRepository.createBatch (RPC + fallback + 23505)', () => {
        const SignalRepository = require('../repositories/SignalRepository');

        test('usa rpc("atomic_upsert_utility_signals") cuando está disponible', async () => {
            const origSupabase = SignalRepository.supabase;
            const rows = [{ id: 'sig-1', signal_key: 'S1' }];
            const rpcMock = jest.fn().mockResolvedValue({ data: rows, error: null });
            SignalRepository.supabase = { rpc: rpcMock };

            try {
                const res = await SignalRepository.createBatch([{ observation_id: 'obs-1', signal_key: 'S1' }]);
                expect(rpcMock).toHaveBeenCalledWith('atomic_upsert_utility_signals', {
                    p_signals: [{ observation_id: 'obs-1', signal_key: 'S1' }],
                });
                expect(res).toEqual(rows);
            } finally {
                SignalRepository.supabase = origSupabase;
            }
        });

        test('cae a fallback ante PGRST202 / 42883 y respeta mocks sin .rpc', async () => {
            const origSupabase = SignalRepository.supabase;
            const selectMock = jest.fn().mockResolvedValue({ data: [{ id: 's-fb' }], error: null });
            const upsertMock = jest.fn().mockReturnValue({ select: selectMock });
            const fromMock = jest.fn().mockReturnValue({ upsert: upsertMock });

            // 1) RPC retorna PGRST202 -> fallback a upsert
            SignalRepository.supabase = {
                rpc: jest.fn().mockResolvedValue({ data: null, error: { code: 'PGRST202', message: 'not found' } }),
                from: fromMock,
            };
            try {
                const res1 = await SignalRepository.createBatch([{ observation_id: 'obs-1', signal_key: 'S1' }]);
                expect(res1).toEqual([{ id: 's-fb' }]);
                expect(upsertMock).toHaveBeenCalledTimes(1);

                // 2) Mock sin .rpc -> directo a upsert
                SignalRepository.supabase = { from: fromMock };
                const res2 = await SignalRepository.createBatch([{ observation_id: 'obs-2', signal_key: 'S2' }]);
                expect(res2).toEqual([{ id: 's-fb' }]);
                expect(upsertMock).toHaveBeenCalledTimes(2);
            } finally {
                SignalRepository.supabase = origSupabase;
            }
        });

        test('propaga 23505 de uq_utility_signals_user_feedback tanto en RPC como en fallback 42P10', async () => {
            const origSupabase = SignalRepository.supabase;
            try {
                // Vía RPC (lote mixto con observation_id): error 23505 debe propagarse inmediatamente
                SignalRepository.supabase = {
                    rpc: jest.fn().mockResolvedValue({
                        data: null,
                        error: { code: '23505', message: 'duplicate key value violates unique constraint "uq_utility_signals_user_feedback"' },
                    }),
                };
                await expect(
                    SignalRepository.createBatch([
                        { observation_id: 'obs-1', source: 'implicit', signal_key: 'S1' },
                        { observation_id: null, source: 'user_declared', signal_key: 'S4' },
                    ])
                ).rejects.toMatchObject({ supabaseCode: '23505' });

                // Vía fallback 42P10: 23505 de user_declared debe propagarse, mientras 23505 de observación se ignora
                const insertMock = jest.fn()
                    .mockReturnValueOnce({
                        select: () => ({
                            maybeSingle: async () => ({
                                data: null,
                                error: { code: '23505', message: 'duplicate key value violates unique constraint "uq_utility_signals_obs_item_key"' },
                            }),
                        }),
                    })
                    .mockReturnValueOnce({
                        select: () => ({
                            maybeSingle: async () => ({
                                data: null,
                                error: { code: '23505', message: 'duplicate key value violates unique constraint "uq_utility_signals_user_feedback"' },
                            }),
                        }),
                    });

                SignalRepository.supabase = {
                    from: jest.fn().mockReturnValue({
                        upsert: () => ({ select: async () => ({ data: null, error: { code: '42P10', message: 'no unique constraint' } }) }),
                        insert: insertMock,
                    }),
                };

                // Duplicado de observación se ignora
                const resObs = await SignalRepository.createBatch([{ observation_id: 'obs-1', source: 'implicit', signal_key: 'S1' }]);
                expect(resObs).toEqual([]);

                // Duplicado de user_declared se propaga (protege 409 Conflict en CU16)
                await expect(
                    SignalRepository.createBatch([{ observation_id: null, source: 'user_declared', signal_key: 'S4' }])
                ).rejects.toMatchObject({ supabaseCode: '23505' });
            } finally {
                SignalRepository.supabase = origSupabase;
            }
        });
    });

    // ── M3: Prefijos E5 opt-in, cableado de role y umbral F2 0.92 para e5-* ──
    describe('M3 — Prefijos E5 opt-in, role en call-sites y umbral F2', () => {
        test('formatEdgeEmbeddingInput es opt-in (false por defecto) y evita doble prefijo', () => {
            const { formatEdgeEmbeddingInput } = require('../services/LLMHelper');

            delete process.env.EDGE_AI_E5_PREFIXES_ENABLED;
            expect(formatEdgeEmbeddingInput('hola mundo', 'Xenova/multilingual-e5-small', 'query')).toBe('hola mundo');

            process.env.EDGE_AI_E5_PREFIXES_ENABLED = 'true';
            expect(formatEdgeEmbeddingInput('hola mundo', 'Xenova/multilingual-e5-small', 'query')).toBe('query: hola mundo');
            expect(formatEdgeEmbeddingInput('hola mundo', 'Xenova/multilingual-e5-small', 'passage')).toBe('passage: hola mundo');
            expect(formatEdgeEmbeddingInput('query: hola mundo', 'Xenova/multilingual-e5-small', 'query')).toBe('query: hola mundo');
            expect(formatEdgeEmbeddingInput('passage: hola mundo', 'Xenova/multilingual-e5-small', 'passage')).toBe('passage: hola mundo');
            expect(formatEdgeEmbeddingInput('hola mundo', 'Xenova/bge-small-en-v1.5', 'query')).toBe('hola mundo');
            expect(formatEdgeEmbeddingInput('hola mundo', 'Xenova/multilingual-e5-small', null)).toBe('hola mundo');
        });

        test('Embedder pasa role:"passage" y VectorRetrievalStrategy pasa role:"query"', async () => {
            const LLMHelper = require('../services/LLMHelper');
            const Embedder = require('../services/ingestion/Embedder');
            const { VectorRetrievalStrategy } = require('../services/chat/RetrievalStrategies');

            const getEmbSpy = jest.spyOn(LLMHelper, 'getEmbedding').mockResolvedValue([0.1, 0.2]);
            await Embedder.embedText('rag-1', 'pasaje de prueba', {
                provider: 'edge-ai',
                model: 'Xenova/multilingual-e5-small',
                apiKey: '',
            });
            expect(getEmbSpy).toHaveBeenCalledWith('pasaje de prueba', expect.objectContaining({ role: 'passage' }));

            const llmMock = { getEmbedding: jest.fn().mockResolvedValue([0.3, 0.4]) };
            const storeMock = {
                verifyConnection: jest.fn().mockResolvedValue(true),
                retrieveContext: jest.fn().mockResolvedValue({ contexts: ['c1'], nodeIds: ['n1'] }),
            };
            const strategy = new VectorRetrievalStrategy({
                llmHelper: llmMock,
                buildCredentials: jest.fn().mockReturnValue({ uri: 'bolt://test' }),
                getVectorStore: jest.fn().mockReturnValue(storeMock),
            });
            await strategy.retrieve(
                { id: 'rag-vec-1', db_engine: 'Neo4j', storage_tier: 'byodb', top_k: 3 },
                { embedding_model: 'edge-multilingual-e5-small', advanced: {} },
                'consulta real',
                {},
                { forceRealRetrieval: true }
            );
            expect(llmMock.getEmbedding).toHaveBeenCalledWith('consulta real', expect.objectContaining({ role: 'query' }));
        });

        test('CaptureFunnelService._isNovel usa umbral 0.92 para modelos e5-* y 0.90 para otros modelos, pasando role:"query"', async () => {
            const CaptureFunnelService = require('../services/CaptureFunnelService');
            const LLMHelper = require('../services/LLMHelper');
            const Neo4jHelper = require('../services/Neo4jHelper');
            const { RagExecutionContext } = require('../services/rag/RagExecutionContext');

            const embSpy = jest.spyOn(LLMHelper, 'getEmbedding').mockResolvedValue([0.5, 0.5]);
            jest.spyOn(Neo4jHelper, 'vectorSearch').mockResolvedValue([{ score: 0.91 }]);

            // 1) Modelo E5 -> umbral 0.92 -> score 0.91 < 0.92 => novedoso (true)
            jest.spyOn(RagExecutionContext, 'fromLoaded').mockReturnValueOnce({
                embedding: { provider: 'edge-ai', model: 'Xenova/multilingual-e5-small', apiKey: '' },
                storeCredentials: { uri: 'bolt://test' },
            });
            const novelE5 = await CaptureFunnelService._isNovel(
                { id: 'r1', db_engine: 'Neo4j' },
                {},
                'r1',
                'nuevo hecho operativo',
                {}
            );
            expect(novelE5).toBe(true);
            expect(embSpy).toHaveBeenCalledWith('nuevo hecho operativo', expect.objectContaining({ role: 'query' }));

            // 2) Modelo Gemini -> umbral 0.90 -> score 0.91 >= 0.90 => NO novedoso (false)
            jest.spyOn(RagExecutionContext, 'fromLoaded').mockReturnValueOnce({
                embedding: { provider: 'gemini', model: 'gemini-embedding-001', apiKey: 'k' },
                storeCredentials: { uri: 'bolt://test' },
            });
            const novelGemini = await CaptureFunnelService._isNovel(
                { id: 'r2', db_engine: 'Neo4j' },
                {},
                'r2',
                'nuevo hecho operativo',
                {}
            );
            expect(novelGemini).toBe(false);
        });
    });

    // ── M4: PruningSuggestionObserver + control_EvaluarRagasPodarGrafo + evaluate-ragas ──
    describe('M4 — Unificación evaluate-ragas y PruningSuggestionObserver', () => {
        test('PruningSuggestionObserver omite cuando usageTracker está vacío y encola prune-after-eval con evaluationResultId', async () => {
            const { PruningSuggestionObserver } = require('../services/ragas/PruningSuggestionObserver');
            const enqueueMock = jest.fn().mockResolvedValue('job-prune-1');
            const observer = new PruningSuggestionObserver({ enqueueJob: enqueueMock });

            const emptyRes = await observer.onEvaluationCompleted('rag-1', {}, {}, { evaluationResultId: 'eval-1' });
            expect(emptyRes).toEqual({ skipped: true, reason: 'empty_usage_tracker' });
            expect(enqueueMock).not.toHaveBeenCalled();

            const queuedRes = await observer.onEvaluationCompleted(
                'rag-1',
                { 'chunk-a': 2 },
                { faithfulness: 0.9 },
                { evaluationResultId: 'eval-42' }
            );
            expect(queuedRes).toEqual({ queued: true });
            expect(enqueueMock).toHaveBeenCalledWith('prune-after-eval', {
                ragId: 'rag-1',
                usageTracker: { 'chunk-a': 2 },
                evaluationResultId: 'eval-42',
            });
        });

        test('evaluate-ragas delega a control_EvaluarRagasPodarGrafo, preserva EPSILON_DELTA_Q=0.02 y retorna payload slim sin usageTracker', async () => {
            const JobQueueService = require('../services/JobQueueService');
            const BenchmarkRepository = require('../repositories/BenchmarkRepository');
            const { control_EvaluarRagasPodarGrafo: control } = require('../controls/control_EvaluarRagasPodarGrafo');

            jest.spyOn(BenchmarkRepository, 'getBenchmarkByRagId').mockResolvedValue({ id: 'bm-1', test_cases: [] });
            const workerSpy = jest.spyOn(control, 'procesarEvaluacionWorker').mockResolvedValue({
                metrics: { faithfulness: 0.85 },
                deltaQ: 0.015, // < 0.02 -> debe normalizarse a 0.0
                evaluatedAt: '2026-12-10T00:00:00Z',
                details: [{ q: 'a' }],
                usageTracker: { 'chunk-1': 3 },
                evaluationResultId: 'eval-99',
            });

            const handler = JobQueueService.__getHandler('evaluate-ragas');
            const res = await handler({ ragId: 'rag-m4', opts: { topK: 5 } });

            expect(workerSpy).toHaveBeenCalledWith(
                'rag-m4',
                null,
                { topK: 5 },
                expect.objectContaining({ id: 'bm-1' }),
                expect.objectContaining({ enqueueJob: expect.any(Function) })
            );
            expect(res).toEqual({
                metrics: { faithfulness: 0.85 },
                deltaQ: 0.0,
                evaluatedAt: '2026-12-10T00:00:00Z',
                details: [{ q: 'a' }],
            });
            expect(res.usageTracker).toBeUndefined();
        });
    });

    // ── M5: RAG_CONFIG_CREDENTIALS incluye reference_model_id y sin query rota rag_configs.top_k ──
    describe('M5 — reference_model_id en RAG_CONFIG_CREDENTIALS y handlers sin rag_configs.top_k', () => {
        test('RAG_CONFIG_CREDENTIALS incluye reference_model_id', () => {
            const { RAG_CONFIG_CREDENTIALS } = require('../lib/queryHelpers');
            expect(RAG_CONFIG_CREDENTIALS).toContain('reference_model_id');
        });

        test('JobQueueService ya no consulta rag_configs.select("top_k, reference_model_id")', () => {
            const fs = require('fs');
            const path = require('path');
            const src = fs.readFileSync(path.join(__dirname, '../services/JobQueueService.js'), 'utf8');
            expect(src).not.toMatch(/\.select\(\s*['"]top_k,\s*reference_model_id['"]\s*\)/);
        });
    });

    // ── M6: total_dato_nodes preservado en backup_snapshot y proyectado escalarmente en getRagById ──
    describe('M6 — total_dato_nodes exacto sin bloat de egress', () => {
        test('GraphPruningRepository.createSuggestion guarda total_dato_nodes en backup_snapshot y PruneGraphCommand lo preserva al ejecutar', async () => {
            const GraphPruningRepository = require('../repositories/GraphPruningRepository');
            const { PruneGraphCommand } = require('../services/ragas/PruneGraphCommand');

            const createSpy = jest.spyOn(GraphPruningRepository, 'create').mockImplementation(async (payload) => ({
                id: 'cmd-1',
                ...payload,
            }));

            const created = await GraphPruningRepository.createSuggestion({
                ragId: 'rag-m6',
                targetNodes: ['c1', 'c2'],
                totalDatoNodes: 1200,
            });
            expect(createSpy).toHaveBeenCalledWith(
                expect.objectContaining({ backup_snapshot: { total_dato_nodes: 1200 } }),
                expect.any(String)
            );
            expect(created.backup_snapshot).toEqual({ total_dato_nodes: 1200 });

            const markExecutedMock = jest.fn().mockResolvedValue({
                id: 'cmd-1',
                status: 'executed',
                executed_at: '2026-12-10T00:00:00Z',
                state_version: 3,
            });

            const cmd = new PruneGraphCommand({
                ragId: 'rag-m6',
                commandId: 'cmd-1',
                candidateIds: ['c1'],
                deps: {
                    graphPruningRepository: {
                        findById: jest.fn().mockResolvedValue({
                            id: 'cmd-1',
                            rag_id: 'rag-m6',
                            status: 'suggested',
                            state_version: 1,
                            target_nodes: ['c1'],
                            backup_snapshot: { total_dato_nodes: 1200 },
                        }),
                        transitionWithVersion: jest.fn().mockResolvedValue({ id: 'cmd-1', state_version: 2 }),
                        markExecuted: markExecutedMock,
                        markFailed: jest.fn(),
                    },
                    resolveStoreCreds: jest.fn().mockResolvedValue({
                        dbEngine: 'Pinecone',
                        pineconeCreds: { apiKey: 'k', host: 'h' },
                    }),
                    pineconeHelper: { deleteVectors: jest.fn().mockResolvedValue(true) },
                },
            });

            await cmd.execute({ actorUserId: 'u-1' });
            expect(markExecutedMock).toHaveBeenCalledWith(
                'cmd-1',
                expect.objectContaining({
                    backupSnapshot: expect.objectContaining({
                        engine: 'Pinecone',
                        total_dato_nodes: 1200,
                    }),
                })
            );
        });

        test('RagCrudService.getRagById proyecta total_dato_nodes:backup_snapshot->total_dato_nodes sin descargar backup_snapshot completo', () => {
            const fs = require('fs');
            const path = require('path');
            const src = fs.readFileSync(path.join(__dirname, '../services/RagCrudService.js'), 'utf8');
            expect(src).toContain('total_dato_nodes:backup_snapshot->total_dato_nodes');
            expect(src).not.toMatch(/graph_pruning_commands'\)\.select\([^)]*,\s*backup_snapshot\s*[,']/);
        });
    });

    // ── M7: Telemetría estructurada del fallback Cypher -> Vector sin mutar Array ni opts.ctx.metadata ──
    describe('M7 — Telemetría de fallback Cypher -> Vector', () => {
        test('CypherRetrievalStrategy retorna Array puro e invoca opts.onRetrievalMeta en zero_results y cypher_error', async () => {
            const { CypherRetrievalStrategy } = require('../services/chat/RetrievalStrategies');
            const fallbackMock = {
                retrieve: jest.fn().mockResolvedValue([{ id: 'v1', text: 'txt', content: 'txt' }]),
            };

            const rag = { id: 'rag-m7', db_engine: 'Neo4j', storage_tier: 'byodb' };
            const config = { advanced: {} };

            // 1) zero_results
            const onMetaZero = jest.fn();
            const stratZero = new CypherRetrievalStrategy(fallbackMock, {
                buildCredentials: jest.fn().mockReturnValue({ uri: 'bolt://test' }),
                cypherGenerator: { retrieveCypherContext: jest.fn().mockResolvedValue({ contexts: [], nodeIds: [] }) },
            });
            const resZero = await stratZero.retrieve(rag, config, 'hola', {}, {
                forceRealRetrieval: true,
                onRetrievalMeta: onMetaZero,
            });
            expect(Array.isArray(resZero)).toBe(true);
            expect(onMetaZero).toHaveBeenCalledWith({
                requestedStrategy: 'cypher',
                effectiveStrategy: 'vector',
                fallback: true,
                reason: 'zero_results',
            });

            // 2) cypher_error
            const onMetaErr = jest.fn();
            const stratErr = new CypherRetrievalStrategy(fallbackMock, {
                buildCredentials: jest.fn().mockReturnValue({ uri: 'bolt://test' }),
                cypherGenerator: { retrieveCypherContext: jest.fn().mockRejectedValue(new Error('SyntaxError')) },
            });
            const resErr = await stratErr.retrieve(rag, config, 'hola', {}, {
                forceRealRetrieval: true,
                onRetrievalMeta: onMetaErr,
            });
            expect(Array.isArray(resErr)).toBe(true);
            expect(onMetaErr).toHaveBeenCalledWith({
                requestedStrategy: 'cypher',
                effectiveStrategy: 'vector',
                fallback: true,
                reason: 'cypher_error',
            });
        });

        test('ReActInferenceTemplate fusiona retrieval en metadata sin mutar opts.ctx.metadata', async () => {
            const { ReActInferenceTemplate } = require('../services/chat/ReActInferenceTemplate');

            class TestTemplate extends ReActInferenceTemplate {
                resolveModelCredentials() { return { provider: 'deepseek', model: 'deepseek-chat', apiKey: 'k' }; }
                async enforceSubsidizedLlmBudget() { return null; }
                async loadCapabilities() { return { skillsContext: '', tools: [] }; }
                async retrieveContext(_rag, _cfg, _msg, _creds, opts) {
                    opts.onRetrievalMeta?.({
                        requestedStrategy: 'cypher',
                        effectiveStrategy: 'vector',
                        fallback: true,
                        reason: 'zero_results',
                    });
                    return [{ id: 'n1', text: 'ctx', content: 'ctx' }];
                }
                async runReActLoop() {
                    return { finalAnswer: 'ok', toolCallsHistory: [], reactIterations: 1, promptTokens: 10, completionTokens: 5, totalTokens: 15 };
                }
                async emitAndRecord(_result, payload) {
                    this.capturedPayload = payload;
                }
            }

            const tpl = new TestTemplate();
            const originalMeta = { source: 'web', traceId: 't-1' };
            const frozenMeta = Object.freeze({ ...originalMeta });

            await tpl.executeInference(
                { id: 'rag-1', db_engine: 'Neo4j' },
                {},
                'pregunta',
                {},
                { ctx: { entryPoint: 'chat_web', metadata: frozenMeta } }
            );

            // No mutó el objeto original
            expect(frozenMeta).toEqual(originalMeta);
            expect(frozenMeta.retrieval).toBeUndefined();
            // Sí incluyó retrieval en la copia entregada a emitAndRecord
            expect(tpl.capturedPayload.metadata).toEqual({
                source: 'web',
                traceId: 't-1',
                retrieval: {
                    requestedStrategy: 'cypher',
                    effectiveStrategy: 'vector',
                    fallback: true,
                    reason: 'zero_results',
                },
            });
        });
    });
});
