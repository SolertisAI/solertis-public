/**
 * @file api_key_chat.test.js
 * @description Pruebas de integración para la inferencia RAG por chat directo (con JWT)
 * y consultas externas (usando API Key), incluyendo validación de saldo, límites de créditos,
 * deducción de coste por tokens y control de errores de modelos.
 */

'use strict';

process.env.DB_PATH = ':memory:';
process.env.NODE_ENV = 'test';

const nodeCrypto = require('crypto');
const sha256 = (value) => nodeCrypto.createHash('sha256').update(value, 'utf8').digest('hex');

const request = require('supertest');
const app = require('../index');
const supabase = require('../lib/supabase');

// ── Helpers para JWT ──────────────────────────────────────────────────────────
const createTestJwt = (payload) => {
    const header = Buffer.from(
        JSON.stringify({ alg: 'RS256', typ: 'JWT' })
    ).toString('base64url');

    const body = Buffer.from(JSON.stringify(payload)).toString('base64url');
    return `${header}.${body}.fake_signature`;
};

const JWT_CONSUMIDOR_PAGO = createTestJwt({ sub: 'user-paid', id: 'user-paid', role: 'Consumidor', username: 'consumer_paid' });
const JWT_CONSUMIDOR_POBRE = createTestJwt({ sub: 'user-pobre', id: 'user-pobre', role: 'Consumidor', username: 'consumer_pobre' });

// Mockear LLMHelper para no hacer llamadas de red reales en los tests.
// Deuda 3a (auditoría): los tests de errores de modelo ('error-model') y de
// reembolso en catch dependen de que la inferencia falle de forma determinista.
jest.mock('../services/LLMHelper', () => ({
    deepseekChat: jest.fn(async (systemPrompt, userPrompt, opts) => {
        if (opts?.model === 'error-model' || (userPrompt && userPrompt.includes('Fallo'))) {
            throw new Error('Error en el modelo de inferencia');
        }
        return 'Respuesta simulada del RAG para pruebas.';
    }),
    deepseekChatWithTools: jest.fn(async (systemPrompt, messages, tools, opts) => {
        if (opts?.model === 'error-model') {
            throw new Error('Error en el modelo de inferencia');
        }
        return { content: 'Respuesta simulada del RAG para pruebas.', tool_calls: [] };
    }),
    getEmbedding: jest.fn(async (text, opts) => {
        if (opts?.model === 'error-model') throw new Error('Error en el modelo de embeddings');
        return new Array(768).fill(0.01);
    }),
    googleEmbedding: jest.fn(async () => new Array(768).fill(0.01)),
}));

