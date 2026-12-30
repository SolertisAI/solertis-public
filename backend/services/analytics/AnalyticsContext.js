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
const defaultAnalyticsRepository = require('../../repositories/AnalyticsRepository');
const { AnalyticsRepository } = require('../../repositories/AnalyticsRepository');
const { redisCache: defaultRedisCache } = require('../../lib/redisCache');
const defaultLogger = require('../../lib/logger');

const DASHBOARD_CACHE_PREFIX = 'admin:dashboard:v1:';
const DASHBOARD_CACHE_TTL_SECONDS = 60;

class AnalyticsContext {
  constructor(deps = {}) {
    this.strategies = new Map();
    this.logger = deps.logger || defaultLogger;
    this.cache = deps.redisCache || defaultRedisCache;
    this.cacheTtlSeconds =
      deps.dashboardCacheTtlSeconds !== undefined
        ? Number(deps.dashboardCacheTtlSeconds)
        : DASHBOARD_CACHE_TTL_SECONDS;
    this._hasExplicitCacheConfig =
      deps.redisCache !== undefined || deps.dashboardCacheTtlSeconds !== undefined;
    this.analyticsRepo =
      deps.analyticsRepository ||
      (deps.supabaseClient ? new AnalyticsRepository(deps.supabaseClient) : defaultAnalyticsRepository);
    this._inFlightDashboards = new Map();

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

  /**
   * Invalida todas las entradas cacheadas del dashboard administrativo en Redis
   * y limpia las promesas en vuelo (singleflight) locales.
   */
  async invalidateDashboardCache() {
    this._inFlightDashboards.clear();
    if (this.cache && typeof this.cache.invalidatePrefix === 'function') {
      try {
        await this.cache.invalidatePrefix(DASHBOARD_CACHE_PREFIX);
      } catch (err) {
        this.logger.warn(
          { err: err?.message || String(err) },
          '[AnalyticsContext] Error invalidando caché de dashboard en Redis'
        );
      }
    }
  }

  async _executeFullDashboardStrategies(period = {}) {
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

  async _loadFullDashboard(period = {}, months = 12, startupMonths = 12) {
    if (this.analyticsRepo && typeof this.analyticsRepo.getAdminDashboardSnapshot === 'function') {
      try {
        const snapshot = await this.analyticsRepo.getAdminDashboardSnapshot({ months, startupMonths });
        if (snapshot && typeof snapshot === 'object' && snapshot.snapshot) {
          return snapshot;
        }
      } catch (err) {
        this.logger.warn(
          { err: err?.message || String(err), code: err?.supabaseCode || null },
          '[AnalyticsContext] Fallback a estrategias JS tras error en get_admin_dashboard_snapshot'
        );
      }
    }
    return this._executeFullDashboardStrategies(period);
  }

  async executeFullDashboard(period = {}) {
    const months = Number(period.months) || 12;
    const startupMonths = Number(period.startupMonths) || 12;
    const cacheKey = `${DASHBOARD_CACHE_PREFIX}${months}:${startupMonths}`;
    const useCache =
      !period.bypassCache &&
      Number.isFinite(this.cacheTtlSeconds) &&
      this.cacheTtlSeconds > 0 &&
      (process.env.NODE_ENV !== 'test' || this._hasExplicitCacheConfig);

    if (useCache && this.cache && typeof this.cache.get === 'function') {
      try {
        const cached = await this.cache.get(cacheKey);
        if (cached && typeof cached === 'object' && cached.snapshot) {
          return cached;
        }
      } catch (err) {
        this.logger.warn(
          { err: err?.message || String(err), cacheKey },
          '[AnalyticsContext] Error leyendo caché de dashboard en Redis'
        );
      }
    }

    if (this._inFlightDashboards.has(cacheKey)) {
      return this._inFlightDashboards.get(cacheKey);
    }

    const promise = (async () => {
      const result = await this._loadFullDashboard(period, months, startupMonths);
      if (useCache && this.cache && typeof this.cache.setEx === 'function' && result && result.snapshot) {
        try {
          await this.cache.setEx(cacheKey, this.cacheTtlSeconds, result);
        } catch (err) {
          this.logger.warn(
            { err: err?.message || String(err), cacheKey },
            '[AnalyticsContext] Error guardando caché de dashboard en Redis'
          );
        }
      }
      return result;
    })();

    this._inFlightDashboards.set(cacheKey, promise);
    try {
      return await promise;
    } finally {
      if (this._inFlightDashboards.get(cacheKey) === promise) {
        this._inFlightDashboards.delete(cacheKey);
      }
    }
  }
}

module.exports = AnalyticsContext;
