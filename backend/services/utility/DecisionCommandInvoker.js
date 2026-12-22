'use strict';

/**
 * @file DecisionCommandInvoker.js
 * @description Patrón Command (`IUtilityCommand`, `ConsolidateDecisionCommand`,
 * `PruneDecisionCommand`, `DecisionCommandInvoker`) para ejecutar y revertir decisiones
 * del Utility Ledger de forma atómica vía RPCs (CU06).
 *
 * Contratos BD / RPCs:
 *  - `atomic_execute_utility_decision(p_decision_id, p_actor_user_id, p_expected_version, p_idempotency_key)`
 *  - `atomic_undo_utility_decision(p_decision_id, p_actor_user_id, p_reason, p_expected_version)`
 *
 * Reglas:
 *  - Siempre desestructurar `{ data, error } = await supabase.rpc(...)` y verificar `if (error)`.
 *  - Retornar `409 Conflict` (`code: 'VERSION_CONFLICT'`) ante `state_version` obsoleto.
 */

const supabase = require('../../lib/supabase');
const UtilityDecisionRepository = require('../../repositories/UtilityDecisionRepository');
const UtilityConfigService = require('../UtilityConfigService');
const RagConfigRepository = require('../../repositories/RagConfigRepository');

class IUtilityCommand {
    async execute() {
        throw new Error('IUtilityCommand.execute() debe ser implementado.');
    }

    async undo() {
        throw new Error('IUtilityCommand.undo() debe ser implementado.');
    }
}

class BaseUtilityDecisionCommand extends IUtilityCommand {
    /**
     * @param {object} params
     * @param {string} params.ragId
     * @param {string} params.decisionId
     * @param {string|null} [params.actorUserId]
     * @param {number|null} [params.expectedVersion]
     * @param {string|null} [params.idempotencyKey]
     * @param {string|null} [params.reason]
     * @param {object} [params.deps]
     */
    constructor({
        ragId,
        decisionId,
        actorUserId = null,
        expectedVersion = null,
        idempotencyKey = null,
        reason = null,
        deps = {},
    }) {
        super();
        this.ragId = ragId;
        this.decisionId = decisionId;
        this.actorUserId = actorUserId;
        this.expectedVersion = expectedVersion !== undefined && expectedVersion !== null
            ? Number(expectedVersion)
            : null;
        this.idempotencyKey = idempotencyKey || null;
        this.reason = reason || null;

        this.supabaseClient = deps.supabase || supabase;
        this.decisionRepo = deps.decisionRepository || UtilityDecisionRepository;
        this.ragConfigRepo = deps.ragConfigRepository || RagConfigRepository;
    }

    /**
     * Verifica existencia y pertenencia al RAG antes de invocar la RPC.
     */
    async _loadAndVerifyDecision() {
        const decision = await this.decisionRepo.findById(this.decisionId);
        if (!decision || decision.rag_id !== this.ragId) {
            const err = new Error('Decisión no encontrada.');
            err.statusCode = 404;
            throw err;
        }
        return decision;
    }

    _handleRpcOutcome(rpcData, rpcError, defaultErrMsg) {
        if (rpcError) {
            const err = new Error(`${defaultErrMsg}: ${rpcError.message}`);
            err.statusCode = 500;
            throw err;
        }

        if (!rpcData) {
            const err = new Error(defaultErrMsg);
            err.statusCode = 500;
            throw err;
        }

        if (rpcData.success === false) {
            if (rpcData.code === 'VERSION_CONFLICT') {
                const err = new Error(rpcData.message || 'Conflicto de versión en decisión de utilidad.');
                err.statusCode = 409;
                err.code = 'VERSION_CONFLICT';
                err.currentVersion = rpcData.current_version;
                throw err;
            }
            const err = new Error(rpcData.message || defaultErrMsg);
            err.statusCode = /no encontrada/i.test(rpcData.message || '') ? 404 : 400;
            throw err;
        }

        return rpcData;
    }

    async _executeAtomicRpc() {
        const { data, error } = await this.supabaseClient.rpc('atomic_execute_utility_decision', {
            p_decision_id: this.decisionId,
            p_actor_user_id: this.actorUserId,
            p_expected_version: this.expectedVersion,
            p_idempotency_key: this.idempotencyKey,
        });

        return this._handleRpcOutcome(data, error, 'Error al ejecutar decisión de utilidad');
    }

