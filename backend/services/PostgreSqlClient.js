/**
 * @file PostgreSqlClient.js
 * @description Implementación de IRelationalDatabaseClient con el driver pg (node-postgres).
 *
 * Seguridad:
 *   - Consulta el catálogo en information_schema.tables para validar tablas.
 *   - Sanitiza identificadores con comillas dobles para prevenir SQL injection.
 *   - Usa queries parametrizadas para valores.
 */

'use strict';

const { Pool } = require('pg');
const IRelationalDatabaseClient = require('../lib/interfaces/IRelationalDatabaseClient');

/**
 * Sanitiza un identificador de tabla envolviéndolo en comillas dobles
 * y eliminando cualquier comilla doble existente para prevenir inyección.
 * @param {string} identifier
 * @returns {string}
 */
const sanitizeIdentifier = (identifier) => {
    if (!identifier || typeof identifier !== 'string') {
        throw new Error('Invalid identifier: must be a non-empty string');
    }
    // Si contiene puntos (ej. schema.table), sanitizar cada componente individualmente
    if (identifier.includes('.')) {
        return identifier.split('.').map(part => sanitizeIdentifier(part)).join('.');
    }
    // Remover comillas dobles existentes y envolver en comillas dobles
    const cleaned = identifier.replace(/"/g, '');
    if (cleaned.length === 0) {
        throw new Error('Invalid identifier: empty after sanitization');
    }
    // Validar formato básico: solo alfanuméricos, underscore
    if (!/^[a-zA-Z_][a-zA-Z0-9_]*$/.test(cleaned)) {
        throw new Error(`Invalid identifier: ${cleaned}`);
    }
    return `"${cleaned}"`;
};

class PostgreSqlClient extends IRelationalDatabaseClient {
    /**
     * @param {string} connectionString - PostgreSQL connection string desencriptado.
     */
    constructor(connectionString) {
        super();
        if (!connectionString) {
            throw new Error('PostgreSqlClient requiere un connection string');
        }
        this.connectionString = connectionString;
        this.pool = null;
    }

    async connect() {
        if (this.pool) return;

        const isSslDisabledInUrl = this.connectionString.includes('sslmode=disable') || this.connectionString.includes('ssl=false');
        const defaultSsl = isSslDisabledInUrl ? false : { rejectUnauthorized: false };
        const poolSize = parseInt(process.env.DB_POOL_SIZE, 10) || 5;

        try {
            this.pool = new Pool({
                connectionString: this.connectionString,
                max: poolSize,
                idleTimeoutMillis: 30000,
                connectionTimeoutMillis: 3000,
                statement_timeout: 30000,
                ssl: defaultSsl,
            });
            const client = await this.pool.connect();
            client.release();
            console.log('[PostgreSqlClient] Conexión establecida');
        } catch (err) {
            if (err.message && err.message.includes('server does not support SSL')) {
                console.warn('[PostgreSqlClient] El servidor no soporta SSL. Reintentando sin SSL...');
                if (this.pool) {
                    await this.pool.end().catch(() => {});
                }
                this.pool = new Pool({
                    connectionString: this.connectionString,
                    max: poolSize,
                    idleTimeoutMillis: 30000,
                    connectionTimeoutMillis: 3000,
                    statement_timeout: 30000,
                    ssl: false,
                });
                const client = await this.pool.connect();
                client.release();
                console.log('[PostgreSqlClient] Conexión establecida sin SSL');
            } else {
                // Evitar pool huérfano en memoria ante cualquier error de inicialización
                if (this.pool) {
                    await this.pool.end().catch(() => {});
                    this.pool = null;
                }
                throw err;
            }
        }
    }

    async disconnect() {
        if (this.pool) {
            await this.pool.end();
            this.pool = null;
            console.log('[PostgreSqlClient] Conexión cerrada');
        }
    }

    /**
     * Obtiene la lista de tablas del catálogo information_schema.
     * @returns {Promise<string[]>}
     */
    async getTables() {
        const result = await this.pool.query(`
            SELECT table_schema, table_name
            FROM information_schema.tables
            WHERE table_schema NOT IN ('information_schema', 'pg_catalog')
              AND table_type = 'BASE TABLE'
            ORDER BY table_schema, table_name
        `);
        return result.rows.map(r => `${r.table_schema}.${r.table_name}`);
    }

    /**
     * Ejecuta SELECT sobre una tabla con identificadores sanitizados.
     *
     * @param {string} tableName - Nombre de tabla (formato: schema.table o tabla).
     * @param {string[]} [columns] - Columnas específicas (null = todas con SELECT *).
     * @param {number} [limit=1000] - Límite de filas.
     * @returns {Promise<{ rows: object[], columns: string[] }>}
     */
    async queryRows(tableName, columns, limit = 1000) {
        // Sanitizar el nombre de tabla
        const sanitizedTable = sanitizeIdentifier(tableName);

        // Sanitizar columnas si se especifican
        let columnList = '*';
        if (columns && Array.isArray(columns) && columns.length > 0) {
            columnList = columns.map(c => sanitizeIdentifier(c)).join(', ');
        }

        const query = `SELECT ${columnList} FROM ${sanitizedTable} LIMIT ${Math.min(Math.max(parseInt(limit) || 1000, 1), 10000)}`;

        const result = await this.pool.query(query);

        // Extraer nombres de columnas
        const colNames = result.fields ? result.fields.map(f => f.name) : (result.rows.length > 0 ? Object.keys(result.rows[0]) : []);

        return { rows: result.rows, columns: colNames };
    }

    /**
     * Obtiene las llaves foráneas de una tabla específica.
     *
     * @param {string} tableName - Nombre de tabla (formato: schema.table).
     * @returns {Promise<Array<{ column: string, referencesTable: string, referencesColumn: string }>>}
     */
    async getForeignKeys(tableName) {
        // Parsear schema y tabla
        const parts = tableName.split('.');
        const schema = parts.length > 1 ? parts[0] : 'public';
        const table = parts.length > 1 ? parts[1] : tableName;

        const result = await this.pool.query(`
            SELECT
                kcu.column_name AS column_name,
                ccu.table_schema AS references_schema,
                ccu.table_name AS references_table,
                ccu.column_name AS references_column
            FROM information_schema.table_constraints tc
            JOIN information_schema.key_column_usage kcu
                ON tc.constraint_name = kcu.constraint_name
                AND tc.table_schema = kcu.table_schema
            JOIN information_schema.constraint_column_usage ccu
                ON tc.constraint_name = ccu.constraint_name
                AND tc.table_schema = ccu.constraint_schema
            WHERE tc.constraint_type = 'FOREIGN KEY'
                AND tc.table_schema = $1
                AND tc.table_name = $2
        `, [schema, table]);

        return result.rows.map(r => ({
            column: r.column_name,
            referencesTable: `${r.references_schema}.${r.references_table}`,
            referencesColumn: r.references_column,
        }));
    }
}

module.exports = PostgreSqlClient;