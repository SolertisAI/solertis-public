'use strict';

/**
 * @file PendingItemStates.js
 * @description Patrón State (`IPendingItemState`) para el ciclo de vida de
 * `pending_knowledge_items` (CU06).
 *
 * Transiciones atómicas vía RPC:
 *   `atomic_transition_pending_item(p_item_id, p_new_status, p_expected_version, p_validated_by)`
 *
 * Estados:
 *  - `PendingUntestedState` ('untested' | 'flagged'): permite `promote()` -> `'confirmed'`
 *    y `discard()` -> `'discarded'`.
 *  - `PromotedItemState` ('confirmed'): terminal (rechaza re-promoción o descarte con 409).
 *  - `DiscardedItemState` ('discarded'): terminal (rechaza promoción o re-descarte con 409).
 */

const supabase = require('../../lib/supabase');

class IPendingItemState {
    constructor(deps = {}) {
        this.supabaseClient = deps.supabase || supabase;
    }

    getStateName() {
        throw new Error('IPendingItemState.getStateName() debe ser implementado.');
    }

    toJSON() {
        return { state: this.getStateName() };
    }

    async promote(/* item, validatorId, opts */) {
        const err = new Error(`Transición inválida: no se puede promover desde estado '${this.getStateName()}'.`);
        err.statusCode = 409;
        err.code = 'INVALID_STATE_TRANSITION';
        throw err;
    }

    async discard(/* item, validatorId, opts */) {
        const err = new Error(`Transición inválida: no se puede descartar desde estado '${this.getStateName()}'.`);
        err.statusCode = 409;
        err.code = 'INVALID_STATE_TRANSITION';
        throw err;
    }

    async _invokeTransitionRpc(itemId, newStatus, { expectedVersion = null, validatedBy = null } = {}) {
        const { data, error } = await this.supabaseClient.rpc('atomic_transition_pending_item', {
            p_item_id: itemId,
            p_new_status: newStatus,
            p_expected_version: expectedVersion !== undefined && expectedVersion !== null
                ? Number(expectedVersion)
                : null,
            p_validated_by: validatedBy || null,
        });

        if (error) {
            const err = new Error(`Error en transición de ítem pendiente: ${error.message}`);
            err.statusCode = 500;
            throw err;
        }

        if (!data || data.success === false) {
            if (data?.code === 'VERSION_CONFLICT') {
                const err = new Error(data.message || 'Conflicto de versión en pending_knowledge_items.');
                err.statusCode = 409;
                err.code = 'VERSION_CONFLICT';
                err.currentVersion = data.current_version;
                throw err;
            }
            const err = new Error(data?.message || 'Transición de ítem pendiente rechazada.');
            err.statusCode = /no encontrado/i.test(data?.message || '') ? 404 : 400;
            throw err;
        }

        return data;
    }
}

class PendingUntestedState extends IPendingItemState {
    getStateName() {
        return 'untested';
    }

    async promote(item, validatorId, opts = {}) {
        const outcome = await this._invokeTransitionRpc(item.id, 'confirmed', {
            expectedVersion: opts.expectedVersion ?? null,
            validatedBy: validatorId || null,
        });
        const nextState = new PromotedItemState({ supabase: this.supabaseClient });
        if (typeof item.setState === 'function') item.setState(nextState);
        return {
            itemId: item.id,
            status: 'confirmed',
            stateVersion: outcome.state_version,
            nextState,
        };
    }

    async discard(item, validatorId = null, opts = {}) {
        const outcome = await this._invokeTransitionRpc(item.id, 'discarded', {
            expectedVersion: opts.expectedVersion ?? null,
            validatedBy: validatorId || null,
        });
        const nextState = new DiscardedItemState({ supabase: this.supabaseClient });
        if (typeof item.setState === 'function') item.setState(nextState);
        return {
            itemId: item.id,
            status: 'discarded',
            stateVersion: outcome.state_version,
            nextState,
        };
    }
}

class PromotedItemState extends IPendingItemState {
    getStateName() {
        return 'confirmed';
    }
}

class DiscardedItemState extends IPendingItemState {
    getStateName() {
        return 'discarded';
    }
}

const PendingItemStateFactory = {
    fromStatus(status, deps = {}) {
        switch (status) {
            case 'untested':
            case 'flagged':
                return new PendingUntestedState(deps);
            case 'confirmed':
                return new PromotedItemState(deps);
            case 'discarded':
                return new DiscardedItemState(deps);
            default:
                return new PendingUntestedState(deps);
        }
    },
};

module.exports = {
    IPendingItemState,
    PendingUntestedState,
    PromotedItemState,
    DiscardedItemState,
    PendingItemStateFactory,
};
