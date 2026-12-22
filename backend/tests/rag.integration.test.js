/**
 * @file rag.integration.test.js
 * @description Pruebas de integración (Supertest) para los endpoints de RAG (T3.3).
 *
 * Testea el comportamiento end-to-end de:
 *   - POST /api/rags: Creación completa con JWT válido y casos de fallo.
 *   - GET  /api/rags/dashboard: Lista de RAGs públicos.
 *   - GET  /api/rags/:id: Detalle de RAG existente y no existente.
 *
 * Estrategia:
 *   - Se usa una base de datos SQLite en memoria (process.env.DB_PATH = ':memory:')
 *     para garantizar aislamiento total sin tocar datos reales.
 *   - Los JWTs de prueba se forjan manualmente (Base64URL) sin firma real,
 *     ya que authorize.js en modo MVP no verifica la firma.
 *   - La base de datos se sincroniza con `force: true` antes de los tests,
 *     garantizando un estado limpio en cada ejecución.
 */

'use strict';

// Configurar la BD en memoria ANTES de importar el app
process.env.DB_PATH = ':memory:';
process.env.NODE_ENV = 'test';

const request = require('supertest');
const app = require('../index');


// ── Helpers para generar JWTs de prueba ──────────────────────────────────────

/**
 * Crea un JWT minimal (sin firma real) para tests.
 * El middleware authorize.js decodifica sin verificar firma en modo MVP.
 *
 * @param {object} payload - Datos del payload (role, sub, id, etc.)
 * @returns {string} Token JWT en formato "header.payload.fakesig"
 */
const createTestJwt = (payload) => {
    const header = Buffer.from(
        JSON.stringify({ alg: 'RS256', typ: 'JWT' })
    ).toString('base64url');

    const body = Buffer.from(JSON.stringify(payload)).toString('base64url');

    return `${header}.${body}.fake_signature_for_testing`;
};

// JWTs predefinidos para los diferentes escenarios de prueba
const JWT_TECNICO = createTestJwt({ sub: '1', id: 1, role: 'Tecnico', username: 'tech_user' });
const JWT_CONSUMIDOR = createTestJwt({ sub: '2', id: 2, role: 'Consumidor', username: 'consumer_user' });
const JWT_OTHER_TECNICO = createTestJwt({ sub: '3', id: 3, role: 'Tecnico', username: 'other_tech_user' });

// ── Payload válido base para POST /api/rags ───────────────────────────────────

/**
 * Cuerpo de request completo y válido para crear un RAG.
 * Según los required fields definidos en rag.routes.js.
 */
const VALID_RAG_PAYLOAD = {
    title: 'RAG de Prueba de Integración',
    short_description: 'Un RAG para las pruebas de integración de Fase 3.',
    long_description: 'Descripción completa del RAG de prueba.',
    visibility: 'public',
    inference_model: 'gpt-4o',
    embedding_model: 'text-embedding-3-large',
    neo4j_uri: 'neo4j+s://test.databases.neo4j.io',
    neo4j_user: 'neo4j_test',
    neo4j_password_enc: 'encrypted_password_test_123',
    privacy_mode: 'NONE',
    creator_id: 1, // Fallback si req.user?.sub no está disponible
};

const supabase = require('../lib/supabase');

jest.mock('../lib/supabase', () => {
    const mockDb = {
        rag_nodes: [],
        rag_configs: [],
        users: [
            { id: '1', username: 'tech_user' },
            { id: '2', username: 'consumer_user' }
        ],
        rag_stars: []
    };

    class MockQueryBuilder {
        constructor(tableName) {
            this.tableName = tableName;
            this.filters = [];
            this.insertData = null;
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
        delete() {
            this.isDelete = true;
            return this;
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
                            id: item.id || `mock-id-${Math.random().toString(36).substr(2, 9)}`,
                            created_at: new Date().toISOString(),
                            stars: 0,
                            forks: 0,
                            status: 'online',
                            ...item
                        };
                        table.push(newItem);
                        return newItem;
                    });
                    result.data = Array.isArray(this.insertData) ? inserted : inserted[0];
                } else {
                    let filtered = [...table];
                    for (const filter of this.filters) {
                        if (filter.isIn) {
                            filtered = filtered.filter(item => filter.values.includes(item[filter.field]));
                        } else {
                            filtered = filtered.filter(item => item[filter.field] == filter.value);
                        }
                    }

                    if (this.tableName === 'rag_nodes') {
                        filtered = filtered.map(rag => {
                            const creator = mockDb.users.find(u => u.id == rag.creator_id) || { id: rag.creator_id, username: 'mock_user' };
                            const config = mockDb.rag_configs.find(c => c.rag_id == rag.id) || {};
                            return {
                                ...rag,
                                creator,
                                config,
                                tools: [],
                                dataSources: []
                            };
                        });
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
            getUser: jest.fn()
        },
        from: jest.fn((tableName) => new MockQueryBuilder(tableName)),
        rpc: jest.fn((fnName, args) => {
            if (fnName === 'increment_stars' || fnName === 'decrement_stars') {
                const ragId = args.p_rag_id;
                const rag = mockDb.rag_nodes.find(r => r.id === ragId);
                if (rag) {
                    if (fnName === 'increment_stars') rag.stars = (rag.stars || 0) + 1;
                    else rag.stars = Math.max(0, (rag.stars || 0) - 1);
                }
            }
            return Promise.resolve({ data: null, error: null });
        }),
        __mockDb: mockDb
    };
});

