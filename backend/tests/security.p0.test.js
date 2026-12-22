'use strict';

/**
 * @file security.p0.test.js
 * @description Suite de pruebas de seguridad P0 (Fase 0.2):
 *   - CU07 (McpController): Mass Assignment, IDOR en getMcpTool, PostgREST Filter Injection
 *   - CU03 (ToolSkillService): Validación anti-SSRF en addTool
 *   - CU10 (RagChatController): Anti-IDOR y existencia de RAG en createApiKey
 *   - CU13 (DiscussionController, NotebookController, CodeController): Visibilidad de RAG padre
 *     en lecturas/escrituras + sanitización anti-CRLF en Content-Disposition
 *   - CU22 (DiscoverService): Escapado de filters.query + eliminación de consulta muerta a factory_nodes
 */

const express = require('express');
const request = require('supertest');

// ─── Mocks globales ──────────────────────────────────────────────────────────
const mockDb = {
    rag_nodes: {},
    mcp_nodes: {},
    discussions: {},
    discussion_comments: [],
    discussion_votes: [],
    rag_scripts: {},
    script_votes: [],
    tools: [],
};

const mockRecorded = {
    fromTables: [],
    orCalls: [],
    mcpUpdates: [],
    toolsInserted: [],
};

function mockMakeQueryBuilder(table) {
    mockRecorded.fromTables.push(table);
    const state = {
        table,
        filters: {},
        updatePayload: null,
        insertPayload: null,
        isDelete: false,
    };

    const builder = {
        select: jest.fn(() => builder),
        eq: jest.fn((col, val) => {
            state.filters[col] = val;
            return builder;
        }),
        or: jest.fn((expr) => {
            mockRecorded.orCalls.push({ table, expr });
            return builder;
        }),
        order: jest.fn(() => builder),
        limit: jest.fn(() => builder),
        range: jest.fn(() => builder),
        update: jest.fn((payload) => {
            state.updatePayload = payload;
            if (table === 'mcp_nodes') mockRecorded.mcpUpdates.push(payload);
            return builder;
        }),
        insert: jest.fn((payload) => {
            state.insertPayload = payload;
            if (table === 'tools') mockRecorded.toolsInserted.push(payload);
            return builder;
        }),
        delete: jest.fn(() => {
            state.isDelete = true;
            return builder;
        }),
        maybeSingle: jest.fn(async () => ({ data: null, error: null })),
        single: jest.fn(async () => {
            if (table === 'rag_nodes') {
                const row = mockDb.rag_nodes[state.filters.id] || null;
                return row ? { data: row, error: null } : { data: null, error: { code: 'PGRST116' } };
            }
            if (table === 'mcp_nodes') {
                const row = mockDb.mcp_nodes[state.filters.id] || null;
                if (state.updatePayload && row) {
                    return { data: { ...row, ...state.updatePayload }, error: null };
                }
                return row ? { data: row, error: null } : { data: null, error: { code: 'PGRST116' } };
            }
            if (table === 'discussions') {
                if (state.insertPayload) {
                    return { data: { id: 'disc-new', ...state.insertPayload }, error: null };
                }
                const row = mockDb.discussions[state.filters.id] || null;
                return row ? { data: row, error: null } : { data: null, error: { code: 'PGRST116' } };
            }
            if (table === 'rag_scripts') {
                if (state.insertPayload) {
                    return { data: { id: 'script-new', created_at: new Date().toISOString(), ...state.insertPayload }, error: null };
                }
                const row = mockDb.rag_scripts[state.filters.id] || null;
                if (row && (!state.filters.rag_id || row.rag_id === state.filters.rag_id)) {
                    return { data: row, error: null };
                }
                return { data: null, error: { code: 'PGRST116' } };
            }
            if (table === 'tools' && state.insertPayload) {
                return { data: { id: 'tool-new', ...state.insertPayload }, error: null };
            }
            return { data: null, error: null };
        }),
        then: (resolve) => {
            if (table === 'rag_nodes') {
                resolve({ data: Object.values(mockDb.rag_nodes).filter(r => r.visibility === 'public'), error: null });
                return;
            }
            if (table === 'mcp_nodes') {
                resolve({ data: Object.values(mockDb.mcp_nodes).filter(m => m.visibility === 'public'), error: null });
                return;
            }
            if (table === 'discussions') {
                resolve({ data: Object.values(mockDb.discussions).filter(d => d.rag_id === state.filters.rag_id), error: null });
                return;
            }
            if (table === 'discussion_comments') {
                resolve({ data: mockDb.discussion_comments, error: null });
                return;
            }
            if (table === 'rag_scripts') {
                resolve({ data: Object.values(mockDb.rag_scripts).filter(s => s.rag_id === state.filters.rag_id), error: null });
                return;
            }
            if (table === 'script_votes') {
                resolve({ data: mockDb.script_votes, error: null });
                return;
            }
            resolve({ data: [], error: null });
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
            if (token === 'token-owner') return { data: { user: { id: 'owner-1' } }, error: null };
            if (token === 'token-other') return { data: { user: { id: 'other-2' } }, error: null };
            return { data: { user: null }, error: new Error('Invalid token') };
        }),
    },
    from: jest.fn((table) => mockMakeQueryBuilder(table)),
    rpc: jest.fn(async () => ({ data: 1, error: null })),
}));

