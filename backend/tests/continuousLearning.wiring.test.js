'use strict';

/**
 * Tests de cableado (integración con mocks) del Módulo de Adquisición de
 * Aprendizaje Continuo — verificación de las correcciones del informe 06.
 *
 * Cubre (con repos/supabase mockeados, sin BD):
 *  - C2: la histéresis de votos MCP voltea tras ventanas consecutivas (persistencia de ventana).
 *  - C3: recompensas E3 solo pagan con validación independiente y vía RPC.
 *  - A1: veredicto `ambiguous` del juez no produce señal positiva.
 */

jest.mock('../lib/supabase', () => ({
    from: jest.fn(),
    rpc: jest.fn(),
}));
jest.mock('../repositories/McpVoteRepository', () => ({
    getVote: jest.fn(),
    listByNodeAndUsers: jest.fn(),
    upsertVote: jest.fn(),
    aggregateByMcp: jest.fn(),
    aggregateBatch: jest.fn(),
    getRecentUsage: jest.fn(),
    listByUser: jest.fn(),
}));
jest.mock('../repositories/RagConfigRepository', () => ({
    findAdvanced: jest.fn(),
}));

const supabase = require('../lib/supabase');
const McpVoteRepository = require('../repositories/McpVoteRepository');
const RagConfigRepository = require('../repositories/RagConfigRepository');
const McpVoteService = require('../services/McpVoteService');
const ExpansionRewardsService = require('../services/ExpansionRewardsService');
const UtilityJudgeService = require('../services/UtilityJudgeService');

/** Query builder thenable que resuelve `{ data }`. */
function chain(data) {
    const b = {
        select: jest.fn(), eq: jest.fn(), gte: jest.fn(), limit: jest.fn(),
        not: jest.fn(), is: jest.fn(), update: jest.fn(), order: jest.fn(), in: jest.fn(), maybeSingle: jest.fn(),
    };
    for (const k of Object.keys(b)) b[k].mockReturnValue(b);
    b.then = (resolve) => resolve({ data, error: null });
    return b;
}

beforeEach(() => {
    jest.clearAllMocks();
});

describe('C2 — histéresis de votos MCP (recalculateForNode)', () => {
    afterEach(() => { jest.useRealTimers(); });

    function setupVote(userId) {
        const failUses = [
            { caller_user_id: userId, status: 'error', output_json: null },
            { caller_user_id: userId, status: 'timeout', output_json: null },
            { caller_user_id: userId, status: 'error', output_json: null },
        ];
        supabase.from.mockImplementation((table) => (table === 'mcp_usage_log' ? chain(failUses) : chain([])));

        let storedVote = { user_id: userId, mcp_node_id: 'm1', verdict: 'like', windows: {} };
        McpVoteRepository.listByNodeAndUsers.mockImplementation(async () => [storedVote]);
        McpVoteRepository.upsertVote.mockImplementation(async (vote) => {
            storedVote = { ...storedVote, ...vote };
            return storedVote;
        });
        return () => storedVote;
    }

    test('persiste la ventana disidente y voltea tras 2 ventanas consecutivas (días distintos)', async () => {
        jest.useFakeTimers();
        jest.setSystemTime(new Date('2026-01-01T00:00:00Z'));
        const getVote = setupVote('u1');

        // 1ª ventana disidente (día 1): NO voltea, pero persiste la ventana.
        await McpVoteService.recalculateForNode('m1');
        expect(getVote().verdict).toBe('like');
        const keys = Object.keys(getVote().windows || {});
        expect(keys).toHaveLength(1);
        expect(getVote().windows[keys[0]].verdict).toBe('dislike');

        // 2ª ventana disidente consecutiva (día 2): debe voltear a dislike.
        jest.setSystemTime(new Date('2026-01-02T00:00:00Z'));
        await McpVoteService.recalculateForNode('m1');
        expect(getVote().verdict).toBe('dislike');
    });

    test('re-ejecutar el mismo día NO cuenta dos veces la misma ventana', async () => {
        jest.useFakeTimers();
        jest.setSystemTime(new Date('2026-01-01T00:00:00Z'));
        const getVote = setupVote('u3');

        // Dos ejecuciones el mismo día con veredicto contrario: solo 1 ventana real.
        await McpVoteService.recalculateForNode('m1');
        await McpVoteService.recalculateForNode('m1');
        expect(getVote().verdict).toBe('like'); // no debe voltear (1 sola ventana)
        expect(Object.keys(getVote().windows || {})).toHaveLength(1);
    });

    test('una sola ventana contraria (sin historia) no voltea', async () => {
        const getVote = setupVote('u2');

        await McpVoteService.recalculateForNode('m1');
        expect(getVote().verdict).toBe('like'); // aún no voltea
    });
});

