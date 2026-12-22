/**
 * @file Benchmark.js
 * @description Entidades de dominio para representar Casos de Prueba (TestCase) y Conjuntos de Pruebas (Benchmark).
 *   Aseguran la validez de los datos (invariantes del dominio) de forma aislada.
 */

'use strict';

class TestCase {
    /**
     * Crea un TestCase y asegura sus invariantes.
     *
     * @param {string} id - Identificador único
     * @param {string} question - Pregunta de la prueba (obligatoria)
     * @param {string} groundTruth - Respuesta ideal/de referencia (obligatoria)
     * @param {string|null} [sourceRagName=null] - Nombre del RAG origen (si es community)
     */
    constructor(id, question, groundTruth, sourceRagName = null) {
        if (!id || typeof id !== 'string' || id.trim() === '') {
            throw new Error('El TestCase requiere un identificador (id) válido.');
        }
        if (!question || typeof question !== 'string' || question.trim() === '') {
            throw new Error(`El TestCase ${id} no tiene una pregunta válida.`);
        }
        if (!groundTruth || typeof groundTruth !== 'string' || groundTruth.trim() === '') {
            throw new Error(`El TestCase ${id} no tiene una respuesta ideal (ground_truth) definida. Esta respuesta es estrictamente requerida para la evaluación RAGAS.`);
        }

        this.id = id.trim();
        this.question = question.trim();
        this.groundTruth = groundTruth.trim();
        this.sourceRagName = sourceRagName ? String(sourceRagName).trim() : null;
    }

    /**
     * Método fábrica estático (`new(data)` en UML) para instanciar un TestCase.
     * Soporta tanto argumentos posicionales como un objeto de datos.
     */
    static new(idOrData, question, groundTruth, sourceRagName = null) {
        if (idOrData && typeof idOrData === 'object' && !Array.isArray(idOrData)) {
            return new TestCase(
                idOrData.id,
                idOrData.question,
                idOrData.groundTruth ?? idOrData.ground_truth ?? idOrData.idealAnswer,
                idOrData.sourceRagName ?? idOrData.source_rag_name ?? null
            );
        }
        return new TestCase(idOrData, question, groundTruth, sourceRagName);
    }

    /**
     * Retorna un objeto plano para la base de datos o transporte.
     * @returns {Object}
     */
    toJSON() {
        const json = {
            id: this.id,
            question: this.question,
            ground_truth: this.groundTruth,
        };
        if (this.sourceRagName) {
            json.source_rag_name = this.sourceRagName;
        }
        return json;
    }
}

class Benchmark {
    /**
     * Representa la colección de test cases de un nodo RAG/Factory.
     *
     * @param {Array<TestCase>} testCases - Lista de instancias TestCase de dominio
     * @param {Array<object>} [community=[]] - Referencias comunitarias [{ id, sourceRagId, sourceRagName, importedAt }]
     */
    constructor(testCases = [], community = []) {
        if (!Array.isArray(testCases)) {
            throw new Error('Los test cases del benchmark deben ser un arreglo.');
        }

        testCases.forEach((tc, idx) => {
            if (!(tc instanceof TestCase)) {
                throw new Error(`El elemento en el índice ${idx} no es una instancia válida de TestCase.`);
            }
        });

        this.testCases = testCases;
        this.community = community || [];

        if (this.testCases.length === 0 && this.community.length === 0) {
            throw new Error('El Benchmark debe contener al menos un TestCase o una referencia comunitaria.');
        }
    }

    /**
     * Método fábrica estático (`new(data)` en UML) para instanciar un Benchmark.
     */
    static new(testCasesOrData = [], community = []) {
        if (testCasesOrData && typeof testCasesOrData === 'object' && !Array.isArray(testCasesOrData)) {
            const rawTestCases = testCasesOrData.testCases || testCasesOrData.test_cases || [];
            const mappedCases = rawTestCases.map((tc) => (tc instanceof TestCase ? tc : TestCase.new(tc)));
            return new Benchmark(mappedCases, testCasesOrData.community || community);
        }
        return new Benchmark(testCasesOrData, community);
    }

    /**
     * Recupera el Benchmark asociado a un RAG delegando en BenchmarkRepository.
     * @param {string} ragId
     * @returns {Promise<Benchmark|null>}
     */
    static async findByRagId(ragId) {
        const BenchmarkRepository = require('../repositories/BenchmarkRepository');
        return BenchmarkRepository.getBenchmarkByRagId(ragId);
    }

    /**
     * Retorna la colección en formato plano esperado por la BD.
     * @returns {Object}
     */
    toJSON() {
        return {
            test_cases: this.testCases.map(tc => tc.toJSON()),
            community: this.community,
        };
    }
}

module.exports = {
    TestCase,
    Benchmark
};
