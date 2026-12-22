'use strict';

/**
 * @file RagNodeBuilder.js
 * @description Patrón Builder (CU01) para ensamblar paso a paso el agregado RAG
 *   validado (`ragNode`, `ragConfig`, `tools`, `skills`, `dataSources`, `mcpTools`,
 *   `evalModels`, `contributorQuestions`) listo para `atomic_create_rag_aggregate(...)`.
 */

const defaultCrypto = require('../../lib/crypto');
const defaultModelCrypto = require('../../lib/modelCrypto');
const defaultRegistry = require('../../config/modelRegistry');
const BenchmarkMapper = require('../../domain/BenchmarkMapper');
const { ragInfrastructureFactory } = require('./RAGInfrastructureFactory');
const { encryptedToolHeadersDecorator } = require('./EncryptedToolHeadersDecorator');

const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

class RagNodeBuilder {
  /**
   * @param {object} [deps]
   * @param {object} [deps.infrastructureFactory]
   * @param {object} [deps.headersDecorator]
   * @param {object} [deps.cryptoService]
   * @param {object} [deps.modelCrypto]
   * @param {object} [deps.registry]
   */
  constructor(deps = {}) {
    this.infrastructureFactory = deps.infrastructureFactory || ragInfrastructureFactory;
    this.headersDecorator = deps.headersDecorator || encryptedToolHeadersDecorator;
    this.crypto = deps.cryptoService || defaultCrypto;
    this.modelCrypto = deps.modelCrypto || defaultModelCrypto;
    this.registry = deps.registry || defaultRegistry;
    this.reset();
  }

  /**
   * Reinicia el borrador interno del builder.
   * @returns {RagNodeBuilder}
   */
  reset() {
    this._ragNode = {};
    this._ragConfig = {};
    this._tools = [];
    this._skills = [];
    this._dataSources = [];
    this._mcpTools = [];
    this._evalModels = [];
    this._contributorQuestions = [];
    this._isWizard = false;
    return this;
  }

  /**
   * Paso 1: Identidad, metadatos y parámetros de dominio del nodo RAG.
   *
   * @param {object} form
   * @param {string} creatorId
   * @returns {RagNodeBuilder}
   */
  setIdentityAndMetadata(form, creatorId) {
    this._isWizard = Boolean(form && form.name);

    if (this._isWizard) {
      const infraMeta = this.infrastructureFactory.resolveInfrastructureMetadata(form);
      const rawTier = String(form.storageTier || form.storage_tier || 'byodb').trim().toLowerCase();
      // Seguridad: 'aura_personal' está reservada para aprovisionamiento interno/oficial (`allowPersonalTier`)
      const storageTier =
        rawTier === 'render_community'
          ? 'render_community'
          : rawTier === 'aura_personal' && form._allowPersonalTier === true
          ? 'aura_personal'
          : 'byodb';

      const estimatedBytes = Array.isArray(form.staticSources)
        ? form.staticSources.reduce((acc, s) => acc + Buffer.byteLength(String(s?.content || ''), 'utf8'), 0)
        : 0;

      this._ragNode = {
        creator_id: creatorId,
        parent_rag_id: form.parentRagId || null,
        slug: form.slug || null,
        title: form.name,
        short_description: form.shortDescription || null,
        long_description: null,
        structured_description: form.structuredDescription || null,
        limitations: form.structuredDescription?.limitations || [],
        category: form.category || 'General',
        tags: Array.isArray(form.tags) ? form.tags : [],
        visibility: form.visibility || 'public',
        db_engine: form.dbEngine || 'Neo4j',
        storage_tier: storageTier,
        license: form.license || 'MIT',
        pricing_model: storageTier === 'render_community' ? 'free' : (form.pricingModel || 'free'),
        price_per_call: storageTier === 'render_community' ? 0 : (Number(form.pricePerCall) || 0),
        size_bytes: estimatedBytes,
        node_count: 0,
        dimensions: infraMeta.embedding_dimension,
        top_k: form.topK || 5,
        status: 'online',
        prompts: Array.isArray(form.prompts) ? form.prompts : [],
        is_competition: !!(form.rewardEnabled && Number(form.campaignPrizePool) > 0),
        competition_prize: form.campaignPrizePool || null,
      };
    } else {
      const infraMeta = this.infrastructureFactory.resolveInfrastructureMetadata(form);
      this._ragNode = {
        creator_id: creatorId,
        parent_rag_id: form.parent_rag_id || null,
        slug: form.slug || null,
        title: form.title,
        short_description: form.short_description || null,
        long_description: form.long_description || null,
        structured_description: form.structured_description || null,
        limitations: form.limitations || [],
        category: form.category || form.domain || 'General',
        tags: form.tags || [],
        visibility: form.visibility || 'public',
        db_engine: form.db_engine || 'Neo4j',
        storage_tier: form.storage_tier || 'byodb',
        license: form.license || 'MIT',
        pricing_model: form.pricing_model || 'free',
        price_per_call: Number(form.price_per_call) || 0,
        size_bytes: Number(form.size_bytes) || 0,
        node_count: Number(form.node_count) || 0,
        dimensions: form.dimensions || infraMeta.embedding_dimension,
        top_k: form.top_k || 5,
        status: form.status || 'online',
        prompts: form.prompts || [],
        is_competition: form.is_competition || false,
        competition_prize: form.competition_prize || null,
      };
    }

    return this;
  }