describe('C3 — recompensas E3', () => {
    test('_isIndependentValidation exige validación distinta del originador', () => {
        expect(ExpansionRewardsService._isIndependentValidation(
            { user_id: 'u1', provenance: { validated_by: 'u2' } }
        )).toBe(true);
        expect(ExpansionRewardsService._isIndependentValidation(
            { user_id: 'u1', provenance: { validated_by: 'u1' } }
        )).toBe(false);
        expect(ExpansionRewardsService._isIndependentValidation(
            { user_id: 'u1', provenance: {} }
        )).toBe(false);
    });

    test('payConfirmed invoca la RPC una vez por ítem confirmado con validación independiente', async () => {
        RagConfigRepository.findAdvanced.mockResolvedValue({ rewardPerConfirmedCents: 100 });

        const item = { id: 'p1', rag_id: 'rag1', user_id: 'u1', provenance: { validated_by: 'u2' } };
        supabase.from.mockImplementation((table) => {
            if (table === 'pending_knowledge_items') return chain([item]);
            return chain([]);
        });
        supabase.rpc.mockResolvedValue({ error: null });

        const res = await ExpansionRewardsService.payConfirmed('rag1');
        expect(res.paid).toBe(1);
        expect(supabase.rpc).toHaveBeenCalledTimes(1);
        expect(supabase.rpc).toHaveBeenCalledWith('atomic_expansion_reward', expect.objectContaining({
            p_user_id: 'u1',
            p_amount: 100,
            p_confirmation_id: 'p1',
        }));
    });

    test('payConfirmed NO paga sin validación independiente', async () => {
        RagConfigRepository.findAdvanced.mockResolvedValue({ rewardPerConfirmedCents: 100 });

        const item = { id: 'p1', rag_id: 'rag1', user_id: 'u1', provenance: {} };
        supabase.from.mockImplementation((table) => {
            if (table === 'pending_knowledge_items') return chain([item]);
            return chain([]);
        });

        const res = await ExpansionRewardsService.payConfirmed('rag1');
        expect(res.paid).toBe(0);
        expect(res.skipped).toBe(1);
        expect(supabase.rpc).not.toHaveBeenCalled();
    });

    test('payConfirmed lee columna SQL validated_by, filtra reward_paid_at IS NULL y sella reward_paid_at', async () => {
        RagConfigRepository.findAdvanced.mockResolvedValue({ rewardPerConfirmedCents: 150 });

        const items = [
            { id: 'p-sql-ok', rag_id: 'rag1', user_id: 'u1', validated_by: 'u2', reward_paid_at: null, provenance: {} },
            { id: 'p-sql-self', rag_id: 'rag1', user_id: 'u1', validated_by: 'u1', reward_paid_at: null, provenance: {} },
        ];
        const selectChain = chain(items);
        const updateChain = chain([]);
        let callIdx = 0;
        supabase.from.mockImplementation((table) => {
            if (table === 'pending_knowledge_items') {
                return callIdx++ === 0 ? selectChain : updateChain;
            }
            return chain([]);
        });
        supabase.rpc.mockResolvedValue({ error: null });

        const res = await ExpansionRewardsService.payConfirmed('rag1');
        expect(res.paid).toBe(1);
        expect(res.skipped).toBe(1);
        expect(selectChain.is).toHaveBeenCalledWith('reward_paid_at', null);
        expect(supabase.rpc).toHaveBeenCalledTimes(1);
        expect(supabase.rpc).toHaveBeenCalledWith('atomic_expansion_reward', expect.objectContaining({
            p_user_id: 'u1',
            p_amount: 150,
            p_confirmation_id: 'p-sql-ok',
        }));
        expect(updateChain.update).toHaveBeenCalledWith(expect.objectContaining({
            reward_paid_at: expect.any(String),
        }));
        expect(updateChain.eq).toHaveBeenCalledWith('id', 'p-sql-ok');
    });
});

describe('A1 — veredicto ambiguous del juez', () => {
    test('polarityForVerdict mapea useful/not_useful/ambiguous', () => {
        expect(UtilityJudgeService.polarityForVerdict('useful')).toBe('positive');
        expect(UtilityJudgeService.polarityForVerdict('not_useful')).toBe('negative');
        expect(UtilityJudgeService.polarityForVerdict('ambiguous')).toBeNull();
        expect(UtilityJudgeService.polarityForVerdict('anything_else')).toBeNull();
    });
});
