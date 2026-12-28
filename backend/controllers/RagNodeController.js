'use strict';

/**
 * @file RagNodeController.js
 * @description Fachada delegadora fina (Fase 3 — desmantelamiento del God Object).
 *
 * Delega:
 *   - CU01 (Creación/Configuración/Ciclo de vida) → `control_CrearConfigurarNodoRAG`
 *   - CU03 (Tools, Skills, Prompts, MCP adjuntos) → `control_ConfigurarCapacidadesRAG`
 *   - CU02 (Fuentes, Ingesta SQL, Edge AI)        → `control_IngestarFuentes`
 *
 * Mantiene intactos los handlers de CU05 (RAGAS evaluate/prune/eval-models/community-benchmarks),
 * `getStats`, `getActiveCampaign`, `getStarStatus` y `toggleStar` hasta Fase 5.
 */

const { control_CrearConfigurarNodoRAG } = require('../controls/control_CrearConfigurarNodoRAG');
const { control_ConfigurarCapacidadesRAG } = require('../controls/control_ConfigurarCapacidadesRAG');
const { control_IngestarFuentes } = require('../controls/control_IngestarFuentes');
const { control_EvaluarRagasPodarGrafo } = require('../controls/control_EvaluarRagasPodarGrafo');
const { control_GestionarComunidadRAG } = require('../controls/control_GestionarComunidadRAG');
const control_GestionarCampanaEscrow = require('../controls/control_GestionarCampanaEscrow');

const BenchmarkService = require('../services/BenchmarkService');
const registry = require('../config/modelRegistry');
const logger = require('../lib/logger');
const { extractOptionalUserId } = require('../lib/securityHelpers');
const catalogReadCacheProxy = require('../proxies/CatalogReadCacheProxy');

const requireUserId = (req, next) => {
  const userId = req.user?.sub || req.user?.id;
  if (!userId) {
    const error = new Error('Usuario no autenticado.');
    error.statusCode = 401;
    next(error);
    return null;
  }
  return userId;
};

// ═════════════════════════════════════════════════════════════════════════════
// CU01 — Creación, Lectura y Configuración de Nodos RAG
// ═════════════════════════════════════════════════════════════════════════════

const getDashboard = async (req, res, next) => {
  try {
    const userId = await extractOptionalUserId(req);
    const publicRags = await catalogReadCacheProxy.getOrFetchRagsDashboard(() =>
      control_CrearConfigurarNodoRAG.listarDashboard(null)
    );
    const rags = userId === null
      ? publicRags
      : await control_CrearConfigurarNodoRAG.aplicarOverlayPropietarioDashboard(publicRags, userId);
    return res.status(200).json({
      message: 'Dashboard de RAGs públicos obtenido exitosamente.',
      count: rags.length,
      data: rags,
    });
  } catch (error) {
    return next(error);
  }
};

const createRag = async (req, res, next) => {
  try {
    const creatorId = req.creator_id || req.user?.id || req.user?.sub;
    const { statusCode, body } = await control_CrearConfigurarNodoRAG.ejecutarCreacionNodo(
      req.body,
      creatorId
    );
    return res.status(statusCode).json(body);
  } catch (error) {
    return next(error);
  }
};

const getRagDetail = async (req, res, next) => {
  try {
    const { id } = req.params;
    const userId = req.user?.sub || req.user?.id || (await extractOptionalUserId(req));
    const rag = userId === null
      ? await catalogReadCacheProxy.getOrFetchRagDetail(id, () => control_CrearConfigurarNodoRAG.obtenerDetalle(id, null))
      : await control_CrearConfigurarNodoRAG.obtenerDetalle(id, userId);

    if (!rag) {
      const error = new Error(`RAG con ID ${id} no encontrado.`);
      error.statusCode = 404;
      return next(error);
    }

    return res.status(200).json({
      message: 'Detalle del RAG obtenido exitosamente.',
      data: rag,
    });
  } catch (error) {
    return next(error);
  }
};

