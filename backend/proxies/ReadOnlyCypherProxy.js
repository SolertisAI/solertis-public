'use strict';

/**
 * @file ReadOnlyCypherProxy.js
 * @description Protection Proxy para consultas Cypher de solo lectura (CU12).
 *
 * Responsabilidades:
 * - Intercepta toda consulta Cypher antes de tocar Neo4j.
 * - Verifica mediante `CypherGeneratorService.isReadOnly` que no existan cláusulas
 *   de escritura (`CREATE`, `MERGE`, `SET`, `DELETE`, `REMOVE`, `DETACH`, `DROP`, `FOREACH`, etc.).
 * - Verifica mediante `CypherGeneratorService.hasRagIdFilter` el aislamiento multi-tenant (`$ragId`).
 * - Registra todo bloqueo en `mcp_security_audit_log` (esquema Fase 1a:
 *   `rag_id`, `user_id`, `session_id`, `event_type`, `blocked_reason`, `target_url`, `ip_address`, `metadata`).
 * - Delega la ejecución segura en `Neo4jHelper.runReadOnlyQuery`.
 */

const defaultNeo4jHelper = require('../services/Neo4jHelper');
const defaultCypherValidator = require('../services/llm/CypherGeneratorService');
const defaultSupabase = require('../lib/supabase');
const defaultLogger = require('../lib/logger');

class ReadOnlyCypherProxy {
  /**
   * @param {object} [options]
   * @param {object} [options.neo4jHelper]
   * @param {object} [options.cypherValidator]
   * @param {object} [options.supabaseClient]
   * @param {object} [options.logger]
   */
  constructor(options = {}) {
    this.neo4jHelper = options.neo4jHelper || defaultNeo4jHelper;
    this.cypherValidator = options.cypherValidator || defaultCypherValidator;
    this.supabase = options.supabaseClient || defaultSupabase;
    this.logger = options.logger || defaultLogger;
  }

  /**
   * Valida que la consulta Cypher sea estrictamente de solo lectura y esté
   * acotada al tenant `$ragId`. Persiste cualquier bloqueo en `mcp_security_audit_log`.
   *
   * @param {string} query
   * @param {object} [auditCtx]
   * @param {string|null} [auditCtx.ragId]
   * @param {string|null} [auditCtx.userId]
   * @param {string|null} [auditCtx.sessionId]
   * @param {string|null} [auditCtx.ipAddress]
   * @returns {Promise<void>}
   */
  async assertReadOnly(query, auditCtx = {}) {
    if (!query || typeof query !== 'string' || !query.trim()) {
      const err = new Error('Consulta Cypher vacía o inválida.');
      err.statusCode = 400;
      err.code = 'INVALID_CYPHER_QUERY';
      throw err;
    }

    if (!this.cypherValidator.isReadOnly(query)) {
      const reason = 'Consulta rechazada: se detectaron operaciones de escritura.';
      await this._recordSecurityAudit({
        ragId: auditCtx.ragId || null,
        userId: auditCtx.userId || null,
        sessionId: auditCtx.sessionId || null,
        ipAddress: auditCtx.ipAddress || null,
        eventType: 'cypher_write_blocked',
        blockedReason: reason,
        metadata: {
          tool_name: 'run_cypher',
          query_excerpt: query.slice(0, 500),
        },
      });
      const err = new Error(reason);
      err.statusCode = 400;
      err.code = 'CYPHER_WRITE_BLOCKED';
      throw err;
    }

    if (!this.cypherValidator.hasRagIdFilter(query)) {
      const reason = 'Consulta rechazada: falta filtro de aislamiento por rag_id ($ragId).';
      await this._recordSecurityAudit({
        ragId: auditCtx.ragId || null,
        userId: auditCtx.userId || null,
        sessionId: auditCtx.sessionId || null,
        ipAddress: auditCtx.ipAddress || null,
        eventType: 'other',
        blockedReason: reason,
        metadata: {
          tool_name: 'run_cypher',
          violation: 'missing_rag_id_filter',
          query_excerpt: query.slice(0, 500),
        },
      });
      const err = new Error(reason);
      err.statusCode = 400;
      err.code = 'CYPHER_RAG_ID_REQUIRED';
      throw err;
    }
  }

  /**
   * Valida y ejecuta una consulta Cypher en modo solo lectura contra Neo4j,
   * formateando los registros al formato plano de dominio.
   *
   * @param {object} credentials - Credenciales Neo4j del RAG
   * @param {string} ragId - Identificador del RAG (inyectado como `$ragId`)
   * @param {string} query - Consulta Cypher
   * @param {object} [auditCtx] - Contexto para auditoría (`userId`, `sessionId`, `ipAddress`)
   * @returns {Promise<{ results: object[], count: number }>}
   */
  async executeSafeCypher(credentials, ragId, query, auditCtx = {}) {
    await this.assertReadOnly(query, { ...auditCtx, ragId });

    const records = await this.neo4jHelper.runReadOnlyQuery(credentials, query, { ragId });

    const results = [];
    for (const record of records || []) {
      const row = {};
      if (typeof record.forEach === 'function') {
        record.forEach((value, key) => {
          row[key] = this.cypherValidator.formatValue(value);
        });
      } else if (record && typeof record === 'object') {
        for (const [key, value] of Object.entries(record)) {
          row[key] = this.cypherValidator.formatValue(value);
        }
      }
      results.push(row);
    }

    return { results, count: results.length };
  }

  /**
   * Persiste un intento bloqueado en `mcp_security_audit_log`.
   * Columnas alineadas con `20261122_phase1a_expand_tables_and_columns.sql`.
   * @private
   */
  async _recordSecurityAudit({
    ragId = null,
    userId = null,
    sessionId = null,
    eventType = 'cypher_write_blocked',
    blockedReason = 'Cypher mutation blocked',
    ipAddress = null,
    metadata = {},
  }) {
    try {
      const { error } = await this.supabase
        .from('mcp_security_audit_log')
        .insert({
          rag_id: ragId || null,
          user_id: userId || null,
          session_id: sessionId || null,
          event_type: eventType,
          blocked_reason: String(blockedReason).slice(0, 1000),
          target_url: null,
          ip_address: ipAddress || null,
          metadata: metadata || {},
        });

      if (error) {
        this.logger.warn(
          { err: error, eventType, ragId },
          '[ReadOnlyCypherProxy] No se pudo persistir auditoría en mcp_security_audit_log'
        );
      }
    } catch (err) {
      this.logger.warn(
        { err, eventType, ragId },
        '[ReadOnlyCypherProxy] Excepción al persistir auditoría en mcp_security_audit_log'
      );
    }
  }
}

const readOnlyCypherProxy = new ReadOnlyCypherProxy();

module.exports = {
  ReadOnlyCypherProxy,
  readOnlyCypherProxy,
};
