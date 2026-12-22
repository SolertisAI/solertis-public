'use strict';

/**
 * @file MandatoryRagScopeWrapper.js
 * @description Capa obligatoria de aislamiento lógico multi-tenant para Neo4j (§3 del Plan):
 *   1. Exige `ragId` no vacío en TODA lectura, escritura o borrado Cypher.
 *   2. Prohíbe concatenar literales `rag_id = '...'` y exige parámetro vinculado `$ragId` o `$rag_id`.
 *   3. Impone timeout estricto de transacción (`defaultTimeoutMs = 12000`, techo `15000` ms)
 *      para cortar consultas mal formadas o costosas antes de degradar la instancia compartida.
 *   4. Crea de forma idempotente los índices de propiedad sobre `rag_id` (`:Dato`, `:Fuente`, `:Concepto`)
 *      evitando *full node scans* en entornos multi-tenant (`aura_personal` y `render_community`).
 */

const neo4j = require('neo4j-driver');
const Neo4jHelper = require('../Neo4jHelper');
const { neo4jTenantRouter } = require('./Neo4jTenantRouter');

const DEFAULT_TX_TIMEOUT_MS = 12000;
const MAX_TX_TIMEOUT_MS = 15000;

// Detecta concatenación insegura de literales en filtros rag_id (ej: rag_id = 'abc' o rag_id: "abc")
const UNSAFE_RAG_ID_LITERAL_REGEX = /\brag_id\s*(?:=|:)\s*['"`]/i;
// Verifica presencia del parámetro vinculado $ragId o $rag_id en el Cypher
const BOUND_RAG_ID_PARAM_REGEX = /\$(?:ragId|rag_id)\b/;

class MandatoryRagScopeWrapper {
  /**
   * @param {object} [deps]
   */
  constructor(deps = {}) {
    this.neo4jHelper = deps.neo4jHelper || Neo4jHelper;
    this.router = deps.router || neo4jTenantRouter;
    this._indexedTargets = new Set();
  }

  /**
   * Valida estáticamente que la query Cypher cumpla las invariantes de aislamiento multi-tenant.
   *
   * @param {string} ragId
   * @param {string} cypher
   */
  assertTenantScopedQuery(ragId, cypher) {
    const cleanRagId = String(ragId || '').trim();
    if (!cleanRagId) {
      const err = new Error('Aislamiento multi-tenant violado: ragId es obligatorio en toda operación Neo4j.');
      err.statusCode = 400;
      err.code = 'MANDATORY_RAG_ID_MISSING';
      throw err;
    }

    if (!cypher || typeof cypher !== 'string' || !cypher.trim()) {
      const err = new Error('La consulta Cypher no puede estar vacía.');
      err.statusCode = 400;
      err.code = 'EMPTY_CYPHER_QUERY';
      throw err;
    }

    if (UNSAFE_RAG_ID_LITERAL_REGEX.test(cypher)) {
      const err = new Error(
        'Aislamiento multi-tenant violado: prohibido concatenar literales para rag_id; use $ragId o $rag_id.'
      );
      err.statusCode = 400;
      err.code = 'UNSAFE_RAG_ID_LITERAL';
      throw err;
    }

    if (!BOUND_RAG_ID_PARAM_REGEX.test(cypher)) {
      const err = new Error(
        'Aislamiento multi-tenant violado: la consulta Cypher debe filtrar explícitamente con $ragId o $rag_id.'
      );
      err.statusCode = 400;
      err.code = 'MISSING_RAG_SCOPE_PARAMETER';
      throw err;
    }

    return cleanRagId;
  }

  /**
   * Ejecuta una consulta Cypher parametrizada inyectando forzosamente `{ ragId, rag_id }`
   * y aplicando timeout de transacción (`<= 15s`).
   *
   * @param {string|object} targetDbOrCreds - `'aura_personal' | 'render_community'` o `{ uri, user, password }`
   * @param {string} ragId
   * @param {string} cypher
   * @param {object} [params={}]
   * @param {{ readOnly?: boolean, timeoutMs?: number }} [opts={}]
   */
  async executeScoped(targetDbOrCreds, ragId, cypher, params = {}, opts = {}) {
    const cleanRagId = this.assertTenantScopedQuery(ragId, cypher);
    const readOnly = Boolean(opts.readOnly);
    if (readOnly) {
      this.neo4jHelper.assertReadOnlyCypher(cypher);
    }

    const timeoutMs = Math.min(
      Math.max(500, Number(opts.timeoutMs) || DEFAULT_TX_TIMEOUT_MS),
      MAX_TX_TIMEOUT_MS
    );

    const creds =
      typeof targetDbOrCreds === 'string'
        ? targetDbOrCreds === 'aura_personal'
          ? this.router.getAuraPersonalCredentials()
          : this.router.getRenderCommunityCredentials()
        : targetDbOrCreds;

    // Sobrescribir cualquier intento de inyectar un ragId distinto en params
    const boundParams = {
      ...params,
      ragId: cleanRagId,
      rag_id: cleanRagId,
    };

    const { driver, session } = this.neo4jHelper.createConnection(creds);
    try {
      const work = (tx) => tx.run(cypher, boundParams);
      if (readOnly && typeof session.executeRead === 'function') {
        return await session.executeRead(work, { timeout: timeoutMs });
      }
      if (!readOnly && typeof session.executeWrite === 'function') {
        return await session.executeWrite(work, { timeout: timeoutMs });
      }
      return await session.run(cypher, boundParams, { timeout: timeoutMs });
    } finally {
      if (session && typeof session.close === 'function') {
        await session.close();
      }
      void driver;
    }
  }

  /**
   * Crea de forma idempotente los índices sobre `rag_id` y el constraint de idempotencia Outbox
   * en una instancia Neo4j multi-tenant para evitar *full scans*.
   */
  async ensureTenantIndexes(targetDbOrCreds) {
    const creds =
      typeof targetDbOrCreds === 'string'
        ? targetDbOrCreds === 'aura_personal'
          ? this.router.getAuraPersonalCredentials()
          : this.router.getRenderCommunityCredentials()
        : targetDbOrCreds;

    const cacheKey = `${creds.uri}:${creds.database || ''}`;
    if (this._indexedTargets.has(cacheKey)) {
      return { ensured: true, cached: true };
    }

    const { session } = this.neo4jHelper.createConnection(creds);
    const ddlStatements = [
      'CREATE CONSTRAINT dato_rag_hash_unique IF NOT EXISTS FOR (d:DatoRAG) REQUIRE (d.rag_id, d.content_hash) IS UNIQUE',
      'CREATE INDEX dato_rag_id_idx IF NOT EXISTS FOR (d:Dato) ON (d.rag_id)',
      'CREATE INDEX datarag_rag_id_idx IF NOT EXISTS FOR (d:DatoRAG) ON (d.rag_id)',
      'CREATE INDEX fuente_rag_id_idx IF NOT EXISTS FOR (f:Fuente) ON (f.rag_id)',
      'CREATE INDEX concepto_rag_id_idx IF NOT EXISTS FOR (c:Concepto) ON (c.rag_id)',
    ];

    try {
      for (const stmt of ddlStatements) {
        await session.run(stmt);
      }
      this._indexedTargets.add(cacheKey);
      return { ensured: true, cached: false };
    } finally {
      if (session && typeof session.close === 'function') {
        await session.close();
      }
    }
  }
}

const mandatoryRagScopeWrapper = new MandatoryRagScopeWrapper();

module.exports = {
  MandatoryRagScopeWrapper,
  mandatoryRagScopeWrapper,
  DEFAULT_TX_TIMEOUT_MS,
  MAX_TX_TIMEOUT_MS,
};
