/**
 * @file rolesDecouplingE2E.test.js
 * @description Test de integración E2E (Supertest) para el Smoke Test §7.3 del
 * Plan de Desacoplamiento de Roles a Navegabilidad Pura (`workspaceMode`) +
 * Autorización por Propiedad (`verifyOwnership`).
 *
 * Verifica de extremo a extremo:
 *   1. Un usuario recién registrado (`preferred_role = 'consumidor'`) autenticado
 *      con Bearer JWT (sin `X-Active-Role` o incluso con `X-Active-Role: Consumidor`):
 *      - Crea un RAG (`POST /api/rags`) → 201.
 *      - Actualiza modelos (`PATCH /api/rags/:id/models`) sobre su propio RAG → 200 (no 403).
 *      - Accede a rutas de evaluación y utility sobre su propio RAG sin recibir 403 por rol.
 *   2. Un segundo usuario distinto (incluso con `preferred_role = 'tecnico'`) intenta
 *      editar/eliminar/consultar rutas privadas de ese mismo RAG → 403 por `verifyOwnership`.
 *   3. Un request sin token → 401.
 */

'use strict';

process.env.DB_PATH = ':memory:';
process.env.NODE_ENV = 'test';

const request = require('supertest');
const app = require('../index');
const supabase = require('../lib/supabase');

// ── Helpers para JWT de prueba ───────────────────────────────────────────────

const createTestJwt = (payload) => {
    const header = Buffer.from(
        JSON.stringify({ alg: 'RS256', typ: 'JWT' })
    ).toString('base64url');
    const body = Buffer.from(JSON.stringify(payload)).toString('base64url');
    return `${header}.${body}.fake_signature_for_testing`;
};

const CONSUMER_USER_ID = 'user-new-consumer';
const OTHER_TECH_USER_ID = 'user-other-tecnico';

const JWT_NEW_CONSUMER = createTestJwt({
    sub: CONSUMER_USER_ID,
    role: 'Consumidor',
    preferred_role: 'consumidor',
    username: 'new_consumer',
});

const JWT_OTHER_TECNICO = createTestJwt({
    sub: OTHER_TECH_USER_ID,
    role: 'Tecnico',
    preferred_role: 'tecnico',
    username: 'other_tecnico',
});

const VALID_RAG_PAYLOAD = {
    title: 'RAG E2E Desacoplamiento de Roles',
    short_description: 'RAG creado por usuario con preferred_role consumidor.',
    long_description: 'Descripción detallada del RAG de prueba E2E.',
    visibility: 'public',
    inference_model: 'gpt-4o',
    embedding_model: 'text-embedding-3-large',
    neo4j_uri: 'neo4j+s://e2e.databases.neo4j.io',
    neo4j_user: 'neo4j_e2e',
    neo4j_password_enc: 'encrypted_password_e2e_123',
    privacy_mode: 'NONE',
};

const VALID_MODELS_PAYLOAD = {
    inferenceModel: { provider: 'openai', model: 'gpt-4o', apiKey: 'sk-e2e-inf' },
    ingestionModel: { provider: 'openai', model: 'gpt-4o-mini', apiKey: 'sk-e2e-ing' },
    embeddingModel: { provider: 'openai', model: 'text-embedding-3-large', apiKey: 'sk-e2e-emb' },
};

// ── Mock de Supabase (patrón de rag.integration.test.js + authorize.test.js) ─

const defaultGetUser = async (token) => {
    if (!token || token === 'token_invalido') {
        return { data: { user: null }, error: new Error('Invalid token') };
    }
    try {
        const parts = String(token).split('.');
        if (parts.length !== 3) {
            return { data: { user: null }, error: new Error('Invalid token format') };
        }
        const payload = JSON.parse(Buffer.from(parts[1], 'base64url').toString('utf-8'));
        return {
            data: {
                user: {
                    id: payload.sub,
                    email: `${payload.username || 'user'}@test.com`,
                    user_metadata: {
                        role: payload.role,
                        preferred_role: payload.preferred_role,
                    },
                },
            },
            error: null,
        };
    } catch (err) {
        return { data: { user: null }, error: err };
    }
};

