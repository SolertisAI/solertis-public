'use strict';

/**
 * Tests unitarios para el aislamiento de índices vectoriales por dimensión en Neo4j (cierre DT1 código):
 * - Coexistencia de 384d (Edge AI) y 768d (Gemini) en la misma instancia Neo4j mediante etiquetas :Dato_<dim>
 * - Selección prioritaria de `dato_embeddings_<dim>` / `concepto_embeddings_<dim>` en vectorSearch
 * - Fallback transparente al índice legado `dato_embeddings` cuando aún no existe el sufijado
 * - Ingesta SQL dinámica en Neo4jSqlWriter sin hardcodear 3072 dimensiones
 */

const neo4j = require('neo4j-driver');
const Neo4jHelper = require('../services/Neo4jHelper');
const Neo4jSqlWriter = require('../services/vector-stores/Neo4jSqlWriter');

describe('Neo4j Dimension-Scoped Vector Indexes (DT1)', () => {
  const testConfig = {
    uri: 'neo4j+s://abc12345.databases.neo4j.io',
    user: 'neo4j',
    password: 'secret-password',
  };

  let mockSession;
  let mockDriver;
  let driverSpy;

  beforeEach(() => {
    mockSession = {
      run: jest.fn().mockResolvedValue({ records: [] }),
      close: jest.fn().mockResolvedValue(undefined),
    };
    mockDriver = {
      session: jest.fn(() => mockSession),
      verifyConnectivity: jest.fn().mockResolvedValue(true),
      close: jest.fn().mockResolvedValue(undefined),
    };
    driverSpy = jest.spyOn(neo4j, 'driver').mockReturnValue(mockDriver);
  });

  afterEach(async () => {
    await Neo4jHelper.closeAllDrivers();
    driverSpy.mockRestore();
  });

  test('helpers sanitizan dimensiones válidas y rechazan entradas maliciosas o fuera de rango', () => {
    expect(Neo4jHelper.sanitizeVectorDim(384)).toBe(384);
    expect(Neo4jHelper.sanitizeVectorDim('1536')).toBe(1536);
    expect(Neo4jHelper.sanitizeVectorDim(0)).toBeNull();
    expect(Neo4jHelper.sanitizeVectorDim(99999)).toBeNull();
    expect(Neo4jHelper.sanitizeVectorDim('384; DROP INDEX')).toBeNull();

    expect(Neo4jHelper.getDatoDimLabel(384)).toBe('Dato_384');
    expect(Neo4jHelper.getDatoVectorIndexName(768)).toBe('dato_embeddings_768');
    expect(Neo4jHelper.getConceptoVectorIndexName(384)).toBe('concepto_embeddings_384');
  });

  test('mergeChunksIdempotent etiqueta :Dato:Dato_384 y crea dato_embeddings_384 automáticamente para embeddings >= 64d', async () => {
    const vec384 = new Array(384).fill(0.05);
    await Neo4jHelper.mergeChunksIdempotent(testConfig, 'rag-edge-384', [
      { content: 'Chunk Edge AI 384d', embedding: vec384, source_id: 'src-edge' },
    ]);

    expect(mockSession.run).toHaveBeenCalledTimes(2);
    const mergeCypher = mockSession.run.mock.calls[0][0];
    const indexCypher = mockSession.run.mock.calls[1][0];

    expect(mergeCypher).toContain('SET d:Dato:Dato_384');
    expect(indexCypher).toContain('CREATE VECTOR INDEX dato_embeddings_384 IF NOT EXISTS');
    expect(indexCypher).toContain('FOR (d:Dato_384) ON (d.embedding)');
    expect(indexCypher).toContain('`vector.dimensions`: 384');
  });

  test('vectorSearch elige dato_embeddings_384 cuando coexiste con dato_embeddings_768 en la misma BD', async () => {
    const query384 = new Array(384).fill(0.1);

    mockSession.run.mockImplementation(async (cypher) => {
      if (cypher.includes('SHOW INDEXES')) {
        return {
          records: [
            {
              get: (k) => {
                if (k === 'name') return 'dato_embeddings_768';
                if (k === 'labelsOrTypes') return ['Dato_768'];
                return null;
              },
            },
            {
              get: (k) => {
                if (k === 'name') return 'dato_embeddings_384';
                if (k === 'labelsOrTypes') return ['Dato_384'];
                return null;
              },
            },
          ],
        };
      }
      if (cypher.includes("queryNodes('dato_embeddings_384'")) {
        return {
          records: [
            {
              get: (k) => (k === 'node' ? { properties: { chunk_id: 'c-384', content: 'Match 384' } } : 0.94),
            },
          ],
        };
      }
      return { records: [] };
    });

    const results = await Neo4jHelper.vectorSearch(testConfig, query384, 'rag-edge-384', 3, 'consulta');

    expect(results).toEqual([{ node: { chunk_id: 'c-384', content: 'Match 384' }, score: 0.94 }]);
    const executedQueries = mockSession.run.mock.calls.map((c) => c[0]);
    expect(executedQueries.some((q) => q.includes("queryNodes('dato_embeddings_384'"))).toBe(true);
    expect(executedQueries.some((q) => q.includes("queryNodes('dato_embeddings_768'"))).toBe(false);
  });

  test('vectorSearch hace fallback transparente a dato_embeddings legado si aún no existe dato_embeddings_768', async () => {
    const query768 = new Array(768).fill(0.02);

    mockSession.run.mockImplementation(async (cypher) => {
      if (cypher.includes('SHOW INDEXES')) {
        return {
          records: [
            {
              get: (k) => {
                if (k === 'name') return 'dato_embeddings';
                if (k === 'labelsOrTypes') return ['Dato'];
                return null;
              },
            },
          ],
        };
      }
      if (cypher.includes("queryNodes('dato_embeddings'")) {
        return {
          records: [
            {
              get: (k) => (k === 'node' ? { properties: { chunk_id: 'legacy-1', content: 'Legacy 768' } } : 0.89),
            },
          ],
        };
      }
      return { records: [] };
    });

    const results = await Neo4jHelper.vectorSearch(testConfig, query768, 'rag-legacy', 5, 'legacy');
    expect(results).toEqual([{ node: { chunk_id: 'legacy-1', content: 'Legacy 768' }, score: 0.89 }]);
  });

  test('Neo4jSqlWriter etiqueta con :Dato:Dato_<dim> y crea el índice con la dimensión real del modelo (sin 3072 fijo)', async () => {
    const emb768 = new Array(768).fill(0.01);
    const res = await Neo4jSqlWriter.insertSqlRecords(
      testConfig,
      'rag-sql-768',
      'Clientes PG',
      [{ chunkId: 'row-1', content: 'Cliente 1', tableName: 'clientes', rowData: { id: 1 }, embedding: emb768 }],
      'src-sql-1'
    );

    expect(res).toEqual({ nodesCreated: 1, sourceId: 'src-sql-1' });
    const queries = mockSession.run.mock.calls.map((c) => c[0]);
    expect(queries.some((q) => q.includes('CREATE (d:Dato:Dato_768'))).toBe(true);
    expect(queries.some((q) => q.includes('CREATE VECTOR INDEX dato_embeddings_768 IF NOT EXISTS'))).toBe(true);
    expect(queries.some((q) => q.includes('3072'))).toBe(false);
  });
});
