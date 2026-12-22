'use strict';

/**
 * @file AnalyticsService.js
 * @description Coordinador analítico refactorizado (CU17/CU18) que delega los cálculos
 * en `AnalyticsContext` y las 5 estrategias GoF:
 *   1. `GmvMrrStrategy`
 *   2. `UnitEconomicsStrategy`
 *   3. `BurnRateRunwayStrategy`
 *   4. `OperationalCostsStrategy`
 *   5. `EscrowHealthStrategy`
 *
 * Mantiene 100% de los métodos estáticos existentes para compatibilidad Expand-and-Contract.
 */

const AnalyticsContext = require('./analytics/AnalyticsContext');

const defaultContext = new AnalyticsContext();

class AnalyticsService {
  static getContext() {
    return defaultContext;
  }

  // ── GMV / MRR / Platform KPIs (GmvMrrStrategy) ──
  static async getGMV(params = {}) {
    return defaultContext.getStrategy('gmv_mrr').getGMV(params);
  }

  static async getMRR() {
    return defaultContext.getStrategy('gmv_mrr').getMRR();
  }

  static async getPlatformKPI(params = {}) {
    return defaultContext.getStrategy('gmv_mrr').getPlatformKPI(params);
  }

  static async getGmvByType(params = {}) {
    return defaultContext.getStrategy('gmv_mrr').getGmvByType(params);
  }

  // ── Unit Economics & Marketplace Health (UnitEconomicsStrategy) ──
  static async getTakeRate(params = {}) {
    return defaultContext.getStrategy('unit_economics').getTakeRate(params);
  }

  static async getRevenueConcentration(params = {}) {
    return defaultContext.getStrategy('unit_economics').getRevenueConcentration(params);
  }

  static async getLiquidity(params = {}) {
    return defaultContext.getStrategy('unit_economics').getLiquidity(params);
  }

  static async getTokenUsage(params = {}) {
    return defaultContext.getStrategy('unit_economics').getTokenUsage(params);
  }

  static async getUserRetention(params = {}) {
    return defaultContext.getStrategy('unit_economics').getUserRetention(params);
  }

  static async getStartupMetrics(params = {}) {
    return defaultContext.getStrategy('unit_economics').getStartupMetrics(params);
  }

  static async getAdoptionByType() {
    return defaultContext.getStrategy('unit_economics').getAdoptionByType();
  }

  static async getMcpMetrics() {
    return defaultContext.getStrategy('unit_economics').getMcpMetrics();
  }

  // ── Escrow Health (EscrowHealthStrategy) ──
  static async getEscrowHealth(params = {}) {
    return defaultContext.getStrategy('escrow_health').getEscrowHealth(params);
  }

  // ── Operational Costs (OperationalCostsStrategy) ──
  static async getOperationalCosts(params = {}) {
    return defaultContext.getStrategy('operational_costs').getOperationalCosts(params);
  }

  // ── Burn Rate & Default Alive/Dead Projection (BurnRateRunwayStrategy) ──
  static async getBurnRate(params = {}) {
    return defaultContext.getStrategy('burn_rate_runway').getBurnRate(params);
  }

  static async getDefaultProjection(params = {}) {
    return defaultContext.getStrategy('burn_rate_runway').getDefaultProjection(params);
  }

  // ── Dashboard Completo ──
  static async getFullDashboard(period = {}) {
    return defaultContext.executeFullDashboard(period);
  }
}

module.exports = AnalyticsService;
