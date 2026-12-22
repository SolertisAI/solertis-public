'use strict';

/**
 * @file logger.js
 * @description Módulo de registro (logging) estructurado y de alto rendimiento utilizando pino.
 *
 * Configura el destino de salida (transport):
 *   1. Si se define `LOG_FILE_PATH`, los logs se dirigen exclusivamente al archivo local
 *      configurado con rotación automática mediante `pino-roll`.
 *   2. Si no se define, se escribe a la salida estándar: `pino-pretty` en desarrollo
 *      y JSON estructurado directo (`pino/file` descriptor 1) en producción.
 */

const pino = require('pino');

const targets = [];

if (process.env.LOG_FILE_PATH) {
    // Destino: Archivo local con rotación automática (Fase 7)
    targets.push({
        target: require.resolve('pino-roll'),
        options: {
            file: process.env.LOG_FILE_PATH,
            size: process.env.LOG_ROTATION_SIZE || '10m', // 10 Megabytes por defecto
            limit: {
                count: parseInt(process.env.LOG_ROTATION_COUNT || '5', 10), // Conservar un máximo de 5 archivos históricos
            },
            mkdir: true,
        },
        level: process.env.LOG_LEVEL || 'info',
    });
} else {
    // Destino: Salida Estándar (stdout)
    if (process.env.NODE_ENV === 'development') {
        targets.push({
            target: 'pino-pretty',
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
