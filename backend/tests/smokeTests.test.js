/**
 * @file smokeTests.test.js
 * @description Pruebas de humo y unitarias sobre los flujos críticos del sistema
 * para detectar errores silenciosos y deudas técnicas:
 *   1. Idempotencia del chat pago (200 caché / 409 en vuelo / sin doble débito).
 *   2. Ciclo de vida de campaña (active → evaluating → settling → ended) con
 *      `final_evaluation_id` y distribución.
 *   3. Handler `reevaluate-campaign` (resolución de credenciales + settle).
 *   4. Anti-gaming con contribuciones zombie (no bloquea permanentemente).
 *   5. Sanitización de credenciales (sin fugas en config/advanced).
 *   6. `CampaignReconciliationService` — 3 ramas en una invocación.
 *
 * Los mocks son autocontenidos (no dependen de red ni de la BD real).
 */

'use strict';

process.env.NODE_ENV = 'test';
process.env.DB_PATH = ':memory:';

const { encrypt } = require('../lib/crypto');

// ── Mock de Supabase ──────────────────────────────────────────────────────────
const mockDb = {
    users: [
        { id: 'u-creator', credits: 100 },
        { id: 'u-consumer', credits: 10 },
        { id: 'u-contributor', credits: 5 }
    ],
    rag_nodes: [],
    rag_configs: [],
    rag_evaluation_models: [],
    rag_evaluation_results: [],
    campaigns: [],
    contributions: [],
    escrow_holds: [],
    transactions: [],
    job_queue: [],
    notifications: []
};

const validNeo4jEnc = encrypt('neo4j-test-password');
const validModelKeyEnc = encrypt('model-test-key');

class MockQueryBuilder {
    constructor(tableName) {
        this.tableName = tableName;
        this.filters = [];
        this.selectFields = null;
        this.insertData = null;
        this.updateData = null;
        this.isSingle = false;
        this.isMaybeSingle = false;
        this.isDelete = false;
        this.isHead = false;
        this.countMode = null;
        this.orderField = null;
        this.orderAsc = true;
        this.limitVal = null;
    }

    select(fields, opts) {
        this.selectFields = fields;
        if (opts && opts.count) this.countMode = opts.count;
        if (opts && opts.head) this.isHead = true;
        return this;
    }
    eq(field, value) { this.filters.push({ field, value }); return this; }
    in(field, values) { this.filters.push({ field, values, isIn: true }); return this; }
    gte(field, value) { this.filters.push({ field, value, isGte: true }); return this; }
    lte(field, value) { this.filters.push({ field, value, isLte: true }); return this; }
    lt(field, value) { this.filters.push({ field, value, isLt: true }); return this; }
    single() { this.isSingle = true; return this; }
    maybeSingle() { this.isMaybeSingle = true; return this; }
    insert(data) { this.insertData = data; return this; }
    update(data) { this.updateData = data; return this; }
    delete() { this.isDelete = true; return this; }
    order(field, opts) { this.orderField = field; this.orderAsc = !opts || opts.ascending !== false; return this; }
    limit(val) { this.limitVal = val; return this; }
    head() { this.isHead = true; return this; }

    _matches(item) {
        return this.filters.every(f => {
            if (f.isIn) return f.values.includes(item[f.field]);
            if (f.isGte) return item[f.field] >= f.value;
            if (f.isLte) return item[f.field] <= f.value;
            if (f.isLt) return item[f.field] < f.value;
            return item[f.field] === f.value;
        });
    }

