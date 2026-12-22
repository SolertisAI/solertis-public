/**
 * Middleware: validate
 *
 * Fábrica de middleware que valida que el body de la request contenga
 * todos los campos requeridos. Si alguno falta, devuelve 400 Bad Request
 * sin llegar al controlador.
 *
 * Uso: router.post('/ruta', validate(['campo1', 'campo2']), controller)
 */

"use strict";

/**
 * Crea un middleware de validación de campos requeridos.
 *
 * @param {string[]} requiredFields - Lista de keys obligatorias en req.body.
 * @returns {import('express').RequestHandler}
 */
const validate = (requiredFields) => {
  return (req, res, next) => {
    const missingFields = requiredFields.filter(
      (field) => req.body[field] === undefined || req.body[field] === null || req.body[field] === ""
    );

    if (missingFields.length > 0) {
      const error = new Error(
        `Campos requeridos faltantes: ${missingFields.join(", ")}`
      );
      error.statusCode = 400;
      return next(error);
    }

    return next();
  };
};

module.exports = validate;
