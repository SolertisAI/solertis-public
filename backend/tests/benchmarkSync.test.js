'use strict';

/**
 * P5.3 — A7 benchmark sync (RAGAS).
 * Verifica que `syncBenchmarkState` mapea resultados RAGAS a
 * benchmark-useful (protección) y benchmark-rejected (con ≥2 casos de baja
 * precisión), sin tocar nodos sin corroboración.
 */

jest.mock('../lib/supabase', () => ({ from: jest.fn(), rpc: jest.fn() }));
jest.mock('../repositories/EvaluationRepository', () => ({
    findResultsByRag: jest.fn(),
    findResultDetail: jest.fn(),
}));
jest.mock('../repositories/UtilityLedgerRepository', () => ({
    listByRag: jest.fn(),
    updateEntry: jest.fn(),
}));

const EvaluationRepository = require('../repositories/EvaluationRepository');
const UtilityLedgerRepository = require('../repositories/UtilityLedgerRepository');
const UtilityLedgerService = require('../services/UtilityLedgerService');

beforeEach(() => {
    jest.clearAllMocks();
});

describe('P5.3 — syncBenchmarkState (A7)', () => {
    test('útil gana; rechazado exige ≥2 casos de baja precisión', async () => {
        EvaluationRepository.findResultsByRag.mockResolvedValue([{ id: 'r1' }]);
        EvaluationRepository.findResultDetail.mockResolvedValue({
            details: [
                { contextPrecision: 0.9, nodesRetrieved: ['n1', 'n2'] },
                { contextPrecision: 0.1, nodesRetrieved: ['n3'] },
                { contextPrecision: 0.1, nodesRetrieved: ['n3'] },
            ],
        });
        UtilityLedgerRepository.listByRag.mockResolvedValue([
            { id: 'e1', item_id: 'n1', benchmark_state: 'untested' },
            { id: 'e2', item_id: 'n2', benchmark_state: 'untested' },
            { id: 'e3', item_id: 'n3', benchmark_state: 'untested' },
        ]);

        const res = await UtilityLedgerService.syncBenchmarkState('rag1');

        expect(res.synced).toBe(3);
        expect(UtilityLedgerRepository.updateEntry).toHaveBeenCalledWith('e1', expect.objectContaining({ benchmark_state: 'benchmark-useful' }));
        expect(UtilityLedgerRepository.updateEntry).toHaveBeenCalledWith('e2', expect.objectContaining({ benchmark_state: 'benchmark-useful' }));
        expect(UtilityLedgerRepository.updateEntry).toHaveBeenCalledWith('e3', expect.objectContaining({ benchmark_state: 'benchmark-rejected' }));
    });

    test('un solo caso de baja precisión NO rechaza (sin corroboración)', async () => {
        EvaluationRepository.findResultsByRag.mockResolvedValue([{ id: 'r1' }]);
        EvaluationRepository.findResultDetail.mockResolvedValue({
            details: [{ contextPrecision: 0.1, nodesRetrieved: ['n3'] }],
        });
        UtilityLedgerRepository.listByRag.mockResolvedValue([
            { id: 'e3', item_id: 'n3', benchmark_state: 'untested' },
        ]);

        const res = await UtilityLedgerService.syncBenchmarkState('rag1');

        expect(res.synced).toBe(0);
        expect(UtilityLedgerRepository.updateEntry).not.toHaveBeenCalled();
    });

    test('sin resultados RAGAS no toca nada', async () => {
        EvaluationRepository.findResultsByRag.mockResolvedValue([]);
        const res = await UtilityLedgerService.syncBenchmarkState('rag1');
        expect(res).toEqual({ results: 0, synced: 0 });
        expect(UtilityLedgerRepository.updateEntry).not.toHaveBeenCalled();
    });
});
