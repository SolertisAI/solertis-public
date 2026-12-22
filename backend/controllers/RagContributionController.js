/**
 * @file RagContributionController.js
 * @description Controlador para endpoints de RLHF (tareas de contribución, preguntas, envíos y revisiones).
 */

'use strict';

const { control_ContribuirRLHFExperiencias } = require('../controls/control_ContribuirRLHFExperiencias');
const { extractOptionalUserId } = require('../lib/securityHelpers');

/**
 * GET /api/rags/:id/tasks
 * Endpoint para obtener tareas RLHF para un RAG.
 */
const getContributionTasks = async (req, res, next) => {
    try {
        const { id } = req.params;
        const requestingUserId = await extractOptionalUserId(req);
        const tasks = await control_ContribuirRLHFExperiencias.obtenerTareas(id, requestingUserId);

        return res.status(200).json({
            message: 'Tareas obtenidas exitosamente.',
            data: tasks,
        });
    } catch (error) {
        return next(error);
    }
};

/**
 * PUT /api/rags/:id/questions
 * Actualiza las preguntas de contribución para el nodo RAG
 */
const updateQuestions = async (req, res, next) => {
    try {
        const { id } = req.params;
        const { questions } = req.body;
        const userId = req.user?.sub || req.user?.id;

        await control_ContribuirRLHFExperiencias.actualizarPreguntas(id, userId, questions);

        return res.status(200).json({
            message: 'Preguntas actualizadas exitosamente.'
        });
    } catch (error) {
        return next(error);
    }
};

/**
 * POST /api/rags/:id/contributions
 * Endpoint para registrar RLHF (contribución) de un evaluador.
 */
const addContribution = async (req, res, next) => {
    try {
        const { id } = req.params;
        const taskData = req.body;
        const user_id = req.user?.sub || req.user?.id;

        const result = await control_ContribuirRLHFExperiencias.ejecutarContribucion(id, taskData, user_id);

        return res.status(201).json({
            message: 'Contribución registrada exitosamente.',
            data: result,
        });
    } catch (error) {
        return next(error);
    }
};

/**
 * GET /api/rags/:id/contributions
 * Obtiene la lista de contribuciones enviadas para este RAG.
 */
const getContributions = async (req, res, next) => {
    try {
        const { id } = req.params;
        const requestingUserId = req.user?.sub || req.user?.id;
        const result = await control_ContribuirRLHFExperiencias.obtenerContribuciones(id, requestingUserId);

        return res.status(200).json({
            message: 'Contribuciones obtenidas exitosamente.',
            data: result,
        });
    } catch (error) {
        return next(error);
    }
};

module.exports = {
    getContributionTasks,
    updateQuestions,
    addContribution,
    getContributions,
};
