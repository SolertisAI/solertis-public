'use strict';

const Ajv = require('ajv');
const ajv = new Ajv();
const schemaCache = new Map();

/**
 * Obtiene o compila y almacena en caché un JSON Schema para AJV.
 * Evita la re-instanciación y re-compilación costosa de AJV en cada solicitud HTTP.
 * 
 * @param {string} key - Identificador único de la versión del esquema (ej: `${nodeId}_${updatedAt}`).
 * @param {object} schema - JSON Schema a validar.
 * @returns {Function} Función de validación compilada de AJV.
 */
function getCompiledSchema(key, schema) {
  if (!schemaCache.has(key)) {
    schemaCache.set(key, ajv.compile(schema));
  }
  return schemaCache.get(key);
}

module.exports = {
  ajv,
  getCompiledSchema,
};