const getForks = async (req, res, next) => {
  try {
    const requestingUserId = await extractOptionalUserId(req);
    const forks = await control_CrearConfigurarNodoRAG.obtenerForks(req.params.id, requestingUserId);
    return res.status(200).json({
      message: 'Forks obtenidos exitosamente.',
      data: forks,
    });
  } catch (error) {
    return next(error);
  }
};

const getTopCompetitions = async (req, res, next) => {
  try {
    const limit = parseInt(req.query.limit, 10) || 4;
    const rags = await catalogReadCacheProxy.getOrFetchTopCompetitions(limit, () =>
      control_CrearConfigurarNodoRAG.obtenerTopCompetitions(limit)
    );
    return res.status(200).json({
      message: 'Top competitions obtenidos exitosamente.',
      count: rags.length,
      data: rags,
    });
  } catch (error) {
    return next(error);
  }
};

const getTopTrending = async (req, res, next) => {
  try {
    const limit = parseInt(req.query.limit, 10) || 4;
    const rags = await catalogReadCacheProxy.getOrFetchTopTrending(limit, () =>
      control_CrearConfigurarNodoRAG.obtenerTopTrending(limit)
    );
    return res.status(200).json({
      message: 'Top trending obtenidos exitosamente.',
      count: rags.length,
      data: rags,
    });
  } catch (error) {
    return next(error);
  }
};

const deleteRag = async (req, res, next) => {
  try {
    const userId = requireUserId(req, next);
    if (!userId) return;
    await control_CrearConfigurarNodoRAG.eliminarNodo(req.params.id, userId);
    return res.status(200).json({ message: 'RAG eliminado exitosamente.' });
  } catch (error) {
    return next(error);
  }
};

const updateStatus = async (req, res, next) => {
  try {
    const userId = requireUserId(req, next);
    if (!userId) return;
    const { status } = req.body;
    if (!status || !['online', 'degraded'].includes(status)) {
      const error = new Error('Estado inválido. Debe ser online o degraded.');
      error.statusCode = 400;
      return next(error);
    }
    await control_CrearConfigurarNodoRAG.actualizarEstado(req.params.id, userId, status);
    return res.status(200).json({ message: 'Estado actualizado exitosamente.', data: { status } });
  } catch (error) {
    return next(error);
  }
};

const updateVisibility = async (req, res, next) => {
  try {
    const userId = requireUserId(req, next);
    if (!userId) return;
    const { visibility } = req.body;
    await control_CrearConfigurarNodoRAG.actualizarVisibilidad(req.params.id, userId, visibility);
    return res.status(200).json({
      message: 'Visibilidad actualizada exitosamente.',
      data: { visibility },
    });
  } catch (error) {
    return next(error);
  }
};

const updateTopK = async (req, res, next) => {
  try {
    const userId = requireUserId(req, next);
    if (!userId) return;
    const { topK } = req.body;
    if (topK === undefined || topK === null || typeof topK !== 'number' || topK < 1) {
      const error = new Error('Parámetro topK inválido. Debe ser un número mayor a 0.');
      error.statusCode = 400;
      return next(error);
    }
    await control_CrearConfigurarNodoRAG.actualizarTopK(req.params.id, userId, topK);
    return res.status(200).json({ message: 'Top-K actualizado exitosamente.', data: { top_k: topK } });
  } catch (error) {
    return next(error);
  }
};

