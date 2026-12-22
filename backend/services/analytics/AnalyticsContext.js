'use strict';

/**
 * @file AnalyticsContext.js
 * @description Contexto Strategy (GoF) que coordina las 5 estrategias de agregación
 * analítica (`GmvMrrStrategy`, `UnitEconomicsStrategy`, `BurnRateRunwayStrategy`,
 * `OperationalCostsStrategy`, `EscrowHealthStrategy`) según `Refactor CU17_CU18.md`.
 */

const GmvMrrStrategy = require('./strategies/GmvMrrStrategy');
const UnitEconomicsStrategy = require('./strategies/UnitEconomicsStrategy');
const BurnRateRunwayStrategy = require('./strategies/BurnRateRunwayStrategy');
const OperationalCostsStrategy = require('./strategies/OperationalCostsStrategy');
const EscrowHealthStrategy = require('./strategies/EscrowHealthStrategy');

class AnalyticsContext {
  constructor(deps = {}) {
    this.strategies = new Map();

    const gmvMrr = deps.gmvMrrStrategy || new GmvMrrStrategy(deps);
    const operationalCosts = deps.operationalCostsStrategy || new OperationalCostsStrategy(deps);
    const escrowHealth = deps.escrowHealthStrategy || new EscrowHealthStrategy(deps);
    const burnRateRunway =
      deps.burnRateRunwayStrategy ||
      new BurnRateRunwayStrategy({
        operationalCostsStrategy: operationalCosts,
        gmvMrrStrategy: gmvMrr,
      });
    const unitEconomics =
      deps.unitEconomicsStrategy ||
      new UnitEconomicsStrategy({
        ...deps,
        gmvMrrStrategy: gmvMrr,
        burnRateRunwayStrategy: burnRateRunway,
      });

    this.registerStrategy('gmv_mrr', gmvMrr);
    this.registerStrategy('unit_economics', unitEconomics);
    this.registerStrategy('burn_rate_runway', burnRateRunway);
    this.registerStrategy('operational_costs', operationalCosts);
    this.registerStrategy('escrow_health', escrowHealth);
  }

  registerStrategy(key, strategy) {
    if (!key || typeof key !== 'string') {
      throw new Error('AnalyticsContext.registerStrategy requiere una clave válida');
    }
    if (!strategy || typeof strategy.calculate !== 'function') {
      throw new Error(`La estrategia "${key}" debe implementar calculate(period)`);
    }
    this.strategies.set(key, strategy);
  }

  getStrategy(key) {
    const strategy = this.strategies.get(key);
    if (!strategy) {
      throw new Error(`Estrategia analítica no registrada: ${key}`);
    }
    return strategy;
  }

  async executeMetric(key, period = {}) {
    const strategy = this.getStrategy(key);
    return strategy.calculate(period);
  }

  async executeFullDashboard(period = {}) {
    const [gmvMrrRes, unitEconRes, burnRes, costsRes, escrowRes] = await Promise.all([
      this.executeMetric('gmv_mrr', period),
      this.executeMetric('unit_economics', period),
      this.executeMetric('burn_rate_runway', period),
      this.executeMetric('operational_costs', period).catch(() => ({
        total_cents: 0,
        by_provider: {},
        items: [],
      })),
      this.executeMetric('escrow_health', period),
    ]);

    const { gmv, mrr, kpis, gmv_by_type: gmvByType } = gmvMrrRes;
    const {
      take_rate: takeRate,
      liquidity,
      startup_metrics: startupMetrics,
      adoption,
    } = unitEconRes;
    const { burn_rate: burn, default_projection: projection } = burnRes;

    return {
      snapshot: {
        date: new Date().toISOString(),
        gmv_cents: gmv.total_cents,
        mrr_cents: mrr.mrr_cents,
        arr_cents: mrr.arr_cents,
        take_rate_pct: takeRate.take_rate_pct,
        net_burn_cents: burn.net_burn_cents,
        escrow_success_rate_pct: escrowRes.success_rate_pct,
        verdict: projection.verdict,
        operational_costs_cents: costsRes.total_cents,
      },
      gmv: gmv.monthly,
      kpis,
      take_rate: takeRate,
      liquidity,
      escrow_health: escrowRes,
      burn_rate: burn,
      default_projection: projection,
      costs: costsRes,
      gmv_by_type: gmvByType,
      adoption,
      startup_metrics: startupMetrics,
    };
  }
}

module.exports = AnalyticsContext;
