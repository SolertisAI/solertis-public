'use strict';

/**
 * @file phase6.cu13.community.test.js
 * @description Pruebas unitarias e integración para Fase 6.1 — CU13 (Gestionar Comunidad RAG):
 *   - `RagVisibilityAccessProxy` (Protection Proxy anti-IDOR)
 *   - `ToggleStarCommand`, `ToggleForkLikeCommand`, `ToggleScriptVoteCommand`, `ToggleDiscussionVoteCommand`
 *   - `ScriptArtifactStrategy` y `NotebookArtifactStrategy` (omisión de `content`, filtro `rag_id` en votos,
 *     sanitización anti-CRLF en `Content-Disposition`, URL firmada Supabase Storage con fallback)
 *   - `control_GestionarComunidadRAG` (paginación `.range()`, `atomic_add_discussion_reply`, borrado en cascada)
 *   - Integración HTTP con `DiscussionController`, `CodeController`, `NotebookController`, `ForkLikeController`,
 *     y métodos de estrella de `RagNodeController`.
 */

const express = require('express');
const request = require('supertest');

// ─── Helper para construir un mock flexible de Supabase ──────────────────────
function createMockSupabase(overrides = {}) {
    const recorded = {
        selects: [],
        eqs: [],
        nots: [],
        ilikes: [],
        ranges: [],
        rpcs: [],
        deletes: [],
        inserts: [],
        updates: [],
        storageSignedUrls: [],
    };

    const storageBucket = {
        createSignedUrl: jest.fn(async (path, ttl, opts) => {
            recorded.storageSignedUrls.push({ path, ttl, opts });
            if (overrides.signedUrlError) {
                return { data: null, error: overrides.signedUrlError };
            }
            return {
                data: { signedUrl: `https://storage.supabase.co/signed/${path}?download=${opts?.download || ''}` },
                error: null,
            };
        }),
    };

    const supabase = {
        recorded,
        from: jest.fn((table) => {
            const state = { table, eqs: {}, isDelete: false, insertPayload: null, updatePayload: null };
            const builder = {
                select: jest.fn((cols, opts) => {
                    recorded.selects.push({ table, cols, opts });
                    return builder;
                }),
                eq: jest.fn((col, val) => {
                    state.eqs[col] = val;
                    recorded.eqs.push({ table, col, val });
                    return builder;
                }),
                not: jest.fn((col, op, val) => {
                    recorded.nots.push({ table, col, op, val });
                    return builder;
                }),
                ilike: jest.fn((col, val) => {
                    recorded.ilikes.push({ table, col, val });
                    return builder;
                }),
                order: jest.fn(() => builder),
                range: jest.fn((fromIdx, toIdx) => {
                    recorded.ranges.push({ table, fromIdx, toIdx });
                    return builder;
                }),
                insert: jest.fn((payload) => {
                    state.insertPayload = payload;
                    recorded.inserts.push({ table, payload });
                    if (overrides.onInsert) {
                        const res = overrides.onInsert(table, payload);
                        if (res) return { ...builder, then: (resolve) => resolve(res) };
                    }
                    return builder;
                }),
                update: jest.fn((payload) => {
                    state.updatePayload = payload;
                    recorded.updates.push({ table, payload });
                    return builder;
                }),
                delete: jest.fn(() => {
                    state.isDelete = true;
                    recorded.deletes.push({ table });
                    return builder;
                }),
                maybeSingle: jest.fn(async () => {
                    if (overrides.onMaybeSingle) return overrides.onMaybeSingle(table, state);
                    return { data: null, error: null };
                }),
                single: jest.fn(async () => {
                    if (overrides.onSingle) return overrides.onSingle(table, state);
                    return { data: null, error: { code: 'PGRST116' } };
                }),
                then: (resolve) => {
                    if (overrides.onThen) {
                        resolve(overrides.onThen(table, state));
                        return;
                    }
                    resolve({ data: [], error: null });
                },
            };
            return builder;
        }),
        rpc: jest.fn(async (fnName, params) => {
            recorded.rpcs.push({ fnName, params });
            if (overrides.onRpc) return overrides.onRpc(fnName, params);
            return { data: {}, error: null };
        }),
        storage: {
            from: jest.fn(() => storageBucket),
        },
    };

    return supabase;
}

