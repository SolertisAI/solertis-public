'use strict';

/**
 * @file phase5.qualityAndLearning.test.js
 * @description Tests unitarios y de integración de Fase 5 (Parte A):
 *  - CU05: StandardRagasEvaluator, IRagasMetricStrategy, IPruningStrategy,
 *          PruningSuggestionObserver, PruneGraphCommand (execute + undo + restoreNodesSnapshot).
 *  - CU14: ContributionFilterChain, ContributionStates (incl. 'ingesting'),
 *          RewardStrategies, ContributionOrchestrator (atomic_approve_and_record_contribution + evaluation_model_id).
 *  - CU06: ObservationRecorderService (Observer), DecisionCommandInvoker
 *          (atomic_execute_utility_decision + atomic_undo_utility_decision + 409 state_version + X-Idempotency-Key),
 *          PendingItemStates (atomic_transition_pending_item), SignalRepository.createBatch (ignoreDuplicates).
 */

process.env.NODE_ENV = 'test';

// ═════════════════════════════════════════════════════════════════════════════
// CU05 — RAGAS Evaluator, Pruning Strategies, Observer & Reversible Command
// ═════════════════════════════════════════════════════════════════════════════

describe('Fase 5A — CU05: Evaluar RAGAS y Podar Grafo (Command + Undo)', () => {
    const {
        FaithfulnessMetricStrategy,
        AnswerRelevancyMetricStrategy,
        ContextPrecisionMetricStrategy,
        StandardRagasEvaluator,
    } = require('../services/ragas/StandardRagasEvaluator');
    const {
        LowUtilityPruningStrategy,
        OrphanRedundantPruningStrategy,
    } = require('../services/ragas/PruningStrategies');
    const { PruningSuggestionObserver } = require('../services/ragas/PruningSuggestionObserver');
    const { PruneGraphCommand } = require('../services/ragas/PruneGraphCommand');

    test('IRagasMetricStrategy ejecuta Faithfulness, AnswerRelevancy y ContextPrecision polimórficamente', async () => {
        const evaluator = new StandardRagasEvaluator({
            metricStrategies: [
                new FaithfulnessMetricStrategy(),
                new AnswerRelevancyMetricStrategy(),
                new ContextPrecisionMetricStrategy(),
            ],
        });

        const mockEvalMetric = jest.fn()
            .mockResolvedValueOnce(0.92)
            .mockResolvedValueOnce(0.88)
            .mockResolvedValueOnce(0.75);

        const scores = await evaluator.runMetricStrategies(
            { question: '¿Qué es Solertis?', generatedAnswer: 'Una red RAG.', contexts: ['Solertis es una red RAG.'], groundTruth: 'Red RAG.' },
            { evaluateMetric: mockEvalMetric }
        );

        expect(mockEvalMetric).toHaveBeenCalledTimes(3);
        expect(scores).toEqual({
            faithfulness: 0.92,
            answerRelevance: 0.88,
            contextPrecision: 0.75,
        });
    });

    test('IPruningStrategy: LowUtilityPruningStrategy y OrphanRedundantPruningStrategy identifican candidatos', () => {
        const lowUtil = new LowUtilityPruningStrategy(0);
        const candidates1 = lowUtil.identifyCandidates(['c1', 'c2', 'c3'], { c1: 2, c2: 0 });
        expect(candidates1).toEqual(['c2', 'c3']);

        const orphanStrat = new OrphanRedundantPruningStrategy(0);
        const candidates2 = orphanStrat.identifyCandidates(['c1', 'c2', 'c3'], { c1: 0, c2: 0, c3: 5 }, {
            orphanChunkIds: ['c2', 'c3'],
            redundantChunkIds: [],
        });
        expect(candidates2).toEqual(['c2']);
    });

    test('PruningSuggestionObserver dispara analyzeAndSuggestPruning al finalizar evaluación', async () => {
        const mockPruningSvc = {
            analyzeAndSuggestPruning: jest.fn().mockResolvedValue({ commandId: 'cmd-1', dryRun: true }),
        };
        const observer = new PruningSuggestionObserver({ graphPruningService: mockPruningSvc });

        const evaluator = new StandardRagasEvaluator({
            ragasService: {
                evaluateNode: jest.fn().mockResolvedValue({
                    metrics: { faithfulness: 0.9, answerRelevance: 0.85, contextPrecision: 0.8, contextRecall: 0.8 },
                    deltaQ: 0.1,
                    details: [],
                    previousMetrics: null,
                    usageTracker: { c1: 3 },
                    evaluatedAt: '2026-11-23T00:00:00Z',
                }),
                persistMetrics: jest.fn().mockResolvedValue(undefined),
                persistModelMetrics: jest.fn().mockResolvedValue('eval-res-1'),
            },
        });
        evaluator.attachObserver(observer);

        const result = await evaluator.evaluateAndPersist('rag-1', {}, { evaluationModelId: 'model-1' });
        expect(result.evaluationResultId).toBe('eval-res-1');
        expect(mockPruningSvc.analyzeAndSuggestPruning).toHaveBeenCalledWith(
            'rag-1',
            { c1: 3 },
            expect.objectContaining({ evaluationResultId: 'eval-res-1', dryRun: true })
        );
    });

    test('PruneGraphCommand.execute() captura backup_snapshot y PruneGraphCommand.undo() restaura vía Neo4jHelper.restoreNodesSnapshot', async () => {
        const storedCommands = new Map();
        const mockRepo = {
            findByIdempotencyKey: jest.fn().mockResolvedValue(null),
            findLatestByRag: jest.fn().mockResolvedValue(null),
            createSuggestion: jest.fn().mockImplementation(async (args) => {
                const row = {
                    id: 'cmd-uuid-1',
                    rag_id: args.ragId,
                    strategy_name: args.strategyName,
                    status: 'suggested',
                    outbox_status: 'pending',
                    idempotency_key: args.idempotencyKey,
                    state_version: 1,
                    target_nodes: args.targetNodes,
                    backup_snapshot: {},
                };
                storedCommands.set(row.id, row);
                return row;
            }),
            findById: jest.fn().mockImplementation(async (id) => storedCommands.get(id)),
            transitionWithVersion: jest.fn().mockImplementation(async (id, expectedVersion, updates) => {
                const cur = storedCommands.get(id);
                if (expectedVersion !== null && expectedVersion !== undefined && cur.state_version !== expectedVersion) {
                    const err = new Error('Conflicto de versión');
                    err.statusCode = 409;
                    err.code = 'VERSION_CONFLICT';
                    throw err;
                }
                const next = { ...cur, ...updates, state_version: cur.state_version + 1 };
                storedCommands.set(id, next);
                return next;
            }),
            markExecuted: jest.fn().mockImplementation(async (id, opts) => {
                const cur = storedCommands.get(id);
                const next = {
                    ...cur,
                    status: 'executed',
                    outbox_status: opts.outboxStatus,
                    backup_snapshot: opts.backupSnapshot,
                    executed_by: opts.executedBy,
                    executed_at: '2026-11-23T12:00:00Z',
                    state_version: cur.state_version + 1,
                };
                storedCommands.set(id, next);
                return next;
            }),
            markUndone: jest.fn().mockImplementation(async (id, opts) => {
                const cur = storedCommands.get(id);
                const next = {
                    ...cur,
                    status: 'undone',
                    outbox_status: opts.outboxStatus,
                    undone_by: opts.undoneBy,
                    undone_at: '2026-11-23T12:05:00Z',
                    undo_reason: opts.undoReason,
                    state_version: cur.state_version + 1,
                };
                storedCommands.set(id, next);
                return next;
            }),
            markFailed: jest.fn(),
        };

        const mockNeo4j = {
            runQuery: jest.fn().mockResolvedValue({
                records: [
                    {
                        get: (k) => ({
                            chunkId: 'chunk-dead-1',
                            labels: ['Dato'],
                            props: { chunk_id: 'chunk-dead-1', content: 'Dato obsoleto', rag_id: 'rag-1' },
                            rels: [{ type: 'REFIERE_A', fromChunkId: 'chunk-dead-1', toName: 'ConceptoX', properties: {} }],
                        })[k],
                    },
                ],
            }),
            deleteDataNodes: jest.fn().mockResolvedValue(undefined),
            cleanOrphans: jest.fn().mockResolvedValue(undefined),
            restoreNodesSnapshot: jest.fn().mockResolvedValue({
                restoredNodes: 1,
                restoredRelationships: 1,
                ragId: 'rag-1',
            }),
        };

        const mockSupabase = {
            from: jest.fn().mockReturnValue({
                select: jest.fn().mockReturnThis(),
                eq: jest.fn().mockReturnThis(),
                single: jest.fn().mockResolvedValue({
                    data: { advanced: { pruning_suggestions: { applied: false, candidates: [{ chunkId: 'chunk-dead-1' }] } } },
                }),
                update: jest.fn().mockReturnValue({ eq: jest.fn().mockResolvedValue({ error: null }) }),
            }),
        };

        const cmd = new PruneGraphCommand({
            ragId: 'rag-1',
            candidateIds: ['chunk-dead-1'],
            deps: {
                graphPruningRepository: mockRepo,
                neo4jHelper: mockNeo4j,
                supabase: mockSupabase,
                resolveStoreCreds: jest.fn().mockResolvedValue({
                    dbEngine: 'Neo4j',
                    neo4jConfig: { uri: 'bolt://test', user: 'neo4j', password: 'secret' },
                }),
            },
        });

        // 1. Execute
        const execRes = await cmd.execute({ actorUserId: 'user-owner-1', idempotencyKey: 'idem-prune-1' });
        expect(execRes.status).toBe('executed');
        expect(execRes.deletedNodes).toBe(1);
        expect(execRes.commandId).toBe('cmd-uuid-1');
        expect(mockNeo4j.deleteDataNodes).toHaveBeenCalledWith(expect.any(Object), ['chunk-dead-1'], 'rag-1');
        expect(mockNeo4j.cleanOrphans).toHaveBeenCalled();

        const savedCommand = storedCommands.get('cmd-uuid-1');
        expect(savedCommand.status).toBe('executed');
        expect(savedCommand.backup_snapshot.nodes).toHaveLength(1);
        expect(savedCommand.backup_snapshot.relationships).toHaveLength(1);

        // 2. Undo con expectedVersion incorrecta -> 409 Conflict
        await expect(cmd.undo({ actorUserId: 'user-owner-1', expectedVersion: 999 }))
            .rejects.toMatchObject({ statusCode: 409, code: 'VERSION_CONFLICT' });

        // 3. Undo con expectedVersion correcta -> restaura vía Neo4jHelper.restoreNodesSnapshot
        const undoRes = await cmd.undo({
            actorUserId: 'user-owner-1',
            reason: 'Falso positivo en benchmark',
            expectedVersion: savedCommand.state_version,
        });
        expect(undoRes.status).toBe('undone');
        expect(undoRes.restoredNodes).toBe(1);
        expect(undoRes.restoredRelationships).toBe(1);
        expect(mockNeo4j.restoreNodesSnapshot).toHaveBeenCalledWith(
            { uri: 'bolt://test', user: 'neo4j', password: 'secret' },
            'rag-1',
            savedCommand.backup_snapshot
        );
        expect(storedCommands.get('cmd-uuid-1').status).toBe('undone');
    });
});

