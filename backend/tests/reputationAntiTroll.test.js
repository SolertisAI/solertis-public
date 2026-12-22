'use strict';

/**
 * P3.1 — reputación anti-troleo (§3.6#2).
 * Verifica el factor de confianza por usuario, la ponderación de negativos en
 * `aggregateByItem`, el recálculo del quórum con conteos efectivos y que la
 * tabla de decisión use los conteos efectivos (negativos de baja confianza
 * pierden poder; positivos siempre a peso 1.0).
 */

jest.mock('../lib/supabase', () => ({ from: jest.fn(), rpc: jest.fn() }));

const supabase = require('../lib/supabase');
const SignalRepository = require('../repositories/SignalRepository');
const UtilityLedgerRepository = require('../repositories/UtilityLedgerRepository');
const UtilityLedgerService = require('../services/UtilityLedgerService');
const { wilsonLowerBound } = require('../lib/wilson');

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

describe('P3.1 — factor de confianza por usuario', () => {
    test('usuario nuevo (0-1 señales) pesa menos que uno establecido (≥5)', () => {
        expect(SignalRepository.userConfidenceFactor(0)).toBeCloseTo(0.5);
        expect(SignalRepository.userConfidenceFactor(1)).toBeCloseTo(0.6);
        expect(SignalRepository.userConfidenceFactor(5)).toBeCloseTo(1.0);
        expect(SignalRepository.userConfidenceFactor(100)).toBeCloseTo(1.0); // tope
    });
});

describe('P3.1 — aggregateByItem ponderado (§3.6#2)', () => {
    test('negativos de baja confianza pierden poder; positivos siempre 1.0', async () => {
        supabase.from.mockReturnValue(chain([
            { item_id: 'a', item_type: 'chunk', polarity: 'negative', weight: 1, user_id: 'u_new' },
            { item_id: 'a', item_type: 'chunk', polarity: 'negative', weight: 1, user_id: 'u_estab' },
            { item_id: 'c', item_type: 'chunk', polarity: 'positive', weight: 1, user_id: 'u_estab' },
            { item_id: 'd', item_type: 'chunk', polarity: 'positive', weight: 1, user_id: 'u_estab' },
            { item_id: 'e', item_type: 'chunk', polarity: 'positive', weight: 1, user_id: 'u_estab' },
            { item_id: 'f', item_type: 'chunk', polarity: 'positive', weight: 1, user_id: 'u_estab' },
        ]));

        const aggs = await SignalRepository.aggregateByItem('rag1');
        const itemA = aggs.find((a) => a.item_id === 'a');

        expect(itemA.neg_users).toBe(2);
        // u_new (1 señal → 0.6) + u_estab (5 señales → 1.0) = 1.6
        expect(itemA.neg_effective).toBeCloseTo(1.6);
        expect(itemA.pos_users).toBe(0);
        expect(itemA.pos_effective).toBe(0);

        // Positivos de u_estab cuentan a peso 1.0 en cada ítem.
        const itemC = aggs.find((a) => a.item_id === 'c');
        expect(itemC.pos_users).toBe(1);
        expect(itemC.pos_effective).toBe(1);
    });
});

describe('P3.1 — recountQuorum con conteos efectivos', () => {
    test('escribe pos_effective/neg_effective y confianza desde efectivos', async () => {
        jest.spyOn(SignalRepository, 'aggregateByItem').mockResolvedValue([
            { rag_id: 'rag1', item_id: 'a', item_type: 'chunk', pos_users: 2, neg_users: 3, pos_effective: 2, neg_effective: 1.6 },
        ]);
        const upsertSpy = jest.spyOn(UtilityLedgerRepository, 'upsertEntry').mockResolvedValue({});

        const res = await UtilityLedgerService.recountQuorum('rag1');

        expect(res.items).toBe(1);
        expect(upsertSpy).toHaveBeenCalledWith(expect.objectContaining({
            item_id: 'a',
            pos_effective: 2,
            neg_effective: 1.6,
            confidence: wilsonLowerBound(2, 1.6),
        }));
    });
});

describe('P3.1 — tabla de decisión con conteos efectivos', () => {
    const config = { utilityQuorumK: 3 };

    test('un negativo de baja confianza (0.6) no corrobora poda', () => {
        const d = UtilityLedgerService.decideForEntry(
            { benchmark_state: 'untested', pos_effective: 0, neg_effective: 0.6 }, config, {}
        );
        expect(d.action).toBe('hold');
    });

    test('tres negativos efectivos corroboran poda', () => {
        const d = UtilityLedgerService.decideForEntry(
            { benchmark_state: 'untested', pos_effective: 0, neg_effective: 3 }, config, {}
        );
        expect(d.action).toBe('prune');
    });

    test('sin columnas efectivas degrada a conteos crudos (compat)', () => {
        const d = UtilityLedgerService.decideForEntry(
            { benchmark_state: 'untested', pos_users: 3, neg_users: 0 }, config, {}
        );
        expect(d.action).toBe('consolidate');
    });
});
