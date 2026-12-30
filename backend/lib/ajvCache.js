'use strict';

const Ajv = require('ajv');
const { BoundedLruMap } = require('./boundedLruMap');

const ajv = new Ajv();
const SCHEMA_CACHE_MAX_SIZE = 250;
const schemaCache = new BoundedLruMap({ maxSize: SCHEMA_CACHE_MAX_SIZE });

/**
 * Obtiene o compila y almacena en caché un JSON Schema para AJV.
 * Evita la re-instanciación y re-compilación costosa de AJV en cada solicitud HTTP.
 *
 * @param {string} key - Identificador único de la versión del esquema (ej: `${nodeId}_${updatedAt}`).
 * @param {object} schema - JSON Schema a validar.
 * @returns {Function} Función de validación compilada de AJV.
 */
function getCompiledSchema(key, schema) {
  let validate = schemaCache.get(key);
  if (!validate) {
    validate = ajv.compile(schema);
    schemaCache.set(key, validate);
  }
  return validate;
}

module.exports = {
  ajv,
  getCompiledSchema,
};
