'use strict';

/**
 * @file logger.js
 * @description Módulo de registro (logging) estructurado y de alto rendimiento utilizando pino.
 *
 * Configura el destino de salida (transport):
 *   Escribe a la salida estándar: `pino-pretty` en desarrollo (si está instalado)
 *   y JSON estructurado directo (`pino/file` descriptor 1) en producción o cuando
 *   `pino-pretty` no esté disponible (p. ej. `npm ci --omit=dev`).
 */

const pino = require('pino');

const targets = [];
let prettyTarget = null;

if (process.env.NODE_ENV === 'development') {
    try {
        prettyTarget = require.resolve('pino-pretty');
    } catch {
        prettyTarget = null;
    }
}

if (prettyTarget) {
    targets.push({
        target: prettyTarget,
        options: { colorize: true },
        level: process.env.LOG_LEVEL || 'info',
    });
} else {
    targets.push({
        target: 'pino/file',
        options: { destination: 1 }, // 1 es el descriptor de file para stdout
        level: process.env.LOG_LEVEL || 'info',
    });
}

const logger = pino(
    {
        level: process.env.LOG_LEVEL || 'info',
        formatters: {
            level: (label) => ({ level: label }),
        },
        timestamp: pino.stdTimeFunctions.isoTime,
    },
    pino.transport({ targets })
);

module.exports = logger;
