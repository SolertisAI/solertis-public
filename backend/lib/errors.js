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

class AppError extends Error {
    /**
     * Error operacional base compatible con `middleware/errorHandler.js`.
     * @param {string} message
     * @param {object} [options]
     * @param {number} [options.statusCode=500]
     * @param {string} [options.code='INTERNAL_ERROR']
     * @param {any} [options.details=null]
     */
    constructor(message, { statusCode = 500, code = 'INTERNAL_ERROR', details = null } = {}) {
        super(message);
        this.name = this.constructor.name;
        this.statusCode = statusCode;
        this.code = code;
        this.details = details;
        this.isOperational = true;
        if (Error.captureStackTrace) {
            Error.captureStackTrace(this, this.constructor);
        }
    }
}

function normalizeSubclassOptions(defaultStatus, defaultCode, detailsOrOptions) {
    if (
        detailsOrOptions &&
        typeof detailsOrOptions === 'object' &&
        !Array.isArray(detailsOrOptions) &&
        ('code' in detailsOrOptions || 'details' in detailsOrOptions || 'statusCode' in detailsOrOptions)
    ) {
        return {
            statusCode: detailsOrOptions.statusCode ?? defaultStatus,
            code: detailsOrOptions.code || defaultCode,
            details: detailsOrOptions.details !== undefined ? detailsOrOptions.details : null,
        };
    }
    return {
        statusCode: defaultStatus,
        code: defaultCode,
        details: detailsOrOptions !== undefined ? detailsOrOptions : null,
    };
}

class BadRequestError extends AppError {
    constructor(message = 'Solicitud inválida.', detailsOrOptions = null) {
        super(message, normalizeSubclassOptions(400, 'BAD_REQUEST', detailsOrOptions));
    }
}

class UnauthorizedError extends AppError {
    constructor(message = 'No autorizado.', detailsOrOptions = null) {
        super(message, normalizeSubclassOptions(401, 'UNAUTHORIZED', detailsOrOptions));
    }
}

class ForbiddenError extends AppError {
    constructor(message = 'Acceso denegado.', detailsOrOptions = null) {
        super(message, normalizeSubclassOptions(403, 'FORBIDDEN', detailsOrOptions));
    }
}

class NotFoundError extends AppError {
    constructor(message = 'Recurso no encontrado.', detailsOrOptions = null) {
        super(message, normalizeSubclassOptions(404, 'NOT_FOUND', detailsOrOptions));
    }
}

class ConflictError extends AppError {
    constructor(message = 'Conflicto con el estado actual del recurso.', detailsOrOptions = null) {
        super(message, normalizeSubclassOptions(409, 'CONFLICT', detailsOrOptions));
    }
}

class TooManyRequestsError extends AppError {
    constructor(message = 'Demasiadas solicitudes. Intenta de nuevo más tarde.', detailsOrOptions = null) {
        super(message, normalizeSubclassOptions(429, 'TOO_MANY_REQUESTS', detailsOrOptions));
    }
}

class InternalServerError extends AppError {
    constructor(message = 'Error interno del servidor.', detailsOrOptions = null) {
        super(message, normalizeSubclassOptions(500, 'INTERNAL_ERROR', detailsOrOptions));
    }
}

module.exports = {
    InvalidApiKeyError,
    QuotaExceededError,
    AppError,
    BadRequestError,
    UnauthorizedError,
    ForbiddenError,
    NotFoundError,
    ConflictError,
    TooManyRequestsError,
    InternalServerError,
};
