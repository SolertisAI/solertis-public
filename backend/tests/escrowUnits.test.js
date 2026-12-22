'use strict';

/**
 * @file escrowUnits.test.js
 * @description Pruebas de UNIDADES del flujo de escrow del chat pago.
 *
 * Verifica que TODO el flujo (débito inicial, hold, liquidación y refund)
 * opera en CENTAVOS (enteros), sin mezclar dólares con centavos:
 *
 *   a) Débito inicial  = precio en centavos (createHold debita p_amount
 *                        centavos de users.credits y persiste
 *                        escrow_holds.amount == amount_cents == p_amount).
 *   b) Refund          = estimated - real en CENTAVOS (settleHold reembolsa
 *                        el sobrante en centavos vía atomic_settle_chat_escrow_with_fee).
 *   c) Saldo final     = inicial - precio, ambos en CENTAVOS.
 *   d) El creador recibe (real - fee) en CENTAVOS.
 *
 * El mock de ../lib/supabase es stateful y simula las RPCs reales
 * (estilo tests/mcpPayout.test.js): débitos/refunds mutan users.credits
 * y el hold queda con amount == amount_cents.
 */

process.env.NODE_ENV = 'test';
process.env.SUPABASE_URL = 'https://test.supabase.co';
process.env.SUPABASE_SERVICE_ROLE_KEY = 'test-key';

const mockDb = {
    users: [
        { id: 'u-consumer', credits: 1000 }, // 1000 centavos = $10
        { id: 'u-creator', credits: 0 },
    ],
    escrow_holds: [],
    transactions: [],
};

const { EscrowRepository, supabase } = (() => {
    // El mock se define ANTES de requerir el repositorio.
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
                this.isDelete = false;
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
                    if (this.isDelete) {
                        mockDb[this.table] = mockDb[this.table] || [];
                        let rows = [...mockDb[this.table]];
                        for (const f of this.filters) rows = rows.filter(r => r[f.field] !== f.value);
                        mockDb[this.table] = rows;
                        result.data = [];
                    } else if (this.insertData) {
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
                    // p_amount en CENTAVOS: debita centavos de credits
                    user.credits = Number(user.credits) - Number(params.p_amount);
                    const hold = {
                        id: `hold-${mockDb.escrow_holds.length + 1}`,
                        user_id: params.p_user_id,
                        amount: params.p_amount,       // centavos
                        amount_cents: params.p_amount, // centavos (coherente con amount)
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
                    hold.status = 'settled';
                    hold.settled_at = new Date().toISOString();
                    if (params.p_response_payload) hold.response_payload = params.p_response_payload;
                    return {
                        data: {
                            success: true,
                            refund_cents: refundCents,
                            creator_earnings_cents: creatorEarnings,
                        },
                        error: null,
                    };
                }
                if (fnName === 'atomic_refund_escrow_hold') {
                    const hold = mockDb.escrow_holds.find(h => h.id === params.p_hold_id);
                    if (!hold) return { data: { success: false, error: 'Hold not found' }, error: null };
                    updateCredits(hold.user_id, Number(hold.amount_cents));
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
            },
        };
    });

    const EscrowRepository = require('../repositories/EscrowRepository');
    const supabase = require('../lib/supabase');
    return { EscrowRepository, supabase };
})();

describe('Flujo escrow del chat pago — unidades en CENTAVOS', () => {
    beforeEach(() => {
        supabase.__reset();
        jest.clearAllMocks();
    });

    test('a) débito inicial = precio en centavos y hold con amount == amount_cents', async () => {
        // Precio por call de $0.05 USD → 5 centavos
        const pricePerCallUsd = 0.05;
        const priceCents = Math.round(pricePerCallUsd * 100);
        expect(priceCents).toBe(5);

        const initial = mockDb.users.find(u => u.id === 'u-consumer').credits; // 1000c
        const result = await EscrowRepository.createHold('u-consumer', priceCents, 'rag-1', 'Escrow hold');

        expect(result.success).toBe(true);
        // Débito inicial en centavos: 1000 - 5 = 995
        expect(mockDb.users.find(u => u.id === 'u-consumer').credits).toBe(initial - priceCents);
        // Hold coherente: amount y amount_cents son ambos centavos
        expect(result.hold.amount).toBe(priceCents);
        expect(result.hold.amount_cents).toBe(priceCents);
    });

    test('b) refund = estimated - real en centavos (sobrante devuelto en centavos)', async () => {
        const initial = 1000; // centavos
        const hold = await EscrowRepository.createHold('u-consumer', 200, 'rag-1', 'Escrow hold');
        expect(mockDb.users.find(u => u.id === 'u-consumer').credits).toBe(initial - 200);

        // Liquidación: costo real 150 centavos → refund = 200 - 150 = 50 centavos
        const settled = await EscrowRepository.settleHold(
            hold.hold.id, 'u-consumer', 150, 'rag-1', 15, null
        );

        expect(settled.success).toBe(true);
        expect(settled.refund_cents).toBe(50);
        // 1000 - 200 + 50 = 850 centavos
        expect(mockDb.users.find(u => u.id === 'u-consumer').credits).toBe(850);
        // El creador recibe (real - fee) en centavos: 150 - 15 = 135
        expect(mockDb.users.find(u => u.id === 'u-creator').credits).toBe(135);
    });

    test('c) saldo final consumidor = inicial - precio (ambos en centavos)', async () => {
        const pricePerCallUsd = 0.05;
        const priceCents = Math.round(pricePerCallUsd * 100); // 5
        const initial = mockDb.users.find(u => u.id === 'u-consumer').credits; // 1000c

        const hold = await EscrowRepository.createHold('u-consumer', priceCents, 'rag-1', 'Escrow hold');
        // Liquidación al mismo precio: sin sobrante
        const settled = await EscrowRepository.settleHold(
            hold.hold.id, 'u-consumer', priceCents, 'rag-1', 0, null
        );

        expect(settled.success).toBe(true);
        expect(settled.refund_cents).toBe(0);
        // Saldo final = inicial - precio (centavos): 1000 - 5 = 995
        expect(mockDb.users.find(u => u.id === 'u-consumer').credits).toBe(initial - priceCents);
    });

    test('refundHold (fallo) devuelve el monto del hold en centavos', async () => {
        const initial = 1000;
        const hold = await EscrowRepository.createHold('u-consumer', 5, 'rag-1', 'Escrow hold');
        expect(mockDb.users.find(u => u.id === 'u-consumer').credits).toBe(initial - 5);

        const refunded = await EscrowRepository.refundHold(hold.hold.id);

        expect(refunded.success).toBe(true);
        // Refund en centavos: devuelve los 5 centavos retenidos
        expect(mockDb.users.find(u => u.id === 'u-consumer').credits).toBe(initial);
        const stored = mockDb.escrow_holds.find(h => h.id === hold.hold.id);
        expect(stored.status).toBe('expired_refunded');
    });

    test('createHold recibe el p_amount en centavos (se pasa tal cual a la RPC)', async () => {
        await EscrowRepository.createHold('u-consumer', 5, 'rag-1', 'Escrow hold');
        // Verificar que la RPC recibió p_amount = 5 (centavos), no 0.05
        expect(supabase.rpc).toHaveBeenCalledWith(
            'atomic_create_escrow_hold',
            expect.objectContaining({ p_user_id: 'u-consumer', p_amount: 5, p_rag_id: 'rag-1' })
        );
    });
});
