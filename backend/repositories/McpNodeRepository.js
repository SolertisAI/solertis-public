'use strict';

/**
 * @file McpNodeRepository.js
 * @description Repositorio compartido (CU07 + CU09) para `mcp_nodes` y `mcp_usage_log`.
 *
 * Extiende `BaseRepository` con proyección explícita (`defaultColumns`), paginación SQL real
 * mediante `.range(offset, offset + limit - 1)` (sin truncamiento silencioso a 1,000 filas)
 * e incremento atómico de métricas (`incrementMetricsAtomic`).
 */

const BaseRepository = require('./BaseRepository');
const logger = require('../lib/logger');

const PUBLIC_MCP_COLUMNS = [
  'id',
  'title',
  'description',
  'tags',
  'tool_name',
  'tool_description',
  'input_schema',
  'output_schema',
  'runtime',
  'price_per_call_cents',
  'creator_id',
  'creator_username',
  'visibility',
  'is_verified',
  'total_calls',
  'unique_users',
  'avg_response_ms',
  'created_at',
  'updated_at',
].join(', ');

const INVOCATION_MCP_COLUMNS = [
  PUBLIC_MCP_COLUMNS,
  // `endpoint_url` se excluye de las proyecciones públicas (no-owners/invitados),
  // pero es obligatorio para CU09 (POST /api/mcp/:id/invoke) → se añade explícitamente aquí.
  'endpoint_url',
  'timeout_ms',
  'is_active',
  'revenue_generated_cents',
].join(', ');

class McpNodeRepository extends BaseRepository {
  /**
   * @param {object} [options]
   * @param {object} [options.supabaseClient]
   */
  constructor(options = {}) {
    super('mcp_nodes', PUBLIC_MCP_COLUMNS);
    if (options.supabaseClient) {
      this.supabase = options.supabaseClient;
    }
  }

  /**
   * Busca un nodo MCP por ID. Retorna `null` si no existe (PGRST116).
   * @param {string} nodeId
   * @param {string} [fields]
   * @returns {Promise<object|null>}
   */
  async findById(nodeId, fields) {
    const selectFields = this._resolveFields(fields);
    const { data, error } = await this.supabase
      .from(this.table)
      .select(selectFields)
      .eq('id', nodeId)
      .single();

    if (error) {
      if (error.code === 'PGRST116') return null;
      this._throwIfError(error, `findById(${nodeId})`);
    }
    return data || null;
  }

  /**
   * Busca un nodo MCP con los campos necesarios para invocación (CU09).
   * @param {string} nodeId
   * @returns {Promise<object|null>}
   */
  async findByIdForInvocation(nodeId) {
    return this.findById(nodeId, INVOCATION_MCP_COLUMNS);
  }

  /**
   * Obtiene el `creator_id` de un nodo MCP (para OwnershipGuard).
   * @param {string} nodeId
   * @returns {Promise<string|null>}
   */
  async findCreatorId(nodeId) {
    const { data, error } = await this.supabase
      .from(this.table)
      .select('creator_id')
      .eq('id', nodeId)
      .single();

    if (error) {
      if (error.code === 'PGRST116') return null;
      this._throwIfError(error, `findCreatorId(${nodeId})`);
    }
    return data?.creator_id || null;
  }

  /**
   * Verifica si ya existe un nodo con el mismo `tool_name`.
   * @param {string} toolName
   * @param {string|null} [excludeNodeId=null]
   * @returns {Promise<boolean>}
   */
  async existsByToolName(toolName, excludeNodeId = null) {
    let query = this.supabase
      .from(this.table)
      .select('id')
      .eq('tool_name', toolName);

    if (excludeNodeId && typeof query.neq === 'function') {
      query = query.neq('id', excludeNodeId);
    }

    const { data, error } = typeof query.maybeSingle === 'function'
      ? await query.maybeSingle()
      : await query.single();

    if (error && error.code !== 'PGRST116') {
      this._throwIfError(error, `existsByToolName(${toolName})`);
    }
    return Boolean(data && data.id);
  }

