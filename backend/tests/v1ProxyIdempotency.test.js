'use strict';

/**
 * @file v1ProxyIdempotency.test.js
 * @description Tests unitarios de CU11 para V1ProxyController:
 *  - Propagación de `Idempotency-Key` / `X-Idempotency-Key` a EscrowRepository.createHold
 *  - Desestructuración del wrapper `{ already_processed, in_progress, hold, cached_response }`
 *    y paso del `hold.id` real a `settleHold` / `refundHold`
 *  - Respuesta 409 en `in_progress` y 200 con respuesta cacheada en `already_processed`
 *  - Registro best-effort en `api_key_usage_logs`
 */

jest.mock('../repositories/EscrowRepository', () => ({
  createHold: jest.fn(),
  settleHold: jest.fn(),
  refundHold: jest.fn(),
}));

jest.mock('../services/RagInferenceService', () => ({
  chat: jest.fn(),
}));

jest.mock('../services/BadgeService', () => ({
  resolveFeeBreakdown: jest.fn(async (grossCostCents) => ({
    consumerChargeCents: grossCostCents,
    platformFeeCents: Math.round(grossCostCents * 0.1),
    creatorEarningsCents: grossCostCents - Math.round(grossCostCents * 0.1),
  })),
}));

const mockInsert = jest.fn(async () => ({ data: null, error: null }));
jest.mock('../lib/supabase', () => ({
  from: jest.fn(() => ({
    insert: mockInsert,
  })),
}));

const EscrowRepository = require('../repositories/EscrowRepository');
const RagInferenceService = require('../services/RagInferenceService');
const supabase = require('../lib/supabase');
const V1ProxyController = require('../controllers/V1ProxyController');

function createMockRes() {
  const res = {
    statusCode: 200,
    body: null,
    status: jest.fn(function (code) {
      this.statusCode = code;
      return this;
    }),
    json: jest.fn(function (payload) {
      this.body = payload;
      return this;
    }),
  };
  return res;
}

function createBaseReq(overrides = {}) {
  return {
    apiKeyId: 'api-key-uuid-1',
    callerUserId: 'user-uuid-1',
    ragId: 'rag-uuid-12345678',
    ragSlug: 'mi-rag',
    ragCreatorId: 'creator-uuid-1',
    ragPricingModel: 'paid',
    pricePerCall: 1.5,
    estimatedMaxCost: '1.5000',
    providerCredentials: { providerName: 'openai', apiKey: 'sk-provider' },
    headers: {},
    body: {
      model: 'gpt-4o-mi-rag',
      messages: [{ role: 'user', content: 'Hola mundo' }],
      stream: false,
    },
    ...overrides,
  };
}

