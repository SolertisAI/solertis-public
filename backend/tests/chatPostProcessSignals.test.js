'use strict';

/**
 * P2.1 — S6/S7/S8 detección (A5).
 * Verifica los detectores puros (repregunta/corrección) y el enriquecimiento de
 * metadata en `ObservationRecorderService._computeChatMetadata`.
 */

jest.mock('../lib/supabase', () => ({ from: jest.fn(), rpc: jest.fn() }));
jest.mock('../repositories/ObservationRepository', () => ({ getLastMessage: jest.fn() }));

const SignalExtractionService = require('../services/SignalExtractionService');
const ObservationRepository = require('../repositories/ObservationRepository');
const ObservationRecorderService = require('../services/ObservationRecorderService');

beforeEach(() => {
    jest.clearAllMocks();
});

describe('P2.1 — detectores S6/S7 (puros)', () => {
    test('S6: reformulación similar → reprompted', () => {
        expect(SignalExtractionService.detectReprompted('¿Qué es un grafo de conocimiento?', '¿Qué es un grafo de conocimiento exactamente?')).toBe(true);
    });

    test('S6: mensajes distintos → no reprompted', () => {
        expect(SignalExtractionService.detectReprompted('¿Qué es un grafo?', 'Dame el precio del producto')).toBe(false);
    });

    test('S6: sin mensaje previo → no reprompted', () => {
        expect(SignalExtractionService.detectReprompted(null, '¿Qué es un grafo?')).toBe(false);
    });

    test('S7: negación explícita → corrected', () => {
        expect(SignalExtractionService.detectCorrected('no, eso no es correcto')).toBe(true);
        expect(SignalExtractionService.detectCorrected('corrígelo por favor')).toBe(true);
    });

    test('S7: mensaje normal → no corrected', () => {
        expect(SignalExtractionService.detectCorrected('gracias, perfecto')).toBe(false);
        expect(SignalExtractionService.detectCorrected('')).toBe(false);
    });
});

describe('P2.1 — _computeChatMetadata (S6/S7/S8)', () => {
    test('S7: mensaje con corrección marca corrected=true', async () => {
        ObservationRepository.getLastMessage.mockResolvedValue(null);
        const meta = await ObservationRecorderService._computeChatMetadata(
            { answer: 'respuesta' }, { message: 'no es correcto, corrígelo' }, 'rag1'
        );
        expect(meta.corrected).toBe(true);
    });

    test('S8: respuesta vacía marca aborted=true', async () => {
        ObservationRepository.getLastMessage.mockResolvedValue(null);
        const meta = await ObservationRecorderService._computeChatMetadata(
            { answer: '' }, { message: 'hola' }, 'rag1'
        );
        expect(meta.aborted).toBe(true);
    });

    test('S8: ctx.aborted=true marca aborted=true', async () => {
        ObservationRepository.getLastMessage.mockResolvedValue(null);
        const meta = await ObservationRecorderService._computeChatMetadata(
            { answer: 'respuesta' }, { message: 'hola', aborted: true }, 'rag1'
        );
        expect(meta.aborted).toBe(true);
    });

    test('S6: mensaje similar al anterior marca reprompted=true', async () => {
        ObservationRepository.getLastMessage.mockResolvedValue('¿Qué es un grafo de conocimiento?');
        const meta = await ObservationRecorderService._computeChatMetadata(
            { answer: 'respuesta' }, { message: '¿Qué es un grafo de conocimiento exactamente?' }, 'rag1'
        );
        expect(meta.reprompted).toBe(true);
    });

    test('S6: sin mensaje previo no marca reprompted', async () => {
        ObservationRepository.getLastMessage.mockResolvedValue(null);
        const meta = await ObservationRecorderService._computeChatMetadata(
            { answer: 'respuesta' }, { message: 'hola' }, 'rag1'
        );
        expect(meta.reprompted).toBeUndefined();
    });

    test('preserva metadata existente y no lo pisa', async () => {
        ObservationRepository.getLastMessage.mockResolvedValue(null);
        const meta = await ObservationRecorderService._computeChatMetadata(
            { answer: 'respuesta' }, { message: 'hola', metadata: { corrected: true, custom: 1 } }, 'rag1'
        );
        expect(meta.corrected).toBe(true);
        expect(meta.custom).toBe(1);
    });
});
