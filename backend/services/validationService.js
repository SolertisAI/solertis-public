/**
 * @file validationService.js
 * @description Servicio modular en el backend para realizar comprobaciones críticas en el formulario de creación de nodos RAG.
 *
 * Replica las comprobaciones del frontend para garantizar la integridad de los datos
 * recibidos en la API antes de persistirlos en Supabase.
 */

'use strict';

const SsrfValidator = require('./SsrfValidator');

function getCommunityNeo4jHostname() {
    const raw = process.env.COMMUNITY_NEO4J_URI;
    if (!raw || typeof raw !== 'string') return null;
    try {
        return new URL(raw.trim()).hostname.replace(/^\[|\]$/g, '').toLowerCase();
    } catch {
        return null;
    }
}

function isCommunityNeo4jHost(cleanHost) {
    if (!cleanHost) return false;
    const communityHost = getCommunityNeo4jHostname();
    if (communityHost && cleanHost === communityHost) return true;
    return (
        cleanHost === 'solertis-neo4j-community' ||
        cleanHost.endsWith('.solertis-neo4j-community') ||
        cleanHost.startsWith('solertis-neo4j-community.')
    );
}

/**
 * Valida síncronamente una URI BYODB de Neo4j contra esquemas inseguros,
 * credenciales embebidas, host comunitario interno e IPs privadas literales.
 *
 * @param {string} uri
 * @param {object} [opts]
 * @param {string} [opts.env]
 * @param {boolean} [opts.enforcePrivateIpCheck]
 * @param {boolean} [opts.enforceDns]
 * @returns {{ hostname: string, protocol: string, url: URL }}
 */
const validateByodbNeo4jUriSync = (uri, opts = {}) => {
    if (!uri || typeof uri !== 'string' || !uri.trim()) {
        const err = new Error('La URI de conexión BYODB de Neo4j es obligatoria.');
        err.statusCode = 400;
        err.code = 'INVALID_BYODB_URI';
        throw err;
    }

    let parsed;
    try {
        parsed = new URL(uri.trim());
    } catch {
        const err = new Error(`URI BYODB de Neo4j malformada: ${uri}`);
        err.statusCode = 400;
        err.code = 'INVALID_BYODB_URI';
        throw err;
    }

    const env = opts.env ?? process.env.NODE_ENV;
    const allowInsecureBolt = process.env.ALLOW_INSECURE_BYODB_BOLT === 'true';
    const protocol = parsed.protocol.toLowerCase();

    const allowedProtocols = (env === 'production' && !allowInsecureBolt)
        ? ['neo4j+s:', 'bolt+s:']
        : ['neo4j+s:', 'bolt+s:', 'neo4j:', 'bolt:'];

    if (!allowedProtocols.includes(protocol)) {
        const err = new Error(
            `Esquema Neo4j BYODB no permitido (${protocol}). Permitidos: ${allowedProtocols.join(', ')}.`
        );
        err.statusCode = 400;
        err.code = 'INVALID_BYODB_URI';
        throw err;
    }

    if (parsed.username || parsed.password) {
        const err = new Error('La URI BYODB de Neo4j no debe incluir credenciales embebidas.');
        err.statusCode = 400;
        err.code = 'INVALID_BYODB_URI';
        throw err;
    }

    const cleanHost = String(parsed.hostname || '')
        .trim()
        .replace(/^\[|\]$/g, '')
        .replace(/%.*$/, '')
        .toLowerCase();

    if (!cleanHost) {
        const err = new Error('La URI BYODB de Neo4j debe incluir un hostname válido.');
        err.statusCode = 400;
        err.code = 'INVALID_BYODB_URI';
        throw err;
    }

    if (isCommunityNeo4jHost(cleanHost)) {
        throw new SsrfValidator.SsrfValidationError(
            `SSRF bloqueado: no se permite apuntar BYODB a la instancia comunitaria (${cleanHost}).`
        );
    }

    const enforcePrivateIp = env !== 'test' || opts.enforcePrivateIpCheck === true || opts.enforceDns === true;
    const isLocalhostLiteral = cleanHost === 'localhost' || cleanHost.endsWith('.localhost');

    if (enforcePrivateIp) {
        if (isLocalhostLiteral || SsrfValidator.defaultInstance.isPrivateIp(cleanHost)) {
            throw new SsrfValidator.SsrfValidationError(
                `SSRF bloqueado: IP o host privado/reservado no permitido en URI BYODB de Neo4j (${cleanHost}).`
            );
        }
    }

    return { hostname: cleanHost, protocol, url: parsed };
};

