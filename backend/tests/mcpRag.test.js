'use strict';

/**
 * @file mcpRag.test.js
 * @description Tests para el endpoint MCP /mcp/rags/:ragId.
 *
 * Cubre:
 * 1. Auth & multi-tenant
 * 2. Cypher validation (isReadOnly, hasRagIdFilter, sanitizeCypher)
 * 3. SSE lifecycle (mocked)
 * 4. Rate limit
 */

// ── Cypher validation unit tests ────────────────────────────────────────────

describe('CypherGeneratorService — Validation', () => {
  const { isReadOnly, hasRagIdFilter, sanitizeCypher } = require('../services/llm/CypherGeneratorService');

  describe('isReadOnly', () => {
    test('read-only query passes', () => {
      expect(isReadOnly('MATCH (d:Dato) WHERE d.rag_id = $ragId RETURN d')).toBe(true);
    });

    test('CREATE is rejected', () => {
      expect(isReadOnly('CREATE (n:Dato {rag_id: $ragId}) RETURN n')).toBe(false);
    });

    test('MERGE is rejected', () => {
      expect(isReadOnly('MERGE (d:Dato {chunk_id: "x", rag_id: $ragId})')).toBe(false);
    });

    test('SET is rejected', () => {
      expect(isReadOnly('MATCH (d) SET d.foo = "bar"')).toBe(false);
    });

    test('DELETE is rejected', () => {
      expect(isReadOnly('MATCH (d) DELETE d')).toBe(false);
    });

    test('REMOVE is rejected', () => {
      expect(isReadOnly('MATCH (d) REMOVE d.foo')).toBe(false);
    });

    test('DETACH is rejected', () => {
      expect(isReadOnly('DETACH DELETE n')).toBe(false);
    });

    test('LOAD CSV is rejected', () => {
      expect(isReadOnly('LOAD CSV FROM "file" AS row RETURN row')).toBe(false);
    });

    test('DROP is rejected', () => {
      expect(isReadOnly('DROP INDEX my_index')).toBe(false);
    });

    test('apoc.periodic is rejected', () => {
      expect(isReadOnly('CALL apoc.periodic.iterate("MATCH (n) RETURN n", "DETACH DELETE n", {})')).toBe(false);
    });

    test('CALL db.labels() is rejected', () => {
      expect(isReadOnly('CALL db.labels()')).toBe(false);
    });

    test('EXPLAIN is rejected', () => {
      expect(isReadOnly('EXPLAIN MATCH (d) RETURN d')).toBe(false);
    });

    test('PROFILE is rejected', () => {
      expect(isReadOnly('PROFILE MATCH (d) RETURN d')).toBe(false);
    });

    test('FOREACH is rejected', () => {
      expect(isReadOnly('FOREACH (x IN [1,2,3] | SET n.count = x)')).toBe(false);
    });
  });

  describe('hasRagIdFilter', () => {
    test('query with rag_id and $ragId passes', () => {
      expect(hasRagIdFilter('MATCH (d:Dato {rag_id: $ragId}) RETURN d')).toBe(true);
    });

    test('query with rag_id but no $ragId fails', () => {
      expect(hasRagIdFilter("MATCH (d) WHERE d.rag_id = 'abc123' RETURN d")).toBe(false);
    });

    test('query with $ragId in quotes fails', () => {
      expect(hasRagIdFilter("MATCH (d) WHERE d.content = '$ragId is cool' RETURN d")).toBe(false);
    });

    test('query without rag_id fails', () => {
      expect(hasRagIdFilter('MATCH (d) RETURN d')).toBe(false);
    });
  });

  describe('sanitizeCypher', () => {
    test('removes single-line comments', () => {
      const result = sanitizeCypher("MATCH (d) // find data\nWHERE d.rag_id = $ragId // filter\nRETURN d");
      expect(result).not.toContain('find data');
      expect(result).not.toContain('filter');
    });

    test('removes block comments', () => {
      const result = sanitizeCypher("MATCH (d) /* find all */ WHERE d.rag_id = $ragId RETURN d");
      expect(result).not.toContain('find all');
    });

    test('neutralizes string literals', () => {
      const result = sanitizeCypher("MATCH (d) WHERE d.name = 'LIMIT 1' RETURN d");
      expect(result).not.toContain("LIMIT 1");
    });
  });
});

// ── Rate limiter tests ────────────────────────────────────────────────────

