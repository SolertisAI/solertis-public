'use strict';

/**
 * @file ModelRegistryService.js
 * @description Servicio de dominio para el Model Registry (CU22).
 *
 * Encapsula `config/modelRegistry.js` (`ModelRegistryStore`), valida `capability`,
 * construye el snapshot `{ providers, models, embeddingModels }`, genera el `ETag`
 * determinístico con `hashSha256` y evalúa cabeceras `If-None-Match` para `304 Not Modified`.
 */

const modelRegistryStore = require('../config/modelRegistry');
const { hashSha256 } = require('../lib/crypto');

const VALID_CAPABILITIES = Object.freeze(['chat', 'embedding', 'evaluation']);

class ModelRegistryService {
    /**
     * @param {object} [deps]
     * @param {object} [deps.registryStore] - Boundary `config/modelRegistry.js`
     */
    constructor(deps = {}) {
        this.registryStore = deps.registryStore || modelRegistryStore;
    }

    /**
     * Verifica si una capability es válida.
     * @param {string|null|undefined} capability
     * @returns {boolean}
     */
    isValidCapability(capability) {
        if (!capability) return true;
        return VALID_CAPABILITIES.includes(String(capability));
    }

    /**
     * Valida `capability` lanzando un error HTTP 400 si es inválida.
     * @param {string|null|undefined} capability
     * @returns {string|undefined}
     */
    validarCapability(capability) {
        if (!capability) return undefined;
        if (!this.isValidCapability(capability)) {
            const err = new Error(`capability inválida. Válidas: ${VALID_CAPABILITIES.join(', ')}`);
            err.statusCode = 400;
            throw err;
        }
        return String(capability);
    }

    /**
     * Construye el payload de respuesta del registry.
     * @param {string} [capability]
     * @returns {{ providers: object[], models: Record<string, object[]>, embeddingModels: Record<string, object[]> }}
     */
    buildRegistryPayload(capability) {
        const providers = this.registryStore.getProviderList();
        const models = {};
        const embeddingModels = {};

        const chatModels = this.registryStore.getProvidersWithModels(capability || 'chat');
        const embedModels = this.registryStore.getProvidersWithModels('embedding');

        const filteredProviders = capability
            ? providers.filter((p) =>
                chatModels.some((cm) => cm.value === p.value) ||
                embedModels.some((em) => em.value === p.value)
            )
            : providers;

        for (const p of chatModels) {
            models[p.value] = p.models;
        }

        for (const p of embedModels) {
            embeddingModels[p.value] = p.models;
        }

        return { providers: filteredProviders, models, embeddingModels };
    }

    /**
     * Calcula el `ETag` fuerte usando `hashSha256` sobre la representación JSON del payload.
     *
     * @param {object|string} payloadOrJson
     * @returns {string} ETag entre comillas dobles (`"<32 hex chars>"`)
     */
    computeEtag(payloadOrJson) {
        const json = typeof payloadOrJson === 'string'
            ? payloadOrJson
            : JSON.stringify(payloadOrJson);
        const hash = hashSha256(json).slice(0, 32);
        return `"${hash}"`;
    }

    /**
     * Construye el snapshot completo `{ payload, etag }` para una capability opcional.
     *
     * @param {string} [capability]
     * @returns {{ payload: object, etag: string }}
     */
    buildRegistrySnapshot(capability) {
        const validCap = this.validarCapability(capability);
        const payload = this.buildRegistryPayload(validCap);
        const etag = this.computeEtag(payload);
        return { payload, etag };
    }

    /**
     * Evalúa si la cabecera `If-None-Match` coincide con el `ETag` vigente (RFC 7232).
     * Soporta comparación directa, weak ETags (`W/"..."`), wildcard `*` y listas separadas por coma.
     *
     * @param {string|undefined|null} ifNoneMatchHeader
     * @param {string} currentEtag
     * @returns {boolean}
     */
    matchesEtag(ifNoneMatchHeader, currentEtag) {
        if (!ifNoneMatchHeader || typeof ifNoneMatchHeader !== 'string' || !currentEtag) {
            return false;
        }
        const trimmed = ifNoneMatchHeader.trim();
        if (trimmed === '*') return true;

        const normalize = (tag) => tag.trim().replace(/^W\//i, '');
        const target = normalize(currentEtag);

        return trimmed
            .split(',')
            .map(normalize)
            .some((candidate) => candidate === target);
    }
}

const modelRegistryService = new ModelRegistryService();

module.exports = modelRegistryService;
module.exports.ModelRegistryService = ModelRegistryService;
module.exports.VALID_CAPABILITIES = VALID_CAPABILITIES;