// ── Setup y Teardown ─────────────────────────────────────────────────────────

beforeAll(async () => {
    supabase.auth.getUser.mockImplementation(async (token) => {
        if (token === 'token_invalido_no_es_jwt') {
            return { data: { user: null }, error: new Error('Invalid token') };
        }
        
        try {
            const parts = token.split(".");
            if (parts.length !== 3) return { data: { user: null }, error: new Error('Invalid token format') };
            
            const payload = JSON.parse(Buffer.from(parts[1], "base64url").toString("utf-8"));
            
            return {
                data: {
                    user: {
                        id: payload.sub,
                        email: payload.username + '@test.com',
                        user_metadata: { role: payload.role }
                    }
                },
                error: null
            };
        } catch(err) {
            return { data: { user: null }, error: err };
        }
    });
});

beforeEach(() => {
    supabase.__mockDb.rag_nodes = [];
    supabase.__mockDb.rag_configs = [];
    supabase.__mockDb.rag_stars = [];
    supabase.__mockDb.users = [
        { id: '1', username: 'tech_user' },
        { id: '2', username: 'consumer_user' }
    ];
});

afterAll(async () => {
    
});

// ── Test Suite: GET /api/rags/dashboard ───────────────────────────────────────

describe('GET /api/rags/dashboard', () => {

    it('debe responder con 200 y un array (aunque esté vacío)', async () => {
        const res = await request(app).get('/api/rags/dashboard');

        expect(res.statusCode).toBe(200);
        expect(res.body).toHaveProperty('data');
        expect(Array.isArray(res.body.data)).toBe(true);
    });

    it('debe incluir "count" en la respuesta', async () => {
        const res = await request(app).get('/api/rags/dashboard');
        expect(res.body).toHaveProperty('count');
        expect(typeof res.body.count).toBe('number');
    });

    it('debe retornar 200 con un array vacío si no hay RAGs públicos', async () => {
        const res = await request(app).get('/api/rags/dashboard');
        // Al inicio de los tests (sin RAGs creados) debe estar vacío
        expect(res.statusCode).toBe(200);
        expect(res.body.data).toHaveLength(0);
    });
});

// ── Test Suite: POST /api/rags ────────────────────────────────────────────────

describe('POST /api/rags', () => {

    // ── Casos de éxito ────────────────────────────────────────────────────────

    it('debe crear un RAG y responder 201 con JWT de rol Tecnico', async () => {
        const res = await request(app)
            .post('/api/rags')
            .set('Authorization', `Bearer ${JWT_TECNICO}`)
            .send(VALID_RAG_PAYLOAD);

        if (res.statusCode !== 201) {
            console.log("RESPONSE BODY:", res.body);
        }
        expect(res.statusCode).toBe(201);
        expect(res.body).toHaveProperty('data');
        expect(res.body.data).toHaveProperty('rag');
        expect(res.body.data.rag.title).toBe(VALID_RAG_PAYLOAD.title);
    });



    it('la respuesta NO debe exponer neo4j_password_enc en los datos del RAG', async () => {
        const res = await request(app)
            .post('/api/rags')
            .set('Authorization', `Bearer ${JWT_TECNICO}`)
            .send({ ...VALID_RAG_PAYLOAD, title: 'RAG sin Contraseña Expuesta' });

        expect(res.statusCode).toBe(201);
        expect(res.body.data.config).not.toHaveProperty('neo4j_password_enc');
    });

    it('después de crear, el RAG debe aparecer en el dashboard', async () => {
        // Crear un RAG público
        await request(app)
            .post('/api/rags')
            .set('Authorization', `Bearer ${JWT_TECNICO}`)
            .send({ ...VALID_RAG_PAYLOAD, title: 'RAG Dashboard Check' });

        // Verificar que aparece en el dashboard
        const dashboard_res = await request(app).get('/api/rags/dashboard');
        const titles = dashboard_res.body.data.map((rag) => rag.title);
        expect(titles).toContain('RAG Dashboard Check');
    });

    // ── Casos de fallo (edge cases) ───────────────────────────────────────────

    it('debe responder 401 si no se provee token de autenticación', async () => {
        const res = await request(app)
            .post('/api/rags')
            .send(VALID_RAG_PAYLOAD);

        expect(res.statusCode).toBe(401);
    });

    it('debe responder 401 si el token JWT es malformado', async () => {
        const res = await request(app)
            .post('/api/rags')
            .set('Authorization', 'Bearer token_invalido_no_es_jwt')
            .send(VALID_RAG_PAYLOAD);

        expect(res.statusCode).toBe(401);
    });

    it('debe responder 201 para cualquier usuario autenticado (aunque su preferencia sea "Consumidor")', async () => {
        const res = await request(app)
            .post('/api/rags')
            .set('Authorization', `Bearer ${JWT_CONSUMIDOR}`)
            .send(VALID_RAG_PAYLOAD);

        expect(res.statusCode).toBe(201);
        expect(res.body.data.rag.creator_id).toBe('2');
    });

    it('debe responder 400 si falta el campo "title" (campo requerido)', async () => {
        const { title, ...payload_without_title } = VALID_RAG_PAYLOAD;

        const res = await request(app)
            .post('/api/rags')
            .set('Authorization', `Bearer ${JWT_TECNICO}`)
            .send(payload_without_title);

        expect(res.statusCode).toBe(400);
    });

    it('debe responder 400 si falta "inference_model"', async () => {
        const { inference_model, ...payload_missing } = VALID_RAG_PAYLOAD;

        const res = await request(app)
            .post('/api/rags')
            .set('Authorization', `Bearer ${JWT_TECNICO}`)
            .send(payload_missing);

        expect(res.statusCode).toBe(400);
    });

    it('debe responder 400 si falta "privacy_mode"', async () => {
        const { privacy_mode, ...payload_missing } = VALID_RAG_PAYLOAD;

        const res = await request(app)
            .post('/api/rags')
            .set('Authorization', `Bearer ${JWT_TECNICO}`)
            .send(payload_missing);

        expect(res.statusCode).toBe(400);
    });

    it('la respuesta de error debe tener el formato estricto del errorHandler', async () => {
        const res = await request(app)
            .post('/api/rags')
            .set('Authorization', `Bearer ${JWT_TECNICO}`)
            .send({}); // Body vacío

        expect(res.statusCode).toBe(400);
        expect(res.body).toHaveProperty('message');
        expect(res.body).toHaveProperty('statusCode');
        expect(res.body).toHaveProperty('timestamp');
        expect(res.body).toHaveProperty('path');
    });
});

