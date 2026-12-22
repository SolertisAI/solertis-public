'use strict';

/**
 * @file guestMode.sanitizer.test.js
 * @description Tests de regresión (Modo Invitado — Solo Lectura) para sanitización,
 * proyecciones MCP y waitlist idempotente.
 */

const {
    sanitizeRagNode,
    stripSensitiveKeysDeep,
} = require('../services/RagSanitizer');
const {
    PUBLIC_MCP_COLUMNS,
    INVOCATION_MCP_COLUMNS,
} = require('../repositories/McpNodeRepository');
const { CommunityQuotaAndHardCapGuard } = require('../services/rag/CommunityQuotaAndHardCapGuard');

describe('Guest Mode — RagSanitizer whitelist mínima (no-owner)', () => {
    const rag = {
        id: 'rag-public-1',
        title: 'RAG público',
        creator_id: 'owner-1',
        config: {
            rag_id: 'rag-public-1',
            inference_model: 'gemini-2.5-pro',
            embedding_model: 'text-embedding-3-large',
            neo4j_uri: 'neo4j+s://secret.example',
            neo4j_user: 'neo4j',
            neo4j_password_enc: 'enc-secret',
            benchmarks: { test_cases: [] },
            advanced: {
                pricingModel: 'paid',
                pricePerCall: 0.05,
                license: 'MIT',
                isAgnostic: false,
                storageTier: 'byodb',
                cypherInstructions: 'SECRET cypher',
                apiKey: 'top-level-secret',
                api_key_enc: 'enc-secret',
                inferenceModel: { provider: 'openai', model: 'gpt-4o', apiKey: 'k-inference' },
                embeddingModel: { provider: 'openai', model: 'emb', api_key_enc: 'k-embed' },
                judgeModel: { provider: 'deepseek', modelName: 'judge', apiKey: 'k-judge' },
                ingestionModel: { provider: 'deepseek', model: 'deepseek-chat', apiKey: 'k-ingest', temperature: 0 },
            },
        },
        pruningSuggestions: { commandId: 'cmd-1', candidates: [] },
        dataSources: [
            { id: 'ds-1', name: 'src', status: 'completed', error: 'boom', sql_source_config: { db_type: 'postgresql' } },
            { id: 'ds-2', name: 'uploading', status: 'uploading' },
        ],
        tools: [
            { id: 't-1', name: 'tool', mcp_url: 'https://internal.example', status: 'PROMOTED' },
        ],
    };

    test('proyecta whitelist mínima de config.advanced y elimina secretos a cualquier profundidad', () => {
        const s = sanitizeRagNode(rag, { isOwner: false });

        // advanced reducido a whitelist
        expect(s.config.advanced).toEqual({
            pricingModel: 'paid',
            pricePerCall: 0.05,
            license: 'MIT',
            isAgnostic: false,
            ingestionModel: { provider: 'deepseek', model: 'deepseek-chat' },
        });
        expect(s.config.advanced.cypherInstructions).toBeUndefined();
        expect(s.config.advanced.storageTier).toBeUndefined();
        expect(s.config.advanced.inferenceModel).toBeUndefined();
        expect(s.config.advanced.embeddingModel).toBeUndefined();
        expect(s.config.advanced.judgeModel).toBeUndefined();
        expect(s.config.advanced.apiKey).toBeUndefined();
        expect(s.config.advanced.api_key_enc).toBeUndefined();

        // secretos top-level y metadatos internos ocultos
        expect(s.config.neo4j_password_enc).toBeUndefined();
        expect(s.config.neo4j_uri).toBeUndefined();
        expect(s.config.neo4j_user).toBeUndefined();
        expect(s.config.benchmarks).toBeUndefined();
        expect(s.pruningSuggestions).toBeUndefined();

        // dataSources sin error/sql_source_config
        expect(s.dataSources[0].error).toBeUndefined();
        expect(s.dataSources[0].sql_source_config).toBeUndefined();

        // tools sin mcp_url
        expect(s.tools[0].mcp_url).toBeUndefined();
    });

    test('stripSensitiveKeysDeep elimina claves sensibles recursivamente', () => {
        const input = {
            ok: 'keep',
            apiKey: 'x',
            api_key: 'y',
            'api-key': 'z',
            password: 'p',
            secret: 's',
            api_key_enc: 'e',
            headers_enc: 'h',
            nested: { neo4j_password_enc: 'n', list: [{ pinecone_api_key_enc: 'p' }] },
        };
        const out = stripSensitiveKeysDeep(input);
        expect(out.ok).toBe('keep');
        expect(out.apiKey).toBeUndefined();
        expect(out.api_key).toBeUndefined();
        expect(out['api-key']).toBeUndefined();
        expect(out.password).toBeUndefined();
        expect(out.secret).toBeUndefined();
        expect(out.api_key_enc).toBeUndefined();
        expect(out.headers_enc).toBeUndefined();
        expect(out.nested.neo4j_password_enc).toBeUndefined();
        expect(out.nested.list[0].pinecone_api_key_enc).toBeUndefined();
    });

    test('owner conserva advanced completo (menos secretos)', () => {
        const s = sanitizeRagNode(rag, { isOwner: true });
        expect(s.config.advanced.inferenceModel.model).toBe('gpt-4o');
        expect(s.config.advanced.inferenceModel.apiKey).toBeUndefined();
        expect(s.config.advanced.embeddingModel.api_key_enc).toBeUndefined();
        expect(s.config.neo4j_uri).toBe('neo4j+s://secret.example');
    });
});

