'use strict';

process.env.NODE_ENV = 'test';

const {
    ICampaignState,
    InactiveCampaignState,
    ActiveCampaignState,
    EvaluatingCampaignState,
    SettlingCampaignState,
    EndedCampaignState,
    CampaignStateFactory,
} = require('../services/campaign/CampaignStates');
const {
    DeltaQProportionalDustRefundStrategy,
} = require('../services/campaign/DeltaQProportionalDustRefundStrategy');
const {
    RagCompetitionBadgeObserver,
    PayoutNotificationObserver,
    ReevaluationJobObserver,
} = require('../services/campaign/CampaignObservers');
const {
    LockCampaignFundsCommand,
    SettleCampaignCommand,
    RefundExpiredHoldCommand,
} = require('../services/campaign/EscrowCommands');
const { CampaignRepository } = require('../repositories/CampaignRepository');
const { ControlGestionarCampanaEscrow } = require('../controls/control_GestionarCampanaEscrow');

/**
 * Helper: crea un cliente Supabase in-memory mockeado que soporta
 * `campaigns`, `rag_nodes`, `rag_configs`, `contributions`, `notifications`,
 * `campaign_settlement_ledger` y RPCs v2 con verificación exacta de parámetros.
 */
function createMockSupabase(initialDb = {}) {
    const db = {
        rag_nodes: initialDb.rag_nodes || [
            { id: 'rag-cu04', creator_id: 'creator-1', title: 'CU04 RAG', is_competition: false, competition_prize: null },
        ],
        rag_configs: initialDb.rag_configs || [
            { rag_id: 'rag-cu04', reference_model_id: 'model-ref-cu04' },
        ],
        campaigns: initialDb.campaigns || [],
        contributions: initialDb.contributions || [],
        notifications: initialDb.notifications || [],
        campaign_settlement_ledger: initialDb.campaign_settlement_ledger || [],
    };

    class QueryBuilder {
        constructor(table) {
            this.table = table;
            this.filters = [];
            this.gteFilters = [];
            this.lteFilters = [];
            this.insertPayload = null;
            this.updatePayload = null;
            this.isDelete = false;
            this.isSingle = false;
            this.isMaybeSingle = false;
        }

        select() { return this; }
        eq(col, val) { this.filters.push({ col, val }); return this; }
        in(col, vals) { this.filters.push({ col, vals, isIn: true }); return this; }
        gte(col, val) { this.gteFilters.push({ col, val }); return this; }
        lte(col, val) { this.lteFilters.push({ col, val }); return this; }
        insert(payload) { this.insertPayload = payload; return this; }
        update(payload) { this.updatePayload = payload; return this; }
        delete() { this.isDelete = true; return this; }
        single() { this.isSingle = true; return this; }
        maybeSingle() { this.isMaybeSingle = true; return this; }

        _matches(row) {
            for (const f of this.filters) {
                if (f.isIn) {
                    if (!f.vals.includes(row[f.col])) return false;
                } else if (row[f.col] !== f.val) {
                    return false;
                }
            }
            for (const f of this.gteFilters) {
                if (row[f.col] < f.val) return false;
            }
            for (const f of this.lteFilters) {
                if (row[f.col] > f.val) return false;
            }
            return true;
        }

        async then(resolve) {
            if (!db[this.table]) db[this.table] = [];
            const rows = db[this.table];

            if (this.isDelete) {
                db[this.table] = rows.filter((r) => !this._matches(r));
                return resolve({ data: [], error: null });
            }

            if (this.insertPayload) {
                const items = Array.isArray(this.insertPayload) ? this.insertPayload : [this.insertPayload];
                const created = items.map((item, idx) => {
                    const row = {
                        id: item.id || `${this.table}-${rows.length + idx + 1}`,
                        created_at: new Date().toISOString(),
                        ...item,
                    };
                    rows.push(row);
                    return row;
                });
                const out = Array.isArray(this.insertPayload) ? created : created[0];
                return resolve({ data: out, error: null });
            }

            if (this.updatePayload) {
                const updated = [];
                for (const row of rows) {
                    if (this._matches(row)) {
                        Object.assign(row, this.updatePayload);
                        updated.push(row);
                    }
                }
                if (this.isSingle) {
                    return resolve({
                        data: updated[0] || null,
                        error: updated.length === 0 ? { code: 'PGRST116', message: 'No rows updated' } : null,
                    });
                }
                return resolve({ data: updated, error: null });
            }

            const matched = rows.filter((r) => this._matches(r));
            if (this.isSingle) {
                return resolve({
                    data: matched[0] || null,
                    error: matched.length === 0 ? { code: 'PGRST116', message: 'No rows found' } : null,
                });
            }
            if (this.isMaybeSingle) {
                return resolve({ data: matched[0] || null, error: null });
            }
            return resolve({ data: matched, error: null });
        }
    }

    const rpc = jest.fn(async (fnName, params) => {
        if (fnName === 'atomic_lock_campaign_funds') {
            const camp = db.campaigns.find((c) => c.id === params.p_campaign_id);
            if (!camp) return { data: { success: false, message: 'La campaña no existe.' }, error: null };
            camp.locked_pool = params.p_amount;
            camp.status = 'active';
            camp.state_version = (camp.state_version || 1) + 1;
            return { data: { success: true, transaction_id: 'tx-lock-1', balance_after: 400 }, error: null };
        }
        if (fnName === 'atomic_settle_campaign') {
            const camp = db.campaigns.find((c) => c.id === params.p_campaign_id);
            if (!camp || !['active', 'scheduled', 'evaluating', 'settling'].includes(camp.status)) {
                return { data: { success: false, message: 'La campaña no está en estado liquidable.' }, error: null };
            }
            const totalDistributed = (params.p_distributions || []).reduce((s, d) => s + Number(d.amount || 0), 0);
            if (totalDistributed + Number(params.p_refund || 0) > Number(camp.locked_pool || 0)) {
                return { data: { success: false, message: 'Violación de conservación de fondos' }, error: null };
            }
            const ledgerRow = {
                id: 'ledger-1',
                campaign_id: params.p_campaign_id,
                idempotency_key: params.p_idempotency_key,
                strategy_used: params.p_strategy,
                locked_pool_before: camp.locked_pool,
                total_distributed: totalDistributed,
                creator_refund: params.p_refund,
                distributions_snapshot: params.p_distributions,
                settled_by: params.p_settled_by,
                created_at: new Date().toISOString(),
            };
            db.campaign_settlement_ledger.push(ledgerRow);
            camp.locked_pool = 0;
            camp.status = 'ended';
            camp.settled_at = new Date().toISOString();
            camp.state_version = (camp.state_version || 1) + 1;
            return {
                data: {
                    success: true,
                    settlement_id: ledgerRow.id,
                    total_distributed: totalDistributed,
                    creator_refund: params.p_refund,
                },
                error: null,
            };
        }
        if (fnName === 'atomic_refund_escrow_hold') {
            return { data: { success: true, hold_id: params.p_hold_id }, error: null };
        }
        return { data: null, error: { message: `Unknown RPC ${fnName}` } };
    });

    return {
        from: jest.fn((table) => new QueryBuilder(table)),
        rpc,
        __db: db,
    };
}