  /**
   * Paso 2: Configuración de modelos, benchmarks y metadatos de embeddings.
   *
   * @param {object} form
   * @returns {RagNodeBuilder}
   */
  setModelConfiguration(form) {
    const infraMeta = this.infrastructureFactory.resolveInfrastructureMetadata(form);

    if (this._isWizard) {
      let benchmarkDomain = null;
      if (form.benchmarks && form.benchmarks.length > 0) {
        try {
          benchmarkDomain = BenchmarkMapper.toDomain(form.benchmarks).toJSON();
        } catch (err) {
          const validationErr = new Error(`Error de validación en benchmark: ${err.message}`);
          validationErr.statusCode = 400;
          throw validationErr;
        }
      }

      this._ragConfig = {
        ...this._ragConfig,
        inference_model:
          form.inferenceModel?.model ||
          this.registry.getDefaultModel('gemini') ||
          'gemini-2.5-pro',
        embedding_model: form.embeddingModel?.model || 'text-embedding-3-large',
        embedding_dimension: infraMeta.embedding_dimension,
        embedding_model_version: infraMeta.embedding_model_version,
        mid_mapping: infraMeta.mid_mapping,
        encryption_key_version: infraMeta.encryption_key_version,
        benchmarks: benchmarkDomain,
        privacy_mode: form.privacyMode || form.privacy_mode || 'NONE',
      };
    } else {
      this._ragConfig = {
        ...this._ragConfig,
        inference_model: form.inference_model,
        embedding_model: form.embedding_model,
        embedding_dimension: infraMeta.embedding_dimension,
        embedding_model_version: infraMeta.embedding_model_version,
        mid_mapping: infraMeta.mid_mapping,
        encryption_key_version: infraMeta.encryption_key_version,
        benchmarks: form.benchmarks || null,
        privacy_mode: form.privacy_mode || 'NONE',
      };
    }

    // Mantener sincronizados los campos denormalizados en rag_nodes
    this._ragNode.inference_model = this._ragConfig.inference_model;
    this._ragNode.embedding_model = this._ragConfig.embedding_model;
    return this;
  }

  /**
   * Paso 3: Cifrado de credenciales (modelos LLM + motor vectorial Neo4j/Pinecone).
   *
   * @param {object} form
   * @param {object} [cryptoSvc]
   * @returns {RagNodeBuilder}
   */
  setEncryptedCredentials(form, cryptoSvc = this.crypto) {
    const dbEngine = this._ragNode.db_engine || form.dbEngine || form.db_engine || 'Neo4j';
    const connector = this.infrastructureFactory.getVectorConnector(dbEngine);
    const connectionConfig = connector.prepareConnectionConfig(form, cryptoSvc);

    let advanced = form.advanced || null;
    if (this._isWizard) {
      advanced = {
        storageTier: this._ragNode.storage_tier || 'byodb',
        curationMode: form.curationMode || 'standard',
        pricingModel: this._ragNode.pricing_model || form.pricingModel || 'free',
        pricePerCall: this._ragNode.price_per_call ?? (form.pricePerCall || form.pricePer1kTokens || 0),
        license: form.license || 'MIT',
        ragasEnabledMetrics: form.ragasMetrics,
        cypherRetrievalEnabled: form.cypherRetrievalEnabled,
        cypherInstructions: form.cypherInstructions,
        inferenceModel: this.modelCrypto.encryptModelApiKey(form.inferenceModel),
        embeddingModel: this.modelCrypto.encryptModelApiKey(form.embeddingModel),
        ingestionModel: this.modelCrypto.encryptModelApiKey(form.ingestionModel),
        judgeModel: form.judgeModel
          ? {
              provider: form.judgeModel.provider,
              modelName: form.judgeModel.modelName,
              api_key_enc: form.judgeModel.apiKey ? cryptoSvc.encrypt(form.judgeModel.apiKey) : '',
            }
          : null,
      };
    }

    this._ragConfig = {
      ...this._ragConfig,
      ...connectionConfig,
      advanced,
    };

    return this;
  }

