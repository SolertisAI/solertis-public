'use strict';

/**
 * @file byokLeakProtection.test.js
 * @description Tests de regresión de seguridad BYOK: garantizan que ningún RAG de usuario
 *   (`render_community` / `byodb`) pueda consumir jamás las API keys de entorno del servidor
 *   (`DEEPSEEK_API_KEY`, `OPENAI_API_KEY`, `GOOGLE_API_KEY`, `ANTHROPIC_API_KEY`) ni escalar
 *   a `aura_personal` vía `config.advanced.storageTier`.
 */

const supabase = require('../lib/supabase');
const Extractor = require('../services/ingestion/Extractor');
const Embedder = require('../services/ingestion/Embedder');
const { deepseekChat, deepseekChatWithTools, deepseekChatStream } = require('../services/llm/deepseek');
const { geminiChat, googleEmbedding } = require('../services/llm/gemini');
const { openaiEmbedding } = require('../services/llm/openai');
const { claudeChatWithTools } = require('../services/llm/claude');
const { ReActInferenceTemplate } = require('../services/chat/ReActInferenceTemplate');
const { Neo4jTenantRouter } = require('../services/rag/Neo4jTenantRouter');

describe('Protección estricta BYOK — Cero fugas de API Keys del servidor', () => {
  const envBackup = {};
  const ENV_KEYS = ['NODE_ENV', 'DEEPSEEK_API_KEY', 'OPENAI_API_KEY', 'GOOGLE_API_KEY', 'ANTHROPIC_API_KEY'];

  beforeEach(() => {
    for (const k of ENV_KEYS) envBackup[k] = process.env[k];
    process.env.DEEPSEEK_API_KEY = 'sk-server-deepseek-secret';
    process.env.OPENAI_API_KEY = 'sk-server-openai-secret';
    process.env.GOOGLE_API_KEY = 'AIza-server-google-secret';
    process.env.ANTHROPIC_API_KEY = 'sk-ant-server-secret';
  });

  afterEach(() => {
    jest.restoreAllMocks();
    for (const k of ENV_KEYS) {
      if (envBackup[k] === undefined) delete process.env[k];
      else process.env[k] = envBackup[k];
    }
  });

  test('Extractor.resolveIngestionConfig cae a { provider: "basic" } si el creador no cargó api_key_enc (nunca usa env del servidor)', async () => {
    jest.spyOn(supabase, 'from').mockReturnValue({
      select: () => ({
        eq: () => ({
          single: async () => ({
            data: {
              advanced: {
                ingestionModel: { provider: 'deepseek', model: 'deepseek-chat' },
              },
            },
          }),
        }),
      }),
    });

    const cfg = await Extractor.resolveIngestionConfig('rag-user-no-key');
    expect(cfg).toEqual({ provider: 'basic' });
    expect(cfg.apiKey).toBeUndefined();
  });

  test('Embedder.resolveEmbeddingConfig nunca inyecta GOOGLE_API_KEY ni OPENAI_API_KEY del servidor cuando falta key del creador', async () => {
    jest.spyOn(supabase, 'from').mockReturnValue({
      select: () => ({
        eq: () => ({
          single: async () => ({
            data: {
              embedding_model: 'gemini-embedding-001',
              advanced: {
                embeddingModel: { provider: 'gemini', model: 'gemini-embedding-001' },
              },
            },
          }),
        }),
      }),
    });

    const cfg = await Embedder.resolveEmbeddingConfig('rag-user-no-emb-key');
    expect(cfg).toEqual({
      provider: 'gemini',
      model: 'gemini-embedding-001',
      apiKey: '',
    });
  });

  test('Providers LLM/Embeddings (deepseek, gemini, openai, claude) rechazan con 400 BYOK_CREDENTIALS_REQUIRED si opts.apiKey está vacío', async () => {
    process.env.NODE_ENV = 'production';

    await expect(deepseekChat('sys', 'hi', { provider: 'deepseek', apiKey: '' }))
      .rejects.toMatchObject({ statusCode: 400, code: 'BYOK_CREDENTIALS_REQUIRED' });
    await expect(deepseekChatWithTools('sys', [{ role: 'user', content: 'hi' }], [], { provider: 'deepseek', apiKey: '' }))
      .rejects.toMatchObject({ statusCode: 400, code: 'BYOK_CREDENTIALS_REQUIRED' });
    await expect(deepseekChatStream('sys', 'hi', { provider: 'deepseek', apiKey: '' }))
      .rejects.toMatchObject({ statusCode: 400, code: 'BYOK_CREDENTIALS_REQUIRED' });
    await expect(geminiChat('hi', { apiKey: '' }))
      .rejects.toMatchObject({ statusCode: 400, code: 'BYOK_CREDENTIALS_REQUIRED' });
    await expect(googleEmbedding('hello', ''))
      .rejects.toMatchObject({ statusCode: 400, code: 'BYOK_CREDENTIALS_REQUIRED' });
    await expect(openaiEmbedding('hello', { apiKey: '' }))
      .rejects.toMatchObject({ statusCode: 400, code: 'BYOK_CREDENTIALS_REQUIRED' });
    await expect(claudeChatWithTools('sys', [{ role: 'user', content: 'hi' }], [], { apiKey: '' }))
      .rejects.toMatchObject({ statusCode: 400, code: 'BYOK_CREDENTIALS_REQUIRED' });
  });

  test('deepseekChat NO hace fallback silencioso a Gemini/GOOGLE_API_KEY cuando falla una API Key BYOK inválida (401)', async () => {
    process.env.NODE_ENV = 'production';
    const gemini = require('../services/llm/gemini');
    const geminiSpy = jest.spyOn(gemini, 'geminiChat');

    jest.resetModules();
    const sharedMock = {
      fetchWithRetry: jest.fn(async () => ({
        ok: false,
        status: 401,
        text: async () => '{"error":{"message":"Authentication Fails"}}',
      })),
      fetchStream: jest.fn(),
      toQuotaExceededError: jest.fn(() => null),
    };
    jest.doMock('../services/llm/shared', () => sharedMock);
    const { deepseekChat: isolatedDeepseekChat } = require('../services/llm/deepseek');

    await expect(
      isolatedDeepseekChat('sys', 'hola', { provider: 'deepseek', apiKey: 'sk-fake-user-key' })
    ).rejects.toThrow(/DEEPSEEK API Error \(401\)/);

    // Solo debe haber intentado DeepSeek; jamás debe haber llamado a Gemini / GOOGLE_API_KEY
    expect(sharedMock.fetchWithRetry).toHaveBeenCalledTimes(1);
    expect(sharedMock.fetchWithRetry.mock.calls[0][0]).toContain('deepseek');
    expect(geminiSpy).not.toHaveBeenCalled();
    jest.dontMock('../services/llm/shared');
  });

  test('ReActInferenceTemplate y Neo4jTenantRouter jamás leen DEEPSEEK_API_KEY de process.env y solo admiten render_community o byodb', () => {
    process.env.NODE_ENV = 'production';

    const tpl = new ReActInferenceTemplate();
    const maliciousConfig = {
      inference_model: 'deepseek-chat',
      advanced: {
        storageTier: 'aura_personal',
        inferenceModel: { provider: 'deepseek', model: 'deepseek-chat' },
      },
    };

    // Ningún tier (render_community, byodb ni valores legacy) puede leer DEEPSEEK_API_KEY del entorno
    expect(() =>
      tpl.resolveModelCredentials(maliciousConfig, {}, { storage_tier: 'render_community' })
    ).toThrow(/BYOK/);
    expect(() =>
      tpl.resolveModelCredentials(maliciousConfig, {}, { storage_tier: 'byodb' })
    ).toThrow(/BYOK/);
    expect(() =>
      tpl.resolveModelCredentials(maliciousConfig, {}, { storage_tier: 'aura_personal' })
    ).toThrow(/BYOK/);
    expect(() =>
      tpl.resolveModelCredentials(maliciousConfig, {}, null)
    ).toThrow(/BYOK/);

    // Neo4jTenantRouter normaliza cualquier tier desconocido a byodb y exige credenciales cifradas propias
    const router = new Neo4jTenantRouter({
      crypto: { decrypt: (v) => v },
    });
    expect(() =>
      router.resolveCredentials('Neo4j', maliciousConfig, { storage_tier: 'aura_personal' })
    ).toThrow(/Credenciales BYODB de Neo4j ausentes/);
  });
});