const updateModels = async (req, res, next) => {
  try {
    const userId = requireUserId(req, next);
    if (!userId) return;
    const { id } = req.params;
    const models = req.body;
    if (!models || typeof models !== 'object' || Array.isArray(models)) {
      const error = new Error('El payload de modelos es obligatorio.');
      error.statusCode = 400;
      return next(error);
    }

    const isInferenceAgnostic =
      String(models.inferenceModel?.provider || '').toLowerCase() === 'agnostic' ||
      String(models.inferenceModel?.model || '').toLowerCase() === 'agnostic';

    const modelFields = [
      { key: 'Inferencia', model: isInferenceAgnostic ? null : models.inferenceModel?.model },
      { key: 'Ingestión', model: models.ingestionModel?.model },
      { key: 'Embeddings', model: models.embeddingModel?.model },
    ];
    for (const { key, model } of modelFields) {
      if (model && !registry.findProviderByModel(model)) {
        const error = new Error(`Modelo de ${key} "${model}" no reconocido.`);
        error.statusCode = 400;
        return next(error);
      }
    }

    await control_CrearConfigurarNodoRAG.actualizarModelos(id, userId, models);
    return res.status(200).json({ message: 'Modelos actualizados exitosamente.' });
  } catch (error) {
    return next(error);
  }
};

const updatePricing = async (req, res, next) => {
  try {
    const userId = requireUserId(req, next);
    if (!userId) return;
    const { pricingModel, pricePerCall } = req.body;
    if (pricingModel !== 'free' && pricingModel !== 'paid') {
      const error = new Error('Modelo de precios inválido.');
      error.statusCode = 400;
      return next(error);
    }
    await control_CrearConfigurarNodoRAG.actualizarPricing(
      req.params.id,
      userId,
      pricingModel,
      pricePerCall
    );
    return res.status(200).json({ message: 'Modelo de monetización actualizado exitosamente.' });
  } catch (error) {
    return next(error);
  }
};

const updateRagasMetrics = async (req, res, next) => {
  try {
    const userId = requireUserId(req, next);
    if (!userId) return;
    const { ragasMetrics } = req.body;
    if (!ragasMetrics) {
      const error = new Error('Faltan las métricas RAGAS.');
      error.statusCode = 400;
      return next(error);
    }
    await control_CrearConfigurarNodoRAG.actualizarRagasMetrics(
      req.params.id,
      userId,
      ragasMetrics
    );
    return res.status(200).json({ message: 'Métricas RAGAS actualizadas exitosamente.' });
  } catch (error) {
    return next(error);
  }
};

const updateAbout = async (req, res, next) => {
  try {
    const userId = requireUserId(req, next);
    if (!userId) return;
    await control_CrearConfigurarNodoRAG.actualizarAcercaDe(
      req.params.id,
      userId,
      req.body.longDescription
    );
    return res.status(200).json({ message: 'Descripción actualizada exitosamente.' });
  } catch (error) {
    return next(error);
  }
};

const updateStructuredAbout = async (req, res, next) => {
  try {
    const userId = requireUserId(req, next);
    if (!userId) return;
    await control_CrearConfigurarNodoRAG.actualizarDescripcionEstructurada(
      req.params.id,
      userId,
      req.body.structuredDescription
    );
    return res.status(200).json({ message: 'Descripción estructurada actualizada exitosamente.' });
  } catch (error) {
    return next(error);
  }
};

const updateLicense = async (req, res, next) => {
  try {
    const userId = requireUserId(req, next);
    if (!userId) return;
    const { license } = req.body;
    if (!license) {
      const error = new Error('La licencia es obligatoria.');
      error.statusCode = 400;
      return next(error);
    }
    await control_CrearConfigurarNodoRAG.actualizarLicencia(req.params.id, userId, license);
    return res.status(200).json({ message: 'Licencia actualizada exitosamente.' });
  } catch (error) {
    return next(error);
  }
};

