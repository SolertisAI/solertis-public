'use strict';

/**
 * @file RAGInfrastructureFactory.js
 * @description Abstract Factory / Factory Method (CU01) para la infraestructura
 *   multi-proveedor y multi-motor vectorial de un Nodo RAG.
 *
 * Responsabilidades:
 *   - Resolver conectores de configuración de almacenamiento vectorial
 *     (`Neo4jVectorConnector`, `PineconeVectorConnector`) y delegar instanciación
 *     de adaptadores en `VectorStoreFactory`.
 *   - Resolver proveedor de modelos en `config/modelRegistry`.
 *   - Derivar metadatos aditivos de `rag_configs`:
 *     `embedding_dimension`, `embedding_model_version`, `mid_mapping`, `encryption_key_version`.
 */

const { VectorStoreFactory } = require('../VectorStoreFactory');
const defaultRegistry = require('../../config/modelRegistry');
const defaultCrypto = require('../../lib/crypto');

/**
 * Conector de preparación de credenciales para Neo4j AuraDB / Bolt.
 */
class Neo4jVectorConnector {
  constructor() {
    this.engine = 'Neo4j';
  }

  /**
   * Prepara y cifra las credenciales de conexión Neo4j para `rag_configs`.
   *
   * @param {object} rawConfig - Formulario wizard o payload legacy
   * @param {object} [cryptoSvc] - Servicio de cifrado AES-256-GCM
   * @returns {object}
   */
  prepareConnectionConfig(rawConfig, cryptoSvc = defaultCrypto) {
    const storageTier = String(rawConfig.storageTier || rawConfig.storage_tier || 'byodb').trim().toLowerCase();
    if (storageTier === 'render_community' || storageTier === 'aura_personal') {
      // Seguridad: las capas gestionadas por Solertis resuelven credenciales en servidor (Neo4jTenantRouter)
      return {
        neo4j_uri: null,
        neo4j_user: null,
        neo4j_password_enc: null,
        neo4j_database: null,
        pinecone_api_key_enc: null,
        pinecone_index_host: null,
      };
    }

    const uri = rawConfig.neo4jUrl || rawConfig.neo4j_uri || null;
    const user = rawConfig.neo4jUser || rawConfig.neo4j_user || null;
    const database = rawConfig.neo4jDatabase || rawConfig.neo4j_database || null;

    let passwordEnc = rawConfig.neo4j_password_enc || null;
    const plainPassword = rawConfig.neo4jPassword || rawConfig.neo4j_password;
    if (!passwordEnc && plainPassword) {
      passwordEnc = cryptoSvc.encrypt(plainPassword);
    }

    return {
      neo4j_uri: uri,
      neo4j_user: user,
      neo4j_password_enc: passwordEnc,
      neo4j_database: database,
      pinecone_api_key_enc: null,
      pinecone_index_host: null,
    };
  }
}

/**
 * Conector de preparación de credenciales para Pinecone Cloud.
 */
class PineconeVectorConnector {
  constructor() {
    this.engine = 'Pinecone';
  }

  /**
   * Prepara y cifra las credenciales de conexión Pinecone para `rag_configs`.
   *
   * @param {object} rawConfig
   * @param {object} [cryptoSvc]
   * @returns {object}
   */
  prepareConnectionConfig(rawConfig, cryptoSvc = defaultCrypto) {
    const indexHost = rawConfig.pineconeIndexHost || rawConfig.pinecone_index_host || null;

    let apiKeyEnc = rawConfig.pinecone_api_key_enc || null;
    const plainKey = rawConfig.pineconeApiKey || rawConfig.pinecone_api_key;
    if (!apiKeyEnc && plainKey) {
      apiKeyEnc = cryptoSvc.encrypt(plainKey);
    }

    return {
      neo4j_uri: null,
      neo4j_user: null,
      neo4j_password_enc: null,
      neo4j_database: null,
      pinecone_api_key_enc: apiKeyEnc,
      pinecone_index_host: indexHost,
    };
  }
}

/**
 * Convierte la versión de clave de cifrado (e.g. "v1", "v2", 1) en entero SMALLINT
 * compatible con `rag_configs.encryption_key_version`.
 *
 * @param {string|number} rawVersion
 * @returns {number}
 */
