'use strict';

/**
 * @file UnitEconomicsStrategy.js
 * @description Estrategia concreta (GoF Strategy — IMetricAggregationStrategy)
 * para Unit Economics y salud del marketplace: Take Rate, Liquidity, Revenue Concentration
 * (vía RPC `get_revenue_concentration`), Token Usage, User Retention, Startup Metrics
 * (CAC, LTV, Gross Margin, Runway), Adoption, Platform Depth y MCP Metrics.
 */

const defaultSupabase = require('../../../lib/supabase');
const defaultExpenseRepo = require('../../../repositories/ExpenseRepository');
const defaultTreasuryRepo = require('../../../repositories/TreasuryRepository');
const GmvMrrStrategy = require('./GmvMrrStrategy');
const BurnRateRunwayStrategy = require('./BurnRateRunwayStrategy');

class UnitEconomicsStrategy {
  constructor({
    supabaseClient,
    expenseRepo,
    treasuryRepo,
    gmvMrrStrategy,
    burnRateRunwayStrategy,
  } = {}) {
    this.supabase = supabaseClient || defaultSupabase;
    this.expenseRepo = expenseRepo || defaultExpenseRepo;
    this.treasuryRepo = treasuryRepo || defaultTreasuryRepo;
    this.gmvMrrStrategy = gmvMrrStrategy || new GmvMrrStrategy({ supabaseClient: this.supabase });
    this.burnRateRunwayStrategy = burnRateRunwayStrategy || new BurnRateRunwayStrategy({ gmvMrrStrategy: this.gmvMrrStrategy });
    this.key = 'unit_economics';
  }

  /**
   * Contrato `IMetricAggregationStrategy.calculate(period)`
   * @param {object} [period]
   */
  async calculate(period = {}) {
    const months = Number(period.months) || 3;
    const startupMonths = Number(period.startupMonths) || 12;

    const [takeRate, liquidity, startupMetrics, adoption] = await Promise.all([
      this.getTakeRate({ months }),
      this.getLiquidity({ months }).catch(() => ({
        active_creators: 0,
        active_consumers: 0,
        liquidity_ratio: null,
        monthly_kpis: [],
      })),
      this.getStartupMetrics({ months: startupMonths }).catch(() => ({
        cac_cents: 0,
        ltv_cents: 0,
        ltv_cac_ratio: 0,
        ltv_health: 'yellow',
        churn_rate_pct: 0,
        gross_margin_pct: 0,
        cash_balance_cents: 0,
        monthly_net_burn_cents: 0,
        runway_months: 'profitable',
        runway_health: 'green',
      })),
      this.getAdoptionByType().catch(() => ({ rag_nodes: 0, mcp_nodes: null, total: 0 })),
    ]);

    return {
      take_rate: takeRate,
      liquidity,
      startup_metrics: startupMetrics,
      adoption,
    };
  }

  async getTakeRate({ months = 3 } = {}) {
    const { data, error } = await this.supabase
      .from('transactions')
      .select('platform_fee_cents, amount, created_at')
      .in('type', ['consumption', 'mcp_debit'])
      .gte('created_at', new Date(Date.now() - months * 30 * 86400000).toISOString());
    if (error) throw error;
    const rows = data || [];
    const totalFee = rows.reduce((s, r) => s + Number(r.platform_fee_cents || 0), 0);
    const totalGross = rows.reduce((s, r) => s + Number(r.amount || 0), 0);
    return {
      period_months: months,
      total_gmv_cents: Math.abs(totalGross),
      total_platform_fee_cents: totalFee,
      take_rate_pct: totalGross !== 0 ? Number(((totalFee / Math.abs(totalGross)) * 100).toFixed(2)) : 0,
    };
  }

  /**
   * Concentración de ingresos usando la RPC SQL `get_revenue_concentration(p_months, p_top_n)`
   * con verificación explícita `{ data, error }` y fallback controlado.
   */
  async getRevenueConcentration({ topN = 10, months = 3 } = {}) {
    const since = new Date(Date.now() - months * 30 * 86400000).toISOString();
    const { data, error } = await this.supabase.rpc('get_revenue_concentration', {
      p_months: months,
      p_top_n: topN,
    });
    if (error) {
      return this._revenueConcentrationFallback({ topN, months, since });
    }
    return data;
  }

