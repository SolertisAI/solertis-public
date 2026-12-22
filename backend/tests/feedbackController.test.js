'use strict';

/**
 * FeedbackController (capa 4) — feedback explícito + autoreporte (capa 3).
 *
 * Regresión del bug §6.10: `this._recordSignal` lanzaba
 * "Cannot read properties of undefined" (500) porque el método es estático.
 * Estos tests fijan el arreglo (`FeedbackController._recordSignal`).
 */

const FeedbackController = require('../controllers/FeedbackController');

jest.mock('../repositories/SignalRepository', () => ({
    createBatch: jest.fn().mockResolvedValue(undefined),
}));
jest.mock('../repositories/UtilityLedgerRepository', () => ({
    accumulateEvidence: jest.fn().mockResolvedValue(undefined),
}));
jest.mock('../repositories/RagNodeRepository', () => ({
    findSummaryById: jest.fn().mockResolvedValue({ id: 'rag-1', visibility: 'public', creator_id: 'user-1' }),
}));

const SignalRepository = require('../repositories/SignalRepository');
const UtilityLedgerRepository = require('../repositories/UtilityLedgerRepository');
const redisCache = require('../lib/redisCache');

describe('FeedbackController — arreglo this._recordSignal', () => {
    let req, res, next;

    beforeEach(() => {
        jest.clearAllMocks();
        redisCache.clear();
        req = { params: { id: 'rag-1' }, user: { id: 'user-1' }, body: {} };
        res = { status: jest.fn().mockReturnThis(), json: jest.fn() };
        next = jest.fn();
    });

    test('create helpful=false registra señal S5 negativa sin TypeError (500)', async () => {
        req.body = { messageId: 'msg-1', helpful: false };
        await FeedbackController.create(req, res, next);

        expect(next).not.toHaveBeenCalled();
        expect(res.status).toHaveBeenCalledWith(200);
        expect(res.json).toHaveBeenCalledWith({ message: 'Feedback registrado.' });
        expect(SignalRepository.createBatch).toHaveBeenCalledWith([
            expect.objectContaining({ signal_key: 'S5', polarity: 'negative', source: 'user_declared' }),
        ]);
        expect(UtilityLedgerRepository.accumulateEvidence).toHaveBeenCalledWith(
            expect.objectContaining({ itemId: 'msg-1', polarity: 'negative', weight: 0.85 }),
        );
    });

    test('create helpful=true registra polaridad positiva', async () => {
        req.body = { messageId: 'msg-2', helpful: true };
        await FeedbackController.create(req, res, next);

        expect(UtilityLedgerRepository.accumulateEvidence).toHaveBeenCalledWith(
            expect.objectContaining({ polarity: 'positive' }),
        );
    });

    test('selfReport registra señal con itemId y polarity', async () => {
        req.body = { itemId: 'chunk-9', polarity: 'negative' };
        await FeedbackController.selfReport(req, res, next);

        expect(res.status).toHaveBeenCalledWith(200);
        expect(SignalRepository.createBatch).toHaveBeenCalledWith([
            expect.objectContaining({ item_id: 'chunk-9', polarity: 'negative' }),
        ]);
    });

    test('create valida messageId requerido (400)', async () => {
        req.body = { helpful: true };
        await FeedbackController.create(req, res, next);

        expect(next).toHaveBeenCalledWith(expect.objectContaining({ statusCode: 400 }));
        expect(SignalRepository.createBatch).not.toHaveBeenCalled();
    });

    test('selfReport valida polarity inválida (400)', async () => {
        req.body = { itemId: 'chunk-9', polarity: 'neutral' };
        await FeedbackController.selfReport(req, res, next);

        expect(next).toHaveBeenCalledWith(expect.objectContaining({ statusCode: 400 }));
        expect(SignalRepository.createBatch).not.toHaveBeenCalled();
    });
});