    async then(resolve) {
        try {
            let result = { data: null, error: null };
            const table = mockDb[this.tableName] || (mockDb[this.tableName] = []);

            if (this.isDelete) {
                mockDb[this.tableName] = table.filter(item => !this._matches(item));
                result.data = [];
            } else if (this.insertData) {
                const items = Array.isArray(this.insertData) ? this.insertData : [this.insertData];
                const inserted = items.map(item => {
                    const newItem = {
                        id: item.id || `id-${Math.random().toString(36).slice(2, 10)}`,
                        created_at: new Date().toISOString(),
                        ...item
                    };
                    table.push(newItem);
                    return newItem;
                });
                result.data = Array.isArray(this.insertData) ? inserted : inserted[0];
                // Si hay un `.single()` tras el insert, devolver el primer elemento
                if (this.isSingle) result.data = inserted[0];
            } else if (this.updateData) {
                const updated = [];
                table.forEach(item => {
                    if (this._matches(item)) {
                        Object.assign(item, this.updateData);
                        updated.push(item);
                    }
                });
                result.data = this.isSingle ? (updated[0] || null) : updated;
            } else {
                let filtered = table.filter(item => this._matches(item));
                if (this.orderField) {
                    filtered = filtered.sort((a, b) => {
                        const av = a[this.orderField], bv = b[this.orderField];
                        return this.orderAsc ? (av > bv ? 1 : -1) : (av < bv ? 1 : -1);
                    });
                }
                if (this.limitVal) filtered = filtered.slice(0, this.limitVal);
                if (this.isHead && this.countMode) {
                    // PostgREST: { data: null, count: N } para count queries
                    result.data = null;
                    result.count = filtered.length;
                } else if (this.isSingle || this.isMaybeSingle) {
                    result.data = filtered[0] || null;
                } else {
                    result.data = filtered;
                }
            }
            resolve(result);
        } catch (err) {
            resolve({ data: null, error: err });
        }
    }
}

const rpcHandlers = {
    'atomic_create_escrow_hold': async (p) => {
        const existing = mockDb.escrow_holds.find(h => h.idempotency_key === p.p_idempotency_key);
        if (existing) {
            return {
                success: true,
                already_processed: existing.status === 'settled',
                in_progress: existing.status !== 'settled',
                status: existing.status,
                hold: existing
            };
        }
        const user = mockDb.users.find(u => u.id === p.p_user_id);
        if (!user) return { success: false, error: 'Usuario no encontrado' };
        if (user.credits < p.p_amount) return { success: false, error: 'CRÉDITOS_INSUFICIENTES' };
        user.credits -= p.p_amount;
        const hold = {
            id: `hold-${Math.random().toString(36).slice(2, 10)}`,
            user_id: p.p_user_id,
            // p_amount está en CENTAVOS → amount y amount_cents coinciden
            amount: p.p_amount,
            amount_cents: p.p_amount,
            status: 'held',
            description: p.p_description,
            idempotency_key: p.p_idempotency_key || null,
            response_payload: null,
            created_at: new Date().toISOString()
        };
        mockDb.escrow_holds.push(hold);
        return { success: true, already_processed: false, hold };
    },
    'atomic_settle_chat_escrow_with_fee': async (p) => {
        const hold = mockDb.escrow_holds.find(h => h.id === p.p_escrow_id);
        if (!hold || hold.status !== 'held') return { success: false, error: 'Escrow not found or already settled' };
        const refundCents = hold.amount_cents - p.p_real_cost_cents;
        const consumer = mockDb.users.find(u => u.id === hold.user_id);
        // credits están en CENTAVOS → el refund se suma sin dividir por 100
        if (consumer && refundCents > 0) consumer.credits += refundCents;
        const creator = mockDb.users.find(u => u.id === 'u-creator');
        if (creator) creator.credits += (p.p_real_cost_cents - p.p_platform_fee_cents);
        hold.status = 'settled';
        hold.settled_at = new Date().toISOString();
        if (p.p_response_payload) hold.response_payload = p.p_response_payload;
        return { success: true, refund_cents: refundCents };
    },
    'atomic_refund_escrow_hold': async (p) => {
        const hold = mockDb.escrow_holds.find(h => h.id === p.p_hold_id);
        if (!hold) return { success: false, error: 'Hold not found' };
        const user = mockDb.users.find(u => u.id === hold.user_id);
        if (user) user.credits += hold.amount_cents;
        hold.status = 'expired_refunded';
        return { success: true, refunded: hold.amount_cents };
    },
    'atomic_lock_campaign_funds': async (p) => {
        const user = mockDb.users.find(u => u.id === p.p_creator_id);
        if (!user || user.credits < p.p_amount) return { success: false, message: 'Saldo insuficiente' };
        user.credits -= p.p_amount;
        const campaign = mockDb.campaigns.find(c => c.id === p.p_campaign_id);
        if (campaign) { campaign.locked_pool = p.p_amount; campaign.status = 'active'; }
        return { success: true, locked_amount: p.p_amount };
    },
    'atomic_settle_campaign': async (p) => {
        const campaign = mockDb.campaigns.find(c => c.id === p.p_campaign_id && c.creator_id === p.p_creator_id
            && ['active', 'evaluating', 'settling'].includes(c.status));
        if (!campaign) return { success: false, message: 'Campaña no encontrada, sin ownership o ya finalizada' };
        const dists = p.p_distributions || [];
        for (const d of dists) {
            const user = mockDb.users.find(u => u.id === d.user_id);
            if (user) user.credits += d.amount;
        }
        if (p.p_refund > 0) {
            const creator = mockDb.users.find(u => u.id === p.p_creator_id);
            if (creator) creator.credits += p.p_refund;
        }
        campaign.locked_pool = 0;
        campaign.status = 'ended';
        campaign.updated_at = new Date().toISOString();
        return { success: true, campaign_id: p.p_campaign_id };
    },
    'claim_job_atomic': async () => ({ data: null, error: null }),
};

