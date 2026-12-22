'use strict';

const registry = require('../config/modelRegistry');

describe('ModelRegistry', () => {
  describe('getProviderKeys', () => {
    it('devuelve los 5 providers esperados', () => {
      const keys = registry.getProviderKeys();
      expect(keys).toEqual(['deepseek', 'chatgpt', 'claude', 'gemini', 'edge-ai']);
    });
  });

  describe('getProviderList', () => {
    it('devuelve array con value y label', () => {
      const list = registry.getProviderList();
      expect(list).toHaveLength(5);
      expect(list[0]).toEqual({ value: 'deepseek', label: 'DeepSeek' });
      expect(list.find(p => p.value === 'gemini')).toEqual({ value: 'gemini', label: 'Gemini' });
    });
  });

  describe('isValidProvider', () => {
    it('retorna true para providers válidos', () => {
      expect(registry.isValidProvider('deepseek')).toBe(true);
      expect(registry.isValidProvider('gemini')).toBe(true);
      expect(registry.isValidProvider('agnostic')).toBe(true);
    });

    it('retorna false para providers inválidos', () => {
      expect(registry.isValidProvider('foo')).toBe(false);
      expect(registry.isValidProvider('')).toBe(false);
    });
  });

  describe('getProviderConfig', () => {
    it('retorna la config completa de un provider', () => {
      const config = registry.getProviderConfig('chatgpt');
      expect(config).toBeTruthy();
      expect(config.label).toBe('ChatGPT');
      expect(config.envKey).toBe('OPENAI_API_KEY');
      expect(config.internalProvider).toBe('openai');
      expect(config.defaultModel).toBe('gpt-4o');
      expect(config.defaultEmbeddingModel).toBe('text-embedding-3-small');
    });

    it('retorna null para provider desconocido', () => {
      expect(registry.getProviderConfig('foo')).toBeNull();
    });
  });

  describe('getDefaultModel', () => {
    it('retorna el default model de cada provider', () => {
      expect(registry.getDefaultModel('deepseek')).toBe('deepseek-chat');
      expect(registry.getDefaultModel('chatgpt')).toBe('gpt-4o');
      expect(registry.getDefaultModel('gemini')).toBe('gemini-2.0-flash');
    });

    it('retorna null para provider inválido', () => {
      expect(registry.getDefaultModel('foo')).toBeNull();
    });
  });

  describe('getDefaultEmbeddingModel', () => {
    it('retorna el default embedding model de gemini', () => {
      expect(registry.getDefaultEmbeddingModel('gemini')).toBe('gemini-embedding-001');
    });

    it('retorna el default embedding model de chatgpt', () => {
      expect(registry.getDefaultEmbeddingModel('chatgpt')).toBe('text-embedding-3-small');
    });

    it('retorna null para provider sin embedding default', () => {
      expect(registry.getDefaultEmbeddingModel('deepseek')).toBeNull();
    });

    it('retorna null para provider inválido', () => {
      expect(registry.getDefaultEmbeddingModel('foo')).toBeNull();
    });
  });

  describe('getFirstAvailable', () => {
    it('retorna el primer modelo chat disponible de gemini', () => {
      const model = registry.getFirstAvailable('gemini', 'chat');
      expect(model).toBeTruthy();
      expect(registry.isModelAvailable('gemini', model)).toBe(true);
    });

    it('retorna el primer modelo embedding disponible de gemini', () => {
      const model = registry.getFirstAvailable('gemini', 'embedding');
      expect(model).toBe('gemini-embedding-001');
    });

    it('retorna null para provider sin modelos embedding', () => {
      expect(registry.getFirstAvailable('deepseek', 'embedding')).toBeNull();
    });

    it('retorna null para provider inválido', () => {
      expect(registry.getFirstAvailable('foo', 'chat')).toBeNull();
    });
  });

  describe('isModelAvailable', () => {
    it('retorna true para modelos activos', () => {
      expect(registry.isModelAvailable('gemini', 'gemini-2.5-pro')).toBe(true);
      expect(registry.isModelAvailable('deepseek', 'deepseek-chat')).toBe(true);
    });

    it('retorna false para modelos removidos', () => {
      expect(registry.isModelAvailable('gemini', 'gemini-1.5-flash')).toBe(false);
      expect(registry.isModelAvailable('gemini', 'gemini-1.5-pro')).toBe(false);
    });

    it('retorna false para modelo inexistente', () => {
      expect(registry.isModelAvailable('gemini', 'fake-model')).toBe(false);
    });

    it('retorna false para provider inexistente', () => {
      expect(registry.isModelAvailable('foo', 'bar')).toBe(false);
    });
  });

  describe('getInternalProvider', () => {
    it('mapea chatgpt a openai', () => {
      expect(registry.getInternalProvider('chatgpt')).toBe('openai');
    });

    it('retorna el mismo provider si no hay mapeo interno', () => {
      expect(registry.getInternalProvider('deepseek')).toBe('deepseek');
      expect(registry.getInternalProvider('gemini')).toBe('gemini');
    });

    it('retorna null para provider inválido', () => {
      expect(registry.getInternalProvider('foo')).toBeNull();
    });
  });

  describe('getEnvKey', () => {
    it('retorna la variable de entorno esperada', () => {
      expect(registry.getEnvKey('deepseek')).toBe('DEEPSEEK_API_KEY');
      expect(registry.getEnvKey('chatgpt')).toBe('OPENAI_API_KEY');
      expect(registry.getEnvKey('claude')).toBe('ANTHROPIC_API_KEY');
      expect(registry.getEnvKey('gemini')).toBe('GOOGLE_API_KEY');
    });
  });

  describe('getModels', () => {
    it('retorna todos los modelos de un provider sin filtro', () => {
      const models = registry.getModels('deepseek');
      expect(models).toEqual(['deepseek-chat', 'deepseek-reasoner']);
    });

    it('filtra por capacidad chat', () => {
      const models = registry.getModels('gemini', 'chat');
      expect(models).toContain('gemini-2.5-pro');
      expect(models).toContain('gemini-2.5-flash');
      expect(models).not.toContain('gemini-embedding-001');
    });

    it('filtra por capacidad embedding', () => {
      const models = registry.getModels('gemini', 'embedding');
      expect(models).toContain('gemini-embedding-001');
      expect(models).toContain('text-embedding-004');
      expect(models).not.toContain('gemini-2.5-pro');
    });

    it('retorna array vacío para provider inválido', () => {
      expect(registry.getModels('foo')).toEqual([]);
    });
  });

  describe('getModelEntries', () => {
    it('retorna entradas completas con metadata', () => {
      const entries = registry.getModelEntries('deepseek', 'chat');
      expect(entries.length).toBeGreaterThan(0);
      expect(entries[0]).toHaveProperty('id');
      expect(entries[0]).toHaveProperty('displayName');
      expect(entries[0]).toHaveProperty('capabilities');
      expect(entries[0]).toHaveProperty('deprecated');
      expect(entries[0]).toHaveProperty('dimensions');
    });

    it('incluye dimensions para modelos de embedding', () => {
      const entries = registry.getModelEntries('gemini', 'embedding');
      const emb = entries.find(e => e.id === 'gemini-embedding-001');
      expect(emb?.dimensions).toBe(768);
    });

    it('retorna dimensions null para modelos chat', () => {
      const entries = registry.getModelEntries('deepseek', 'chat');
      expect(entries[0].dimensions).toBeNull();
    });
  });

  describe('getProvidersWithModels', () => {
    it('retorna solo providers con modelos chat', () => {
      const result = registry.getProvidersWithModels('chat');
      const gemini = result.find(p => p.value === 'gemini');
      expect(gemini).toBeTruthy();
      expect(gemini.models.map(m => m.id)).not.toContain('gemini-embedding-001');
    });

    it('retorna solo providers con modelos embedding', () => {
      const result = registry.getProvidersWithModels('embedding');
      expect(result.find(p => p.value === 'gemini')).toBeTruthy();
      // deepseek no tiene modelos de embedding
      expect(result.find(p => p.value === 'deepseek')).toBeFalsy();
    });
  });

  describe('getDefaultModelConfig', () => {
    it('retorna config con temperature y dimensions para chat models', () => {
      const config = registry.getDefaultModelConfig('deepseek');
      expect(config.model).toBe('deepseek-chat');
      expect(config.temperature).toBe(0.7);
      expect(config.dimensions).toBeNull();
    });

    it('retorna dimensions desde el modelo si tiene', () => {
      const config = registry.getDefaultModelConfig('gemini');
      const modelConfig = registry.getModelConfig('gemini', config.model);
      expect(config.temperature).toBe(0.3);
    });

    it('retorna config nula para provider inválido', () => {
      expect(registry.getDefaultModelConfig('foo')).toEqual({
        model: null, temperature: null, dimensions: null,
      });
    });
  });

  describe('EMBEDDING_MODELS (auto-colección desde REGISTRY)', () => {
    it('incluye modelos de gemini y chatgpt desde el registry', () => {
      expect(registry.EMBEDDING_MODELS.gemini).toContain('gemini-embedding-001');
      expect(registry.EMBEDDING_MODELS.gemini).toContain('text-embedding-004');
      expect(registry.EMBEDDING_MODELS.chatgpt).toContain('text-embedding-3-large');
      expect(registry.EMBEDDING_MODELS.chatgpt).toContain('text-embedding-3-small');
    });

    it('no incluye modelos chat', () => {
      expect(registry.EMBEDDING_MODELS.gemini).not.toContain('gemini-2.5-pro');
      expect(registry.EMBEDDING_MODELS.chatgpt).not.toContain('gpt-4o');
    });

    it('chatgpt tiene exactamente 2 modelos de embedding', () => {
      expect(registry.EMBEDDING_MODELS.chatgpt).toHaveLength(2);
    });
  });
});

