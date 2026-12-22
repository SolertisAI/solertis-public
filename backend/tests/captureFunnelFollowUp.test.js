'use strict';

/**
 * P1.3 — F7 seguimiento (A4).
 * Verifica `CaptureFunnelService._computeRepeatFollowUp`: repetición (F6) y
 * seguimiento (F7, +2 en computePriority) al re-aparecer un dato en cola.
 */

jest.mock('../lib/supabase', () => ({ from: jest.fn(), rpc: jest.fn() }));

const CaptureFunnelService = require('../services/CaptureFunnelService');

describe('P1.3 — F7 seguimiento (_computeRepeatFollowUp)', () => {
    test('reaparición en sesión distinta → followUp true + sesión registrada', () => {
        const r = CaptureFunnelService._computeRepeatFollowUp({ session_id: 's1', repeatCount: 0 }, 's2');
        expect(r.repeatCount).toBe(1);
        expect(r.followUp).toBe(true);
        expect(r.sessions).toEqual(['s2']);
    });

    test('reaparición en la misma sesión → solo repetición, sin followUp', () => {
        const r = CaptureFunnelService._computeRepeatFollowUp({ session_id: 's1', repeatCount: 1 }, 's1');
        expect(r.repeatCount).toBe(2);
        expect(r.followUp).toBe(false);
        expect(r.sessions).toEqual([]);
    });

    test('followUp ya activo se conserva', () => {
        const r = CaptureFunnelService._computeRepeatFollowUp({ session_id: 's1', followUp: true, repeatCount: 2 }, 's1');
        expect(r.followUp).toBe(true);
    });

    test('sin sesión entrante → solo repetición', () => {
        const r = CaptureFunnelService._computeRepeatFollowUp({ session_id: 's1' }, null);
        expect(r.repeatCount).toBe(1);
        expect(r.followUp).toBe(false);
        expect(r.sessions).toEqual([]);
    });

    test('sessions acumula distintas sin duplicar', () => {
        const r = CaptureFunnelService._computeRepeatFollowUp({ session_id: 's1', sessions: ['s2'] }, 's3');
        expect(r.followUp).toBe(true);
        expect(r.sessions).toEqual(['s2', 's3']);
    });

    test('la prioridad suma followUp (+2) sobre repetición', () => {
        const prov = { session_id: 's1', repeatCount: 1 };
        const r = CaptureFunnelService._computeRepeatFollowUp(prov, 's2');
        const priority = CaptureFunnelService.computePriority({ ...prov, repeatCount: r.repeatCount, followUp: r.followUp });
        // repeatCount=2 (min→2) + followUp(+2) = 4
        expect(priority).toBe(4);
    });
});
