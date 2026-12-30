'use strict';

/**
 * @file RagCreationGuardChain.js
 * @description Patrón Chain of Responsibility (CU01) para la validación secuencial
 *   previa a la creación de un Nodo RAG:
 *   `SchemaValidationGuard → WalletBalanceGuard → ModelRegistryGuard`.
 *
 * Cada eslabón implementa `setNext(handler)` y `handle(context)`.
 * Si un eslabón detecta un error, detiene la cadena y retorna `{ valid: false, status, errors, message }`.
 */

const defaultValidationService = require('../validationService');
const defaultWalletService = require('../WalletService');
const { verifyByodbEndpointAsync: defaultVerifyByodbEndpointAsync } = require('../Neo4jHelper');
const { ragInfrastructureFactory } = require('./RAGInfrastructureFactory');
const { communityQuotaGuard: defaultCommunityQuotaGuard } = require('./CommunityQuotaAndHardCapGuard');

const LEGACY_REQUIRED_FIELDS = [
  'title',
  'inference_model',
  'embedding_model',
  'neo4j_uri',
  'neo4j_user',
  'privacy_mode',
];

/**
 * Interfaz base / clase abstracta `IValidationHandler`.
 */
class BaseValidationGuard {
  constructor() {
    this._next = null;
  }

  /**
   * Encadena el siguiente eslabón y lo retorna para composición fluida.
   *
   * @param {BaseValidationGuard} handler
   * @returns {BaseValidationGuard}
   */
  setNext(handler) {
    this._next = handler;
    return handler;
  }

  /**
   * Delega al siguiente eslabón o finaliza con `{ valid: true }`.
   *
   * @param {object} context
   * @returns {Promise<object>}
   */
  async _passToNext(context) {
    if (this._next) {
      return this._next.handle(context);
    }
    return { valid: true };
  }

  // eslint-disable-next-line no-unused-vars
  async handle(context) {
    throw new Error('BaseValidationGuard.handle() debe ser implementado por subclases');
  }
}

/**
 * Eslabón 1: Valida esquema del formulario (formato wizard moderno o legacy de tests).
 */
class SchemaValidationGuard extends BaseValidationGuard {
  /**
   * @param {object} [deps]
   * @param {object} [deps.validationService]
   */
  constructor(deps = {}) {
    super();
    this.validationService = deps.validationService || defaultValidationService;
    this.verifyByodbEndpointAsync = deps.verifyByodbEndpointAsync || defaultVerifyByodbEndpointAsync;
  }

  async handle(context) {
    const { form } = context;

    if (!form || typeof form !== 'object') {
      return {
        valid: false,
        status: 400,
        error: 'ValidationError',
        message: 'El cuerpo de la petición es inválido.',
        errors: ['El cuerpo de la petición es inválido.'],
      };
    }

    const storageTier = String(form.storageTier || form.storage_tier || 'byodb').trim().toLowerCase();
    const verifyOpts = {
      ...(context.enforceDns !== undefined ? { enforceDns: context.enforceDns } : {}),
      ...(context.enforcePrivateIpCheck !== undefined ? { enforcePrivateIpCheck: context.enforcePrivateIpCheck } : {}),
      ...(context.ssrfValidator ? { ssrfValidator: context.ssrfValidator } : {}),
    };

    if (form.name) {
      const errors = this.validationService.validateCreateRagForm(form);
      if (errors.length > 0) {
        return {
          valid: false,
          status: 400,
          error: 'ValidationError',
          message: 'Error de validación: ' + errors.join(' '),
          errors,
        };
      }

      if (storageTier !== 'render_community') {
        const dbEngine = String(form.dbEngine || 'Neo4j').trim().toLowerCase();
        try {
          if (dbEngine === 'pinecone' && form.pineconeIndexHost) {
            await this.verifyByodbEndpointAsync(
              { pineconeIndexHost: form.pineconeIndexHost, targetDb: 'byodb' },
              { ...verifyOpts, pineconeIndexHost: form.pineconeIndexHost }
            );
          } else if (dbEngine !== 'pinecone' && form.neo4jUrl) {
            await this.verifyByodbEndpointAsync(
              { uri: form.neo4jUrl, targetDb: 'byodb' },
              verifyOpts
            );
          }
        } catch (err) {
          return {
            valid: false,
            status: 400,
            error: 'ValidationError',
            message: err.message,
            errors: [err.message],
          };
        }
      }

      context.isWizardFormat = true;
    } else {
      const missingFields = LEGACY_REQUIRED_FIELDS.filter(
        (field) => form[field] === undefined || form[field] === null || form[field] === ''
      );
      if (missingFields.length > 0) {
        return {
          valid: false,
          status: 400,
          error: 'ValidationError',
          message: `Campos requeridos faltantes: ${missingFields.join(', ')}`,
          mensaje: `Campos requeridos faltantes: ${missingFields.join(', ')}`,
          errors: [`Campos requeridos faltantes: ${missingFields.join(', ')}`],
          isLegacyFormat: true,
        };
      }

      if (storageTier !== 'render_community') {
        const dbEngine = String(form.db_engine || form.dbEngine || 'Neo4j').trim().toLowerCase();
        try {
          if (form.neo4j_uri && dbEngine !== 'pinecone') {
            this.validationService.validateByodbNeo4jUriSync(form.neo4j_uri, verifyOpts);
            await this.verifyByodbEndpointAsync(
              { uri: form.neo4j_uri, targetDb: 'byodb' },
              verifyOpts
            );
          }
          if (form.pinecone_index_host) {
            this.validationService.validatePineconeHostSync(form.pinecone_index_host, verifyOpts);
            await this.verifyByodbEndpointAsync(
              { pineconeIndexHost: form.pinecone_index_host, targetDb: 'byodb' },
              { ...verifyOpts, pineconeIndexHost: form.pinecone_index_host }
            );
          }
        } catch (err) {
          return {
            valid: false,
            status: 400,
            error: 'ValidationError',
            message: err.message,
            errors: [err.message],
            isLegacyFormat: true,
          };
        }
      }

      context.isWizardFormat = false;
    }

    return this._passToNext(context);
  }
}

