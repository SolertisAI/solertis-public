'use strict';

/**
 * @file phase6.cu22.discoverAndNotif.test.js
 * @description Suite de pruebas Fase 6.1 — CU22 (Explorar Catálogo Global & Model Registry)
 *   y Notifications API (`/api/notifications`, [[Refactor CU04]]).
 */

const express = require('express');
const request = require('supertest');

// ─── Mocks globales ──────────────────────────────────────────────────────────
const mockState = {
    ragNodes: [],
    mcpNodes: [],
    notifications: [],
    fromTables: [],
    rangeCalls: [],
    selectCalls: [],
    orCalls: [],
};

function mockCreateSupabaseBuilder(table) {
    mockState.fromTables.push(table);
    const ctx = {
        table,
        selectArgs: null,
        eqFilters: {},
        isFilters: {},
        orExpr: null,
        rangeArgs: null,
        updatePayload: null,
        expectMaybeSingle: false,
    };

    const executeQuery = () => {
        if (table === 'rag_nodes') {
            const all = mockState.ragNodes.filter((r) => r.visibility === 'public');
            const [start, end] = ctx.rangeArgs || [0, all.length - 1];
            const sliced = all.slice(start, end + 1);
            return { data: sliced, count: all.length, error: null };
        }

        if (table === 'mcp_nodes') {
            const all = mockState.mcpNodes.filter((m) => m.visibility === 'public');
            const [start, end] = ctx.rangeArgs || [0, all.length - 1];
            const sliced = all.slice(start, end + 1);
            return { data: sliced, count: all.length, error: null };
        }

        if (table === 'notifications') {
            let rows = mockState.notifications.filter((n) => {
                if (ctx.eqFilters.user_id && n.user_id !== ctx.eqFilters.user_id) return false;
                if (ctx.eqFilters.id && n.id !== ctx.eqFilters.id) return false;
                if (Object.prototype.hasOwnProperty.call(ctx.isFilters, 'read_at')) {
                    if (ctx.isFilters.read_at === null && n.read_at !== null) return false;
                }
                return true;
            });

            if (ctx.updatePayload) {
                const updated = rows.map((row) => {
                    Object.assign(row, ctx.updatePayload);
                    return { ...row };
                });
                if (ctx.expectMaybeSingle) {
                    return { data: updated[0] || null, error: null };
                }
                return { data: updated, error: null };
            }

            if (ctx.selectArgs && ctx.selectArgs.options && ctx.selectArgs.options.head) {
                return { data: null, count: rows.length, error: null };
            }

            const total = rows.length;
            if (ctx.rangeArgs) {
                const [start, end] = ctx.rangeArgs;
                rows = rows.slice(start, end + 1);
            }
            return { data: rows, count: total, error: null };
        }

        return { data: [], count: 0, error: null };
    };

    const builder = {
        select: jest.fn((cols, options) => {
            ctx.selectArgs = { cols, options };
            mockState.selectCalls.push({ table, cols, options });
            return builder;
        }),
        eq: jest.fn((col, val) => {
            ctx.eqFilters[col] = val;
            return builder;
        }),
        is: jest.fn((col, val) => {
            ctx.isFilters[col] = val;
            return builder;
        }),
        or: jest.fn((expr) => {
            ctx.orExpr = expr;
            mockState.orCalls.push({ table, expr });
            return builder;
        }),
        overlaps: jest.fn(() => builder),
        order: jest.fn(() => builder),
        range: jest.fn((from, to) => {
            ctx.rangeArgs = [from, to];
            mockState.rangeCalls.push({ table, from, to });
            return builder;
        }),
        update: jest.fn((payload) => {
            ctx.updatePayload = payload;
            return builder;
        }),
        maybeSingle: jest.fn(async () => {
            ctx.expectMaybeSingle = true;
            return executeQuery();
        }),
        single: jest.fn(async () => {
            ctx.expectMaybeSingle = true;
            const res = executeQuery();
            if (!res.data) return { data: null, error: { code: 'PGRST116', message: 'Not found' } };
            return res;
        }),
        then: (resolve, reject) => {
            try {
                resolve(executeQuery());
            } catch (err) {
                if (reject) reject(err);
            }
        },
    };

    return builder;
}

