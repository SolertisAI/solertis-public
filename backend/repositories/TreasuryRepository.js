'use strict';

const BaseRepository = require('./BaseRepository');

class TreasuryRepository extends BaseRepository {
    constructor() {
        super('company_treasury');
    }

    async getTreasury() {
        const { data, error } = await this.supabase
            .from(this.table)
            .select('*')
            .eq('id', 1)
            .maybeSingle();

        this._throwIfError(error, 'getTreasury');
        if (!data) {
            return { id: 1, cash_balance_cents: 0, updated_at: new Date().toISOString() };
        }
        return data;
    }

    async updateCashBalance(cashBalanceCents, { expectedVersion, actorId, reason } = {}) {
        const parsedExpectedVersion =
            expectedVersion !== undefined && expectedVersion !== null && expectedVersion !== ''
                ? Number(expectedVersion)
                : null;

        const { data, error } = await this.supabase.rpc('atomic_update_treasury', {
            p_new_balance_cents: Number(cashBalanceCents),
            p_expected_version: Number.isInteger(parsedExpectedVersion) ? parsedExpectedVersion : null,
            p_reason: (reason && String(reason).trim()) || 'manual_adjustment',
            p_actor_id: actorId || null,
            p_metadata: {},
        });

        this._throwIfError(error, 'updateCashBalance');

        if (data && data.success === false) {
            const err = new Error(data.message || 'No se pudo actualizar la tesorería.');
            if (data.code === 'VERSION_CONFLICT') {
                err.statusCode = 409;
                err.code = 'VERSION_CONFLICT';
                err.currentVersion = data.current_version;
            } else {
                err.statusCode = 400;
            }
            throw err;
        }

        return {
            id: 1,
            cash_balance_cents: data?.new_balance_cents ?? Number(cashBalanceCents),
            previous_balance_cents: data?.previous_balance_cents,
            delta_cents: data?.delta_cents,
            version: data?.version,
            movement_id: data?.movement_id,
            updated_at: new Date().toISOString(),
        };
    }
}

module.exports = new TreasuryRepository();
