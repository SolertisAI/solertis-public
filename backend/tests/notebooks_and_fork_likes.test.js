'use strict';

/**
 * Tests for NotebookController and ForkLikeController
 *
 * These tests verify request/response contracts without requiring
 * a live Supabase connection (mocked via jest.mock).
 */

const request = require('supertest');
const express = require('express');

// ── Mock Supabase ──────────────────────────────────────────────────────────────
jest.mock('../lib/supabase', () => {
    const storageChain = {
        upload:          jest.fn().mockResolvedValue({ error: null }),
        createSignedUrl: jest.fn().mockResolvedValue({ data: { signedUrl: 'https://storage.test/signed' }, error: null }),
        remove:          jest.fn().mockResolvedValue({ error: null }),
        from:            jest.fn().mockReturnThis(),
    };

    const builderFactory = () => {
        const self = {
            from:       jest.fn().mockReturnThis(),
            select:     jest.fn().mockReturnThis(),
            insert:     jest.fn().mockReturnThis(),
            delete:     jest.fn().mockReturnThis(),
            eq:         jest.fn().mockReturnThis(),
            ilike:      jest.fn().mockReturnThis(),
            maybeSingle: jest.fn(),
            single:     jest.fn(),
            order:      jest.fn().mockReturnThis(),
            head:       jest.fn().mockReturnThis(),
            count:      'exact',
        };
        return self;
    };

    return {
        from: jest.fn((table) => {
            // Return per-table mocks
            return builderFactory();
        }),
        rpc: jest.fn().mockResolvedValue({ data: { liked: true, active: true, likes: 1, count: 1 }, error: null }),
        storage: {
            from: jest.fn(() => storageChain),
        },
    };
});

// ── Mock authorize middleware ─────────────────────────────────────────────────
jest.mock('../middleware/authorize', () => () => (req, _res, next) => {
    req.user = { id: 'user-uuid-1' };
    next();
});

const NotebookController = require('../controllers/NotebookController');
const ForkLikeController = require('../controllers/ForkLikeController');
const RagNodeController = require('../controllers/RagNodeController');
const supabase            = require('../lib/supabase');

// ── Build minimal Express app ─────────────────────────────────────────────────
function buildApp() {
    const app = express();
    app.use(express.json());

    app.get   ('/rags/:id/notebooks',              NotebookController.getNotebooks);
    app.post  ('/rags/:id/notebooks',              (req, _res, next) => { req.user = { id: 'user-uuid-1' }; next(); }, NotebookController.uploadNotebook);
    app.get   ('/rags/:id/notebooks/:nid/download', NotebookController.downloadNotebook);
    app.get   ('/rags/:id/notebooks/:nid/file',     NotebookController.getNotebookFile);
    app.delete('/rags/:id/notebooks/:nid',          (req, _res, next) => { req.user = { id: 'user-uuid-1' }; next(); }, NotebookController.deleteNotebook);

    app.get   ('/rags/:id/forks/:forkId/like',     (req, _res, next) => { req.user = { id: 'user-uuid-1' }; next(); }, ForkLikeController.getLikeStatus);
    app.post  ('/rags/:id/forks/:forkId/like',     (req, _res, next) => { req.user = { id: 'user-uuid-1' }; next(); }, ForkLikeController.toggleLike);
    app.patch ('/rags/:id/license',                (req, _res, next) => { req.user = { id: 'user-uuid-1' }; next(); }, RagNodeController.updateLicense);

    // Generic error handler
    app.use((err, _req, res, _next) => {
        res.status(err.statusCode || err.status || 500).json({ message: err.message });
    });

    return app;
}

