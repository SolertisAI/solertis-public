'use strict';

const BaseRepository = require('./BaseRepository');

class ExpenseRepository extends BaseRepository {
    constructor() {
        super('manual_expenses');
    }

    async getExpensesInPeriod({ startDate, endDate, categories } = {}) {
        let query = this.supabase
            .from(this.table)
            .select('*')
            .is('deleted_at', null)
            .order('expense_date', { ascending: false });

        if (startDate) {
            query = query.gte('expense_date', startDate);
        }
        if (endDate) {
            query = query.lte('expense_date', endDate);
        }
        if (categories && Array.isArray(categories) && categories.length > 0) {
            query = query.in('category', categories);
        }

        const { data, error } = await query;
        this._throwIfError(error, 'getExpensesInPeriod');
        return data || [];
    }

    async createExpense({ amount_cents, category, provider, description, expense_date, created_by }) {
        const payload = {
            amount_cents,
            category,
            provider: provider || null,
            description: description || null,
            expense_date: expense_date || new Date().toISOString().slice(0, 10),
        };
        if (created_by) {
            payload.created_by = created_by;
        }
        return this.create(payload);
    }

    async deleteExpense(id) {
        const deletedAt = new Date().toISOString();
        const { error } = await this.supabase
            .from(this.table)
            .update({ deleted_at: deletedAt })
            .eq('id', id);

        this._throwIfError(error, `deleteExpense(${id})`);
        return { success: true, deletedId: id, deleted_at: deletedAt };
    }
}

module.exports = new ExpenseRepository();
