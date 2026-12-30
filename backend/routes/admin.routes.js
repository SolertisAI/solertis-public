'use strict';

const express = require('express');
const router = express.Router();
const AdminController = require('../controllers/AdminController');
const { AdminAuthProxy } = require('../proxies/AdminAuthProxy');

// RBAC Protection Proxy (GoF — mitiga DT8):
//   - Lecturas (GET + /auth/verify): SUPER_ADMIN, FINANCE, AUDITOR
//   - Escrituras (POST/PUT/PATCH/DELETE): SUPER_ADMIN, FINANCE (AUDITOR bloqueado con 403)
//   - Autenticación pura Bearer JWT + admin_roles + MFA AAL2 (Fase 7).
const READ_ROLES = ['SUPER_ADMIN', 'FINANCE', 'AUDITOR'];
const WRITE_ROLES = ['SUPER_ADMIN', 'FINANCE'];
const SUPER_ADMIN_ROLES = ['SUPER_ADMIN'];

const requireAdminRead = AdminAuthProxy.requireAdminRole(READ_ROLES);
const requireAdminWrite = AdminAuthProxy.requireAdminRole(WRITE_ROLES);
const requireSuperAdmin = AdminAuthProxy.requireAdminRole(SUPER_ADMIN_ROLES);

// ── Auth verification ──
router.post('/auth/verify', requireAdminRead, AdminController.verifyAuth);

// ── Dashboard completo ──
router.get('/dashboard', requireAdminRead, AdminController.getFullDashboard);

// ── Startup Metrics (LTV, CAC, Runway, Gross Margin) ──
router.get('/startup-metrics', requireAdminRead, AdminController.getStartupMetrics);

// ── Tesorería / Caja ──
router.get('/treasury', requireAdminRead, AdminController.getTreasury);
router.post('/treasury', requireAdminWrite, AdminController.updateTreasury);

// ── Gastos Manuales ──
router.get('/expenses', requireAdminRead, AdminController.getExpenses);
router.post('/expenses', requireAdminWrite, AdminController.createExpense);
router.delete('/expenses/:id', requireAdminWrite, AdminController.deleteExpense);

// ── Activos y Amortizaciones ──
router.get('/assets', requireAdminRead, AdminController.getAssets);
router.post('/assets', requireAdminWrite, AdminController.createAsset);
router.delete('/assets/:id', requireAdminWrite, AdminController.deleteAsset);

// ── GMV ──
router.get('/gmv', requireAdminRead, AdminController.getGMV);

// ── MRR/ARR ──
router.get('/mrr', requireAdminRead, AdminController.getMRR);

// ── Take Rate ──
router.get('/take-rate', requireAdminRead, AdminController.getTakeRate);

// ── Platform KPIs ──
router.get('/kpis', requireAdminRead, AdminController.getPlatformKPI);

// ── Liquidity ──
router.get('/liquidity', requireAdminRead, AdminController.getLiquidity);

// ── Revenue Concentration ──
router.get('/concentration', requireAdminRead, AdminController.getRevenueConcentration);

// ── Escrow Health ──
router.get('/escrow-health', requireAdminRead, AdminController.getEscrowHealth);

// ── Burn Rate ──
router.get('/burn-rate', requireAdminRead, AdminController.getBurnRate);

// ── Default Projection ──
router.get('/default-projection', requireAdminRead, AdminController.getDefaultProjection);

// ── COSTS ──
router.get('/costs', requireAdminRead, AdminController.getOperationalCosts);

// ── ETL ──
router.post('/etl/run', requireAdminWrite, AdminController.runEtl);
router.post('/etl/import-csv', requireAdminWrite, AdminController.importCsv);

// ── Retention ──
router.get('/retention', requireAdminRead, AdminController.getUserRetention);

// ── Token Usage ──
router.get('/token-usage', requireAdminRead, AdminController.getTokenUsage);

// ── Multi-Recurso ──
router.get('/adoption', requireAdminRead, AdminController.getAdoption);
router.get('/gmv-by-type', requireAdminRead, AdminController.getGmvByType);
router.get('/mcp-metrics', requireAdminRead, AdminController.getMcpMetrics);

// ── Docs Feedback ──
router.get('/docs-feedback', requireAdminRead, AdminController.getDocsFeedbackStats);

// ── Módulo de Adquisición de Aprendizaje Continuo ──
router.post('/utility/recompute', requireAdminWrite, AdminController.recomputeUtility);

// ── Watchdog Autónomo y Alertas ($0) — SystemHealthGovernor ──
router.get('/watchdog', requireAdminRead, AdminController.getWatchdogStatus);
router.post('/watchdog/override', requireAdminWrite, AdminController.overrideWatchdogState);
router.post('/watchdog/test-alert', requireAdminWrite, AdminController.sendWatchdogTestAlert);

// ── Inspección y Replay de Colas Fallidas / Dead-Letter (solo SUPER_ADMIN) ──
router.get('/queues/failed', requireSuperAdmin, AdminController.getFailedQueues);
router.post('/queues/:queue/:id/replay', requireSuperAdmin, AdminController.replayFailedQueueItem);

module.exports = router;