// ═════════════════════════════════════════════════════════════════════════════
// CU14 — RLHF Contributions (FilterChain, State 'ingesting', Rewards & RPC)
// ═════════════════════════════════════════════════════════════════════════════

describe('Fase 5A — CU14: Contribuir RLHF / Experiencias', () => {
    const {
        AntiGamingRateFilter,
        ContentSanitizerFilter,
        buildDefaultContributionFilterChain,
    } = require('../services/contributions/ContributionFilterChain');
    const {
        PendingState,
        IngestingState,
        ApprovedState,
        RejectedState,
        ContributionStateFactory,
    } = require('../services/contributions/ContributionStates');
    const {
        DeltaQRewardStrategy,
        FlatRewardStrategy,
    } = require('../services/contributions/RewardStrategies');
    const { ContributionOrchestrator } = require('../services/ContributionOrchestrator');

    test('ContributionFilterChain: bloquea con 429 si hay >= 5 contribuciones pending en 15 min', async () => {
        const mockSupabase = {
            from: jest.fn().mockReturnValue({
                select: jest.fn().mockReturnThis(),
                eq: jest.fn().mockReturnThis(),
                gte: jest.fn().mockResolvedValue({ count: 5, error: null }),
            }),
        };

        const chain = buildDefaultContributionFilterChain({ supabaseClient: mockSupabase });
        const result = await chain.filter({
            userId: 'u-1',
            campaignId: 'camp-1',
            correction: { free_contribution: 'Texto spam' },
        });

        expect(result.allowed).toBe(false);
        expect(result.status).toBe(429);
    });

    test('ContributionFilterChain: sanitiza texto y genera contentHash SHA-256 cuando pasa cuota', async () => {
        const mockSupabase = {
            from: jest.fn().mockReturnValue({
                select: jest.fn().mockReturnThis(),
                eq: jest.fn().mockReturnThis(),
                gte: jest.fn().mockResolvedValue({ count: 1, error: null }),
            }),
        };

        const chain = buildDefaultContributionFilterChain({ supabaseClient: mockSupabase });
        const result = await chain.filter({
            userId: 'u-1',
            campaignId: 'camp-1',
            correction: {
                answers: [{ question: 'Q1', user_answer: 'A1\x00' }],
                free_contribution: 'Experiencia libre',
            },
        });

        expect(result.allowed).toBe(true);
        expect(result.rawContent).toContain('P: Q1\nR: A1');
        expect(result.rawContent).toContain('Experiencia libre');
        expect(result.contentHash).toMatch(/^[a-f0-9]{64}$/);
    });

    test('ContributionStates soporta pending -> ingesting -> approved y canSettleReward()', () => {
        const pending = ContributionStateFactory.fromStatus('pending');
        expect(pending).toBeInstanceOf(PendingState);
        expect(pending.canTransitionTo('ingesting')).toBe(true);
        expect(pending.canSettleReward()).toBe(false);

        const ingesting = ContributionStateFactory.fromStatus('ingesting');
        expect(ingesting).toBeInstanceOf(IngestingState);
        expect(ingesting.getStateName()).toBe('ingesting');
        expect(ingesting.canTransitionTo('approved')).toBe(true);

        const { nextStatus, nextState } = ingesting.evaluateImpact(null, 0.25);
        expect(nextStatus).toBe('approved');
        expect(nextState).toBeInstanceOf(ApprovedState);
        expect(nextState.canSettleReward()).toBe(true);

        const rejected = new RejectedState();
        expect(rejected.canSettleReward()).toBe(false);
    });

    test('RewardStrategies: DeltaQRewardStrategy y FlatRewardStrategy calculan puntos correctamente', () => {
        const dqStrat = new DeltaQRewardStrategy();
        expect(dqStrat.calculatePoints(0.25, 1000, { totalPositiveDeltaQ: 0.5 })).toBe(500);
        expect(dqStrat.calculatePoints(0, 1000)).toBe(0);

        const flatStrat = new FlatRewardStrategy(50);
        expect(flatStrat.calculatePoints(0.1, 1000)).toBe(50);
        expect(flatStrat.calculatePoints(0.1, 30)).toBe(30);
    });

    test('ContributionOrchestrator invoca atomic_approve_and_record_contribution con evaluation_model_id y maneja VERSION_CONFLICT', async () => {
        const mockRpc = jest.fn().mockResolvedValueOnce({
            data: { success: true, contribution_id: 'c-1', delta_q: 0.15, state_version: 2 },
            error: null,
        });
        const mockBadge = { awardBadge: jest.fn().mockResolvedValue(true) };
        const mockSupabase = {
            rpc: mockRpc,
            from: jest.fn().mockReturnValue({
                update: jest.fn().mockReturnThis(),
                eq: jest.fn().mockReturnThis(),
                is: jest.fn().mockResolvedValue({ error: null }),
            }),
        };

        const orchestrator = new ContributionOrchestrator({
            supabase: mockSupabase,
            badgeService: mockBadge,
        });

        const res = await orchestrator.processNewMetrics({
            contributionId: 'c-1',
            userId: 'u-1',
            campaignId: 'camp-1',
            deltaQ: 0.15,
            evaluationModelId: 'eval-model-99',
            expectedVersion: 1,
            currentStatus: 'ingesting',
            prizePool: 500,
        });

        expect(mockRpc).toHaveBeenCalledWith('atomic_approve_and_record_contribution', {
            p_contribution_id: 'c-1',
            p_delta_q: 0.15,
            p_evaluation_model_id: 'eval-model-99',
            p_expected_version: 1,
        });
        expect(res.status).toBe('approved');
        expect(res.evaluationModelId).toBe('eval-model-99');
        expect(res.stateVersion).toBe(2);
        expect(mockBadge.awardBadge).toHaveBeenCalledWith('u-1', 'QUALITY_CONTRIBUTOR');

        // Caso VERSION_CONFLICT -> 409
        mockRpc.mockResolvedValueOnce({
            data: { success: false, code: 'VERSION_CONFLICT', current_version: 5 },
            error: null,
        });
        await expect(orchestrator.processNewMetrics({
            contributionId: 'c-1',
            deltaQ: 0.2,
            expectedVersion: 1,
        })).rejects.toMatchObject({ statusCode: 409, code: 'VERSION_CONFLICT', currentVersion: 5 });
    });
});