  async _revenueConcentrationFallback({ topN, since }) {
    const { data: tx } = await this.supabase
      .from('transactions')
      .select('amount, resource_id, created_at')
      .in('type', ['consumption', 'mcp_debit'])
      .gte('created_at', since);

    const { data: nodes } = await this.supabase
      .from('rag_nodes')
      .select('id, creator_id');

    const creatorMap = {};
    for (const n of nodes || []) creatorMap[n.id] = n.creator_id;

    const creatorRevenue = {};
    for (const t of tx || []) {
      const cid = creatorMap[t.resource_id];
      if (cid) creatorRevenue[cid] = (creatorRevenue[cid] || 0) + Math.abs(Number(t.amount));
    }

    const sorted = Object.entries(creatorRevenue).sort((a, b) => b[1] - a[1]);
    const total = sorted.reduce((s, [, v]) => s + v, 0);
    const top = sorted.slice(0, topN);
    const topTotal = top.reduce((s, [, v]) => s + v, 0);

    return {
      top_creators: top.map(([id, rev]) => ({ creator_id: id, revenue_cents: rev })),
      top_n_percent_of_total: total > 0 ? Number(((topTotal / total) * 100).toFixed(1)) : 0,
      total_revenue_cents: total,
    };
  }

  async getLiquidity({ months = 3 } = {}) {
    const since = new Date(Date.now() - months * 30 * 86400000).toISOString();

    const { data: activeConsumers, error: consumerError } = await this.supabase
      .from('transactions')
      .select('user_id')
      .gte('created_at', since)
      .neq('type', 'deposit')
      .order('user_id');

    if (consumerError) throw consumerError;
    const uniqueConsumers = new Set((activeConsumers || []).map((t) => t.user_id));

    const { data: recentRags } = await this.supabase
      .from('rag_nodes')
      .select('creator_id')
      .eq('visibility', 'public')
      .gte('updated_at', since);

    const uniqueCreators = new Set((recentRags || []).map((r) => r.creator_id));

    const { data: monthlyKpis } = await this.supabase
      .from('mv_monthly_kpis_by_type')
      .select('month, take_rate_pct, paying_users, gmv_cents')
      .order('month', { ascending: false })
      .limit(months);

    return {
      months,
      active_creators: uniqueCreators.size,
      active_consumers: uniqueConsumers.size,
      liquidity_ratio:
        uniqueConsumers.size > 0
          ? Number((uniqueCreators.size / uniqueConsumers.size).toFixed(2))
          : null,
      monthly_kpis: monthlyKpis || [],
    };
  }

  async getTokenUsage({ months = 1 } = {}) {
    const since = new Date(Date.now() - months * 30 * 86400000).toISOString();
    const { data, error } = await this.supabase
      .from('transactions')
      .select('amount, platform_fee_cents, created_at, resource_id')
      .eq('type', 'consumption')
      .gte('created_at', since);
    if (error) throw error;
    const rows = data || [];
    return {
      total_consumption_cents: Math.abs(rows.reduce((s, r) => s + Number(r.amount || 0), 0)),
      total_platform_fee_cents: rows.reduce((s, r) => s + Number(r.platform_fee_cents || 0), 0),
      transaction_count: rows.length,
    };
  }

  async getUserRetention({ months = 6 } = {}) {
    const { data, error } = await this.supabase
      .from('user_monthly_revenue')
      .select('user_id, year_month, revenue_cents')
      .gte('year_month', new Date(Date.now() - months * 30 * 86400000).toISOString().slice(0, 10))
      .order('year_month', { ascending: true });
    if (error) throw error;

    const userMonths = {};
    for (const r of data || []) {
      if (!userMonths[r.user_id]) userMonths[r.user_id] = [];
      userMonths[r.user_id].push(r.year_month.slice(0, 7));
    }

    const cohorts = {};
    for (const [uid, monthsList] of Object.entries(userMonths)) {
      const first = monthsList.sort()[0];
      if (!cohorts[first]) cohorts[first] = { users: new Set(), month0: 0 };
      cohorts[first].users.add(uid);
    }

    const result = [];
    for (const [cohortMonth, cohort] of Object.entries(cohorts)) {
      const size = cohort.users.size;
      const monthlyCounts = {};
      for (const uid of cohort.users) {
        const userMons = userMonths[uid] || [];
        for (const m of userMons) {
          const offset = this._monthOffset(cohortMonth, m);
          if (offset >= 0) monthlyCounts[offset] = (monthlyCounts[offset] || 0) + 1;
        }
      }
      result.push({
        cohort: cohortMonth,
        size,
        retention: Object.entries(monthlyCounts).map(([offset, count]) => ({
          month_offset: Number(offset),
          users: count,
          retention_pct: Number(((count / size) * 100).toFixed(1)),
        })),
      });
    }
    return result.sort((a, b) => b.cohort.localeCompare(a.cohort));
  }