  /**
   * Paso 4: Herramientas (cifrando headers en `headers_enc`), habilidades,
   * fuentes de datos, vinculaciones MCP comunitarias, modelos de evaluación y preguntas RLHF.
   *
   * @param {object} form
   * @returns {RagNodeBuilder}
   */
  setToolsAndSkills(form) {
    // Tools con cifrado de headers en headers_enc (DT2)
    if (Array.isArray(form.tools) && form.tools.length > 0) {
      this._tools = form.tools
        .filter((t) => t && (t.name || t.mcpUrl || t.mcp_url))
        .map((t) => {
          const headersEnc = t.headers_enc || this.headersDecorator.prepareSecureHeaders(t.headers);
          return {
            name: t.name || 'Sin Nombre',
            description: t.description || '',
            mcp_url: (t.mcpUrl || t.mcp_url || '').trim(),
            headers: null, // No persistir secretos en texto plano
            headers_enc: headersEnc,
            status: t.status || 'PROMOTED',
          };
        });
    }

    // Skills
    if (Array.isArray(form.skills) && form.skills.length > 0) {
      this._skills = form.skills
        .filter((s) => s && s.name && s.content)
        .map((s) => ({
          name: s.name,
          description: s.description || '',
          content: s.content,
        }));
    }

    // Community MCP Tools
    const rawMcpIds = Array.isArray(form.communityMcpIds) ? form.communityMcpIds : [];
    this._mcpTools = rawMcpIds
      .filter((id) => typeof id === 'string' && UUID_REGEX.test(id.trim()))
      .map((id) => ({
        mcp_node_id: id.trim(),
        is_active: true,
      }));

    // Data Sources
    if (this._isWizard) {
      this._dataSources = [
        ...(form.staticSources || []).map((s) => ({
          source_id: s.sourceId || s.source_id || '',
          name: s.name || 'Sin Nombre',
          description: s.description || '',
          concepts: s.concepts || '',
          url: s.fileName || s.url || '',
          content: s.content || null,
          type: 'static_file',
          status: 'pending',
        })),
        ...(form.sqlSources || []).map((s) => ({
          source_id: s.id || s.source_id || '',
          name: s.name || 'Sin Nombre',
          description: s.description || '',
          concepts: s.concepts || '',
          url: s.url || `${s.host}:${s.port}/${s.database}`,
          type: 'sql',
          status: 'pending',
        })),
      ];
    } else if (Array.isArray(form.dataSources)) {
      this._dataSources = form.dataSources.map((s) => ({
        source_id: s.source_id || '',
        name: s.name || 'Sin Nombre',
        description: s.description || '',
        concepts: s.concepts || '',
        url: s.url || '',
        content: s.content || null,
        type: s.type || 'static_file',
        refresh_rate: s.refresh_rate || null,
        jinja_template: s.jinja_template || null,
        status: s.status || 'pending',
      }));
    }

    // Evaluation Models
    if (Array.isArray(form.evaluationModels) && form.evaluationModels.length > 0) {
      this._evalModels = form.evaluationModels
        .filter((m) => m && m.provider && (m.modelName || m.model_name) && (m.apiKey || m.api_key_enc))
        .map((m) => ({
          resource_type: 'rag',
          provider: m.provider,
          model_name: m.modelName || m.model_name,
          api_key_enc: m.api_key_enc || this.crypto.encrypt(m.apiKey),
        }));
    }

    // Contributor Questions (RLHF)
    if (Array.isArray(form.contributorQuestions) && form.contributorQuestions.length > 0) {
      this._contributorQuestions = form.contributorQuestions;
    }

    return this;
  }

  /**
   * Construye y retorna el agregado completo inmutable listo para persistencia atómica.
   *
   * @returns {{
   *   ragNode: object,
   *   ragConfig: object,
   *   tools: object[],
   *   skills: object[],
   *   dataSources: object[],
   *   mcpTools: object[],
   *   evalModels: object[],
   *   contributorQuestions: object[],
   *   ragData: object,
   *   configData: object
   * }}
   */
  build() {
    const ragNode = { ...this._ragNode };
    const ragConfig = { ...this._ragConfig };
    const tools = [...this._tools];
    const skills = [...this._skills];
    const dataSources = [...this._dataSources];
    const mcpTools = [...this._mcpTools];
    const evalModels = [...this._evalModels];
    const contributorQuestions = [...this._contributorQuestions];

    // Compatibilidad con callers que esperan { ragData, configData }
    const ragData = {
      ...ragNode,
      tools,
      skills,
      dataSources,
      communityMcpIds: mcpTools.map((m) => m.mcp_node_id),
      evaluationModels: evalModels,
      contributorQuestions,
    };

    return {
      ragNode,
      ragConfig,
      tools,
      skills,
      dataSources,
      mcpTools,
      evalModels,
      contributorQuestions,
      ragData,
      configData: ragConfig,
    };
  }
}

module.exports = {
  RagNodeBuilder,
};