    async undo() {
        const decision = await this._loadAndVerifyDecision();

        if (decision.status === 'undone') {
            return {
                ...decision,
                idempotent: true,
                decision_id: decision.id,
                restored_ux_state: decision.restore_payload?.ux_state_before || 'untested',
            };
        }

        if (decision.status !== 'executed') {
            const err = new Error('La decisión no está ejecutada.');
            err.statusCode = 400;
            throw err;
        }

        if (decision.expires_at && new Date(decision.expires_at) < new Date()) {
            const err = new Error('La ventana de deshacer ya expiró.');
            err.statusCode = 409;
            err.code = 'UNDO_WINDOW_EXPIRED';
            throw err;
        }

        const { data, error } = await this.supabaseClient.rpc('atomic_undo_utility_decision', {
            p_decision_id: this.decisionId,
            p_actor_user_id: this.actorUserId,
            p_reason: this.reason,
            p_expected_version: this.expectedVersion,
        });

        const outcome = this._handleRpcOutcome(data, error, 'Error al revertir decisión de utilidad');

        return {
            ...decision,
            status: 'undone',
            restored_ux_state: outcome.restored_ux_state,
            state_version: outcome.state_version,
            idempotent: outcome.idempotent === true,
        };
    }
}

class ConsolidateDecisionCommand extends BaseUtilityDecisionCommand {
    async execute() {
        const decision = await this._loadAndVerifyDecision();

        if (decision.status === 'executed') {
            return { ...decision, idempotent: true };
        }

        if (!['consolidate', 'promote'].includes(decision.action)) {
            const err = new Error('Esta decisión no se aprueba por esta vía (usa prune/apply).');
            err.statusCode = 400;
            throw err;
        }

        const outcome = await this._executeAtomicRpc();
        return {
            ...decision,
            status: 'executed',
            new_ux_state: outcome.new_ux_state || 'confirmed',
            state_version: outcome.state_version,
            ledger_entry_id: outcome.ledger_entry_id ?? decision.ledger_entry_id ?? null,
            idempotent: outcome.idempotent === true,
        };
    }
}

class PruneDecisionCommand extends BaseUtilityDecisionCommand {
    async execute() {
        const decision = await this._loadAndVerifyDecision();

        if (decision.status === 'executed') {
            return { ...decision, idempotent: true };
        }

        if (decision.action !== 'prune') {
            const err = new Error('La decisión no es de tipo prune.');
            err.statusCode = 400;
            throw err;
        }

        const outcome = await this._executeAtomicRpc();

        // Establecer ventana de deshacer (expires_at) si aún no está definida
        let expiresAt = decision.expires_at || null;
        if (!expiresAt && !outcome.idempotent) {
            try {
                const advanced = await this.ragConfigRepo.findAdvanced(this.ragId);
                const config = UtilityConfigService.mergeDefaults(advanced || {});
                expiresAt = new Date(Date.now() + config.utilityUndoWindowDays * 86400000).toISOString();
                await this.decisionRepo.update(this.decisionId, { expires_at: expiresAt });
            } catch (_) { /* best-effort window stamping */ }
        }

        return {
            ...decision,
            status: 'executed',
            new_ux_state: outcome.new_ux_state || 'pruned',
            state_version: outcome.state_version,
            ledger_entry_id: outcome.ledger_entry_id ?? decision.ledger_entry_id ?? null,
            expires_at: expiresAt,
            idempotent: outcome.idempotent === true,
        };
    }
}

class DecisionCommandInvoker {
    /**
     * Ejecuta un comando `IUtilityCommand`.
     * @param {IUtilityCommand} command
     * @returns {Promise<object>}
     */
    async runCommand(command) {
        if (!command || typeof command.execute !== 'function') {
            throw new Error('DecisionCommandInvoker requiere un comando válido con execute().');
        }
        return command.execute();
    }

    /**
     * Revierte un comando `IUtilityCommand`.
     * @param {IUtilityCommand} command
     * @returns {Promise<object>}
     */
    async undoCommand(command) {
        if (!command || typeof command.undo !== 'function') {
            throw new Error('DecisionCommandInvoker requiere un comando válido con undo().');
        }
        return command.undo();
    }
}

module.exports = {
    IUtilityCommand,
    ConsolidateDecisionCommand,
    PruneDecisionCommand,
    DecisionCommandInvoker,
};
