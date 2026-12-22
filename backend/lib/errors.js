/**
 * @file errors.js
 * @description Clases de errores personalizadas para el backend de Solertis.
 */

'use strict';

class InvalidApiKeyError extends Error {
    constructor(message = 'API Key inválida o incorrecta.') {
        super(message);
        this.name = 'InvalidApiKeyError';
        this.statusCode = 401;
        this.code = 'INVALID_API_KEY';
        this.apiKeyInvalid = true;
    }
}

class QuotaExceededError extends Error {
    constructor({ message, provider, retryDelay, quotaMetrics } = {}) {
        super(message || 'Cuota de API excedida. Intenta de nuevo más tarde.');
        this.name = 'QuotaExceededError';
        this.statusCode = 429;
        this.code = 'QUOTA_EXCEEDED';
        this.provider = provider || null;
        this.retryDelay = retryDelay || null;
        this.quotaMetrics = quotaMetrics || [];
    }
}

module.exports = {
    InvalidApiKeyError,
    QuotaExceededError
};
