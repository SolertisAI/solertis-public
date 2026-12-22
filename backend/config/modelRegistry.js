'use strict';

/**
 * Central Model Registry — single source of truth for all supported LLM providers and models.
 *
 * To add a model:      add an entry under the provider's `models` object.
 * To remove a model:   set `removed: true` (hidden from UI; existing RAGs keep working).
 * To deprecate a model: set `deprecated: true` (kept in UI with a warning).
 * To add a provider:   add a new top-level key + its models + register dispatch in LLMHelper.
 */

const REGISTRY = {
  deepseek: {
    label: 'DeepSeek',
    envKey: 'DEEPSEEK_API_KEY',
    internalProvider: 'deepseek',
    defaultModel: 'deepseek-chat',
    defaultTemperature: 0.7,
    models: {
      'deepseek-chat': {
        displayName: 'DeepSeek Chat',
        capabilities: ['chat', 'evaluation'],
        defaultTemperature: 0.7,
        deprecated: false,
        removed: false,
      },
      'deepseek-reasoner': {
        displayName: 'DeepSeek Reasoner',
        capabilities: ['chat', 'evaluation'],
        defaultTemperature: 0.7,
        deprecated: false,
        removed: false,
      },
    },
  },

  chatgpt: {
    label: 'ChatGPT',
    envKey: 'OPENAI_API_KEY',
    internalProvider: 'openai',
    defaultModel: 'gpt-4o',
    defaultEmbeddingModel: 'text-embedding-3-small',
    defaultTemperature: 0.7,
    models: {
      'gpt-4o': {
        displayName: 'GPT-4o',
        capabilities: ['chat', 'evaluation'],
        defaultTemperature: 0.7,
        deprecated: false,
        removed: false,
      },
      'gpt-4o-mini': {
        displayName: 'GPT-4o Mini',
        capabilities: ['chat', 'evaluation'],
        defaultTemperature: 0.7,
        deprecated: false,
        removed: false,
      },
      'gpt-3.5-turbo': {
        displayName: 'GPT-3.5 Turbo',
        capabilities: ['chat', 'evaluation'],
        defaultTemperature: 0.7,
        deprecated: false,
        removed: false,
      },
      'text-embedding-3-large': {
        displayName: 'Text Embedding 3 Large',
        capabilities: ['embedding'],
        defaultDimensions: 3072,
        deprecated: false,
        removed: false,
      },
      'text-embedding-3-small': {
        displayName: 'Text Embedding 3 Small',
        capabilities: ['embedding'],
        defaultDimensions: 1536,
        deprecated: false,
        removed: false,
      },
    },
  },

  claude: {
    label: 'Claude',
    envKey: 'ANTHROPIC_API_KEY',
    internalProvider: 'claude',
    defaultModel: 'claude-3-5-sonnet-20241022',
    defaultTemperature: 0.7,
    models: {
      'claude-3-5-sonnet-20241022': {
        displayName: 'Claude 3.5 Sonnet',
        capabilities: ['chat', 'evaluation'],
        defaultTemperature: 0.7,
        deprecated: false,
        removed: false,
      },
      'claude-3-opus': {
        displayName: 'Claude 3 Opus',
        capabilities: ['chat', 'evaluation'],
        defaultTemperature: 0.7,
        deprecated: false,
        removed: false,
      },
      'claude-3-haiku': {
        displayName: 'Claude 3 Haiku',
        capabilities: ['chat', 'evaluation'],
        defaultTemperature: 0.7,
        deprecated: false,
        removed: false,
      },
    },
  },

  gemini: {
    label: 'Gemini',
    envKey: 'GOOGLE_API_KEY',
    internalProvider: 'gemini',
    defaultModel: 'gemini-2.0-flash',
    defaultEmbeddingModel: 'gemini-embedding-001',
    defaultTemperature: 0.3,
    models: {
      'gemini-2.5-pro': {
        displayName: 'Gemini 2.5 Pro',
        capabilities: ['chat', 'evaluation'],
        defaultTemperature: 0.3,
        deprecated: false,
        removed: false,
      },
      'gemini-2.5-flash': {
        displayName: 'Gemini 2.5 Flash',
        capabilities: ['chat', 'evaluation'],
        defaultTemperature: 0.3,
        deprecated: false,
        removed: false,
      },
      'gemini-2.0-flash': {
        displayName: 'Gemini 2.0 Flash',
        capabilities: ['chat', 'evaluation'],
        defaultTemperature: 0.3,
        deprecated: false,
        removed: false,
      },
      'gemini-embedding-001': {
        displayName: 'Gemini Embedding 001',
        capabilities: ['embedding'],
        defaultDimensions: 768,
        deprecated: false,
        removed: false,
      },
      'text-embedding-004': {
        displayName: 'Text Embedding 004',
        capabilities: ['embedding'],
        defaultDimensions: 768,
        deprecated: false,
        removed: false,
      },
    },
  },

  'edge-ai': {
    label: 'Edge AI (WASM / WebGPU)',
    envKey: null,
    internalProvider: 'edge-ai',
    defaultModel: 'edge-multilingual-e5-small',
    defaultEmbeddingModel: 'edge-multilingual-e5-small',
    defaultTemperature: 0.0,
    models: {
      'edge-multilingual-e5-small': {
        displayName: 'Multilingual E5 Small (384d, ~90MB)',
        aliases: ['Xenova/multilingual-e5-small', 'intfloat/multilingual-e5-small'],
        capabilities: ['embedding'],
        defaultDimensions: 384,
        deprecated: false,
        removed: false,
      },
      'edge-bge-small-en-v1.5': {
        displayName: 'BGE Small EN (384d, ~33MB)',
        aliases: ['Xenova/bge-small-en-v1.5', 'BAAI/bge-small-en-v1.5'],
        capabilities: ['embedding'],
        defaultDimensions: 384,
        deprecated: true,
        removed: true,
      },
      'edge-nomic-embed-text-v1.5': {
        displayName: 'Nomic Embed Text v1.5 (768d, ~120MB)',
        aliases: ['nomic-ai/nomic-embed-text-v1.5', 'Xenova/nomic-embed-text-v1.5'],
        capabilities: ['embedding'],
        defaultDimensions: 768,
        deprecated: true,
        removed: true,
      },
    },
  },
};

