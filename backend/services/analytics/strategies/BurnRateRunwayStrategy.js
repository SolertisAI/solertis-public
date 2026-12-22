'use strict';

/**
 * @file BurnRateRunwayStrategy.js
 * @description Estrategia concreta (GoF Strategy — IMetricAggregationStrategy)
 * para cálculo de Burn Rate neto, Runway y proyección Default Alive / Dead.
 */

const OperationalCostsStrategy = require('./OperationalCostsStrategy');
const GmvMrrStrategy = require('./GmvMrrStrategy');

class BurnRateRunwayStrategy {
  constructor({ operationalCostsStrategy, gmvMrrStrategy } = {}) {
    this.operationalCostsStrategy = operationalCostsStrategy || new OperationalCostsStrategy();
    this.gmvMrrStrategy = gmvMrrStrategy || new GmvMrrStrategy();
    this.key = 'burn_rate_runway';
  }

  /**
   * Contrato `IMetricAggregationStrategy.calculate(period)`
   * @param {object} [period]
   */
  async calculate(period = {}) {
    const months = Number(period.months) || 3;
    const projectionMonths = Number(period.projectionMonths) || 24;

    const [burnRate, defaultProjection] = await Promise.all([
      this.getBurnRate({ months }),
      this.getDefaultProjection({ months: projectionMonths }),
    ]);

    return {
      burn_rate: burnRate,
      default_projection: defaultProjection,
    };
  }

  async getBurnRate({ months = 3 } = {}) {
    const costs = await this.operationalCostsStrategy.getOperationalCosts({ months });
    const revenue = await this.gmvMrrStrategy.getMRR();
    const avgMonthlyCost = Math.round(costs.total_cents / months);
    return {
      avg_monthly_cost_cents: avgMonthlyCost,
      avg_monthly_revenue_cents: revenue.mrr_cents,
      net_burn_cents: avgMonthlyCost - revenue.mrr_cents,
      months_of_data: months,
    };
  }

  async getDefaultProjection({ months = 24 } = {}) {
    const burn = await this.getBurnRate({ months: 3 });
    const netBurnMonthly = burn.net_burn_cents;
    if (netBurnMonthly <= 0) {
      return {
        verdict: 'DEFAULT_ALIVE',
        note: 'Profitable or break-even (Ingresos >= Gastos)',
      };
    }
    const absBurn = Math.abs(netBurnMonthly);

    const gmv = await this.gmvMrrStrategy.getGMV({ months: 6 });
    const monthlyRevenues = gmv.monthly || [];
    let growthRate = 0;
    if (monthlyRevenues.length >= 3) {
      const recent = Number(monthlyRevenues[0]?.total_amount_cents || 0);
      const older = Number(monthlyRevenues[monthlyRevenues.length - 1]?.total_amount_cents || 1);
      growthRate = older > 0 ? (recent - older) / older / monthlyRevenues.length : 0;
      growthRate = Math.max(growthRate, 0);
    }

    let currentBurn = absBurn;
    let monthsToZero = 0;
    for (let i = 1; i <= months; i++) {
      currentBurn = currentBurn * (1 - growthRate);
      if (currentBurn <= 0) {
        monthsToZero = i;
        break;
      }
    }

    return {
      verdict: growthRate > 0.05 ? 'DEFAULT_ALIVE' : 'DEFAULT_DEAD',
      monthly_net_burn_cents: absBurn,
      estimated_monthly_growth_rate_pct: Number((growthRate * 100).toFixed(2)),
      months_to_profitability_at_current_growth: monthsToZero || `>${months}`,
      note:
        growthRate > 0.05
          ? 'Revenue growing faster than burn — likely Default Alive if trend holds'
          : 'Burn outpaces growth — raise funds or cut costs to reach Default Alive',
    };
  }
}

module.exports = BurnRateRunwayStrategy;