jest.mock('../services/McpVoteService', () => ({
    listAggregates: jest.fn(async () => []),
    summaryFor: jest.fn(async () => ({ likes: 0, dislikes: 0, total_uses: 0 })),
}));

jest.mock('../services/BadgeService', () => ({
    awardBadge: jest.fn(async () => {}),
}));

const mockCreateKey = jest.fn(async (userId, ragId, provider) => ({
    id: 'key-1',
    user_id: userId,
    rag_id: ragId,
    provider_name: provider,
    api_key: 'sk-rag-test123',
}));

jest.mock('../repositories/ApiKeyRepository', () => ({
    createKey: (...args) => mockCreateKey(...args),
    findByUserAndRag: jest.fn(async () => []),
    deleteKeyById: jest.fn(async () => {}),
}));

// Importar módulos bajo prueba
const McpController = require('../controllers/McpController');
const { control_ConfigurarCapacidadesRAG } = require('../controls/control_ConfigurarCapacidadesRAG');
const SsrfValidator = require('../services/SsrfValidator');
const RagChatController = require('../controllers/RagChatController');
const DiscussionController = require('../controllers/DiscussionController');
const NotebookController = require('../controllers/NotebookController');
const CodeController = require('../controllers/CodeController');
const controlExplorarCatalogoGlobal = require('../controls/control_ExplorarCatalogoGlobal');
const { sanitizeDownloadFilename, escapePostgrestFilter } = require('../lib/securityHelpers');

// App Express de pruebas
function buildTestApp() {
    const app = express();
    app.use(express.json());

    const injectAuth = (req, _res, next) => {
        const hdr = req.headers['x-test-user'];
        if (hdr) req.user = { id: hdr };
        next();
    };

    // CU07
    app.get('/api/mcp/search', McpController.searchMcpTools);
    app.get('/api/mcp/:id', McpController.getMcpTool);
    app.patch('/api/mcp/:id', injectAuth, McpController.updateMcpNode);

    // CU10
    app.post('/api/rags/:id/keys', injectAuth, RagChatController.createApiKey);

    // CU13
    app.get('/api/rags/:id/discussions', DiscussionController.getDiscussions);
    app.post('/api/rags/:id/discussions', injectAuth, DiscussionController.createDiscussion);
    app.get('/api/discussions/:discussionId', DiscussionController.getDiscussionDetail);
    app.post('/api/discussions/:discussionId/comments', injectAuth, DiscussionController.addComment);
    app.post('/api/discussions/:discussionId/vote', injectAuth, DiscussionController.toggleVote);

    app.get('/api/rags/:id/notebooks', NotebookController.getNotebooks);
    app.post('/api/rags/:id/notebooks', injectAuth, NotebookController.uploadNotebook);
    app.get('/api/rags/:id/notebooks/:nid/download', NotebookController.downloadNotebook);
    app.get('/api/rags/:id/notebooks/:nid/file', NotebookController.getNotebookFile);

    app.get('/api/rags/:id/scripts', CodeController.getScripts);
    app.post('/api/rags/:id/scripts', injectAuth, CodeController.createScript);
    app.get('/api/rags/:id/scripts/votes', injectAuth, CodeController.getVoteStatuses);
    app.post('/api/rags/:id/scripts/:scriptId/vote', injectAuth, CodeController.toggleScriptVote);
    app.delete('/api/rags/:id/scripts/:scriptId', injectAuth, CodeController.deleteScript);

    app.use((err, _req, res, _next) => {
        res.status(err.statusCode || 500).json({ error: err.message, code: err.code });
    });

    return app;
}

