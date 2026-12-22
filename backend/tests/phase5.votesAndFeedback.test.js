'use strict';

/**
 * @file phase5.votesAndFeedback.test.js
 * @description Tests de unidad e integración (con boundaries mockeados) para
 *   Fase 5 Parte B:
 *   - CU15: Votar Nodo MCP (`control_VotarNodoMCP`, `McpVoteService`, `McpVoteRepository`,
 *     `McpScoringStrategies`, `McpUsageVoteRecalcObserver`).
 *   - CU16: Feedback Explícito y Docs (`control_GestionarFeedbackYDocs`, `FeedbackGuardChain`,
 *     `FeedbackStrategies`, `UtilityEvidenceBridge`, `DocFeedbackService`, `DocFeedbackRepository`,
 *     `FeedbackController`, `DocController`).
 */

const mockSupabase = {
    from: jest.fn(),
    rpc: jest.fn(),
};

jest.mock('../lib/supabase', () => mockSupabase);

const McpVoteRepository = require('../repositories/McpVoteRepository');
const McpVoteService = require('../services/McpVoteService');
const McpVoteController = require('../controllers/McpVoteController');
const { ControlVotarNodoMCP } = require('../controls/control_VotarNodoMCP');
const {
    ImplicitScoringStrategy,
    HybridScoringStrategy,
} = require('../services/mcp/McpScoringStrategies');
const { McpUsageVoteRecalcObserver } = require('../services/mcp/McpUsageVoteRecalcObserver');

const DocFeedbackRepository = require('../repositories/DocFeedbackRepository');
const DocFeedbackService = require('../services/DocFeedbackService');
const DocController = require('../controllers/DocController');
const FeedbackController = require('../controllers/FeedbackController');
const { ControlGestionarFeedbackYDocs } = require('../controls/control_GestionarFeedbackYDocs');
const {
    RagVisibilityGuard,
    FeedbackDeduplicationGuard,
} = require('../services/feedback/FeedbackGuardChain');
const { UtilityEvidenceBridge } = require('../services/feedback/UtilityEvidenceBridge');
const UtilityLedgerService = require('../services/UtilityLedgerService');
const redisCache = require('../lib/redisCache');

/**
 * Helper para crear un query builder thenable de Supabase/PostgREST.
 */
function createQueryBuilder(resolvedValue) {
    const builder = {
        select: jest.fn(),
        insert: jest.fn(),
        upsert: jest.fn(),
        eq: jest.fn(),
        in: jest.fn(),
        gte: jest.fn(),
        order: jest.fn(),
        limit: jest.fn(),
        single: jest.fn(),
        maybeSingle: jest.fn(),
    };
    for (const k of Object.keys(builder)) {
        builder[k].mockReturnValue(builder);
    }
    builder.then = (resolve) => resolve(resolvedValue);
    return builder;
}

beforeEach(() => {
    jest.clearAllMocks();
    redisCache.clear();
});

