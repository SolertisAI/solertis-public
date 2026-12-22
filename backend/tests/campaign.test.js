"use strict";

process.env.NODE_ENV = 'test';

const request = require('supertest');
const app = require('../index');
const supabase = require('../lib/supabase');

// Forjar JWTs
const createTestJwt = (payload) => {
    const header = Buffer.from(JSON.stringify({ alg: 'RS256', typ: 'JWT' })).toString('base64url');
    const body = Buffer.from(JSON.stringify(payload)).toString('base64url');
    return header + "." + body + ".fake_signature";
};

const JWT_TECNICO = createTestJwt({ sub: '00000000-0000-0000-0000-000000000001', role: 'Tecnico', username: 'Alex_Architect' });
const JWT_OTRO = createTestJwt({ sub: '00000000-0000-0000-0000-000000000002', role: 'Tecnico', username: 'User_A' });

// Mock Supabase
jest.mock('../lib/supabase', () => {
    const mockDb = {
        users: [
            { id: '00000000-0000-0000-0000-000000000001', username: 'Alex_Architect', credits: 500 },
            { id: '00000000-0000-0000-0000-000000000002', username: 'User_A', credits: 10 },
            { id: '00000000-0000-0000-0000-000000000003', username: 'User_B', credits: 20 }
        ],
        rag_nodes: [
            { id: 'quantum-blitz-2026-rules', creator_id: '00000000-0000-0000-0000-000000000001', title: 'Quantum Blitz 2026 — Rules' }
        ],
        campaigns: [],
        contributions: [],
        transactions: []
    };

    class MockQueryBuilder {
        constructor(tableName) {
            this.tableName = tableName;
            this.filters = [];
            this.insertData = null;
            this.updateData = null;
            this.isSingle = false;
            this.isMaybeSingle = false;
            this.isDelete = false;
            this.gteVal = null;
            this.lteVal = null;
        }

        select() { return this; }
        eq(field, value) {
            this.filters.push({ field, value });
            return this;
        }
        in(field, values) {
            this.filters.push({ field, values, in: true });
            return this;
        }
        gte(field, value) {
            this.gteVal = { field, value };
            return this;
        }
        lte(field, value) {
            this.lteVal = { field, value };
            return this;
        }
        single() {
            this.isSingle = true;
            return this;
        }
        maybeSingle() {
            this.isMaybeSingle = true;
            return this;
        }
        insert(data) {
            this.insertData = data;
            return this;
        }
        update(data) {
            this.updateData = data;
            return this;
        }
        delete() {
            this.isDelete = true;
            return this;
        }
        limit(val) { return this; }

        async then(resolve) {
            try {
                let result = { data: null, error: null };
                let table = mockDb[this.tableName];
                if (!table) {
                    mockDb[this.tableName] = [];
                    table = mockDb[this.tableName];
                }

                if (this.isDelete) {
                    let remaining = [...table];
                    for (const filter of this.filters) {
                        remaining = remaining.filter(item => item[filter.field] != filter.value);
                    }
                    mockDb[this.tableName] = remaining;
                    result.data = [];
                } else if (this.insertData) {
                    const items = Array.isArray(this.insertData) ? this.insertData : [this.insertData];
                    const inserted = items.map(item => {
                        const newItem = {
                            id: item.id || "campaign-id-123",
                            created_at: new Date().toISOString(),
                            status: 'inactive',
                            ...item
                        };
                        table.push(newItem);
                        return newItem;
                    });
                    result.data = Array.isArray(this.insertData) ? inserted : inserted[0];
                } else if (this.updateData) {
                    // Update matching records (soporta filtros eq e in)
                    const updatedItems = [];
                    table.forEach(item => {
                        let match = true;
                        for (const filter of this.filters) {
                            if (filter.in) {
                                if (!filter.values.includes(item[filter.field])) match = false;
                            } else if (item[filter.field] != filter.value) {
                                match = false;
                            }
                        }
                        if (match) {
                            Object.assign(item, this.updateData);
                            updatedItems.push(item);
                        }
                    });
                    if (this.isSingle) {
                        result.data = updatedItems.length > 0 ? updatedItems[0] : null;
                    } else {
                        result.data = updatedItems;
                    }
                } else {
                    let filtered = [...table];
                    for (const filter of this.filters) {
                        if (filter.in) {
                            filtered = filtered.filter(item => filter.values.includes(item[filter.field]));
                        } else {
                            filtered = filtered.filter(item => item[filter.field] == filter.value);
                        }
                    }
                    if (this.isSingle || this.isMaybeSingle) {
                        result.data = filtered.length > 0 ? filtered[0] : null;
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

    return {
        auth: {
            getUser: jest.fn(async (token) => {
                try {
                    const parts = token.split('.');
                    const payload = JSON.parse(Buffer.from(parts[1], 'base64url').toString());
                    return { data: { user: { id: payload.sub, user_metadata: { role: payload.role } } }, error: null };
                } catch (e) {
                    return { data: { user: null }, error: new Error("Invalid token") };
                }
            })
        },
        from: jest.fn((tableName) => new MockQueryBuilder(tableName)),
        rpc: jest.fn((fnName, args) => {
            if (fnName === 'atomic_lock_campaign_funds') {
                const user = mockDb.users.find(u => u.id === args.p_creator_id);
                if (user) {
                    user.credits -= args.p_amount;
                    mockDb.transactions.push({
                        user_id: args.p_creator_id,
                        amount: -args.p_amount,
                        type: 'campaign_lock'
                    });
                    const campaign = mockDb.campaigns.find(c => c.id === args.p_campaign_id);
                    if (campaign) {
                        campaign.locked_pool = args.p_amount;
                        campaign.status = 'active';
                    }
                    return Promise.resolve({ data: { success: true }, error: null });
                }
            } else if (fnName === 'atomic_settle_campaign') {
                const campaign = mockDb.campaigns.find(c => c.id === args.p_campaign_id);
                if (campaign) {
                    campaign.locked_pool = 0;
                    campaign.status = 'ended';
                    args.p_distributions.forEach(d => {
                        const u = mockDb.users.find(user => user.id === d.user_id);
                        if (u) {
                            u.credits += d.amount;
                            mockDb.transactions.push({ user_id: d.user_id, amount: d.amount, type: 'campaign_payout' });
                        }
                    });
                    if (args.p_refund > 0) {
                        const creator = mockDb.users.find(u => u.id === args.p_creator_id);
                        if (creator) {
                            creator.credits += args.p_refund;
                            mockDb.transactions.push({ user_id: args.p_creator_id, amount: args.p_refund, type: 'campaign_refund' });
                        }
                    }
                    return Promise.resolve({ data: { success: true }, error: null });
                }
            }
            return Promise.resolve({ data: null, error: new Error("RPC not found") });
        }),
        __mockDb: mockDb
    };
});

describe('Campaign Endpoints', () => {
    beforeEach(() => {
        // Reset db states
        const mock = require('../lib/supabase');
        mock.__mockDb.campaigns = [];
        mock.__mockDb.contributions = [];
        mock.__mockDb.transactions = [];
        mock.__mockDb.users[0].credits = 500;
        mock.__mockDb.users[1].credits = 10;
        mock.__mockDb.users[2].credits = 20;
    });

    it('debería crear una campaña y bloquear fondos de manera exitosa', async () => {
        const res = await request(app)
            .post('/api/campaigns')
            .set('Authorization', 'Bearer ' + JWT_TECNICO)
            .send({
                ragId: 'quantum-blitz-2026-rules',
                startDate: new Date().toISOString(),
                endDate: new Date(Date.now() + 86400000).toISOString(),
                prizePool: 100
            });

        expect(res.status).toBe(201);
        expect(res.body.message).toContain('iniciada exitosamente');
        
        const mock = require('../lib/supabase');
        const creator = mock.__mockDb.users.find(u => u.username === 'Alex_Architect');
        expect(creator.credits).toBe(400); // 500 - 100
        expect(mock.__mockDb.campaigns[0].locked_pool).toBe(100);
        expect(mock.__mockDb.campaigns[0].status).toBe('active');
    });

    it('debería liquidar la campaña proporcionalmente y reembolsar excedente', async () => {
        const mock = require('../lib/supabase');
        
        // 1. Crear campaña
        mock.__mockDb.campaigns.push({
            id: 'campaign-id-123',
            rag_id: 'quantum-blitz-2026-rules',
            creator_id: '00000000-0000-0000-0000-000000000001',
            start_date: new Date(Date.now() - 3600000).toISOString(),
            end_date: new Date(Date.now() + 3600000).toISOString(),
            prize_pool: 100,
            locked_pool: 100,
            status: 'active'
        });
        mock.__mockDb.users[0].credits = 400; // Fondos ya bloqueados

        // 2. Agregar contribuciones aprobadas con delta_q
        mock.__mockDb.contributions.push(
            { id: 'c1', rag_id: 'quantum-blitz-2026-rules', campaign_id: 'campaign-id-123', user_id: '00000000-0000-0000-0000-000000000002', status: 'approved', delta_q: 0.8, created_at: new Date().toISOString() },
            { id: 'c2', rag_id: 'quantum-blitz-2026-rules', campaign_id: 'campaign-id-123', user_id: '00000000-0000-0000-0000-000000000003', status: 'approved', delta_q: 0.2, created_at: new Date().toISOString() }
        );

        // 3. Settle
        const res = await request(app)
            .post('/api/campaigns/campaign-id-123/settle')
            .set('Authorization', 'Bearer ' + JWT_TECNICO)
            .send();

        expect(res.status).toBe(200);
        expect(res.body.message).toContain('liquidada');
        expect(res.body.data.distributed).toBe(100);
        expect(res.body.data.refunded).toBe(0);

        // Verificar créditos
        const userA = mock.__mockDb.users.find(u => u.username === 'User_A');
        const userB = mock.__mockDb.users.find(u => u.username === 'User_B');
        expect(userA.credits).toBe(90); // 10 + 80
        expect(userB.credits).toBe(40); // 20 + 20
    });

    it('debería rechazar con 403 crear una campaña sobre un RAG ajeno (T4 ownership)', async () => {
        const res = await request(app)
            .post('/api/campaigns')
            .set('Authorization', 'Bearer ' + JWT_OTRO)
            .send({
                ragId: 'quantum-blitz-2026-rules', // creado por 00000000-...-001
                startDate: new Date().toISOString(),
                endDate: new Date(Date.now() + 86400000).toISOString(),
                prizePool: 100
            });

        expect(res.status).toBe(403);
        expect(res.body.message).toContain('Solo el creador del RAG');
        // No debe bloquearse ningún fondo
        const mock = require('../lib/supabase');
        expect(mock.__mockDb.users[0].credits).toBe(500);
    });

    it('debería rechazar con 403 liquidar una campaña ajena (T4 ownership)', async () => {
        const mock = require('../lib/supabase');

        // Campaña creada por el usuario 001, liquidada por el usuario 002
        mock.__mockDb.campaigns.push({
            id: 'campaign-ajena',
            rag_id: 'quantum-blitz-2026-rules',
            creator_id: '00000000-0000-0000-0000-000000000001',
            start_date: new Date(Date.now() - 3600000).toISOString(),
            end_date: new Date(Date.now() + 3600000).toISOString(),
            prize_pool: 100,
            locked_pool: 100,
            status: 'active'
        });

        const res = await request(app)
            .post('/api/campaigns/campaign-ajena/settle')
            .set('Authorization', 'Bearer ' + JWT_OTRO)
            .send();

        expect(res.status).toBe(403);
        // La campaña ajena no debe tocarse
        expect(mock.__mockDb.campaigns.find(c => c.id === 'campaign-ajena').status).toBe('active');
    });
});
