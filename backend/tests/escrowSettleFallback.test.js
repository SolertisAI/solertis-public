'use strict';

/**
 * @file escrowSettleFallback.test.js
 * @description Pruebas del fix de seguridad financiera del flujo de settle:
 *
 *   Fix C1 — EscrowRepository.settleHold fallback atómico-condicional:
 *     a)  Si la RPC atomic_settle_chat_escrow_with_fee responde success:true,
 *         NO se toca el fallback (ni UPDATE condicional ni refund manual).
 *     a2) Si la RPC responde success:false (409), el error se propaga y NO se
 *         cae al fallback manual.
 *     b)  Si la RPC falla (throw/red), el fallback hace un UPDATE condicional
 *         con .eq('status','held') + .eq('user_id') y reembolsa el sobrante
 *         (estimated - real) vía atomic_refund_credits.
 *     b3) Sin sobrante (estimated == real) → NO llama atomic_refund_credits.
 *     c)  Si el hold ya no está `held` (el UPDATE retorna null), lanza 409 y
 *         NO pisa el estado ajeno ni reembolsa.
 *
 *   Fix C2 — RagChatController: evitar doble reversión:
 *     d1) Si settleHold lanza error de settle (409), NO se llama refundHold
 *         (el settle pudo haberse ejecutado en Postgres).
 *     d2) Si la inferencia falla, SÍ se llama refundHold (comportamiento actual).
 *
 * El mock de ../lib/supabase es stateful (estilo tests/escrowUnits.test.js y
 * tests/mcpPayout.test.js): las RPCs mutan mockDb (users.credits en CENTAVOS,
 * escrow_holds, transactions) y el query builder simula filtros/update/select.
 */

process.env.NODE_ENV = 'test';
process.env.SUPABASE_URL = 'https://test.supabase.co';
process.env.SUPABASE_SERVICE_ROLE_KEY = 'test-key';

// ── Mock stateful de ../lib/supabase ──────────────────────────────────────────
const mockDb = {
    users: [
        { id: 'u-consumer', credits: 1000 }, // 1000 centavos = $10
        { id: 'u-creator', credits: 0 },
    ],
    escrow_holds: [],
    transactions: [],
};

// Registro de query builders creados (para inspeccionar filtros del UPDATE).
const mockBuilders = [];