// ============================================================================
// CU15 — Votar Nodo MCP (SQL Push-Down, Batch Upsert, Strategy, Observer)
// ============================================================================
describe('CU15 — McpVoteRepository & McpVoteService (SQL push-down & batch upsert)', () => {
    test('getAggregates usa RPC get_mcp_vote_aggregates_batch y maneja >1,000 votos sin truncamiento', async () => {
        mockSupabase.rpc.mockResolvedValueOnce({
            data: [
                { mcp_node_id: 'mcp-big', likes: 2500, dislikes: 400, total: 2900 },
                { mcp_node_id: 'mcp-small', likes: 12, dislikes: 1, total: 13 },
            ],
            error: null,
        });

        mockSupabase.from.mockImplementation((table) => {
            if (table === 'mcp_usage_log') {
                const b = createQueryBuilder({ data: [{ status: 'success' }], count: 5200, error: null });
                return b;
            }
            return createQueryBuilder({ data: [], error: null });
        });

        const aggregates = await McpVoteService.getAggregates(['mcp-big', 'mcp-small', 'mcp-zero']);

        expect(mockSupabase.rpc).toHaveBeenCalledWith('get_mcp_vote_aggregates_batch', {
            p_mcp_node_ids: ['mcp-big', 'mcp-small', 'mcp-zero'],
        });

        const big = aggregates.find((a) => a.mcp_node_id === 'mcp-big');
        const zero = aggregates.find((a) => a.mcp_node_id === 'mcp-zero');

        expect(big).toMatchObject({
            mcp_node_id: 'mcp-big',
            likes: 2500,
            dislikes: 400,
            total_uses: 5200,
            non_operational: false,
        });
        expect(big.wilson_lower).toBeGreaterThan(0.8);
        expect(zero).toMatchObject({
            mcp_node_id: 'mcp-zero',
            likes: 0,
            dislikes: 0,
            wilson_lower: 0,
        });
    });

    test('getCreatorStats valida propiedad y obtiene trend30d vía conteo exacto SQL (>1,000 votos)', async () => {
        mockSupabase.rpc.mockResolvedValueOnce({
            data: [{ mcp_node_id: 'mcp-1', likes: 1800, dislikes: 200, total: 2000 }],
            error: null,
        });

        let voteCountCall = 0;
        mockSupabase.from.mockImplementation((table) => {
            if (table === 'mcp_nodes') {
                return createQueryBuilder({ data: { creator_id: 'creator-1' }, error: null });
            }
            if (table === 'mcp_usage_log') {
                return createQueryBuilder({ data: [{ status: 'success' }], count: 4500, error: null });
            }
            if (table === 'mcp_votes') {
                voteCountCall++;
                // 1ª llamada = likes (1250), 2ª llamada = dislikes (100)
                return createQueryBuilder({ count: voteCountCall === 1 ? 1250 : 100, error: null });
            }
            return createQueryBuilder({ data: [], error: null });
        });

        const stats = await McpVoteService.getCreatorStats('mcp-1', 'creator-1');

        expect(mockSupabase.rpc).toHaveBeenCalledWith('get_mcp_vote_aggregates', {
            p_mcp_node_id: 'mcp-1',
        });
        expect(stats.likes).toBe(1800);
        expect(stats.dislikes).toBe(200);
        expect(stats.total_uses).toBe(4500);
        expect(stats.trend_30d).toEqual({
            likes: 1250,
            dislikes: 100,
            total_votes: 1350,
        });
    });

    test('getCreatorStats rechaza con 403 si el actor no es el creador del MCP', async () => {
        mockSupabase.from.mockReturnValueOnce(
            createQueryBuilder({ data: { creator_id: 'creator-1' }, error: null })
        );

        await expect(McpVoteService.getCreatorStats('mcp-1', 'other-user'))
            .rejects.toMatchObject({ statusCode: 403 });
    });

    test('upsertVotesBatch realiza exactamente 1 llamada batch (0 N+1) y recalculateForNode la invoca una sola vez', async () => {
        const usageRows = [
            // usuario u1: 3 éxitos -> like
            { caller_user_id: 'u1', status: 'success', output_json: { ok: 1 }, created_at: '2026-11-23T10:00:00Z' },
            { caller_user_id: 'u1', status: 'success', output_json: { ok: 2 }, created_at: '2026-11-23T10:01:00Z' },
            { caller_user_id: 'u1', status: 'success', output_json: { ok: 3 }, created_at: '2026-11-23T10:02:00Z' },
            // usuario u2: 3 errores -> dislike
            { caller_user_id: 'u2', status: 'error', output_json: null, created_at: '2026-11-23T10:03:00Z' },
            { caller_user_id: 'u2', status: 'timeout', output_json: null, created_at: '2026-11-23T10:04:00Z' },
            { caller_user_id: 'u2', status: 'error', output_json: null, created_at: '2026-11-23T10:05:00Z' },
            // usuario u3: solo 2 usos -> neutral (skipped)
            { caller_user_id: 'u3', status: 'success', output_json: { ok: 1 }, created_at: '2026-11-23T10:06:00Z' },
            { caller_user_id: 'u3', status: 'success', output_json: { ok: 2 }, created_at: '2026-11-23T10:07:00Z' },
        ];

        const usageBuilder = createQueryBuilder({ data: usageRows, error: null });
        const existingVotesBuilder = createQueryBuilder({ data: [], error: null });
        const upsertBuilder = createQueryBuilder({
            data: [
                { user_id: 'u1', mcp_node_id: 'mcp-batch', verdict: 'like' },
                { user_id: 'u2', mcp_node_id: 'mcp-batch', verdict: 'dislike' },
            ],
            error: null,
        });

        let mcpVotesCalls = 0;
        mockSupabase.from.mockImplementation((table) => {
            if (table === 'mcp_usage_log') return usageBuilder;
            if (table === 'mcp_votes') {
                mcpVotesCalls++;
                return mcpVotesCalls === 1 ? existingVotesBuilder : upsertBuilder;
            }
            return createQueryBuilder({ data: [], error: null });
        });

        const result = await McpVoteService.recalculateForNode('mcp-batch');

        expect(result).toEqual({ voted: 2, skipped: 1 });
        // Determinismo: orden descendente por created_at en lectura de usos y votos existentes
        expect(usageBuilder.order).toHaveBeenCalledWith('created_at', { ascending: false });
        expect(existingVotesBuilder.order).toHaveBeenCalledWith('created_at', { ascending: false });
        // 1 sola llamada batch upsert para ambos usuarios (0 N+1)
        expect(upsertBuilder.upsert).toHaveBeenCalledTimes(1);
        const [batchPayload, upsertOpts] = upsertBuilder.upsert.mock.calls[0];
        expect(batchPayload).toHaveLength(2);
        expect(upsertOpts).toEqual({ onConflict: 'user_id,mcp_node_id' });
    });

    test('listByUser aplica .order("created_at", { ascending: false })', async () => {
        const listBuilder = createQueryBuilder({ data: [{ id: 'v1' }], error: null });
        mockSupabase.from.mockReturnValueOnce(listBuilder);

        const rows = await McpVoteRepository.listByUser('user-1');

        expect(rows).toEqual([{ id: 'v1' }]);
        expect(listBuilder.order).toHaveBeenCalledWith('created_at', { ascending: false });
    });

    test('McpScoringStrategies: HybridScoringStrategy resuelve casos ambiguos con explicitScore/judgeVerdict', () => {
        const implicit = new ImplicitScoringStrategy();
        const hybrid = new HybridScoringStrategy();

        const ambiguousStats = { total: 4, success: 2, fail: 1, empty: 1 };
        expect(implicit.evaluateVerdict(ambiguousStats, 3)).toBeNull();
        expect(hybrid.evaluateVerdict({ ...ambiguousStats, judgeVerdict: 'like' }, 3)).toBe('like');
        expect(hybrid.evaluateVerdict({ ...ambiguousStats, explicitScore: 0.9 }, 3)).toBe('like');
        expect(hybrid.evaluateVerdict({ ...ambiguousStats, explicitScore: 0.1 }, 3)).toBe('dislike');
    });

    test('McpUsageVoteRecalcObserver deduplica nodos MCP y encola con idempotencyKey', async () => {
        const fakeQueue = { enqueue: jest.fn().mockResolvedValue('job-123') };
        const observer = new McpUsageVoteRecalcObserver({ jobQueueService: fakeQueue });

        const res = await observer.onUsageWindowClosed('rag-1', ['mcp-a', 'mcp-b', 'mcp-a'], '2026-11-23');

        expect(fakeQueue.enqueue).toHaveBeenCalledTimes(2);
        expect(fakeQueue.enqueue).toHaveBeenCalledWith(
            'mcp-vote-recalc',
            expect.objectContaining({
                mcpNodeId: 'mcp-a',
                windowKey: '2026-11-23',
                idempotencyKey: 'mcp-vote:mcp-a:2026-11-23',
            }),
            'mcp-vote:mcp-a:2026-11-23'
        );
        expect(res.enqueued).toHaveLength(2);
    });

    test('control_VotarNodoMCP & McpVoteController orquestan listarAgregadosPublicos', async () => {
        const fakeToolRepo = { findPublicMcpNodeIds: jest.fn().mockResolvedValue(['mcp-1']) };
        const fakeVoteSvc = { getAggregates: jest.fn().mockResolvedValue([{ mcp_node_id: 'mcp-1', likes: 10 }]) };
        const facade = new ControlVotarNodoMCP({
            mcpToolRepository: fakeToolRepo,
            mcpVoteService: fakeVoteSvc,
        });

        const data = await facade.listarAgregadosPublicos();
        expect(data).toEqual([{ mcp_node_id: 'mcp-1', likes: 10 }]);
        expect(fakeToolRepo.findPublicMcpNodeIds).toHaveBeenCalledTimes(1);
        expect(typeof McpVoteController.listAggregates).toBe('function');
    });
});