jest.mock('../lib/logger', () => ({
    info: jest.fn(),
    warn: jest.fn(),
    error: jest.fn(),
    debug: jest.fn(),
}));

jest.mock('../lib/supabase', () => ({
    auth: {
        getUser: jest.fn(async (token) => {
            if (token === 'token-alice') {
                return { data: { user: { id: 'user-alice', email: 'alice@test.dev', user_metadata: {} } }, error: null };
            }
            if (token === 'token-bob') {
                return { data: { user: { id: 'user-bob', email: 'bob@test.dev', user_metadata: {} } }, error: null };
            }
            return { data: { user: null }, error: new Error('Invalid token') };
        }),
    },
    from: jest.fn((table) => mockCreateSupabaseBuilder(table)),
    rpc: jest.fn(async () => ({ data: [], error: null })),
}));

// Módulos bajo prueba
const { SafeSearchFilterBuilder } = require('../services/discover/SafeSearchFilterBuilder');
const {
    RagCatalogStrategy,
    McpCatalogStrategy,
    UnifiedDiscoverSqlStrategy,
} = require('../services/discover/CatalogStrategies');
const { CatalogReadCacheProxy } = require('../proxies/CatalogReadCacheProxy');
const { RedisCache, redisCache } = require('../lib/redisCache');
const { ModelRegistryService } = require('../services/ModelRegistryService');
const { hashSha256 } = require('../lib/crypto');
const discoverRoutes = require('../routes/discover.routes');
const modelRoutes = require('../routes/model.routes');
const notificationRoutes = require('../routes/notification.routes');

function buildApp() {
    const app = express();
    app.use(express.json());
    app.use('/api/discover', discoverRoutes);
    app.use('/api/models', modelRoutes);
    app.use('/api/notifications', notificationRoutes);
    app.use((err, _req, res, _next) => {
        res.status(err.statusCode || 500).json({ error: err.message });
    });
    return app;
}