jest.mock('../lib/supabase', () => {
    const supabaseMock = {
        auth: { getUser: jest.fn() },
        from: jest.fn((tableName) => new MockQueryBuilder(tableName)),
        rpc: jest.fn(async (fnName, params) => {
            const handler = rpcHandlers[fnName];
            if (!handler) return { data: null, error: { message: `RPC ${fnName} not mocked` } };
            const data = await handler(params || {});
            return { data, error: null };
        }),
        __mockDb: mockDb
    };
    return supabaseMock;
});

const supabase = require('../lib/supabase');

// Limpieza entre tests
const resetDb = () => {
    mockDb.users = [
        { id: 'u-creator', credits: 100 },
        { id: 'u-consumer', credits: 10 },
        { id: 'u-contributor', credits: 5 }
    ];
    mockDb.rag_nodes.length = 0;
    mockDb.rag_configs.length = 0;
    mockDb.rag_evaluation_models.length = 0;
    mockDb.rag_evaluation_results.length = 0;
    mockDb.campaigns.length = 0;
    mockDb.contributions.length = 0;
    mockDb.escrow_holds.length = 0;
    mockDb.transactions.length = 0;
    mockDb.job_queue.length = 0;
    mockDb.notifications.length = 0;
};

const seedRag = (ragId = 'rag-1', pricingModel = 'paid', pricePerCall = 2.0) => {
    mockDb.rag_nodes.push({
        id: ragId, title: 'RAG Test', creator_id: 'u-creator', top_k: 5,
        db_engine: 'Neo4j', status: 'online', visibility: 'public'
    });
    mockDb.rag_configs.push({
        rag_id: ragId, inference_model: 'gemini-2.5-pro', embedding_model: 'text-embedding-3-large',
        top_k: 5, neo4j_uri: 'bolt://localhost:7687', neo4j_user: 'neo4j', neo4j_password_enc: validNeo4jEnc,
        advanced: { pricingModel, pricePerCall }
    });
};

const seedEvalModel = (ragId = 'rag-1', modelId = 'model-1') => {
    mockDb.rag_evaluation_models.push({
        id: modelId, resource_id: ragId, resource_type: 'rag',
        provider: 'deepseek', model_name: 'deepseek-chat', api_key_enc: validModelKeyEnc
    });
    mockDb.rag_configs.find(c => c.rag_id === ragId).reference_model_id = modelId;
};