describe('Phase 2 — CU04: ICampaignState (5 estados concretos)', () => {
    test('verifica capacidades (canLockFunds, canEvaluate, canSettle) en los 5 estados', () => {
        const inactive = new InactiveCampaignState();
        const active = new ActiveCampaignState();
        const evaluating = new EvaluatingCampaignState();
        const settling = new SettlingCampaignState();
        const ended = new EndedCampaignState();

        expect(inactive).toBeInstanceOf(ICampaignState);
        expect(inactive.getStateName()).toBe('inactive');
        expect(inactive.canLockFunds()).toBe(true);
        expect(inactive.canEvaluate()).toBe(false);
        expect(inactive.canSettle()).toBe(false);

        expect(active.getStateName()).toBe('active');
        expect(active.canLockFunds()).toBe(false);
        expect(active.canEvaluate()).toBe(true);
        expect(active.canSettle()).toBe(true);

        expect(evaluating.getStateName()).toBe('evaluating');
        expect(evaluating.canLockFunds()).toBe(false);
        expect(evaluating.canEvaluate()).toBe(false);
        expect(evaluating.canSettle()).toBe(true);

        expect(settling.getStateName()).toBe('settling');
        expect(settling.canLockFunds()).toBe(false);
        expect(settling.canEvaluate()).toBe(false);
        expect(settling.canSettle()).toBe(true);

        expect(ended.getStateName()).toBe('ended');
        expect(ended.canLockFunds()).toBe(false);
        expect(ended.canEvaluate()).toBe(false);
        expect(ended.canSettle()).toBe(false);
    });

    test('permite todas las transiciones válidas del ciclo de vida completo', () => {
        const campaign = { id: 'c1', status: 'inactive', setState: jest.fn() };

        let state = CampaignStateFactory.fromStatus('inactive');
        state = state.nextState(campaign, 'active');
        expect(state).toBeInstanceOf(ActiveCampaignState);
        expect(campaign.status).toBe('active');

        state = state.nextState(campaign, 'evaluating');
        expect(state).toBeInstanceOf(EvaluatingCampaignState);
        expect(campaign.status).toBe('evaluating');

        state = state.nextState(campaign, 'settling');
        expect(state).toBeInstanceOf(SettlingCampaignState);
        expect(campaign.status).toBe('settling');

        state = state.nextState(campaign, 'ended');
        expect(state).toBeInstanceOf(EndedCampaignState);
        expect(campaign.status).toBe('ended');
        expect(campaign.setState).toHaveBeenCalledTimes(4);

        // También permite atajo active -> settling e inactive -> scheduled
        const camp2 = { id: 'c2', status: 'inactive' };
        let s2 = new InactiveCampaignState().nextState(camp2, 'scheduled');
        expect(s2.getStateName()).toBe('scheduled');
        s2 = s2.nextState(camp2, 'settling');
        expect(s2).toBeInstanceOf(SettlingCampaignState);
    });

    test('rechaza transiciones ilegales con statusCode 409', () => {
        const invalidPairs = [
            ['inactive', 'evaluating'],
            ['inactive', 'settling'],
            ['inactive', 'ended'],
            ['active', 'inactive'],
            ['active', 'ended'],
            ['evaluating', 'active'],
            ['evaluating', 'ended'],
            ['settling', 'active'],
            ['settling', 'evaluating'],
            ['ended', 'active'],
            ['ended', 'settling'],
            ['ended', 'inactive'],
        ];

        for (const [from, to] of invalidPairs) {
            const state = CampaignStateFactory.fromStatus(from);
            const campaign = { id: 'c-invalid', status: from };
            expect(() => state.nextState(campaign, to)).toThrow(/Transición ilegal/);
            try {
                state.nextState(campaign, to);
            } catch (err) {
                expect(err.statusCode).toBe(409);
            }
            expect(campaign.status).toBe(from);
        }

        expect(() => CampaignStateFactory.fromStatus('unknown_state')).toThrow(/Estado de campaña desconocido/);
    });
});