// ── Embedding models (auto-colección desde el registry) ──────────────────────

const EMBEDDING_MODELS = {};

for (const [providerKey, provider] of Object.entries(REGISTRY)) {
  for (const [modelId, model] of Object.entries(provider.models)) {
    if (model.capabilities.includes('embedding') && !model.removed) {
      if (!EMBEDDING_MODELS[providerKey]) {
        EMBEDDING_MODELS[providerKey] = [];
      }
      EMBEDDING_MODELS[providerKey].push(modelId);
    }
  }
}

// ── Helpers ───────────────────────────────────────────────────────────────────

function getProviderKeys() {
  return Object.keys(REGISTRY);
}

function getProviderList() {
  return getProviderKeys().map((key) => ({
    value: key,
    label: REGISTRY[key].label,
  }));
}

function isValidProvider(provider) {
  if (provider === 'agnostic') return true;
  return !!REGISTRY[provider];
}

function getProviderConfig(provider) {
  return REGISTRY[provider] || null;
}

function getDefaultModel(provider) {
  const config = REGISTRY[provider];
  return config ? config.defaultModel : null;
}

function getDefaultEmbeddingModel(provider) {
  const config = REGISTRY[provider];
  return config ? (config.defaultEmbeddingModel || null) : null;
}

/**
 * Returns the first non-removed model for a provider matching the given capability.
 * Useful for patterns like "use model X if available, otherwise any model".
 */
function getFirstAvailable(provider, capability) {
  const config = REGISTRY[provider];
  if (!config) return null;
  const entry = Object.entries(config.models).find(
    ([, m]) => !m.removed && (!capability || m.capabilities.includes(capability))
  );
  return entry ? entry[0] : null;
}

function isModelAvailable(provider, modelId) {
  const model = getModelConfig(provider, modelId);
  return !!model && !model.removed;
}

function getModelConfig(provider, modelId) {
  const config = REGISTRY[provider];
  if (!config || !modelId) return null;
  if (config.models[modelId]) return config.models[modelId];
  for (const mConfig of Object.values(config.models)) {
    if (Array.isArray(mConfig.aliases) && mConfig.aliases.includes(modelId)) {
      return mConfig;
    }
  }
  return null;
}

/**
 * Retorna las dimensiones por defecto de un modelo de embedding (por ID canónico o alias).
 * @param {string} modelId
 * @returns {number|null}
 */
function getModelDimensions(modelId) {
  if (!modelId || typeof modelId !== 'string') return null;
  const providerKey = findProviderByModel(modelId);
  if (providerKey && REGISTRY[providerKey]) {
    const modelCfg = getModelConfig(providerKey, modelId);
    if (modelCfg?.defaultDimensions) return modelCfg.defaultDimensions;
  }
  return null;
}

/**
 * Determina si un modelo/provider corresponde a Edge AI local (sin API key requerida).
 * @param {string} [modelId]
 * @param {string} [provider]
 * @returns {boolean}
 */
