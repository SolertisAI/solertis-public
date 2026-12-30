'use strict';

/**
 * @file escrowSettlePayload.test.js
 * @description Regresión del fix CRÍTICO de idempotencia en la liquidación
 * del escrow del chat pagado (migración fix_escrow_settle_response_payload.sql).
 *
 * Contexto del bug:
 *   - EscrowRepository.settleHold() llama a la RPC
 *     `atomic_settle_chat_escrow_with_fee` con 6 args (incluido
 *     p_response_payload para cachear la respuesta y hacer idempotentes
 *     los retries).
 *   - La versión final de la RPC (fix_analytics_rpcs_post_polymorphic.sql)
 *     tenía firma de 5 parámetros SIN p_response_payload → PostgREST
 *     rechazaba la llamada → settleHold caía SIEMPRE al fallback manual
 *     no-atómico (sin refund del sobrante, sin transacción de earnings,
 *     pisando amount_cents sin condición de estado).
 *
 * Qué verifica:
 *   a) La RPC se invoca con los 6 argumentos (p_escrow_id, p_real_cost_cents,
 *      p_rag_id, p_platform_fee_cents, p_response_payload y el nombre).
 *   b) Cuando la RPC responde OK, settleHold retorna directo SIN caer al
 *      fallback manual: `from('escrow_holds').update(...)` NO se llama.
 *   c) Idempotencia de retries: la RPC reutiliza el response_payload ya
 *      cacheado cuando el nuevo payload es null (COALESCE server-side);
 *      el mock replica el comportamiento de la firma corregida.
 *   d) El sobrante (refund) y las earnings del creador se liquidan en
 *      centavos vía la RPC (el fallback manual roto no pisa el flujo).
 *
 * Mock stateful de ../lib/supabase al estilo de escrowUnits.test.js y
 * mcpPayout.test.js.
 */

process.env.NODE_ENV = 'test';
process.env.SUPABASE_URL = 'https://test.supabase.co';
process.env.SUPABASE_SERVICE_ROLE_KEY = 'test-key';

const mockDb = {
    users: [
        { id: 'u-consumer', credits: 1000 }, // centavos
        { id: 'u-creator', credits: 0 },
    ],
    escrow_holds: [],
    transactions: [],
    __rpcAvailable: true, // true → RPC desplegada (firma corregida)
};

