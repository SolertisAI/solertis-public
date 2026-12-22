'use strict';

/**
 * @file control_EvaluarRagasPodarGrafo.js
 * @description Controlador BCE de Fabricación Pura para CU05 (Evaluar RAGAS y Podar Grafo).
 *
 * Coordina:
 *  - Validación de ownership sobre el nodo RAG.
 *  - Preparación y encolado de trabajos `evaluate-ragas`.
 *  - Ejecución de evaluación mediante `StandardRagasEvaluator` (Template Method + Strategy + Observer).
 *  - Aplicación de poda y reversión (`undo`) mediante `PruneGraphCommand` y `GraphPruningRepository`.
 */

const supabase = require('../lib/supabase');
const crypto = require('../lib/crypto');
const { RagNode, RagEvaluationModel, RagEvaluationResult } = require('../domain/DomainEntities');
const JobQueueService = require('../services/JobQueueService');
const RagasEvaluationService = require('../services/RagasEvaluationService');
const GraphPruningService = require('../services/GraphPruningService');
const GraphPruningRepository = require('../repositories/GraphPruningRepository');
const { StandardRagasEvaluator } = require('../services/ragas/StandardRagasEvaluator');
const { PruningSuggestionObserver } = require('../services/ragas/PruningSuggestionObserver');
const { ragVisibilityAccessProxy } = require('../proxies/RagVisibilityAccessProxy');

class control_EvaluarRagasPodarGrafo {
    /**
     * Valida que el nodo RAG exista y pertenezca a `userId`.
     * @param {string} ragId
     * @param {string} userId
     * @param {object} [opts]
     * @returns {Promise<object>}
     */
    static async validarPropiedadNodo(ragId, userId, { notFoundStatus = 404, forbiddenMessage = 'No tienes permisos sobre este RAG.' } = {}) {
        const node = await RagNode.findById(ragId, { fields: 'id, creator_id', supabase });

        if (!node) {
            const err = new Error('RAG no encontrado.');
            err.statusCode = notFoundStatus;
            throw err;
        }

        if (node.creator_id !== userId) {
            const err = new Error(forbiddenMessage);
            err.statusCode = 403;
            throw err;
        }

        return node;
    }

    /**
     * Crea una instancia por defecto de `StandardRagasEvaluator` con `PruningSuggestionObserver`.
     * @param {object} [deps]
     */
    static createDefaultEvaluator(deps = {}) {
        const evaluator = new StandardRagasEvaluator({ ragasService: RagasEvaluationService });
        evaluator.attachObserver(new PruningSuggestionObserver({
            graphPruningService: GraphPruningService,
            enqueueJob: deps.enqueueJob || null,
        }));
        return evaluator;
    }

    /**
     * Encola los trabajos de evaluación RAGAS tras validar ownership.
     * @param {string} ragId
     * @param {string|null} evaluationModelId
     * @param {string} userId
     * @returns {Promise<{ jobIds: string[], status: string, totalJobs: number }>}
     */
    static async ejecutarEvaluacionRagas(ragId, evaluationModelId, userId) {
        await this.validarPropiedadNodo(ragId, userId, {
            notFoundStatus: 403,
            forbiddenMessage: 'No tienes permisos para evaluar este RAG.',
        });

        const { jobs } = await RagasEvaluationService.prepareEvaluation(ragId, evaluationModelId);
        const jobIds = [];

        for (const job of jobs) {
            const jobId = await JobQueueService.enqueue('evaluate-ragas', {
                ragId,
                opts: job.opts,
            });
            jobIds.push(jobId);
        }

        return {
            jobIds,
            status: 'RUNNING',
            totalJobs: jobIds.length,
        };
    }

    /**
     * Ejecuta una evaluación RAGAS desde el worker asíncrono utilizando Template Method + Strategy + Observer.
     * @param {string} ragId
     * @param {object} neo4jConfig
     * @param {object} opts
     * @param {object|null} benchmark
     * @param {object} [deps]
     */
    static async procesarEvaluacionWorker(ragId, neo4jConfig, opts = {}, benchmark = null, deps = {}) {
        const evaluator = this.createDefaultEvaluator(deps);
        return evaluator.evaluateAndPersist(ragId, neo4jConfig, opts, benchmark);
    }

    /**
     * Aplica la poda sugerida para el RAG mediante `PruneGraphCommand.execute()`.
     * @param {string} ragId
     * @param {string} userId
     * @param {object} [opts]
     */
    static async ejecutarPodaGrafo(ragId, userId, opts = {}) {
        await this.validarPropiedadNodo(ragId, userId, {
            notFoundStatus: 404,
            forbiddenMessage: 'No autorizado para podar este RAG.',
        });

        return GraphPruningService.applyPruningSuggestions(ragId, {
            actorUserId: userId,
            idempotencyKey: opts.idempotencyKey || null,
            expectedVersion: opts.expectedVersion ?? null,
            commandId: opts.commandId || null,
        });
    }