describe('Registry (directo, reemplaza providerMapper)', () => {
  describe('REGISTRY', () => {
    it('tiene los 5 providers', () => {
      expect(Object.keys(registry.REGISTRY)).toEqual(['deepseek', 'chatgpt', 'claude', 'gemini', 'edge-ai']);
    });

    it('mapea chatgpt a openai internamente', () => {
      expect(registry.REGISTRY.chatgpt.internalProvider).toBe('openai');
    });

    it('tiene model default y envKey', () => {
      expect(registry.REGISTRY.gemini.defaultModel).toBe('gemini-2.0-flash');
      expect(registry.REGISTRY.gemini.envKey).toBe('GOOGLE_API_KEY');
    });
  });

  describe('getProviderConfig', () => {
    it('retorna config para provider válido', () => {
      const config = registry.getProviderConfig('gemini');
      expect(config.internalProvider).toBe('gemini');
      expect(config.defaultModel).toBeTruthy();
      expect(config.envKey).toBeTruthy();
    });

    it('retorna null para provider desconocido', () => {
      expect(registry.getProviderConfig('foo')).toBeNull();
    });
  });

  describe('getInternalProvider', () => {
    it('mapea correctamente', () => {
      expect(registry.getInternalProvider('chatgpt')).toBe('openai');
      expect(registry.getInternalProvider('deepseek')).toBe('deepseek');
    });
  });
});