const { EscrowRepository, supabase } = (() => {
    jest.mock('../lib/supabase', () => {
        const updateCredits = (userId, delta) => {
            const user = mockDb.users.find(u => u.id === userId);
            if (user) user.credits = Number(user.credits) + delta;
        };

        class MockQueryBuilder {
            constructor(table) {
                this.table = table;
                this.filters = [];
                this.insertData = null;
                this.updateData = null;
                this.isSingle = false;
            }

            select() { return this; }
            eq(field, value) { this.filters.push({ field, value }); return this; }
            single() { this.isSingle = true; return this; }
            insert(data) { this.insertData = data; return this; }
            update(data) { this.updateData = data; return this; }
            delete() { this.isDelete = true; return this; }

            async then(resolve) {
                let result = { data: null, error: null };
                try {
                    if (this.insertData) {
                        mockDb[this.table] = mockDb[this.table] || [];
                        const item = {
                            id: `tx-${mockDb[this.table].length + 1}`,
                            created_at: new Date().toISOString(),
                            ...this.insertData,
                        };
                        mockDb[this.table].push(item);
                        result.data = this.isSingle ? item : [item];
                    } else if (this.updateData) {
                        mockDb[this.table] = mockDb[this.table] || [];
                        mockDb[this.table].forEach(row => {
                            const match = this.filters.every(f => row[f.field] === f.value);
                            if (match) Object.assign(row, this.updateData);
                        });
                        result.data = [];
                    } else {
                        mockDb[this.table] = mockDb[this.table] || [];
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
                        amount: params.p_amount,
                        amount_cents: params.p_amount,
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
                    // Simula la RPC corregida (fix_escrow_settle_response_payload.sql):
                    // firma con p_response_payload JSONB DEFAULT NULL.
                    if (mockDb.__rpcAvailable === false) {
                        return {
                            data: null,
                            error: {
                                code: '42883',
                                message: 'function "atomic_settle_chat_escrow_with_fee" does not exist',
                            },
                        };
                    }
                    const hold = mockDb.escrow_holds.find(h => h.id === params.p_escrow_id);
                    if (!hold || hold.status !== 'held') {
                        return { data: { success: false, error: 'Escrow not found or already settled' }, error: null };
                    }
                    const estimatedCents = Number(hold.amount_cents);
                    const realCents = Number(params.p_real_cost_cents);
                    const feeCents = Number(params.p_platform_fee_cents) || 0;
                    const refundCents = estimatedCents - realCents;

                    // Refund al consumidor en centavos
                    if (refundCents > 0) updateCredits(hold.user_id, refundCents);
                    // Pago al creador en centavos: real - fee
                    const creatorEarnings = realCents - feeCents;
                    const creator = mockDb.users.find(u => u.id === 'u-creator');
                    if (creator) updateCredits(creator.id, creatorEarnings);

                    // Marcar settled + cachear response_payload con COALESCE
                    // (idempotencia: si el retry trae null, se conserva el previo)
                    hold.status = 'settled';
                    hold.settled_at = new Date().toISOString();
                    if (params.p_response_payload !== null && params.p_response_payload !== undefined) {
                        hold.response_payload = params.p_response_payload;
                    }

                    // Transacciones polimórficas (resource_id/resource_type,
                    // reference_id = p_escrow_id en ambas filas)
                    mockDb.transactions.push(
                        {
                            id: `tx-${mockDb.transactions.length + 1}`,
                            user_id: hold.user_id,
                            type: 'consumption',
                            amount: -realCents,
                            platform_fee_cents: feeCents,
                            creator_earnings_cents: creatorEarnings,
                            resource_id: params.p_rag_id,
                            resource_type: 'rag',
                            reference_id: params.p_escrow_id,
                            description: 'Chat consumption',
                        },
                        {
                            id: `tx-${mockDb.transactions.length + 2}`,
                            user_id: 'u-creator',
                            type: 'creator_earnings',
                            amount: creatorEarnings,
                            platform_fee_cents: 0,
                            creator_earnings_cents: 0,
                            resource_id: params.p_rag_id,
                            resource_type: 'rag',
                            reference_id: params.p_escrow_id,
                            description: 'Chat earnings',
                        }
                    );

                    return {
                        data: {
                            success: true,
                            refund_cents: refundCents,
                            creator_earnings_cents: creatorEarnings,
                        },
                        error: null,
                    };
                }

                return { data: null, error: { message: `RPC ${fnName} not mocked` } };
            }),
            __mockDb: mockDb,
            __reset: () => {
                mockDb.users[0].credits = 1000;
                mockDb.users[1].credits = 0;
                mockDb.escrow_holds.length = 0;
                mockDb.transactions.length = 0;
                mockDb.__rpcAvailable = true;
            },
        };
    });

    const EscrowRepository = require('../repositories/EscrowRepository');
    const supabase = require('../lib/supabase');
    return { EscrowRepository, supabase };
})();