// ─────────────────────────────────────────────────────────────────────────────
describe('NotebookController', () => {
    let app;

    beforeEach(() => {
        app = buildApp();
        jest.clearAllMocks();
    });

    // ── GET /notebooks ────────────────────────────────────────────────────────
    describe('GET /rags/:id/notebooks', () => {
        const publicRagChain = () => ({
            select: jest.fn().mockReturnThis(),
            eq:     jest.fn().mockReturnThis(),
            single: jest.fn().mockResolvedValue({ data: { id: 'rag-1', visibility: 'public', creator_id: 'user-uuid-1' }, error: null }),
        });

        it('returns 200 with list of notebooks', async () => {
            const mockData = [
                { id: 'nb-1', title: 'analysis.ipynb', content: '{"nbformat": 4}', created_at: new Date().toISOString(), users: { username: 'alice' } },
            ];

            supabase.from.mockImplementation((table) => {
                if (table === 'rag_nodes') return publicRagChain();
                return {
                    select: jest.fn().mockReturnThis(),
                    eq:     jest.fn().mockReturnThis(),
                    ilike:  jest.fn().mockReturnThis(),
                    order:  jest.fn().mockResolvedValue({ data: mockData, error: null }),
                };
            });

            const res = await request(app).get('/rags/rag-1/notebooks');
            expect(res.status).toBe(200);
            expect(res.body.data).toHaveLength(1);
            expect(res.body.data[0].name).toBe('analysis.ipynb');
        });

        it('returns empty array when no notebooks exist', async () => {
            supabase.from.mockImplementation((table) => {
                if (table === 'rag_nodes') return publicRagChain();
                return {
                    select: jest.fn().mockReturnThis(),
                    eq:     jest.fn().mockReturnThis(),
                    ilike:  jest.fn().mockReturnThis(),
                    order:  jest.fn().mockResolvedValue({ data: [], error: null }),
                };
            });

            const res = await request(app).get('/rags/rag-1/notebooks');
            expect(res.status).toBe(200);
            expect(res.body.data).toHaveLength(0);
        });
    });

    // ── POST /notebooks ───────────────────────────────────────────────────────
    describe('POST /rags/:id/notebooks', () => {
        const validIpynb = JSON.stringify({
            metadata: { kernelspec: { name: 'python3' } },
            cells: [
                { cell_type: 'code', source: 'print("hello")', outputs: [] },
                { cell_type: 'markdown', source: '## Title', outputs: [] },
            ],
        });

        it('returns 400 if name is missing', async () => {
            const res = await request(app)
                .post('/rags/rag-1/notebooks')
                .send({ content: validIpynb });
            expect(res.status).toBe(400);
        });

        it('returns 400 if content is missing', async () => {
            const res = await request(app)
                .post('/rags/rag-1/notebooks')
                .send({ name: 'test.ipynb' });
            expect(res.status).toBe(400);
        });

        it('returns 400 if content is not valid JSON', async () => {
            const res = await request(app)
                .post('/rags/rag-1/notebooks')
                .send({ name: 'test.ipynb', content: 'not-json-{{}' });
            expect(res.status).toBe(400);
            expect(res.body.message).toMatch(/valid JSON/i);
        });

        it('returns 201 on successful upload', async () => {
            const mockNb = { id: 'nb-new', title: 'test.ipynb', content: validIpynb, created_at: new Date().toISOString() };

            supabase.from.mockImplementation((table) => {
                if (table === 'rag_nodes') {
                    return {
                        select: jest.fn().mockReturnThis(),
                        eq:     jest.fn().mockReturnThis(),
                        single: jest.fn().mockResolvedValue({ data: { id: 'rag-1', visibility: 'public', creator_id: 'user-uuid-1' }, error: null }),
                    };
                }
                return {
                    insert: jest.fn().mockReturnThis(),
                    select: jest.fn().mockReturnThis(),
                    single: jest.fn().mockResolvedValue({ data: mockNb, error: null }),
                };
            });

            const res = await request(app)
                .post('/rags/rag-1/notebooks')
                .send({ name: 'test.ipynb', content: validIpynb });
            expect(res.status).toBe(201);
            expect(res.body.data.name).toBe('test.ipynb');
        });
    });

    // ── GET /notebooks/:nid/download ──────────────────────────────────────────
    describe('GET /rags/:id/notebooks/:nid/download', () => {
        const publicRagChain = () => ({
            select: jest.fn().mockReturnThis(),
            eq:     jest.fn().mockReturnThis(),
            single: jest.fn().mockResolvedValue({ data: { id: 'rag-1', visibility: 'public', creator_id: 'user-uuid-1' }, error: null }),
        });

        it('returns download URL for existing notebook', async () => {
            supabase.from.mockImplementation((table) => {
                if (table === 'rag_nodes') return publicRagChain();
                return {
                    select:  jest.fn().mockReturnThis(),
                    eq:      jest.fn().mockReturnThis(),
                    single:  jest.fn().mockResolvedValue({ data: { title: 'test.ipynb' }, error: null }),
                };
            });

            const res = await request(app).get('/rags/rag-1/notebooks/nb-1/download');
            expect(res.status).toBe(200);
            expect(res.body.data.url).toContain('/notebooks/nb-1/file');
            expect(res.body.data.name).toBe('test.ipynb');
        });

        it('returns 404 for unknown notebook', async () => {
            supabase.from.mockImplementation((table) => {
                if (table === 'rag_nodes') return publicRagChain();
                return {
                    select:  jest.fn().mockReturnThis(),
                    eq:      jest.fn().mockReturnThis(),
                    single:  jest.fn().mockResolvedValue({ data: null, error: null }),
                };
            });

            const res = await request(app).get('/rags/rag-1/notebooks/not-found/download');
            expect(res.status).toBe(404);
        });
    });

    // ── GET /notebooks/:nid/file ──────────────────────────────────────────────
    describe('GET /rags/:id/notebooks/:nid/file', () => {
        const publicRagChain = () => ({
            select: jest.fn().mockReturnThis(),
            eq:     jest.fn().mockReturnThis(),
            single: jest.fn().mockResolvedValue({ data: { id: 'rag-1', visibility: 'public', creator_id: 'user-uuid-1' }, error: null }),
        });

        it('returns raw notebook content for existing notebook', async () => {
            supabase.from.mockImplementation((table) => {
                if (table === 'rag_nodes') return publicRagChain();
                return {
                    select:  jest.fn().mockReturnThis(),
                    eq:      jest.fn().mockReturnThis(),
                    single:  jest.fn().mockResolvedValue({ data: { content: '{"cells":[]}', title: 'test.ipynb' }, error: null }),
                };
            });

            const res = await request(app).get('/rags/rag-1/notebooks/nb-1/file');
            expect(res.status).toBe(200);
            expect(res.text).toBe('{"cells":[]}');
            expect(res.header['content-type']).toContain('application/json');
        });

        it('returns 404 for unknown notebook file', async () => {
            supabase.from.mockImplementation((table) => {
                if (table === 'rag_nodes') return publicRagChain();
                return {
                    select:  jest.fn().mockReturnThis(),
                    eq:      jest.fn().mockReturnThis(),
                    single:  jest.fn().mockResolvedValue({ data: null, error: null }),
                };
            });

            const res = await request(app).get('/rags/rag-1/notebooks/not-found/file');
            expect(res.status).toBe(404);
        });
    });
});

