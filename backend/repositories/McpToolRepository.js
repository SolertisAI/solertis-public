'use strict';

const BaseRepository = require('./BaseRepository');

class McpToolRepository extends BaseRepository {
  constructor() {
    super('rag_mcp_tools');
  }

  /**
   * IDs de todos los MCP públicos del marketplace (para agregados de votos).
   * @returns {Promise<string[]>}
   */
  async findPublicMcpNodeIds() {
    const { data, error } = await this.supabase
      .from('mcp_nodes')
      .select('id')
      .eq('visibility', 'public');

    if (error) {
      console.warn(`[McpToolRepository] mcp_nodes public ids skipped (${error.code}): ${error.message}`);
      return [];
    }
    return (data || []).map((n) => n.id);
  }

  /**
   * Obtiene los IDs de todos los nodos MCP disponibles.
   * @returns {Promise<Array<{id: string}>>}
   */
  async findAllMcpNodes() {
    const { data } = await this.supabase.from('mcp_nodes').select('id');
    return data || [];
  }

  /**
   * Obtiene los IDs de los nodos MCP asociados a un RAG.
   * @param {string} ragId
   * @returns {Promise<string[]>}
   */
  async findMcpNodeIdsByRagId(ragId) {
    const { data: assocs } = await this.supabase
      .from(this.table)
      .select('mcp_node_id')
      .eq('rag_id', ragId);
    return (assocs || []).map((a) => a.mcp_node_id);
  }

  /**
   * Obtiene el creador de un nodo MCP.
   * @param {string} mcpNodeId
   * @returns {Promise<{creator_id: string}|null>}
   */
  async findNodeCreator(mcpNodeId) {
    const { data: node } = await this.supabase
      .from('mcp_nodes')
      .select('creator_id')
      .eq('id', mcpNodeId)
      .maybeSingle();
    return node || null;
  }

  async findActiveMcpNodesByRagId(ragId) {
    try {
      const { data: assocs, error: assocError } = await this.supabase
        .from(this.table)
        .select('mcp_node_id')
        .eq('rag_id', ragId)
        .eq('is_active', true);

      if (assocError) {
        console.warn(`[McpToolRepository] rag_mcp_tools lookup skipped (${assocError.code}): ${assocError.message}`);
        return [];
      }
      const mcpNodeIds = (assocs || []).map(a => a.mcp_node_id);
      if (mcpNodeIds.length === 0) return [];

      const { data: nodes, error: nodeError } = await this.supabase
        .from('mcp_nodes')
        .select('id, tool_name, tool_description, endpoint_url, timeout_ms, input_schema, price_per_call_cents')
        .in('id', mcpNodeIds)
        .eq('visibility', 'public');

      if (nodeError) {
        console.warn(`[McpToolRepository] mcp_nodes lookup skipped (${nodeError.code}): ${nodeError.message}`);
        return [];
      }
      return nodes || [];
    } catch (err) {
      console.warn(`[McpToolRepository] MCP tools unavailable for rag ${ragId}: ${err.message}`);
      return [];
    }
  }

  /**
   * Anonimiza / trunca payloads de entrada y salida (input_json, output_json)
   * para registros creados antes de la fecha dada.
   * @param {Date} cutoffDate
   * @param {number} [batchSize=500]
   * @returns {Promise<{affected: number}>}
   */
  async truncatePayloadsBefore(cutoffDate, batchSize = 500) {
    const isoDate = cutoffDate instanceof Date ? cutoffDate.toISOString() : cutoffDate;
    const { data, error } = await this.supabase
      .from('mcp_usage_log')
      .update({ input_json: null, output_json: null })
      .lt('created_at', isoDate)
      .or('input_json.not.is.null,output_json.not.is.null')
      .select('id')
      .limit(batchSize);

    if (error) {
      throw new Error(`[McpToolRepository] Error al truncar payloads: ${error.message}`);
    }

    return { affected: (data || []).length };
  }

  /**
   * Elimina físicamente los registros de mcp_usage_log creados antes de la fecha dada.
   * @param {Date} cutoffDate
   * @param {number} [batchSize=500]
   * @returns {Promise<{affected: number}>}
   */
  async purgeLogsBefore(cutoffDate, batchSize = 500) {
    const isoDate = cutoffDate instanceof Date ? cutoffDate.toISOString() : cutoffDate;
    const { data, error } = await this.supabase
      .from('mcp_usage_log')
      .delete()
      .lt('created_at', isoDate)
      .select('id')
      .limit(batchSize);

    if (error) {
      throw new Error(`[McpToolRepository] Error al purgar logs: ${error.message}`);
    }

    return { affected: (data || []).length };
  }

  /**
   * Cuenta registros cuyos payloads son truncables antes de la fecha dada (para DRY_RUN).
   */
  async countTruncatablePayloads(cutoffDate) {
    const isoDate = cutoffDate instanceof Date ? cutoffDate.toISOString() : cutoffDate;
    const { count, error } = await this.supabase
      .from('mcp_usage_log')
      .select('id', { count: 'exact', head: true })
      .lt('created_at', isoDate)
      .or('input_json.not.is.null,output_json.not.is.null');

    if (error) return 0;
    return count || 0;
  }

  /**
   * Cuenta registros eliminables antes de la fecha dada (para DRY_RUN).
   */
  async countPurgableLogs(cutoffDate) {
    const isoDate = cutoffDate instanceof Date ? cutoffDate.toISOString() : cutoffDate;
    const { count, error } = await this.supabase
      .from('mcp_usage_log')
      .select('id', { count: 'exact', head: true })
      .lt('created_at', isoDate);

    if (error) return 0;
    return count || 0;
  }
}

module.exports = new McpToolRepository();