const updateAdvancedConfig = async (req, res, next) => {
  try {
    const userId = requireUserId(req, next);
    if (!userId) return;
    const configUpdates = req.body;
    if (!configUpdates || typeof configUpdates !== 'object' || Array.isArray(configUpdates)) {
      const error = new Error('El payload de configuración debe ser un objeto.');
      error.statusCode = 400;
      return next(error);
    }

    if (configUpdates.dailyChatLimitPerUser !== undefined) {
      const rawLimit = configUpdates.dailyChatLimitPerUser;
      const isBlankString = typeof rawLimit === 'string' && rawLimit.trim() === '';
      const parsed = typeof rawLimit === 'number' ? rawLimit : Number(rawLimit);
      if (
        isBlankString ||
        rawLimit === null ||
        typeof rawLimit === 'boolean' ||
        Array.isArray(rawLimit) ||
        !Number.isInteger(parsed) ||
        parsed < 0 ||
        parsed > 100000
      ) {
        const error = new Error(
          'El límite diario de consultas por usuario debe ser un número entero entre 0 (sin límite) y 100000.'
        );
        error.statusCode = 400;
        return next(error);
      }
      configUpdates.dailyChatLimitPerUser = parsed;
    }

    await control_CrearConfigurarNodoRAG.actualizarConfiguracionAvanzada(
      req.params.id,
      userId,
      configUpdates
    );
    return res.status(200).json({ message: 'Configuración avanzada actualizada exitosamente.' });
  } catch (error) {
    return next(error);
  }
};

const updateBenchmarks = async (req, res, next) => {
  try {
    const userId = requireUserId(req, next);
    if (!userId) return;
    const { testCases } = req.body;
    if (!Array.isArray(testCases)) {
      const error = new Error('testCases debe ser un arreglo.');
      error.statusCode = 400;
      return next(error);
    }
    const result = await control_CrearConfigurarNodoRAG.actualizarBenchmarks(
      req.params.id,
      userId,
      testCases
    );
    return res.status(200).json(result);
  } catch (error) {
    return next(error);
  }
};

// ═════════════════════════════════════════════════════════════════════════════
// CU03 — Capacidades RAG (Tools, Skills, Prompts, MCP Adjuntos)
// ═════════════════════════════════════════════════════════════════════════════

const addTool = async (req, res, next) => {
  try {
    const userId = requireUserId(req, next);
    if (!userId) return;
    const tool = await control_ConfigurarCapacidadesRAG.configurarTool(
      req.params.id,
      userId,
      req.body
    );
    return res.status(201).json({ message: 'Herramienta añadida exitosamente.', data: tool });
  } catch (error) {
    return next(error);
  }
};

const deleteTool = async (req, res, next) => {
  try {
    const userId = requireUserId(req, next);
    if (!userId) return;
    await control_ConfigurarCapacidadesRAG.eliminarTool(req.params.id, req.params.toolId, userId);
    return res.status(200).json({ message: 'Herramienta eliminada exitosamente.' });
  } catch (error) {
    return next(error);
  }
};

const addSkill = async (req, res, next) => {
  try {
    const userId = requireUserId(req, next);
    if (!userId) return;
    const skill = await control_ConfigurarCapacidadesRAG.configurarSkill(
      req.params.id,
      userId,
      req.body
    );
    return res.status(201).json({ message: 'Skill añadido exitosamente.', data: skill });
  } catch (error) {
    return next(error);
  }
};

const deleteSkill = async (req, res, next) => {
  try {
    const userId = requireUserId(req, next);
    if (!userId) return;
    await control_ConfigurarCapacidadesRAG.eliminarSkill(req.params.id, req.params.skillId, userId);
    return res.status(200).json({ message: 'Skill eliminado exitosamente.' });
  } catch (error) {
    return next(error);
  }
};

const addPrompt = async (req, res, next) => {
  try {
    const userId = requireUserId(req, next);
    if (!userId) return;
    const prompts = await control_ConfigurarCapacidadesRAG.gestionarPrompt(
      req.params.id,
      userId,
      'add',
      req.body
    );
    return res.status(201).json({ message: 'Prompt añadido exitosamente.', data: prompts });
  } catch (error) {
    return next(error);
  }
};

const deletePrompt = async (req, res, next) => {
  try {
    const userId = requireUserId(req, next);
    if (!userId) return;
    const promptIdOrIndex = req.params.promptId ?? req.params.index;
    const prompts = await control_ConfigurarCapacidadesRAG.gestionarPrompt(
      req.params.id,
      userId,
      'delete',
      { promptId: promptIdOrIndex }
    );
    return res.status(200).json({ message: 'Prompt eliminado exitosamente.', data: prompts });
  } catch (error) {
    return next(error);
  }
};