describe('Phase 6.1 — CU22 (Explorar Catálogo Global & Model Registry) + Notifications API', () => {
    let app;

    beforeEach(() => {
        app = buildApp();
        jest.clearAllMocks();
        redisCache.clear();
        mockState.fromTables.length = 0;
        mockState.rangeCalls.length = 0;
        mockState.selectCalls.length = 0;
        mockState.orCalls.length = 0;

        mockState.ragNodes = [
            { id: 'rag-1', title: 'RAG Legal', visibility: 'public', created_at: '2026-05-05T10:00:00Z', stars: 12 },
            { id: 'rag-2', title: 'RAG Bio', visibility: 'public', created_at: '2026-05-03T10:00:00Z', stars: 5 },
            { id: 'rag-3', title: 'RAG Finance', visibility: 'public', created_at: '2026-05-01T10:00:00Z', stars: 20 },
            { id: 'rag-priv', title: 'RAG Private', visibility: 'private', created_at: '2026-05-06T10:00:00Z', stars: 99 },
        ];

        mockState.mcpNodes = [
            { id: 'mcp-1', title: 'MCP Search', tool_name: 'web_search', visibility: 'public', created_at: '2026-05-04T10:00:00Z', total_calls: 100 },
            { id: 'mcp-2', title: 'MCP Calc', tool_name: 'calc', visibility: 'public', created_at: '2026-05-02T10:00:00Z', total_calls: 50 },
        ];

        mockState.notifications = [
            {
                id: 'notif-1',
                user_id: 'user-alice',
                type: 'payout',
                title: 'Recompensa acreditada',
                message: 'Ganaste 250 créditos.',
                metadata: { campaign_id: 'camp-1' },
                read_at: null,
                created_at: '2026-05-05T12:00:00Z',
            },
            {
                id: 'notif-2',
                user_id: 'user-alice',
                type: 'info',
                title: 'Campaña finalizada',
                message: 'La campaña cerró.',
                metadata: {},
                read_at: '2026-05-04T12:00:00Z',
                created_at: '2026-05-04T12:00:00Z',
            },
            {
                id: 'notif-bob-1',
                user_id: 'user-bob',
                type: 'payout',
                title: 'Notificación de Bob',
                message: 'Solo Bob puede verla.',
                metadata: {},
                read_at: null,
                created_at: '2026-05-05T13:00:00Z',
            },
        ];
    });

    afterAll(async () => {
        await redisCache.disconnect();
    });

    // ─── 1. SafeSearchFilterBuilder ──────────────────────────────────────────
    describe('SafeSearchFilterBuilder', () => {
        it('escapa payloads de PostgREST Filter Injection y caracteres de control', () => {
            const payload = 'ai,visibility.eq.private),(id.neq.0)*%\\_\x00\x07test';
            const spec = SafeSearchFilterBuilder.buildSafeSpec({ query: payload });

            expect(spec.sanitizedQuery).not.toContain(',');
            expect(spec.sanitizedQuery).not.toContain('(');
            expect(spec.sanitizedQuery).not.toContain(')');
            expect(spec.sanitizedQuery).not.toContain('*');
            expect(spec.sanitizedQuery).not.toMatch(/[\x00-\x1f\x7f]/);
            expect(spec.sanitizedQuery).toContain('\\%');
            expect(spec.sanitizedQuery).toContain('\\\\');
            expect(spec.sanitizedQuery).toContain('\\_');
        });

        it('normaliza paginación acotando limit <= 50 y offset >= 0', () => {
            const over = SafeSearchFilterBuilder.buildSafeSpec({ limit: 500, offset: -25 });
            expect(over.limit).toBe(50);
            expect(over.offset).toBe(0);

            const zero = SafeSearchFilterBuilder.buildSafeSpec({ limit: 0, offset: 15 });
            expect(zero.limit).toBe(1);
            expect(zero.offset).toBe(15);

            const defaults = SafeSearchFilterBuilder.buildSafeSpec({});
            expect(defaults.limit).toBe(50);
            expect(defaults.offset).toBe(0);
        });

        it('valida type, sort y genera cacheKey determinística', () => {
            const spec1 = SafeSearchFilterBuilder.buildSafeSpec({
                query: 'rag',
                type: 'RAG',
                tags: ['ai', 'nlp'],
                sort: 'stars',
                sortOrder: 'asc',
                limit: 10,
                offset: 0,
            });
            const spec2 = SafeSearchFilterBuilder.buildSafeSpec({
                query: 'rag',
                type: 'rag',
                tags: 'nlp,ai',
                sort: 'stars',
                sortOrder: 'asc',
                limit: 10,
                offset: 0,
            });

            expect(spec1.type).toBe('rag');
            expect(spec1.isUnsupportedType).toBe(false);
            expect(spec1.sort).toBe('stars');
            expect(spec1.sortOrder).toBe('asc');
            expect(spec1.cacheKey).toBe(spec2.cacheKey);

            const badSort = SafeSearchFilterBuilder.buildSafeSpec({ sort: 'DROP TABLE', type: 'factory' });
            expect(badSort.sort).toBe('created_at');
            expect(badSort.isUnsupportedType).toBe(true);
        });
    });

    // ─── 2. CatalogReadCacheProxy ────────────────────────────────────────────
    describe('CatalogReadCacheProxy', () => {
        it('ejecuta estrategia en cache MISS, pobla RedisCache con TTL y sirve HIT sin re-consultar', async () => {
            const localCache = new RedisCache({ forceMemory: true });
            const proxy = new CatalogReadCacheProxy({ cache: localCache, catalogTtlSeconds: 60 });
            const setExSpy = jest.spyOn(localCache, 'setEx');

            const strategy = {
                executeQuery: jest.fn(async () => ({
                    data: [{ id: 'rag-1', type: 'rag' }],
                    count: 1,
                    totalCount: 1,
                    hasMore: false,
                })),
            };

            const spec = SafeSearchFilterBuilder.buildSafeSpec({ query: 'legal', type: 'rag', limit: 10, offset: 0 });

            // 1. MISS -> ejecuta estrategia y guarda en caché
            const first = await proxy.getOrFetchCatalog(spec, strategy);
            expect(strategy.executeQuery).toHaveBeenCalledTimes(1);
            expect(setExSpy).toHaveBeenCalledWith(spec.cacheKey, 60, first);

            // 2. HIT -> retorna desde caché sin invocar estrategia
            const second = await proxy.getOrFetchCatalog(spec, strategy);
            expect(strategy.executeQuery).toHaveBeenCalledTimes(1);
            expect(second).toEqual(first);

            // 3. Invalidate -> siguiente llamada vuelve a ser MISS
            await proxy.invalidateCatalog();
            await proxy.getOrFetchCatalog(spec, strategy);
            expect(strategy.executeQuery).toHaveBeenCalledTimes(2);

            await localCache.disconnect();
        });
    });

    // ─── 3. CatalogStrategies (SQL .range + count:'exact' + 0 factory_nodes) ─
    describe('CatalogStrategies & GET /api/discover', () => {
        it('RagCatalogStrategy aplica .range(offset, offset + limit - 1) y { count: "exact" }', async () => {
            const strategy = new RagCatalogStrategy();
            const spec = SafeSearchFilterBuilder.buildSafeSpec({ type: 'rag', limit: 2, offset: 1 });

            const res = await strategy.executeQuery(spec);

            expect(mockState.fromTables).toEqual(['rag_nodes']);
            expect(mockState.fromTables).not.toContain('factory_nodes');
            expect(mockState.selectCalls[0].options).toEqual({ count: 'exact' });
            expect(mockState.rangeCalls[0]).toEqual({ table: 'rag_nodes', from: 1, to: 2 });
            expect(res.data).toHaveLength(2);
            expect(res.count).toBe(3); // 3 públicos (excluye rag-priv)
            expect(res.hasMore).toBe(false);
        });

        it('McpCatalogStrategy aplica .range(offset, offset + limit - 1) y { count: "exact" }', async () => {
            const strategy = new McpCatalogStrategy();
            const spec = SafeSearchFilterBuilder.buildSafeSpec({ type: 'mcp', limit: 1, offset: 0 });

            const res = await strategy.executeQuery(spec);

            expect(mockState.fromTables).toEqual(['mcp_nodes']);
            expect(mockState.selectCalls[0].options).toEqual({ count: 'exact' });
            expect(mockState.rangeCalls[0]).toEqual({ table: 'mcp_nodes', from: 0, to: 0 });
            expect(res.data).toHaveLength(1);
            expect(res.data[0].type).toBe('mcp');
            expect(res.count).toBe(2);
            expect(res.hasMore).toBe(true);
        });

        it('UnifiedDiscoverSqlStrategy pagina con .range(...) en rag_nodes y mcp_nodes con 0 llamadas a factory_nodes', async () => {
            const strategy = new UnifiedDiscoverSqlStrategy();
            const spec = SafeSearchFilterBuilder.buildSafeSpec({ limit: 2, offset: 0 });

            const res = await strategy.executeQuery(spec);

            expect(mockState.fromTables).toContain('rag_nodes');
            expect(mockState.fromTables).toContain('mcp_nodes');
            expect(mockState.fromTables).not.toContain('factory_nodes');
            expect(mockState.rangeCalls).toEqual(
                expect.arrayContaining([
                    { table: 'rag_nodes', from: 0, to: 1 },
                    { table: 'mcp_nodes', from: 0, to: 1 },
                ])
            );
            expect(res.data).toHaveLength(2);
            expect(res.count).toBe(5); // 3 RAG públicos + 2 MCP públicos
            expect(res.hasMore).toBe(true);
        });

        it('GET /api/discover responde 200 con Cache-Control, paginación y 0 llamadas a factory_nodes', async () => {
            const res = await request(app).get('/api/discover?limit=2&offset=0');

            expect(res.status).toBe(200);
            expect(res.headers['cache-control']).toBe('public, max-age=60');
            expect(res.body.data).toHaveLength(2);
            expect(res.body.count).toBe(5);
            expect(res.body.hasMore).toBe(true);
            expect(mockState.fromTables).not.toContain('factory_nodes');
        });
    });

    // ─── 4. ModelRegistryService & ETag / 304 Not Modified ───────────────────
    describe('ModelRegistryService & GET /api/models/registry', () => {
        it('genera ETag determinístico usando hashSha256', () => {
            const svc = new ModelRegistryService();
            const snapshot = svc.buildRegistrySnapshot('chat');
            const expectedHash = hashSha256(JSON.stringify(snapshot.payload)).slice(0, 32);

            expect(snapshot.etag).toBe(`"${expectedHash}"`);
            expect(svc.matchesEtag(snapshot.etag, snapshot.etag)).toBe(true);
            expect(svc.matchesEtag(`W/${snapshot.etag}`, snapshot.etag)).toBe(true);
            expect(svc.matchesEtag('"different-etag"', snapshot.etag)).toBe(false);
        });

        it('GET /api/models/registry retorna 200 con ETag y 304 Not Modified al coincidir If-None-Match', async () => {
            const firstRes = await request(app).get('/api/models/registry?capability=chat');
            expect(firstRes.status).toBe(200);
            expect(firstRes.headers['cache-control']).toBe('public, max-age=300');
            expect(firstRes.headers['etag']).toMatch(/^"[a-f0-9]{32}"$/);
            expect(firstRes.body).toHaveProperty('providers');
            expect(firstRes.body).toHaveProperty('models');
            expect(firstRes.body).toHaveProperty('embeddingModels');

            const etag = firstRes.headers['etag'];

            const cachedRes = await request(app)
                .get('/api/models/registry?capability=chat')
                .set('If-None-Match', etag);

            expect(cachedRes.status).toBe(304);
            expect(cachedRes.headers['etag']).toBe(etag);
            expect(cachedRes.text).toBe('');
        });

        it('GET /api/models/registry retorna 400 para capability inválida', async () => {
            const res = await request(app).get('/api/models/registry?capability=invalid');
            expect(res.status).toBe(400);
            expect(res.body.error).toMatch(/capability inválida/i);
        });
    });

    // ─── 5. Notifications API (/api/notifications) ───────────────────────────
    describe('Notifications API (/api/notifications)', () => {
        it('rechaza peticiones sin JWT con 401', async () => {
            const res = await request(app).get('/api/notifications');
            expect(res.status).toBe(401);

            const patchRes = await request(app).patch('/api/notifications/notif-1/read');
            expect(patchRes.status).toBe(401);
        });

        it('GET /api/notifications devuelve solo las notificaciones del usuario autenticado + unreadCount', async () => {
            const res = await request(app)
                .get('/api/notifications?limit=10&offset=0')
                .set('Authorization', 'Bearer token-alice');

            expect(res.status).toBe(200);
            expect(res.body.data).toHaveLength(2);
            expect(res.body.data.every((n) => n.user_id === 'user-alice')).toBe(true);
            expect(res.body.count).toBe(2);
            expect(res.body.unreadCount).toBe(1);

            // Filtro unreadOnly=true
            const unreadRes = await request(app)
                .get('/api/notifications?unreadOnly=true')
                .set('Authorization', 'Bearer token-alice');

            expect(unreadRes.status).toBe(200);
            expect(unreadRes.body.data).toHaveLength(1);
            expect(unreadRes.body.data[0].id).toBe('notif-1');
            expect(unreadRes.body.data[0].read_at).toBeNull();
        });

        it('PATCH /api/notifications/:id/read marca como leída una notificación propia y bloquea ajenas (404)', async () => {
            // Bob intenta marcar la notificación de Alice -> 404 (propiedad en SQL)
            const forbiddenRes = await request(app)
                .patch('/api/notifications/notif-1/read')
                .set('Authorization', 'Bearer token-bob');

            expect(forbiddenRes.status).toBe(404);
            expect(mockState.notifications.find((n) => n.id === 'notif-1').read_at).toBeNull();

            // Alice marca su propia notificación -> 200 con read_at poblado
            const okRes = await request(app)
                .patch('/api/notifications/notif-1/read')
                .set('Authorization', 'Bearer token-alice');

            expect(okRes.status).toBe(200);
            expect(okRes.body.data.id).toBe('notif-1');
            expect(okRes.body.data.read_at).toBeTruthy();
        });

        it('PATCH /api/notifications/read-all marca todas las no leídas del usuario autenticado sin afectar a otros', async () => {
            const res = await request(app)
                .patch('/api/notifications/read-all')
                .set('Authorization', 'Bearer token-alice');

            expect(res.status).toBe(200);
            expect(res.body.updated).toBe(1);
            expect(res.body.read_at).toBeTruthy();

            // La notificación de Bob sigue sin leer
            const bobNotif = mockState.notifications.find((n) => n.id === 'notif-bob-1');
            expect(bobNotif.read_at).toBeNull();
        });
    });
});