const { supabase } = (() => {
    jest.mock('../lib/supabase', () => {
        class MockQueryBuilder {
            constructor(table) {
                this.table = table;
                this.filters = [];
                this.insertData = null;
                this.updateData = null;
                this.isSingle = false;
                mockBuilders.push(this);
            }

            select() { return this; }
            eq(field, value) { this.filters.push({ field, value }); return this; }
            single() { this.isSingle = true; return this; }
            insert(data) { this.insertData = data; return this; }
            update(data) { this.updateData = data; return this; }

            async then(resolve) {
                let result = { data: null, error: null };
                try {
                    mockDb[this.table] = mockDb[this.table] || [];
                    if (this.insertData) {
                        const item = {
                            id: `tx-${mockDb[this.table].length + 1}`,
                            created_at: new Date().toISOString(),
                            ...this.insertData,
                        };
                        mockDb[this.table].push(item);
                        result.data = this.isSingle ? item : [item];
                    } else if (this.updateData) {
                        // Simula UPDATE con filtros (PostgREST): solo las filas que
                        // cumplen TODOS los .eq() son modificadas. Con .select().single()
                        // retorna la fila actualizada o null si ninguna coincidió.
                        const updated = [];
                        mockDb[this.table].forEach(row => {
                            const match = this.filters.every(f => row[f.field] === f.value);
                            if (match) {
                                Object.assign(row, this.updateData);
                                updated.push(row);
                            }
                        });
                        result.data = this.isSingle ? (updated[0] || null) : updated;
                    } else {
                        let rows = [...mockDb[this.table]];
                        for (const f of this.filters) rows = rows.filter(r => r[f.field] === f.value);
                        result.data = this.isSingle ? (rows[0] || null) : rows;
                    }
                } catch (err) {
                    result = { data: null, error: err };
                }
                resolve(result);
                return result;
            }
        }

        return {
            from: jest.fn((table) => new MockQueryBuilder(table)),
            rpc: jest.fn(async (fnName, params) => {
                if (fnName === 'atomic_create_escrow_hold') {
                    const user = mockDb.users.find(u => u.id === params.p_user_id);
                    if (!user) return { data: { success: false, error: 'Usuario no encontrado' }, error: null };
                    if (Number(user.credits) < Number(params.p_amount)) {
                        return { data: { success: false, error: 'CRÉDITOS_INSUFICIENTES' }, error: null };
                    }
                    user.credits = Number(user.credits) - Number(params.p_amount);
                    const hold = {
                        id: `hold-${mockDb.escrow_holds.length + 1}`,
                        user_id: params.p_user_id,
                        amount: params.p_amount,       // centavos
                        amount_cents: params.p_amount, // centavos
                        status: 'held',
                        description: params.p_description,
                        idempotency_key: params.p_idempotency_key || null,
                        response_payload: null,
                        created_at: new Date().toISOString(),
                    };
                    mockDb.escrow_holds.push(hold);
                    return { data: { success: true, already_processed: false, hold }, error: null };
                }
                if (fnName === 'atomic_settle_chat_escrow_with_fee') {
                    // Comportamiento controlable por el test:
                    //  'throw'       → error de red (debe propagarse sin fallback)
                    //  'db_error'    → error genérico de BD (debe propagarse sin fallback)
                    //  'missing_rpc' → RPC ausente PGRST202 (solo test usa fallback)
                    //  'reject'      → RPC responde success:false (409)
                    //  'ok'          → liquidación atómica exitosa
                    if (mockDb.__settleRpc === 'throw') throw new Error('Red timeout simulada');
                    if (mockDb.__settleRpc === 'db_error') {
                        return { data: null, error: { code: '08006', message: 'connection failure' } };
                    }
                    if (mockDb.__settleRpc === 'missing_rpc') {
                        return { data: null, error: { code: mockDb.__missingRpcCode || 'PGRST202', message: 'Could not find the function' } };
                    }
                    if (mockDb.__settleRpc === 'reject') {
                        return { data: { success: false, error: 'Escrow not found or already settled' }, error: null };
                    }
                    const hold = mockDb.escrow_holds.find(h => h.id === params.p_escrow_id);
                    if (!hold || hold.status !== 'held') {
                        return { data: { success: false, error: 'Escrow not found or already settled' }, error: null };
                    }
                    const refundCents = Number(hold.amount_cents) - Number(params.p_real_cost_cents);
                    const consumer = mockDb.users.find(u => u.id === hold.user_id);
                    if (consumer && refundCents > 0) consumer.credits = Number(consumer.credits) + refundCents;
                    const creator = mockDb.users.find(u => u.id === 'u-creator');
                    if (creator) {
                        creator.credits = Number(creator.credits)
                            + (Number(params.p_real_cost_cents) - (Number(params.p_platform_fee_cents) || 0));
                    }
                    hold.status = 'settled';
                    hold.settled_at = new Date().toISOString();
                    if (params.p_response_payload) hold.response_payload = params.p_response_payload;
                    return { data: { success: true, refund_cents: refundCents }, error: null };
                }
                if (fnName === 'atomic_refund_credits') {
                    const user = mockDb.users.find(u => u.id === params.p_user_id);
                    if (user) user.credits = Number(user.credits) + Number(params.p_amount);
                    return { data: { success: true, refunded: params.p_amount }, error: null };
                }
                if (fnName === 'atomic_refund_escrow_hold') {
                    const hold = mockDb.escrow_holds.find(h => h.id === params.p_hold_id);
                    if (!hold) return { data: { success: false, error: 'Hold not found' }, error: null };
                    const user = mockDb.users.find(u => u.id === hold.user_id);
                    if (user) user.credits = Number(user.credits) + Number(hold.amount_cents);
                    hold.status = 'expired_refunded';
                    return { data: { success: true, refunded: hold.amount_cents }, error: null };
                }
                return { data: null, error: { message: `RPC ${fnName} not mocked` } };
            }),
            __mockDb: mockDb,
            __reset: () => {
                mockDb.users[0].credits = 1000;
                mockDb.users[1].credits = 0;
                mockDb.escrow_holds.length = 0;
                mockDb.transactions.length = 0;
                mockDb.__settleRpc = 'ok';
                mockDb.__missingRpcCode = 'PGRST202';
                mockBuilders.length = 0;
            },
        };
    });

    const supabase = require('../lib/supabase');
    return { supabase };
})();