describe('Phase 2 — CU04: DeltaQProportionalDustRefundStrategy (conservación exacta de fondos)', () => {
    const strategy = new DeltaQProportionalDustRefundStrategy();

    test('conserva exactamente sum(payouts) + refund === locked_budget en casos extremos de redondeo/dust', () => {
        const cases = [
            {
                name: '3 iguales sobre 100 (dust = 1)',
                budget: 100,
                contributions: [
                    { user_id: 'u1', delta_q: 1 },
                    { user_id: 'u2', delta_q: 1 },
                    { user_id: 'u3', delta_q: 1 },
                ],
                expectedRefund: 1,
            },
            {
                name: '7 iguales sobre 100 (dust = 2)',
                budget: 100,
                contributions: Array.from({ length: 7 }, (_, i) => ({ user_id: `u${i}`, delta_q: 0.1 })),
                expectedRefund: 2,
            },
            {
                name: '3 iguales sobre 1 crédito (todo va a dust refund = 1)',
                budget: 1,
                contributions: [
                    { user_id: 'u1', delta_q: 0.5 },
                    { user_id: 'u2', delta_q: 0.5 },
                    { user_id: 'u3', delta_q: 0.5 },
                ],
                expectedRefund: 1,
            },
            {
                name: 'primo 997 con deltas desiguales muy pequeños',
                budget: 997,
                contributions: [
                    { user_id: 'u1', delta_q: 0.001 },
                    { user_id: 'u2', delta_q: 0.002 },
                    { user_id: 'u3', delta_q: 0.003 },
                    { user_id: 'u4', delta_q: 0.007 },
                    { user_id: 'u1', delta_q: 0.004 }, // agrega sobre u1
                ],
            },
            {
                name: 'budget float 50.9 truncado a 50 con contribuciones negativas/NaN ignoradas',
                budget: 50.9,
                contributions: [
                    { user_id: 'u1', delta_q: '0.25' },
                    { user_id: 'u2', delta_q: -0.9 },
                    { user_id: 'u3', delta_q: 'invalid' },
                    { user_id: 'u4', delta_q: 0.75 },
                ],
            },
        ];

        for (const tc of cases) {
            const res = strategy.calculate(tc.budget, tc.contributions);
            const intBudget = Math.floor(tc.budget);
            const sumPayouts = res.distributions.reduce((acc, d) => acc + d.amount, 0);

            expect(res.strategy).toBe('delta_q_proportional_dust_refund');
            expect(sumPayouts).toBe(res.totalAllocated);
            expect(sumPayouts + res.refund).toBe(intBudget);
            expect(res.refund).toBeGreaterThanOrEqual(0);
            if (tc.expectedRefund !== undefined) {
                expect(res.refund).toBe(tc.expectedRefund);
            }
        }
    });
});

