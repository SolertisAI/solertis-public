'use strict';

/**
 * @file BaseRepository.js
 * @description Clase base abstracta para el patrón Repository.
 *
 * Encapsula el cliente de Supabase y provee helpers comunes para:
 * - Manejo de errores normalizado (código, mensaje, statusCode).
 * - Queries con selects tipados y filtros estandarizados.
 *
 * Todos los repositorios concretos deben extender esta clase.
 */

const supabase = require('../lib/supabase');

class BaseRepository {
    /**
     * @param {string} tableName - Nombre de la tabla de Supabase que maneja este repositorio.
     * @param {string|null} [defaultColumns=null] - Lista explícita de columnas por defecto (evita SELECT *).
     */
    constructor(tableName, defaultColumns = null) {
        if (!tableName) {
            throw new Error('BaseRepository requiere un nombre de tabla.');
        }
        /** @protected */
        this.table = tableName;
        /** @protected */
        this.supabase = supabase;
        /** @protected */
        this.defaultColumns = defaultColumns;
    }

    /**
     * Resuelve las columnas a proyectar: parámetro explícito > `this.defaultColumns` > fallback seguro '*'.
     * @param {string|undefined|null} fields
     * @returns {string}
     * @protected
     */
    _resolveFields(fields) {
        if (fields !== undefined && fields !== null) return fields;
        if (this.defaultColumns) return this.defaultColumns;
        return '*';
    }

    /**
     * Lanza un Error con statusCode adjunto si Supabase devuelve un error.
     * El código PGRST116 es "no rows found" y se puede manejar upstream.
     *
     * @param {object|null} error - Error de Supabase
     * @param {string} [context] - Contexto descriptivo para el mensaje de log
     * @throws {Error}
     * @protected
     */
    _throwIfError(error, context = '') {
        if (!error) return;
        const msg = context ? `[${this.table}] ${context}: ${error.message}` : error.message;
        const err = new Error(msg);
        // Mapear código 42501 (permission denied) y PGRST301 (auth.uid mismatch) → 403
        if (error.code === '42501' || error.code === 'PGRST301') {
            err.statusCode = 403;
        } else if (error.code === 'PGRST116') {
            err.statusCode = 404;
        } else {
            err.statusCode = 500;
        }
        err.supabaseCode = error.code;
        throw err;
    }

    /**
     * Lanza un Error 404 si el dato es null/undefined.
     * @param {any} data
     * @param {string} [message]
     * @protected
     */
    _throwIfNotFound(data, message) {
        if (data === null || data === undefined) {
            const err = new Error(message || `Registro no encontrado en tabla '${this.table}'.`);
            err.statusCode = 404;
            throw err;
        }
    }

    /**
     * Consulta un único registro por PK (columna `id`).
     * @param {string|number} id
     * @param {string} [fields] - Columnas a seleccionar (por defecto `this.defaultColumns` o '*')
     * @returns {Promise<object>}
     */
    async findById(id, fields) {
        const selectFields = this._resolveFields(fields);
        const { data, error } = await this.supabase
            .from(this.table)
            .select(selectFields)
            .eq('id', id)
            .single();

        this._throwIfError(error, `findById(${id})`);
        this._throwIfNotFound(data, `${this.table} con id=${id} no encontrado.`);
        return data;
    }

    /**
     * Consulta todos los registros que coincidan con un filtro de igualdad simple.
     * @param {string} column
     * @param {any} value
     * @param {string} [fields] - Columnas a seleccionar (por defecto `this.defaultColumns` o '*')
     * @returns {Promise<object[]>}
     */
    async findBy(column, value, fields) {
        const selectFields = this._resolveFields(fields);
        const { data, error } = await this.supabase
            .from(this.table)
            .select(selectFields)
            .eq(column, value);

        this._throwIfError(error, `findBy(${column}=${value})`);
        return data || [];
    }

    /**
     * Inserta un registro y retorna el nuevo registro creado.
     * @param {object} payload
     * @param {string} [fields] - Columnas a seleccionar (por defecto `this.defaultColumns` o '*')
     * @returns {Promise<object>}
     */
    async create(payload, fields) {
        const selectFields = this._resolveFields(fields);
        const { data, error } = await this.supabase
            .from(this.table)
            .insert(payload)
            .select(selectFields)
            .single();

        this._throwIfError(error, 'create');
        return data;
    }

    /**
     * Actualiza registros que coincidan con un filtro de igualdad simple.
     * @param {string} column
     * @param {any} value
     * @param {object} updates
     * @returns {Promise<void>}
     */
    async updateBy(column, value, updates) {
        const { error } = await this.supabase
            .from(this.table)
            .update(updates)
            .eq(column, value);

        this._throwIfError(error, `updateBy(${column}=${value})`);
    }

    /**
     * Elimina registros que coincidan con un filtro de igualdad simple.
     * @param {string} column
     * @param {any} value
     * @returns {Promise<void>}
     */
    async deleteBy(column, value) {
        const { error } = await this.supabase
            .from(this.table)
            .delete()
            .eq(column, value);

        this._throwIfError(error, `deleteBy(${column}=${value})`);
    }
}

module.exports = BaseRepository;
