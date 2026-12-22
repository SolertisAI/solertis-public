'use strict';

/**
 * @file UtilityLedgerController.js
 * @description Endpoints del panel de utilidad del propietario del RAG.
 *
 * Módulo de Adquisición de Aprendizaje Continuo.
 * Contrato: docs/continuous-learning-acquisition-technical/03-backend.md §11.
 */

const { control_GestionarAprendizajeContinuo } = require('../controls/control_GestionarAprendizajeContinuo');

class UtilityLedgerController {
    static async getPanel(req, res, next) {
        try {
            const data = await control_GestionarAprendizajeContinuo.obtenerPanel(
                req.params.id, req.ragOwnership.userId
            );
            return res.status(200).json({ data });
        } catch (err) { return next(err); }
    }

    static async getLedger(req, res, next) {
        try {
            const data = await control_GestionarAprendizajeContinuo.obtenerLedger(req.params.id);
            return res.status(200).json({ data });
        } catch (err) { return next(err); }
    }

    static async getDecisions(req, res, next) {
        try {
            const decisions = await control_GestionarAprendizajeContinuo.obtenerDecisiones(req.params.id);
            return res.status(200).json({ data: decisions });
        } catch (err) { return next(err); }
    }

    static async getAudit(req, res, next) {
        try {
            const audit = await control_GestionarAprendizajeContinuo.obtenerAuditoria(req.params.id);
            return res.status(200).json({ data: audit });
        } catch (err) { return next(err); }
    }

    static async approveSuggestion(req, res, next) {
        try {
            const decision = await control_GestionarAprendizajeContinuo.ejecutarDecisionUtilidad(
                req.params.id,
                req.body.decisionId,
                'consolidate',
                req.ragOwnership.userId,
                {
                    expectedVersion: req.body.expectedVersion ?? req.body.state_version ?? null,
                    idempotencyKey: req.headers?.['x-idempotency-key'] || req.body.idempotencyKey || null,
                }
            );
            return res.status(200).json({ data: decision });
        } catch (err) { return next(err); }
    }

    static async applyPrune(req, res, next) {
        try {
            const decision = await control_GestionarAprendizajeContinuo.ejecutarDecisionUtilidad(
                req.params.id,
                req.body.decisionId,
                'prune',
                req.ragOwnership.userId,
                {
                    expectedVersion: req.body.expectedVersion ?? req.body.state_version ?? null,
                    idempotencyKey: req.headers?.['x-idempotency-key'] || req.body.idempotencyKey || null,
                }
            );
            return res.status(200).json({ data: decision });
        } catch (err) { return next(err); }
    }

    static async undo(req, res, next) {
        try {
            const decision = await control_GestionarAprendizajeContinuo.deshacerDecisionUtilidad(
                req.params.id,
                req.body.decisionId,
                req.ragOwnership.userId,
                {
                    expectedVersion: req.body.expectedVersion ?? req.body.state_version ?? null,
                    reason: req.body.reason || null,
                }
            );
            return res.status(200).json({ data: decision });
        } catch (err) { return next(err); }
    }
}

module.exports = UtilityLedgerController;
