'use strict';

const { isReadOnly, hasRagIdFilter, formatValue, retrieveCypherContext } = require('../services/llm/CypherGeneratorService');
const LLMHelper = require('../services/LLMHelper');
const Neo4jHelper = require('../services/Neo4jHelper');

jest.mock('../services/LLMHelper');
jest.mock('../services/Neo4jHelper');

describe('Cypher Generator Service (CypherGeneratorService.js)', () => {
    beforeEach(() => {
        jest.clearAllMocks();
    });

    describe('isReadOnly', () => {
        it('debe permitir consultas de sólo lectura (MATCH, RETURN, WITH, etc.)', () => {
            const q1 = 'MATCH (d:Dato {rag_id: $ragId}) RETURN d.content';
            const q2 = 'MATCH (d:Dato)-[:REFIERE_A]->(c:Concepto) WHERE d.rag_id = $ragId RETURN d, c LIMIT 10';
            expect(isReadOnly(q1)).toBe(true);
            expect(isReadOnly(q2)).toBe(true);
        });

        it('debe bloquear consultas con CREATE', () => {
            const q = 'MATCH (d) CREATE (d2:Dato {name: "test"})';
            expect(isReadOnly(q)).toBe(false);
        });

        it('debe bloquear consultas con MERGE', () => {
            const q = 'MERGE (d:Dato {name: "test"}) RETURN d';
            expect(isReadOnly(q)).toBe(false);
        });

        it('debe bloquear consultas con DELETE o DETACH DELETE', () => {
            const q = 'MATCH (d:Dato {rag_id: $ragId}) DETACH DELETE d';
            expect(isReadOnly(q)).toBe(false);
        });

        it('debe bloquear consultas con SET', () => {
            const q = 'MATCH (d:Dato) SET d.content = "hack"';
            expect(isReadOnly(q)).toBe(false);
        });

        it('debe ignorar palabras clave en comentarios', () => {
            const q = '// Este comentario tiene la palabra CREATE\nMATCH (d:Dato {rag_id: $ragId}) RETURN d';
            expect(isReadOnly(q)).toBe(true);
        });
    });

    describe('hasRagIdFilter', () => {
        it('debe validar positivamente si contiene rag_id y el parámetro $ragId', () => {
            const q = 'MATCH (d:Dato {rag_id: $ragId}) RETURN d';
            expect(hasRagIdFilter(q)).toBe(true);
        });

        it('debe rechazar si no contiene rag_id', () => {
            const q = 'MATCH (d:Dato) RETURN d';
            expect(hasRagIdFilter(q)).toBe(false);
        });

        it('debe rechazar si contiene rag_id pero no el parámetro $ragId', () => {
            const q = 'MATCH (d:Dato {rag_id: "algun-id-estatico"}) RETURN d';
            expect(hasRagIdFilter(q)).toBe(false);
        });
    });

    describe('formatValue', () => {
        it('debe formatear primitivos correctamente', () => {
            expect(formatValue('texto')).toBe('texto');
            expect(formatValue(123)).toBe('123');
            expect(formatValue(true)).toBe('true');
            expect(formatValue(null)).toBe('');
        });

        it('debe formatear nodos de Neo4j y omitir propiedad embedding', () => {
            const node = {
                labels: ['Dato'],
                properties: {
                    chunk_id: 'c1',
                    content: 'Contenido del chunk',
                    embedding: [0.1, 0.2, 0.3]
                }
            };
            const formatted = formatValue(node);
            expect(formatted).toContain('Nodo (Dato)');
            expect(formatted).toContain('c1');
            expect(formatted).toContain('Contenido del chunk');
            expect(formatted).not.toContain('embedding');
        });

        it('debe formatear relaciones de Neo4j', () => {
            const rel = {
                type: 'REFIERE_A',
                properties: {
                    score: 0.95
                }
            };
            const formatted = formatValue(rel);
            expect(formatted).toContain('Relación [:REFIERE_A]');
            expect(formatted).toContain('0.95');
        });

        it('debe formatear objetos genéricos', () => {
            const obj = {
                clave: 'valor',
                embedding: [1, 2]
            };
            const formatted = formatValue(obj);
            expect(formatted).toContain('valor');
            expect(formatted).not.toContain('embedding');
        });
    });

    describe('retrieveCypherContext', () => {
        it('debe orquestar la generación, validación, ejecución y formateo del contexto', async () => {
            LLMHelper.deepseekChat.mockResolvedValue('```cypher\nMATCH (d:Dato {rag_id: $ragId}) RETURN d.content AS content\n```');
            
            const mockRecords = [
                {
                    forEach: (callback) => {
                        callback('Contenido del chunk 1', 'content');
                    }
                },
                {
                    forEach: (callback) => {
                        callback('Contenido del chunk 2', 'content');
                    }
                }
            ];
            Neo4jHelper.runReadOnlyQuery.mockResolvedValue(mockRecords);

            const credentials = { uri: 'neo4j://localhost' };
            const modelConfig = { provider: 'gemini', model: 'gemini-2.5-flash', apiKey: 'key-123' };
            
            const result = await retrieveCypherContext(
                'rag-uuid',
                '¿Cuáles son las reglas?',
                credentials,
                { cypherInstructions: 'Usa d:Dato' },
                modelConfig
            );

            expect(LLMHelper.deepseekChat).toHaveBeenCalled();
            expect(Neo4jHelper.runReadOnlyQuery).toHaveBeenCalledWith(
                credentials,
                'MATCH (d:Dato {rag_id: $ragId}) RETURN d.content AS content',
                { ragId: 'rag-uuid' }
            );
            expect(result.contexts).toEqual([
                'content: Contenido del chunk 1',
                'content: Contenido del chunk 2'
            ]);
            expect(result.nodeIds).toEqual(['cypher_0', 'cypher_1']);
        });

        it('debe fallar si el modelo retorna una consulta insegura (mutación)', async () => {
            LLMHelper.deepseekChat.mockResolvedValue('CREATE (d:Dato {rag_id: $ragId})');
            const credentials = { uri: 'neo4j://localhost' };
            const modelConfig = { provider: 'gemini', model: 'gemini-2.5-flash', apiKey: 'key-123' };

            await expect(retrieveCypherContext(
                'rag-uuid',
                'Crear nodo',
                credentials,
                {},
                modelConfig
            )).rejects.toThrow('Consulta Cypher rechazada: Se detectaron operaciones de escritura prohibidas.');
        });
    });
});