// ── 1. Idempotencia del chat pago ─────────────────────────────────────────────
describe('Smoke — Escrow atómico e idempotencia del chat pago', () => {
    let EscrowRepository;

    beforeAll(() => { EscrowRepository = require('../repositories/EscrowRepository'); });
    beforeEach(() => {
        resetDb();
        // El flujo de escrow opera en CENTAVOS: u-consumer empieza con 1000c = $10.
        // (El resto de describe de este archivo usa dólares para campañas).
        mockDb.users.find(u => u.id === 'u-consumer').credits = 1000;
    });

    test('createHold nuevo debita y retorna hold con already_processed=false', async () => {
        seedRag();
        // createHold recibe CENTAVOS: 2.0 USD = 200 centavos
        const result = await EscrowRepository.createHold('u-consumer', 200, 'rag-1', 'test', 'key-1');
        expect(result.success).toBe(true);
        expect(result.already_processed).toBe(false);
        expect(result.hold.status).toBe('held');
        expect(mockDb.users.find(u => u.id === 'u-consumer').credits).toBe(800);
    });

    test('createHold con misma key en vuelo retorna in_progress sin doble débito', async () => {
        seedRag();
        await EscrowRepository.createHold('u-consumer', 200, 'rag-1', 'test', 'key-dup');
        const second = await EscrowRepository.createHold('u-consumer', 200, 'rag-1', 'test', 'key-dup');
        expect(second.in_progress).toBe(true);
        expect(second.already_processed).toBe(false);
        expect(mockDb.users.find(u => u.id === 'u-consumer').credits).toBe(800);
    });

    test('createHold con saldo insuficiente lanza 402 (data.success=false)', async () => {
        seedRag();
        mockDb.users.find(u => u.id === 'u-consumer').credits = 50; // 50c < 200c
        await expect(EscrowRepository.createHold('u-consumer', 200, 'rag-1', 'test', 'key-pobre'))
            .rejects.toThrow('Créditos insuficientes');
    });

    test('settleHold cachea response_payload y reembolsa sobrante', async () => {
        seedRag();
        // 2.0 USD = 200 centavos debitados; realCost = 150 centavos → refund 50
        const hold = await EscrowRepository.createHold('u-consumer', 200, 'rag-1', 'test');
        const payload = { answer: 'respuesta cacheada', data: { x: 1 } };
        const settled = await EscrowRepository.settleHold(
            hold.hold.id, 'u-consumer', 150, 'rag-1', 15, payload
        );
        expect(settled.success).toBe(true);
        const stored = mockDb.escrow_holds.find(h => h.id === hold.hold.id);
        expect(stored.status).toBe('settled');
        expect(stored.response_payload).toEqual(payload);
        // 1000c - 200c (debitado) + 50c (refund) = 850c
        expect(mockDb.users.find(u => u.id === 'u-consumer').credits).toBe(850);
    });

    test('settleHold con RPC success=false propaga error (no éxito fantasma)', async () => {
        seedRag();
        // Hold inexistente → la RPC devuelve success:false
        await expect(EscrowRepository.settleHold('no-existe', 'u-consumer', 150, 'rag-1', 15, {}))
            .rejects.toThrow();
    });
});