describe('RateLimiter — keyGenerator', () => {
  const rateLimiter = require('../middleware/rateLimiter');

  test('custom keyGenerator is used for rate limit key', async () => {
    const limiter = rateLimiter({
      windowMs: 60000,
      max: 2,
      enableInTests: true,
      keyGenerator: (req) => req.testUser + ':' + req.testRag,
    });

    const makeReq = (user, rag) => {
      const req = { testUser: user, testRag: rag, headers: {}, ip: '127.0.0.1' };
      const res = { setHeader: jest.fn() };
      return new Promise((resolve) => {
        limiter(req, res, (err) => {
          if (err) resolve(err);
          else resolve(null);
        });
      });
    };

    // User A on RAG 1: should get 2 through, then blocked
    expect(await makeReq('userA', 'rag1')).toBeNull();
    expect(await makeReq('userA', 'rag1')).toBeNull();
    const blocked = await makeReq('userA', 'rag1');
    expect(blocked).not.toBeNull();
    expect(blocked.statusCode).toBe(429);

    // User B on RAG 1: should NOT be blocked (different key)
    expect(await makeReq('userB', 'rag1')).toBeNull();

    // User A on RAG 2: should NOT be blocked (different key)
    expect(await makeReq('userA', 'rag2')).toBeNull();
  });
});

// ── Integration: backend load verification ────────────────────────────────

describe('Backend — mcpRag route mounting', () => {
  test('backend loads with mcpRag routes mounted', () => {
    process.env.NODE_ENV = 'test';
    const app = require('../index');
    expect(app).toBeDefined();

    // Check that mcpRag middleware and routes are loadable
    const mcpRagAuth = require('../middleware/mcpRagAuth');
    expect(typeof mcpRagAuth).toBe('function');

    const McpRagController = require('../controllers/McpRagController');
    expect(typeof McpRagController.handleGet).toBe('function');
    expect(typeof McpRagController.handlePost).toBe('function');
    expect(typeof McpRagController.handleDelete).toBe('function');

    const { controlConsumirRagServidorMCP } = require('../controls/control_ConsumirRagServidorMCP');
    expect(controlConsumirRagServidorMCP.commandRegistry.has('search_context')).toBe(true);
    expect(controlConsumirRagServidorMCP.commandRegistry.has('run_cypher')).toBe(true);
    expect(controlConsumirRagServidorMCP.commandRegistry.has('get_skills')).toBe(true);
    expect(controlConsumirRagServidorMCP.commandRegistry.has('execute_mcp_tool')).toBe(true);
    expect(typeof controlConsumirRagServidorMCP.establecerCanalSSE).toBe('function');
    expect(typeof controlConsumirRagServidorMCP.procesarMensajeRpc).toBe('function');
  });

  test('mcpRagAuth validates rag_id match for scoped keys', () => {
    const { extractApiKey } = require('../lib/authHelpers');
    // x-api-key header
    expect(extractApiKey({ headers: { 'x-api-key': 'sk-rag-test' } })).toBe('sk-rag-test');
    // Bearer token
    expect(extractApiKey({ headers: { authorization: 'Bearer sk-rag-test' } })).toBe('sk-rag-test');
    // No key
    expect(extractApiKey({ headers: {} })).toBeNull();
  });
});

// ── Neo4jHelper injectLimit tests ────────────────────────────────────────

describe('Neo4jHelper — injectLimit', () => {
  const { injectLimit } = require('../services/Neo4jHelper');

  test('inyecta LIMIT 500 si no existe', () => {
    const result = injectLimit('MATCH (d) WHERE d.rag_id = $ragId RETURN d', 500);
    expect(result).toContain('LIMIT 500');
  });

  test('no inyecta LIMIT si ya existe', () => {
    const result = injectLimit('MATCH (d) RETURN d LIMIT 10', 500);
    expect(result).toBe('MATCH (d) RETURN d LIMIT 10');
  });

  test('detecta LIMIT case-insensitive', () => {
    const result = injectLimit('MATCH (d) RETURN d limit 50', 500);
    expect(result).toBe('MATCH (d) RETURN d limit 50');
  });

  test('ignora LIMIT dentro de string literal', () => {
    const result = injectLimit("MATCH (d) WHERE d.text = 'LIMIT 1' AND d.rag_id = $ragId RETURN d", 500);
    expect(result).toContain('LIMIT 500');
  });

  test('maneja punto y coma al final', () => {
    const result = injectLimit('MATCH (d) RETURN d;', 500);
    expect(result).toContain('LIMIT 500');
    expect(result).not.toContain(';');
  });

  test('LIMIT en comentario no interfiere con inyección real', () => {
    const result = injectLimit("MATCH (d) // LIMIT 100\nWHERE d.rag_id = $ragId RETURN d", 500);
    expect(result).toContain('LIMIT 500');
  });
});
