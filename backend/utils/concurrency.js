/**
 * @file concurrency.js
 * @description Utilitario ligero para control de concurrencia en la ejecución de promesas.
 */

'use strict';

/**
 * Ejecuta una lista de tareas asíncronas con un límite de concurrencia máximo.
 *
 * @template T
 * @param {Array<() => Promise<T>>} tasks - Arreglo de funciones que retornan promesas.
 * @param {number} limit - Número máximo de tareas concurrentes en paralelo.
 * @returns {Promise<Array<T>>} Los resultados de las tareas en el orden de entrada.
 */
async function limitConcurrency(tasks, limit) {
    if (!Array.isArray(tasks)) {
        throw new TypeError('tasks debe ser un arreglo');
    }
    const maxConcurrency = typeof limit === 'number' && limit > 0 ? limit : 3;

    const results = [];
    const executing = new Set();

    for (let i = 0; i < tasks.length; i++) {
        const task = tasks[i];
        
        // Envolver la ejecución y guardar el resultado en la posición correcta
        const p = Promise.resolve()
            .then(() => task())
            .then((res) => {
                results[i] = res;
                executing.delete(p);
            });

        executing.add(p);

        // Si se alcanza el límite, esperar a que al menos una promesa finalice
        if (executing.size >= maxConcurrency) {
            await Promise.race(executing);
        }
    }

    // Esperar a que se resuelvan las promesas pendientes
    await Promise.all(executing);
    return results;
}

module.exports = {
    limitConcurrency
};
