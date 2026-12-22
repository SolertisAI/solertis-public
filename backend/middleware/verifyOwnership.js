'use strict';

/**
 * @file verifyOwnership.js
 * @description Factory de middleware de ownership para nodos RAG.
 * Llama a RagNodeRepository.verifyOwnership(ragId, userId):
 * 404 si no existe, 403 si no es el creador.
 *
 * Módulo de Adquisición de Aprendizaje Continuo.
 * Contrato: docs/continuous-learning-acquisition-technical/03-backend.md §10 (T2).
 *
 * Uso: router.get('/:id/utility', authorize(), verifyOwnership(), ctrl)
 */

const ragNodeRepository = require('../repositories/RagNodeRepository');

/**
 * @param {object} [options]
 * @param {string} [options.paramName] - nombre del param de ruta con el ragId (default 'id')
 * @returns {import('express').RequestHandler}
 */
const verifyOwnership = (options = {}) => {
    const paramName = options.paramName || 'id';
    return async (req, res, next) => {
        try {
            const ragId = req.params[paramName];
            const userId = req.user?.id || req.user?.sub || req.callerUserId;

            if (!ragId) {
                const err = new Error('Falta el ID del RAG.');
                err.statusCode = 400;
                return next(err);
            }
            if (!userId) {
                const err = new Error('Usuario no autenticado.');
                err.statusCode = 401;
                return next(err);
            }

            await ragNodeRepository.verifyOwnership(ragId, userId);
            req.ragOwnership = { ragId, userId };
            return next();
        } catch (err) {
            return next(err);
        }
    };
};

module.exports = verifyOwnership;