// Mockear Supabase para este test suite
jest.mock('../lib/supabase', () => {
    const mockDb = {
        rag_nodes: [],
        rag_configs: [],
        users: [
            // credits en CENTAVOS (unidad única del flujo de pago): 1000c = $10, 500c = $5
            { id: 'user-paid', username: 'consumer_paid', credits: 1000 },
            { id: 'user-pobre', username: 'consumer_pobre', credits: 0 },
            { id: 'user-owner-api-key', username: 'api_key_owner', credits: 500 },
            { id: 'user-owner-api-key-broke', username: 'api_key_owner_broke', credits: 0 }
        ],
        consumer_api_keys: [
            // T3: las keys se almacenan como api_key_hash; el valor plano ya no se persiste.
            // `key-error-emb` se deja SIN hash (legacy pre-migración) para ejercitar el lookup dual.
            { id: 'key-1', user_id: 'user-owner-api-key', rag_id: 'rag-free-1', api_key: 'sk-rag-valid-free', api_key_hash: sha256('sk-rag-valid-free'), api_key_prefix: 'sk-rag-valid-f', provider_name: 'openai', provider_api_key_encrypted: '' },
            { id: 'key-2', user_id: 'user-owner-api-key', rag_id: 'rag-paid-1', api_key: 'sk-rag-valid-paid', api_key_hash: sha256('sk-rag-valid-paid'), api_key_prefix: 'sk-rag-valid-p', provider_name: 'openai', provider_api_key_encrypted: '' },
            { id: 'key-3', user_id: 'user-owner-api-key-broke', rag_id: 'rag-paid-1', api_key: 'sk-rag-valid-paid-broke', api_key_hash: sha256('sk-rag-valid-paid-broke'), api_key_prefix: 'sk-rag-valid-pa', provider_name: 'openai', provider_api_key_encrypted: '' },
            { id: 'key-error-emb', user_id: 'user-owner-api-key', rag_id: 'rag-error-emb', api_key: 'sk-rag-error-emb', provider_name: 'openai', provider_api_key_encrypted: '' },
            { id: 'key-error-inf', user_id: 'user-owner-api-key', rag_id: 'rag-error-inf', api_key: 'sk-rag-error-inf', api_key_hash: sha256('sk-rag-error-inf'), api_key_prefix: 'sk-rag-error-i', provider_name: 'openai', provider_api_key_encrypted: '' },
            // Fila hash-only: no existe el valor plano en BD → solo resoluble por api_key_hash.
            { id: 'key-hash-only', user_id: 'user-owner-api-key', rag_id: 'rag-free-1', api_key_hash: sha256('sk-rag-hash-only'), api_key_prefix: 'sk-rag-hash-on', provider_name: 'openai', provider_api_key_encrypted: '' }
        ],
        transactions: [],
        escrow_holds: []
    };

    class MockQueryBuilder {
        constructor(tableName) {
            this.tableName = tableName;
            this.filters = [];
            this.insertData = null;
            this.updateData = null;
            this.isSingle = false;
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
        single() {
            this.isSingle = true;
            return this;
        }
        maybeSingle() {
            this.isSingle = true;
            this.isMaybeSingle = true;
            return this;
        }
        upsert(data, _options) {
            this.insertData = Array.isArray(data) ? data : [data];
            this.isUpsert = true;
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
        order() { return this; }
        limit() { return this; }

        async then(resolve) {
            try {
                let result = { data: null, error: null };
                let table = mockDb[this.tableName];
                if (!table) {
                    mockDb[this.tableName] = [];
                    table = mockDb[this.tableName];
                }

                if (this.insertData) {
                    const items = Array.isArray(this.insertData) ? this.insertData : [this.insertData];
                    const inserted = items.map(item => {
                        const newItem = {
                            id: item.id || `mock-${Math.random().toString(36).substr(2, 9)}`,
                            created_at: new Date().toISOString(),
                            ...item
                        };
                        table.push(newItem);
                        return newItem;
                    });
                    result.data = Array.isArray(this.insertData) ? inserted : inserted[0];
                } else if (this.updateData) {
                    let updatedCount = 0;
                    mockDb[this.tableName] = table.map(item => {
                        let match = true;
                        for (const filter of this.filters) {
                            if (item[filter.field] != filter.value) match = false;
                        }
                        if (match) {
                            updatedCount++;
                            return { ...item, ...this.updateData };
                        }
                        return item;
                    });
                    result.data = updatedCount > 0 ? { success: true } : null;
                } else if (this.isDelete) {
                    mockDb[this.tableName] = table.filter(item => {
                        let match = true;
                        for (const filter of this.filters) {
                            if (item[filter.field] != filter.value) match = false;
                        }
                        return !match;
                    });
                    result.data = { success: true };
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
                            const config = mockDb.rag_configs.find(c => c.rag_id == rag.id) || {};
                            return {
                                ...rag,
                                config
                            };
                        });
                    }

                    if (this.isSingle) {
                        result.data = filtered.length > 0 ? filtered[0] : null;
                        if (!result.data && !this.isMaybeSingle) {
                            result.error = { code: 'PGRST116', message: 'No rows found' };
                        }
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
        rpc: jest.fn(async (fnName, params) => {
            // Mock de RPCs atómicos
            if (fnName === 'atomic_deduct_credits') {
                const user = mockDb.users.find(u => u.id === params.p_user_id);
                if (!user) return { data: { success: false, error: 'Usuario no encontrado' }, error: null };
                if (user.credits < params.p_amount) return { error: { message: 'CRÉDITOS_INSUFICIENTES' } };
                user.credits -= params.p_amount;
                return { data: { success: true, deducted: params.p_amount }, error: null };
            }
            if (fnName === 'atomic_refund_credits') {
                const user = mockDb.users.find(u => u.id === params.p_user_id);
                if (user) user.credits += params.p_amount;
                return { data: { success: true, refunded: params.p_amount }, error: null };
            }
            if (fnName === 'atomic_refund_escrow_hold') {
                // Buscar y reembolsar el hold (centavos)
                const hold = mockDb.escrow_holds?.find(h => h.id === params.p_hold_id);
                if (hold) {
                    hold.status = 'expired_refunded';
                    const user = mockDb.users.find(u => u.id === hold.user_id);
                    if (user) user.credits += hold.amount_cents;
                    mockDb.transactions.push({
                        id: `tx-refund-${Math.random().toString(36).substr(2, 9)}`,
                        user_id: hold.user_id,
                        type: 'escrow_refund',
                        amount: 0,
                        description: 'Escrow reembolsado por error en inferencia',
                        reference_id: hold.id,
                        created_at: new Date().toISOString()
                    });
                }
                return { data: { success: true, refunded: hold?.amount_cents || 0 }, error: null };
            }
            if (fnName === 'atomic_create_escrow_hold') {
                // Idempotencia: si la clave ya existe, devolver estado existente sin débito
                const existing = mockDb.escrow_holds?.find(h => h.idempotency_key === params.p_idempotency_key);
                if (existing) {
                    return {
                        data: {
                            success: true,
                            already_processed: existing.status === 'settled',
                            in_progress: existing.status !== 'settled',
                            status: existing.status,
                            hold: existing
                        },
                        error: null
                    };
                }
                const user = mockDb.users.find(u => u.id === params.p_user_id);
                if (!user) return { data: { success: false, error: 'Usuario no encontrado' }, error: null };
                if (user.credits < params.p_amount) return { error: { message: 'CRÉDITOS_INSUFICIENTES' } };
                user.credits -= params.p_amount;
                const newHold = {
                    id: `hold-${Math.random().toString(36).substr(2, 9)}`,
                    user_id: params.p_user_id,
                    // p_amount está en CENTAVOS → amount y amount_cents coinciden
                    amount: params.p_amount,
                    amount_cents: params.p_amount,
                    status: 'held',
                    description: params.p_description,
                    idempotency_key: params.p_idempotency_key || null,
                    response_payload: null,
                    created_at: new Date().toISOString()
                };
                mockDb.escrow_holds = mockDb.escrow_holds || [];
                mockDb.escrow_holds.push(newHold);
                return { data: { success: true, already_processed: false, hold: newHold }, error: null };
            }
            if (fnName === 'atomic_settle_chat_escrow_with_fee') {
                // Emular la RPC real: reembolsar el sobrante (estimated - real),
                // registrar asiento de consumo en transactions y cachear response_payload
                const hold = mockDb.escrow_holds?.find(h => h.id === params.p_escrow_id);
                if (hold) {
                    const estimatedCents = hold.amount_cents;
                    const refundCents = estimatedCents - params.p_real_cost_cents;
                    const consumer = mockDb.users.find(u => u.id === hold.user_id);
                    if (consumer && refundCents > 0) consumer.credits += refundCents / 100;
                    hold.status = 'settled';
                    hold.settled_at = new Date().toISOString();
                    if (params.p_response_payload) hold.response_payload = params.p_response_payload;
                    mockDb.transactions.push({
                        id: `tx-cons-${Math.random().toString(36).substr(2, 9)}`,
                        user_id: hold.user_id,
                        type: 'consumption',
                        amount: -params.p_real_cost_cents,
                        description: `Consumo RAG ${params.p_rag_id || ''}`,
                        reference_id: hold.id,
                        resource_type: 'rag',
                        resource_id: params.p_rag_id || null,
                        platform_fee_cents: params.p_platform_fee_cents || 0,
                        created_at: new Date().toISOString()
                    });
                }
                return { data: { success: true }, error: null };
            }
            return { data: null, error: { message: `RPC ${fnName} not mocked` } };
        }),
        __mockDb: mockDb
    };
});

beforeAll(() => {
    supabase.auth.getUser.mockImplementation(async (token) => {
        if (token === 'invalid-token') {
            return { data: { user: null }, error: new Error('Invalid token') };
        }
        try {
            const parts = token.split(".");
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
        } catch (err) {
            return { data: { user: null }, error: err };
        }
    });
});

beforeEach(() => {
    const { encrypt: testEncrypt } = require('../lib/crypto');
    const { encryptModelApiKey } = require('../lib/modelCrypto');
    const validNeo4jPasswordEnc = testEncrypt('test-neo4j-password');
    const validPineconeApiKeyEnc = testEncrypt('test-pinecone-key');
    const validCreatorInferenceModel = encryptModelApiKey({
        provider: 'gemini',
        model: 'Gemini 2.5 Pro',
        apiKey: 'test-creator-llm-key'
    });

    // Inicializar nodos de prueba en mockDb
    supabase.__mockDb.rag_nodes = [
        { id: 'rag-free-1', title: 'RAG Gratis', top_k: 3 },
        { id: 'rag-paid-1', title: 'RAG Pago', top_k: 5 },
        { id: 'rag-error-emb', title: 'RAG Error Embeddings', top_k: 5 },
        { id: 'rag-error-inf', title: 'RAG Error Inferencia', top_k: 5 }
    ];

    supabase.__mockDb.rag_configs = [
        {
            rag_id: 'rag-free-1',
            inference_model: 'Gemini 2.5 Pro',
            embedding_model: 'text-embedding-3-large',
            neo4j_uri: 'bolt://test-neo4j-uri:7687',
            neo4j_user: 'neo4j',
            neo4j_password_enc: validNeo4jPasswordEnc,
            advanced: { pricingModel: 'free', pricePerCall: 0, inferenceModel: validCreatorInferenceModel }
        },
        {
            rag_id: 'rag-paid-1',
            inference_model: 'Gemini 2.5 Pro',
            embedding_model: 'text-embedding-3-large',
            neo4j_uri: 'bolt://test-neo4j-uri:7687',
            neo4j_user: 'neo4j',
            neo4j_password_enc: validNeo4jPasswordEnc,
            advanced: { pricingModel: 'paid', pricePerCall: 2.0, inferenceModel: validCreatorInferenceModel } // 2 USD per query
        },
        {
            rag_id: 'rag-error-emb',
            inference_model: 'Gemini 2.5 Pro',
            embedding_model: 'error-model',
            neo4j_uri: 'bolt://test-neo4j-uri:7687',
            neo4j_user: 'neo4j',
            neo4j_password_enc: validNeo4jPasswordEnc,
            advanced: {
                pricingModel: 'free',
                pricePerCall: 0,
                inferenceModel: validCreatorInferenceModel,
                embeddingModel: { model: 'error-model', apiKey: 'error-key' }
            }
        },
        {
            rag_id: 'rag-error-inf',
            inference_model: 'error-model',
            embedding_model: 'text-embedding-3-large',
            advanced: {
                pricingModel: 'free',
                pricePerCall: 0,
                inferenceModel: { model: 'error-model', apiKey: 'error-key' }
            }
        }
    ];

    // Reiniciar saldos (centavos)
    supabase.__mockDb.users = [
        { id: 'user-paid', username: 'consumer_paid', credits: 1000 },
        { id: 'user-pobre', username: 'consumer_pobre', credits: 0 },
        { id: 'user-owner-api-key', username: 'api_key_owner', credits: 500 },
        { id: 'user-owner-api-key-broke', username: 'api_key_owner_broke', credits: 0 }
    ];

    // Limpiar transacciones y escrow_holds (mutar el array, NO reemplazar la
    // referencia: el factory del mock guarda la referencia original y la RPC
    // atomic_refund_escrow_hold busca en ella)
    supabase.__mockDb.transactions.length = 0;
    supabase.__mockDb.escrow_holds.length = 0;

    // Mock por defecto de rpc (devuelve array vacío para fork counts).
    // Mantener las implementaciones específicas del factory: se restaura la
    // implementación original en lugar de pisarla con mockResolvedValue.
    supabase.rpc.mockImplementation((fnName, params) => {
        // RPCs específicas ya implementadas en el factory (atomic_create_escrow_hold,
        // atomic_settle_chat_escrow_with_fee, atomic_deduct_credits, etc.) se resuelven
        // con su lógica real. Cualquier otra RPC (fork counts) devuelve [].
        const specificRpc = jest.fn(async (name, p) => {
            if (name === 'atomic_create_escrow_hold') {
                const existing = supabase.__mockDb.escrow_holds.find(h => h.idempotency_key === p.p_idempotency_key);
                if (existing) {
                    return {
                        data: {
                            success: true,
                            already_processed: existing.status === 'settled',
                            in_progress: existing.status !== 'settled',
                            status: existing.status,
                            hold: existing
                        },
                        error: null
                    };
                }
                const user = supabase.__mockDb.users.find(u => u.id === p.p_user_id);
                if (!user) return { data: { success: false, error: 'Usuario no encontrado' }, error: null };
                if (user.credits < p.p_amount) return { error: { message: 'CRÉDITOS_INSUFICIENTES' } };
                user.credits -= p.p_amount;
                const newHold = {
                    id: `hold-${Math.random().toString(36).substr(2, 9)}`,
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
                supabase.__mockDb.escrow_holds.push(newHold);
                return { data: { success: true, already_processed: false, hold: newHold }, error: null };
            }
            if (name === 'atomic_settle_chat_escrow_with_fee') {
                const hold = supabase.__mockDb.escrow_holds.find(h => h.id === p.p_escrow_id);
                if (hold) {
                    const refundCents = hold.amount_cents - p.p_real_cost_cents;
                    const consumer = supabase.__mockDb.users.find(u => u.id === hold.user_id);
                    if (consumer && refundCents > 0) consumer.credits += refundCents / 100;
                    hold.status = 'settled';
                    hold.settled_at = new Date().toISOString();
                    if (p.p_response_payload) hold.response_payload = p.p_response_payload;
                    supabase.__mockDb.transactions.push({
                        id: `tx-cons-${Math.random().toString(36).substr(2, 9)}`,
                        user_id: hold.user_id,
                        type: 'consumption',
                        amount: -p.p_real_cost_cents,
                        description: `Consumo RAG ${p.p_rag_id || ''}`,
                        reference_id: hold.id,
                        resource_type: 'rag',
                        resource_id: p.p_rag_id || null,
                        platform_fee_cents: p.p_platform_fee_cents || 0,
                        created_at: new Date().toISOString()
                    });
                }
                return { data: { success: true }, error: null };
            }
            if (name === 'atomic_refund_escrow_hold') {
                // Reembolsar el hold (fallo de inferencia → refund inmediato en catch)
                const hold = supabase.__mockDb.escrow_holds.find(h => h.id === p.p_hold_id);
                if (hold) {
                    hold.status = 'expired_refunded';
                    const user = supabase.__mockDb.users.find(u => u.id === hold.user_id);
                    if (user) user.credits += hold.amount_cents;
                    supabase.__mockDb.transactions.push({
                        id: `tx-refund-${Math.random().toString(36).substr(2, 9)}`,
                        user_id: hold.user_id,
                        type: 'escrow_refund',
                        amount: 0,
                        description: 'Escrow reembolsado por error en inferencia',
                        reference_id: hold.id,
                        created_at: new Date().toISOString()
                    });
                }
                return { data: { success: true, refunded: hold?.amount_cents || 0 }, error: null };
            }
            return { data: [], error: null };
        });
        return specificRpc(fnName, params);
    });
});

describe('Inferencia RAG & Validación de Reglas de Negocio', () => {

    describe('Validación de API Key externa', () => {
        
        it('debe fallar con 401 y código INVALID_API_KEY si se proporciona una API Key inexistente', async () => {
            const res = await request(app)
                .post('/api/rags/chat')
                .send({
                    message: 'Hola RAG',
                    api_key: 'sk-rag-invalid-key-999'
                });

            expect(res.statusCode).toBe(401);
            expect(res.body).toHaveProperty('code', 'INVALID_API_KEY');
            expect(res.body).toHaveProperty('apiKeyInvalid', true);
            expect(res.body.message).toContain('API Key inválida o incorrecta');
        });

        it('debe responder exitosamente (200) al consultar un RAG gratis con una API Key válida', async () => {
            const res = await request(app)
                .post('/api/rags/chat')
                .send({
                    message: 'Hola RAG gratis',
                    api_key: 'sk-rag-valid-free'
                });

            expect(res.statusCode).toBe(200);
            expect(res.body.message).toBe('Inferencia exitosa.');
            expect(res.body.data).toHaveProperty('answer');
        });

        it('debe autenticar una API Key almacenada SOLO como hash (sin valor plano en BD)', async () => {
            // key-hash-only no tiene columna api_key en el mock: si findByApiKey
            // solo buscara por valor plano, esta consulta fallaría con 401.
            const res = await request(app)
                .post('/api/rags/chat')
                .send({
                    message: 'Hola RAG hash-only',
                    api_key: 'sk-rag-hash-only'
                });

            expect(res.statusCode).toBe(200);
            expect(res.body.message).toBe('Inferencia exitosa.');
        });

        it('debe resolver una API Key legacy (sin hash, pre-migración) por valor plano (lookup dual)', async () => {
            // key-error-emb es legacy (sin api_key_hash) → resuelve por el fallback plano.
            const res = await request(app)
                .post('/api/rags/chat')
                .send({
                    message: 'Fallo de embeddings',
                    api_key: 'sk-rag-error-emb'
                });

            // La key se resuelve (no 401); el 500 viene del modelo de embeddings mockeado.
            expect(res.statusCode).toBe(500);
            expect(res.body.message).toContain('Error en el modelo de embeddings');
        });

        it('debe fallar con 401 si se intenta enviar a una ruta con ID de RAG equivocado usando una API Key que no corresponde a ese RAG', async () => {
            const res = await request(app)
                .post('/api/rags/rag-paid-1/chat')
                .send({
                    message: 'Intento hackear RAG',
                    api_key: 'sk-rag-valid-free' // Asociada a rag-free-1
                });

            expect(res.statusCode).toBe(401);
            expect(res.body.message).toContain('esta clave no está asociada al RAG especificado');
        });
    });

    describe('Control de créditos en RAG pago', () => {

        it('debe fallar con 402 si el usuario dueño de la API Key tiene saldo = 0 en RAG pago', async () => {
            const res = await request(app)
                .post('/api/rags/chat')
                .send({
                    message: 'Pregunta a RAG pago sin saldo',
                    api_key: 'sk-rag-valid-paid-broke'
                });

            expect(res.statusCode).toBe(402);
            expect(res.body.message).toContain('Créditos insuficientes');
        });

        it('debe fallar con 402 si el usuario del chat directo (JWT) tiene saldo = 0 en RAG pago', async () => {
            const res = await request(app)
                .post('/api/rags/rag-paid-1/chat')
                .set('Authorization', `Bearer ${JWT_CONSUMIDOR_POBRE}`)
                .send({
                    message: 'Pregunta a RAG pago directo sin saldo'
                });

            expect(res.statusCode).toBe(402);
            expect(res.body.message).toContain('Créditos insuficientes');
        });

        it('debe permitir la consulta y cobrar créditos si el dueño de la API Key tiene saldo > 0', async () => {
            const initialCredits = supabase.__mockDb.users.find(u => u.id === 'user-owner-api-key').credits;
            
            const res = await request(app)
                .post('/api/rags/chat')
                .send({
                    message: 'Pregunta pagada',
                    api_key: 'sk-rag-valid-paid'
                });

            expect(res.statusCode).toBe(200);
            
            const finalUser = supabase.__mockDb.users.find(u => u.id === 'user-owner-api-key');
            expect(finalUser.credits).toBeLessThan(initialCredits);
            
            // Verificar registro de transacción
            const txn = supabase.__mockDb.transactions.find(t => t.user_id === 'user-owner-api-key');
            expect(txn).toBeDefined();
            expect(txn.amount).toBeLessThan(0);
            expect(txn.type).toBe('consumption');
        });

        it('debe rechazar con 402 si el saldo es insuficiente para el costo estimado (comportamiento estricto del plan v9.0)', async () => {
            // Ponemos créditos bajos (0.01 centavo = $0.0001) — el costo estimado del RAG
            // pago es 2.0 USD = 200 centavos. La RPC atomic_create_escrow_hold valida
            // credits < amount ANTES de debitar (decisión de diseño del plan v9.0 FASE 2),
            // por lo que la consulta se rechaza con 402 en lugar de "permitir la última consulta".
            const user = supabase.__mockDb.users.find(u => u.id === 'user-paid');
            user.credits = 0.01;

            const res = await request(app)
                .post('/api/rags/rag-paid-1/chat')
                .set('Authorization', `Bearer ${JWT_CONSUMIDOR_PAGO}`)
                .send({
                    message: 'Pregunta super cara que gasta todo'
                });

            expect(res.statusCode).toBe(402);
            expect(res.body.message).toContain('Créditos insuficientes');

            const finalUser = supabase.__mockDb.users.find(u => u.id === 'user-paid');
            expect(Number(finalUser.credits)).toBe(0.01); // Sin débito
        });

        it('debe registrar la transacción de consumo con el monto real debitado y no con el estimado inicial', async () => {
            const initialCredits = 10000; // centavos ($100)
            const user = supabase.__mockDb.users.find(u => u.id === 'user-paid');
            user.credits = initialCredits;

            // Inferencia de prueba. Costo flat por query = pricePerCall = 2.0 USD = 200 centavos.
            // El precio es flat, no depende de tokens.
            const res = await request(app)
                .post('/api/rags/rag-paid-1/chat')
                .set('Authorization', `Bearer ${JWT_CONSUMIDOR_PAGO}`)
                .send({ message: 'Calcular costo real exacto' });

            expect(res.statusCode).toBe(200);

            // Costo esperado: flat fee = pricePerCall (centavos)
            const finalUser = supabase.__mockDb.users.find(u => u.id === 'user-paid');
            const realCostCents = 200; // flat fee per call (2.0 USD en centavos)
            expect(finalUser.credits).toBe(initialCredits - realCostCents);

            // La transacción debe registrar la cantidad cobrada real (centavos)
            const txns = supabase.__mockDb.transactions.filter(t => t.user_id === 'user-paid');
            const consumptionTx = txns.find(t => t.type === 'consumption');
            expect(consumptionTx).toBeDefined();
            expect(consumptionTx.amount).toBe(-realCostCents);
        });

        it('no debe alterar tipos o montos de transacciones previas tipo escrow_hold del mismo usuario', async () => {
            // Registrar una transacción histórica de tipo escrow_hold de otro RAG.
            // Los escrow_hold históricos están en DÓLARES (flujo pre-centavos): el
            // controlador solo toca la transacción que él mismo crea (vía transactionId),
            // nunca las previas.
            supabase.__mockDb.transactions.push({
                id: 'tx-historica-old',
                user_id: 'user-paid',
                amount: -5.0,
                type: 'escrow_hold',
                description: 'Hold antiguo que no debe ser tocado'
            });

            const res = await request(app)
                .post('/api/rags/rag-paid-1/chat')
                .set('Authorization', `Bearer ${JWT_CONSUMIDOR_PAGO}`)
                .send({ message: 'Consulta paralela' });

            expect(res.statusCode).toBe(200);

            // Verificar que la transacción histórica sigue intacta
            const oldTx = supabase.__mockDb.transactions.find(t => t.id === 'tx-historica-old');
            expect(oldTx).toBeDefined();
            expect(oldTx.type).toBe('escrow_hold');
            expect(oldTx.amount).toBe(-5.0);
        });

        it('debe reembolsar inmediatamente en el catch y registrar la transacción como fallida ante error de inferencia', async () => {
            const initialCredits = 5000; // centavos ($50)
            const user = supabase.__mockDb.users.find(u => u.id === 'user-paid');
            user.credits = initialCredits;

            // Cambiar dinámicamente la config de rag-error-inf a pago para este test
            const config = supabase.__mockDb.rag_configs.find(c => c.rag_id === 'rag-error-inf');
            config.advanced.pricingModel = 'paid';
            config.advanced.pricePerCall = 5.0;

            // Provocar fallo instantáneo (en el modelo de inferencia)
            const res = await request(app)
                .post('/api/rags/rag-error-inf/chat')
                .set('Authorization', `Bearer ${JWT_CONSUMIDOR_PAGO}`)
                .send({ message: 'Provocar fallo instantáneo' });

            // Debe retornar 500
            expect(res.statusCode).toBe(500);

            // Créditos deben ser reembolsados de inmediato
            const finalUser = supabase.__mockDb.users.find(u => u.id === 'user-paid');
            expect(finalUser.credits).toBe(initialCredits);

            // Escrow debe estar marcado como refunded (instant refund, no TTL expiration).
            // Nota: el estado real del repo es 'expired_refunded' (único estado de refund
            // en EscrowRepository.refundHold) — el test esperaba 'failed_refunded' (desalineado).
            const escrows = supabase.__mockDb.escrow_holds.filter(e => e.user_id === 'user-paid');
            const failedEscrow = escrows.find(e => e.status === 'expired_refunded');
            expect(failedEscrow).toBeDefined();

            // Transacción debe estar marcada como escrow_refund con monto 0
            const refundTx = supabase.__mockDb.transactions.find(t => t.user_id === 'user-paid' && t.type === 'escrow_refund');
            expect(refundTx).toBeDefined();
            expect(refundTx.amount).toBe(0);
        });
    });

    describe('Errores de APIs de Modelos de RAG', () => {

        it('debe retornar un error explícito 500 si la clave o API del modelo de embeddings falla', async () => {
            const res = await request(app)
                .post('/api/rags/chat')
                .send({
                    message: 'Fallo de embeddings',
                    api_key: 'sk-rag-error-emb'
                });

            expect(res.statusCode).toBe(500);
            expect(res.body.message).toContain('Error en el modelo de embeddings');
        });

        it('debe retornar un error explícito 500 si la clave o API de inferencia del LLM falla', async () => {
            const res = await request(app)
                .post('/api/rags/chat')
                .send({
                    message: 'Fallo de inferencia',
                    api_key: 'sk-rag-error-inf'
                });

            expect(res.statusCode).toBe(500);
            expect(res.body.message).toContain('Error en el modelo de inferencia');
        });
    });

    describe('Seguridad y Sanitización', () => {

        it('debe rechazar consultas directas (sin API Key) si no se provee un token de autenticación (JWT)', async () => {
            const res = await request(app)
                .post('/api/rags/rag-free-1/chat')
                .send({
                    message: 'Consulta anónima'
                });

            expect(res.statusCode).toBe(401);
            expect(res.body.message).toContain('Token de autenticación no proporcionado');
        });

        it('debe rechazar consultas directas (sin API Key) si el token de autenticación (JWT) es inválido', async () => {
            const res = await request(app)
                .post('/api/rags/rag-free-1/chat')
                .set('Authorization', 'Bearer invalid-token')
                .send({
                    message: 'Consulta hacker'
                });

            expect(res.statusCode).toBe(401);
            expect(res.body.message).toContain('Token JWT inválido o expirado');
        });

        it('debe sanitizar las contraseñas de Neo4j y las API Keys de modelos al consultar detalles del RAG Node', async () => {
            // Registrar un config con credenciales reales en el mockDb
            supabase.__mockDb.rag_configs.push({
                rag_id: 'rag-private-creds',
                inference_model: 'Gemini 2.5 Pro',
                embedding_model: 'text-embedding-3-large',
                neo4j_uri: 'bolt://localhost:7687',
                neo4j_user: 'neo4j',
                neo4j_password_enc: 'encrypted-super-secret-password-123',
                advanced: {
                    pricingModel: 'free',
                    pricePerCall: 0,
                    neo4jPasswordEnc: 'encrypted-super-secret-password-123',
                    inferenceModel: { model: 'Gemini 2.5 Pro', apiKey: 'real-inference-key-xyz' },
                    embeddingModel: { model: 'text-embedding-3-large', apiKey: 'real-embedding-key-abc' }
                }
            });
            supabase.__mockDb.rag_nodes.push({
                id: 'rag-private-creds',
                title: 'RAG con credenciales privadas',
                visibility: 'public'
            });

            const res = await request(app)
                .get('/api/rags/rag-private-creds');

            expect(res.statusCode).toBe(200);
            
            const config = res.body.data.config;
            expect(config).toBeDefined();
            
            // Verificar que no se exponen credenciales de primer nivel ni metadatos internos
            expect(config.neo4j_password_enc).toBeUndefined();
            expect(config.neo4j_uri).toBeUndefined();
            expect(config.neo4j_user).toBeUndefined();
            
            // Verificar que 'advanced' queda reducido a la whitelist mínima de solo-lectura
            expect(config.advanced.neo4jPasswordEnc).toBeUndefined();
            expect(config.advanced.inferenceModel).toBeUndefined();
            expect(config.advanced.embeddingModel).toBeUndefined();
            expect(config.advanced.pricingModel).toBe('free');
            expect(config.advanced.pricePerCall).toBe(0);
        });

        it('debe sanitizar las contraseñas de Neo4j y las API Keys de modelos al consultar el dashboard público', async () => {
            // Registrar un config con credenciales reales en el mockDb
            supabase.__mockDb.rag_configs.push({
                rag_id: 'rag-private-creds',
                inference_model: 'Gemini 2.5 Pro',
                embedding_model: 'text-embedding-3-large',
                neo4j_uri: 'bolt://localhost:7687',
                neo4j_user: 'neo4j',
                neo4j_password_enc: 'encrypted-super-secret-password-123',
                advanced: {
                    pricingModel: 'free',
                    pricePerCall: 0,
                    neo4jPasswordEnc: 'encrypted-super-secret-password-123',
                    inferenceModel: { model: 'Gemini 2.5 Pro', apiKey: 'real-inference-key-xyz' },
                    embeddingModel: { model: 'text-embedding-3-large', apiKey: 'real-embedding-key-abc' }
                }
            });
            supabase.__mockDb.rag_nodes.push({
                id: 'rag-private-creds',
                title: 'RAG con credenciales privadas',
                visibility: 'public'
            });

            const res = await request(app)
                .get('/api/rags/dashboard');

            expect(res.statusCode).toBe(200);
            
            // Buscar el nodo sanitizado en el array retornado
            const targetRag = res.body.data.find(r => r.id === 'rag-private-creds');
            expect(targetRag).toBeDefined();
            
            const config = targetRag.config;
            expect(config.neo4j_password_enc).toBeUndefined();
            expect(config.advanced.neo4jPasswordEnc).toBeUndefined();
            expect(config.advanced.inferenceModel).toBeUndefined();
            expect(config.advanced.embeddingModel).toBeUndefined();
        });
    });

    describe('Creación de RAG y AuraDB/Neo4j Ingestion', () => {

        it('debe dividir fuentes estáticas en chunks, generar embeddings e invocar la ingesta en Neo4j', async () => {
            const RagCrudService = require('../services/RagCrudService');

            const ragData = {
                title: 'RAG Ingest Test',
                short_description: 'Prueba de ingesta de datos',
                dataSources: [
                    {
                        type: 'static_file',
                        source_id: 'test-src-1',
                        name: 'Documento Legal 1',
                        description: 'Normativa interna de la empresa',
                        concepts: 'contratos, leyes, corporativo',
                        url: 'test-doc.txt'
                    }
                ]
            };

            const configData = {
                inference_model: 'gemini-2.5-pro',
                embedding_model: 'text-embedding-3-large',
                neo4j_uri: 'bolt://test-neo4j-uri:7687',
                neo4j_user: 'neo4j',
                neo4j_password_enc: 'encrypted-test-password',
                advanced: {
                    pricingModel: 'free',
                    pricePerCall: 0,
                    embeddingModel: { model: 'text-embedding-3-large', apiKey: 'test-key' }
                }
            };

            const result = await RagCrudService.createRagAggregate(
                { ragNode: ragData, ragConfig: configData, dataSources: ragData.dataSources },
                'user-paid'
            );

            expect(result.ragNode).toBeDefined();
            expect(result.ragNode.title).toBe('RAG Ingest Test');

            // Verificar que se guardó en Supabase (mockDb)
            const ds = supabase.__mockDb.data_sources.find(s => s.rag_id === result.ragNode.id);
            expect(ds).toBeDefined();
            expect(ds.concepts).toBe('contratos, leyes, corporativo');
        });

        it('debe crear el RAG pero el worker asíncrono debe marcar la fuente como failed y el RAG como degraded ante error de embeddings', async () => {
            const fs = require('fs');
            const RagCrudService = require('../services/RagCrudService');
            const JobQueueService = require('../services/JobQueueService');
            const { encrypt: testEncrypt } = require('../lib/crypto');

            // Crear archivo temporal para evitar error de "Archivo no encontrado"
            fs.writeFileSync('fail-doc.txt', 'Contenido de prueba para fallar ingesta');

            try {
                const ragData = {
                    title: 'RAG Ingest Fail Test',
                    dataSources: [
                        {
                            type: 'static_file',
                            source_id: 'fail-src',
                            name: 'Documento Ingest Fails',
                            url: 'fail-doc.txt'
                        }
                    ]
                };

                const configData = {
                    inference_model: 'gemini-2.5-pro',
                    embedding_model: 'error-model',
                    neo4j_uri: 'bolt://test-neo4j-uri:7687',
                    neo4j_user: 'neo4j',
                    neo4j_password_enc: testEncrypt('test-neo4j-password')
                };

                // 1. La creación síncrona debe tener éxito (SRP)
                const result = await RagCrudService.createRagAggregate(
                { ragNode: ragData, ragConfig: configData, dataSources: ragData.dataSources },
                'user-paid'
            );
                expect(result.ragNode).toBeDefined();
                expect(result.ragNode.title).toBe('RAG Ingest Fail Test');

                // Verificar que se guardó en Supabase (mockDb)
                const ds = supabase.__mockDb.data_sources.find(s => s.rag_id === result.ragNode.id);
                expect(ds).toBeDefined();

                // 2. Ejecutar el worker de ingesta asíncrona manualmente usando el helper de testing
                const ingestHandler = JobQueueService.__getHandler('ingest-file');
                expect(ingestHandler).toBeDefined();

                // Ejecutar el handler y esperar que lance error de embeddings
                await expect(
                    ingestHandler({
                        ragId: result.ragNode.id,
                        fileSourceIds: [ds.id]
                    })
                ).rejects.toThrow('Error en el modelo de embeddings');

                // 3. Verificar que la fuente se marcó como failed y el RAG como degraded
                const updatedDs = supabase.__mockDb.data_sources.find(s => s.id === ds.id);
                expect(updatedDs.status).toBe('failed');
                expect(updatedDs.error).toContain('Error en el modelo de embeddings');

                const updatedRag = supabase.__mockDb.rag_nodes.find(r => r.id === result.ragNode.id);
                expect(updatedRag.status).toBe('degraded');
            } finally {
                // Limpiar archivo temporal
                try {
                    fs.unlinkSync('fail-doc.txt');
                } catch (e) {}
            }
        });
    });

});
