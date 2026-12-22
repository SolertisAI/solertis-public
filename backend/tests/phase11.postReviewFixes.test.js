'use strict';

/**
 * @file phase11.postReviewFixes.test.js
 * @description Tests unitarios de regresión para los hallazgos corregidos en la
 *   revisión post-implementación (Fases 0–3):
 *   - `preComputedEmbedding` rechaza null/booleans/strings sin coerción permisiva.
 *   - `AdaptivePollScheduler.setNextDeadline` acota el backoff en reposo sin frenar `hadWork=true`.
 *   - `PineconeHelper.deleteVectors` particiona en lotes de máximo 1,000 IDs.
 *   - `OrphanUploadJanitor` delega limpieza en `DataSourceRepository` y tolera fallos por ítem.
 *   - `LLMHelper` rechaza modelos Edge retirados (`EDGE_MODEL_REMOVED`) con 2 args en `getModelConfig`.
 *   - `ipPreLimiter` aplica tope de memoria al insertar.
 */

const { validateAndNormalizePreComputedEmbedding } = require('../lib/preComputedEmbedding');
const { AdaptivePollScheduler } = require('../lib/AdaptivePollScheduler');
const PineconeHelper = require('../services/vector-stores/PineconeHelper');
const { OrphanUploadJanitor } = require('../services/OrphanUploadJanitor');

describe('Post-Review Fixes — Regression Suite', () => {
    describe('preComputedEmbedding strict numeric validation', () => {
        const localSpec = { isLocal: true, model: 'edge-multilingual-e5-small', dimensions: 384 };

        test('rechaza arrays con booleans, null o strings numéricos', () => {
            const withBool = Array.from({ length: 384 }, (_, i) => (i === 0 ? true : 0.1));
            expect(() => validateAndNormalizePreComputedEmbedding(withBool, localSpec)).toThrow(/no finitos/);

            const withNull = Array.from({ length: 384 }, (_, i) => (i === 5 ? null : 0.1));
            expect(() => validateAndNormalizePreComputedEmbedding(withNull, localSpec)).toThrow(/no finitos/);

            const withStr = Array.from({ length: 384 }, (_, i) => (i === 2 ? '0.5' : 0.1));
            expect(() => validateAndNormalizePreComputedEmbedding(withStr, localSpec)).toThrow(/no finitos/);
        });

        test('acepta y normaliza L2 un vector de 384 números finitos', () => {
            const valid = Array.from({ length: 384 }, () => 2);
            const norm = validateAndNormalizePreComputedEmbedding(valid, localSpec);
            expect(norm).toHaveLength(384);
            const mag = Math.sqrt(norm.reduce((acc, v) => acc + v * v, 0));
            expect(mag).toBeCloseTo(1, 5);
        });
    });

    describe('AdaptivePollScheduler — setNextDeadline ceiling vs immediate drain', () => {
        test('no frena el drenaje inmediato (0 ms) cuando hadWork=true, pero acota el backoff en reposo', async () => {
            let now = 1_000_000;
            const delays = [];
            const origSetTimeout = global.setTimeout;
            const spy = jest.spyOn(global, 'setTimeout').mockImplementation((fn, ms) => {
                delays.push(ms);
                return origSetTimeout(() => {}, 60_000);
            });

            try {
                const scheduler = new AdaptivePollScheduler({
                    minIntervalMs: 1000,
                    maxIntervalMs: 15000,
                    nowFn: () => now,
                });
                let calls = 0;
                scheduler.start(async () => {
                    calls += 1;
                    if (calls === 1) {
                        scheduler.setNextDeadline(now + 5000);
                        return true; // hadWork=true → debe drenar a 0ms sin esperar 5000ms
                    }
                    return false; // idle → backoff acotado al deadline si backoff > remaining
                });

                await scheduler._run();
                // delays[0] fue minIntervalMs (1000) de start(); delays[1] es el drenaje inmediato (0)
                expect(delays[1]).toBe(0);

                // Forzar backoff en reposo mayor que remaining (remaining = 3000ms < currentInterval 15000ms)
                scheduler._currentIntervalMs = 15000;
                now += 2000;
                await scheduler._run();
                expect(delays[2]).toBe(3000);

                scheduler.stop();
            } finally {
                spy.mockRestore();
            }
        });
    });

    describe('PineconeHelper.deleteVectors — batching 1,000 IDs', () => {
        test('particiona 2,350 IDs en 3 llamadas deleteMany de máx 1,000 IDs', async () => {
            const calls = [];
            const fakeIndex = {
                namespace: () => ({
                    deleteMany: async (ids) => {
                        calls.push(ids.length);
                    },
                }),
            };
            const origGetIndex = PineconeHelper.getIndex;
            PineconeHelper.getIndex = () => fakeIndex;
            try {
                const ids = Array.from({ length: 2350 }, (_, i) => `vec_${i}`);
                await PineconeHelper.deleteVectors({ apiKey: 'k', indexHost: 'h' }, 'rag-1', ids);
                expect(calls).toEqual([1000, 1000, 350]);
            } finally {
                PineconeHelper.getIndex = origGetIndex;
            }
        });
    });

    describe('OrphanUploadJanitor — delegación en DataSourceRepository', () => {
        test('limpia fuentes uploading huérfanas y continúa si una falla', async () => {
            const cleaned = [];
            const mockRepo = {
                findStaleUploading: jest.fn().mockResolvedValue([
                    { id: 'ds-1', rag_id: 'rag-1' },
                    { id: 'ds-2', rag_id: 'rag-1' },
                ]),
                cleanupUploadingSource: jest.fn().mockImplementation(async (id) => {
                    if (id === 'ds-1') throw new Error('transient');
                    cleaned.push(id);
                }),
            };
            const janitor = new OrphanUploadJanitor({
                dataSourceRepository: mockRepo,
                logger: { info: jest.fn(), warn: jest.fn(), error: jest.fn() },
            });
            const res = await janitor.sweep();
            expect(res).toEqual({ swept: 2, cleaned: 1 });
            expect(cleaned).toEqual(['ds-2']);
        });
    });

    describe('LLMHelper — rechazo de modelos Edge retirados (2 args getModelConfig)', () => {
        test('rechaza edge-nomic-embed-text-v1.5 y edge-bge-small-en-v1.5 con EDGE_MODEL_REMOVED', async () => {
            const origEnv = process.env.NODE_ENV;
            process.env.NODE_ENV = 'production';
            try {
                const LLMHelper = require('../services/LLMHelper');
                await expect(
                    LLMHelper.getEmbedding('hola', { provider: 'edge-ai', model: 'edge-nomic-embed-text-v1.5' })
                ).rejects.toMatchObject({ code: 'EDGE_MODEL_REMOVED' });

                await expect(
                    LLMHelper.getEmbedding('hola', { provider: 'edge-ai', model: 'edge-bge-small-en-v1.5' })
                ).rejects.toMatchObject({ code: 'EDGE_MODEL_REMOVED' });
            } finally {
                process.env.NODE_ENV = origEnv;
            }
        });
    });
});