/**
 * Valida síncronamente un host de índice Pinecone BYODB.
 *
 * @param {string} host
 * @param {object} [opts]
 * @param {string} [opts.env]
 * @param {boolean} [opts.enforcePrivateIpCheck]
 * @param {boolean} [opts.enforceDns]
 * @returns {{ hostname: string, url: URL }}
 */
const validatePineconeHostSync = (host, opts = {}) => {
    if (!host || typeof host !== 'string' || !host.trim()) {
        const err = new Error('El Pinecone Index Host es obligatorio.');
        err.statusCode = 400;
        err.code = 'INVALID_PINECONE_HOST';
        throw err;
    }

    const trimmed = host.trim();
    if (/^http:\/\//i.test(trimmed)) {
        const err = new Error('El Pinecone Index Host debe usar HTTPS (no se permite http://).');
        err.statusCode = 400;
        err.code = 'INVALID_PINECONE_HOST';
        throw err;
    }

    const normalized = /^[a-zA-Z][a-zA-Z0-9+.-]*:\/\//.test(trimmed)
        ? trimmed
        : `https://${trimmed}`;

    let parsed;
    try {
        parsed = new URL(normalized);
    } catch {
        const err = new Error(`Pinecone Index Host malformado: ${host}`);
        err.statusCode = 400;
        err.code = 'INVALID_PINECONE_HOST';
        throw err;
    }

    if (parsed.protocol.toLowerCase() !== 'https:') {
        const err = new Error(`Protocolo no permitido para Pinecone Index Host: ${parsed.protocol}. Solo HTTPS.`);
        err.statusCode = 400;
        err.code = 'INVALID_PINECONE_HOST';
        throw err;
    }

    if (parsed.username || parsed.password) {
        const err = new Error('El Pinecone Index Host no debe incluir credenciales embebidas.');
        err.statusCode = 400;
        err.code = 'INVALID_PINECONE_HOST';
        throw err;
    }

    if ((parsed.pathname && parsed.pathname !== '/') || parsed.search || parsed.hash) {
        const err = new Error('El Pinecone Index Host no debe contener paths arbitrarios ni query strings.');
        err.statusCode = 400;
        err.code = 'INVALID_PINECONE_HOST';
        throw err;
    }

    const cleanHost = String(parsed.hostname || '')
        .trim()
        .replace(/^\[|\]$/g, '')
        .replace(/%.*$/, '')
        .toLowerCase();

    if (!cleanHost) {
        const err = new Error('El Pinecone Index Host debe incluir un hostname válido.');
        err.statusCode = 400;
        err.code = 'INVALID_PINECONE_HOST';
        throw err;
    }

    if (isCommunityNeo4jHost(cleanHost)) {
        throw new SsrfValidator.SsrfValidationError(
            `SSRF bloqueado: host comunitario no permitido como Pinecone Index Host (${cleanHost}).`
        );
    }

    const env = opts.env ?? process.env.NODE_ENV;
    const enforcePrivateIp = env !== 'test' || opts.enforcePrivateIpCheck === true || opts.enforceDns === true;
    const isLocalhostLiteral = cleanHost === 'localhost' || cleanHost.endsWith('.localhost');

    if (enforcePrivateIp) {
        if (isLocalhostLiteral || SsrfValidator.defaultInstance.isPrivateIp(cleanHost)) {
            throw new SsrfValidator.SsrfValidationError(
                `SSRF bloqueado: IP o host privado/reservado no permitido en Pinecone Index Host (${cleanHost}).`
            );
        }
    }

    return { hostname: cleanHost, url: parsed };
};