const addCommunityMcpTool = async (req, res, next) => {
  try {
    const userId = requireUserId(req, next);
    if (!userId) return;
    const { ragId } = req.params;
    const mcpNodeId = req.body?.mcpNodeId || req.body?.mcp_node_id;
    await control_ConfigurarCapacidadesRAG.vincularMcpComunitario(ragId, userId, mcpNodeId);
    return res.status(201).json({
      message: 'Herramienta MCP agregada al RAG Node exitosamente.',
      data: { ragId, mcpNodeId },
    });
  } catch (error) {
    return next(error);
  }
};

const removeCommunityMcpTool = async (req, res, next) => {
  try {
    const userId = requireUserId(req, next);
    if (!userId) return;
    const { ragId, mcpNodeId } = req.params;
    await control_ConfigurarCapacidadesRAG.desvincularMcpComunitario(ragId, userId, mcpNodeId);
    return res.status(200).json({
      message: 'Herramienta MCP removida del RAG Node exitosamente.',
    });
  } catch (error) {
    return next(error);
  }
};

// ═════════════════════════════════════════════════════════════════════════════
// CU02 — Ingesta de Fuentes (Archivos, SQL y Edge AI)
// ═════════════════════════════════════════════════════════════════════════════

const addSource = async (req, res, next) => {
  try {
    const userId = requireUserId(req, next);
    if (!userId) return;
    const source = await control_IngestarFuentes.registrarYEncolarFuente(
      req.params.id,
      userId,
      req.body
    );

    if (source.type === 'static_file') {
      return res.status(202).json({
        message: 'Fuente de datos añadida. Procesando ingesta en segundo plano.',
        data: source,
      });
    }

    return res.status(201).json({
      message: 'Fuente de datos añadida exitosamente.',
      data: source,
    });
  } catch (error) {
    return next(error);
  }
};

const deleteSource = async (req, res, next) => {
  try {
    const userId = requireUserId(req, next);
    if (!userId) return;
    await control_IngestarFuentes.eliminarFuente(req.params.id, req.params.sourceId, userId);
    return res.status(200).json({ message: 'Fuente de datos eliminada exitosamente.' });
  } catch (error) {
    return next(error);
  }
};

const ingestSqlSource = async (req, res, next) => {
  try {
    const userId = requireUserId(req, next);
    if (!userId) return;
    const { statusCode, body } = await control_IngestarFuentes.iniciarIngestaSql(
      req.params.id,
      userId,
      req.params.sourceId
    );
    return res.status(statusCode).json(body);
  } catch (error) {
    return next(error);
  }
};

const ingestEdgeChunks = async (req, res, next) => {
  try {
    const userId = requireUserId(req, next);
    if (!userId) return;
    const result = await control_IngestarFuentes.ingestarChunksEdge(
      req.params.id,
      userId,
      req.body
    );
    return res.status(200).json({
      message: 'Chunks de Edge AI procesados exitosamente.',
      data: result,
    });
  } catch (error) {
    return next(error);
  }
};

// ═════════════════════════════════════════════════════════════════════════════
// Handlers de Soporte / CU05 (mantenidos intactos hasta Fase 5)
// ═════════════════════════════════════════════════════════════════════════════

const getStarStatus = async (req, res, next) => {
  try {
    const { id } = req.params;
    const userId = requireUserId(req, next);
    if (!userId) return;

    const result = await control_GestionarComunidadRAG.obtenerEstadoEstrella(id, userId);
    return res.status(200).json({ message: 'Estado de estrella obtenido.', data: result });
  } catch (error) {
    return next(error);
  }
};

