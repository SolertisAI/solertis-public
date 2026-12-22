/**
 * @file concurrency.test.js
 * @description Pruebas unitarias para el utilitario de control de concurrencia.
 */

'use strict';

const { limitConcurrency } = require('../utils/concurrency');

describe('Concurrency Util - limitConcurrency', () => {
    test('debe ejecutar todas las tareas y retornar los resultados en el orden original', async () => {
        const tasks = [
            async () => {
                await new Promise(r => setTimeout(r, 50));
                return 'A';
            },
            async () => {
                await new Promise(r => setTimeout(r, 10));
                return 'B';
            },
            async () => {
                await new Promise(r => setTimeout(r, 30));
                return 'C';
            }
        ];

        const results = await limitConcurrency(tasks, 2);
        expect(results).toEqual(['A', 'B', 'C']);
    });

    test('debe respetar el límite máximo de concurrencia en paralelo', async () => {
        let activeCount = 0;
        let maxActiveObserved = 0;

        const tasks = Array.from({ length: 6 }, (_, idx) => async () => {
            activeCount++;
            maxActiveObserved = Math.max(maxActiveObserved, activeCount);
            await new Promise(r => setTimeout(r, 20));
            activeCount--;
            return idx;
        });

        const results = await limitConcurrency(tasks, 2);
        
        expect(results).toEqual([0, 1, 2, 3, 4, 5]);
        expect(maxActiveObserved).toBeLessThanOrEqual(2);
    });

    test('debe lanzar TypeError si tasks no es un arreglo', async () => {
        await expect(limitConcurrency('not-an-array', 2)).rejects.toThrow(TypeError);
    });

    test('debe propagar excepciones si una tarea falla', async () => {
        const tasks = [
            async () => 'OK',
            async () => { throw new Error('Task Failed'); }
        ];

        await expect(limitConcurrency(tasks, 2)).rejects.toThrow('Task Failed');
    });
});
