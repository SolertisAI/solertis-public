'use strict';

/**
 * @file dailyChatLimitAndModels.test.js
 * @description Tests unitarios para:
 *   1. Configuración de `dailyChatLimitPerUser` en Danger Zone (`RagNodeController.updateAdvancedConfig`,
 *      `RagConfigService.updateAdvancedConfig` y `RagSanitizer`).
 *   2. Actualización flexible de modelos (`RagNodeController.updateModels` + `RagConfigService.updateModels`):
 *      modo `Agnostic`, rotación parcial de una sola API Key preservando las previas y validación 400 si falta key.
 */

const RagNodeController = require('../controllers/RagNodeController');
const { sanitizeRagNode } = require('../services/RagSanitizer');

describe('DangerZone — Límite Diario de Chat Web por Usuario y Rotación Flexible de Modelos', () => {
  afterEach(() => {
    jest.restoreAllMocks();
  });

  function createRes() {
    const res = {
      statusCode: 200,
      body: null,
      status(code) {
        this.statusCode = code;
        return this;
      },
      json(payload) {
        this.body = payload;
        return this;
      },
    };
    return res;
  }

  test('RagNodeController.updateAdvancedConfig valida dailyChatLimitPerUser (0 = sin límite, enteros >= 0) y rechaza inválidos', async () => {
    const { control_CrearConfigurarNodoRAG } = require('../controls/control_CrearConfigurarNodoRAG');
    const spy = jest
      .spyOn(control_CrearConfigurarNodoRAG, 'actualizarConfiguracionAvanzada')
      .mockResolvedValue(true);

    // Válido: 0 (sin límite)
    const resOkZero = createRes();
    const nextOkZero = jest.fn();
    await RagNodeController.updateAdvancedConfig(
      { params: { id: 'rag-1' }, user: { id: 'owner-1' }, body: { dailyChatLimitPerUser: 0 } },
      resOkZero,
      nextOkZero
    );
    expect(nextOkZero).not.toHaveBeenCalled();
    expect(resOkZero.statusCode).toBe(200);
    expect(spy).toHaveBeenCalledWith('rag-1', 'owner-1', { dailyChatLimitPerUser: 0 });

    // Válido: 25 consultas/día
    const resOk25 = createRes();
    await RagNodeController.updateAdvancedConfig(
      { params: { id: 'rag-1' }, user: { id: 'owner-1' }, body: { dailyChatLimitPerUser: '25' } },
      resOk25,
      jest.fn()
    );
    expect(resOk25.statusCode).toBe(200);
    expect(spy).toHaveBeenLastCalledWith('rag-1', 'owner-1', { dailyChatLimitPerUser: 25 });

    // Inválidos: negativo, decimal, booleano, vacío/espacios, array, > 100000
    for (const badVal of [-1, 3.5, true, '', '   ', [5], null, 100001, 'abc']) {
      const nextErr = jest.fn();
      await RagNodeController.updateAdvancedConfig(
        { params: { id: 'rag-1' }, user: { id: 'owner-1' }, body: { dailyChatLimitPerUser: badVal } },
        createRes(),
        nextErr
      );
      expect(nextErr).toHaveBeenCalledTimes(1);
      expect(nextErr.mock.calls[0][0].statusCode).toBe(400);
    }
  });

  test('RagNodeController.updateModels permite cambiar a Agnostic y rotar una sola API key sin exigir reingresar todas', async () => {
    const { control_CrearConfigurarNodoRAG } = require('../controls/control_CrearConfigurarNodoRAG');
    const spy = jest.spyOn(control_CrearConfigurarNodoRAG, 'actualizarModelos').mockResolvedValue(true);

    // 1) Cambiar inferencia a Agnostic + mantener ingestion/embedding con apiKey vacía (preservadas en servicio)
    const resAgnostic = createRes();
    const nextAgnostic = jest.fn();
    await RagNodeController.updateModels(
      {
        params: { id: 'rag-1' },
        user: { id: 'owner-1' },
        body: {
          inferenceModel: { provider: 'agnostic', model: 'Agnostic', apiKey: '' },
          ingestionModel: { provider: 'deepseek', model: 'deepseek-chat', apiKey: '' },
          embeddingModel: { provider: 'edge-ai', model: 'Xenova/multilingual-e5-small', apiKey: '' },
        },
      },
      resAgnostic,
      nextAgnostic
    );
    expect(nextAgnostic).not.toHaveBeenCalled();
    expect(resAgnostic.statusCode).toBe(200);
    expect(spy).toHaveBeenCalledTimes(1);

    // 2) Rechaza modelo desconocido no agnóstico
    const nextBadModel = jest.fn();
    await RagNodeController.updateModels(
      {
        params: { id: 'rag-1' },
        user: { id: 'owner-1' },
        body: {
          inferenceModel: { provider: 'deepseek', model: 'non-existent-llm-xyz', apiKey: 'sk-123' },
        },
      },
      createRes(),
      nextBadModel
    );
    expect(nextBadModel).toHaveBeenCalledTimes(1);
    expect(nextBadModel.mock.calls[0][0].statusCode).toBe(400);
  });

  test('RagSanitizer expone dailyChatLimitPerUser sin filtrar secretos y reconoce inference_model Agnostic sin warning', () => {
    const rawRag = {
      id: 'rag-1',
      inference_model: 'Agnostic',
      embedding_model: 'Xenova/multilingual-e5-small',
      config: {
        inference_model: 'Agnostic',
        embedding_model: 'Xenova/multilingual-e5-small',
        neo4j_password_enc: 'v1:secret',
        advanced: {
          pricingModel: 'free',
          dailyChatLimitPerUser: 15,
          inferenceModel: { provider: 'agnostic', model: 'Agnostic', api_key_enc: 'v1:hidden' },
        },
      },
    };

    const publicView = sanitizeRagNode(rawRag, { isOwner: false });
    expect(publicView.config.advanced.dailyChatLimitPerUser).toBe(15);
    expect(publicView.config.neo4j_password_enc).toBeUndefined();
    expect(publicView._inference_modelWarning).toBeUndefined();
    expect(publicView.inference_model).toBe('Agnostic');
  });

  test('RagConfigService.updateModels purga api_key_enc al pasar a Agnostic/edge-ai y exige nueva key si cambia provider', async () => {
    const supabase = require('../lib/supabase');
    const ragNodeRepository = require('../repositories/RagNodeRepository');
    const modelCrypto = require('../lib/modelCrypto');
    const RagConfigService = require('../services/RagConfigService');

    jest.spyOn(ragNodeRepository, 'verifyOwnership').mockResolvedValue(true);

    const oldEncryptedInf = modelCrypto.encryptModelApiKey({
      provider: 'deepseek',
      model: 'deepseek-chat',
      apiKey: 'sk-old-creator-key',
    });
    const oldEncryptedIng = modelCrypto.encryptModelApiKey({
      provider: 'deepseek',
      model: 'deepseek-chat',
      apiKey: 'sk-old-ing-key',
    });
    const oldEncryptedEmb = modelCrypto.encryptModelApiKey({
      provider: 'openai',
      model: 'text-embedding-3-small',
      apiKey: 'sk-old-emb-key',
    });

    let updatedConfigPayload = null;
    let updatedRagNodePayload = null;

    jest.spyOn(supabase, 'from').mockImplementation((table) => {
      if (table === 'rag_configs') {
        return {
          select: () => ({
            eq: () => ({
              maybeSingle: async () => ({
                data: {
                  advanced: {
                    inferenceModel: oldEncryptedInf,
                    ingestionModel: oldEncryptedIng,
                    embeddingModel: oldEncryptedEmb,
                  },
                },
                error: null,
              }),
            }),
          }),
          update: (payload) => {
            updatedConfigPayload = payload;
            return { eq: async () => ({ error: null }) };
          },
        };
      }
      if (table === 'rag_nodes') {
        return {
          update: (payload) => {
            updatedRagNodePayload = payload;
            return { eq: async () => ({ error: null }) };
          },
        };
      }
      throw new Error(`Tabla inesperada: ${table}`);
    });

    // 1) Pasar inference a Agnostic y embedding a edge-ai debe eliminar api_key_enc huérfana y normalizar 'Agnostic'
    await RagConfigService.updateModels('rag-1', 'owner-1', {
      inferenceModel: { provider: 'agnostic', model: 'agnostic', apiKey: '' },
      ingestionModel: { provider: 'deepseek', model: 'deepseek-chat', apiKey: '' },
      embeddingModel: { provider: 'edge-ai', model: 'Xenova/multilingual-e5-small', apiKey: '' },
    });

    expect(updatedConfigPayload.inference_model).toBe('Agnostic');
    expect(updatedRagNodePayload.inference_model).toBe('Agnostic');
    expect(updatedConfigPayload.advanced.inferenceModel.api_key_enc).toBeUndefined();
    expect(updatedConfigPayload.advanced.inferenceModel.apiKey).toBeUndefined();
    expect(updatedConfigPayload.advanced.embeddingModel.api_key_enc).toBeUndefined();
    expect(updatedConfigPayload.advanced.ingestionModel.api_key_enc).toBeDefined();

    // 2) Cambiar provider de ingestion (deepseek -> openai) con apiKey vacía no debe reusar la key de deepseek
    await expect(
      RagConfigService.updateModels('rag-1', 'owner-1', {
        ingestionModel: { provider: 'openai', model: 'gpt-4o-mini', apiKey: '' },
      })
    ).rejects.toThrow('La API Key del modelo de Ingestión es obligatoria.');
  });
});