const toggleStar = async (req, res, next) => {
  try {
    const { id } = req.params;
    const userId = requireUserId(req, next);
    if (!userId) return;

    const result = await control_GestionarComunidadRAG.ejecutarToggleReaccion(
      id,
      id,
      'star',
      userId,
      { clientIp: req.ip }
    );
    return res.status(200).json({
      message: result.starred ? 'Estrella añadida.' : 'Estrella retirada.',
      data: { starred: result.starred, stars: result.stars },
    });
  } catch (error) {
    return next(error);
  }
};

const evaluateRagas = async (req, res, next) => {
  try {
    const { id } = req.params;
    const { evaluationModelId } = req.body || {};
    const userId = requireUserId(req, next);
    if (!userId) return;

    const data = await control_EvaluarRagasPodarGrafo.ejecutarEvaluacionRagas(
      id,
      evaluationModelId,
      userId
    );

    return res.status(202).json({
      message: 'Evaluación RAGAS encolada.',
      data,
    });
  } catch (error) {
    return next(error);
  }
};

const applyPruning = async (req, res, next) => {
  try {
    const { id } = req.params;
    const userId = requireUserId(req, next);
    if (!userId) return;

    const idempotencyKey = req.headers?.['x-idempotency-key'] || req.body?.idempotencyKey || null;
    const expectedVersion = req.body?.expectedVersion ?? req.body?.state_version ?? null;
    const commandId = req.body?.commandId || null;

    const result = await control_EvaluarRagasPodarGrafo.ejecutarPodaGrafo(id, userId, {
      idempotencyKey,
      expectedVersion,
      commandId,
    });
    return res.status(200).json({
      message: 'Poda aplicada exitosamente.',
      data: result,
    });
  } catch (error) {
    return next(error);
  }
};

const undoPrune = async (req, res, next) => {
  try {
    const { id, commandId } = req.params;
    const userId = requireUserId(req, next);
    if (!userId) return;

    const expectedVersion = req.body?.expectedVersion ?? req.body?.state_version ?? null;
    const reason = req.body?.reason || null;

    const result = await control_EvaluarRagasPodarGrafo.deshacerPodaGrafo(id, commandId, userId, {
      expectedVersion,
      reason,
    });
    return res.status(200).json({
      message: 'Poda revertida exitosamente.',
      data: result,
    });
  } catch (error) {
    return next(error);
  }
};

const getPruningHistory = async (req, res, next) => {
  try {
    const { id } = req.params;
    const userId = requireUserId(req, next);
    if (!userId) return;

    const history = await control_EvaluarRagasPodarGrafo.listarHistorialPodas(id, userId, {
      status: req.query?.status || null,
      limit: req.query?.limit ? parseInt(req.query.limit, 10) : 50,
    });
    return res.status(200).json({
      message: 'Historial de podas obtenido exitosamente.',
      data: history,
    });
  } catch (error) {
    return next(error);
  }
};

const getEvaluationModels = async (req, res, next) => {
  try {
    const { id } = req.params;
    const requestingUserId = await extractOptionalUserId(req);
    const models = await control_EvaluarRagasPodarGrafo.listarModelosEvaluacion(id, requestingUserId);
    return res.status(200).json({ data: models || [] });
  } catch (error) {
    return next(error);
  }
};

const addEvaluationModel = async (req, res, next) => {
  try {
    const { id } = req.params;
    const userId = requireUserId(req, next);
    if (!userId) return;
    const { provider, modelName, apiKey } = req.body;

    if (!provider || !registry.isValidProvider(provider)) {
      const error = new Error(
        'Provider inválido. Debe ser: ' + registry.getProviderKeys().join(', ') + '.'
      );
      error.statusCode = 400;
      return next(error);
    }
    if (!modelName) {
      const error = new Error('modelName es obligatorio.');
      error.statusCode = 400;
      return next(error);
    }
    if (!apiKey) {
      const error = new Error('apiKey es obligatoria.');
      error.statusCode = 400;
      return next(error);
    }

    const model = await control_EvaluarRagasPodarGrafo.agregarModeloEvaluacion(id, userId, {
      provider,
      modelName,
      apiKey,
    });
    return res.status(201).json({ data: model });
  } catch (error) {
    return next(error);
  }
};

