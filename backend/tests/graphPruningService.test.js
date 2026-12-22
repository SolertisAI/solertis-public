"use strict";

process.env.NODE_ENV = 'test';

describe('GraphPruningService — _resolveStoreCreds', () => {
    let GraphPruningService;
    let mockSupabase;

    beforeEach(() => {
        jest.resetModules();
        mockSupabase = {
            from: jest.fn().mockReturnThis(),
            select: jest.fn().mockReturnThis(),
            eq: jest.fn().mockReturnThis(),
            single: jest.fn()
        };

        jest.mock('../lib/supabase', () => mockSupabase);
        jest.mock('../lib/crypto', () => ({
            decrypt: jest.fn((val) => `decrypted_${val}`)
        }));

        GraphPruningService = require('../services/GraphPruningService');
    });

    it('debe lanzar error si rag_configs no existe', async () => {
        mockSupabase.single
            .mockResolvedValueOnce({ data: { db_engine: 'Neo4j' }, error: null })
            .mockResolvedValueOnce({ data: null, error: { message: 'No rows' } });

        await expect(GraphPruningService._resolveStoreCreds('invalid-rag'))
            .rejects.toThrow(/Configuración no encontrada/);
    });

    it('debe lanzar error si rag_configs query falla', async () => {
        mockSupabase.single
            .mockResolvedValueOnce({ data: { db_engine: 'Neo4j' }, error: null })
            .mockResolvedValueOnce({ data: null, error: { message: 'Connection refused' } });

        await expect(GraphPruningService._resolveStoreCreds('rag-1'))
            .rejects.toThrow(/Configuración no encontrada/);
    });

    it('debe construir neo4jConfig correctamente para Neo4j', async () => {
        mockSupabase.single
            .mockResolvedValueOnce({ data: { db_engine: 'Neo4j' }, error: null })
            .mockResolvedValueOnce({
                data: {
                    neo4j_uri: 'bolt://localhost:7687',
                    neo4j_user: 'neo4j',
                    neo4j_password_enc: 'enc_pass',
                    pinecone_api_key_enc: null,
                    pinecone_index_host: null
                },
                error: null
            });

        const result = await GraphPruningService._resolveStoreCreds('rag-2');

        expect(result.dbEngine).toBe('Neo4j');
        expect(result.neo4jConfig).toBeDefined();
        expect(result.neo4jConfig.password).toBe('decrypted_enc_pass');
        expect(result.pineconeCreds).toBeNull();
    });

    it('debe construir pineconeCreds correctamente para Pinecone', async () => {
        mockSupabase.single
            .mockResolvedValueOnce({ data: { db_engine: 'Pinecone' }, error: null })
            .mockResolvedValueOnce({
                data: {
                    neo4j_uri: null,
                    neo4j_user: null,
                    neo4j_password_enc: null,
                    pinecone_api_key_enc: 'enc_pine_key',
                    pinecone_index_host: 'my-index.svc.pinecone.io'
                },
                error: null
            });

        const result = await GraphPruningService._resolveStoreCreds('rag-3');

        expect(result.dbEngine).toBe('Pinecone');
        expect(result.neo4jConfig).toBeNull();
        expect(result.pineconeCreds).toBeDefined();
        expect(result.pineconeCreds.apiKey).toBe('decrypted_enc_pine_key');
        expect(result.pineconeCreds.indexHost).toBe('my-index.svc.pinecone.io');
    });

    it('debe usar Neo4j por defecto si db_engine no está definido', async () => {
        mockSupabase.single
            .mockResolvedValueOnce({ data: {}, error: null })
            .mockResolvedValueOnce({
                data: {
                    neo4j_uri: 'bolt://db',
                    neo4j_user: 'user',
                    neo4j_password_enc: 'enc_pass',
                    pinecone_api_key_enc: null,
                    pinecone_index_host: null
                },
                error: null
            });

        const result = await GraphPruningService._resolveStoreCreds('rag-4');
        expect(result.dbEngine).toBe('Neo4j');
    });
});
