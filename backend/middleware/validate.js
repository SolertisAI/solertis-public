/**
 * Middleware: validate
 *
 * Fábrica de middleware que valida que el body de la request contenga
 * todos los campos requeridos o cumpla un JSON Schema compilado con Ajv
 * (respaldado por `lib/ajvCache.js` con LRU acotado). Si la validación falla,
 * devuelve 400 Bad Request sin llegar al controlador.
 *
 * Uso:
 *   router.post('/ruta', validate(['campo1', 'campo2']), controller)
 *   router.post('/ruta', validate({ type: 'object', required: ['campo1'], properties: { campo1: { type: 'string' } } }), controller)
 *   router.post('/ruta', validate.validateSchema(schema, { cacheKey: 'mi-ruta-v1' }), controller)
 */

"use strict";

const crypto = require("crypto");
const { getCompiledSchema } = require("../lib/ajvCache");
const { BadRequestError } = require("../lib/errors");

function buildSchemaCacheKey(schema, explicitKey) {
  if (explicitKey) return String(explicitKey);
  const digest = crypto
    .createHash("sha256")
    .update(JSON.stringify(schema))
    .digest("hex")
    .slice(0, 24);
  return `validate:${digest}`;
}

function formatAjvErrors(errors) {
  if (!Array.isArray(errors) || errors.length === 0) {
    return "Payload inválido.";
  }
  return errors
    .map((e) => {
      const target = e.instancePath || (e.params && e.params.missingProperty) || "body";
      return `${target}: ${e.message}`;
    })
    .join("; ");
}

/**
 * Crea un middleware de validación basado en JSON Schema (Ajv cacheado).
 *
 * @param {object} jsonSchema - JSON Schema a compilar y cachear.
 * @param {object} [options]
 * @param {string} [options.cacheKey] - Clave estable opcional para la caché LRU.
 * @returns {import('express').RequestHandler}
 */
const validateSchema = (jsonSchema, options = {}) => {
  if (!jsonSchema || typeof jsonSchema !== "object" || Array.isArray(jsonSchema)) {
    throw new TypeError("validateSchema requiere un objeto JSON Schema válido.");
  }
  const cacheKey = buildSchemaCacheKey(jsonSchema, options.cacheKey);

  return (req, res, next) => {
    const body = req.body || {};
    const compiled = getCompiledSchema(cacheKey, jsonSchema);
    const valid = compiled(body);

    if (!valid) {
      const error = new BadRequestError(
        `Validación de payload fallida: ${formatAjvErrors(compiled.errors)}`,
        { code: "VALIDATION_ERROR", details: compiled.errors || [] }
      );
      return next(error);
    }

    return next();
  };
};

/**
 * Crea un middleware de validación de campos requeridos o JSON Schema.
 *
 * @param {string[]|object} requiredFieldsOrSchema - Lista de keys obligatorias o JSON Schema.
 * @param {object} [options]
 * @returns {import('express').RequestHandler}
 */
const validate = (requiredFieldsOrSchema, options = {}) => {
  if (
    requiredFieldsOrSchema &&
    typeof requiredFieldsOrSchema === "object" &&
    !Array.isArray(requiredFieldsOrSchema)
  ) {
    return validateSchema(requiredFieldsOrSchema, options);
  }

  const requiredFields = Array.isArray(requiredFieldsOrSchema)
    ? requiredFieldsOrSchema
    : [];

  return (req, res, next) => {
    const body = req.body || {};
    const missingFields = requiredFields.filter(
      (field) => body[field] === undefined || body[field] === null || body[field] === ""
    );

    if (missingFields.length > 0) {
      const error = new BadRequestError(
        `Campos requeridos faltantes: ${missingFields.join(", ")}`,
        { code: "VALIDATION_ERROR", details: { missingFields } }
      );
      return next(error);
    }

    return next();
  };
};

validate.validateSchema = validateSchema;

module.exports = validate;
