'use strict';

/**
 * @file EmbeddingConfigResolver.js
 * @description Contrato único síncrono para resolver la especificación de embeddings
 * de un nodo RAG (local `edge-ai` o proveedor remoto `gemini` / `openai`), evitando
 * fallbacks rotos a `'gemini'` con API key vacía en modelos `Xenova/*` / `edge-*`.
 *
 * Regla R6: todos los servicios deben consumir `resolveEmbeddingSpec(config, rag)`
 * en lugar de implementar mapeos locales `findProviderByModel(...) || 'gemini'`.
 */

const defaultRegistry = require('../../config/modelRegistry');
const defaultModelCrypto = require('../../lib/modelCrypto');

/**
 * Resuelve de forma determinística y síncrona la especificación de embeddings.
 *
 * Prioridad de proveedor:
 *  1. `config.advanced.embeddingModel.provider` (mapeado vía `registry.getInternalProvider`)
 *  2. `registry.findProviderByModel(model)` (soporta aliases `Xenova/*` y `edge-*`)
 *  3. Fallback `'gemini'` solo si el modelo no pertenece a ningún proveedor registrado.
 *
 * @param {object|null} config - Fila de `rag_configs`
 * @param {object|null} [rag]  - Fila opcional de `rag_nodes`
 * @param {object} [deps]      - Dependencias inyectables para testing
 * @returns {{ provider: string, registryProvider: string, model: string, apiKey: string, dimensions: number|null, isLocal: boolean }}
 */
function resolveEmbeddingSpec(config, rag = null, deps = {}) {
  const registry = deps.registry || defaultRegistry;
  const modelCrypto = deps.modelCrypto || defaultModelCrypto;

  const embCfg = config?.advanced?.embeddingModel || null;
  const model =
    embCfg?.model ||
    config?.embedding_model ||
    rag?.embedding_model ||
    'gemini-embedding-001';

  let registryProvider = null;
  if (embCfg?.provider) {
    const raw = String(embCfg.provider).trim().toLowerCase();
    registryProvider = typeof registry.resolveProviderKey === 'function'
      ? (registry.REGISTRY?.[raw] ? raw : registry.resolveProviderKey(raw))
      : raw;
    if (registry.REGISTRY && !registry.REGISTRY[registryProvider]) {
      // Soportar slugs internos como 'openai' -> 'chatgpt' o valores explícitos como 'edge-ai'
      if (raw === 'edge-ai') {
        registryProvider = 'edge-ai';
      } else {
        registryProvider = registry.findProviderByModel?.(model) || raw;
      }
    }
  } else {
    registryProvider = registry.findProviderByModel?.(model) || null;
  }

  // Salvaguarda explícita: si el modelo es Edge AI (p. ej. Xenova/*) siempre usar 'edge-ai'
  if (
    !registryProvider &&
    typeof registry.isEdgeAiModel === 'function' &&
    registry.isEdgeAiModel(model, embCfg?.provider)
  ) {
    registryProvider = 'edge-ai';
  }

  if (!registryProvider) {
    registryProvider = 'gemini';
  }

  const provider =
    (typeof registry.getInternalProvider === 'function' && registry.getInternalProvider(registryProvider)) ||
    registryProvider;

  const isLocal = provider === 'edge-ai' || registryProvider === 'edge-ai';

  let apiKey = '';
  if (!isLocal && embCfg) {
    apiKey = modelCrypto.decryptModelApiKey(embCfg)?.apiKey || '';
  }

  const rawDims =
    Number(config?.embedding_dimension) ||
    Number(embCfg?.dimensions) ||
    Number(rag?.dimensions) ||
    (typeof registry.getModelDimensions === 'function' ? registry.getModelDimensions(model) : null) ||
    null;

  const dimensions = Number.isInteger(rawDims) && rawDims > 0 ? rawDims : null;

  return Object.freeze({
    provider,
    registryProvider,
    model,
    apiKey,
    dimensions,
    isLocal,
  });
}

module.exports = {
  resolveEmbeddingSpec,
};