  /**
   * Crea un nodo MCP y mapea violación de unicidad (`23505`) a HTTP 409.
   * @param {object} payload
   * @returns {Promise<object>}
   */
  async create(payload) {
    const { data, error } = await this.supabase
      .from(this.table)
      .insert(payload)
      .select(this.defaultColumns)
      .single();

    if (error) {
      if (error.code === '23505') {
        const conflictErr = new Error(`El tool_name "${payload.tool_name}" ya existe.`);
        conflictErr.statusCode = 409;
        conflictErr.code = 'TOOL_NAME_CONFLICT';
        throw conflictErr;
      }
      this._throwIfError(error, 'create');
    }
    return data;
  }

  /**
   * Actualiza un nodo MCP por ID retornando columnas públicas explícitas.
   * @param {string} nodeId
   * @param {object} updates
   * @returns {Promise<object>}
   */
  async update(nodeId, updates) {
    const { data, error } = await this.supabase
      .from(this.table)
      .update({ ...updates, updated_at: new Date().toISOString() })
      .eq('id', nodeId)
      .select(this.defaultColumns)
      .single();

    this._throwIfError(error, `update(${nodeId})`);
    return data;
  }

  /**
   * Elimina un nodo MCP por ID.
   * @param {string} nodeId
   * @returns {Promise<void>}
   */
  async delete(nodeId) {
    await this.deleteBy('id', nodeId);
  }

  /**
   * Listado paginado de nodos MCP públicos usando `.range(offset, offset + limit - 1)`.
   * Evita el truncamiento silencioso de PostgREST a 1,000 filas.
   *
   * @param {number} [limit=20]
   * @param {number} [offset=0]
   * @returns {Promise<{ rows: object[], total: number }>}
   */
  async findPublicPaginated(limit = 20, offset = 0) {
    const safeLimit = Math.min(Math.max(Number(limit) || 20, 1), 50);
    const safeOffset = Math.max(Number(offset) || 0, 0);

    let query = this.supabase
      .from(this.table)
      .select(this.defaultColumns, { count: 'exact' })
      .eq('visibility', 'public')
      .order('created_at', { ascending: false });

    if (typeof query.range === 'function') {
      query = query.range(safeOffset, safeOffset + safeLimit - 1);
    } else if (typeof query.limit === 'function') {
      query = query.limit(safeLimit);
    }

    const { data, count, error } = await query;
    this._throwIfError(error, 'findPublicPaginated');

    const rows = data || [];
    return {
      rows,
      total: typeof count === 'number' ? count : rows.length,
    };
  }

  /**
   * Búsqueda paginada de nodos MCP públicos con término previamente sanitizado.
   *
   * @param {string} safeTerm - Término sanitizado contra PostgREST Filter Injection
   * @param {number} [limit=20]
   * @param {number} [offset=0]
   * @returns {Promise<{ rows: object[], total: number }>}
   */
  async searchPublicPaginated(safeTerm, limit = 20, offset = 0) {
    const safeLimit = Math.min(Math.max(Number(limit) || 20, 1), 50);
    const safeOffset = Math.max(Number(offset) || 0, 0);

    let query = this.supabase
      .from(this.table)
      .select(this.defaultColumns, { count: 'exact' })
      .eq('visibility', 'public');

    if (safeTerm) {
      query = query.or(`title.ilike.%${safeTerm}%,tool_name.ilike.%${safeTerm}%`);
    }

    query = query.order('created_at', { ascending: false });

    if (typeof query.range === 'function') {
      query = query.range(safeOffset, safeOffset + safeLimit - 1);
    } else if (typeof query.limit === 'function') {
      query = query.limit(safeLimit);
    }

    const { data, count, error } = await query;
    this._throwIfError(error, 'searchPublicPaginated');

    const rows = data || [];
    return {
      rows,
      total: typeof count === 'number' ? count : rows.length,
    };
  }

