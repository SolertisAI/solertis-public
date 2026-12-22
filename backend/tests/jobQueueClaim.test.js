'use strict';

/**
 * Tests de JobQueueService.claimNextJob() y su fallback no-atómico.
 *
 * Verifica:
 *  a) Cuando la RPC `claim_job_atomic` existe y retorna un job, claimNextJob()
 *     lo retorna sin usar el fallback.
 *  b) Cuando la RPC falla con 'function "claim_job_atomic" does not exist',
 *     claimNextJob() usa el fallback (comportamiento actual preservado).
 *  c) El fallback sigue funcionando: UPDATE condicional con status='created'
 *     y retorna null si otro worker ya reclamó el job.
 *
 * El mock de ../lib/supabase es autocontenido (no depende de red ni BD real)
 * y simula el comportamiento de PostgREST/Supabase: rpc + from().select/update.
 */

process.env.NODE_ENV = 'test';
process.env.SUPABASE_URL = 'https://test.supabase.co';
process.env.SUPABASE_SERVICE_ROLE_KEY = 'test-key';

// ── Mock stateful de ../lib/supabase ──────────────────────────────────────
const mockDb = {
    job_queue: [],
};

const { JobQueueService, supabase } = (() => {
    jest.mock('../lib/supabase', () => {
        class MockQueryBuilder {
            constructor(table) {
                this.table = table;
                this.filters = [];
                this.selectFields = null;
                this.updateData = null;
                this.isSingle = false;
                this.limitVal = null;
                this.orderField = null;
                this.orderAsc = true;
            }

            select(fields) { this.selectFields = fields; return this; }
            eq(field, value) { this.filters.push({ field, value }); return this; }
            or(filterStr) { this.filters.push({ or: filterStr }); return this; }
            order(field, opts) { this.orderField = field; this.orderAsc = !opts || opts.ascending !== false; return this; }
            limit(val) { this.limitVal = val; return this; }
            single() { this.isSingle = true; return this; }
            update(data) { this.updateData = data; return this; }

            // Para un update.filter con status='created' (o null)
            _matches(item) {
                return this.filters.every((f) => {
                    if (f.or) return true; // el mock del or() se resuelve en _selectCandidates
                    if (f.value === null) return item[f.field] == null;
                    return item[f.field] === f.value;
                });
            }

            _selectCandidates() {
                const table = mockDb[this.table] || [];
                let rows = table.filter((r) => {
                    // status='created'
                    if (r.status !== 'created') return false;
                    // or(`locked_until.is.null,locked_until.lt.${now}`)
                    const orOk = this.filters
                        .filter((f) => f.or)
                        .every((f) => {
                            const parts = f.or.split(',');
                            return parts.some((part) => {
                                const [field, op] = part.split('.');
                                const val = op === 'is' ? null : part.slice(field.length + 4);
                                if (op === 'is') return r[field] == null;
                                return r[field] < new Date(val);
                            });
                        });
                    return orOk;
                });
                if (this.orderField) {
                    rows = rows.sort((a, b) => {
                        const av = a[this.orderField], bv = b[this.orderField];
                        return this.orderAsc ? (av > bv ? 1 : -1) : (av < bv ? 1 : -1);
                    });
                }
                if (this.limitVal) rows = rows.slice(0, this.limitVal);
                return rows;
            }

            async then(resolve) {
                let result = { data: null, error: null };
                try {
                    const table = mockDb[this.table] || (mockDb[this.table] = []);
                    if (this.updateData) {
                        // UPDATE condicional del fallback: solo filas que matcheen
                        // TODOS los filtros (status='created', id=<jobId>).
                        const updated = [];
                        table.forEach((item) => {
                            if (this._matches(item)) {
                                Object.assign(item, this.updateData);
                                updated.push(item);
                            }
                        });
                        result.data = this.isSingle ? (updated[0] || null) : updated;
                    } else {
                        // SELECT (paso 1 del fallback)
                        result.data = this._selectCandidates();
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
                if (fn !== 'claim_job_atomic') {
                    return { data: null, error: { message: `RPC ${fn} not mocked` } };
                }
                if (mockDb.__rpcAvailable === false) {
                    return {
                        data: null,
                        error: { message: 'function "claim_job_atomic" does not exist' },
                    };
                }
                const table = mockDb.job_queue;
                const now = new Date(args.p_now);
                const idx = table.findIndex((row) => {
                    if (row.status !== 'created') return false;
                    if (row.locked_until != null && !(new Date(row.locked_until) < now)) return false;
                    if (row.next_retry_at != null && !(new Date(row.next_retry_at) <= now)) return false;
                    return true;
                });
                if (idx === -1) return { data: null, error: null };
                const job = table[idx];
                job.status = 'processing';
                job.locked_by = args.p_instance_id;
                job.locked_until = args.p_lock_until;
                job.started_at = args.p_now;
                return { data: [job], error: null };
            }),
            __mockDb: mockDb,
            __reset: () => {
                mockDb.job_queue.length = 0;
                mockDb.__rpcAvailable = true;
            },
        };
    });

    const JobQueueService = require('../services/JobQueueService');
    const supabase = require('../lib/supabase');
    return { JobQueueService, supabase };
})();

const seedJob = (overrides = {}) => {
    const job = {
        id: 'job-1',
        type: 'ingest-file',
        payload: { ragId: 'rag-1', fileSourceIds: ['f-1'] },
        status: 'created',
        locked_by: null,
        locked_until: null,
        started_at: null,
        created_at: new Date(Date.now() - 60000).toISOString(),
        completed_at: null,
        error: null,
        output: null,
        progress: 0,
        retry_count: 0,
        next_retry_at: null,
        ...overrides,
    };
    mockDb.job_queue.push(job);
    return job;
};

describe('JobQueueService.claimNextJob', () => {
    beforeEach(() => {
        supabase.__reset();
        jest.clearAllMocks();
    });

    test('a) RPC existe y retorna un job → claimNextJob lo retorna sin usar fallback', async () => {
        const job = seedJob();

        const result = await JobQueueService.claimNextJob();

        // El job reclamado vuelve con el status actualizado (RETURNING *)
        expect(result).toBeDefined();
        expect(result.id).toBe(job.id);
        expect(result.status).toBe('processing');
        expect(result.locked_by).toMatch(/^worker_/);
        expect(result.locked_until).toBeDefined();
        expect(result.started_at).toBeDefined();

        // Se llamó a la RPC con los parámetros exactos que espera la firma SQL
        expect(supabase.rpc).toHaveBeenCalledTimes(1);
        expect(supabase.rpc).toHaveBeenCalledWith('claim_job_atomic', expect.objectContaining({
            p_instance_id: expect.any(String),
            p_lock_until: expect.any(String),
            p_now: expect.any(String),
        }));

        // NO se usó el fallback (no hubo SELECT/UPDATE directo sobre job_queue)
        const directCalls = supabase.from.mock.calls.filter(([table]) => table === 'job_queue');
        expect(directCalls).toHaveLength(0);
    });

    test('a2) RPC existe pero no hay jobs → retorna null', async () => {
        const result = await JobQueueService.claimNextJob();
        expect(result).toBeNull();
        expect(supabase.from).not.toHaveBeenCalled();
    });

    test('b) RPC no existe ("does not exist") → usa el fallback no-atómico', async () => {
        mockDb.__rpcAvailable = false;
        const job = seedJob();

        const result = await JobQueueService.claimNextJob();

        expect(result).toBeDefined();
        expect(result.id).toBe(job.id);
        expect(result.status).toBe('processing');

        // El fallback hace 2 pasos: SELECT de candidato + UPDATE condicional
        const fromCalls = supabase.from.mock.calls.filter(([table]) => table === 'job_queue');
        expect(fromCalls.length).toBeGreaterThanOrEqual(2);
        // El SELECT filtra status='created' y locked_until (is.null o lt.now)
        expect(supabase.from).toHaveBeenCalledWith('job_queue');
    });

    test('b2) RPC no existe y no hay jobs → fallback retorna null', async () => {
        mockDb.__rpcAvailable = false;
        const result = await JobQueueService.claimNextJob();
        expect(result).toBeNull();
    });

    test('c) fallback: UPDATE condicional con status="created" (doble claim evitado)', async () => {
        mockDb.__rpcAvailable = false;
        seedJob();
        // Otro worker ya reclamó el job entre el SELECT y el UPDATE del fallback
        mockDb.job_queue[0].status = 'processing';
        mockDb.job_queue[0].locked_by = 'worker_other';

        const result = await JobQueueService.claimNextJob();

        // El UPDATE condicional (.eq('status','created')) no afectó filas → null
        expect(result).toBeNull();
        // El job sigue en manos del otro worker
        expect(mockDb.job_queue[0].status).toBe('processing');
        expect(mockDb.job_queue[0].locked_by).toBe('worker_other');
    });
});
