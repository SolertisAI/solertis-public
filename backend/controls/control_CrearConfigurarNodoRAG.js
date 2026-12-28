'use strict';

/**
 * @file control_CrearConfigurarNodoRAG.js
 * @description Controlador BCE de Fabricación Pura (CU01 — Crear y Configurar Nodo RAG).
 *
 * Orquesta:
 *   1. Chain of Responsibility (`RagCreationGuardChain`: Schema → Wallet → ModelRegistry).
 *   2. Builder + Abstract Factory (`RagNodeBuilder` + `RAGInfrastructureFactory` + `CryptoService`).
 *   3. Persistencia atómica vía `RagCrudService.createRagAggregate` → RPC `atomic_create_rag_aggregate`.
 *   4. Efectos colaterales post-creación: campaña escrow, insignia de creador, encolado de ingesta,
 *      y sanitización de credenciales (`RagSanitizer`).
 *   5. Delegación cohesiva de operaciones de configuración y lectura del ciclo de vida del Nodo RAG.
 */

const { createRagCreationGuardChain } = require('../services/rag/RagCreationGuardChain');
const { RagNodeBuilder } = require('../services/rag/RagNodeBuilder');
const { ragInfrastructureFactory } = require('../services/rag/RAGInfrastructureFactory');
const defaultRagCrudService = require('../services/RagCrudService');
const defaultRagConfigService = require('../services/RagConfigService');
const defaultBadgeService = require('../services/BadgeService');
const defaultCrypto = require('../lib/crypto');
const defaultRegistry = require('../config/modelRegistry');
const { sanitizeRagNode } = require('../services/RagSanitizer');
const defaultLogger = require('../lib/logger');
const { RagConfig } = require('../domain/DomainEntities');
const ragNodeRepository = require('../repositories/RagNodeRepository');
const { ragVisibilityAccessProxy } = require('../proxies/RagVisibilityAccessProxy');

class ControlCrearConfigurarNodoRAG {
  /**
   * @param {object} [deps] - Inyección de dependencias opcional para testing
   */
  constructor(deps = {}) {
    this.guardChain = deps.guardChain || createRagCreationGuardChain(deps);
    this.builder = deps.builder || new RagNodeBuilder(deps);
    this.infrastructureFactory = deps.infrastructureFactory || ragInfrastructureFactory;
    this.ragCrudService = deps.ragCrudService || defaultRagCrudService;
    this.ragConfigService = deps.ragConfigService || defaultRagConfigService;
    this.badgeService = deps.badgeService || defaultBadgeService;
    this.campaignService = deps.campaignService || null;
    this.jobQueueService = deps.jobQueueService || null;
    this.crypto = deps.cryptoService || defaultCrypto;
    this.registry = deps.registry || defaultRegistry;
    this.supabase = deps.supabaseClient || null;
    this.logger = deps.logger || defaultLogger;
  }