// ── 2. Ciclo de vida de campaña ───────────────────────────────────────────────
describe('Smoke — Ciclo de vida de campaña y liquidación', () => {
    let CampaignService;

    beforeAll(() => { CampaignService = require('../services/CampaignService'); });
    beforeEach(resetDb);

    test('createCampaign copia reference_model_id desde rag_configs', async () => {
        seedRag();
        seedEvalModel('rag-1', 'model-ref-1');
        const campaign = await CampaignService.createCampaign({
            ragId: 'rag-1', startDate: new Date(Date.now() - 86400000).toISOString(),
            endDate: new Date(Date.now() + 86400000).toISOString(),
            prizePool: 50, requestorId: 'u-creator'
        });
        expect(campaign.reference_model_id).toBe('model-ref-1');
    });

    test('settleCampaign desde evaluating transiciona a ended y distribuye', async () => {
        seedRag();
        seedEvalModel('rag-1', 'model-ref-2');
        const campaign = await CampaignService.createCampaign({
            ragId: 'rag-1', startDate: new Date(Date.now() - 2 * 86400000).toISOString(),
            endDate: new Date(Date.now() - 86400000).toISOString(),
            prizePool: 100, requestorId: 'u-creator'
        });
        // Simular que la campaña quedó en 'evaluating' (expiró y el cron la marcó)
        mockDb.campaigns.find(c => c.id === campaign.id).status = 'evaluating';

        // Contribución aprobada con el modelo de referencia
        mockDb.contributions.push({
            id: 'contrib-1', rag_id: 'rag-1', user_id: 'u-contributor', campaign_id: campaign.id,
            status: 'approved', delta_q: 0.8, evaluation_model_id: 'model-ref-2',
            created_at: new Date(Date.now() - 1.5 * 86400000).toISOString()
        });

        const result = await CampaignService.settleCampaign(campaign.id, null);
        expect(result.status).toBe('ended');
        const stored = mockDb.campaigns.find(c => c.id === campaign.id);
        expect(stored.status).toBe('ended');
        // El contribuidor recibió 100 créditos (100% del pool)
        expect(mockDb.users.find(u => u.id === 'u-contributor').credits).toBe(105);
    });

    test('settleCampaign con reference_model_id null no filtra por evaluation_model_id (campañas pre-feature)', async () => {
        seedRag();
        const campaign = await CampaignService.createCampaign({
            ragId: 'rag-1', startDate: new Date(Date.now() - 2 * 86400000).toISOString(),
            endDate: new Date(Date.now() - 86400000).toISOString(),
            prizePool: 100, requestorId: 'u-creator'
        });
        // reference_model_id null (pre-feature)
        mockDb.campaigns.find(c => c.id === campaign.id).reference_model_id = null;
        mockDb.campaigns.find(c => c.id === campaign.id).status = 'active';

        // Contribución sin evaluation_model_id (huérfana de épocas anteriores)
        mockDb.contributions.push({
            id: 'contrib-legacy', rag_id: 'rag-1', user_id: 'u-contributor', campaign_id: campaign.id,
            status: 'approved', delta_q: 0.5, evaluation_model_id: null,
            created_at: new Date(Date.now() - 1.5 * 86400000).toISOString()
        });

        const result = await CampaignService.settleCampaign(campaign.id, null);
        expect(result.status).toBe('ended');
        expect(mockDb.users.find(u => u.id === 'u-contributor').credits).toBe(105);
    });
});

// ── 3. Handler reevaluate-campaign ────────────────────────────────────────────
describe('Smoke — Handler reevaluate-campaign (JobQueueService)', () => {
    let JobQueueService;

    beforeAll(() => {
        jest.mock('../repositories/BenchmarkRepository', () => ({
            getBenchmarkByRagId: jest.fn(async () => ({
                id: 'bench-1',
                testCases: [{ id: 'tc-1', question: 'P1', groundTruth: 'R1' }]
            }))
        }));
        jest.mock('../services/RagasEvaluationService', () => {
            const actual = jest.requireActual('../services/RagasEvaluationService');
            return {
                ...actual,
                evaluateAndPersist: jest.fn(async (ragId, neo4jConfig, opts, benchmark) => {
                    return {
                        metrics: { faithfulness: 0.8, answerRelevance: 0.7, contextPrecision: 0.6, contextRecall: 0.5 },
                        deltaQ: 0.1,
                        details: [],
                        usageTracker: {},
                        evaluatedAt: new Date().toISOString(),
                        evaluationResultId: 'eval-result-1'
                    };
                })
            };
        });
        JobQueueService = require('../services/JobQueueService');
    });

    beforeEach(resetDb);

    test('ejecuta reevaluación, persiste final_evaluation_id y liquida', async () => {
        seedRag();
        seedEvalModel('rag-1', 'model-ref-3');
        mockDb.campaigns.push({
            id: 'camp-reeval', rag_id: 'rag-1', creator_id: 'u-creator',
            start_date: new Date(Date.now() - 2 * 86400000).toISOString(),
            end_date: new Date(Date.now() - 86400000).toISOString(),
            prize_pool: 50, locked_pool: 50, status: 'evaluating',
            created_at: new Date().toISOString(), updated_at: new Date(Date.now() - 3600000).toISOString()
        });

        const handler = JobQueueService.__getHandler('reevaluate-campaign');
        expect(handler).toBeDefined();

        await handler({ campaignId: 'camp-reeval', ragId: 'rag-1' });

        const stored = mockDb.campaigns.find(c => c.id === 'camp-reeval');
        expect(stored.final_evaluation_id).toBe('eval-result-1');
        expect(stored.status).toBe('ended');
    });
});

