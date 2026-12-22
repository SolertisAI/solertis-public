'use strict';

/**
 * @file control_ContribuirRLHFExperiencias.js
 * @description Controlador BCE de Fabricación Pura para CU14 (Contribuir RLHF / Experiencias).
 *
 * Coordina:
 *  - Lectura y actualización de tareas/preguntas RLHF (validando ownership).
 *  - Ejecución de la cadena de filtros `AntiGamingRateFilter -> ContentSanitizerFilter`.
 *  - Persistencia de la contribución en estado inicial `'pending'` con `content_hash`,
 *    transición a `'ingesting'` al encolar el job `ingest-contribution`.
 *  - Orquestación de métricas post-evaluación (`ContributionOrchestrator`).
 */

const RagCrudService = require('../services/RagCrudService');
const ContributionService = require('../services/ContributionService');
const ContributionOrchestrator = require('../services/ContributionOrchestrator');

class control_ContribuirRLHFExperiencias {
    /**
     * Obtiene las tareas y preguntas RLHF disponibles para un RAG (protegido anti-IDOR en el servicio).
     */
    static async obtenerTareas(ragId, requestingUserId = null) {
        return ContributionService.getTasks(ragId, requestingUserId);
    }

    /**
     * Actualiza las preguntas personalizadas del RAG tras validar ownership.
     */
    static async actualizarPreguntas(ragId, userId, questions) {
        if (!userId) {
            const error = new Error('Usuario no autenticado.');
            error.statusCode = 401;
            throw error;
        }

        const rag = await RagCrudService.getRagById(ragId, userId);
        if (!rag) {
            const error = new Error(`RAG con ID ${ragId} no encontrado.`);
            error.statusCode = 404;
            throw error;
        }

        const creatorId = rag.creator_id || (rag.creator && rag.creator.id);
        if (creatorId !== userId) {
            const error = new Error('No tienes permisos para modificar este RAG. Solo el creador puede hacerlo.');
            error.statusCode = 403;
            throw error;
        }

        return ContributionService.updateRagTasks(ragId, questions);
    }

    /**
     * Registra una contribución RLHF aplicando Chain of Responsibility, persistencia
     * y encolado hacia Neo4j (`status: 'pending' -> 'ingesting'`).
     */
    static async ejecutarContribucion(ragId, taskData, userId) {
        return ContributionService.submitContribution(ragId, taskData, userId);
    }

    /**
     * Lista las contribuciones de un RAG (protegido anti-IDOR en el servicio).
     */
    static async obtenerContribuciones(ragId, requestingUserId = null) {
        return ContributionService.getContributions(ragId, requestingUserId);
    }

    /**
     * Procesa métricas RAGAS resultantes de una contribución en el worker asíncrono.
     */
    static async procesarMetricasContribucion(payload) {
        return ContributionOrchestrator.processNewMetrics(payload);
    }
}

module.exports = {
    control_ContribuirRLHFExperiencias,
};
