'use strict';

/**
 * @file phase12.preComputedEmbedding.test.js
 * @description Tests de regresión Fase 3: validación/normalización de
 *   `preComputedEmbedding` (solo Edge AI local, 384d, L2).
 */

const {
  validateAndNormalizePreComputedEmbedding,
  EXPECTED_DIMENSION,
} = require('../lib/preComputedEmbedding');

const localSpec = { provider: 'edge-ai', model: 'edge-multilingual-e5-small', apiKey: '', dimensions: 384, isLocal: true };
const remoteSpec = { provider: 'gemini', model: 'gemini-embedding-001', apiKey: 'x', dimensions: 768, isLocal: false };

describe('validateAndNormalizePreComputedEmbedding (Fase 3)', () => {
  it('normaliza L2 un vector local válido de 384d', () => {
    const vec = new Array(EXPECTED_DIMENSION).fill(0.5);
    const normalized = validateAndNormalizePreComputedEmbedding(vec, localSpec);
    expect(normalized).toHaveLength(EXPECTED_DIMENSION);
    let normSq = 0;
    for (const x of normalized) normSq += x * x;
    expect(Math.sqrt(normSq)).toBeCloseTo(1.0, 5);
  });

  it('rechaza embeddings no locales (BYOK remoto)', () => {
    const vec = new Array(EXPECTED_DIMENSION).fill(0.5);
    expect(() => validateAndNormalizePreComputedEmbedding(vec, remoteSpec)).toThrow(/solo está permitido/);
  });

  it('rechaza dimensión distinta a 384', () => {
    expect(() => validateAndNormalizePreComputedEmbedding([1, 2, 3], localSpec)).toThrow(/384/);
  });

  it('rechaza valores no finitos', () => {
    const vec = new Array(EXPECTED_DIMENSION).fill(1);
    vec[0] = NaN;
    expect(() => validateAndNormalizePreComputedEmbedding(vec, localSpec)).toThrow(/no finitos/);
  });

  it('rechaza norma L2 0', () => {
    const vec = new Array(EXPECTED_DIMENSION).fill(0);
    expect(() => validateAndNormalizePreComputedEmbedding(vec, localSpec)).toThrow(/norma L2/);
  });
});