describe('Phase 2 — CU04: Liquidación desde "settling" + RPC v2 + Observers + Errores de Lock', () => {
    test('liquida campaña ya en estado "settling" invocando atomic_settle_campaign v2, registrando ledger y notificando Observers', async () => {
        const now = Date.now();
        const mockSupabase = createMockSupabase({
            campaigns: [
                {
                    id: 'camp-settling-1',
                    rag_id: 'rag-cu04',
                    creator_id: 'creator-1',
                    reference_model_id: 'model-ref-cu04',
                    start_date: new Date(now - 3600_000).toISOString(),
                    end_date: new Date(now + 3600_000).toISOString(),
                    prize_pool: 100,
                    locked_pool: 100,
                    status: 'settling',
                    state_version: 2,
                },
            ],
            contributions: [
                {
                    id: 'contrib-a',
                    rag_id: 'rag-cu04',
                    campaign_id: 'camp-settling-1',
                    user_id: 'contrib-user-1',
                    status: 'approved',
                    delta_q: 1,
                    evaluation_model_id: 'model-ref-cu04',
                    created_at: new Date(now).toISOString(),
                    reward_settled_at: null,
                },
                {
                    id: 'contrib-b',
                    rag_id: 'rag-cu04',
                    campaign_id: 'camp-settling-1',
                    user_id: 'contrib-user-2',
                    status: 'approved',
                    delta_q: 1,
                    evaluation_model_id: 'model-ref-cu04',
                    created_at: new Date(now).toISOString(),
                    reward_settled_at: null,
                },
                {
                    id: 'contrib-c',
                    rag_id: 'rag-cu04',
                    campaign_id: 'camp-settling-1',
                    user_id: 'contrib-user-3',
                    status: 'approved',
                    delta_q: 1,
                    evaluation_model_id: 'model-ref-cu04',
                    created_at: new Date(now).toISOString(),
                    reward_settled_at: null,
                },
                // Contribución ya liquidada previamente (debe excluirse por regla anti-doble-pago)
                {
                    id: 'contrib-already-paid',
                    rag_id: 'rag-cu04',
                    campaign_id: 'camp-settling-1',
                    user_id: 'contrib-user-paid',
                    status: 'approved',
                    delta_q: 5,
                    evaluation_model_id: 'model-ref-cu04',
                    created_at: new Date(now).toISOString(),
                    reward_settled_at: new Date(now - 1000).toISOString(),
                },
            ],
        });

        const repo = new CampaignRepository(mockSupabase);
        const mockJobQueue = { enqueue: jest.fn(async () => 'job-123') };
        const badgeObserver = new RagCompetitionBadgeObserver(repo);
        const notifObserver = new PayoutNotificationObserver(repo);
        const reevalObserver = new ReevaluationJobObserver(mockJobQueue);

        const control = new ControlGestionarCampanaEscrow({
            campaignRepository: repo,
            observers: [badgeObserver, notifObserver, reevalObserver],
        });

        const result = await control.ejecutarLiquidarCampana('camp-settling-1', 'creator-1', {
            idempotencyKey: 'idem-key-cu04-001',
        });

        // 1. Conservación exacta de fondos: 33 + 33 + 33 + 1 dust = 100
        expect(result.status).toBe('ended');
        expect(result.distributed).toBe(99);
        expect(result.refunded).toBe(1);
        expect(result.distributed + result.refunded).toBe(100);

        // 2. Parámetros exactos enviados a atomic_settle_campaign v2
        expect(mockSupabase.rpc).toHaveBeenCalledWith('atomic_settle_campaign', {
            p_campaign_id: 'camp-settling-1',
            p_distributions: [
                { user_id: 'contrib-user-1', amount: 33 },
                { user_id: 'contrib-user-2', amount: 33 },
                { user_id: 'contrib-user-3', amount: 33 },
            ],
            p_creator_id: 'creator-1',
            p_refund: 1,
            p_idempotency_key: 'idem-key-cu04-001',
            p_strategy: 'delta_q_proportional_dust_refund',
            p_settled_by: 'creator-1',
        });

        // 3. Registro en campaign_settlement_ledger
        const ledger = await repo.findSettlementLedgerByCampaign('camp-settling-1');
        expect(ledger).not.toBeNull();
        expect(ledger.idempotency_key).toBe('idem-key-cu04-001');
        expect(ledger.total_distributed).toBe(99);
        expect(ledger.creator_refund).toBe(1);

        // 4. RagCompetitionBadgeObserver desactivó la competición en rag_nodes
        expect(mockSupabase.__db.rag_nodes[0].is_competition).toBe(false);
        expect(mockSupabase.__db.rag_nodes[0].competition_prize).toBeNull();

        // 5. PayoutNotificationObserver insertó 3 notificaciones en `notifications`
        expect(mockSupabase.__db.notifications).toHaveLength(3);
        expect(mockSupabase.__db.notifications[0]).toMatchObject({
            user_id: 'contrib-user-1',
            type: 'payout',
            metadata: {
                campaign_id: 'camp-settling-1',
                rag_id: 'rag-cu04',
                amount: 33,
            },
        });
    });

    test('ReevaluationJobObserver encola reevaluate-campaign al reconciliar campaña expirada', async () => {
        const now = Date.now();
        const mockSupabase = createMockSupabase({
            campaigns: [
                {
                    id: 'camp-exp-1',
                    rag_id: 'rag-cu04',
                    creator_id: 'creator-1',
                    status: 'active',
                    end_date: new Date(now - 60_000).toISOString(),
                    updated_at: new Date(now - 60_000).toISOString(),
                },
            ],
        });

        const repo = new CampaignRepository(mockSupabase);
        const mockJobQueue = { enqueue: jest.fn(async () => 'job-reeval-1') };
        const control = new ControlGestionarCampanaEscrow({
            campaignRepository: repo,
            observers: [
                new RagCompetitionBadgeObserver(repo),
                new PayoutNotificationObserver(repo),
                new ReevaluationJobObserver(mockJobQueue),
            ],
        });

        const summary = await control.reconciliarCampanasExpiradas();
        expect(summary.transitionedToEvaluating).toBe(1);
        expect(mockSupabase.__db.campaigns[0].status).toBe('evaluating');
        expect(mockJobQueue.enqueue).toHaveBeenCalledWith('reevaluate-campaign', {
            campaignId: 'camp-exp-1',
            ragId: 'rag-cu04',
        });
    });

    test('atomic_lock_campaign_funds v2 propaga { error } y ejecuta rollback eliminando campaña inactive', async () => {
        const mockSupabase = createMockSupabase();
        mockSupabase.rpc.mockResolvedValueOnce({
            data: null,
            error: { message: 'deadlock detected in atomic_lock_campaign_funds' },
        });

        const repo = new CampaignRepository(mockSupabase);
        const control = new ControlGestionarCampanaEscrow({
            campaignRepository: repo,
            observers: [new RagCompetitionBadgeObserver(repo)],
        });

        await expect(
            control.ejecutarCrearCampana(
                'rag-cu04',
                new Date().toISOString(),
                new Date(Date.now() + 86400_000).toISOString(),
                250,
                'creator-1'
            )
        ).rejects.toThrow(/Error en RPC atomic_lock_campaign_funds: deadlock detected/);

        // Verifica firma exacta v2
        expect(mockSupabase.rpc).toHaveBeenCalledWith('atomic_lock_campaign_funds', {
            p_creator_id: 'creator-1',
            p_amount: 250,
            p_campaign_id: expect.any(String),
        });

        // Verifica rollback: no debe quedar ninguna campaña huérfana en DB
        expect(mockSupabase.__db.campaigns).toHaveLength(0);
        // No se activó insignia de competición
        expect(mockSupabase.__db.rag_nodes[0].is_competition).toBe(false);
    });

    test('LockCampaignFundsCommand, SettleCampaignCommand y RefundExpiredHoldCommand validan errores y conservación', async () => {
        const mockSupabase = createMockSupabase();
        const repo = new CampaignRepository(mockSupabase);

        // LockCampaignFundsCommand rechaza monto <= 0
        const badLock = new LockCampaignFundsCommand({
            creatorId: 'creator-1',
            amount: 0,
            campaignId: 'c1',
            campaignRepository: repo,
        });
        await expect(badLock.execute()).rejects.toThrow(/mayor a 0/);

        // SettleCampaignCommand bloquea violación de conservación de fondos antes de tocar BD
        const badSettle = new SettleCampaignCommand({
            campaignId: 'c1',
            distributions: [{ user_id: 'u1', amount: 80 }],
            creatorId: 'creator-1',
            refund: 30,
            lockedPool: 100,
            campaignRepository: repo,
        });
        await expect(badSettle.execute()).rejects.toThrow(/Violación de conservación de fondos/);
        expect(mockSupabase.rpc).not.toHaveBeenCalled();

        // RefundExpiredHoldCommand invoca atomic_refund_escrow_hold con p_hold_id
        const refundCmd = new RefundExpiredHoldCommand({
            holdId: 'hold-expired-99',
            campaignRepository: repo,
        });
        const refundRes = await refundCmd.execute();
        expect(refundRes.success).toBe(true);
        expect(mockSupabase.rpc).toHaveBeenCalledWith('atomic_refund_escrow_hold', {
            p_hold_id: 'hold-expired-99',
        });
    });
});
