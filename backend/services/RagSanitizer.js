'use strict';

/**
 * @file RagSanitizer.js
 * @description Funciones puras de sanitización de nodos RAG.
 *
 * Elimina credenciales sensibles (API Keys, contraseñas cifradas de Neo4j/Pinecone)
 * de los objetos RAG antes de enviarlos al cliente (GDPR / principio de mínimo privilegio).
 *
 * Fase "Modo Invitado": limpieza recursiva `stripSensitiveKeysDeep` (en paridad con
 * `KeyRotationWorker`) y modo `sanitizeRagNode(rag, { isOwner })` con whitelist mínima
 * de solo-lectura para `config.advanced` cuando el solicitante no es el creador.
 *
 * Extraído de NodeManagerService.js (Fase 5 — SRP).
 */

const registry = require('../config/modelRegistry');

/**
 * Patrón de claves sensibles a cualquier profundidad del objeto.
 * En paridad con `KeyRotationWorker.js`:
 *   - `apiKey`, `api_key`, `api-key` (case-insensitive)
 *   - `password`
 *   - `secret`
 *   - cualquier sufijo `_enc` (api_key_enc, headers_enc, neo4j_password_enc, ...)
 */
const SENSITIVE_KEY_PATTERN = /api[_-]?key|password|secret|_enc$/i;

/**
 * Elimina recursivamente cualquier clave sensible de un valor (objeto/array/primitivo).
 * Devuelve un nuevo valor (no muta el original) para evitar efectos colaterales.
 *
 * @param {*} value
 * @returns {*}
 */
const stripSensitiveKeysDeep = (value) => {
    if (Array.isArray(value)) {
        return value.map((item) => stripSensitiveKeysDeep(item));
    }
    if (value && typeof value === 'object') {
        const out = {};
        for (const [key, val] of Object.entries(value)) {
            if (SENSITIVE_KEY_PATTERN.test(key)) continue;
            out[key] = stripSensitiveKeysDeep(val);
        }
        return out;
    }
    return value;
};

/**
 * Whitelist mínima estricta de solo-lectura para `config.advanced` de no-owners.
 * Solo se exponen campos de fachada pública; jamás secretos, `cypherInstructions`,
 * `storageTier` ni subclaves arbitrarias.
 *
 * @param {object} advanced
 * @returns {object}
 */
const projectAdvancedPublicWhitelist = (advanced) => {
    if (!advanced || typeof advanced !== 'object') return {};
    const whitelisted = {};
    if (advanced.pricingModel !== undefined) whitelisted.pricingModel = advanced.pricingModel;
    if (advanced.pricePerCall !== undefined) whitelisted.pricePerCall = advanced.pricePerCall;
    if (advanced.license !== undefined) whitelisted.license = advanced.license;
    if (advanced.isAgnostic !== undefined) whitelisted.isAgnostic = advanced.isAgnostic;
    if (advanced.dailyChatLimitPerUser !== undefined) {
        whitelisted.dailyChatLimitPerUser = advanced.dailyChatLimitPerUser;
    }
    if (advanced.ingestionModel && typeof advanced.ingestionModel === 'object') {
        whitelisted.ingestionModel = {
            provider: advanced.ingestionModel.provider,
            model: advanced.ingestionModel.model,
        };
    }
    return whitelisted;
};

/**
 * Sanitiza los datos de configuración de un RAG Node para evitar exponer credenciales
 * como API Keys o contraseñas a consultas públicas del marketplace o detalles.
 *
 * @param {object|null} rag - Objeto RAG recuperado de Supabase.
 * @param {{ isOwner?: boolean }} [opts] - `isOwner === true` conserva la vista completa
 *   del creador; en caso contrario proyecta la whitelist mínima de solo-lectura.
 * @returns {object|null} Objeto RAG sanitizado (shallow-copy segura).
 */
const sanitizeRagNode = (rag, { isOwner = false } = {}) => {
    if (!rag) return null;
    const sanitized = { ...rag };

    if (sanitized.config) {
        // Supabase joins retornan arrays — extraer el primer elemento
        sanitized.config = Array.isArray(sanitized.config)
            ? (sanitized.config[0] || {})
            : { ...sanitized.config };

        // Vistas de no-owner: whitelist mínima de `config.advanced` y ocultar metadatos internos.
        if (!isOwner) {
            sanitized.config.advanced = projectAdvancedPublicWhitelist(sanitized.config.advanced);
            delete sanitized.config.neo4j_uri;
            delete sanitized.config.neo4j_user;
            delete sanitized.config.benchmarks;
        }
    }

    // Vistas de no-owner: ocultar sugerencias de poda y metadatos privados de fuentes/herramientas.
    if (!isOwner) {
        delete sanitized.pruningSuggestions;

        if (Array.isArray(sanitized.dataSources)) {
            sanitized.dataSources = sanitized.dataSources.map((ds) => {
                if (!ds || typeof ds !== 'object') return ds;
                const copy = { ...ds };
                delete copy.error;
                delete copy.sql_source_config;
                return copy;
            });
        }

        if (Array.isArray(sanitized.tools)) {
            sanitized.tools = sanitized.tools.map((tool) => {
                if (!tool || typeof tool !== 'object') return tool;
                const copy = { ...tool };
                delete copy.mcp_url;
                return copy;
            });
        }
    }

    // Limpieza recursiva de secretos a cualquier profundidad (defensa en profundidad).
    // Cubre: apiKey/api_key/api-key, password, secret, *_enc (neo4j_password_enc, api_key_enc, headers_enc…).
    const stripped = stripSensitiveKeysDeep(sanitized);

    // Reconciliación de model IDs contra el registry
    const modelRefs = [
        { field: 'inference_model', label: 'inferencia' },
        { field: 'embedding_model', label: 'embeddings' },
    ];
    for (const { field, label } of modelRefs) {
        const modelId = stripped[field] || stripped.config?.[field];
        const isAgnosticModel = field === 'inference_model' && String(modelId || '').toLowerCase() === 'agnostic';
        if (modelId && !isAgnosticModel && !registry.findProviderByModel(modelId)) {
            stripped[`_${field}Warning`] = `Modelo de ${label} "${modelId}" no reconocido. Se usará el default del provider.`;
            if (stripped[field]) stripped[field] = null;
            if (stripped.config?.[field]) stripped.config[field] = null;
        }
    }

    return stripped;
};

/**
 * Sanitiza un array de nodos RAG.
 * @param {object[]} rags
 * @param {{ isOwner?: boolean }} [opts]
 * @returns {object[]}
 */
const sanitizeRagNodes = (rags, opts = {}) => {
    if (!Array.isArray(rags)) return [];
    return rags.map((rag) => sanitizeRagNode(rag, opts)).filter(Boolean);
};

module.exports = {
    sanitizeRagNode,
    sanitizeRagNodes,
    stripSensitiveKeysDeep,
    projectAdvancedPublicWhitelist,
    SENSITIVE_KEY_PATTERN,
};