jest.mock('../lib/supabase', () => {
    const seedUsers = () => [
        { id: 'user-new-consumer', username: 'new_consumer', preferred_role: 'consumidor' },
        { id: 'user-other-tecnico', username: 'other_tecnico', preferred_role: 'tecnico' },
    ];

    const mockDb = {
        users: seedUsers(),
        rag_nodes: [],
        rag_configs: [],
        rag_evaluation_models: [],
        rag_evaluation_results: [],
        pending_knowledge_items: [],
        rag_stars: [],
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
        }

        select() { return this; }
        eq(field, value) {
            this.filters.push({ field, value });
            return this;
        }
        in(field, values) {
            this.filters.push({ field, values, isIn: true });
            return this;
        }
        order() { return this; }
        limit() { return this; }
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

        _matches(item) {
            for (const filter of this.filters) {
                if (filter.isIn) {
                    if (!filter.values.includes(item[filter.field])) return false;
                } else if (item[filter.field] != filter.value) {
                    return false;
                }
            }
            return true;
        }

        async then(resolve) {
            try {
                let result = { data: null, error: null };
                let table = mockDb[this.tableName];
                if (!table) {
                    mockDb[this.tableName] = [];
                    table = mockDb[this.tableName];
                }

                if (this.isDelete) {
                    mockDb[this.tableName] = table.filter((item) => !this._matches(item));
                    result.data = [];
                } else if (this.insertData) {
                    const items = Array.isArray(this.insertData) ? this.insertData : [this.insertData];
                    const inserted = items.map((item) => {
                        const newItem = {
                            id: item.id || `mock-id-${Math.random().toString(36).slice(2, 11)}`,
                            created_at: new Date().toISOString(),
                            stars: 0,
                            forks: 0,
                            status: 'online',
                            ...item,
                        };
                        table.push(newItem);
                        return newItem;
                    });
                    result.data = Array.isArray(this.insertData) ? inserted : inserted[0];
                } else if (this.updateData) {
                    const updatedItems = [];
                    table.forEach((item) => {
                        if (this._matches(item)) {
                            Object.assign(item, this.updateData);
                            updatedItems.push(item);
                        }
                    });
                    result.data = (this.isSingle || this.isMaybeSingle)
                        ? (updatedItems[0] || null)
                        : updatedItems;
                } else {
                    const filtered = table.filter((item) => this._matches(item));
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
            getUser: jest.fn(),
        },
        from: jest.fn((tableName) => new MockQueryBuilder(tableName)),
        rpc: jest.fn(() => Promise.resolve({ data: null, error: null })),
        __mockDb: mockDb,
        __seedUsers: seedUsers,
    };
});

// ── Setup & Reset ────────────────────────────────────────────────────────────

beforeAll(() => {
    supabase.auth.getUser.mockImplementation(defaultGetUser);
});

beforeEach(() => {
    jest.clearAllMocks();
    supabase.auth.getUser.mockImplementation(defaultGetUser);
    supabase.__mockDb.users = supabase.__seedUsers();
    supabase.__mockDb.rag_nodes = [];
    supabase.__mockDb.rag_configs = [];
    supabase.__mockDb.rag_evaluation_models = [];
    supabase.__mockDb.rag_evaluation_results = [];
    supabase.__mockDb.pending_knowledge_items = [];
    supabase.__mockDb.rag_stars = [];
});

// ═══════════════════════════════════════════════════════════════════════════
// Smoke Test E2E — Checklist §7.3
// ═══════════════════════════════════════════════════════════════════════════

describe('Smoke Test E2E (§7.3) — Desacoplamiento de Roles y Autorización por Propiedad', () => {
    it('flujo completo E2E: usuario consumidor crea RAG, actualiza modelos, accede a evaluación y utility; usuario técnico ajeno recibe 403; sin token recibe 401', async () => {
        // 1a. Usuario recién registrado (preferred_role = 'consumidor') crea un RAG sin X-Active-Role → 201
        const createRes = await request(app)
            .post('/api/rags')
            .set('Authorization', `Bearer ${JWT_NEW_CONSUMER}`)
            .send(VALID_RAG_PAYLOAD);

        expect(createRes.statusCode).toBe(201);
        expect(createRes.body.data.rag).toBeDefined();
        expect(createRes.body.data.rag.creator_id).toBe(CONSUMER_USER_ID);

        const ragId = createRes.body.data.rag.id;
        expect(ragId).toBeTruthy();

        // 1b. El mismo usuario (incluso enviando X-Active-Role: Consumidor) actualiza modelos → 200 (no 403)
        const patchModelsRes = await request(app)
            .patch(`/api/rags/${ragId}/models`)
            .set('Authorization', `Bearer ${JWT_NEW_CONSUMER}`)
            .set('X-Active-Role', 'Consumidor')
            .send(VALID_MODELS_PAYLOAD);

        expect(patchModelsRes.statusCode).toBe(200);
        expect(patchModelsRes.body.message).toMatch(/Modelos actualizados/i);

        // 1c. Accede a rutas de evaluación sobre su propio RAG con X-Active-Role: Consumidor → sin 403
        const addEvalModelRes = await request(app)
            .post(`/api/rags/${ragId}/evaluation-models`)
            .set('Authorization', `Bearer ${JWT_NEW_CONSUMER}`)
            .set('X-Active-Role', 'Consumidor')
            .send({
                provider: 'chatgpt',
                modelName: 'gpt-4o-mini',
                apiKey: 'sk-e2e-eval-key',
            });

        expect(addEvalModelRes.statusCode).toBe(201);
        expect(addEvalModelRes.body.data).toBeDefined();

        // Sembrar un resultado de evaluación y verificar acceso a eval-detail
        supabase.__mockDb.rag_evaluation_results.push({
            id: 'eval-result-1',
            resource_id: ragId,
            resource_type: 'rag',
            details: [{ question: '¿Qué es Solertis?', ground_truth: 'Plataforma RAG', answer: 'Plataforma RAG' }],
        });

        const evalDetailRes = await request(app)
            .get(`/api/rags/${ragId}/eval-detail/eval-result-1`)
            .set('Authorization', `Bearer ${JWT_NEW_CONSUMER}`)
            .set('X-Active-Role', 'Consumidor');

        expect(evalDetailRes.statusCode).toBe(200);

        // 1d. Accede a rutas de utility sobre su propio RAG con X-Active-Role: Consumidor → 200 (sin 403)
        const getUtilityCfgRes = await request(app)
            .get(`/api/rags/${ragId}/utility-config`)
            .set('Authorization', `Bearer ${JWT_NEW_CONSUMER}`)
            .set('X-Active-Role', 'Consumidor');

        expect(getUtilityCfgRes.statusCode).toBe(200);
        expect(getUtilityCfgRes.body.data).toHaveProperty('utilityJudgeEnabled');

        const patchUtilityCfgRes = await request(app)
            .patch(`/api/rags/${ragId}/utility-config`)
            .set('Authorization', `Bearer ${JWT_NEW_CONSUMER}`)
            .set('X-Active-Role', 'Consumidor')
            .send({ autoCaptureEnabled: true });

        expect(patchUtilityCfgRes.statusCode).toBe(200);
        expect(patchUtilityCfgRes.body.data.autoCaptureEnabled).toBe(true);

        const pendingRes = await request(app)
            .get(`/api/rags/${ragId}/pending`)
            .set('Authorization', `Bearer ${JWT_NEW_CONSUMER}`)
            .set('X-Active-Role', 'Consumidor');

        expect(pendingRes.statusCode).toBe(200);
        expect(Array.isArray(pendingRes.body.data.items)).toBe(true);

        // 2a. Segundo usuario distinto (preferred_role = 'tecnico') intenta PATCH /:id/models → 403
        supabase.from.mockClear();
        const foreignPatchRes = await request(app)
            .patch(`/api/rags/${ragId}/models`)
            .set('Authorization', `Bearer ${JWT_OTHER_TECNICO}`)
            .set('X-Active-Role', 'Tecnico')
            .send(VALID_MODELS_PAYLOAD);

        expect(foreignPatchRes.statusCode).toBe(403);
        expect(supabase.from).not.toHaveBeenCalledWith('rag_configs');

        // 2b. Segundo usuario distinto (preferred_role = 'tecnico') intenta DELETE /:id → 403
        const foreignDeleteRes = await request(app)
            .delete(`/api/rags/${ragId}`)
            .set('Authorization', `Bearer ${JWT_OTHER_TECNICO}`)
            .set('X-Active-Role', 'Tecnico');

        expect(foreignDeleteRes.statusCode).toBe(403);
        // El RAG sigue intacto en BD
        expect(supabase.__mockDb.rag_nodes.some((r) => r.id === ragId)).toBe(true);

        // 2c. Segundo usuario distinto intenta acceder a utility-config y eval-detail ajenos → 403
        const foreignUtilityRes = await request(app)
            .get(`/api/rags/${ragId}/utility-config`)
            .set('Authorization', `Bearer ${JWT_OTHER_TECNICO}`)
            .set('X-Active-Role', 'Tecnico');

        expect(foreignUtilityRes.statusCode).toBe(403);

        const foreignEvalDetailRes = await request(app)
            .get(`/api/rags/${ragId}/eval-detail/eval-result-1`)
            .set('Authorization', `Bearer ${JWT_OTHER_TECNICO}`)
            .set('X-Active-Role', 'Tecnico');

        expect(foreignEvalDetailRes.statusCode).toBe(403);

        // 3. Requests sin token → 401
        const unauthCreate = await request(app).post('/api/rags').send(VALID_RAG_PAYLOAD);
        expect(unauthCreate.statusCode).toBe(401);

        const unauthPatch = await request(app).patch(`/api/rags/${ragId}/models`).send(VALID_MODELS_PAYLOAD);
        expect(unauthPatch.statusCode).toBe(401);

        const unauthDelete = await request(app).delete(`/api/rags/${ragId}`);
        expect(unauthDelete.statusCode).toBe(401);

        const unauthUtility = await request(app).get(`/api/rags/${ragId}/utility-config`);
        expect(unauthUtility.statusCode).toBe(401);
    });

    it('usuario consumidor puede crear un RAG incluso enviando X-Active-Role: Consumidor y authorize no consulta users', async () => {
        supabase.from.mockClear();

        const res = await request(app)
            .post('/api/rags')
            .set('Authorization', `Bearer ${JWT_NEW_CONSUMER}`)
            .set('X-Active-Role', 'Consumidor')
            .send(VALID_RAG_PAYLOAD);

        expect(res.statusCode).toBe(201);
        expect(res.body.data.rag.creator_id).toBe(CONSUMER_USER_ID);
        // authorize() no consulta `users` antes de llegar al controlador (la 1ª query es `rag_nodes`)
        expect(supabase.from.mock.calls[0][0]).not.toBe('users');

        // En rutas protegidas como utility-config tampoco se consulta `users` en absoluto
        const ragId = res.body.data.rag.id;
        supabase.from.mockClear();
        const cfgRes = await request(app)
            .get(`/api/rags/${ragId}/utility-config`)
            .set('Authorization', `Bearer ${JWT_NEW_CONSUMER}`)
            .set('X-Active-Role', 'Consumidor');

        expect(cfgRes.statusCode).toBe(200);
        expect(supabase.from).not.toHaveBeenCalledWith('users');
    });

    it('requests sin token o con token inválido devuelven 401 en todas las rutas protegidas', async () => {
        const endpoints = [
            () => request(app).post('/api/rags').send(VALID_RAG_PAYLOAD),
            () => request(app).patch('/api/rags/rag-any/models').send(VALID_MODELS_PAYLOAD),
            () => request(app).delete('/api/rags/rag-any'),
            () => request(app).get('/api/rags/rag-any/utility-config'),
            () => request(app).post('/api/rags/rag-any/evaluation-models').send({ provider: 'openai', modelName: 'gpt-4o', apiKey: 'sk-1' }),
        ];

        for (const call of endpoints) {
            const res = await call();
            expect(res.statusCode).toBe(401);
        }

        const badTokenRes = await request(app)
            .post('/api/rags')
            .set('Authorization', 'Bearer token_invalido')
            .send(VALID_RAG_PAYLOAD);

        expect(badTokenRes.statusCode).toBe(401);
    });
});