// ─────────────────────────────────────────────────────────────────────────────
describe('ForkLikeController', () => {
    let app;

    beforeEach(() => {
        app = buildApp();
        jest.clearAllMocks();
    });

    // ── GET /forks/:forkId/like ───────────────────────────────────────────────
    describe('GET /rags/:id/forks/:forkId/like', () => {
        it('returns liked=false and likes count when user has not liked', async () => {
            supabase.from.mockImplementation((table) => {
                if (table === 'rag_nodes') {
                    return {
                        select: jest.fn().mockReturnThis(),
                        eq:     jest.fn().mockReturnThis(),
                        single: jest.fn().mockResolvedValue({
                            data: { id: 'rag-1', visibility: 'public', creator_id: 'user-uuid-1' },
                            error: null,
                        }),
                    };
                }
                return {
                    select:      jest.fn().mockReturnThis(),
                    eq:          jest.fn().mockReturnThis(),
                    maybeSingle: jest.fn().mockResolvedValue({ data: null, error: null }),
                    // head:true path returns count
                    then:        (cb) => cb({ count: 3, error: null }),
                };
            });

            const res = await request(app).get('/rags/rag-1/forks/fork-1/like');
            expect(res.status).toBe(200);
        });
    });

    // ── POST /forks/:forkId/like (toggle) ────────────────────────────────────
    describe('POST /rags/:id/forks/:forkId/like', () => {
        it('creates a like when user has not liked yet', async () => {
            supabase.from.mockImplementation((table) => {
                if (table === 'rag_nodes') {
                    return {
                        select: jest.fn().mockReturnThis(),
                        eq:     jest.fn().mockReturnThis(),
                        single: jest.fn().mockResolvedValue({
                            data: { id: 'rag-1', visibility: 'public', creator_id: 'user-uuid-1' },
                            error: null,
                        }),
                    };
                }
                return {
                    select:      jest.fn().mockReturnThis(),
                    insert:      jest.fn().mockReturnThis(),
                    delete:      jest.fn().mockReturnThis(),
                    eq:          jest.fn().mockReturnThis(),
                    maybeSingle: jest.fn().mockResolvedValue({ data: null, error: null }),
                    then:        (cb) => cb({ count: 1, error: null }),
                };
            });
            supabase.rpc.mockResolvedValue({ data: { liked: true, active: true, likes: 1, count: 1 }, error: null });

            const res = await request(app).post('/rags/rag-1/forks/fork-1/like');
            expect(res.status).toBe(200);
            expect(res.body.data).toEqual({ liked: true, likes: 1 });
        });
    });
});

