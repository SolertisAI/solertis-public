'use strict';

/**
 * P5.2 — Votos MCP + marketplace (M3/M4).
 * Verifica que `summaryFor` expone `total_uses = total_calls` (invocaciones reales,
 * no votantes) y que `isNonOperational` ignora `rejected` (decisión de plataforma).
 */

jest.mock('../lib/supabase', () => ({ from: jest.fn(), rpc: jest.fn() }));
jest.mock('../repositories/McpVoteRepository', () => ({
    aggregateByMcp: jest.fn(),
    getRecentUsage: jest.fn(),
    aggregateBatch: jest.fn(),
}));

const supabase = require('../lib/supabase');
const McpVoteRepository = require('../repositories/McpVoteRepository');
const McpVoteService = require('../services/McpVoteService');

beforeEach(() => {
    jest.clearAllMocks();
});

describe('P5.2 — summaryFor (total_uses + non_operational)', () => {
    test('total_uses = conteo real de mcp_usage_log (no votantes)', async () => {
        McpVoteRepository.aggregateByMcp.mockResolvedValue({ likes: 3, dislikes: 1 });
        McpVoteRepository.getRecentUsage.mockResolvedValue([{ status: 'success' }]);

        // _totalCalls: cuenta filas de mcp_usage_log (select head:true + count)
        const builder = { select: jest.fn(), eq: jest.fn() };
        const thenable = { then: (resolve) => resolve({ count: 42, error: null }) };
        builder.select.mockReturnValue(builder);
        builder.eq.mockReturnValue(thenable);
        supabase.from.mockReturnValue(builder);

        const s = await McpVoteService.summaryFor('mcp1');

        expect(s.total_uses).toBe(42);
        expect(s.likes).toBe(3);
        expect(s.dislikes).toBe(1);
        expect(s.non_operational).toBe(false);
    });

    test('non_operational: 100% no-success → true', async () => {
        McpVoteRepository.getRecentUsage.mockResolvedValue([
            { status: 'error' }, { status: 'timeout' },
        ]);
        expect(await McpVoteService.isNonOperational('mcp1')).toBe(true);
    });

    test('non_operational: rejected no cuenta como fallo (M3)', async () => {
        McpVoteRepository.getRecentUsage.mockResolvedValue([
            { status: 'rejected' }, { status: 'rejected' },
        ]);
        expect(await McpVoteService.isNonOperational('mcp1')).toBe(false);
    });
});