// ── Mocks de módulos usados por RagChatController (solo para Fix C2) ──────────
jest.mock('../services/RagInferenceService', () => ({
    chat: jest.fn(),
}));
jest.mock('../repositories/ApiKeyRepository', () => ({
    findByApiKey: jest.fn(),
}));
jest.mock('../repositories/RagNodeRepository', () => ({
    findSummaryById: jest.fn(),
}));
jest.mock('../repositories/RagConfigRepository', () => ({
    findByRagId: jest.fn(),
}));

const EscrowRepository = require('../repositories/EscrowRepository');
const RagChatController = require('../controllers/RagChatController');
const RagInferenceService = require('../services/RagInferenceService');
const ApiKeyRepository = require('../repositories/ApiKeyRepository');
const RagNodeRepository = require('../repositories/RagNodeRepository');
const RagConfigRepository = require('../repositories/RagConfigRepository');

describe('EscrowRepository.settleHold — fallback atómico-condicional (Fix C1)', () => {
    beforeEach(() => {
        supabase.__reset();
        jest.clearAllMocks();
    });

    test('a) si la RPC settle responde success:true, NO toca el fallback (ni UPDATE condicional ni refund manual)', async () => {
        mockDb.__settleRpc = 'ok';
        const hold = await EscrowRepository.createHold('u-consumer', 200, 'rag-1', 'Escrow hold');
        expect(mockDb.users.find(u => u.id === 'u-consumer').credits).toBe(800);

        const result = await EscrowRepository.settleHold(
            hold.hold.id, 'u-consumer', 150, 'rag-1', 15, { answer: 'cacheada' }
        );

        expect(result.success).toBe(true);
        // No se ejecutó el fallback: ningún UPDATE sobre escrow_holds vía from()
        const escrowUpdates = mockBuilders.filter(b => b.table === 'escrow_holds' && b.updateData);
        expect(escrowUpdates).toHaveLength(0);
        // La RPC de liquidación fue llamada exactamente una vez
        expect(supabase.rpc).toHaveBeenCalledWith(
            'atomic_settle_chat_escrow_with_fee',
            expect.objectContaining({ p_escrow_id: hold.hold.id, p_real_cost_cents: 150 })
        );
        // El refund del sobrante lo hace la RPC: atomic_refund_credits NO debe llamarse
        expect(supabase.rpc).not.toHaveBeenCalledWith('atomic_refund_credits', expect.anything());
        // 1000 - 200 (débito) + 50 (sobrante, vía RPC) = 850
        expect(mockDb.users.find(u => u.id === 'u-consumer').credits).toBe(850);
        const stored = mockDb.escrow_holds.find(h => h.id === hold.hold.id);
        expect(stored.status).toBe('settled');
        expect(stored.response_payload).toEqual({ answer: 'cacheada' });
    });

    test('a2) si la RPC responde success:false (409), propaga el error sin tocar el fallback', async () => {
        mockDb.__settleRpc = 'reject';
        const hold = await EscrowRepository.createHold('u-consumer', 200, 'rag-1', 'Escrow hold');

        await expect(
            EscrowRepository.settleHold(hold.hold.id, 'u-consumer', 150, 'rag-1', 15, null)
        ).rejects.toMatchObject({ statusCode: 409 });

        // El fallback NO se ejecutó
        const escrowUpdates = mockBuilders.filter(b => b.table === 'escrow_holds' && b.updateData);
        expect(escrowUpdates).toHaveLength(0);
        // Hold intacto
        expect(mockDb.escrow_holds.find(h => h.id === hold.hold.id).status).toBe('held');
    });

    test('b0) si la RPC falla por red (throw) o error genérico de BD, propaga el error SIN caer al fallback JS', async () => {
        const hold = await EscrowRepository.createHold('u-consumer', 200, 'rag-1', 'Escrow hold');

        mockDb.__settleRpc = 'throw';
        await expect(
            EscrowRepository.settleHold(hold.hold.id, 'u-consumer', 150, 'rag-1', 15, null)
        ).rejects.toThrow(/Red timeout simulada/);

        mockDb.__settleRpc = 'db_error';
        await expect(
            EscrowRepository.settleHold(hold.hold.id, 'u-consumer', 150, 'rag-1', 15, null)
        ).rejects.toThrow(/connection failure/);

        // Ningún UPDATE manual sobre escrow_holds
        const updateBuilders = mockBuilders.filter(b => b.table === 'escrow_holds' && b.updateData);
        expect(updateBuilders).toHaveLength(0);
        expect(mockDb.escrow_holds.find(h => h.id === hold.hold.id).status).toBe('held');
    });

    test('b) si la RPC no existe (PGRST202/42883) en NODE_ENV=test, el fallback hace UPDATE condicional con .eq(status,held) y reembolsa el sobrante', async () => {
        mockDb.__settleRpc = 'missing_rpc';
        mockDb.__missingRpcCode = 'PGRST202';
        const hold = await EscrowRepository.createHold('u-consumer', 200, 'rag-1', 'Escrow hold');

        const result = await EscrowRepository.settleHold(
            hold.hold.id, 'u-consumer', 150, 'rag-1', 15, null
        );

        expect(result.success).toBe(true);
        expect(result.fallback).toBe(true);
        expect(result.refund_cents).toBe(50);

        // UPDATE condicional: filtros id + user_id + status='held'
        const updateBuilders = mockBuilders.filter(b => b.table === 'escrow_holds' && b.updateData);
        expect(updateBuilders).toHaveLength(1);
        expect(updateBuilders[0].filters).toEqual(expect.arrayContaining([
            { field: 'id', value: hold.hold.id },
            { field: 'user_id', value: 'u-consumer' },
            { field: 'status', value: 'held' },
        ]));

        // Hold liquidado con el costo real
        const stored = mockDb.escrow_holds.find(h => h.id === hold.hold.id);
        expect(stored.status).toBe('settled');
        expect(stored.amount_cents).toBe(150);

        // Sobrante reembolsado: 1000 - 200 + 50 = 850
        expect(mockDb.users.find(u => u.id === 'u-consumer').credits).toBe(850);
        expect(supabase.rpc).toHaveBeenCalledWith('atomic_refund_credits', {
            p_user_id: 'u-consumer',
            p_amount: 50,
        });
    });

    test('b3) si no hay sobrante (estimated == real), el fallback (42883 en test) NO llama atomic_refund_credits', async () => {
        mockDb.__settleRpc = 'missing_rpc';
        mockDb.__missingRpcCode = '42883';
        const hold = await EscrowRepository.createHold('u-consumer', 200, 'rag-1', 'Escrow hold');

        const result = await EscrowRepository.settleHold(
            hold.hold.id, 'u-consumer', 200, 'rag-1', 20, null
        );

        expect(result.success).toBe(true);
        expect(result.refund_cents).toBe(0);
        expect(supabase.rpc).not.toHaveBeenCalledWith('atomic_refund_credits', expect.anything());
        // Sin sobrante: 1000 - 200 = 800
        expect(mockDb.users.find(u => u.id === 'u-consumer').credits).toBe(800);
    });

    test('c) si el hold ya no está held (update retorna null en fallback test+PGRST202), lanza 409 y NO pisa estado ajeno', async () => {
        mockDb.__settleRpc = 'missing_rpc';
        // Hold ya liquidado por otra operación (retry concurrente / reconciliación)
        mockDb.escrow_holds.push({
            id: 'hold-ya-settled',
            user_id: 'u-consumer',
            amount: 200,
            amount_cents: 200,
            status: 'settled',
            settled_at: new Date().toISOString(),
            response_payload: null,
            created_at: new Date().toISOString(),
        });

        await expect(
            EscrowRepository.settleHold('hold-ya-settled', 'u-consumer', 150, 'rag-1', 15, null)
        ).rejects.toMatchObject({
            statusCode: 409,
            message: expect.stringContaining('ya liquidado'),
        });

        // NO pisó el estado del hold ya liquidado
        const stored = mockDb.escrow_holds.find(h => h.id === 'hold-ya-settled');
        expect(stored.status).toBe('settled');
        expect(stored.amount_cents).toBe(200);

        // NO reembolsó el sobrante (no debe acreditar de más)
        expect(mockDb.users.find(u => u.id === 'u-consumer').credits).toBe(1000);
        expect(supabase.rpc).not.toHaveBeenCalledWith('atomic_refund_credits', expect.anything());
    });

    test('c2) en NODE_ENV=production, incluso PGRST202/42883 propaga el error sin fallback JS', async () => {
        mockDb.__settleRpc = 'missing_rpc';
        mockDb.__missingRpcCode = '42883';
        const hold = await EscrowRepository.createHold('u-consumer', 200, 'rag-1', 'Escrow hold');
        const prevEnv = process.env.NODE_ENV;
        process.env.NODE_ENV = 'production';
        try {
            await expect(
                EscrowRepository.settleHold(hold.hold.id, 'u-consumer', 150, 'rag-1', 15, null)
            ).rejects.toThrow(/Could not find the function/);
        } finally {
            process.env.NODE_ENV = prevEnv;
        }
        const updateBuilders = mockBuilders.filter(b => b.table === 'escrow_holds' && b.updateData);
        expect(updateBuilders).toHaveLength(0);
    });
});

