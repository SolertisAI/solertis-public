'use strict';

/**
 * @file RagConfigService.js
 * @description Gestión de configuración técnica de RAG Nodes.
 *
 * Extraído de NodeManagerService.js (Fase 5 — SRP).
 * Responsabilidades: updateModels, updatePricing, updateRagasMetrics, updateLicense.
 */

const supabase = require('../lib/supabase');
const { encrypt } = require('../lib/crypto');
const modelCrypto = require('../lib/modelCrypto');
const ragNodeRepository = require('../repositories/RagNodeRepository');
const verifyOwnership = (ragId, userId) => ragNodeRepository.verifyOwnership(ragId, userId);

/**
 * Actualiza los modelos de inferencia, embedding, ingestión y juez de un RAG.
 * Realiza un merge inteligente: preserva API Keys existentes si no se envía una nueva.
 *
 * @param {string} ragId
 * @param {string} userId
 * @param {object} models - { inferenceModel, embeddingModel, ingestionModel, judgeModel }
 * @returns {Promise<boolean>}
 */
const updateModels = async (ragId, userId, models) => {
    await verifyOwnership(ragId, userId);

    const { data: currentConfig, error: configFetchError } = await supabase
        .from('rag_configs')
        .select('advanced')
        .eq('rag_id', ragId)
        .maybeSingle();

    if (configFetchError) throw configFetchError;

    const advanced = currentConfig?.advanced || {};

    // Merge inteligente: si el nuevo apiKey llega vacío, preservar la clave existente
    if (models.inferenceModel) {
        const existing = modelCrypto.decryptModelApiKey(advanced.inferenceModel) || {};
        const merged = {
            ...existing,
            ...models.inferenceModel,
            apiKey: models.inferenceModel.apiKey || existing.apiKey || '',
        };
        // Agnostic: limpiar API Key explícitamente para no guardar datos innecesarios
        if (models.inferenceModel.provider === 'agnostic' || models.inferenceModel.model === 'Agnostic') {
            merged.apiKey = '';
        }
        advanced.inferenceModel = modelCrypto.encryptModelApiKey(merged);
    }
    if (models.ingestionModel) {
        const existing = modelCrypto.decryptModelApiKey(advanced.ingestionModel) || {};
        const merged = {
            ...existing,
            ...models.ingestionModel,
            apiKey: models.ingestionModel.apiKey || existing.apiKey || '',
        };
        advanced.ingestionModel = modelCrypto.encryptModelApiKey(merged);
    }
    if (models.embeddingModel) {
        const existing = modelCrypto.decryptModelApiKey(advanced.embeddingModel) || {};
        const merged = {
            ...existing,
            ...models.embeddingModel,
            apiKey: models.embeddingModel.apiKey || existing.apiKey || '',
        };
        advanced.embeddingModel = modelCrypto.encryptModelApiKey(merged);
    }
    if (models.judgeModel) {
        const existing = advanced.judgeModel || {};
        advanced.judgeModel = {
            ...existing,
            ...models.judgeModel,
            api_key_enc: models.judgeModel.apiKey
                ? encrypt(models.judgeModel.apiKey)
                : (existing.api_key_enc || ''),
        };
        delete advanced.judgeModel.apiKey; // No guardar en texto plano
    }

    const configPayload = { advanced, updated_at: new Date().toISOString() };
    if (models.inferenceModel?.model) configPayload.inference_model = models.inferenceModel.model;
    if (models.embeddingModel?.model) {
        configPayload.embedding_model = models.embeddingModel.model;
        configPayload.embedding_model_version = models.embeddingModel.version || models.embeddingModel.model;
    }
    if (models.embeddingModel?.dimensions) {
        configPayload.embedding_dimension = Number(models.embeddingModel.dimensions);
    }

    if (currentConfig) {
        const { error } = await supabase.from('rag_configs').update(configPayload).eq('rag_id', ragId);
        if (error) throw error;
    } else {
        configPayload.rag_id = ragId;
        const { error } = await supabase.from('rag_configs').insert(configPayload);
        if (error) throw error;
    }

    // Mantener coherencia en rag_nodes
    const ragUpdatePayload = {};
    if (models.inferenceModel?.model) ragUpdatePayload.inference_model = models.inferenceModel.model;
    if (models.embeddingModel?.model) ragUpdatePayload.embedding_model = models.embeddingModel.model;
    if (models.embeddingModel?.dimensions) ragUpdatePayload.dimensions = models.embeddingModel.dimensions;

    if (Object.keys(ragUpdatePayload).length > 0) {
        const { error } = await supabase.from('rag_nodes').update(ragUpdatePayload).eq('id', ragId);
        if (error) throw error;
    }

    return true;
};