// ── 4. Anti-gaming con zombies ────────────────────────────────────────────────
describe('Smoke — Anti-gaming (ContributionService)', () => {
    let ContributionService;

    beforeAll(() => { ContributionService = require('../services/ContributionService'); });
    beforeEach(resetDb);

    test('5 pendientes recientes → 429; zombies de >15 min no bloquean', async () => {
        seedRag();
        mockDb.campaigns.push({
            id: 'camp-activa', rag_id: 'rag-1', creator_id: 'u-creator',
            start_date: new Date(Date.now() - 3600000).toISOString(),
            end_date: new Date(Date.now() + 3600000).toISOString(),
            status: 'active'
        });
        // 5 pendientes recientes
        for (let i = 0; i < 5; i++) {
            mockDb.contributions.push({
                id: `recent-${i}`, rag_id: 'rag-1', user_id: 'u-contributor',
                campaign_id: 'camp-activa', status: 'pending',
                created_at: new Date(Date.now() - 60000).toISOString()
            });
        }
        await expect(ContributionService.submitContribution('rag-1', { correction: 'x' }, 'u-contributor'))
            .rejects.toThrow('Límite de contribuciones en espera alcanzado.');
    });

    test('5 zombies (>15 min) no bloquean al usuario', async () => {
        seedRag();
        mockDb.campaigns.push({
            id: 'camp-activa-2', rag_id: 'rag-1', creator_id: 'u-creator',
            start_date: new Date(Date.now() - 3600000).toISOString(),
            end_date: new Date(Date.now() + 3600000).toISOString(),
            status: 'active'
        });
        for (let i = 0; i < 5; i++) {
            mockDb.contributions.push({
                id: `zombie-${i}`, rag_id: 'rag-1', user_id: 'u-contributor',
                campaign_id: 'camp-activa-2', status: 'pending',
                created_at: new Date(Date.now() - 30 * 60000).toISOString()
            });
        }
        const result = await ContributionService.submitContribution('rag-1', { correction: 'x' }, 'u-contributor');
        expect(result).toBeDefined();
        expect(result.status).toBe('pending');
    });
});

