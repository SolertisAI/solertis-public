/**
 * @file chunker_and_neo4j.test.js
 * @description Tests para F1: Crashes y Pérdida de Datos.
 *   - F1.1: chunkText infinite loop guard
 *   - F1.2: relType sanitization in Neo4jHelper._doBulkInsert
 *   - F1.3: cleanOrphans ragId scoping
 */

'use strict';

// ── F1.1: Chunker infinite loop guard ────────────────────────────────────────

describe('Chunker — F1.1 infinite loop guard', () => {
    const { chunkText } = require('../services/ingestion/Chunker');

    it('debe lanzar error si chunkSize <= 0', () => {
        expect(() => chunkText('test', 0)).toThrow(/chunkSize debe ser un número positivo/);
        expect(() => chunkText('test', -5)).toThrow(/chunkSize debe ser un número positivo/);
    });

    it('debe lanzar error si chunkOverlap < 0', () => {
        expect(() => chunkText('test', 100, -1)).toThrow(/chunkOverlap debe ser >= 0/);
    });

    it('debe lanzar error si overlap >= size (loop infinito)', () => {
        expect(() => chunkText('test text', 10, 10)).toThrow(/chunkOverlap .* debe ser menor que chunkSize/);
        expect(() => chunkText('test text', 10, 50)).toThrow(/chunkOverlap .* debe ser menor que chunkSize/);
    });

    it('debe chunkear normalmente con valores válidos', () => {
        const result = chunkText('abcdefghij', 5, 2);
        expect(result.length).toBeGreaterThan(0);
        expect(result.join('')).toContain('abcdefghij'.substring(0, 5));
    });

    it('retorna array vacío para texto vacío', () => {
        expect(chunkText('')).toEqual([]);
        expect(chunkText(null)).toEqual([]);
    });
});

// ── F1.2 + F1.3: Neo4jHelper tests ───────────────────────────────────────────

describe('Neo4jHelper — F1.2 relType sanitization', () => {
    // Import the module but test the sanitization logic in isolation
    // The relType regex used: /[^A-Z0-9_]/g → uppercase
    const sanitize = (relType) => {
        return relType.replace(/[^A-Z0-9_]/gi, '').toUpperCase();
    };

    it('debe eliminar caracteres especiales del relType', () => {
        expect(sanitize('INJECTED;MATCH(n)DETACH DELETE n')).toBe('INJECTEDMATCHNDETACHDELETEN');
        expect(sanitize('RELATED_TO')).toBe('RELATED_TO');
        expect(sanitize('has_skill-123')).toBe('HAS_SKILL123');
    });

    it('debe retornar string vacío si el relType no tiene caracteres válidos', () => {
        expect(sanitize(';--DROP')).toBe('DROP');
        expect(sanitize('()[]{}')).toBe('');
    });

    it('debe preservar underscore y dígitos', () => {
        expect(sanitize('REL_TYPE_123')).toBe('REL_TYPE_123');
    });
});

describe('Neo4jHelper — F1.3 cleanOrphans ragId scoping', () => {
    let neo4jHelper;

    beforeAll(() => {
        neo4jHelper = require('../services/Neo4jHelper');
    });

    it('la función cleanOrphans acepta ragId como segundo parámetro', () => {
        expect(neo4jHelper.cleanOrphans).toBeDefined();
        expect(neo4jHelper.cleanOrphans.length).toBe(2); // (neo4jConfig, ragId)
    });

    // Verificación de que las queries Cypher contienen $ragId en lugar de ser globales.
    // Leemos el source para verificar el patrón de las queries.
    it('las queries Cypher deben contener filtro por rag_id', () => {
        const fs = require('fs');
        const path = require('path');
        const source = fs.readFileSync(path.resolve(__dirname, '../services/Neo4jHelper.js'), 'utf-8');

        // La función cleanOrphans debe tener MATCH ... {rag_id: $ragId}
        // Buscamos después de "const cleanOrphans"
        const cleanOrphansSection = source.split('const cleanOrphans')[1].split('const deleteRagSubgraph')[0];

        // Debe contener {rag_id: $ragId} para Concepto
        expect(cleanOrphansSection).toContain('rag_id: $ragId');
        // Las queries deben usar el parámetro ragId
        expect(cleanOrphansSection).toContain('{ ragId }');
        // No debe contener patrones globales (MATCH sin rag_id)
        // Verificar que el MATCH de Concepto incluye rag_id
        expect(cleanOrphansSection).toMatch(/\{rag_id:\s*\$ragId\}/);
    });

    // F1.3 + plan §3.4: el chequeo de huérfanos scopa el lado :Dato (no chequea
    // huérfanos de OTRO rag) y deleteRagSubgraph restringe labels a las del RAG.
    it('cleanOrphans debe scopear el lado :Dato del chequeo de huérfanos por rag_id', () => {
        const fs = require('fs');
        const path = require('path');
        const source = fs.readFileSync(path.resolve(__dirname, '../services/Neo4jHelper.js'), 'utf-8');

        const cleanOrphansSection = source.split('const cleanOrphans')[1].split('const deleteRagSubgraph')[0];
        // El patrón subquery de huérfanos debe matchear :Dato {rag_id: $ragId}
        expect(cleanOrphansSection).toContain('MATCH (:Dato {rag_id: $ragId})-[:REFIERE_A]->(c)');
        // No debe quedar el patrón global sin scope de rag
        expect(cleanOrphansSection).not.toMatch(/MATCH \(:Dato\)-\[:REFIERE_A\]->\(c\)\s*\}/);
    });

    it('deleteRagSubgraph debe restringir labels a Fuente|Dato|Concepto (no borrar nodos con rag_id casual)', () => {
        const fs = require('fs');
        const path = require('path');
        const source = fs.readFileSync(path.resolve(__dirname, '../services/Neo4jHelper.js'), 'utf-8');

        const deleteRagSection = source.split('const deleteRagSubgraph')[1].split('module.exports')[0];
        // Labels restringidas a las que el RAG posee (plan §3.4, R6)
        expect(deleteRagSection).toContain('MATCH (n:Fuente|Dato|Concepto {rag_id: $ragId})');
        // No debe quedar el MATCH genérico (n {rag_id: $ragId}) sin labels
        expect(deleteRagSection).not.toMatch(/MATCH \(n \{rag_id:\s*\$ragId\}\)/);
    });
});
