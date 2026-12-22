'use strict';

const { execFileSync } = require('node:child_process');
const path = require('node:path');

describe('Edge AI Real ONNX Embedding Integration (@huggingface/transformers)', () => {
  jest.setTimeout(120000);

  it('genera vectores normalizados reales de 384d (multilingual-e5-small, modelo Edge único) en Node.js y distingue similitud semántica', () => {
    // Ejecutado en subproceso Node nativo porque el addon C++ N-API de onnxruntime-node
    // valida `instanceof Float32Array` del realm principal de V8 (distinto al vm.Context de Jest).
    const script = `
      const LLMHelper = require('./services/LLMHelper');
      (async () => {
        const v1 = await LLMHelper.getEmbedding('Solertis GraphRAG knowledge graph and vector retrieval', {
          provider: 'edge-ai',
          model: 'edge-multilingual-e5-small',
        });
        const v2 = await LLMHelper.getEmbedding('Semantic graph database retrieval augmented generation', {
          provider: 'edge-ai',
          model: 'edge-multilingual-e5-small',
        });
        const vUnrelated = await LLMHelper.getEmbedding('Baking chocolate chip cookies in a hot kitchen oven', {
          provider: 'edge-ai',
          model: 'edge-multilingual-e5-small',
        });
        const vMulti = await LLMHelper.getEmbedding('Recuperación híbrida de grafos de conocimiento en español', {
          provider: 'edge-ai',
          model: 'edge-multilingual-e5-small',
        });
        process.stdout.write(JSON.stringify({ v1, v2, vUnrelated, vMulti }));
      })().catch((err) => {
        console.error(err);
        process.exit(1);
      });
    `;

    const backendDir = path.resolve(__dirname, '..');
    const stdout = execFileSync(process.execPath, ['-e', script], {
      cwd: backendDir,
      env: { ...process.env, NODE_ENV: 'production' },
      encoding: 'utf8',
      timeout: 110000,
      maxBuffer: 10 * 1024 * 1024,
    });

    const { v1, v2, vUnrelated, vMulti } = JSON.parse(stdout.trim().split('\n').pop());

    expect(v1).toHaveLength(384);
    expect(v2).toHaveLength(384);
    expect(vUnrelated).toHaveLength(384);
    expect(vMulti).toHaveLength(384);

    // No es el antiguo vector constante 0.01 y la norma L2 es ~1.0
    const uniqueValues = new Set(v1.map((x) => x.toFixed(4)));
    expect(uniqueValues.size).toBeGreaterThan(50);

    const dot = (a, b) => a.reduce((acc, val, idx) => acc + val * b[idx], 0);
    expect(Math.sqrt(dot(v1, v1))).toBeCloseTo(1.0, 2);
    expect(Math.sqrt(dot(vMulti, vMulti))).toBeCloseTo(1.0, 2);

    const simRelated = dot(v1, v2);
    const simUnrelated = dot(v1, vUnrelated);
    // multilingual-e5-small sin prefijo E5 tiene menor discriminación que bge-small;
    // se valida orden semántico (relacionado > no relacionado) sin margen frágil.
    expect(simRelated).toBeGreaterThan(0.5);
    expect(simRelated).toBeGreaterThan(simUnrelated);
  });
});