describe('V1ProxyController — CU11 idempotencia, hold.id y api_key_usage_logs', () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  it('propaga Idempotency-Key a createHold, usa hold.id en settleHold y registra api_key_usage_logs', async () => {
    EscrowRepository.createHold.mockResolvedValueOnce({
      success: true,
      already_processed: false,
      in_progress: false,
      hold: { id: 'hold-uuid-999', amount_cents: 150, status: 'held' },
    });
    RagInferenceService.chat.mockResolvedValueOnce({
      answer: 'Respuesta desde RAG',
      metrics: {
        context_tokens: 40,
        prompt_tokens: 60,
        completion_tokens: 25,
        tokens_used: 85,
      },
    });
    EscrowRepository.settleHold.mockResolvedValueOnce({ success: true });

    const req = createBaseReq({
      headers: { 'idempotency-key': 'idem-v1-001' },
    });
    const res = createMockRes();
    const next = jest.fn();

    await V1ProxyController.chatCompletions(req, res, next);

    expect(next).not.toHaveBeenCalled();
    expect(res.status).toHaveBeenCalledWith(200);

    // 5º parámetro = idempotencyKey
    expect(EscrowRepository.createHold).toHaveBeenCalledWith(
      'user-uuid-1',
      150,
      'rag-uuid-12345678',
      'Escrow CLI: gpt-4o-mi-rag',
      'idem-v1-001'
    );

    // Primer parámetro de settleHold debe ser el hold.id real (NO undefined ni el wrapper)
    expect(EscrowRepository.settleHold).toHaveBeenCalledTimes(1);
    expect(EscrowRepository.settleHold.mock.calls[0][0]).toBe('hold-uuid-999');
    expect(EscrowRepository.settleHold.mock.calls[0][1]).toBe('user-uuid-1');
    expect(EscrowRepository.settleHold.mock.calls[0][2]).toBe(150);
    expect(EscrowRepository.settleHold.mock.calls[0][3]).toBe('rag-uuid-12345678');

    // Best-effort insert en api_key_usage_logs
    expect(supabase.from).toHaveBeenCalledWith('api_key_usage_logs');
    expect(mockInsert).toHaveBeenCalledWith(
      expect.objectContaining({
        api_key_id: 'api-key-uuid-1',
        user_id: 'user-uuid-1',
        rag_id: 'rag-uuid-12345678',
        escrow_hold_id: 'hold-uuid-999',
        prompt_tokens: 60,
        completion_tokens: 25,
        total_tokens: 85,
        cost_cents: 150,
        status_code: 200,
        aborted: false,
      })
    );
  });

  it('devuelve 409 cuando createHold indica in_progress sin ejecutar inferencia ni settleHold', async () => {
    EscrowRepository.createHold.mockResolvedValueOnce({
      success: true,
      already_processed: false,
      in_progress: true,
      hold: { id: 'hold-in-flight-1', status: 'held' },
    });

    const req = createBaseReq({
      headers: { 'x-idempotency-key': 'idem-in-flight' },
    });
    const res = createMockRes();
    const next = jest.fn();

    await V1ProxyController.chatCompletions(req, res, next);

    expect(EscrowRepository.createHold).toHaveBeenCalledWith(
      'user-uuid-1',
      150,
      'rag-uuid-12345678',
      'Escrow CLI: gpt-4o-mi-rag',
      'idem-in-flight'
    );
    expect(res.status).toHaveBeenCalledWith(409);
    expect(res.body.error.hold_id).toBe('hold-in-flight-1');
    expect(RagInferenceService.chat).not.toHaveBeenCalled();
    expect(EscrowRepository.settleHold).not.toHaveBeenCalled();
  });

  it('devuelve 200 con cached_response cuando createHold indica already_processed', async () => {
    const cachedPayload = {
      id: 'chatcmpl-cached',
      object: 'chat.completion',
      choices: [{ index: 0, message: { role: 'assistant', content: 'Respuesta cacheada' }, finish_reason: 'stop' }],
    };

    EscrowRepository.createHold.mockResolvedValueOnce({
      success: true,
      already_processed: true,
      in_progress: false,
      hold: { id: 'hold-settled-1', status: 'settled', response_payload: cachedPayload },
      cached_response: cachedPayload,
    });

    const req = createBaseReq({
      headers: { 'idempotency-key': 'idem-done-1' },
    });
    const res = createMockRes();
    const next = jest.fn();

    await V1ProxyController.chatCompletions(req, res, next);

    expect(res.status).toHaveBeenCalledWith(200);
    expect(res.body).toEqual(cachedPayload);
    expect(RagInferenceService.chat).not.toHaveBeenCalled();
    expect(EscrowRepository.settleHold).not.toHaveBeenCalled();
  });

  it('invoca refundHold con hold.id real si falla la inferencia', async () => {
    EscrowRepository.createHold.mockResolvedValueOnce({
      success: true,
      already_processed: false,
      in_progress: false,
      hold: { id: 'hold-fail-777', amount_cents: 150, status: 'held' },
    });
    RagInferenceService.chat.mockRejectedValueOnce(new Error('LLM timeout'));
    EscrowRepository.refundHold.mockResolvedValueOnce({ success: true });

    const req = createBaseReq({
      headers: { 'idempotency-key': 'idem-fail-1' },
    });
    const res = createMockRes();
    const next = jest.fn();

    await V1ProxyController.chatCompletions(req, res, next);

    expect(EscrowRepository.refundHold).toHaveBeenCalledWith('hold-fail-777');
    expect(next).toHaveBeenCalledWith(expect.any(Error));
  });
});