  _monthOffset(start, current) {
    const [sy, sm] = start.split('-').map(Number);
    const [cy, cm] = current.split('-').map(Number);
    return (cy - sy) * 12 + (cm - sm);
  }

  async getStartupMetrics({ months = 12 } = {}) {
    const startDate = new Date(Date.now() - months * 30 * 86400000).toISOString();

    let marketingExpensesCents = 0;
    try {
      const marketingExpenses = await this.expenseRepo.getExpensesInPeriod({
        startDate: startDate.slice(0, 10),
        categories: ['marketing'],
      });
      marketingExpensesCents = marketingExpenses.reduce((s, r) => s + Number(r.amount_cents || 0), 0);
    } catch (_) {
      /* fallback 0 */
    }

    let newPayingUsers = 0;
    try {
      const { data } = await this.supabase
        .from('transactions')
        .select('user_id')
        .in('type', ['consumption', 'mcp_debit'])
        .gte('created_at', startDate);
      const uniqueUsers = new Set((data || []).map((t) => t.user_id));
      newPayingUsers = uniqueUsers.size;
    } catch (_) {
      /* fallback 0 */
    }

    const cacCents = Math.round(marketingExpensesCents / Math.max(newPayingUsers, 1));

    const mrr = await this.gmvMrrStrategy.getMRR();
    const activeUsersCount = Math.max(newPayingUsers, 1);
    const arpuCents = Math.round(mrr.mrr_cents / activeUsersCount);

    let churnRate = 0.05;
    try {
      const retention = await this.getUserRetention({ months: 3 });
      if (retention.length > 0 && retention[0].retention.length > 1) {
        const r1 = retention[0].retention[1]?.retention_pct || 95;
        churnRate = Math.max(0, (100 - r1) / 100);
      }
    } catch (_) {
      /* fallback 0.05 */
    }

    const lifespanMonths = churnRate > 0 ? Math.min(1 / churnRate, 60) : 60;
    const ltvCents = Math.round(arpuCents * lifespanMonths);
    const ltvCacRatio =
      cacCents > 0 ? Number((ltvCents / cacCents).toFixed(2)) : Number((ltvCents / 100).toFixed(2));

    const takeRate = await this.getTakeRate({ months: 3 });
    const totalCommissionsCents = takeRate.total_platform_fee_cents;

    let directAiCostsCents = 0;
    try {
      let aiCostsQuery = this.supabase
        .from('operational_costs')
        .select('amount_cents');
      if (typeof aiCostsQuery.is === 'function') {
        aiCostsQuery = aiCostsQuery.is('deleted_at', null);
      }
      const { data: aiCosts } = await aiCostsQuery
        .gte('billing_period', startDate.slice(0, 10));
      directAiCostsCents = (aiCosts || []).reduce((s, r) => s + Number(r.amount_cents || 0), 0);
    } catch (_) {
      /* fallback 0 */
    }

    const grossMarginPct =
      totalCommissionsCents > 0
        ? Number((((totalCommissionsCents - directAiCostsCents) / totalCommissionsCents) * 100).toFixed(1))
        : 0;

    let cashBalanceCents = 0;
    try {
      const treasury = await this.treasuryRepo.getTreasury();
      cashBalanceCents = Number(treasury.cash_balance_cents || 0);
    } catch (_) {
      /* fallback 0 */
    }

    const burn = await this.burnRateRunwayStrategy.getBurnRate({ months: 3 });
    const netBurnMonthlyCents = burn.net_burn_cents;

    let runwayMonths = 'profitable';
    if (netBurnMonthlyCents > 0) {
      runwayMonths = Number((cashBalanceCents / netBurnMonthlyCents).toFixed(1));
    }

    return {
      cac_cents: cacCents,
      ltv_cents: ltvCents,
      ltv_cac_ratio: ltvCacRatio,
      ltv_health: ltvCacRatio >= 3.0 ? 'green' : ltvCacRatio >= 1.0 ? 'yellow' : 'red',
      churn_rate_pct: Number((churnRate * 100).toFixed(1)),
      gross_margin_pct: grossMarginPct,
      cash_balance_cents: cashBalanceCents,
      monthly_net_burn_cents: netBurnMonthlyCents,
      runway_months: runwayMonths,
      runway_health:
        typeof runwayMonths === 'number'
          ? runwayMonths >= 12
            ? 'green'
            : runwayMonths >= 6
            ? 'yellow'
            : 'red'
          : 'green',
    };
  }