// ── Test Suite: GET /api/rags/dashboard (post-creación) ──────────────────────

describe('GET /api/rags/dashboard - con datos', () => {

    beforeEach(() => {
        supabase.__mockDb.rag_nodes = [
            {
                id: 'rag-dash-check',
                title: 'RAG Dashboard Check',
                short_description: 'Short description',
                long_description: 'Long description',
                visibility: 'public',
                status: 'online',
                creator_id: '1',
                created_at: new Date().toISOString()
            }
        ];
        supabase.__mockDb.rag_configs = [
            {
                rag_id: 'rag-dash-check',
                inference_model: 'gpt-4o',
                embedding_model: 'text-embedding-3-large',
                neo4j_uri: 'neo4j+s://test.databases.neo4j.io',
                neo4j_user: 'neo4j_test',
                neo4j_password_enc: 'encrypted_password_test_123',
                privacy_mode: 'NONE'
            }
        ];
    });

    it('debe retornar 200 y un array con los RAGs creados', async () => {
        const res = await request(app).get('/api/rags/dashboard');

        expect(res.statusCode).toBe(200);
        expect(Array.isArray(res.body.data)).toBe(true);
        expect(res.body.count).toBeGreaterThan(0);
    });

    it('los RAGs en el dashboard deben tener los campos esperados', async () => {
        const res = await request(app).get('/api/rags/dashboard');
        const rag = res.body.data[0];

        expect(rag).toHaveProperty('id');
        expect(rag).toHaveProperty('title');
        expect(rag).toHaveProperty('visibility', 'public');
        expect(rag).toHaveProperty('status', 'online');
    });
});

// ── Test Suite: PATCH /api/rags/:id/models (Hardening ownership) ──────────────

describe('PATCH /api/rags/:id/models', () => {
    beforeEach(() => {
        supabase.__mockDb.users.push({
            id: '3',
            username: 'other_tech_user',
            preferred_role: 'tecnico',
        });
        supabase.__mockDb.rag_nodes = [
            {
                id: 'rag-owned-by-1',
                title: 'RAG Privado del Creador 1',
                visibility: 'public',
                status: 'online',
                creator_id: '1',
                created_at: new Date().toISOString(),
            },
        ];
        supabase.__mockDb.rag_configs = [
            {
                rag_id: 'rag-owned-by-1',
                inference_model: 'gpt-4o',
                embedding_model: 'text-embedding-3-large',
                privacy_mode: 'NONE',
            },
        ];
    });

    it('debe responder 403 para un usuario que NO es creador del RAG antes de consultar rag_configs', async () => {
        supabase.from.mockClear();

        const res = await request(app)
            .patch('/api/rags/rag-owned-by-1/models')
            .set('Authorization', `Bearer ${JWT_OTHER_TECNICO}`)
            .send({
                inferenceModel: { provider: 'openai', model: 'gpt-4o', apiKey: 'sk-test-inf' },
                ingestionModel: { provider: 'openai', model: 'gpt-4o-mini', apiKey: 'sk-test-ing' },
                embeddingModel: { provider: 'openai', model: 'text-embedding-3-small', apiKey: 'sk-test-emb' },
            });

        expect(res.statusCode).toBe(403);
        expect(supabase.from).not.toHaveBeenCalledWith('rag_configs');
    });
});
