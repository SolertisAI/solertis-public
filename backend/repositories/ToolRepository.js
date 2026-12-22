'use strict';

const BaseRepository = require('./BaseRepository');
const { encryptedToolHeadersDecorator } = require('../services/rag/EncryptedToolHeadersDecorator');

class ToolRepository extends BaseRepository {
  constructor() {
    super('tools', 'id, rag_id, name, description, mcp_url, headers_enc, status');
  }

  /**
   * Recupera herramientas PROMOTED de un RAG aplicando estrategia Dual-Read:
   * descifra `headers_enc` (AES-256-GCM) con fallback a `headers` legado.
   *
   * @param {string} ragId
   * @returns {Promise<object[]>}
   */
  async findPromotedByRagId(ragId) {
    const { data, error } = await this.supabase
      .from(this.table)
      .select('id, name, description, mcp_url, headers_enc')
      .eq('rag_id', ragId)
      .eq('status', 'PROMOTED');

    this._throwIfError(error, `findPromotedByRagId(${ragId})`);
    return (data || []).map((tool) => ({
      id: tool.id,
      name: tool.name,
      description: tool.description,
      mcp_url: tool.mcp_url,
      headers: encryptedToolHeadersDecorator.revealHeaders(tool),
    }));
  }

  async deleteTool(ragId, toolId) {
    const { error } = await this.supabase
      .from(this.table)
      .delete()
      .eq('id', toolId)
      .eq('rag_id', ragId);

    this._throwIfError(error, `deleteTool(${ragId}, ${toolId})`);
    return true;
  }
}

module.exports = new ToolRepository();