function isEdgeAiModel(modelId, provider) {
  if (typeof provider === 'string' && provider.trim().toLowerCase() === 'edge-ai') {
    return true;
  }
  if (typeof modelId !== 'string' || !modelId.trim()) return false;
  if (findProviderByModel(modelId) === 'edge-ai') return true;
  const m = modelId.trim();
  return m.includes('edge-') || m.includes('(Local)') || m.startsWith('Xenova/') || m.startsWith('nomic-ai/');
}

function getInternalProvider(provider) {
  const config = REGISTRY[provider];
  return config ? config.internalProvider : null;
}

function getEnvKey(provider) {
  const config = REGISTRY[provider];
  return config ? config.envKey : null;
}

/**
 * Returns models for a provider filtered by capability and removal status.
 * @param {string} provider
 * @param {string} [capability] — 'chat', 'embedding', 'evaluation'
 * @returns {string[]} Array of model IDs
 */
function getModels(provider, capability) {
  const config = REGISTRY[provider];
  if (!config) return [];

  return Object.entries(config.models)
    .filter(([, m]) => !m.removed && (!capability || m.capabilities.includes(capability)))
    .map(([id]) => id);
}

/**
 * Returns full model entries (id + metadata) for a provider filtered by capability.
 * @param {string} provider
 * @param {string} [capability]
 * @returns {Array<{id: string, displayName: string, capabilities: string[], deprecated: boolean}>}
 */
function getModelEntries(provider, capability) {
  const config = REGISTRY[provider];
  if (!config) return [];

  return Object.entries(config.models)
    .filter(([, m]) => !m.removed && (!capability || m.capabilities.includes(capability)))
    .map(([id, m]) => ({
      id,
      displayName: m.displayName,
      capabilities: m.capabilities,
      deprecated: m.deprecated,
      dimensions: m.defaultDimensions || null,
    }));
}

/**
 * Returns providers and their model entries filtered by capability.
 * @param {string} [capability]
 * @returns {Array<{value: string, label: string, models: Array<{id: string, displayName: string}>}>}
 */
function getProvidersWithModels(capability) {
  const result = [];

  for (const [key, config] of Object.entries(REGISTRY)) {
    const models = getModelEntries(key, capability);
    if (models.length > 0 || !capability) {
      result.push({
        value: key,
        label: config.label,
        models,
      });
    }
  }

  return result;
}

/**
 * Returns the default model config for a provider.
 * @param {string} provider
 * @returns {{ model: string|null, temperature: number|null, dimensions: number|null }}
 */
/**
 * Scans all providers to find which one owns a given model ID.
 * Returns the provider key (e.g. 'gemini', 'chatgpt') or null.
 */
function findProviderByModel(modelId) {
  if (!modelId || typeof modelId !== 'string') return null;
  if (modelId === 'Agnostic' || modelId === 'agnostic') return 'agnostic';
  for (const [pKey, pConfig] of Object.entries(REGISTRY)) {
    if (pConfig.models[modelId]) return pKey;
  }
  for (const [pKey, pConfig] of Object.entries(REGISTRY)) {
    for (const mConfig of Object.values(pConfig.models)) {
      if (Array.isArray(mConfig.aliases) && mConfig.aliases.includes(modelId)) {
        return pKey;
      }
    }
  }
  if (modelId.startsWith('Xenova/')) return 'edge-ai';
  return null;
}

function getDefaultModelConfig(provider) {
  const config = REGISTRY[provider];
  if (!config) return { model: null, temperature: null, dimensions: null };

  const modelId = config.defaultModel;
  const modelConfig = config.models[modelId];

  return {
    model: modelId,
    temperature: modelConfig?.defaultTemperature ?? config.defaultTemperature ?? null,
    dimensions: modelConfig?.defaultDimensions ?? null,
  };
}

// ── Provider alias map (public slug → internal key) ──────────────────────────

const PROVIDER_ALIAS_MAP = {
  openai: 'chatgpt',
  anthropic: 'claude',
  google: 'gemini',
  deepseek: 'deepseek',
};

function resolveProviderKey(publicSlug) {
  if (!publicSlug) return 'chatgpt';
  return PROVIDER_ALIAS_MAP[publicSlug.toLowerCase()] || publicSlug;
}

/**
 * Lista modelos compatibles con OpenAI /list/models.
 * @param {string|null} providerSlug — si es null, devuelve modelos de TODOS los providers
 * @param {string|null} ragId — si se pasa, genera variantes {model}-{ragSlug} para cada modelo chat
 * @param {string} [ragSlug=''] — slug legible del RAG (ej: "evaluacion-basket-cuantico"); si no se pasa, usa `rag_{primeros8chars}`
 * @returns {Array<{id: string, object: string, created: number, owned_by: string}>}
 */