/**
 * Eslabón 2: Verifica saldo suficiente en la billetera si se activa campaña con premio.
 */
class WalletBalanceGuard extends BaseValidationGuard {
  /**
   * @param {object} [deps]
   * @param {object} [deps.walletService]
   */
  constructor(deps = {}) {
    super();
    this.walletService = deps.walletService || defaultWalletService;
  }

  async handle(context) {
    const { form, creatorId } = context;
    const requiredPool = Number(form?.campaignPrizePool || 0);

    if (form?.name && form?.rewardEnabled && requiredPool > 0) {
      try {
        const wallet = await this.walletService.getBalance(creatorId);
        if (!wallet || Number(wallet.credits) < requiredPool) {
          return {
            valid: false,
            status: 400,
            error: 'ValidationError',
            message: 'Error de validación: Créditos insuficientes para el pool de la campaña.',
            errors: ['Créditos insuficientes para el pool de la campaña.'],
          };
        }
      } catch (walletErr) {
        return {
          valid: false,
          status: 400,
          error: 'ValidationError',
          message: 'Error de validación: No se pudo verificar el saldo de la wallet.',
          errors: [walletErr.message],
        };
      }
    }

    return this._passToNext(context);
  }
}

/**
 * Eslabón 3: Verifica que los modelos de inferencia y embeddings existan en `ModelRegistry`.
 */
class ModelRegistryGuard extends BaseValidationGuard {
  /**
   * @param {object} [deps]
   * @param {object} [deps.infrastructureFactory]
   */
  constructor(deps = {}) {
    super();
    this.infrastructureFactory = deps.infrastructureFactory || ragInfrastructureFactory;
  }

  async handle(context) {
    const { form } = context;

    const inferenceModel = form?.name
      ? (form.inferenceModel?.model || null)
      : (form?.inference_model || null);

    const embeddingModel = form?.name
      ? (form.embeddingModel?.model || null)
      : (form?.embedding_model || null);

    if (inferenceModel && !this.infrastructureFactory.resolveProvider(inferenceModel)) {
      return {
        valid: false,
        status: 400,
        error: 'ValidationError',
        message: `Modelo de inferencia "${inferenceModel}" no reconocido.`,
        errors: [`Modelo de inferencia "${inferenceModel}" no reconocido.`],
      };
    }

    if (embeddingModel && !this.infrastructureFactory.resolveProvider(embeddingModel)) {
      return {
        valid: false,
        status: 400,
        error: 'ValidationError',
        message: `Modelo de embeddings "${embeddingModel}" no reconocido.`,
        errors: [`Modelo de embeddings "${embeddingModel}" no reconocido.`],
      };
    }

    return this._passToNext(context);
  }
}

/**
 * Eslabón 4: Verifica cuotas por usuario y Freno de Mano Global (Hard Cap 85% + Waitlist)
 * cuando el usuario elige alojar el RAG gratuitamente en `render_community`.
 */
class CommunityCapacityGuard extends BaseValidationGuard {
  constructor(deps = {}) {
    super();
    this.quotaGuard = deps.communityQuotaGuard || defaultCommunityQuotaGuard;
  }

  async handle(context) {
    const { form, creatorId } = context;
    const storageTier = String(form?.storageTier || form?.storage_tier || 'byodb').trim().toLowerCase();

    if (storageTier === 'render_community') {
      const incomingBytes = Array.isArray(form?.staticSources)
        ? form.staticSources.reduce((acc, s) => acc + Buffer.byteLength(String(s?.content || ''), 'utf8'), 0)
        : 0;
      const estimatedChunks = Math.ceil(incomingBytes / 1500);

      const admission = await this.quotaGuard.checkAdmission({
        userId: creatorId,
        incomingBytes,
        incomingNodes: estimatedChunks,
        isNewRag: true,
      });

      if (!admission.allowed) {
        return {
          valid: false,
          status: admission.status || 503,
          error: admission.code || 'COMMUNITY_QUOTA_BLOCKED',
          code: admission.code,
          waitlistRequired: Boolean(admission.waitlistRequired),
          capacity: admission.summary,
          message: admission.message,
          errors: [admission.message],
        };
      }
    }

    return this._passToNext(context);
  }
}

/**
 * Construye la cadena completa de validación de creación de RAG:
 * `SchemaValidationGuard → CommunityCapacityGuard → WalletBalanceGuard → ModelRegistryGuard`.
 *
 * @param {object} [deps]
 * @returns {SchemaValidationGuard}
 */
const createRagCreationGuardChain = (deps = {}) => {
  const schemaGuard = new SchemaValidationGuard(deps);
  const communityGuard = new CommunityCapacityGuard(deps);
  const walletGuard = new WalletBalanceGuard(deps);
  const modelGuard = new ModelRegistryGuard(deps);

  schemaGuard.setNext(communityGuard).setNext(walletGuard).setNext(modelGuard);
  return schemaGuard;
};

module.exports = {
  BaseValidationGuard,
  SchemaValidationGuard,
  CommunityCapacityGuard,
  WalletBalanceGuard,
  ModelRegistryGuard,
  createRagCreationGuardChain,
};
