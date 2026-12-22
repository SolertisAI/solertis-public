'use strict';

/**
 * @file IngestionInfrastructureFactory.js
 * @description Patrón Abstract Factory (CU02 — DT1) que crea familias compatibles de:
 *   - `IRelationalDatabaseClient` (`createRelationalClient(dbType, connString)`)
 *   - `IVectorStoreWriter` (`createVectorWriter(dbEngine, config, deps)`)
 *
 * Elimina las bifurcaciones `if (dbEngine === 'Pinecone') ... else ...` de los
 * servicios de ingesta y delega en `DatabaseConnectorFactory` y `VectorStoreFactory`.
 */

const defaultDatabaseConnectorFactory = require('../DatabaseConnectorFactory');
const { VectorStoreFactory } = require('../VectorStoreFactory');

class IngestionInfrastructureFactory {
  /**
   * @param {object} [deps]
   * @param {object} [deps.databaseConnectorFactory]
   * @param {object} [deps.vectorStoreFactory]
   */
  constructor(deps = {}) {
    this.databaseConnectorFactory =
      deps.databaseConnectorFactory || defaultDatabaseConnectorFactory;
    this.vectorStoreFactory = deps.vectorStoreFactory || VectorStoreFactory;
  }

  /**
   * Crea un cliente relacional (`IRelationalDatabaseClient`) para extracción SQL.
   *
   * @param {string} dbType - e.g. 'postgresql'
   * @param {string} connectionString
   * @returns {object}
   */
  createRelationalClient(dbType, connectionString) {
    return this.databaseConnectorFactory.getClient(dbType, connectionString);
  }

  /**
   * Crea un escritor vectorial polimórfico (`IVectorStoreWriter`) para Neo4j o Pinecone.
   *
   * @param {string} dbEngine - 'Neo4j' | 'Pinecone' (case-insensitive)
   * @param {object} [config={}]
   * @param {object} [deps={}]
   * @returns {object}
   */
  createVectorWriter(dbEngine, config = {}, deps = {}) {
    return this.vectorStoreFactory.create(dbEngine, config, deps);
  }

  /**
   * Normaliza el nombre del motor al valor esperado por `rag_sync_outbox.target_engine`
   * (`'neo4j'` | `'pinecone'`).
   *
   * @param {string} dbEngine
   * @returns {'neo4j'|'pinecone'}
   */
  normalizeTargetEngine(dbEngine) {
    const normalized = String(dbEngine || 'neo4j').trim().toLowerCase();
    if (normalized === 'pinecone') return 'pinecone';
    if (normalized === 'neo4j') return 'neo4j';
    const err = new Error(`Motor vectorial no soportado para outbox: ${dbEngine}`);
    err.statusCode = 400;
    throw err;
  }
}

const ingestionInfrastructureFactory = new IngestionInfrastructureFactory();

module.exports = {
  IngestionInfrastructureFactory,
  ingestionInfrastructureFactory,
};