  /**
   * Obtiene las últimas estadísticas de invocación de un nodo MCP.
   * @param {string} nodeId
   * @param {number} [limit=50]
   * @returns {Promise<object[]>}
   */
  async findRecentUsageStats(nodeId, limit = 50) {
    const safeLimit = Math.min(Math.max(Number(limit) || 50, 1), 100);
    const { data, error } = await this.supabase
      .from('mcp_usage_log')
      .select('status, duration_ms')
      .eq('mcp_node_id', nodeId)
      .order('created_at', { ascending: false })
      .limit(safeLimit);

    if (error) {
      logger.warn({ err: error, nodeId }, '[McpNodeRepository] No se pudieron leer usage_stats');
      return [];
    }
    return data || [];
  }

  /**
   * Registra una invocación gratuita (`price_per_call_cents === 0`) en `mcp_usage_log`
   * sin invocar RPCs financieras.
   *
   * @param {object} logData
   * @returns {Promise<string|null>} usageLogId
   */
  async createFreeUsageLog({
    mcpNodeId,
    callerUserId,
    callerRagId = null,
    sessionId = null,
    inputJson = {},
  }) {
    const row = {
      mcp_node_id: mcpNodeId,
      caller_rag_id: callerRagId || null,
      caller_user_id: callerUserId || null,
      input_json: inputJson || {},
      status: 'pending',
      charge_cents: 0,
      platform_fee_cents: 0,
      creator_earnings_cents: 0,
    };
    if (sessionId) {
      row.session_id = sessionId;
    }

    const { data, error } = await this.supabase
      .from('mcp_usage_log')
      .insert(row)
      .select('id')
      .single();

    if (error) {
      logger.warn({ err: error, mcpNodeId }, '[McpNodeRepository] Error insertando free usage log');
      return null;
    }
    return data?.id || null;
  }

  /**
   * Actualiza un `mcp_usage_log` tras invocación externa exitosa usando la RPC atómica
   * `atomic_complete_mcp_usage` (escrow MCP de 2 fases).
   *
   * @param {string} usageLogId
   * @param {object} details
   * @returns {Promise<{ settled: boolean, currentStatus: string|null }>}
   */
  async updateUsageLogSuccess(usageLogId, details = {}) {
    if (!usageLogId) {
      return { settled: false, currentStatus: null };
    }

    const {
      outputJson,
      durationMs,
      inputJson = null,
      platformFeeCents = null,
      creatorEarningsCents = null,
    } = details;

    const rpcRes = await this.supabase.rpc('atomic_complete_mcp_usage', {
      p_usage_log_id: usageLogId,
      p_output_json: outputJson ?? null,
      p_duration_ms: durationMs ?? null,
      p_input_json: inputJson === undefined ? null : inputJson,
      p_platform_fee_cents: platformFeeCents === undefined ? null : platformFeeCents,
      p_creator_earnings_cents: creatorEarningsCents === undefined ? null : creatorEarningsCents,
    });

    const data = rpcRes?.data;
    const error = rpcRes?.error;

    if (error) {
      logger.warn({ err: error, usageLogId }, '[McpNodeRepository] Error ejecutando atomic_complete_mcp_usage');
      return { settled: false, currentStatus: null };
    }

    return {
      settled: Boolean(data?.settled),
      currentStatus: data?.current_status || null,
    };
  }

  /**
   * Obtiene holds `pending` en `mcp_usage_log` cuyo `expires_at` ya expiró.
   *
   * @param {number} [limit=100]
   * @returns {Promise<object[]>}
   */
  async findExpiredPendingUsageLogs(limit = 100) {
    const safeLimit = Math.min(Math.max(Number(limit) || 100, 1), 500);
    const nowIso = new Date().toISOString();

    const { data, error } = await this.supabase
      .from('mcp_usage_log')
      .select('id, mcp_node_id, caller_user_id, charge_cents, expires_at')
      .eq('status', 'pending')
      .lt('expires_at', nowIso)
      .order('expires_at', { ascending: true })
      .limit(safeLimit);

    if (error) {
      logger.error({ err: error }, '[McpNodeRepository] Error consultando mcp_usage_log pending expirados');
      throw error;
    }

    return data || [];
  }