  /**
   * Ejecuta el caso de uso CU01 completo: creación y configuración de un Nodo RAG.
   *
   * @param {object} form - Cuerpo HTTP (wizard de 11 pasos o formato legacy)
   * @param {string} creatorId - UUID del creador autenticado
   * @returns {Promise<{ statusCode: number, body: object }>}
   */
  async ejecutarCreacionNodo(form, creatorId) {
    if (!creatorId) {
      const error = new Error('No se pudo determinar el ID del creador desde el token JWT.');
      error.statusCode = 401;
      error.code = 'MISSING_CREATOR_ID';
      throw error;
    }

    // Fase 1: Chain of Responsibility (Schema → Wallet → ModelRegistry)
    const validationContext = { form, creatorId };
    const validation = await this.guardChain.handle(validationContext);
    if (!validation.valid) {
      const body = {
        error: validation.error || 'ValidationError',
        code: validation.code || validation.error || 'ValidationError',
        waitlistRequired: Boolean(validation.waitlistRequired),
        capacity: validation.capacity || undefined,
        message: validation.message,
        errors: validation.errors || [validation.message],
      };
      if (validation.isLegacyFormat) {
        body.mensaje = validation.mensaje || validation.message;
        body.statusCode = validation.status || 400;
        body.timestamp = new Date().toISOString();
        body.path = '/api/rags';
      }
      return {
        statusCode: validation.status || 400,
        body,
      };
    }

    // Fase 2: Builder + Abstract Factory + Strategy (CryptoService)
    const aggregate = this.builder
      .reset()
      .setIdentityAndMetadata(form, creatorId)
      .setModelConfiguration(form)
      .setEncryptedCredentials(form, this.crypto)
      .setToolsAndSkills(form)
      .build();

    // Fase 3: Persistencia atómica (RPC `atomic_create_rag_aggregate`)
    const { ragNode, ragConfig } = await this.ragCrudService.createRagAggregate(
      aggregate,
      creatorId,
      this.supabase ? { supabaseClient: this.supabase } : {}
    );

    // Fase 4: Efectos colaterales post-creación
    if (form.name && form.rewardEnabled && Number(form.campaignPrizePool) > 0) {
      await this.iniciarCampanaSiAplica({
        ragId: ragNode.id,
        startDate: form.campaignStartDate,
        endDate: form.campaignEndDate,
        prizePool: Number(form.campaignPrizePool),
        requestorId: creatorId,
      });
    }

    await this.otorgarInsigniaCreador(creatorId, Boolean(ragNode.parent_rag_id));

    const sanitizedConfig = sanitizeRagNode({ config: ragConfig }, { isOwner: true }).config;

    const staticSources = (aggregate.dataSources || []).filter(
      (s) => s.type === 'static_file'
    );

    if (staticSources.length > 0) {
      const jobId = await this.encolarIngestaSiAplica(ragNode.id, staticSources);
      return {
        statusCode: 202,
        body: {
          message: 'RAG creado. La ingesta de archivos se está procesando en segundo plano.',
          data: {
            rag: ragNode,
            config: sanitizedConfig,
            jobId,
            status: 'INGESTING',
          },
        },
      };
    }

    return {
      statusCode: 201,
      body: {
        message: 'RAG creado exitosamente.',
        data: {
          rag: ragNode,
          config: sanitizedConfig,
        },
      },
    };
  }

  /**
   * Inicia campaña escrow inicial si el creador activó recompensas (soft-fail controlado).
   * @param {object} campaignData
   */
  async iniciarCampanaSiAplica(campaignData) {
    try {
      const campaignSvc = this.campaignService || require('../services/CampaignService');
      await campaignSvc.createCampaign(campaignData);
    } catch (campErr) {
      this.logger.warn(
        { err: campErr, ragId: campaignData.ragId },
        `[control_CrearConfigurarNodoRAG] Advertencia: No se pudo crear la campaña inicial: ${campErr.message}`
      );
    }
  }

  /**
   * Otorga insignia de creador (`FIRST_RAG` o `FIRST_FORK`).
   * @param {string} creatorId
   * @param {boolean} isFork
   */
  async otorgarInsigniaCreador(creatorId, isFork) {
    const badgeType = isFork ? 'FIRST_FORK' : 'FIRST_RAG';
    await this.badgeService.awardBadge(creatorId, badgeType);
  }

  /**
   * Encola la ingesta asíncrona de fuentes estáticas iniciales en `JobQueueService`.
   * @param {string} ragId
   * @param {object[]} staticSources
   * @returns {Promise<string>}
   */
  async encolarIngestaSiAplica(ragId, staticSources) {
    const jqSvc = this.jobQueueService || require('../services/JobQueueService');
    return jqSvc.enqueue('ingest-file', {
      ragId,
      filesToIngest: staticSources.map((s) => ({
        id: s.id || s.source_id,
        name: s.name,
        description: s.description,
        concepts: s.concepts,
        url: s.url,
        content: s.content || null,
      })),
    });
  }

  // ── Operaciones de lectura y configuración del ciclo de vida (CU01) ───────

  async listarDashboard(userId) {
    return this.ragCrudService.getPublicRags(userId);
  }

  async aplicarOverlayPropietarioDashboard(publicRags, userId) {
    return this.ragCrudService.applyOwnerDashboardOverlay(publicRags, userId);
  }

  async obtenerDetalle(ragId, userId) {
    return this.ragCrudService.getRagById(ragId, userId);
  }

