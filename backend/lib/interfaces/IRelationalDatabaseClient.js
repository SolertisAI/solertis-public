/**
 * @file IRelationalDatabaseClient.js
 * @description Contrato para clientes de bases de datos relacionales.
 *
 * Permite extender el soporte a más motores (MySQL, MSSQL, etc.) sin
 * reescribir el core de ingesta — Open/Closed Principle (OCP).
 */

'use strict';

/**
 * Interfaz que todo cliente relacional debe implementar.
 */
class IRelationalDatabaseClient {
    /**
     * Establece conexión con la base de datos.
     * @returns {Promise<void>}
     */
    async connect() {
        throw new Error('IRelationalDatabaseClient.connect() not implemented');
    }

    /**
     * Cierra la conexión con la base de datos.
     * @returns {Promise<void>}
     */
    async disconnect() {
        throw new Error('IRelationalDatabaseClient.disconnect() not implemented');
    }

    /**
     * Obtiene la lista de tablas disponibles en la base de datos.
     * @returns {Promise<string[]>} Array de nombres de tablas.
     */
    async getTables() {
        throw new Error('IRelationalDatabaseClient.getTables() not implemented');
    }

    /**
     * Ejecuta una consulta SELECT y retorna las filas.
     * @param {string} tableName - Nombre de la tabla (ya sanitizada).
     * @param {string[]} [columns] - Columnas específicas (opcional, null = todas).
     * @param {number} [limit] - Límite de filas (opcional).
     * @returns {Promise<{ rows: object[], columns: string[] }>}
     */
    async queryRows(tableName, columns, limit) {
        throw new Error('IRelationalDatabaseClient.queryRows() not implemented');
    }

    /**
     * Obtiene las llaves foráneas de una tabla.
     * @param {string} tableName - Nombre de la tabla.
     * @returns {Promise<Array<{ column: string, referencesTable: string, referencesColumn: string }>>}
     */
    async getForeignKeys(tableName) {
        throw new Error('IRelationalDatabaseClient.getForeignKeys() not implemented');
    }
}

module.exports = IRelationalDatabaseClient;