/**
 * Actualiza el modelo de monetización de un RAG.
 *
 * @param {string} ragId
 * @param {string} userId
 * @param {string} pricingModel - "free" | "paid"
 * @param {number} pricePerCall
 * @returns {Promise<boolean>}
 */
const updatePricing = async (ragId, userId, pricingModel, pricePerCall) => {
    await verifyOwnership(ragId, userId);

    const { data: currentConfig, error: configFetchError } = await supabase
        .from('rag_configs')
        .select('advanced')
        .eq('rag_id', ragId)
        .single();

    if (configFetchError) throw configFetchError;

    const advanced = currentConfig.advanced || {};
    advanced.pricingModel = pricingModel;
    advanced.pricePerCall = pricePerCall;

    const { error } = await supabase.from('rag_configs').update({ advanced }).eq('rag_id', ragId);
    if (error) throw error;
    return true;
};

/**
 * Actualiza las métricas RAGAS almacenadas en la configuración de un RAG.
 *
 * @param {string} ragId
 * @param {string} userId
 * @param {object} ragasMetrics
 * @returns {Promise<boolean>}
 */
const updateRagasMetrics = async (ragId, userId, ragasMetrics) => {
    await verifyOwnership(ragId, userId);

    const { data: currentConfig, error: configFetchError } = await supabase
        .from('rag_configs')
        .select('advanced')
        .eq('rag_id', ragId)
        .single();

    if (configFetchError) throw configFetchError;

    const advanced = currentConfig.advanced || {};
    // R5: los flags booleanos de métricas habilitadas se persisten en ragasEnabledMetrics (sin pisar puntajes numéricos en ragasMetrics)
    advanced.ragasEnabledMetrics = ragasMetrics;

    const { error: updateError } = await supabase.from('rag_configs').update({ advanced }).eq('rag_id', ragId);
    if (updateError) throw updateError;

    const { error: nodeError } = await supabase.from('rag_nodes').update({ is_competition: true }).eq('id', ragId);
    if (nodeError) throw nodeError;

    return true;
};

/**
 * Actualiza la licencia del RAG Node.
 * Solo el creador puede hacerlo. Valida el valor antes de guardar.
 *
 * @param {string} ragId
 * @param {string} userId
 * @param {string} license
 * @returns {Promise<void>}
 */
const updateLicense = async (ragId, userId, license) => {
    const allowedLicenses = ['MIT', 'Apache-2.0', 'GPL-3.0', 'Proprietary'];
    if (!allowedLicenses.includes(license)) {
        const error = new Error(`Licencia inválida: ${license}. Los valores permitidos son: ${allowedLicenses.join(', ')}.`);
        error.statusCode = 400;
        throw error;
    }

    await verifyOwnership(ragId, userId);

    const { data: currentConfig, error: configFetchError } = await supabase
        .from('rag_configs')
        .select('advanced')
        .eq('rag_id', ragId)
        .single();

    if (configFetchError) throw configFetchError;

    const advanced = currentConfig.advanced || {};
    advanced.license = license;

    const { error } = await supabase.from('rag_configs').update({ advanced }).eq('rag_id', ragId);
    if (error) throw error;
};

/**
 * Actualiza la configuración avanzada del RAG de forma genérica.
 * Realiza un merge atómico de las propiedades enviadas en advanced.
 *
 * @param {string} ragId
 * @param {string} userId
 * @param {object} configUpdates - Claves-valores a actualizar en advanced
 * @returns {Promise<boolean>}
 */
const updateAdvancedConfig = async (ragId, userId, configUpdates) => {
    await verifyOwnership(ragId, userId);

    const { data: currentConfig, error: configFetchError } = await supabase
        .from('rag_configs')
        .select('advanced')
        .eq('rag_id', ragId)
        .maybeSingle();

    if (configFetchError) throw configFetchError;

    const advanced = {
        ...(currentConfig?.advanced || {}),
        ...configUpdates
    };

    const { error } = await supabase
        .from('rag_configs')
        .update({ advanced })
        .eq('rag_id', ragId);

    if (error) throw error;
    return true;
};

module.exports = {
    updateModels,
    updatePricing,
    updateRagasMetrics,
    updateLicense,
    updateAdvancedConfig,
};