  async getAdoptionByType() {
    const { count: ragCount } = await this.supabase
      .from('rag_nodes')
      .select('id', { count: 'exact', head: true })
      .eq('visibility', 'public');

    let mcpCount = null;
    try {
      const { count } = await this.supabase
        .from('mcp_nodes')
        .select('id', { count: 'exact', head: true })
        .eq('visibility', 'public');
      mcpCount = count;
    } catch (_) {
      /* mcp_nodes no existe aún */
    }

    return {
      rag_nodes: ragCount || 0,
      mcp_nodes: mcpCount,
      total: (ragCount || 0) + (mcpCount || 0),
    };
  }

  async getPlatformDepth() {
    const { data: ragCreators } = await this.supabase
      .from('rag_nodes')
      .select('creator_id');

    const ragCreatorIds = new Set();
    for (const r of ragCreators || []) {
      if (r.creator_id) ragCreatorIds.add(r.creator_id);
    }

    const mcpCreatorIds = new Set();
    try {
      const { data: mcpCreators } = await this.supabase
        .from('mcp_nodes')
        .select('creator_id')
        .eq('visibility', 'public')
        .eq('status', 'active');
      for (const m of mcpCreators || []) {
        if (m.creator_id) mcpCreatorIds.add(m.creator_id);
      }
    } catch (_) {
      /* mcp_nodes no existe aún */
    }

    const allCreatorIds = new Set([...ragCreatorIds, ...mcpCreatorIds]);
    const multiTypeCreators = [...allCreatorIds].filter(
      (id) => ragCreatorIds.has(id) && mcpCreatorIds.has(id)
    ).length;

    return {
      total_creators: allCreatorIds.size,
      rag_only_creators: [...ragCreatorIds].filter((id) => !mcpCreatorIds.has(id)).length,
      mcp_only_creators: [...mcpCreatorIds].filter((id) => !ragCreatorIds.has(id)).length,
      multi_type_creators: multiTypeCreators,
    };
  }

  async getMcpMetrics() {
    let totalTools = 0;
    let totalCalls = 0;
    let totalRevenue = 0;

    try {
      const { count } = await this.supabase
        .from('mcp_nodes')
        .select('id', { count: 'exact', head: true })
        .eq('visibility', 'public');
      totalTools = count || 0;
    } catch (_) {
      /* tabla no existe aún */
    }

    try {
      const { data: logs } = await this.supabase
        .from('mcp_usage_log')
        .select('charge_cents, platform_fee_cents, duration_ms, status');
      if (logs) {
        totalCalls = logs.length;
        totalRevenue = logs
          .filter((l) => l.status === 'success')
          .reduce((s, l) => s + (l.platform_fee_cents || 0), 0);
      }
    } catch (_) {
      /* tabla no existe aún */
    }

    try {
      const { data: revenue } = await this.supabase
        .from('mv_monthly_kpis_by_type')
        .select('month, gmv_cents, platform_fee_cents, transaction_count')
        .eq('resource_type', 'mcp')
        .order('month', { ascending: false })
        .limit(12);
      return {
        total_tools: totalTools,
        total_calls: totalCalls,
        total_revenue_cents: totalRevenue,
        monthly: revenue || [],
      };
    } catch (_) {
      return {
        total_tools: totalTools,
        total_calls: totalCalls,
        total_revenue_cents: totalRevenue,
        monthly: [],
      };
    }
  }
}

module.exports = UnitEconomicsStrategy;