describe('Guest Mode — proyecciones MCP (endpoint_url)', () => {
    test('PUBLIC_MCP_COLUMNS excluye endpoint_url (no-owners/invitados)', () => {
        expect(PUBLIC_MCP_COLUMNS).not.toContain('endpoint_url');
        expect(PUBLIC_MCP_COLUMNS).toContain('input_schema');
        expect(PUBLIC_MCP_COLUMNS).toContain('price_per_call_cents');
    });

    test('INVOCATION_MCP_COLUMNS incluye endpoint_url para CU09 (POST /api/mcp/:id/invoke)', () => {
        expect(INVOCATION_MCP_COLUMNS).toContain('endpoint_url');
        expect(INVOCATION_MCP_COLUMNS).toContain('timeout_ms');
    });
});

describe('Guest Mode — community-waitlist idempotente', () => {
    test('devuelve alreadyRegistered:true sin PGRST116 cuando el email ya existe', async () => {
        let upsertPayload = null;
        const mockSupabase = {
            from: (table) => {
                expect(table).toBe('community_rag_waitlist');
                return {
                    upsert: (payload, opts) => {
                        upsertPayload = payload;
                        expect(opts).toMatchObject({ onConflict: 'email', ignoreDuplicates: true });
                        return {
                            select: () => ({
                                maybeSingle: async () => ({ data: null, error: null }),
                            }),
                        };
                    },
                };
            },
        };

        const guard = new CommunityQuotaAndHardCapGuard({ supabase: mockSupabase, logger: { warn: () => {} } });
        const result = await guard.joinWaitlist({ email: 'DUPLICATE@example.com', desiredRagName: 'x' });

        expect(result).toEqual({ alreadyRegistered: true, email: 'duplicate@example.com' });
        expect(upsertPayload.email).toBe('duplicate@example.com');
    });

    test('inserta fila nueva cuando no hay conflicto', async () => {
        const row = { id: 'w-1', email: 'new@example.com', desired_rag_name: 'x', status: 'waiting', created_at: new Date().toISOString() };
        const mockSupabase = {
            from: () => ({
                upsert: () => ({
                    select: () => ({
                        maybeSingle: async () => ({ data: row, error: null }),
                    }),
                }),
            }),
        };
        const guard = new CommunityQuotaAndHardCapGuard({ supabase: mockSupabase, logger: { warn: () => {} } });
        const result = await guard.joinWaitlist({ email: 'new@example.com' });
        expect(result).toEqual(row);
    });
});