  /**
   * Reembolsa atómicamente un hold de `mcp_usage_log` invocando `atomic_mcp_refund`.
   *
   * @param {string} usageLogId
   * @param {string} reason
   * @returns {Promise<{ refunded: boolean }>}
   */
  async refundUsageLogAtomic(usageLogId, reason) {
    if (!usageLogId) return { refunded: false };

    const rpcRes = await this.supabase.rpc('atomic_mcp_refund', {
      p_usage_log_id: usageLogId,
      p_error_message: String(reason || 'Hold MCP expirado').slice(0, 1000),
    });

    const error = rpcRes?.error || null;
    if (error) {
      logger.error({ err: error, usageLogId }, '[McpNodeRepository] Error ejecutando atomic_mcp_refund');
      throw error;
    }

    return { refunded: true };
  }

  /**
   * Marca un `mcp_usage_log` gratuito como fallido sin disparar reembolso financiero.
   */
  async markUsageLogFailed(usageLogId, errorMessage) {
    if (!usageLogId) return;

    const { error } = await this.supabase
      .from('mcp_usage_log')
      .update({
        status: 'error',
        error_message: String(errorMessage || 'External execution failed').slice(0, 1000),
      })
      .eq('id', usageLogId);

    if (error) {
      logger.warn({ err: error, usageLogId }, '[McpNodeRepository] Error marcando mcp_usage_log como error');
    }
  }

  /**
   * Incrementa atómicamente `total_calls` y `revenue_generated_cents` en `mcp_nodes`.
   * Intenta primero la RPC `atomic_increment_mcp_metrics`; si aún no está desplegada
   * en BD, aplica fallback seguro de compatibilidad.
   *
   * @param {string} mcpNodeId
   * @param {number} [revenueDeltaCents=0]
   * @param {object|null} [currentNode=null]
   * @returns {Promise<{ atomic: boolean }>}
   */
  async incrementMetricsAtomic(mcpNodeId, revenueDeltaCents = 0, currentNode = null) {
    const delta = Math.max(0, Number(revenueDeltaCents) || 0);

    try {
      const rpcRes = await this.supabase.rpc('atomic_increment_mcp_metrics', {
        p_mcp_node_id: mcpNodeId,
        p_revenue_delta_cents: delta,
      });

      const rpcError = rpcRes?.error || null;
      if (!rpcError) {
        return { atomic: true };
      }

      const msg = String(rpcError.message || '');
      const isMissingRpc =
        rpcError.code === '42883' ||
        rpcError.code === 'PGRST202' ||
        msg.includes('does not exist') ||
        msg.includes('Could not find the function');

      if (!isMissingRpc) {
        logger.warn({ err: rpcError, mcpNodeId }, '[McpNodeRepository] Error en atomic_increment_mcp_metrics');
        return { atomic: false };
      }
    } catch (err) {
      logger.warn({ err, mcpNodeId }, '[McpNodeRepository] Excepción en atomic_increment_mcp_metrics');
    }

    // Fallback seguro mientras la RPC v2 no esté desplegada en LIVE
    if (currentNode) {
      try {
        const updateBuilder = this.supabase
          .from(this.table)
          .update({
            total_calls: (currentNode.total_calls || 0) + 1,
            revenue_generated_cents: (currentNode.revenue_generated_cents || 0) + delta,
          });
        if (updateBuilder && typeof updateBuilder.eq === 'function') {
          await updateBuilder.eq('id', mcpNodeId);
        }
      } catch (fallbackErr) {
        logger.warn({ err: fallbackErr, mcpNodeId }, '[McpNodeRepository] Fallback incrementMetrics falló');
      }
    }

    return { atomic: false };
  }
}

const mcpNodeRepository = new McpNodeRepository();

module.exports = {
  McpNodeRepository,
  mcpNodeRepository,
  PUBLIC_MCP_COLUMNS,
  INVOCATION_MCP_COLUMNS,
};
