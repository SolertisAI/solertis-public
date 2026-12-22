'use strict';

/**
 * @file CaptureExtractionService.js
 * @description Extracción LLM barata (etapa 1 del embudo de captura): convierte
 * contenido superviviente en enunciados nuevos, relevantes y no personales.
 *
 * Módulo de Adquisición de Aprendizaje Continuo.
 * Contrato: docs/continuous-learning-acquisition-technical/03-backend.md §8 (etapa 1).
 */

const LLMHelper = require('./LLMHelper');
const llmParser = require('../utils/llmParser');
const logger = require('../lib/logger');

class CaptureExtractionService {
    /**
     * Prompt de extracción (puro y testeable).
     * @param {string} content
     * @returns {{system:string, user:string}}
     */
    static buildPrompt(content) {
        return {
            system: 'Eres un extractor de conocimiento. Devuelve JSON estricto: {"statements":[{"statement":"...","source":"tool|llm|user"}]}. Solo información nueva, relevante al dominio del nodo y NO personal (sin PII).',
            user: `Contenido:\n${String(content).slice(0, 8000)}`,
        };
    }

    /**
     * Extrae enunciados de un contenido usando el modelo barato configurado.
     * @param {string} content
     * @param {{model:string, provider:string, apiKey:string}} modelCfg
     * @returns {Promise<Array<{statement:string, source:string}>>}
     */
    static async extractStatements(content, modelCfg) {
        if (!modelCfg?.model) return [];
        if (!modelCfg.apiKey && process.env.NODE_ENV !== 'test') return [];
        const prompt = this.buildPrompt(content);
        try {
            const parsed = await LLMHelper.deepseekJson(prompt.system, prompt.user, {
                model: modelCfg.model,
                provider: modelCfg.provider || 'deepseek',
                apiKey: modelCfg.apiKey || '',
                temperature: 0.1,
            });
            const list = Array.isArray(parsed?.statements) ? parsed.statements : [];
            return list
                .filter((s) => s && typeof s.statement === 'string' && s.statement.trim().length > 0)
                .map((s) => ({ statement: s.statement.trim(), source: s.source || 'llm' }));
        } catch (err) {
            logger.warn({ err }, '[CaptureExtraction] Error de extracción (no crítico)');
            return [];
        }
    }
}

module.exports = CaptureExtractionService;
