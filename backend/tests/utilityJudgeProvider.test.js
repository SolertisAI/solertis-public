'use strict';

/**
 * P0.2 — Juez multi-provider (M5b).
 *
 * Verifica que `LLMHelper.deepseekJson` rutea por `provider`:
 *   - deepseek / openai / openai-compat → modo JSON nativo (`responseFormat: 'json'`) sin alterar el system.
 *   - claude / gemini → sin `responseFormat` y con instrucción de JSON estricto añadida al system.
 * Y que `UtilityJudgeService.judgeObservation` propaga el provider resuelto.
 */

jest.mock('../lib/supabase', () => ({
    from: jest.fn(),
    rpc: jest.fn(),
}));

jest.mock('../services/llm/deepseek', () => {
    const actual = jest.requireActual('../services/llm/deepseek');
    return {
        ...actual,
        deepseekChat: jest.fn(async () =>
            '```json\n{"verdicts":[{"item_id":"1","verdict":"useful"}]}\n```'
        ),
    };
});

const LLMHelper = require('../services/LLMHelper');
const deepseek = require('../services/llm/deepseek');
const UtilityJudgeService = require('../services/UtilityJudgeService');

const SYSTEM = 'Eres un juez de utilidad RAG. Devuelve JSON estricto.';
const USER = 'Pregunta del usuario.';
const EXPECTED = { verdicts: [{ item_id: '1', verdict: 'useful' }] };

function lastCallArgs() {
    expect(deepseek.deepseekChat).toHaveBeenCalledTimes(1);
    const [systemArg, , optsArg] = deepseek.deepseekChat.mock.calls[0];
    return { systemArg, optsArg };
}

beforeEach(() => {
    jest.clearAllMocks();
});

describe('P0.2 — deepseekJson multi-provider', () => {
    test.each(['deepseek', 'openai', 'openai-compat'])(
        'provider %s usa modo JSON nativo y no altera el system prompt',
        async (provider) => {
            const result = await LLMHelper.deepseekJson(SYSTEM, USER, { provider });
            expect(result).toEqual(EXPECTED);

            const { systemArg, optsArg } = lastCallArgs();
            expect(systemArg).toBe(SYSTEM);
            expect(optsArg.responseFormat).toBe('json');
        }
    );

    test.each(['claude', 'gemini'])(
        'provider %s omite responseFormat y refuerza JSON estricto en el system',
        async (provider) => {
            const result = await LLMHelper.deepseekJson(SYSTEM, USER, { provider });
            expect(result).toEqual(EXPECTED);

            const { systemArg, optsArg } = lastCallArgs();
            expect(optsArg.responseFormat).toBeUndefined();
            expect(systemArg).toContain(SYSTEM);
            expect(systemArg).toContain('IMPORTANTE');
        }
    );

    test('por defecto (sin provider) usa deepseek con responseFormat json', async () => {
        const result = await LLMHelper.deepseekJson(SYSTEM, USER);
        expect(result).toEqual(EXPECTED);
        expect(lastCallArgs().optsArg.responseFormat).toBe('json');
    });
});

describe('P0.2 — UtilityJudgeService propaga el provider', () => {
    test('resolveJudgeModel devuelve provider explícito y default', () => {
        expect(UtilityJudgeService.resolveJudgeModel({ judgeModel: { model: 'm', provider: 'claude' } }).provider).toBe('claude');
        expect(UtilityJudgeService.resolveJudgeModel({ judgeModel: { model: 'm' } }).provider).toBe('deepseek');
        expect(UtilityJudgeService.resolveJudgeModel({})).toBeNull();
    });

    test('judgeObservation pasa provider y model resueltos al LLM', async () => {
        const spy = jest.spyOn(LLMHelper, 'deepseekJson').mockResolvedValue({ verdicts: [] });
        const advanced = { judgeModel: { model: 'claude-3-5-sonnet', provider: 'claude' } };
        const observation = { payload: { contexts: [{ id: 'a', text: 'x' }], answer: 'y', message: 'z' } };

        const verdicts = await UtilityJudgeService.judgeObservation(observation, advanced);

        expect(verdicts).toEqual([]);
        expect(spy).toHaveBeenCalledTimes(1);
        const callOpts = spy.mock.calls[0][2];
        expect(callOpts.provider).toBe('claude');
        expect(callOpts.model).toBe('claude-3-5-sonnet');
        spy.mockRestore();
    });
});