describe('Phase 0.2 — Backend P0 Security Patches', () => {
    let app;

    beforeEach(() => {
        app = buildTestApp();
        jest.clearAllMocks();
        mockRecorded.fromTables.length = 0;
        mockRecorded.orCalls.length = 0;
        mockRecorded.mcpUpdates.length = 0;
        mockRecorded.toolsInserted.length = 0;

        mockDb.rag_nodes = {
            'rag-public': { id: 'rag-public', visibility: 'public', creator_id: 'owner-1', created_at: '2026-01-02T00:00:00Z' },
            'rag-private': { id: 'rag-private', visibility: 'private', creator_id: 'owner-1', created_at: '2026-01-01T00:00:00Z' },
        };
        mockDb.mcp_nodes = {
            'mcp-public': { id: 'mcp-public', title: 'Public Tool', visibility: 'public', creator_id: 'owner-1', created_at: '2026-01-02T00:00:00Z' },
            'mcp-private': { id: 'mcp-private', title: 'Secret Tool', visibility: 'private', creator_id: 'owner-1', created_at: '2026-01-01T00:00:00Z' },
        };
        mockDb.discussions = {
            'disc-priv': { id: 'disc-priv', rag_id: 'rag-private', title: 'Secret Disc', votes: 1, replies_count: 0 },
            'disc-pub': { id: 'disc-pub', rag_id: 'rag-public', title: 'Public Disc', votes: 2, replies_count: 1 },
        };
        mockDb.rag_scripts = {
            'nb-priv': {
                id: 'nb-priv',
                rag_id: 'rag-private',
                user_id: 'owner-1',
                title: 'secret.ipynb',
                content: '{"nbformat":4,"cells":[]}',
            },
            'nb-crlf': {
                id: 'nb-crlf',
                rag_id: 'rag-public',
                user_id: 'owner-1',
                title: 'evil.ipynb"\r\nSet-Cookie: pwned=1\r\nX-Injected: yes/../../secret',
                content: '{"nbformat":4,"cells":[]}',
            },
            'script-priv': {
                id: 'script-priv',
                rag_id: 'rag-private',
                user_id: 'owner-1',
                title: 'secret.py',
                content: 'print("secret")',
            },
        };
    });

    // ─── CU07: McpController ─────────────────────────────────────────────────
    describe('CU07 — McpController P0 Security', () => {
        it('updateMcpNode debe aplicar whitelist estricta y descartar campos protegidos (anti-Mass Assignment)', async () => {
            const res = await request(app)
                .patch('/api/mcp/mcp-private')
                .set('x-test-user', 'owner-1')
                .send({
                    title: 'Updated Safe Title',
                    description: 'Safe desc',
                    visibility: 'public',
                    // Campos prohibidos (Mass Assignment)
                    creator_id: 'attacker-999',
                    creator_username: 'admin',
                    total_calls: 999999,
                    unique_users: 50000,
                    avg_response_ms: 1,
                    revenue_generated_cents: 999999,
                    is_verified: true,
                    verified: true,
                    rating: 5.0,
                    is_active: false,
                    runtime: 'arbitrary-eval',
                    price_per_call_cents: 500,
                });

            expect(res.status).toBe(200);
            expect(mockRecorded.mcpUpdates).toHaveLength(1);
            const payload = mockRecorded.mcpUpdates[0];

            expect(payload.title).toBe('Updated Safe Title');
            expect(payload.description).toBe('Safe desc');
            expect(payload.visibility).toBe('public');
            expect(payload.runtime).toBe('external-http');
            expect(payload.price_per_call_cents).toBe(0);

            expect(payload.creator_id).toBeUndefined();
            expect(payload.creator_username).toBeUndefined();
            expect(payload.total_calls).toBeUndefined();
            expect(payload.unique_users).toBeUndefined();
            expect(payload.avg_response_ms).toBeUndefined();
            expect(payload.revenue_generated_cents).toBeUndefined();
            expect(payload.is_verified).toBeUndefined();
            expect(payload.verified).toBeUndefined();
            expect(payload.rating).toBeUndefined();
            expect(payload.is_active).toBeUndefined();
        });

        it('getMcpTool debe bloquear acceso anónimo o ajeno a MCP Node privado (anti-IDOR 403)', async () => {
            const anonRes = await request(app).get('/api/mcp/mcp-private');
            expect(anonRes.status).toBe(403);

            const otherRes = await request(app)
                .get('/api/mcp/mcp-private')
                .set('Authorization', 'Bearer token-other');
            expect(otherRes.status).toBe(403);

            const ownerRes = await request(app)
                .get('/api/mcp/mcp-private')
                .set('Authorization', 'Bearer token-owner');
            expect(ownerRes.status).toBe(200);
            expect(ownerRes.body.data.id).toBe('mcp-private');

            const pubRes = await request(app).get('/api/mcp/mcp-public');
            expect(pubRes.status).toBe(200);
        });

        it('searchMcpTools debe escapar caracteres especiales de PostgREST en .or()', async () => {
            const malicious = 'foo,visibility.eq.private),(id.neq.0)*%\\bar';
            const res = await request(app).get('/api/mcp/search').query({ q: malicious });

            expect(res.status).toBe(200);
            const orCall = mockRecorded.orCalls.find(c => c.table === 'mcp_nodes');
            expect(orCall).toBeDefined();

            // Solo debe haber exactamente 1 coma (la separadora entre title.ilike y tool_name.ilike)
            expect(orCall.expr.split(',').length).toBe(2);
            expect(orCall.expr).not.toContain('(');
            expect(orCall.expr).not.toContain(')');
            expect(orCall.expr).not.toContain('*');
            // El % y \ del input deben estar escapados
            expect(orCall.expr).toContain('\\%');
            expect(orCall.expr).toContain('\\\\');
        });
    });

    // ─── CU03: control_ConfigurarCapacidadesRAG.configurarTool SSRF ──────────
    describe('CU03 — control_ConfigurarCapacidadesRAG.configurarTool Anti-SSRF', () => {
        it('debe rechazar URLs loopback, IMDS y esquemas no permitidos antes de insertar', async () => {
            await expect(
                control_ConfigurarCapacidadesRAG.configurarTool('rag-private', 'owner-1', {
                    name: 'Localhost Hack',
                    mcpUrl: 'http://127.0.0.1:8080/internal',
                })
            ).rejects.toMatchObject({ statusCode: 400, code: 'SSRF_BLOCKED' });

            await expect(
                control_ConfigurarCapacidadesRAG.configurarTool('rag-private', 'owner-1', {
                    name: 'AWS IMDS',
                    mcp_url: 'http://169.254.169.254/latest/meta-data/',
                })
            ).rejects.toMatchObject({ statusCode: 400, code: 'SSRF_BLOCKED' });

            await expect(
                control_ConfigurarCapacidadesRAG.configurarTool('rag-private', 'owner-1', {
                    name: 'File Scheme',
                    mcpUrl: 'file:///etc/passwd',
                })
            ).rejects.toMatchObject({ statusCode: 400, code: 'SSRF_BLOCKED' });

            expect(mockRecorded.toolsInserted).toHaveLength(0);
        });

        it('debe permitir URL pública validada por SsrfValidator e insertar la herramienta', async () => {
            const spy = jest.spyOn(SsrfValidator.defaultInstance, 'validateUrl')
                .mockResolvedValueOnce(new URL('https://api.example.com/mcp'));

            const tool = await control_ConfigurarCapacidadesRAG.configurarTool('rag-private', 'owner-1', {
                name: 'Safe Tool',
                mcpUrl: 'https://api.example.com/mcp',
            });

            expect(spy).toHaveBeenCalledWith('https://api.example.com/mcp');
            expect(tool.mcp_url).toBe('https://api.example.com/mcp');
            expect(mockRecorded.toolsInserted).toHaveLength(1);
            spy.mockRestore();
        });
    });

    // ─── CU10: RagChatController.createApiKey ────────────────────────────────
    describe('CU10 — RagChatController.createApiKey Anti-IDOR', () => {
        it('debe retornar 404 si el RAG no existe y NO crear la API Key', async () => {
            const res = await request(app)
                .post('/api/rags/rag-inexistente/keys')
                .set('x-test-user', 'other-2')
                .send({});

            expect(res.status).toBe(404);
            expect(mockCreateKey).not.toHaveBeenCalled();
        });

        it('debe retornar 403 si un tercero intenta emitir API Key sobre un RAG privado', async () => {
            const res = await request(app)
                .post('/api/rags/rag-private/keys')
                .set('x-test-user', 'other-2')
                .send({});

            expect(res.status).toBe(403);
            expect(mockCreateKey).not.toHaveBeenCalled();
        });

        it('debe permitir emitir API Key al propietario sobre RAG privado y a cualquiera sobre RAG público', async () => {
            const ownerRes = await request(app)
                .post('/api/rags/rag-private/keys')
                .set('x-test-user', 'owner-1')
                .send({});
            expect(ownerRes.status).toBe(201);

            const pubRes = await request(app)
                .post('/api/rags/rag-public/keys')
                .set('x-test-user', 'other-2')
                .send({});
            expect(pubRes.status).toBe(201);
            expect(mockCreateKey).toHaveBeenCalledTimes(2);
        });
    });

    // ─── CU13: DiscussionController, NotebookController, CodeController ──────
    describe('CU13 — Visibilidad de RAG padre & CRLF Sanitization', () => {
        it('DiscussionController bloquea lectura/escritura en RAG privado para no-propietarios', async () => {
            expect((await request(app).get('/api/rags/rag-private/discussions')).status).toBe(403);
            expect((await request(app).get('/api/rags/rag-private/discussions').set('Authorization', 'Bearer token-other')).status).toBe(403);
            expect((await request(app).get('/api/rags/rag-private/discussions').set('Authorization', 'Bearer token-owner')).status).toBe(200);

            expect((await request(app).post('/api/rags/rag-private/discussions').set('x-test-user', 'other-2').send({ title: 'Hi' })).status).toBe(403);
            expect((await request(app).get('/api/discussions/disc-priv')).status).toBe(403);
            expect((await request(app).get('/api/discussions/disc-priv').set('Authorization', 'Bearer token-owner')).status).toBe(200);
            expect((await request(app).post('/api/discussions/disc-priv/comments').set('x-test-user', 'other-2').send({ content: 'leak' })).status).toBe(403);
            expect((await request(app).post('/api/discussions/disc-priv/vote').set('x-test-user', 'other-2')).status).toBe(403);
            // Discusión inexistente -> 404 (sin crash TypeError)
            expect((await request(app).post('/api/discussions/disc-missing/vote').set('x-test-user', 'owner-1')).status).toBe(404);
        });

        it('NotebookController bloquea lectura/escritura en RAG privado y sanitiza Content-Disposition contra CRLF', async () => {
            expect((await request(app).get('/api/rags/rag-private/notebooks')).status).toBe(403);
            expect((await request(app).post('/api/rags/rag-private/notebooks').set('x-test-user', 'other-2').send({ name: 'a.ipynb', content: '{"cells":[]}' })).status).toBe(403);
            expect((await request(app).get('/api/rags/rag-private/notebooks/nb-priv/download')).status).toBe(403);
            expect((await request(app).get('/api/rags/rag-private/notebooks/nb-priv/file')).status).toBe(403);
            expect((await request(app).get('/api/rags/rag-private/notebooks/nb-priv/file').set('Authorization', 'Bearer token-owner')).status).toBe(200);

            // CRLF Injection test en /file sobre RAG público
            const crlfRes = await request(app).get('/api/rags/rag-public/notebooks/nb-crlf/file');
            expect(crlfRes.status).toBe(200);
            expect(crlfRes.headers['set-cookie']).toBeUndefined();
            expect(crlfRes.headers['x-injected']).toBeUndefined();

            const disposition = crlfRes.headers['content-disposition'];
            expect(disposition).toMatch(/^attachment; filename="[a-zA-Z0-9._-]+\.ipynb"$/);
            expect(disposition).not.toMatch(/[\r\n]/);
            expect(disposition).not.toContain('..');
            expect(disposition).not.toContain('/');
            expect(disposition).not.toContain('\\');

            // Unit check directo de sanitizeDownloadFilename
            expect(sanitizeDownloadFilename('../../../etc/passwd\r\nEvil: 1')).toMatch(/^[a-zA-Z0-9._-]+\.ipynb$/);
        });

        it('CodeController bloquea lectura/escritura/votos/borrado en RAG privado para no-propietarios', async () => {
            expect((await request(app).get('/api/rags/rag-private/scripts')).status).toBe(403);
            expect((await request(app).get('/api/rags/rag-private/scripts').set('Authorization', 'Bearer token-owner')).status).toBe(200);
            expect((await request(app).post('/api/rags/rag-private/scripts').set('x-test-user', 'other-2').send({ title: 'a.py', content: 'x=1' })).status).toBe(403);
            expect((await request(app).get('/api/rags/rag-private/scripts/votes').set('x-test-user', 'other-2')).status).toBe(403);
            expect((await request(app).post('/api/rags/rag-private/scripts/script-priv/vote').set('x-test-user', 'other-2')).status).toBe(403);
            expect((await request(app).delete('/api/rags/rag-private/scripts/script-priv').set('x-test-user', 'other-2')).status).toBe(403);
        });
    });

    // ─── CU22: controlExplorarCatalogoGlobal ─────────────────────────────────
    describe('CU22 — controlExplorarCatalogoGlobal Filter Escaping & No factory_nodes', () => {
        it('debe escapar filters.query en rag_nodes y mcp_nodes y NO consultar factory_nodes', async () => {
            const payload = 'ai,visibility.eq.private),(id.neq.0)*%\\test';
            await controlExplorarCatalogoGlobal.explorarCatalogoGlobal({ query: payload });

            expect(mockRecorded.fromTables).toContain('rag_nodes');
            expect(mockRecorded.fromTables).toContain('mcp_nodes');
            expect(mockRecorded.fromTables).not.toContain('factory_nodes');

            const ragOr = mockRecorded.orCalls.find(c => c.table === 'rag_nodes');
            const mcpOr = mockRecorded.orCalls.find(c => c.table === 'mcp_nodes');
            expect(ragOr).toBeDefined();
            expect(mcpOr).toBeDefined();

            for (const call of [ragOr, mcpOr]) {
                expect(call.expr.split(',').length).toBe(2);
                expect(call.expr).not.toContain('(');
                expect(call.expr).not.toContain(')');
                expect(call.expr).not.toContain('*');
                expect(call.expr).toContain('\\%');
                expect(call.expr).toContain('\\\\');
            }
        });

        it('no debe consultar factory_nodes incluso cuando type="factory"', async () => {
            const res = await controlExplorarCatalogoGlobal.explorarCatalogoGlobal({ type: 'factory' });
            expect(mockRecorded.fromTables).not.toContain('factory_nodes');
            expect(res).toMatchObject({ data: [], count: 0 });
        });

        it('escapePostgrestFilter sanitiza correctamente entradas no-string y caracteres de control', () => {
            expect(escapePostgrestFilter(null)).toBe('');
            expect(escapePostgrestFilter('a,b(c)*%\\_d')).toBe('abc\\%\\\\\\_d');
        });
    });
});
