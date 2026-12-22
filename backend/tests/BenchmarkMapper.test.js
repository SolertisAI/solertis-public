/**
 * @file BenchmarkMapper.test.js
 * @description Pruebas unitarias para el mapeador de dominio BenchmarkMapper.
 */

'use strict';

const BenchmarkMapper = require('../domain/BenchmarkMapper');
const { Benchmark, TestCase } = require('../domain/Benchmark');

describe('BenchmarkMapper', () => {
    test('debe mapear un arreglo de casos de prueba del frontend (idealAnswer) a un Benchmark de dominio', () => {
        const rawFront = [
            { id: 'tc1', question: '¿Cuál es el capital de Francia?', idealAnswer: 'París' },
            { id: 'tc2', question: '¿Cuánto es 2+2?', idealAnswer: '4' }
        ];

        const benchmark = BenchmarkMapper.toDomain(rawFront);
        expect(benchmark).toBeInstanceOf(Benchmark);
        expect(benchmark.testCases).toHaveLength(2);
        
        expect(benchmark.testCases[0]).toBeInstanceOf(TestCase);
        expect(benchmark.testCases[0].id).toBe('tc1');
        expect(benchmark.testCases[0].question).toBe('¿Cuál es el capital de Francia?');
        expect(benchmark.testCases[0].groundTruth).toBe('París');
    });

    test('debe mapear datos del formato de base de datos (ground_truth) a un Benchmark de dominio', () => {
        const rawDB = {
            test_cases: [
                { id: 'tc1', question: '¿Cuál es el capital de Francia?', ground_truth: 'París' }
            ]
        };

        const benchmark = BenchmarkMapper.toDomain(rawDB);
        expect(benchmark).toBeInstanceOf(Benchmark);
        expect(benchmark.testCases).toHaveLength(1);
        expect(benchmark.testCases[0].groundTruth).toBe('París');
    });

    test('debe fallar si los datos del benchmark no contienen casos de prueba válidos o están vacíos', () => {
        expect(() => BenchmarkMapper.toDomain(null)).toThrow();
        expect(() => BenchmarkMapper.toDomain({})).toThrow();
        expect(() => BenchmarkMapper.toDomain([])).toThrow();
    });

    test('debe fallar si algún caso de prueba no posee pregunta o respuesta ideal/ground_truth', () => {
        const invalidFront = [
            { id: 'tc1', question: '', idealAnswer: 'París' }
        ];
        expect(() => BenchmarkMapper.toDomain(invalidFront)).toThrow();

        const missingTruth = [
            { id: 'tc1', question: '¿Qué es RAG?', idealAnswer: '  ' }
        ];
        expect(() => BenchmarkMapper.toDomain(missingTruth)).toThrow();
    });

    test('debe generar ids automáticos si no se proporcionan', () => {
        const rawFront = [
            { question: '¿Qué es RAG?', idealAnswer: 'Retrieval Augmented Generation' }
        ];
        const benchmark = BenchmarkMapper.toDomain(rawFront);
        expect(benchmark.testCases[0].id).toMatch(/^tc_/);
    });
});
