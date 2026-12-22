'use strict';

const { neo4jTenantRouter } = require('./rag/Neo4jTenantRouter');

/**
 * Construye credenciales de conexión a la base de datos vectorial/grafo a partir
 * de la configuración del RAG y su `storage_tier` (`aura_personal` | `render_community` | `byodb`).
 *
 * @param {string} dbEngine - 'Neo4j' | 'Pinecone'
 * @param {object} config - Fila de rag_configs
 * @param {object|null} [rag] - Fila opcional de rag_nodes (con `storage_tier`)
 * @returns {object} Credenciales de conexión
 */
const buildCredentials = (dbEngine, config, rag = null) => {
  return neo4jTenantRouter.resolveCredentials(dbEngine, config, rag);
};

module.exports = { buildCredentials };
