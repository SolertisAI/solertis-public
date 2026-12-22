/**
 * @file BenchmarkMapper.js
 * @description Mapeador de datos para traducir formatos externos (API/Base de datos) a entidades de dominio.
 * Soporta formato legacy (array plano), formato actual (test_cases + community) y formato polimórfico.
 */

'use strict';

const { TestCase, Benchmark } = require('./Benchmark');

class BenchmarkMapper {
    /**
     * Convierte datos crudos de formato externo (API/BD) a una instancia de dominio de Benchmark.
     *
     * @param {Object|Array} rawData - Datos crudos. Puede ser un array o un objeto con test_cases.
     * @returns {Benchmark} Instancia del Benchmark de dominio.
     */
    static toDomain(rawData, existingCommunity = null) {
        if (!rawData) {
            throw new Error('No se proporcionaron datos para mapear el Benchmark.');
        }

        let rawCases = [];
        let rawCommunity = [];

        if (Array.isArray(rawData)) {
            rawCases = rawData;
        } else if (rawData && typeof rawData === 'object') {
            if (Array.isArray(rawData.test_cases)) {
                rawCases = rawData.test_cases;
            } else if (Array.isArray(rawData.benchmarks)) {
                rawCases = rawData.benchmarks;
            }
            if (Array.isArray(rawData.community)) {
                rawCommunity = rawData.community;
            }
        }

        const testCases = rawCases.map((tc, index) => {
            const id = tc.id || `tc_${Date.now()}_${index}`;
            const question = tc.question || tc.text || '';
            const groundTruth = tc.ground_truth || tc.idealAnswer || tc.groundTruth || '';
            const sourceRagName = tc.source_rag_name || tc.sourceRagName || null;

            if (!question) {
                throw new Error(`El TestCase en índice ${index} no tiene pregunta.`);
            }

            return new TestCase(id, question, groundTruth, sourceRagName);
        });

        const community = existingCommunity !== null ? existingCommunity : rawCommunity;

        return new Benchmark(testCases, community);
    }
}

module.exports = BenchmarkMapper;