/**
 * Valida los datos del formulario de creación de un nodo RAG.
 *
 * @param {object} form - Objeto CreateRagForm enviado en el body de la request.
 * @returns {string[]} Array con mensajes de error de validación. Si está vacío, es válido.
 */
const validateCreateRagForm = (form) => {
    const errors = [];

    if (!form) {
        errors.push('El cuerpo de la solicitud no puede estar vacío.');
        return errors;
    }

    // 1. Setup
    if (!form.name || typeof form.name !== 'string' || !form.name.trim()) {
        errors.push('El nombre del nodo (Nombre) es obligatorio.');
    }
    if (!form.shortDescription || typeof form.shortDescription !== 'string' || !form.shortDescription.trim()) {
        errors.push('La descripción corta es obligatoria.');
    }
    if (!form.tags || !Array.isArray(form.tags) || form.tags.length === 0 || form.tags.some(t => typeof t !== 'string' || !t.trim())) {
        errors.push('Debes asignar al menos un tag válido.');
    }

    // 2. Benchmarks
    if (!form.benchmarks || !Array.isArray(form.benchmarks) || form.benchmarks.length === 0
        || form.benchmarks.every(b => !b.question || typeof b.question !== 'string' || !b.question.trim()
            || !b.idealAnswer || typeof b.idealAnswer !== 'string' || !b.idealAnswer.trim())) {
        errors.push('Debes ingresar al menos un benchmark de prueba con pregunta y respuesta ideal válidas.');
    }

    // 3. Model Architecture
    const isInferenceAgnostic = form.inferenceModel?.provider === 'agnostic';
    if (!form.inferenceModel || (!isInferenceAgnostic && (!form.inferenceModel.model || typeof form.inferenceModel.model !== 'string' || !form.inferenceModel.model.trim()))) {
        errors.push('El modelo de inferencia es obligatorio en la arquitectura.');
    } else if (!isInferenceAgnostic && (!form.inferenceModel.apiKey || typeof form.inferenceModel.apiKey !== 'string' || !form.inferenceModel.apiKey.trim())) {
        errors.push('La API Key del modelo de inferencia es obligatoria.');
    }

    if (!form.ingestionModel || !form.ingestionModel.model || typeof form.ingestionModel.model !== 'string' || !form.ingestionModel.model.trim()) {
        errors.push('El modelo de ingestión es obligatorio en la arquitectura.');
    } else if (!form.ingestionModel.apiKey || typeof form.ingestionModel.apiKey !== 'string' || !form.ingestionModel.apiKey.trim()) {
        errors.push('La API Key del modelo de ingestión es obligatoria.');
    }

    const registry = require('../config/modelRegistry');
    const isEmbeddingEdgeAi = registry.isEdgeAiModel(
        form.embeddingModel?.model,
        form.embeddingModel?.provider
    );

    if (!form.embeddingModel || !form.embeddingModel.model || typeof form.embeddingModel.model !== 'string' || !form.embeddingModel.model.trim()) {
        errors.push('El modelo de embeddings es obligatorio en la arquitectura.');
    } else if (!isEmbeddingEdgeAi && (!form.embeddingModel.apiKey || typeof form.embeddingModel.apiKey !== 'string' || !form.embeddingModel.apiKey.trim())) {
        errors.push('La API Key del modelo de embeddings es obligatoria.');
    }

    // 3b. Judge Model
    if (!form.judgeModel || !form.judgeModel.provider || !form.judgeModel.modelName || typeof form.judgeModel.modelName !== 'string' || !form.judgeModel.modelName.trim()) {
        errors.push('El modelo juez (RAGAS) es obligatorio. Selecciona un provider y model name.');
    } else {
        const registry = require('../config/modelRegistry');
        const validProviders = registry.getProviderKeys();
        if (!validProviders.includes(form.judgeModel.provider)) {
            errors.push(`El provider del modelo juez debe ser uno de: ${validProviders.join(', ')}.`);
        }
        if (!form.judgeModel.apiKey || typeof form.judgeModel.apiKey !== 'string' || !form.judgeModel.apiKey.trim()) {
            errors.push('La API Key del modelo juez (RAGAS) es obligatoria.');
        }
    }

    // 4. Rewards Program
    if (form.rewardEnabled) {
        if (!form.ragasMetrics) {
            errors.push('Debe proporcionar la configuración de las métricas RAGAS.');
        } else {
            const { faithfulness, answerRelevance, contextPrecision, contextRecall } = form.ragasMetrics;
            if (!faithfulness && !answerRelevance && !contextPrecision && !contextRecall) {
                errors.push('Debe seleccionar al menos una métrica de RAGAS para el programa de recompensas.');
            }
        }
        if (!form.campaignStartDate) {
            errors.push('La fecha de inicio de la campaña es obligatoria.');
        }
        if (!form.campaignEndDate) {
            errors.push('La fecha de fin de la campaña es obligatoria.');
        }
        if (form.campaignStartDate && form.campaignEndDate && new Date(form.campaignStartDate) >= new Date(form.campaignEndDate)) {
            errors.push('La fecha de fin debe ser posterior a la fecha de inicio.');
        }
        if (form.campaignPrizePool === undefined || Number(form.campaignPrizePool) <= 0) {
            errors.push('El pool de recompensas debe ser mayor a 0.');
        }
    }

    // 5. Credentials
    const dbEngine = form.dbEngine || 'Neo4j';
    const storageTier = String(form.storageTier || form.storage_tier || 'byodb').trim().toLowerCase();
    const isManagedNeo4jTier = dbEngine === 'Neo4j' && storageTier === 'render_community';

    if (dbEngine === 'Pinecone') {
        if (!form.pineconeApiKey || typeof form.pineconeApiKey !== 'string' || !form.pineconeApiKey.trim()) {
            errors.push('La Pinecone API Key es obligatoria.');
        }
        if (!form.pineconeIndexHost || typeof form.pineconeIndexHost !== 'string' || !form.pineconeIndexHost.trim()) {
            errors.push('El Pinecone Index Host es obligatorio.');
        } else {
            try {
                validatePineconeHostSync(form.pineconeIndexHost);
            } catch (err) {
                errors.push(err.message);
            }
        }
    } else if (!isManagedNeo4jTier) {
        if (!form.neo4jUrl || typeof form.neo4jUrl !== 'string' || !form.neo4jUrl.trim()) {
            errors.push('La URL de conexión de la base de datos Neo4j es obligatoria.');
        } else {
            try {
                validateByodbNeo4jUriSync(form.neo4jUrl);
            } catch (err) {
                errors.push(err.message);
            }
        }
        if (!form.neo4jDatabase || typeof form.neo4jDatabase !== 'string' || !form.neo4jDatabase.trim()) {
            errors.push('El nombre de la base de datos de Neo4j es obligatorio.');
        }
        if (!form.neo4jUser || typeof form.neo4jUser !== 'string' || !form.neo4jUser.trim()) {
            errors.push('El usuario de Neo4j es obligatorio.');
        }
        if (!form.neo4jPassword || typeof form.neo4jPassword !== 'string' || !form.neo4jPassword.trim()) {
            errors.push('La contraseña de Neo4j es obligatoria.');
        }
    }

    // 6. Monetization Model
    if (form.pricingModel === 'paid') {
        if (typeof form.pricePerCall !== 'number' || form.pricePerCall <= 0) {
            errors.push('Para el modelo de monetización de pago, el costo de consumo (Price per query) debe ser mayor a 0.');
        }
    }



    return errors;
};

module.exports = {
    validateCreateRagForm,
    validateByodbNeo4jUriSync,
    validatePineconeHostSync,
};
