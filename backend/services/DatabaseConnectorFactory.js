/**
 * @file DatabaseConnectorFactory.js
 * @description Fábrica que instancia el cliente relacional adecuado según db_type.
 *
 * Open/Closed: para agregar un nuevo motor, crear un nuevo cliente que
 * implemente IRelationalDatabaseClient y agregarlo al mapa CLIENTS.
 */

'use strict';

const PostgreSqlClient = require('./PostgreSqlClient');

/**
 * Mapa de motores soportados.
 * Clave = db_type (string), Valor = clase del cliente.
 */
const CLIENTS = {
    postgresql: PostgreSqlClient,
};

/**
 * Instancia un cliente relacional según el tipo de base de datos.
 *
 * @param {string} dbType - Tipo de base de datos ('postgresql', ...)
 * @param {string} connectionString - Connection string desencriptado.
 * @returns {IRelationalDatabaseClient}
 * @throws {Error} si el tipo no está soportado.
 */
function getClient(dbType, connectionString) {
    const ClientClass = CLIENTS[dbType?.toLowerCase()];
    if (!ClientClass) {
        throw new Error(`Unsupported database type: ${dbType}. Supported: ${Object.keys(CLIENTS).join(', ')}`);
    }
    return new ClientClass(connectionString);
}

/**
 * Retorna la lista de tipos soportados.
 * @returns {string[]}
 */
function getSupportedTypes() {
    return Object.keys(CLIENTS);
}

module.exports = { getClient, getSupportedTypes };