    /**
     * Revierte un comando de poda ejecutado mediante `PruneGraphCommand.undo()`.
     * @param {string} ragId
     * @param {string} commandId
     * @param {string} userId
     * @param {object} [opts]
     */
    static async deshacerPodaGrafo(ragId, commandId, userId, opts = {}) {
        await this.validarPropiedadNodo(ragId, userId, {
            notFoundStatus: 404,
            forbiddenMessage: 'No autorizado para revertir podas de este RAG.',
        });

        return GraphPruningService.undoPruneCommand(ragId, commandId, {
            actorUserId: userId,
            reason: opts.reason || null,
            expectedVersion: opts.expectedVersion ?? null,
        });
    }

    /**
     * Lista el historial auditable de comandos de poda de un RAG.
     * @param {string} ragId
     * @param {string} userId
     * @param {object} [opts]
     */
    static async listarHistorialPodas(ragId, userId, opts = {}) {
        await this.validarPropiedadNodo(ragId, userId, {
            notFoundStatus: 404,
            forbiddenMessage: 'No autorizado para consultar el historial de podas de este RAG.',
        });
        return GraphPruningRepository.listByRag(ragId, opts);
    }

    /**
     * Lista los modelos de evaluación configurados para un nodo RAG (sin api_key_enc).
     * @param {string} ragId
     * @param {string|null} [requestingUserId=null]
     * @returns {Promise<object[]>}
     */
    static async listarModelosEvaluacion(ragId, requestingUserId = null) {
        await ragVisibilityAccessProxy.assertCanRead(ragId, requestingUserId, { action: 'list_evaluation_models' });
        return RagEvaluationModel.listSafeByRag(ragId, 'rag', { supabase });
    }

    /**
     * Agrega un modelo de evaluación a un nodo RAG tras validar ownership del creador.
     * @param {string} ragId
     * @param {string} userId
     * @param {{ provider: string, modelName: string, apiKey: string }} params
     * @returns {Promise<object>}
     */
    static async agregarModeloEvaluacion(ragId, userId, { provider, modelName, apiKey }) {
        const node = await RagNode.findOwner(ragId, { supabase });

        if (node?.creator_id !== userId) {
            const error = new Error('No tienes permisos para agregar modelos de evaluación.');
            error.statusCode = 403;
            throw error;
        }

        const apiKeyEnc = crypto.encrypt(apiKey);
        return RagEvaluationModel.createSafe(
            {
                resource_id: ragId,
                resource_type: 'rag',
                provider,
                model_name: modelName,
                api_key_enc: apiKeyEnc,
            },
            { supabase }
        );
    }

    /**
     * Elimina un modelo de evaluación de un nodo RAG tras validar ownership del creador.
     * @param {string} ragId
     * @param {string} modelId
     * @param {string} userId
     * @returns {Promise<boolean>}
     */
    static async eliminarModeloEvaluacion(ragId, modelId, userId) {
        const node = await RagNode.findOwner(ragId, { supabase });

        if (node?.creator_id !== userId) {
            const error = new Error('No tienes permisos para eliminar modelos de evaluación.');
            error.statusCode = 403;
            throw error;
        }

        return RagEvaluationModel.deleteByIdAndRag(modelId, ragId, 'rag', { supabase });
    }

    /**
     * Lista los resultados de evaluación RAGAS de un nodo RAG (proyección segura sin JSONB details).
     * @param {string} ragId
     * @param {string|null} [requestingUserId=null]
     * @returns {Promise<object[]>}
     */
    static async listarResultadosEvaluacion(ragId, requestingUserId = null) {
        await ragVisibilityAccessProxy.assertCanRead(ragId, requestingUserId, { action: 'list_evaluation_results' });
        return RagEvaluationResult.listByRag(ragId, 'rag', { supabase });
    }

    /**
     * Obtiene el detalle completo de un resultado de evaluación RAGAS (solo creador del nodo).
     * Enmascara preguntas/respuestas de benchmarks comunitarios importados.
     * @param {string} ragId
     * @param {string} resultId
     * @param {string} requestingUserId
     * @returns {Promise<{ statusCode: number, body: object }>}
     */
    static async obtenerDetalleEvaluacion(ragId, resultId, requestingUserId) {
        const node = await RagNode.findOwner(ragId, { supabase });

        if (!node) {
            return { statusCode: 404, body: { error: 'RAG node no encontrado.' } };
        }

        if (node.creator_id !== requestingUserId) {
            return {
                statusCode: 403,
                body: {
                    error: 'Acceso denegado. Solo el creador del nodo puede ver el detalle de evaluación.',
                },
            };
        }

        const result = await RagEvaluationResult.findDetailByIdAndRag(resultId, ragId, { supabase });

        if (!result) {
            return { statusCode: 404, body: { error: 'Resultado de evaluación no encontrado.' } };
        }

        if (result.details && Array.isArray(result.details)) {
            result.details = result.details.map((d, idx) => {
                if (d.sourceRagName) {
                    return {
                        ...d,
                        question: `[Benchmark de ${d.sourceRagName} — Caso #${idx + 1}]`,
                        groundTruth: null,
                        generatedAnswer: null,
                    };
                }
                return d;
            });
        }

        return { statusCode: 200, body: { data: result } };
    }
}

module.exports = {
    control_EvaluarRagasPodarGrafo,
};