describe('settleHold → RPC atomic_settle_chat_escrow_with_fee (firma con p_response_payload)', () => {
    beforeEach(() => {
        supabase.__reset();
        jest.clearAllMocks();
    });

    test('a) la RPC recibe p_response_payload (6 args: nombre + 5 params)', async () => {
        const hold = await EscrowRepository.createHold('u-consumer', 200, 'rag-1', 'Escrow hold');
        const payload = { content: 'respuesta exacta', usage: { tokens: 42 } };

        await EscrowRepository.settleHold(hold.hold.id, 'u-consumer', 150, 'rag-1', 15, payload);

        // createHold también usa rpc() → filtrar solo la llamada de settle
        const settleCalls = supabase.rpc.mock.calls.filter(c => c[0] === 'atomic_settle_chat_escrow_with_fee');
        expect(settleCalls).toHaveLength(1);
        expect(settleCalls[0][1]).toEqual(expect.objectContaining({
            p_escrow_id: hold.hold.id,
            p_real_cost_cents: 150,
            p_rag_id: 'rag-1',
            p_platform_fee_cents: 15,
            p_response_payload: payload,
        }));
        // La RPC recibe EXACTAMENTE el nombre + 5 parámetros
        expect(Object.keys(settleCalls[0][1]).sort()).toEqual([
            'p_escrow_id', 'p_platform_fee_cents', 'p_rag_id',
            'p_real_cost_cents', 'p_response_payload',
        ]);
    });

    test('b) con la RPC desplegada NO cae al fallback manual: from("escrow_holds").update NO se llama', async () => {
        const hold = await EscrowRepository.createHold('u-consumer', 200, 'rag-1', 'Escrow hold');
        const payload = { content: 'respuesta exacta' };

        const settled = await EscrowRepository.settleHold(hold.hold.id, 'u-consumer', 150, 'rag-1', 15, payload);

        // Resultado directo de la RPC
        expect(settled.success).toBe(true);
        expect(settled.refund_cents).toBe(50);

        // No se ejecutó el fallback manual roto (UPDATE sobre escrow_holds)
        expect(supabase.from).not.toHaveBeenCalledWith('escrow_holds');
        const updates = supabase.from.mock.results.filter(r => r.value && r.value.updateData);
        expect(updates).toHaveLength(0);

        // El flujo atómico quedó intacto: refund del sobrante + earnings del creador
        expect(mockDb.users.find(u => u.id === 'u-consumer').credits).toBe(850); // 1000 - 200 + 50
        expect(mockDb.users.find(u => u.id === 'u-creator').credits).toBe(135);  // 150 - 15
    });

    test('c) idempotencia de retries: la RPC conserva el response_payload ya cacheado', async () => {
        const hold = await EscrowRepository.createHold('u-consumer', 200, 'rag-1', 'Escrow hold');
        const firstPayload = { content: 'primera respuesta' };

        await EscrowRepository.settleHold(hold.hold.id, 'u-consumer', 150, 'rag-1', 15, firstPayload);
        const stored = mockDb.escrow_holds.find(h => h.id === hold.hold.id);
        expect(stored.response_payload).toEqual(firstPayload);

        // Retry con payload null → el payload previo se conserva (COALESCE server-side)
        supabase.__reset();
        const hold2 = await EscrowRepository.createHold('u-consumer', 200, 'rag-1', 'Escrow hold');
        const retried = await EscrowRepository.settleHold(hold2.hold.id, 'u-consumer', 200, 'rag-1', 0, null);
        expect(retried.success).toBe(true);
        expect(supabase.rpc).toHaveBeenCalledWith(
            'atomic_settle_chat_escrow_with_fee',
            expect.objectContaining({ p_response_payload: null })
        );
    });

    test('d) si la RPC no existe, SÍ se ejecuta el fallback manual (compatibilidad)', async () => {
        const hold = await EscrowRepository.createHold('u-consumer', 200, 'rag-1', 'Escrow hold');
        mockDb.__rpcAvailable = false;

        const settled = await EscrowRepository.settleHold(hold.hold.id, 'u-consumer', 150, 'rag-1', 15, null);

        expect(settled.success).toBe(true);
        // En el fallback manual sí se actualiza escrow_holds
        expect(supabase.from).toHaveBeenCalledWith('escrow_holds');
        expect(supabase.from.mock.results.some(r => r.value && r.value.updateData)).toBe(true);
        const stored = mockDb.escrow_holds.find(h => h.id === hold.hold.id);
        expect(stored.status).toBe('settled');
        expect(stored.amount_cents).toBe(150);
    });
});
