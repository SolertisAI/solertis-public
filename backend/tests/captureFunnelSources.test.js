'use strict';

/**
 * P1.2 — F3/F4 fuentes de captura (A3).
 * Verifica que `_collectCandidates` recolecta además de F1 (mcp_usage_log):
 *   - F3: mensaje no trivial del usuario desde observation_records.payload.
 *   - F4: afirmación del asistente no sustentada por los contextos.
 */

jest.mock('../lib/supabase', () => ({ from: jest.fn() }));

const supabase = require('../lib/supabase');
const CaptureFunnelService = require('../services/CaptureFunnelService');

/** Query builder thenable que resuelve `{ data }`. */
function chain(data) {
    const b = {
        select: jest.fn(), eq: jest.fn(), gte: jest.fn(), limit: jest.fn(),
        not: jest.fn(), order: jest.fn(), in: jest.fn(), maybeSingle: jest.fn(),
    };
    for (const k of Object.keys(b)) b[k].mockReturnValue(b);
    b.then = (resolve) => resolve({ data, error: null });
    return b;
}

beforeEach(() => {
    jest.clearAllMocks();
});

describe('P1.2 — _collectCandidates (F1 + F3 + F4)', () => {
    test('F3: un mensaje no trivial del usuario genera candidato source=user', async () => {
        supabase.from.mockImplementation((table) => {
            if (table === 'mcp_usage_log') return chain([]);
            if (table === 'observation_records') {
                return chain([
                    { id: 'o1', session_id: 's1', user_id: 'u1', payload: { message: 'El sistema debe soportar autenticación por hardware keys' } },
                ]);
            }
            return chain([]);
        });

        const candidates = await CaptureFunnelService._collectCandidates('rag1', {});
        const userCandidates = candidates.filter((c) => c.provenance.source === 'user');
        expect(userCandidates).toHaveLength(1);
        expect(userCandidates[0].content).toBe('El sistema debe soportar autenticación por hardware keys');
        expect(userCandidates[0].provenance.origin_user_id).toBe('u1');
    });

    test('F4: respuesta sin solapamiento con los contextos genera candidato source=assistant_claim', async () => {
        supabase.from.mockImplementation((table) => {
            if (table === 'mcp_usage_log') return chain([]);
            if (table === 'observation_records') {
                return chain([
                    {
                        id: 'o2', session_id: 's2', user_id: 'u2',
                        payload: {
                            answer: 'La empresa fue fundada en el año 1998 por John Doe en Barcelona',
                            contexts: [{ id: 'a', text: 'El grafo contiene datos de productos' }],
                        },
                    },
                ]);
            }
            return chain([]);
        });

        const candidates = await CaptureFunnelService._collectCandidates('rag1', {});
        const claimCandidates = candidates.filter((c) => c.provenance.source === 'assistant_claim');
        expect(claimCandidates).toHaveLength(1);
        expect(claimCandidates[0].content).toContain('1998');
    });

    test('F4: respuesta sustentada por un contexto NO genera candidato', async () => {
        supabase.from.mockImplementation((table) => {
            if (table === 'mcp_usage_log') return chain([]);
            if (table === 'observation_records') {
                return chain([
                    {
                        id: 'o3', session_id: 's3', user_id: 'u3',
                        payload: {
                            answer: 'El producto A cuesta 100 euros',
                            contexts: [{ id: 'a', text: 'El producto A cuesta 100 euros' }],
                        },
                    },
                ]);
            }
            return chain([]);
        });

        const candidates = await CaptureFunnelService._collectCandidates('rag1', {});
        expect(candidates.filter((c) => c.provenance.source === 'assistant_claim')).toHaveLength(0);
    });

    test('F1: mcp_usage_log sigue generando candidatos source=tool', async () => {
        supabase.from.mockImplementation((table) => {
            if (table === 'mcp_usage_log') return chain([{ id: 'm1', caller_user_id: 'u4', output_json: { a: 1 } }]);
            if (table === 'observation_records') return chain([]);
            return chain([]);
        });

        const candidates = await CaptureFunnelService._collectCandidates('rag1', {});
        expect(candidates).toHaveLength(1);
        expect(candidates[0].provenance.source).toBe('tool');
    });
});
