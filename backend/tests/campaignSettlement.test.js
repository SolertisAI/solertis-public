"use strict";

process.env.NODE_ENV = 'test';

const { DeltaQProportionalDustRefundStrategy } = require('../services/campaign/DeltaQProportionalDustRefundStrategy');
const strategy = new DeltaQProportionalDustRefundStrategy();

describe('DeltaQProportionalDustRefundStrategy', () => {
    describe('calculate', () => {
        it('debe retornar distribuciones vacías y refund total si no hay contribuciones', () => {
            const result = strategy.calculate(100, []);
            expect(result.distributions).toEqual([]);
            expect(result.refund).toBe(100);
            expect(result.totalAllocated).toBe(0);
        });

        it('debe retornar distribuciones vacías si el prize pool es 0', () => {
            const result = strategy.calculate(0, [
                { user_id: 'u1', delta_q: 0.5 }
            ]);
            expect(result.distributions).toEqual([]);
            expect(result.refund).toBe(0);
            expect(result.totalAllocated).toBe(0);
        });

        it('debe distribuir proporcionalmente en enteros con floor ', () => {
            const contributions = [
                { user_id: 'user-a', delta_q: 0.8 },
                { user_id: 'user-b', delta_q: 0.2 }
            ];
            const result = strategy.calculate(100, contributions);

            expect(result.distributions).toHaveLength(2);
            const userA = result.distributions.find(d => d.user_id === 'user-a');
            const userB = result.distributions.find(d => d.user_id === 'user-b');
            expect(userA.amount).toBe(80);
            expect(userB.amount).toBe(20);
            expect(result.totalAllocated).toBe(100);
            expect(result.refund).toBe(0);
        });

        it('debe asignar el residuo (dust) al refund del creador', () => {
            const contributions = [
                { user_id: 'u1', delta_q: 0.33 },
                { user_id: 'u2', delta_q: 0.33 },
                { user_id: 'u3', delta_q: 0.34 }
            ];
            const result = strategy.calculate(100, contributions);

            const distributed = result.distributions.reduce((sum, d) => sum + d.amount, 0);
            expect(distributed + result.refund).toBe(100);
            expect(result.totalAllocated).toBe(distributed);
            expect(result.refund).toBeGreaterThanOrEqual(0);
            expect(result.refund).toBeLessThan(contributions.length);
        });

        it('debe ignorar contribuciones con delta_q <= 0', () => {
            const contributions = [
                { user_id: 'u1', delta_q: 0.5 },
                { user_id: 'u2', delta_q: 0 },
                { user_id: 'u3', delta_q: -0.3 },
                { user_id: 'u4', delta_q: 0.5 }
            ];
            const result = strategy.calculate(100, contributions);
            expect(result.distributions).toHaveLength(2);
        });

        it('debe manejar string delta_q correctamente', () => {
            const contributions = [
                { user_id: 'u1', delta_q: '0.8' },
                { user_id: 'u2', delta_q: 0.2 }
            ];
            const result = strategy.calculate(100, contributions);
            expect(result.distributions).toHaveLength(2);
            expect(result.totalAllocated).toBe(100);
        });

        it('debe retornar refund total si todas las contribuciones tienen delta = 0', () => {
            const contributions = [
                { user_id: 'u1', delta_q: 0 },
                { user_id: 'u2', delta_q: 0.0 }
            ];
            const result = strategy.calculate(50, contributions);
            expect(result.distributions).toEqual([]);
            expect(result.refund).toBe(50);
        });

        it('debe redondear hacia abajo el prize pool float', () => {
            const contributions = [
                { user_id: 'u1', delta_q: 1.0 }
            ];
            const result = strategy.calculate(99.7, contributions);
            expect(result.totalAllocated).toBeLessThanOrEqual(99);
        });
    });
});