// ── 5. Sanitización ───────────────────────────────────────────────────────────
describe('Smoke — Sanitización de credenciales', () => {
    const { sanitizeRagNode } = require('../services/RagSanitizer');

    test('elimina neo4j_password_enc, pinecone_api_key_enc y advanced.*Model keys', () => {
        const rag = {
            id: 'rag-1',
            config: {
                rag_id: 'rag-1',
                neo4j_password_enc: 'secret',
                pinecone_api_key_enc: 'secret2',
                advanced: {
                    neo4jPasswordEnc: 'secret3',
                    inferenceModel: { model: 'x', apiKey: 'k1', api_key_enc: 'e1' },
                    embeddingModel: { model: 'y', apiKey: 'k2' },
                    judgeModel: { model: 'z', api_key_enc: 'e3' }
                }
            }
        };

        // Vista no-owner (whitelist mínima): los sub-modelos `advanced.*Model` se eliminan por completo.
        const sanitized = sanitizeRagNode(rag);
        expect(sanitized.config.neo4j_password_enc).toBeUndefined();
        expect(sanitized.config.pinecone_api_key_enc).toBeUndefined();
        expect(sanitized.config.advanced.neo4jPasswordEnc).toBeUndefined();
        expect(sanitized.config.advanced.inferenceModel).toBeUndefined();
        expect(sanitized.config.advanced.embeddingModel).toBeUndefined();
        expect(sanitized.config.advanced.judgeModel).toBeUndefined();

        // Vista owner: conserva la estructura `advanced.*Model` pero jamás sus API Keys.
        const ownerSanitized = sanitizeRagNode(rag, { isOwner: true });
        expect(ownerSanitized.config.advanced.inferenceModel.model).toBe('x');
        expect(ownerSanitized.config.advanced.inferenceModel.apiKey).toBeUndefined();
        expect(ownerSanitized.config.advanced.inferenceModel.api_key_enc).toBeUndefined();
        expect(ownerSanitized.config.advanced.embeddingModel.apiKey).toBeUndefined();
        expect(ownerSanitized.config.advanced.judgeModel.api_key_enc).toBeUndefined();
    });
});

// ── 6. CampaignReconciliationService ─────────────────────────────────────────
describe('Smoke — CampaignReconciliationService (3 ramas)', () => {
    let ReconciliationService, JobQueueServiceSpy;

    beforeAll(() => {
        jest.mock('../services/JobQueueService', () => ({
            enqueue: jest.fn(async () => 'job-id')
        }));
        ReconciliationService = require('../services/CampaignReconciliationService');
        JobQueueServiceSpy = require('../services/JobQueueService');
    });

    beforeEach(() => {
        resetDb();
        JobQueueServiceSpy.enqueue.mockClear();
    });

    test('campaña expirada → evaluating + enqueue; atascada 15-30min → re-enqueue con updated_at; >30min → fallback', async () => {
        seedRag();
        const now = Date.now();
        // 1 expirada activa
        mockDb.campaigns.push({
            id: 'c-expired', rag_id: 'rag-1', creator_id: 'u-creator', status: 'active',
            end_date: new Date(now - 60000).toISOString(),
            updated_at: new Date(now - 60000).toISOString()
        });
        // 1 atascada 20 min en evaluating
        mockDb.campaigns.push({
            id: 'c-stuck-20', rag_id: 'rag-1', creator_id: 'u-creator', status: 'evaluating',
            end_date: new Date(now - 2 * 3600000).toISOString(),
            updated_at: new Date(now - 20 * 60000).toISOString()
        });
        // 1 atascada >30 min en evaluating
        mockDb.campaigns.push({
            id: 'c-stuck-40', rag_id: 'rag-1', creator_id: 'u-creator', status: 'evaluating',
            end_date: new Date(now - 2 * 3600000).toISOString(),
            updated_at: new Date(now - 40 * 60000).toISOString()
        });

        await ReconciliationService.reconcileCampaigns();

        // Rama 1: expirada → evaluating + enqueue
        expect(mockDb.campaigns.find(c => c.id === 'c-expired').status).toBe('evaluating');
        // Rama 2: atascada 20 min → re-enqueue (updated_at reset → ya no cae en 15-30)
        const stuck20 = mockDb.campaigns.find(c => c.id === 'c-stuck-20');
        expect(stuck20.updated_at > new Date(now - 19 * 60000).toISOString()).toBe(true);
        // Rama 3: atascada 40 min → settle fallback (ended)
        expect(mockDb.campaigns.find(c => c.id === 'c-stuck-40').status).toBe('ended');

        // enqueue llamado para c-expired y c-stuck-20 (2 veces)
        expect(JobQueueServiceSpy.enqueue).toHaveBeenCalledTimes(2);
    });
});