function listModels(providerSlug, ragId = null, ragSlug = '') {
  const providers = providerSlug
    ? [{ value: resolveProviderKey(providerSlug), models: getModelEntries(resolveProviderKey(providerSlug), 'chat') }]
    : getProvidersWithModels('chat');

  const formatted = [];
  const seen = new Set();
  const ragSuffix = ragSlug || (ragId ? `rag_${ragId.slice(0, 8)}` : null);

  for (const provider of providers) {
    for (const model of provider.models) {
      if (!seen.has(model.id)) {
        seen.add(model.id);
        formatted.push({
          id: model.id,
          object: 'model',
          created: Math.floor(Date.now() / 1000),
          owned_by: provider.value,
        });
      }
      if (ragSuffix) {
        const ragModelId = `${model.id}-${ragSuffix}`;
        if (!seen.has(ragModelId)) {
          seen.add(ragModelId);
          formatted.push({
            id: ragModelId,
            object: 'model',
            created: Math.floor(Date.now() / 1000),
            owned_by: 'solertis-gateway',
          });
        }
      }
    }
  }

  return formatted;
}

// ── Integrity validation (se ejecuta al cargar el módulo) ────────────────────

function validateRegistryIntegrity() {
  const validCaps = ['chat', 'embedding', 'evaluation'];
  let hasErrors = false;

  for (const [pKey, pConfig] of Object.entries(REGISTRY)) {
    // Verificar que defaultModel existe y no está removed
    if (pConfig.defaultModel) {
      const dm = pConfig.models[pConfig.defaultModel];
      if (!dm) {
        console.error(`[Registry] Provider "${pKey}": defaultModel "${pConfig.defaultModel}" no existe en models.`);
        hasErrors = true;
      } else if (dm.removed) {
        console.error(`[Registry] Provider "${pKey}": defaultModel "${pConfig.defaultModel}" está marcado como removed.`);
        hasErrors = true;
      }
    }

    // Verificar que defaultEmbeddingModel existe si está definido
    if (pConfig.defaultEmbeddingModel) {
      const dem = pConfig.models[pConfig.defaultEmbeddingModel];
      if (!dem) {
        console.error(`[Registry] Provider "${pKey}": defaultEmbeddingModel "${pConfig.defaultEmbeddingModel}" no existe en models.`);
        hasErrors = true;
      } else if (dem.removed) {
        console.error(`[Registry] Provider "${pKey}": defaultEmbeddingModel "${pConfig.defaultEmbeddingModel}" está marcado como removed.`);
        hasErrors = true;
      }
    }

    // Verificar que no hay IDs duplicados dentro del provider
    const ids = new Set();
    for (const mId of Object.keys(pConfig.models)) {
      if (ids.has(mId)) {
        console.error(`[Registry] Provider "${pKey}": modelo duplicado "${mId}".`);
        hasErrors = true;
      }
      ids.add(mId);
    }

    // Verificar que capabilities sean válidas
    for (const [mId, mConfig] of Object.entries(pConfig.models)) {
      if (!mConfig.capabilities || !Array.isArray(mConfig.capabilities) || mConfig.capabilities.length === 0) {
        console.error(`[Registry] Provider "${pKey}" modelo "${mId}": capabilities inválidas o vacías.`);
        hasErrors = true;
        continue;
      }
      for (const cap of mConfig.capabilities) {
        if (!validCaps.includes(cap)) {
          console.error(`[Registry] Provider "${pKey}" modelo "${mId}": capability desconocida "${cap}". Válidas: ${validCaps.join(', ')}`);
          hasErrors = true;
        }
      }
    }
  }

  if (hasErrors) {
    console.warn('[Registry] Validación de integridad completada con errores (no bloqueante).');
  }
}

validateRegistryIntegrity();

// ── Exports ────────────────────────────────────────────────────────────────────

module.exports = {
  REGISTRY,
  EMBEDDING_MODELS,
  PROVIDER_ALIAS_MAP,
  resolveProviderKey,
  listModels,
  getProviderKeys,
  getProviderList,
  isValidProvider,
  getProviderConfig,
  getDefaultModel,
  getDefaultEmbeddingModel,
  getFirstAvailable,
  isModelAvailable,
  getModelConfig,
  getModelDimensions,
  isEdgeAiModel,
  getInternalProvider,
  getEnvKey,
  getModels,
  getModelEntries,
  getProvidersWithModels,
  getDefaultModelConfig,
  findProviderByModel,
};