// ============================================================================
// CU16 — Feedback Explícito, Anti-Spam, UtilityEvidenceBridge & Docs Stats
// ============================================================================
describe('CU16 — FeedbackController anti-spam, GuardChain & UtilityEvidenceBridge', () => {
    test('1er voto tiene éxito (200) y 2º voto duplicado es rechazado con 409 vía RedisCache.checkAndSetDedupKey', async () => {
        // RagNodeRepository.findSummaryById -> público
        const ragBuilder = createQueryBuilder({
            data: { id: 'rag-pub', visibility: 'public', creator_id: 'owner-1' },
            error: null,
        });
        const signalInsertBuilder = createQueryBuilder({
            data: [{
                id: 'sig-1',
                rag_id: 'rag-pub',
                user_id: 'user-42',
                item_id: 'msg-99',
                item_type: 'chunk',
                signal_key: 'S5',
                polarity: 'positive',
                weight: 0.85,
                source: 'user_declared',
            }],
            error: null,
        });

        mockSupabase.from.mockImplementation((table) => {
            if (table === 'rag_nodes') return ragBuilder;
            if (table === 'utility_signals') return signalInsertBuilder;
            return createQueryBuilder({ data: [], error: null });
        });
        mockSupabase.rpc.mockResolvedValue({ data: null, error: null });

        const req = {
            params: { id: 'rag-pub' },
            user: { id: 'user-42' },
            body: { messageId: 'msg-99', helpful: true },
        };
        const res1 = { status: jest.fn().mockReturnThis(), json: jest.fn() };
        const next1 = jest.fn();

        // 1er voto -> 200 OK
        await FeedbackController.create(req, res1, next1);
        expect(next1).not.toHaveBeenCalled();
        expect(res1.status).toHaveBeenCalledWith(200);
        expect(mockSupabase.rpc).toHaveBeenCalledWith('accumulate_ledger_evidence', {
            p_rag_id: 'rag-pub',
            p_item_id: 'msg-99',
            p_item_type: 'chunk',
            p_polarity: 'positive',
            p_weight: 0.85,
            p_user_id: 'user-42',
        });

        // 2º voto duplicado del mismo usuario sobre el mismo mensaje -> 409 Conflict
        const res2 = { status: jest.fn().mockReturnThis(), json: jest.fn() };
        const next2 = jest.fn();
        await FeedbackController.create(req, res2, next2);

        expect(res2.status).not.toHaveBeenCalled();
        expect(next2).toHaveBeenCalledWith(expect.objectContaining({
            statusCode: 409,
            code: 'DUPLICATE_FEEDBACK',
        }));
    });

    test('Postgres 23505 (uq_utility_signals_user_feedback) se traduce a 409 Conflict incluso con Redis frío', async () => {
        const ragBuilder = createQueryBuilder({
            data: { id: 'rag-pub', visibility: 'public', creator_id: 'owner-1' },
            error: null,
        });
        const uniqueViolationBuilder = createQueryBuilder({
            data: null,
            error: {
                code: '23505',
                message: 'duplicate key value violates unique constraint "uq_utility_signals_user_feedback"',
            },
        });

        mockSupabase.from.mockImplementation((table) => {
            if (table === 'rag_nodes') return ragBuilder;
            if (table === 'utility_signals') return uniqueViolationBuilder;
            return createQueryBuilder({ data: [], error: null });
        });

        const req = {
            params: { id: 'rag-pub' },
            user: { id: 'user-cold' },
            body: { messageId: 'msg-dup-db', helpful: false },
        };
        const res = { status: jest.fn().mockReturnThis(), json: jest.fn() };
        const next = jest.fn();

        await FeedbackController.create(req, res, next);

        expect(res.status).not.toHaveBeenCalled();
        expect(next).toHaveBeenCalledWith(expect.objectContaining({
            statusCode: 409,
            code: 'DUPLICATE_FEEDBACK',
        }));
        expect(mockSupabase.rpc).not.toHaveBeenCalled();
    });

    test('RagVisibilityGuard rechaza feedback sobre RAG privado ajeno con 403', async () => {
        const guard = new RagVisibilityGuard({
            getRagNodeVisibility: jest.fn().mockResolvedValue({
                id: 'rag-private',
                visibility: 'private',
                creator_id: 'owner-real',
            }),
        });

        await expect(guard.validate({ ragId: 'rag-private', userId: 'intruder' }))
            .rejects.toMatchObject({ statusCode: 403, code: 'RAG_ACCESS_DENIED' });

        // El propietario sí puede enviar feedback a su propio RAG privado
        await expect(guard.validate({ ragId: 'rag-private', userId: 'owner-real' }))
            .resolves.toEqual({ allowed: true });
    });

    test('UtilityEvidenceBridge reenvía la señal a UtilityLedgerService.accumulateEvidence', async () => {
        const spy = jest.spyOn(UtilityLedgerService, 'accumulateEvidence').mockResolvedValueOnce({ ok: true });
        const bridge = new UtilityEvidenceBridge({ utilityLedgerService: UtilityLedgerService });

        const result = await bridge.onUtilityFeedbackAccepted({
            rag_id: 'rag-10',
            item_type: 'chunk',
            item_id: 'chunk-abc',
            polarity: 'negative',
            weight: 0.85,
            user_id: 'user-7',
        });

        expect(result).toEqual({ ok: true });
        expect(spy).toHaveBeenCalledWith('rag-10', 'chunk', 'chunk-abc', 'negative', 0.85, 'user-7');
        spy.mockRestore();
    });

    test('FeedbackDeduplicationGuard.isUniqueViolation detecta código 23505 y mensaje uq_utility_signals_user_feedback', () => {
        expect(FeedbackDeduplicationGuard.isUniqueViolation({ code: '23505' })).toBe(true);
        expect(FeedbackDeduplicationGuard.isUniqueViolation(new Error('uq_utility_signals_user_feedback'))).toBe(true);
        expect(FeedbackDeduplicationGuard.isUniqueViolation(new Error('other error'))).toBe(false);
    });
});

