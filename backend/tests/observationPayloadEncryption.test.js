'use strict';

/**
 * P6.1 — Cifrado de observation_records.payload en reposo (S4).
 * Verifica cifrado transparente en create y descifrado en las lecturas,
 * con compatibilidad para filas legacy (payload como objeto JSONB).
 */

jest.mock('../lib/supabase', () => ({ from: jest.fn(), rpc: jest.fn() }));

const supabase = require('../lib/supabase');
const ObservationRepository = require('../repositories/ObservationRepository');

/** Query builder thenable que resuelve `{ data }`. */
function chain(data) {
    const b = {
        select: jest.fn(), eq: jest.fn(), gte: jest.fn(), limit: jest.fn(),
        not: jest.fn(), order: jest.fn(), maybeSingle: jest.fn(), single: jest.fn(),
        insert: jest.fn(),
    };
    for (const k of Object.keys(b)) b[k].mockReturnValue(b);
    b.then = (resolve) => resolve({ data, error: null });
    return b;
}

beforeEach(() => {
    jest.clearAllMocks();
});

describe('P6.1 — cifrado de payload (S4)', () => {
    test('encryptPayload/decryptPayload round-trip sin fuga de texto plano', () => {
        const payload = { message: 'hola', answer: 'mundo', contexts: [{ id: 'a', text: 'ctx' }] };
        const enc = ObservationRepository.encryptPayload(payload);
        expect(typeof enc).toBe('string');
        expect(enc).not.toContain('hola');
        expect(ObservationRepository.decryptPayload(enc)).toEqual(payload);
    });

    test('decryptPayload es idempotente con objetos legacy y null', () => {
        expect(ObservationRepository.decryptPayload(null)).toBeNull();
        expect(ObservationRepository.decryptPayload({ message: 'x' })).toEqual({ message: 'x' });
    });

    test('create cifra el payload antes de insertar', async () => {
        const insertChain = { select: jest.fn(), single: jest.fn() };
        insertChain.select.mockReturnValue(insertChain);
        insertChain.single.mockResolvedValue({ data: { id: '1' }, error: null });
        supabase.from.mockReturnValue({ insert: jest.fn().mockReturnValue(insertChain) });

        await ObservationRepository.create({
            session_id: 's', rag_id: 'r', payload: { message: 'secreto' },
        });

        const inserted = supabase.from.mock.results[0].value.insert.mock.calls[0][0];
        expect(typeof inserted.payload).toBe('string');
        expect(inserted.payload).not.toContain('secreto');
        expect(ObservationRepository.decryptPayload(inserted.payload)).toEqual({ message: 'secreto' });
    });

    test('lecturas descifran el payload', async () => {
        const encrypted = ObservationRepository.encryptPayload({ message: 'hola', answer: '' });
        supabase.from.mockReturnValue(chain([
            { id: 'o1', payload: encrypted },
        ]));

        const rows = await ObservationRepository.getEligibleForSignalExtraction('rag1');
        expect(rows[0].payload).toEqual({ message: 'hola', answer: '' });
    });

    test('getLastMessage descifra el último mensaje', async () => {
        const encrypted = ObservationRepository.encryptPayload({ message: 'último mensaje' });
        supabase.from.mockReturnValue(chain([{ payload: encrypted }]));

        const msg = await ObservationRepository.getLastMessage('rag1', 'u1');
        expect(msg).toBe('último mensaje');
    });
});
