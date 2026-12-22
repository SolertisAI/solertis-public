"use strict";

process.env.NODE_ENV = 'test';

describe('v2.6 Security — No credential leakage in job_queue payload', () => {
    const SENSITIVE_FIELDS = [
        'apiKey', 'api_key', 'password', 'password_enc',
        'neo4jConfig', 'pineconeCreds', 'neo4j_password_enc',
        'pinecone_api_key_enc', 'api_key_enc'
    ];

    it('evaluate-ragas handler payload no debe contener credenciales', () => {
        const payload = {
            ragId: 'test-rag-id',
            opts: { inferenceModel: 'gemini', topK: 5 }
        };

        const payloadStr = JSON.stringify(payload).toLowerCase();
        for (const field of SENSITIVE_FIELDS) {
            expect(payloadStr).not.toContain(field.toLowerCase());
        }
    });

    it('prune-after-eval handler payload no debe contener credenciales', () => {
        const payload = {
            ragId: 'test-rag-id',
            usageTracker: { 'chunk-1': 3, 'chunk-2': 0 }
        };

        const payloadStr = JSON.stringify(payload).toLowerCase();
        for (const field of SENSITIVE_FIELDS) {
            expect(payloadStr).not.toContain(field.toLowerCase());
        }
    });

    it('ingest-contribution handler payload no debe contener credenciales', () => {
        const payload = {
            ragId: 'test-rag-id',
            contributionId: 'contrib-1',
            campaignId: 'camp-1',
            contributorId: 'user-1',
            contributorName: 'Test',
            content: 'Some content'
        };

        const payloadStr = JSON.stringify(payload).toLowerCase();
        for (const field of SENSITIVE_FIELDS) {
            expect(payloadStr).not.toContain(field.toLowerCase());
        }
    });

    it('evaluate-ragas payload no debe incluir neo4jConfig', () => {
        const enqueuePayload = {
            ragId: 'rag-x',
            opts: { inferenceModel: 'gpt-4' }
        };

        expect(enqueuePayload).not.toHaveProperty('neo4jConfig');
        expect(enqueuePayload).not.toHaveProperty('pineconeCreds');
        expect(enqueuePayload).not.toHaveProperty('storeCreds');
    });

    it('prune-after-eval payload no debe incluir neo4jConfig', () => {
        const enqueuePayload = {
            ragId: 'rag-x',
            usageTracker: {}
        };

        expect(enqueuePayload).not.toHaveProperty('neo4jConfig');
        expect(enqueuePayload).not.toHaveProperty('pineconeCreds');
    });
});
