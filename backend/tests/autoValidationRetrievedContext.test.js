'use strict';

/**
 * P4.1 — E2 auto-validación + `retrieved_context`.
 * Verifica:
 *  - buildRetrievedContext: mapea lifecycle/benchmark_state desde el ledger.
 *  - autoValidateUntested: untested → confirmed/flagged vía juez (opt-in).
 *  - UtilityJudgeService.buildItemPrompt / judgeItemContent (E2 aislado).
 */

jest.mock('../lib/supabase', () => ({ from: jest.fn(), rpc: jest.fn() }));
jest.mock('../repositories/UtilityLedgerRepository', () => ({
    listByItems: jest.fn(),
    listUntested: jest.fn(),
    updateEntry: jest.fn(),
}));
jest.mock('../repositories/RagConfigRepository', () => ({
    findAdvanced: jest.fn(),
}));
jest.mock('../repositories/ObservationRepository', () => ({
    listRecent: jest.fn(),
}));

const UtilityLedgerRepository = require('../repositories/UtilityLedgerRepository');
const RagConfigRepository = require('../repositories/RagConfigRepository');
const ObservationRepository = require('../repositories/ObservationRepository');
const UtilityLedgerService = require('../services/UtilityLedgerService');
const UtilityJudgeService = require('../services/UtilityJudgeService');
const LLMHelper = require('../services/LLMHelper');

beforeEach(() => {
    jest.clearAllMocks();
});

describe('P4.1 — buildRetrievedContext', () => {
    test('mapea lifecycle y benchmark_state desde el ledger (falta → untested)', async () => {
        UtilityLedgerRepository.listByItems.mockResolvedValue([
            { item_id: 'a', ux_state: 'confirmed', benchmark_state: 'benchmark-useful' },
            { item_id: 'b', ux_state: 'flagged', benchmark_state: 'untested' },
        ]);

        const ctx = await UtilityLedgerService.buildRetrievedContext('rag1', [
            { id: 'a', text: 'contenido A' },
            { id: 'b', content: 'contenido B' },
            { id: 'c', text: 'sin entrada' },
        ]);

        expect(ctx).toEqual([
            { data_id: 'a', content: 'contenido A', lifecycle: 'confirmed', benchmark_state: 'benchmark-useful' },
            { data_id: 'b', content: 'contenido B', lifecycle: 'flagged', benchmark_state: 'untested' },
            { data_id: 'c', content: 'sin entrada', lifecycle: 'untested', benchmark_state: 'untested' },
        ]);
    });

    test('sin contextos devuelve []', async () => {
        expect(await UtilityLedgerService.buildRetrievedContext('rag1', [])).toEqual([]);
        expect(UtilityLedgerRepository.listByItems).not.toHaveBeenCalled();
    });
});

describe('P4.1 — autoValidateUntested', () => {
    test('useful→confirmed, not_useful→flagged, ambiguous→sin cambios', async () => {
        RagConfigRepository.findAdvanced.mockResolvedValue({});
        UtilityLedgerRepository.listUntested.mockResolvedValue([
            { id: 'e1', item_id: 'a' },
            { id: 'e2', item_id: 'b' },
            { id: 'e3', item_id: 'c' },
        ]);
        jest.spyOn(UtilityJudgeService, 'judgeItemContent')
            .mockResolvedValueOnce('useful')
            .mockResolvedValueOnce('not_useful')
            .mockResolvedValueOnce('ambiguous');
        const getItemContent = jest.fn().mockResolvedValue('contenido');

        const res = await UtilityLedgerService.autoValidateUntested('rag1', { getItemContent });

        expect(res).toEqual({ validated: 2, confirmed: 1, flagged: 1 });
        expect(UtilityLedgerRepository.updateEntry).toHaveBeenCalledWith('e1', expect.objectContaining({ ux_state: 'confirmed' }));
        expect(UtilityLedgerRepository.updateEntry).toHaveBeenCalledWith('e2', expect.objectContaining({ ux_state: 'flagged' }));
        expect(UtilityLedgerRepository.updateEntry).not.toHaveBeenCalledWith('e3', expect.anything());
    });

    test('gate: utilityJudgeEnabled=false no procesa nada', async () => {
        RagConfigRepository.findAdvanced.mockResolvedValue({ utilityJudgeEnabled: false });
        const res = await UtilityLedgerService.autoValidateUntested('rag1');
        expect(res).toEqual({ validated: 0, confirmed: 0, flagged: 0 });
        expect(UtilityLedgerRepository.listUntested).not.toHaveBeenCalled();
    });

    test('fuente de contenido por defecto lee listRecent una sola vez (R2)', async () => {
        RagConfigRepository.findAdvanced.mockResolvedValue({});
        UtilityLedgerRepository.listUntested.mockResolvedValue([
            { id: 'e1', item_id: 'a' },
            { id: 'e2', item_id: 'b' },
        ]);
        ObservationRepository.listRecent.mockResolvedValue([
            { payload: { contexts: [{ id: 'a', text: 'contenido A' }, { id: 'b', text: 'contenido B' }] } },
        ]);
        jest.spyOn(UtilityJudgeService, 'judgeItemContent')
            .mockResolvedValueOnce('useful')
            .mockResolvedValueOnce('not_useful');

        const res = await UtilityLedgerService.autoValidateUntested('rag1');

        expect(ObservationRepository.listRecent).toHaveBeenCalledTimes(1);
        expect(res).toEqual({ validated: 2, confirmed: 1, flagged: 1 });
        expect(UtilityLedgerRepository.updateEntry).toHaveBeenCalledWith('e1', expect.objectContaining({ ux_state: 'confirmed' }));
        expect(UtilityLedgerRepository.updateEntry).toHaveBeenCalledWith('e2', expect.objectContaining({ ux_state: 'flagged' }));
    });
});

describe('P4.1 — juez de ítem aislado (E2)', () => {
    test('buildItemPrompt rechaza contenido vacío y construye prompt', () => {
        expect(UtilityJudgeService.buildItemPrompt('')).toBeNull();
        const p = UtilityJudgeService.buildItemPrompt('un dato a validar');
        expect(p.system).toContain('verdict');
        expect(p.user).toContain('un dato a validar');
    });

    test('judgeItemContent mapea el veredicto del LLM', async () => {
        const spy = jest.spyOn(LLMHelper, 'deepseekJson').mockResolvedValue({ verdict: 'useful' });
        const v = await UtilityJudgeService.judgeItemContent('contenido', { judgeModel: { model: 'm', provider: 'deepseek' } });
        expect(v).toBe('useful');
        spy.mockRestore();
    });

    test('judgeItemContent sin juez configurado devuelve null', async () => {
        expect(await UtilityJudgeService.judgeItemContent('contenido', {})).toBeNull();
    });
});
