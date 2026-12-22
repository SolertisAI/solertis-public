'use strict';

const BaseRepository = require('./BaseRepository');

class AssetRepository extends BaseRepository {
    constructor() {
        super('company_assets');
    }

    async getAllAssets() {
        const { data, error } = await this.supabase
            .from(this.table)
            .select('*')
            .is('deleted_at', null)
            .order('purchase_date', { ascending: false });

        this._throwIfError(error, 'getAllAssets');
        return data || [];
    }

    async createAsset({ name, initial_cost_cents, annual_depreciation_rate_pct, purchase_date, description, created_by }) {
        const payload = {
            name,
            initial_cost_cents,
            annual_depreciation_rate_pct,
            purchase_date,
            description: description || null,
        };
        if (created_by) {
            payload.created_by = created_by;
        }
        return this.create(payload);
    }

    async deleteAsset(id) {
        const deletedAt = new Date().toISOString();
        const { error } = await this.supabase
            .from(this.table)
            .update({ deleted_at: deletedAt })
            .eq('id', id);

        this._throwIfError(error, `deleteAsset(${id})`);
        return { success: true, deletedId: id, deleted_at: deletedAt };
    }
}

module.exports = new AssetRepository();