// ── Test updateLicense ────────────────────────────────────────────────────────
describe('RagNodeController - updateLicense', () => {
    let app;

    beforeEach(() => {
        app = buildApp();
        jest.clearAllMocks();
    });

    it('retorna 200 si el creador actualiza la licencia con un valor válido', async () => {
        supabase.from.mockImplementation((table) => {
            const chain = {
                select:      jest.fn().mockReturnThis(),
                eq:          jest.fn().mockReturnThis(),
                single:      jest.fn(),
                update:      jest.fn().mockReturnThis(),
                then:        (cb) => cb({ error: null }),
            };

            if (table === 'rag_nodes') {
                chain.single.mockResolvedValue({ data: { id: 'rag-1', creator_id: 'user-uuid-1' }, error: null });
            } else if (table === 'rag_configs') {
                chain.single.mockResolvedValue({ data: { rag_id: 'rag-1', advanced: { license: 'MIT' } }, error: null });
                chain.update.mockReturnThis();
            }
            return chain;
        });

        const res = await request(app)
            .patch('/rags/rag-1/license')
            .send({ license: 'Apache-2.0' });

        expect(res.status).toBe(200);
        expect(res.body.message).toContain('actualizada exitosamente');
    });

    it('retorna 403 si un usuario distinto al creador intenta actualizar la licencia', async () => {
        supabase.from.mockImplementation((table) => {
            const chain = {
                select:      jest.fn().mockReturnThis(),
                eq:          jest.fn().mockReturnThis(),
                single:      jest.fn(),
                then:        (cb) => cb({ error: null }),
            };

            if (table === 'rag_nodes') {
                chain.single.mockResolvedValue({ data: { id: 'rag-1', creator_id: 'diferente-uuid' }, error: null });
            }
            return chain;
        });

        const res = await request(app)
            .patch('/rags/rag-1/license')
            .send({ license: 'Apache-2.0' });

        expect(res.status).toBe(403);
        expect(res.body.message).toContain('No tienes permisos');
    });

    it('retorna 400 si la licencia no es válida', async () => {
        const res = await request(app)
            .patch('/rags/rag-1/license')
            .send({ license: 'LICENCIA_RETRUCHA' });

        expect(res.status).toBe(400);
        expect(res.body.message).toContain('Licencia inválida');
    });
});