describe('CU16 — DocFeedbackRepository, DocFeedbackService & DocController (RPC SQL + RedisCache)', () => {
    test('DocFeedbackService.getPageStats usa RPC get_docs_feedback_stats (>1,000 filas) y cachea en RedisCache', async () => {
        mockSupabase.rpc.mockResolvedValueOnce({
            data: [{ page_path: '/docs/rag-guide', total: 2400, positive: 2150, negative: 250 }],
            error: null,
        });

        // 1ª lectura -> Cache Miss -> invoca RPC SQL
        const stats1 = await DocFeedbackService.getPageStats('/docs/rag-guide');
        expect(stats1).toEqual({ total: 2400, positive: 2150, negative: 250 });
        expect(mockSupabase.rpc).toHaveBeenCalledTimes(1);
        expect(mockSupabase.rpc).toHaveBeenCalledWith('get_docs_feedback_stats', {
            p_page_path: '/docs/rag-guide',
        });

        // 2ª lectura -> Cache Hit en RedisCache (0 llamadas adicionales a RPC)
        const stats2 = await DocFeedbackService.getPageStats('/docs/rag-guide');
        expect(stats2).toEqual({ total: 2400, positive: 2150, negative: 250 });
        expect(mockSupabase.rpc).toHaveBeenCalledTimes(1);
    });

    test('DocFeedbackService.submitFeedback inserta en docs_feedback, invalida caché y refresca vía RPC', async () => {
        // Sembrar caché previa obsoleta
        await redisCache.setEx('docs:stats:/docs/intro', 300, { total: 10, positive: 9, negative: 1 });
        await redisCache.setEx('docs:stats:__all__', 300, { '/docs/intro': { total: 10, positive: 9, negative: 1 } });

        const insertBuilder = createQueryBuilder({ data: { id: 'df-1' }, error: null });
        mockSupabase.from.mockReturnValueOnce(insertBuilder);
        mockSupabase.rpc.mockResolvedValueOnce({
            data: [{ page_path: '/docs/intro', total: 11, positive: 10, negative: 1 }],
            error: null,
        });

        const res = await DocFeedbackService.submitFeedback('/docs/intro', 'user-1', true);

        expect(res).toEqual({
            submitted: true,
            stats: { total: 11, positive: 10, negative: 1 },
        });
        expect(insertBuilder.insert).toHaveBeenCalledWith([
            { page_path: '/docs/intro', user_id: 'user-1', rating: true },
        ]);
        expect(mockSupabase.rpc).toHaveBeenCalledWith('get_docs_feedback_stats', {
            p_page_path: '/docs/intro',
        });
        // El caché de all-stats fue invalidado y el de /docs/intro quedó actualizado
        expect(await redisCache.get('docs:stats:__all__')).toBeNull();
        expect(await redisCache.get('docs:stats:/docs/intro')).toEqual({ total: 11, positive: 10, negative: 1 });
    });

    test('DocFeedbackRepository.getAllStats usa RPC get_docs_feedback_stats con p_page_path: null', async () => {
        mockSupabase.rpc.mockResolvedValueOnce({
            data: [
                { page_path: '/docs/a', total: 1500, positive: 1400, negative: 100 },
                { page_path: '/docs/b', total: 300, positive: 250, negative: 50 },
            ],
            error: null,
        });

        const all = await DocFeedbackRepository.getAllStats();

        expect(mockSupabase.rpc).toHaveBeenCalledWith('get_docs_feedback_stats', {
            p_page_path: null,
        });
        expect(all).toEqual({
            '/docs/a': { total: 1500, positive: 1400, negative: 100 },
            '/docs/b': { total: 300, positive: 250, negative: 50 },
        });
    });

    test('DocController delega en control_GestionarFeedbackYDocs y aplica anti-spam en submitFeedback', async () => {
        const insertBuilder = createQueryBuilder({ data: { id: 'df-2' }, error: null });
        mockSupabase.from.mockReturnValue(insertBuilder);
        mockSupabase.rpc.mockResolvedValue({
            data: [{ page_path: '/docs/api', total: 1, positive: 1, negative: 0 }],
            error: null,
        });

        const req = { body: { pagePath: '/docs/api', rating: true }, user: { id: 'doc-user-1' } };
        const res1 = { status: jest.fn().mockReturnThis(), json: jest.fn() };
        const next1 = jest.fn();

        await DocController.submitFeedback(req, res1, next1);
        expect(next1).not.toHaveBeenCalled();
        expect(res1.status).toHaveBeenCalledWith(200);

        // 2º voto inmediato sobre la misma página -> 429 anti-spam
        const res2 = { status: jest.fn().mockReturnThis(), json: jest.fn() };
        const next2 = jest.fn();
        await DocController.submitFeedback(req, res2, next2);
        expect(next2).toHaveBeenCalledWith(expect.objectContaining({ statusCode: 429 }));

        // ControlGestionarFeedbackYDocs también instanciable con DI
        const customFacade = new ControlGestionarFeedbackYDocs();
        expect(typeof customFacade.obtenerEstadisticasDocs).toBe('function');
    });
});