const deleteEvaluationModel = async (req, res, next) => {
  try {
    const { id, modelId } = req.params;
    const userId = requireUserId(req, next);
    if (!userId) return;

    await control_EvaluarRagasPodarGrafo.eliminarModeloEvaluacion(id, modelId, userId);
    return res.status(200).json({ message: 'Modelo de evaluación eliminado.' });
  } catch (error) {
    return next(error);
  }
};

const getActiveCampaign = async (req, res, next) => {
  try {
    const { id } = req.params;
    const data = await control_GestionarCampanaEscrow.obtenerCampanaActivaPorRag(id);

    logger.info({ ragId: id, campaignId: data?.id || null }, 'getActiveCampaign: campaña leída');
    return res.status(200).json({ data: data || null });
  } catch (error) {
    return next(error);
  }
};

const getEvaluationResults = async (req, res, next) => {
  try {
    const { id } = req.params;
    const requestingUserId = await extractOptionalUserId(req);
    const results = await control_EvaluarRagasPodarGrafo.listarResultadosEvaluacion(id, requestingUserId);
    return res.status(200).json({ data: results || [] });
  } catch (error) {
    return next(error);
  }
};

const getEvalDetail = async (req, res, next) => {
  try {
    const { id, resultId } = req.params;
    const requestingUserId = req.user?.sub || req.user?.id;

    const { statusCode, body } = await control_EvaluarRagasPodarGrafo.obtenerDetalleEvaluacion(
      id,
      resultId,
      requestingUserId
    );
    return res.status(statusCode).json(body);
  } catch (error) {
    return next(error);
  }
};

const searchCommunityBenchmarks = async (req, res, next) => {
  try {
    const query = req.query.q || '';
    const excludeId = req.query.excludeId || null;
    const results = await BenchmarkService.search(query, 'rag', excludeId);
    return res.status(200).json({ data: results });
  } catch (error) {
    return next(error);
  }
};

const addCommunityBenchmark = async (req, res, next) => {
  try {
    const userId = requireUserId(req, next);
    if (!userId) return;
    const { sourceRagId } = req.body;
    if (!sourceRagId) {
      const error = new Error('sourceRagId es requerido.');
      error.statusCode = 400;
      return next(error);
    }
    const result = await BenchmarkService.importCommunity(req.params.id, userId, sourceRagId);
    return res.status(200).json(result);
  } catch (error) {
    return next(error);
  }
};

const deleteCommunityBenchmark = async (req, res, next) => {
  try {
    const userId = requireUserId(req, next);
    if (!userId) return;
    const result = await BenchmarkService.removeCommunity(
      req.params.id,
      userId,
      req.params.refId
    );
    return res.status(200).json(result);
  } catch (error) {
    return next(error);
  }
};

module.exports = {
  getDashboard,
  createRag,
  getRagDetail,
  getForks,
  deleteRag,
  updateStatus,
  updateTopK,
  updateModels,
  updatePricing,
  evaluateRagas,
  updateRagasMetrics,
  updateVisibility,
  addSource,
  deleteSource,
  ingestSqlSource,
  ingestEdgeChunks,
  addTool,
  deleteTool,
  addPrompt,
  deletePrompt,
  updateAbout,
  updateStructuredAbout,
  getStarStatus,
  toggleStar,
  addSkill,
  deleteSkill,
  applyPruning,
  undoPrune,
  getPruningHistory,
  getTopCompetitions,
  getTopTrending,
  updateLicense,
  updateAdvancedConfig,
  getEvaluationModels,
  addEvaluationModel,
  deleteEvaluationModel,
  getEvaluationResults,
  getActiveCampaign,
  getEvalDetail,
  updateBenchmarks,
  searchCommunityBenchmarks,
  addCommunityBenchmark,
  deleteCommunityBenchmark,
  addCommunityMcpTool,
  removeCommunityMcpTool,
};
