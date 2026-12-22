/**
 * @file Neo4jVectorStore.js
 * @description Adapter that wraps Neo4jHelper in the IVectorStore contract.
 *
 * Neo4jHelper.js stays 100% untouched — zero regression risk.
 * This adapter translates the generic IVectorStore calls into
 * Neo4jHelper's existing method signatures.
 */

'use strict';

const Neo4jHelper = require('../Neo4jHelper');

class Neo4jVectorStore {
    async verifyConnection(credentials) {
        return Neo4jHelper.verifyConnection(credentials, 5, 5000);
    }

    async retrieveContext(credentials, embedding, ragId, topK, textQuery = '') {
        return Neo4jHelper.retrieveContext(credentials, embedding, ragId, topK, textQuery);
    }

    async deleteRagData(credentials, ragId) {
        return Neo4jHelper.deleteRagSubgraph(credentials, ragId);
    }

    async countData(credentials, ragId) {
        return Neo4jHelper.countDataNodes(credentials, ragId);
    }
}

module.exports = new Neo4jVectorStore();
