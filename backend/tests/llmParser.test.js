'use strict';

const { parseJsonResponse, extractScore } = require('../utils/llmParser');

describe('LLM Parser Utility (llmParser.js)', () => {
    describe('parseJsonResponse', () => {
        it('debe parsear un JSON válido plano', () => {
            const text = '{"reasoning": "Todo concuerda", "score": 0.95}';
            const parsed = parseJsonResponse(text);
            expect(parsed).toEqual({ reasoning: 'Todo concuerda', score: 0.95 });
        });

        it('debe parsear un JSON rodeado de bloques de código markdown', () => {
            const text = '```json\n{\n  "reasoning": "Prueba",\n  "score": 1.0\n}\n```';
            const parsed = parseJsonResponse(text);
            expect(parsed).toEqual({ reasoning: 'Prueba', score: 1.0 });
        });

        it('debe retornar null para entradas vacías o nulas', () => {
            expect(parseJsonResponse(null)).toBeNull();
            expect(parseJsonResponse('')).toBeNull();
        });

        it('debe retornar null para JSON malformado', () => {
            const text = '{"reasoning": "Falta cerrar llave"';
            expect(parseJsonResponse(text)).toBeNull();
        });
    });

    describe('extractScore', () => {
        it('debe extraer el score directamente de un JSON válido', () => {
            const text = '{"reasoning": "Correcto", "score": 0.8}';
            expect(extractScore(text)).toBe(0.8);
        });

        it('debe extraer el score de un JSON con markdown', () => {
            const text = '```json\n{"reasoning": "Correcto", "score": 0.0}\n```';
            expect(extractScore(text)).toBe(0.0);
        });

        it('debe usar fallback 1 si el JSON es inválido pero tiene propiedad score con regex', () => {
            const text = 'El análisis falló pero el score: 0.75 y otros datos.';
            expect(extractScore(text)).toBe(0.75);
        });

        it('debe usar fallback 2 si no hay propiedad score pero hay un decimal suelto en el texto', () => {
            const text = 'El resultado de la métrica RAGAS es 0.9 en general.';
            expect(extractScore(text)).toBe(0.9);
        });

        it('debe usar fallback 3 si el texto empieza con un número entero o decimal', () => {
            const text = '1.0 porque todo está perfecto.';
            expect(extractScore(text)).toBe(1.0);
        });

        it('debe devolver 0.5 como fallback neutro si no encuentra ningún número o es inválido', () => {
            const text = 'No se puede determinar ningún score de fidelidad.';
            expect(extractScore(text)).toBe(0.5);
        });

        it('debe ignorar valores numéricos fuera del rango 0 a 1', () => {
            const text = 'El puntaje es 5.5 (fuera de rango).';
            expect(extractScore(text)).toBe(0.5); // Debería caer al fallback neutro de 0.5
        });
    });
});