const parseNumericKeyVersion = (rawVersion) => {
  if (typeof rawVersion === 'number' && Number.isInteger(rawVersion) && rawVersion > 0) {
    return rawVersion;
  }
  const match = String(rawVersion || 'v1').match(/(\d+)/);
  return match ? Number(match[1]) : 1;
};

class RAGInfrastructureFactory {
  /**
   * @param {object} [deps]
   * @param {object} [deps.registry]
   * @param {object} [deps.vectorStoreFactory]
   * @param {object} [deps.cryptoService]
   */
  constructor(deps = {}) {
    this.registry = deps.registry || defaultRegistry;
    this.vectorStoreFactory = deps.vectorStoreFactory || VectorStoreFactory;
    this.crypto = deps.cryptoService || defaultCrypto;
  }

  /**
   * Retorna el conector de preparación de credenciales para el motor vectorial.
   *
   * @param {string} dbEngine - 'Neo4j' | 'Pinecone' (case-insensitive)
   * @returns {Neo4jVectorConnector|PineconeVectorConnector}
   */
  getVectorConnector(dbEngine = 'Neo4j') {
    const normalized = String(dbEngine || 'Neo4j').trim().toLowerCase();
    if (normalized === 'pinecone') {
      return new PineconeVectorConnector();
    }
    if (normalized === 'neo4j') {
      return new Neo4jVectorConnector();
    }
    const err = new Error(`Motor vectorial no soportado: ${dbEngine}`);
    err.statusCode = 400;
    throw err;
  }

  /**
   * Instancia el adaptador operativo IVectorStore mediante `VectorStoreFactory.create`.
   *
   * @param {string} dbEngine
   * @param {object} [config]
   * @param {object} [deps]
   */
  createVectorStore(dbEngine, config = {}, deps = {}) {
    return this.vectorStoreFactory.create(dbEngine, config, deps);
  }

  /**
   * Resuelve el proveedor de un modelo contra el catálogo central `modelRegistry`.
   *
   * @param {string} modelId
   * @returns {string|null}
   */
  resolveProvider(modelId) {
    if (!modelId) return null;
    return this.registry.findProviderByModel(modelId);
  }

  /**
   * Resuelve metadatos aditivos de infraestructura para `rag_configs`:
   * `embedding_dimension`, `embedding_model_version`, `mid_mapping` y `encryption_key_version`.
   *
   * @param {object} form
   * @returns {{ embedding_dimension: number, embedding_model_version: string, mid_mapping: object, encryption_key_version: number }}
   */
  resolveInfrastructureMetadata(form = {}) {
    const embeddingModelName =
      form.embeddingModel?.model ||
      form.embedding_model ||
      'text-embedding-3-large';

    let dimension = Number(form.embeddingModel?.dimensions || form.embedding_dimension || form.dimensions);
    if (!Number.isInteger(dimension) || dimension <= 0) {
      const regDims = typeof this.registry.getModelDimensions === 'function'
        ? this.registry.getModelDimensions(embeddingModelName)
        : null;
      if (Number.isInteger(regDims) && regDims > 0) {
        dimension = regDims;
      } else {
        // Inferencia de dimensión según modelo conocido (alineado con Edge AI / AuraDB 768 / OpenAI 1536/3072)
        const lower = String(embeddingModelName).toLowerCase();
        if (lower.includes('e5-small') || lower.includes('bge-small') || lower.includes('minilm')) {
          dimension = 384;
        } else if (lower.includes('nomic') || lower.includes('gemini') || lower.includes('text-embedding-004')) {
          dimension = 768;
        } else if (lower.includes('3-large')) {
          dimension = 3072;
        } else {
          dimension = 1536;
        }
      }
    }

    const keyVersionRaw = typeof this.crypto.getCurrentKeyVersion === 'function'
      ? this.crypto.getCurrentKeyVersion()
      : 'v1';

    return {
      embedding_dimension: dimension,
      embedding_model_version: String(form.embeddingModel?.version || embeddingModelName),
      mid_mapping: (form.mid_mapping && typeof form.mid_mapping === 'object') ? form.mid_mapping : {},
      encryption_key_version: parseNumericKeyVersion(keyVersionRaw),
    };
  }
}

const ragInfrastructureFactory = new RAGInfrastructureFactory();

module.exports = {
  RAGInfrastructureFactory,
  Neo4jVectorConnector,
  PineconeVectorConnector,
  ragInfrastructureFactory,
  parseNumericKeyVersion,
};