  async obtenerForks(ragId, requestingUserId = null) {
    await ragVisibilityAccessProxy.assertCanRead(ragId, requestingUserId, { action: 'list_forks' });
    return ragNodeRepository.findPublicForksByParent(ragId, requestingUserId);
  }

  async obtenerTopCompetitions(limit) {
    return this.ragCrudService.getTopCompetitions(limit);
  }

  async obtenerTopTrending(limit) {
    return this.ragCrudService.getTopTrending(limit);
  }

  async eliminarNodo(ragId, userId) {
    return this.ragCrudService.deleteRag(ragId, userId);
  }

  async actualizarEstado(ragId, userId, status) {
    return this.ragCrudService.updateStatus(ragId, userId, status);
  }

  async actualizarTopK(ragId, userId, topK) {
    return this.ragCrudService.updateTopK(ragId, userId, topK);
  }

  async actualizarVisibilidad(ragId, userId, visibility) {
    return this.ragCrudService.updateVisibility(ragId, userId, visibility);
  }

  async actualizarAcercaDe(ragId, userId, longDescription) {
    return this.ragCrudService.updateAbout(ragId, userId, longDescription);
  }

  async actualizarDescripcionEstructurada(ragId, userId, structuredDescription) {
    return this.ragCrudService.updateStructuredDescription(ragId, userId, structuredDescription);
  }

  async actualizarBenchmarks(ragId, userId, testCases) {
    return this.ragCrudService.updateBenchmarks(ragId, userId, testCases);
  }

  async actualizarModelos(ragId, userId, models) {
    if (models?.embeddingModel?.model) {
      const currentConfig = await RagConfig.findByRagId(ragId, {
        fields: 'advanced, embedding_model',
        supabase: this.supabase || require('../lib/supabase'),
      });

      const currentEmbModel =
        currentConfig?.advanced?.embeddingModel?.model || currentConfig?.embedding_model;
      if (currentEmbModel && currentEmbModel !== models.embeddingModel.model) {
        const currentProvider =
          currentConfig?.advanced?.embeddingModel?.provider ||
          this.registry.findProviderByModel(currentEmbModel);
        const newProvider =
          models.embeddingModel.provider ||
          this.registry.findProviderByModel(models.embeddingModel.model);
        const currentConfigObj = currentProvider
          ? this.registry.getModelConfig(currentProvider, currentEmbModel)
          : null;
        const newConfigObj = newProvider
          ? this.registry.getModelConfig(newProvider, models.embeddingModel.model)
          : null;

        const currentDim =
          currentConfigObj?.defaultDimensions ||
          currentConfig?.advanced?.embeddingModel?.dimensions ||
          null;
        const newDim =
          newConfigObj?.defaultDimensions || models.embeddingModel?.dimensions || null;

        if (currentDim && newDim && currentDim !== newDim) {
          const error = new Error(
            `Incompatibilidad de dimensiones: no se puede cambiar de un modelo de ${currentDim}d (${currentEmbModel}) ` +
              `a uno de ${newDim}d (${models.embeddingModel.model}) sin re-indexar los datos vectoriales existentes.`
          );
          error.statusCode = 400;
          throw error;
        }
      }
    }

    return this.ragConfigService.updateModels(ragId, userId, models);
  }

  async actualizarPricing(ragId, userId, pricingModel, pricePerCall) {
    return this.ragConfigService.updatePricing(ragId, userId, pricingModel, pricePerCall);
  }

  async actualizarRagasMetrics(ragId, userId, ragasMetrics) {
    return this.ragConfigService.updateRagasMetrics(ragId, userId, ragasMetrics);
  }

  async actualizarLicencia(ragId, userId, license) {
    return this.ragConfigService.updateLicense(ragId, userId, license);
  }

  async actualizarConfiguracionAvanzada(ragId, userId, configUpdates) {
    return this.ragConfigService.updateAdvancedConfig(ragId, userId, configUpdates);
  }
}

const control_CrearConfigurarNodoRAG = new ControlCrearConfigurarNodoRAG();

module.exports = {
  ControlCrearConfigurarNodoRAG,
  control_CrearConfigurarNodoRAG,
};