describe('RagChatController — evitar doble reversión (Fix C2)', () => {
    const buildReq = () => ({
        params: {},
        body: { message: 'hola', api_key: 'sk-test' },
        headers: {},
    });
    const buildRes = () => ({ status: jest.fn().mockReturnThis(), json: jest.fn() });

    beforeEach(() => {
        jest.clearAllMocks();
        ApiKeyRepository.findByApiKey.mockResolvedValue({ rag_id: 'rag-paid-1', user_id: 'u-consumer' });
        RagNodeRepository.findSummaryById.mockResolvedValue({ id: 'rag-paid-1', title: 'RAG Pago' });
        RagConfigRepository.findByRagId.mockResolvedValue({
            advanced: { pricingModel: 'paid', pricePerCall: 2.0 }, // 200 centavos
        });
        RagInferenceService.chat.mockResolvedValue({ answer: 'ok', context: [], metrics: { tokens_used: 50 } });
    });

    afterEach(() => {
        jest.restoreAllMocks();
    });

    test('d1) si settleHold lanza error de settle (409), NO llama refundHold', async () => {
        jest.spyOn(EscrowRepository, 'createHold').mockResolvedValue({ success: true, hold: { id: 'hold-1' } });
        jest.spyOn(EscrowRepository, 'settleHold')
            .mockRejectedValue(Object.assign(new Error('hold ya liquidado o en otro estado'), { statusCode: 409 }));
        const refundSpy = jest.spyOn(EscrowRepository, 'refundHold').mockResolvedValue({ success: true });

        const req = buildReq();
        const res = buildRes();
        const next = jest.fn();
        await RagChatController.chat(req, res, next);

        // El error se propagó
        expect(next).toHaveBeenCalled();
        expect(next.mock.calls[0][0]).toBeInstanceOf(Error);
        // settleHold se intentó…
        expect(EscrowRepository.settleHold).toHaveBeenCalled();
        // … pero NO se reembolsó (posible settle ya ejecutado dentro de Postgres)
        expect(refundSpy).not.toHaveBeenCalled();
    });

    test('d2) si la inferencia falla, SÍ llama refundHold (comportamiento actual)', async () => {
        jest.spyOn(EscrowRepository, 'createHold').mockResolvedValue({ success: true, hold: { id: 'hold-2' } });
        const settleSpy = jest.spyOn(EscrowRepository, 'settleHold').mockResolvedValue({ success: true });
        const refundSpy = jest.spyOn(EscrowRepository, 'refundHold').mockResolvedValue({ success: true });
        RagInferenceService.chat.mockRejectedValue(new Error('Error en el modelo de inferencia'));

        const req = buildReq();
        const res = buildRes();
        const next = jest.fn();
        await RagChatController.chat(req, res, next);

        expect(next).toHaveBeenCalled();
        // La inferencia falló antes de llegar al settle: settleHold nunca se intentó
        expect(settleSpy).not.toHaveBeenCalled();
        // Refund inmediato SÍ aplica (catch de inferencia)
        expect(refundSpy).toHaveBeenCalledWith('hold-2');
    });
});