// ═════════════════════════════════════════════════════════════════════════════
// CU06 — Aprendizaje Continuo (DecisionCommandInvoker, PendingItemStates, SignalRepository)
// ═════════════════════════════════════════════════════════════════════════════

describe('Fase 5A — CU06: Aprendizaje Continuo (Utility Ledger)', () => {
    const {
        ConsolidateDecisionCommand,
        PruneDecisionCommand,
        DecisionCommandInvoker,
    } = require('../services/utility/DecisionCommandInvoker');
    const {
        PendingItemStateFactory,
    } = require('../services/utility/PendingItemStates');
    const {
        ObservationRecorderService,
        SignalExtractionObserver,
        LedgerAccumulationObserver,
    } = require('../services/utility/ObservationRecorderService');

    test('DecisionCommandInvoker: execute + undo con state_version, X-Idempotency-Key y 409 en mismatch', async () => {
        const invoker = new DecisionCommandInvoker();
        const mockDecisionRepo = {
            findById: jest.fn(),
            update: jest.fn().mockResolvedValue(undefined),
        };
        const mockRagConfigRepo = {
            findAdvanced: jest.fn().mockResolvedValue({ utilityUndoWindowDays: 7 }),
        };
        const mockRpc = jest.fn();
        const mockSupabase = { rpc: mockRpc };

        // 1. Execute exitoso con X-Idempotency-Key y expectedVersion
        mockDecisionRepo.findById.mockResolvedValueOnce({
            id: 'dec-1',
            rag_id: 'rag-1',
            action: 'prune',
            status: 'suggested',
            state_version: 1,
        });
        mockRpc.mockResolvedValueOnce({
            data: {
                success: true,
                decision_id: 'dec-1',
                ledger_entry_id: 'led-1',
                new_ux_state: 'pruned',
                state_version: 2,
            },
            error: null,
        });

        const pruneCmd = new PruneDecisionCommand({
            ragId: 'rag-1',
            decisionId: 'dec-1',
            actorUserId: 'owner-1',
            expectedVersion: 1,
            idempotencyKey: 'idem-key-123',
            deps: {
                supabase: mockSupabase,
                decisionRepository: mockDecisionRepo,
                ragConfigRepository: mockRagConfigRepo,
            },
        });

        const execRes = await invoker.runCommand(pruneCmd);
        expect(mockRpc).toHaveBeenCalledWith('atomic_execute_utility_decision', {
            p_decision_id: 'dec-1',
            p_actor_user_id: 'owner-1',
            p_expected_version: 1,
            p_idempotency_key: 'idem-key-123',
        });
        expect(execRes.status).toBe('executed');
        expect(execRes.new_ux_state).toBe('pruned');
        expect(execRes.state_version).toBe(2);

        // 2. Execute con state_version obsoleto -> 409 Conflict
        mockDecisionRepo.findById.mockResolvedValueOnce({
            id: 'dec-2',
            rag_id: 'rag-1',
            action: 'consolidate',
            status: 'suggested',
            state_version: 3,
        });
        mockRpc.mockResolvedValueOnce({
            data: { success: false, code: 'VERSION_CONFLICT', current_version: 3 },
            error: null,
        });

        const staleCmd = new ConsolidateDecisionCommand({
            ragId: 'rag-1',
            decisionId: 'dec-2',
            actorUserId: 'owner-1',
            expectedVersion: 1,
            idempotencyKey: 'idem-key-456',
            deps: { supabase: mockSupabase, decisionRepository: mockDecisionRepo },
        });

        await expect(invoker.runCommand(staleCmd))
            .rejects.toMatchObject({ statusCode: 409, code: 'VERSION_CONFLICT', currentVersion: 3 });

        // 3. Undo exitoso restaurando ux_state_before
        mockDecisionRepo.findById.mockResolvedValueOnce({
            id: 'dec-1',
            rag_id: 'rag-1',
            action: 'prune',
            status: 'executed',
            state_version: 2,
            expires_at: new Date(Date.now() + 86400000).toISOString(),
        });
        mockRpc.mockResolvedValueOnce({
            data: {
                success: true,
                decision_id: 'dec-1',
                restored_ux_state: 'flagged',
                state_version: 3,
            },
            error: null,
        });

        const undoCmd = new PruneDecisionCommand({
            ragId: 'rag-1',
            decisionId: 'dec-1',
            actorUserId: 'owner-1',
            expectedVersion: 2,
            reason: 'Revertido por owner',
            deps: { supabase: mockSupabase, decisionRepository: mockDecisionRepo },
        });

        const undoRes = await invoker.undoCommand(undoCmd);
        expect(mockRpc).toHaveBeenCalledWith('atomic_undo_utility_decision', {
            p_decision_id: 'dec-1',
            p_actor_user_id: 'owner-1',
            p_reason: 'Revertido por owner',
            p_expected_version: 2,
        });
        expect(undoRes.status).toBe('undone');
        expect(undoRes.restored_ux_state).toBe('flagged');
        expect(undoRes.state_version).toBe(3);
    });

    test('PendingItemStates: transiciona vía atomic_transition_pending_item y bloquea transiciones inválidas', async () => {
        const mockRpc = jest.fn().mockResolvedValueOnce({
            data: { success: true, item_id: 'pend-1', status: 'confirmed', state_version: 2 },
            error: null,
        });
        const mockSupabase = { rpc: mockRpc };

        const untestedState = PendingItemStateFactory.fromStatus('untested', { supabase: mockSupabase });
        const promoted = await untestedState.promote(
            { id: 'pend-1', status: 'untested' },
            'validator-1',
            { expectedVersion: 1 }
        );

        expect(mockRpc).toHaveBeenCalledWith('atomic_transition_pending_item', {
            p_item_id: 'pend-1',
            p_new_status: 'confirmed',
            p_expected_version: 1,
            p_validated_by: 'validator-1',
        });
        expect(promoted.status).toBe('confirmed');
        expect(promoted.stateVersion).toBe(2);

        // Desde estado terminal 'confirmed' no se puede volver a promover ni descartar
        await expect(promoted.nextState.promote({ id: 'pend-1' }, 'validator-1'))
            .rejects.toMatchObject({ statusCode: 409, code: 'INVALID_STATE_TRANSITION' });
        await expect(promoted.nextState.discard({ id: 'pend-1' }, 'validator-1'))
            .rejects.toMatchObject({ statusCode: 409, code: 'INVALID_STATE_TRANSITION' });
    });

    test('SignalRepository.createBatch usa upsert con ignoreDuplicates: true (ON CONFLICT DO NOTHING)', async () => {
        const mockSelect = jest.fn().mockResolvedValue({ data: [{ id: 'sig-1' }], error: null });
        const mockUpsert = jest.fn().mockReturnValue({ select: mockSelect });
        const mockFrom = jest.fn().mockReturnValue({ upsert: mockUpsert });

        const SignalRepository = require('../repositories/SignalRepository');
        const originalSupabase = SignalRepository.supabase;
        SignalRepository.supabase = { from: mockFrom };

        try {
            const rows = await SignalRepository.createBatch([
                { observation_id: 'obs-1', item_type: 'chunk', item_id: 'c1', signal_key: 'S1', polarity: 'positive', weight: 0.1 },
            ]);

            expect(mockFrom).toHaveBeenCalledWith('utility_signals');
            expect(mockUpsert).toHaveBeenCalledWith(
                expect.any(Array),
                {
                    onConflict: 'observation_id,item_type,item_id,signal_key',
                    ignoreDuplicates: true,
                }
            );
            expect(rows).toEqual([{ id: 'sig-1' }]);
        } finally {
            SignalRepository.supabase = originalSupabase;
        }
    });

    test('ObservationRecorderService (Observer) notifica a SignalExtractionObserver y LedgerAccumulationObserver', async () => {
        const fakeObs = {
            id: 'obs-10',
            rag_id: 'rag-1',
            user_id: 'u-1',
            payload: {
                message: 'hola',
                answer: 'el concepto alpha beta gamma es clave',
                contexts: [{ id: 'chunk-1', text: 'alpha beta gamma delta' }],
                metadata: {},
            },
        };

        const mockObsRepo = { create: jest.fn().mockResolvedValue(fakeObs) };
        const mockSignalRepo = {
            createBatch: jest.fn().mockImplementation(async (sigs) => sigs),
        };
        const mockLedgerRepo = {
            accumulateEvidence: jest.fn().mockResolvedValue(undefined),
        };

        const recorder = new ObservationRecorderService({ observationRepository: mockObsRepo });
        recorder.attachObserver(new SignalExtractionObserver({ signalRepository: mockSignalRepo }));
        recorder.attachObserver(new LedgerAccumulationObserver({
            ledgerRepository: mockLedgerRepo,
            signalRepository: mockSignalRepo,
        }));

        const { observation, observerResults } = await recorder.recordObservation(
            { answer: fakeObs.payload.answer, context: fakeObs.payload.contexts },
            { entryPoint: 'chat_web', userId: 'u-1', message: 'hola' },
            'rag-1'
        );

        expect(observation.id).toBe('obs-10');
        expect(mockSignalRepo.createBatch).toHaveBeenCalledTimes(1);
        expect(mockLedgerRepo.accumulateEvidence).toHaveBeenCalled();
        expect(observerResults.every((r) => r.ok)).toBe(true);
    });
});
