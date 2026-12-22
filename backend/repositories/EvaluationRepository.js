'use strict';

/**
 * @file EvaluationRepository.js
 * @description Repositorio para las tablas de evaluación RAGAS:
 *  - `rag_evaluation_models`  (modelos configurados por el creador)
 *  - `rag_evaluation_results` (resultados persistidos tras cada evaluación)
 *
 * Centraliza todas las queries de persistencia y lectura de evaluaciones,
 * separando el acceso a datos de la lógica de cálculo de métricas.
 *
 * Desde la migración polimórfica (2026-07-23), las columnas rag_id fueron
 * renombradas a resource_id y se agregó resource_type. El parámetro
 * resourceType toma por defecto 'rag' para compatibilidad con el código
 * existente.
 */

const BaseRepository = require('./BaseRepository');
const { EVALUATION_RESULT_FIELDS } = require('../lib/queryHelpers');

class EvaluationRepository extends BaseRepository {
    constructor() {
        super('rag_evaluation_results');
    }

    // ─── Evaluation Models ──────────────────────────────────────────────────

    /**
     * Obtiene un modelo de evaluación por su ID y resourceId.
     * @param {string} evaluationModelId
     * @param {string} resourceId
     * @param {string} [resourceType='rag']
     * @returns {Promise<object|null>}
     */
    async findModelById(evaluationModelId, resourceId, resourceType = 'rag') {
        const { data, error } = await this.supabase
            .from('rag_evaluation_models')
            .select('id, resource_id, resource_type, provider, model_name, api_key_enc, created_at, updated_at')
            .eq('id', evaluationModelId)
            .eq('resource_id', resourceId)
            .eq('resource_type', resourceType)
            .single();

        if (error && error.code === 'PGRST116') return null;
        this._throwIfError(error, `findModelById(${evaluationModelId})`);
        return data;
    }

    /**
     * Obtiene todos los modelos de evaluación de un recurso.
     * @param {string} resourceId
     * @param {string} [resourceType='rag']
     * @returns {Promise<object[]>}
     */
    async findModelsByRag(resourceId, resourceType = 'rag') {
        const { data, error } = await this.supabase
            .from('rag_evaluation_models')
            .select('id, provider, model_name, created_at, api_key_enc')
            .eq('resource_id', resourceId)
            .eq('resource_type', resourceType);

        this._throwIfError(error, `findModelsByRag(${resourceId})`);
        return data || [];
    }

    /**
     * Agrega un nuevo modelo de evaluación.
     * @param {object} payload - { resource_id, provider, model_name, api_key_enc, resource_type }
     * @returns {Promise<object>}
     */
    async createModel(payload) {
        const { data, error } = await this.supabase
            .from('rag_evaluation_models')
            .insert(payload)
            .select('id, provider, model_name, created_at')
            .single();

        this._throwIfError(error, 'createModel');
        return data;
    }

    /**
     * Elimina un modelo de evaluación por ID y resourceId.
     * @param {string} modelId
     * @param {string} resourceId
     * @param {string} [resourceType='rag']
     * @returns {Promise<void>}
     */
    async deleteModel(modelId, resourceId, resourceType = 'rag') {
        const { error } = await this.supabase
            .from('rag_evaluation_models')
            .delete()
            .eq('id', modelId)
            .eq('resource_id', resourceId)
            .eq('resource_type', resourceType);

        this._throwIfError(error, `deleteModel(${modelId})`);
    }

    /**
     * Obtiene los metadatos (provider, model_name) de un modelo de evaluación.
     * @param {string} modelId
     * @returns {Promise<{provider: string, model_name: string}|null>}
     */
    async getModelMeta(modelId) {
        const { data, error } = await this.supabase
            .from('rag_evaluation_models')
            .select('provider, model_name')
            .eq('id', modelId)
            .single();

        if (error) return null;
        return data;
    }

    // ─── Batch Deletion (Cascade for deleteRag) ─────────────────────────────

    /**
     * Elimina todos los resultados de evaluación de un recurso.
     * @param {string} resourceId
     * @param {string} [resourceType='rag']
     * @returns {Promise<void>}
     */
    async deleteResultsForResource(resourceId, resourceType = 'rag') {
        const { error } = await this.supabase
            .from(this.table)
            .delete()
            .eq('resource_id', resourceId)
            .eq('resource_type', resourceType);

        if (error) {
            console.warn(`[EvaluationRepository] Error deleting results for ${resourceId}: ${error.message}`);
        }
    }

