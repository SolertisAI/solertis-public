'use strict';

/**
 * Tests del handler 'mcp-payout' de JobQueueService.
 *
 * Verifica:
 *  a) El handler acredita créditos al creador e inserta la transacción la
 *     primera vez.
 *  b) El handler NO acredita doble si ya existe una transacción con ese
 *     reference_id (retorna { skipped: true, reason: 'already_paid' }).
 *  c) Un job 'mcp-payout' queda registrado en la cola de handlers (existe
 *     handler → no termina como 'failed' por "No handler registered").
 *
 * El mock de ../lib/supabase simula el comportamiento de Postgres/Supabase
 * incluyendo el índice único parcial idx_transactions_unique_mcp_credit
 * (rechazo 23505 ante reference_id duplicado con type='mcp_credit').
 */

process.env.NODE_ENV = 'test';
process.env.SUPABASE_URL = 'https://test.supabase.co';
process.env.SUPABASE_SERVICE_ROLE_KEY = 'test-key';

// ── Mock stateful de ../lib/supabase ──────────────────────────────────────
const mockDb = {
    users: [
        { id: 'creator-uuid-1', credits: 100 },
        { id: 'creator-uuid-2', credits: 250 },
    ],
    transactions: [],
    mcp_usage_log: [],
};

const { JobQueueService, supabase } = (() => {
    // El mock se define ANTES de requerir el servicio.
    jest.mock('../lib/supabase', () => {
        const insertTx = (data) => {
            const rows = Array.isArray(data) ? data : [data];
            const inserted = rows.map((row) => {
                const tx = {
                    id: `tx-${mockDb.transactions.length + 1}`,
                    created_at: new Date().toISOString(),
                    ...row,
                };
                // Simula el índice único parcial idx_transactions_unique_mcp_credit
                // (UNIQUE sobre reference_id WHERE type='mcp_credit').
                const duplicate = mockDb.transactions.some(
                    (t) => t.type === 'mcp_credit' && String(t.reference_id) === String(tx.reference_id)
                );
                if (duplicate) {
                    return { error: { code: '23505', message: 'duplicate key value violates unique constraint "idx_transactions_unique_mcp_credit"' } };
                }
                mockDb.transactions.push(tx);
                return { error: null, data: tx };
            });
            return inserted[0];
        };

        const updateUsers = (updates, filters) => {
            mockDb.users.forEach((user) => {
                const match = filters.every((f) => user[f.field] === f.value || (f.field === 'id' && user.id === f.value));
                if (match) {
                    Object.assign(user, updates);
                    if (updates.credits !== undefined) user.credits = Number(user.credits) || 0;
                }
            });
        };

        const updateRows = (table, updates, filters) => {
            mockDb[table] = mockDb[table] || [];
            mockDb[table].forEach((row) => {
                const match = filters.every((f) => row[f.field] === f.value);
                if (match) Object.assign(row, updates);
            });
        };

        class MockQueryBuilder {
            constructor(table) {
                this.table = table;
                this.filters = [];
                this.selected = null;
                this.insertData = null;
                this.updateData = null;
                this.isSingle = false;
                this.isMaybeSingle = false;
                this.deleteOp = false;
            }

            select(cols) { this.selected = cols; return this; }
            eq(field, value) { this.filters.push({ field, value }); return this; }
            in(field, values) { this.filters.push({ field, value: values, isIn: true }); return this; }
            single() { this.isSingle = true; return this; }
            maybeSingle() { this.isMaybeSingle = true; return this; }
            insert(data) { this.insertData = data; return this; }
            update(data) { this.updateData = data; return this; }
            delete() { this.deleteOp = true; return this; }

            async then(resolve) {
                let result = { data: null, error: null };
                try {
                    if (this.deleteOp) {
                        let rows = [...(mockDb[this.table] || [])];
                        for (const f of this.filters) {
                            rows = rows.filter((r) => r[f.field] !== f.value);
                        }
                        mockDb[this.table] = rows;
                        result.data = [];
                    } else if (this.insertData) {
                        const outcome = insertTx(this.insertData);
                        result = outcome;
                    } else if (this.updateData) {
                        if (this.table === 'users' && mockDb.__failCreditsUpdate) {
                            result = { data: null, error: { message: 'DB error simulado al actualizar credits' } };
                        } else if (this.table === 'users') {
                            updateUsers(this.updateData, this.filters);
                            result.data = [];
                        } else {
                            updateRows(this.table, this.updateData, this.filters);
                            result.data = [];
                        }
                    } else {
                        let rows = [...(mockDb[this.table] || [])];
                        for (const f of this.filters) {
                            rows = f.isIn ? rows.filter((r) => f.value.includes(r[f.field])) : rows.filter((r) => r[f.field] === f.value);
                        }
                        if (this.isSingle || this.isMaybeSingle) {
                            result.data = rows.length > 0 ? rows[0] : null;
                        } else {
                            result.data = rows;
                        }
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
            rpc: jest.fn(async (fn, args) => {
                if (fn === 'atomic_mcp_payout') {
                    // Simula el comportamiento de la RPC desplegada: acredita
                    // créditos e inserta la transacción (o devuelve unique_violation).
                    if (mockDb.__rpcAvailable === false) {
                        return { data: null, error: { message: 'function "atomic_mcp_payout" does not exist' } };
                    }
                    const creator = mockDb.users.find((u) => u.id === args.p_creator_id);
                    if (!creator) return { data: null, error: { message: 'Usuario no encontrado' } };
                    const dup = mockDb.transactions.some(
                        (t) => t.type === 'mcp_credit' && String(t.reference_id) === String(args.p_usage_log_id)
                    );
                    if (dup) return { data: null, error: { code: '23505', message: 'duplicate key value violates unique constraint "idx_transactions_unique_mcp_credit"' } };
                    creator.credits = (Number(creator.credits) || 0) + args.p_amount;
                    mockDb.transactions.push({
                        id: `tx-rpc-${mockDb.transactions.length + 1}`,
                        user_id: args.p_creator_id,
                        type: 'mcp_credit',
                        amount: args.p_amount,
                        description: args.p_description,
                        reference_id: args.p_usage_log_id,
                        resource_type: 'mcp',
                        resource_id: String(args.p_mcp_node_id || ''),
                        platform_fee_cents: 0,
                        creator_earnings_cents: args.p_amount,
                        created_at: new Date().toISOString(),
                    });
                    return { data: null, error: null };
                }
                return { data: null, error: null };
            }),
            __mockDb: mockDb,
            __reset: () => {
                mockDb.users.forEach((u) => { u.credits = u.__initialCredits; });
                mockDb.transactions.length = 0;
                mockDb.mcp_usage_log.length = 0;
                mockDb.__rpcAvailable = true;
                mockDb.__failCreditsUpdate = false;
            },
        };
    });

    const JobQueueService = require('../services/JobQueueService');
    const supabase = require('../lib/supabase');

    // Guardar créditos iniciales para reset.
    mockDb.users.forEach((u) => { u.__initialCredits = u.credits; });

    return { JobQueueService, supabase };
})();

const PAYLOAD = {
    creatorId: 'creator-uuid-1',
    amountCents: 900,
    mcpNodeId: 'mcp-uuid-1',
    usageLogId: 'usage-log-123',
    description: 'Ingreso por uso de MCP Tool: Weather MCP Tool',
};

describe('JobQueueService — handler mcp-payout', () => {
    beforeEach(() => {
        supabase.__reset();
        jest.clearAllMocks();
    });

    test('a) acredita créditos e inserta transacción la primera vez vía atomic_mcp_payout', async () => {
        const handler = JobQueueService.__getHandler('mcp-payout');
        expect(handler).toBeDefined();

        const result = await handler(PAYLOAD, 'job-1');

        expect(result.credited).toBe(true);
        expect(result.viaRpc).toBe(true);
        expect(result.amountCents).toBe(900);
        expect(result.referenceId).toBe('usage-log-123');

        // Créditos acreditados UNA vez: 100 + 900
        const creator = mockDb.users.find((u) => u.id === 'creator-uuid-1');
        expect(creator.credits).toBe(1000);

        // Transacción registrada con reference_id = usageLogId
        const tx = mockDb.transactions.find((t) => t.reference_id === 'usage-log-123');
        expect(tx).toBeDefined();
        expect(tx.user_id).toBe('creator-uuid-1');
        expect(tx.type).toBe('mcp_credit');
        expect(tx.amount).toBe(900);
    });

    test('a2) vía RPC atomic_mcp_payout (desplegada) acredita sin insert manual', async () => {
        const handler = JobQueueService.__getHandler('mcp-payout');

        const result = await handler(PAYLOAD, 'job-rpc');

        expect(result.credited).toBe(true);
        expect(result.viaRpc).toBe(true);

        // La RPC mockeada acredita los créditos y registra la transacción.
        const creator = mockDb.users.find((u) => u.id === 'creator-uuid-1');
        expect(creator.credits).toBe(1000);

        const tx = mockDb.transactions.find((t) => t.reference_id === 'usage-log-123');
        expect(tx).toBeDefined();
        expect(tx.type).toBe('mcp_credit');
        expect(tx.user_id).toBe('creator-uuid-1');

        // No hubo INSERT manual de transactions (lo hace la RPC). La única
        // llamada a from('transactions') es el SELECT de idempotencia.
        const manualInserts = supabase.from.mock.results
            .filter((r) => r.value && r.value.table === 'transactions' && r.value.insertData)
            .length;
        expect(manualInserts).toBe(0);
    });

    test('b) NO acredita doble si ya existe transacción con ese reference_id (skipped)', async () => {
        // Simular un pago previo registrado.
        mockDb.transactions.push({
            id: 'tx-999',
            user_id: 'creator-uuid-1',
            type: 'mcp_credit',
            amount: 900,
            description: 'Ingreso por uso de MCP Tool: Weather MCP Tool',
            reference_id: 'usage-log-123',
            resource_type: 'mcp',
            resource_id: 'mcp-uuid-1',
            created_at: new Date().toISOString(),
        });

        const handler = JobQueueService.__getHandler('mcp-payout');
        const result = await handler(PAYLOAD, 'job-2');

        expect(result).toEqual(expect.objectContaining({ skipped: true, reason: 'already_paid' }));

        // No hubo crédito adicional: se mantiene en el valor inicial (100).
        const creator = mockDb.users.find((u) => u.id === 'creator-uuid-1');
        expect(creator.credits).toBe(100);

        // Solo existe UNA transacción mcp_credit para ese usage.
        const matching = mockDb.transactions.filter((t) => t.reference_id === 'usage-log-123');
        expect(matching).toHaveLength(1);

        // No se intentó acreditar ni insertar de nuevo.
        expect(supabase.from).not.toHaveBeenCalledWith('users');
        expect(supabase.rpc).not.toHaveBeenCalled();
    });

    test('c) el tipo mcp-payout tiene handler registrado (no queda failed)', () => {
        const handler = JobQueueService.__getHandler('mcp-payout');
        expect(handler).toBeDefined();
        expect(typeof handler).toBe('function');
    });

    test('reintento tras crédito exitoso devuelve skipped (doble llamada secuencial)', async () => {
        const handler = JobQueueService.__getHandler('mcp-payout');

        const first = await handler(PAYLOAD, 'job-1');
        expect(first.credited).toBe(true);

        const second = await handler(PAYLOAD, 'job-1');
        expect(second.skipped).toBe(true);
        expect(second.reason).toBe('already_paid');

        const creator = mockDb.users.find((u) => u.id === 'creator-uuid-1');
        expect(creator.credits).toBe(1000); // 100 + 900, no 100 + 1800
    });

    test('validación: rechaza amountCents <= 0 lanzando error (para retry)', async () => {
        const handler = JobQueueService.__getHandler('mcp-payout');

        await expect(
            handler({ creatorId: 'creator-uuid-1', amountCents: 0, usageLogId: 'u-1' }, 'job-x')
        ).rejects.toThrow('amountCents');

        await expect(
            handler({ creatorId: 'creator-uuid-1', amountCents: -5, usageLogId: 'u-1' }, 'job-x')
        ).rejects.toThrow('amountCents');

        await expect(
            handler({ amountCents: 100, usageLogId: 'u-1' }, 'job-x')
        ).rejects.toThrow('creatorId');

        await expect(
            handler({ creatorId: 'creator-uuid-1', amountCents: 100 }, 'job-x')
        ).rejects.toThrow('usageLogId');
    });

    test('sin fallback legacy: si RPC atomic_mcp_payout falla, propaga el error sin modificar transactions ni credits', async () => {
        mockDb.__rpcAvailable = false;
        const handler = JobQueueService.__getHandler('mcp-payout');

        let thrown = null;
        try {
            await handler(PAYLOAD, 'job-fail');
        } catch (e) {
            thrown = e;
        }
        expect(thrown).toBeDefined();
        expect(thrown && thrown.message).toContain('atomic_mcp_payout');

        // Sin fallback read-modify-write ni DELETE transactions
        const tx = mockDb.transactions.find((t) => t.reference_id === 'usage-log-123');
        expect(tx).toBeUndefined();

        const creator = mockDb.users.find((u) => u.id === 'creator-uuid-1');
        expect(creator.credits).toBe(100);
    });
});