const { RagVisibilityAccessProxy } = require('../proxies/RagVisibilityAccessProxy');
const {
    ToggleStarCommand,
    ToggleForkLikeCommand,
    ToggleScriptVoteCommand,
    ToggleDiscussionVoteCommand,
} = require('../services/community/CommunityVoteCommands');
const {
    ScriptArtifactStrategy,
    NotebookArtifactStrategy,
} = require('../services/community/ArtifactStrategies');
const { ControlGestionarComunidadRAG } = require('../controls/control_GestionarComunidadRAG');

describe('Phase 6.1 — CU13: Gestionar Comunidad RAG', () => {
    // ─── 1. RagVisibilityAccessProxy ─────────────────────────────────────────
    describe('RagVisibilityAccessProxy (Protection Proxy anti-IDOR)', () => {
        const rags = {
            'rag-public': { id: 'rag-public', visibility: 'public', creator_id: 'owner-1' },
            'rag-private': { id: 'rag-private', visibility: 'private', creator_id: 'owner-1' },
        };

        it('bloquea con 403 acceso anónimo o de terceros a un RAG privado y registra auditoría', async () => {
            const auditLogService = { logEvent: jest.fn(async () => {}) };
            const supabase = createMockSupabase({
                onSingle: (table, state) => {
                    if (table === 'rag_nodes' && rags[state.eqs.id]) {
                        return { data: rags[state.eqs.id], error: null };
                    }
                    return { data: null, error: { code: 'PGRST116' } };
                },
            });

            const proxy = new RagVisibilityAccessProxy({ supabase, auditLogService });

            await expect(proxy.assertCanRead('rag-private', null, { clientIp: '10.0.0.1' }))
                .rejects.toMatchObject({ statusCode: 403, code: 'RAG_PRIVATE_FORBIDDEN' });

            await expect(proxy.assertCanInteract('rag-private', 'attacker-2'))
                .rejects.toMatchObject({ statusCode: 403, code: 'RAG_PRIVATE_FORBIDDEN' });

            expect(auditLogService.logEvent).toHaveBeenCalledTimes(2);
            expect(auditLogService.logEvent).toHaveBeenCalledWith(
                null,
                'RAG_COMMUNITY_IDOR_BLOCKED',
                'rag-private',
                '10.0.0.1',
                { action: 'read' }
            );
        });

        it('permite al propietario leer/interactuar con RAG privado y a cualquiera con RAG público', async () => {
            const supabase = createMockSupabase({
                onSingle: (table, state) => {
                    if (table === 'rag_nodes' && rags[state.eqs.id]) {
                        return { data: rags[state.eqs.id], error: null };
                    }
                    return { data: null, error: { code: 'PGRST116' } };
                },
            });

            const proxy = new RagVisibilityAccessProxy({ supabase, auditLogService: { logEvent: jest.fn() } });

            await expect(proxy.assertCanRead('rag-private', 'owner-1')).resolves.toMatchObject({ id: 'rag-private' });
            await expect(proxy.assertCanInteract('rag-private', 'owner-1')).resolves.toMatchObject({ id: 'rag-private' });
            await expect(proxy.assertCanRead('rag-public', null)).resolves.toMatchObject({ id: 'rag-public' });
            await expect(proxy.assertCanInteract('rag-public', 'other-2')).resolves.toMatchObject({ id: 'rag-public' });
        });

        it('retorna 404 para RAG inexistente y 401 para assertCanInteract sin usuario', async () => {
            const supabase = createMockSupabase();
            const proxy = new RagVisibilityAccessProxy({ supabase, auditLogService: { logEvent: jest.fn() } });

            await expect(proxy.assertCanRead('rag-404', 'owner-1'))
                .rejects.toMatchObject({ statusCode: 404, code: 'RAG_NOT_FOUND' });

            await expect(proxy.assertCanInteract('rag-public', null))
                .rejects.toMatchObject({ statusCode: 401, code: 'AUTH_REQUIRED' });
        });

        it('assertCanDeleteArtifact solo permite al uploader del artefacto o al creador del RAG', async () => {
            const supabase = createMockSupabase({
                onSingle: (table, state) => {
                    if (table === 'rag_nodes' && rags[state.eqs.id]) {
                        return { data: rags[state.eqs.id], error: null };
                    }
                    return { data: null, error: { code: 'PGRST116' } };
                },
            });
            const proxy = new RagVisibilityAccessProxy({ supabase, auditLogService: { logEvent: jest.fn() } });
            const artifact = { id: 'art-1', user_id: 'uploader-3' };

            await expect(proxy.assertCanDeleteArtifact('rag-public', artifact, 'random-4', 'script'))
                .rejects.toMatchObject({ statusCode: 403, code: 'ARTIFACT_DELETE_FORBIDDEN' });

            await expect(proxy.assertCanDeleteArtifact('rag-public', artifact, 'uploader-3', 'script'))
                .resolves.toMatchObject({ id: 'rag-public' });

            await expect(proxy.assertCanDeleteArtifact('rag-public', artifact, 'owner-1', 'script'))
                .resolves.toMatchObject({ id: 'rag-public' });
        });
    });

    // ─── 2. CommunityVoteCommands (GoF Command + Atomic RPCs) ────────────────
    describe('CommunityVoteCommands (GoF Command)', () => {
        it('ToggleStarCommand invoca atomic_toggle_star(p_rag_id, p_user_id) y verifica { data, error }', async () => {
            const supabase = createMockSupabase({
                onRpc: (fnName, params) => {
                    if (fnName === 'atomic_toggle_star' && params.p_rag_id === 'rag-missing') {
                        return { data: null, error: { message: 'RAG_NOT_FOUND: Nodo RAG no encontrado' } };
                    }
                    return { data: { starred: true, active: true, stars: 7, count: 7 }, error: null };
                },
            });

            const cmd = new ToggleStarCommand({ supabase });
            const res = await cmd.execute('rag-1', 'rag-1', 'user-1');

            expect(supabase.rpc).toHaveBeenCalledWith('atomic_toggle_star', {
                p_rag_id: 'rag-1',
                p_user_id: 'user-1',
            });
            expect(res).toEqual({ active: true, starred: true, count: 7, stars: 7 });

            await expect(cmd.execute('rag-missing', 'rag-missing', 'user-1'))
                .rejects.toMatchObject({ statusCode: 404 });
        });

        it('ToggleForkLikeCommand invoca atomic_toggle_fork_like(p_rag_id, p_user_id) y verifica { data, error }', async () => {
            const supabase = createMockSupabase({
                onRpc: (fnName, params) => {
                    if (fnName === 'atomic_toggle_fork_like' && params.p_rag_id === 'fork-404') {
                        return { data: null, error: { message: 'FORK_NOT_FOUND: Nodo fork no encontrado' } };
                    }
                    return { data: { liked: false, active: false, likes: 3, count: 3 }, error: null };
                },
            });

            const cmd = new ToggleForkLikeCommand({ supabase });
            const res = await cmd.execute('rag-parent', 'fork-9', 'user-uuid-1');

            expect(supabase.rpc).toHaveBeenCalledWith('atomic_toggle_fork_like', {
                p_rag_id: 'fork-9',
                p_user_id: 'user-uuid-1',
            });
            expect(res).toEqual({ active: false, liked: false, count: 3, likes: 3 });

            await expect(cmd.execute('rag-parent', 'fork-404', 'user-uuid-1'))
                .rejects.toMatchObject({ statusCode: 404 });
        });

        it('ToggleScriptVoteCommand usa increment_script_votes y decrement_script_votes verificando { data, error }', async () => {
            let alreadyVoted = false;
            const supabase = createMockSupabase({
                onSingle: (table) => {
                    if (table === 'rag_scripts') return { data: { id: 'script-1' }, error: null };
                    return { data: null, error: { code: 'PGRST116' } };
                },
                onInsert: (table) => {
                    if (table === 'script_votes') {
                        if (alreadyVoted) return { error: { code: '23505', message: 'duplicate key' } };
                        alreadyVoted = true;
                        return { error: null };
                    }
                    return null;
                },
                onRpc: (fnName) => {
                    if (fnName === 'increment_script_votes') return { data: 5, error: null };
                    if (fnName === 'decrement_script_votes') return { data: 4, error: null };
                    return { data: null, error: { message: 'unexpected rpc' } };
                },
            });

            const cmd = new ToggleScriptVoteCommand({ supabase });

            const added = await cmd.execute('rag-1', 'script-1', 'user-1');
            expect(added).toMatchObject({ active: true, voted: true, votes: 5, count: 5 });
            expect(supabase.rpc).toHaveBeenCalledWith('increment_script_votes', { p_script_id: 'script-1' });

            const removed = await cmd.execute('rag-1', 'script-1', 'user-1');
            expect(removed).toMatchObject({ active: false, voted: false, votes: 4, count: 4 });
            expect(supabase.rpc).toHaveBeenCalledWith('decrement_script_votes', { p_script_id: 'script-1' });
        });

        it('ToggleScriptVoteCommand propaga error cuando la RPC retorna { error }', async () => {
            const supabase = createMockSupabase({
                onSingle: () => ({ data: { id: 'script-1' }, error: null }),
                onInsert: () => ({ error: null }),
                onRpc: () => ({ data: null, error: { message: 'RPC_FAILURE' } }),
            });

            const cmd = new ToggleScriptVoteCommand({ supabase });
            await expect(cmd.execute('rag-1', 'script-1', 'user-1')).rejects.toThrow('RPC_FAILURE');
        });

        it('ToggleDiscussionVoteCommand retorna 404 si la discusión no existe y alterna voto sin crash', async () => {
            let hasVote = false;
            const supabase = createMockSupabase({
                onSingle: (table, state) => {
                    if (table === 'discussions' && state.eqs.id === 'disc-1') {
                        return { data: { id: 'disc-1', rag_id: 'rag-1', votes: hasVote ? 1 : 0 }, error: null };
                    }
                    return { data: null, error: { code: 'PGRST116' } };
                },
                onMaybeSingle: (table) => {
                    if (table === 'discussion_votes') {
                        return { data: hasVote ? { id: 'dv-1' } : null, error: null };
                    }
                    return { data: null, error: null };
                },
            });

            const cmd = new ToggleDiscussionVoteCommand({ supabase });

            await expect(cmd.execute('rag-1', 'disc-missing', 'user-1'))
                .rejects.toMatchObject({ statusCode: 404 });

            const voteOn = await cmd.execute('rag-1', 'disc-1', 'user-1');
            expect(voteOn).toMatchObject({ active: true, voted: true, votes: 1 });

            hasVote = true;
            const voteOff = await cmd.execute('rag-1', 'disc-1', 'user-1');
            expect(voteOff).toMatchObject({ active: false, voted: false, votes: 0 });
        });
    });

    // ─── 3. ArtifactStrategies (Strategy Pattern) ────────────────────────────
    describe('ArtifactStrategies (ScriptArtifactStrategy & NotebookArtifactStrategy)', () => {
        it('ScriptArtifactStrategy.listLightweight omite columna content y aplica paginación .range()', async () => {
            const supabase = createMockSupabase({
                onThen: (table) => {
                    if (table === 'rag_scripts') {
                        return {
                            data: [
                                { id: 's1', rag_id: 'rag-1', title: 'query.py', votes: 2, created_at: '2026-01-01T00:00:00Z' },
                                { id: 'nb1', rag_id: 'rag-1', title: 'demo.ipynb', votes: 1, created_at: '2026-01-01T00:00:00Z' },
                            ],
                            error: null,
                        };
                    }
                    return { data: [], error: null };
                },
            });

            const strategy = new ScriptArtifactStrategy({ supabase });
            const { items, pagination } = await strategy.listLightweight('rag-1', { limit: 10, offset: 20 });

            // Verifica que el SELECT SQL NO pida `content`
            const selectCall = supabase.recorded.selects.find((s) => s.table === 'rag_scripts');
            expect(selectCall.cols).not.toMatch(/\bcontent\b/);
            expect(supabase.recorded.ranges).toContainEqual({ table: 'rag_scripts', fromIdx: 20, toIdx: 29 });

            // Excluye notebooks y garantiza ausencia de `content` en los items devueltos
            expect(items).toHaveLength(1);
            expect(items[0].id).toBe('s1');
            expect(items[0].content).toBeUndefined();
            expect(pagination).toEqual({ limit: 10, offset: 20, hasMore: false });
        });

        it('ScriptArtifactStrategy.getVoteStatuses filtra por rag_id (evita truncamiento de 1,000 filas)', async () => {
            const supabase = createMockSupabase({
                onThen: (table) => {
                    if (table === 'script_votes') {
                        return {
                            data: [
                                { script_id: 'script-a', rag_scripts: { rag_id: 'rag-1' } },
                                { script_id: 'script-b', rag_scripts: { rag_id: 'rag-1' } },
                            ],
                            error: null,
                        };
                    }
                    return { data: [], error: null };
                },
            });

            const strategy = new ScriptArtifactStrategy({ supabase });
            const map = await strategy.getVoteStatuses('rag-1', 'user-1');

            expect(map).toEqual({ 'script-a': true, 'script-b': true });
            expect(supabase.recorded.eqs).toContainEqual({ table: 'script_votes', col: 'user_id', val: 'user-1' });
            expect(supabase.recorded.eqs).toContainEqual({ table: 'script_votes', col: 'rag_scripts.rag_id', val: 'rag-1' });
        });

        it('NotebookArtifactStrategy.listLightweight omite content en SQL y DTO', async () => {
            const supabase = createMockSupabase({
                onThen: () => ({
                    data: [
                        { id: 'nb-1', rag_id: 'rag-1', title: 'eda.ipynb', votes: 3, created_at: '2026-01-01T00:00:00Z' },
                    ],
                    error: null,
                }),
            });

            const strategy = new NotebookArtifactStrategy({ supabase });
            const { items } = await strategy.listLightweight('rag-1', { limit: 15, offset: 0 });

            const selectCall = supabase.recorded.selects.find((s) => s.table === 'rag_scripts');
            expect(selectCall.cols).not.toMatch(/\bcontent\b/);
            expect(supabase.recorded.ilikes).toContainEqual({ table: 'rag_scripts', col: 'title', val: '%.ipynb' });
            expect(items).toHaveLength(1);
            expect(items[0]).toMatchObject({ id: 'nb-1', name: 'eda.ipynb', votes: 3 });
            expect(items[0].content).toBeUndefined();
        });

        it('NotebookArtifactStrategy.prepareSafeDownload sanitiza Content-Disposition contra CRLF y usa URL firmada si hay storage_path', async () => {
            const supabase = createMockSupabase({
                onSingle: () => ({
                    data: {
                        title: 'evil"\r\nSet-Cookie: hacked=1/../../secret',
                        storage_path: 'rag-1/nb-1.ipynb',
                    },
                    error: null,
                }),
            });

            const strategy = new NotebookArtifactStrategy({ supabase });
            const payload = await strategy.prepareSafeDownload('rag-1', 'nb-1', {
                protocol: 'https',
                host: 'api.solertis.test',
            });

            expect(payload.source).toBe('signed_url');
            expect(payload.url).toContain('https://storage.supabase.co/signed/rag-1/nb-1.ipynb');
            expect(payload.contentDisposition).toMatch(/^attachment; filename="[a-zA-Z0-9._-]+\.ipynb"$/);
            expect(payload.contentDisposition).not.toMatch(/[\r\n]/);
            expect(payload.safeFilename).not.toContain('..');
        });

        it('NotebookArtifactStrategy.prepareSafeDownload hace fallback seguro al endpoint directo si Storage falla o no hay storage_path', async () => {
            const supabase = createMockSupabase({
                onSingle: () => ({
                    data: { title: 'analysis.ipynb' },
                    error: null,
                }),
            });

            const strategy = new NotebookArtifactStrategy({ supabase });
            const payload = await strategy.prepareSafeDownload('rag-1', 'nb-1', {
                protocol: 'https',
                host: 'api.solertis.test',
            });

            expect(payload.source).toBe('direct_endpoint');
            expect(payload.url).toContain('/api/rags/rag-1/notebooks/nb-1/file');
            expect(payload.contentDisposition).toBe('attachment; filename="analysis.ipynb"');
        });
    });

    // ─── 4. control_GestionarComunidadRAG (Pagination + Atomic Reply + Cascade Delete) ──
    describe('control_GestionarComunidadRAG (Facade)', () => {
        const publicRag = { id: 'rag-public', visibility: 'public', creator_id: 'owner-1' };
        const privateRag = { id: 'rag-private', visibility: 'private', creator_id: 'owner-1' };

        it('listarDiscusionesPaginadas aplica .range(offset, offset+limit-1) y limita max limit a 100', async () => {
            const supabase = createMockSupabase({
                onSingle: (table, state) => {
                    if (table === 'rag_nodes' && state.eqs.id === 'rag-public') {
                        return { data: publicRag, error: null };
                    }
                    return { data: null, error: { code: 'PGRST116' } };
                },
                onThen: (table) => {
                    if (table === 'discussions') {
                        return { data: [{ id: 'd1', title: 'Disc 1' }], error: null };
                    }
                    return { data: [], error: null };
                },
            });

            const ctrl = new ControlGestionarComunidadRAG({ supabase, auditLogService: { logEvent: jest.fn() } });
            const res = await ctrl.listarDiscusionesPaginadas('rag-public', null, { limit: 500, offset: 10 });

            expect(res.items).toHaveLength(1);
            expect(res.pagination).toEqual({ limit: 100, offset: 10, hasMore: false });
            expect(supabase.recorded.ranges).toContainEqual({ table: 'discussions', fromIdx: 10, toIdx: 109 });
        });

        it('crearRespuestaDiscusion verifica visibilidad del RAG padre e invoca atomic_add_discussion_reply', async () => {
            const supabase = createMockSupabase({
                onSingle: (table, state) => {
                    if (table === 'discussions' && state.eqs.id === 'disc-pub') {
                        return { data: { id: 'disc-pub', rag_id: 'rag-public' }, error: null };
                    }
                    if (table === 'discussions' && state.eqs.id === 'disc-priv') {
                        return { data: { id: 'disc-priv', rag_id: 'rag-private' }, error: null };
                    }
                    if (table === 'rag_nodes' && state.eqs.id === 'rag-public') {
                        return { data: publicRag, error: null };
                    }
                    if (table === 'rag_nodes' && state.eqs.id === 'rag-private') {
                        return { data: privateRag, error: null };
                    }
                    return { data: null, error: { code: 'PGRST116' } };
                },
                onRpc: (fnName, params) => {
                    if (fnName === 'atomic_add_discussion_reply') {
                        return {
                            data: {
                                reply: {
                                    id: 'reply-1',
                                    discussion_id: params.p_discussion_id,
                                    user_id: params.p_user_id,
                                    content: params.p_content,
                                },
                                replies_count: 4,
                            },
                            error: null,
                        };
                    }
                    return { data: null, error: { message: 'unexpected rpc' } };
                },
            });

            const ctrl = new ControlGestionarComunidadRAG({ supabase, auditLogService: { logEvent: jest.fn() } });

            // Bloquea respuesta de tercero en RAG privado
            await expect(ctrl.crearRespuestaDiscusion('disc-priv', 'other-2', 'nope'))
                .rejects.toMatchObject({ statusCode: 403 });
            expect(supabase.rpc).not.toHaveBeenCalled();

            // Permite en RAG público usando RPC atómica
            const res = await ctrl.crearRespuestaDiscusion('disc-pub', 'other-2', 'Gran aporte');
            expect(supabase.rpc).toHaveBeenCalledWith('atomic_add_discussion_reply', {
                p_discussion_id: 'disc-pub',
                p_user_id: 'other-2',
                p_content: 'Gran aporte',
            });
            expect(res).toEqual({
                reply: {
                    id: 'reply-1',
                    discussion_id: 'disc-pub',
                    user_id: 'other-2',
                    content: 'Gran aporte',
                },
                replies_count: 4,
            });
        });

        it('eliminarArtefacto limpia script_votes huérfanos tanto para scripts como para notebooks', async () => {
            const supabase = createMockSupabase({
                onSingle: (table, state) => {
                    if (table === 'rag_nodes' && state.eqs.id === 'rag-public') {
                        return { data: publicRag, error: null };
                    }
                    if (table === 'rag_scripts' && state.eqs.id === 'nb-1') {
                        return { data: { id: 'nb-1', user_id: 'owner-1' }, error: null };
                    }
                    return { data: null, error: { code: 'PGRST116' } };
                },
            });

            const ctrl = new ControlGestionarComunidadRAG({ supabase, auditLogService: { logEvent: jest.fn() } });
            await ctrl.eliminarArtefacto('rag-public', 'nb-1', 'notebook', 'owner-1');

            expect(supabase.recorded.deletes.map((d) => d.table)).toEqual(['script_votes', 'rag_scripts']);
        });
    });

    // ─── 5. Integración HTTP: RagNodeController.toggleStar sin fallback anon-* ─
    describe('HTTP Contract — RagNodeController Star Endpoints (sin fallback anon-*)', () => {
        it('rechaza con 401 si req.user está ausente (elimina fallback inseguro anon-*)', async () => {
            const RagNodeController = require('../controllers/RagNodeController');
            const app = express();
            app.use(express.json());
            app.get('/api/rags/:id/star', RagNodeController.getStarStatus);
            app.post('/api/rags/:id/star', RagNodeController.toggleStar);
            app.use((err, _req, res, _next) => {
                res.status(err.statusCode || 500).json({ message: err.message });
            });

            const getRes = await request(app).get('/api/rags/rag-1/star');
            expect(getRes.status).toBe(401);

            const postRes = await request(app).post('/api/rags/rag-1/star');
            expect(postRes.status).toBe(401);
        });
    });
});