    /**
     * Elimina todos los modelos de evaluación de un recurso.
     * @param {string} resourceId
     * @param {string} [resourceType='rag']
     * @returns {Promise<void>}
     */
    async deleteModelsForResource(resourceId, resourceType = 'rag') {
        const { error } = await this.supabase
            .from('rag_evaluation_models')
            .delete()
            .eq('resource_id', resourceId)
            .eq('resource_type', resourceType);

        if (error) {
            console.warn(`[EvaluationRepository] Error deleting models for ${resourceId}: ${error.message}`);
        }
    }

    // ─── Evaluation Results ──────────────────────────────────────────────────

    /**
     * Obtiene las métricas previas de un modelo de evaluación para calcular ΔQ.
     * D2: select solo las columnas de métricas, no el JSONB pesado `details`.
     * @param {string} resourceId
     * @param {string} evaluationModelId
     * @param {string} [resourceType='rag']
     * @returns {Promise<object|null>}
     */
    async findPreviousMetrics(resourceId, evaluationModelId, resourceType = 'rag') {
        const { data } = await this.supabase
            .from(this.table)
            .select('faithfulness, answer_relevance, context_precision, context_recall')
            .eq('resource_id', resourceId)
            .eq('evaluation_model_id', evaluationModelId)
            .order('evaluated_at', { ascending: false })
            .limit(1)
            .maybeSingle();

        if (data?.faithfulness != null) {
            return {
                faithfulness: Number(data.faithfulness),
                answerRelevance: Number(data.answer_relevance),
                contextPrecision: Number(data.context_precision),
                contextRecall: Number(data.context_recall)
            };
        }
        return null;
    }

    /**
     * Persiste un nuevo resultado de evaluación RAGAS.
     * @param {object} payload - Objeto completo con métricas y metadata.
     * @returns {Promise<{id: string}|null>} La UUID del resultado insertado (Problema #4).
     */
    async saveResult(payload) {
        const { data, error } = await this.supabase
            .from(this.table)
            .insert(payload)
            .select('id')
            .single();

        if (error) {
            console.warn(`[EvaluationRepository] Error al persistir métricas: ${error.message}`);
            return null;
        }
        return data; // { id: '<UUID>' }
    }

    /**
     * Obtiene los últimos resultados de evaluación de un recurso (sin JSONB details).
     * @param {string} resourceId
     * @param {string} [resourceType='rag']
     * @param {number} [limit=10]
     * @returns {Promise<object[]>}
     */
    async findResultsByRag(resourceId, resourceType = 'rag', limit = 10) {
        const { data, error } = await this.supabase
            .from(this.table)
            .select(EVALUATION_RESULT_FIELDS)
            .eq('resource_id', resourceId)
            .eq('resource_type', resourceType)
            .order('evaluated_at', { ascending: false })
            .limit(limit);

        this._throwIfError(error, `findResultsByRag(${resourceId})`);
        return data || [];
    }

    /**
     * Obtiene el detalle completo de un resultado de evaluación específico.
     * Incluye el JSONB `details` (solo para endpoints de owner con autorización).
     * @param {string} resourceId
     * @param {string} resultId
     * @param {string} [resourceType='rag']
     * @returns {Promise<object|null>}
     */
    async findResultDetail(resourceId, resultId, resourceType = 'rag') {
        const detailFields = `${EVALUATION_RESULT_FIELDS}, resource_id, resource_type, evaluation_model_id, provider, strategy_profile, job_id, campaign_id, previous_faithfulness, previous_answer_relevance, previous_context_precision, previous_context_recall, details`;
        const { data, error } = await this.supabase
            .from(this.table)
            .select(detailFields)
            .eq('id', resultId)
            .eq('resource_id', resourceId)
            .eq('resource_type', resourceType)
            .single();

        if (error && error.code === 'PGRST116') return null;
        this._throwIfError(error, `findResultDetail(${resultId})`);
        return data;
    }
}

module.exports = new EvaluationRepository();
