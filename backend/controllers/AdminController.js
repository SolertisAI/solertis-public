'use strict';

/**
 * @file AdminController.js
 * @description Adaptador Express para el panel administrativo (CU17/CU18/CU19).
 * Delega las operaciones administrativas en la cadena GoF:
 *   AdminAuthProxy (en rutas) -> AuditLoggingDecorator -> control_AuditarFinanzasYTesoreria
 */

const AnalyticsService = require('../services/AnalyticsService');
const control_AuditarFinanzasYTesoreria = require('../controls/control_AuditarFinanzasYTesoreria');
const AuditLoggingDecorator = require('../services/analytics/AuditLoggingDecorator');

const adminFacade = new AuditLoggingDecorator(
  new control_AuditarFinanzasYTesoreria({
    analyticsCtx: AnalyticsService.getContext(),
  })
);

function buildAuthCtx(req) {
  return {
    adminId: req.adminUser?.id || null,
    role: req.adminUser?.role || 'legacy_password',
    ipAddress: req.ip || req.headers?.['x-forwarded-for'] || req.socket?.remoteAddress || null,
    authMethod: req.adminAuthMethod || null,
  };
}

class AdminController {
  static async verifyAuth(req, res, next) {
    try {
      res.json({
        success: true,
        message: 'Autenticación de administración verificada correctamente.',
        role: req.adminUser?.role || 'SUPER_ADMIN',
      });
    } catch (err) { next(err); }
  }

  static async getFullDashboard(req, res, next) {
    try {
      const dashboard = await adminFacade.getFinancialDashboard(buildAuthCtx(req));
      res.json(dashboard);
    } catch (err) { next(err); }
  }

  static async getGMV(req, res, next) {
    try {
      const months = parseInt(req.query.months, 10) || 6;
      res.json(await AnalyticsService.getGMV({ months }));
    } catch (err) { next(err); }
  }

  static async getMRR(req, res, next) {
    try {
      res.json(await AnalyticsService.getMRR());
    } catch (err) { next(err); }
  }

  static async getTakeRate(req, res, next) {
    try {
      const months = parseInt(req.query.months, 10) || 3;
      res.json(await AnalyticsService.getTakeRate({ months }));
    } catch (err) { next(err); }
  }

  static async getPlatformKPI(req, res, next) {
    try {
      const months = parseInt(req.query.months, 10) || 12;
      res.json(await AnalyticsService.getPlatformKPI({ months }));
    } catch (err) { next(err); }
  }

  static async getLiquidity(req, res, next) {
    try {
      const months = parseInt(req.query.months, 10) || 3;
      res.json(await AnalyticsService.getLiquidity({ months }));
    } catch (err) { next(err); }
  }

  static async getRevenueConcentration(req, res, next) {
    try {
      const topN = parseInt(req.query.topN, 10) || 10;
      const months = parseInt(req.query.months, 10) || 3;
      res.json(await AnalyticsService.getRevenueConcentration({ topN, months }));
    } catch (err) { next(err); }
  }

  static async getEscrowHealth(req, res, next) {
    try {
      const months = parseInt(req.query.months, 10) || 3;
      res.json(await AnalyticsService.getEscrowHealth({ months }));
    } catch (err) { next(err); }
  }

  static async getBurnRate(req, res, next) {
    try {
      const months = parseInt(req.query.months, 10) || 3;
      res.json(await AnalyticsService.getBurnRate({ months }));
    } catch (err) { next(err); }
  }

  static async getDefaultProjection(req, res, next) {
    try {
      res.json(await AnalyticsService.getDefaultProjection());
    } catch (err) { next(err); }
  }

  static async getOperationalCosts(req, res, next) {
    try {
      const months = parseInt(req.query.months, 10) || 12;
      res.json(await AnalyticsService.getOperationalCosts({ months }));
    } catch (err) { next(err); }
  }

  static async getStartupMetrics(req, res, next) {
    try {
      const months = parseInt(req.query.months, 10) || 12;
      res.json(await AnalyticsService.getStartupMetrics({ months }));
    } catch (err) { next(err); }
  }

  static async getTreasury(req, res, next) {
    try {
      res.json(await adminFacade.getTreasury(buildAuthCtx(req)));
    } catch (err) { next(err); }
  }

  static async updateTreasury(req, res, next) {
    try {
      const { cash_balance_cents, version, expected_version, reason } = req.body;
      if (cash_balance_cents == null || isNaN(cash_balance_cents)) {
        return res.status(400).json({ error: 'cash_balance_cents es requerido y debe ser numérico.' });
      }
      const expectedVersion = version ?? expected_version;
      const effectiveReason = reason || 'manual_adjustment';

      const result = await adminFacade.updateTreasury(buildAuthCtx(req), {
        cashBalanceCents: Number(cash_balance_cents),
        expectedVersion,
        reason: effectiveReason,
      });

      res.json(result);
    } catch (err) {
      if (err && err.statusCode === 409) {
        return res.status(409).json({
          error: err.message,
          code: err.code || 'VERSION_CONFLICT',
          current_version: err.currentVersion,
        });
      }
      next(err);
    }
  }

  static async getExpenses(req, res, next) {
    try {
      const { startDate, endDate, categories } = req.query;
      const parsedCategories = categories ? String(categories).split(',') : undefined;
      res.json(
        await adminFacade.getExpenses(buildAuthCtx(req), {
          startDate,
          endDate,
          categories: parsedCategories,
        })
      );
    } catch (err) { next(err); }
  }

  static async createExpense(req, res, next) {
    try {
      const { amount_cents, category, provider, description, expense_date } = req.body;
      if (!amount_cents || amount_cents <= 0) {
        return res.status(400).json({ error: 'amount_cents debe ser mayor a 0.' });
      }
      if (!category) {
        return res.status(400).json({ error: 'category es requerida.' });
      }
      const expense = await adminFacade.createExpense(buildAuthCtx(req), {
        amount_cents,
        category,
        provider,
        description,
        expense_date,
      });
      res.status(201).json(expense);
    } catch (err) { next(err); }
  }

  static async deleteExpense(req, res, next) {
    try {
      const { id } = req.params;
      const result = await adminFacade.deleteExpense(buildAuthCtx(req), id);
      res.json(result);
    } catch (err) { next(err); }
  }

  static async getAssets(req, res, next) {
    try {
      res.json(await adminFacade.getAssets(buildAuthCtx(req)));
    } catch (err) { next(err); }
  }

  static async createAsset(req, res, next) {
    try {
      const { name, initial_cost_cents, annual_depreciation_rate_pct, purchase_date, description } = req.body;
      if (!name || !initial_cost_cents || initial_cost_cents <= 0) {
        return res.status(400).json({ error: 'name e initial_cost_cents (>0) son requeridos.' });
      }
      if (annual_depreciation_rate_pct == null || annual_depreciation_rate_pct < 0 || annual_depreciation_rate_pct > 100) {
        return res.status(400).json({ error: 'annual_depreciation_rate_pct debe estar entre 0 y 100.' });
      }
      if (!purchase_date) {
        return res.status(400).json({ error: 'purchase_date es requerida.' });
      }
      const asset = await adminFacade.createAsset(buildAuthCtx(req), {
        name,
        initial_cost_cents,
        annual_depreciation_rate_pct,
        purchase_date,
        description,
      });
      res.status(201).json(asset);
    } catch (err) { next(err); }
  }

  static async deleteAsset(req, res, next) {
    try {
      const { id } = req.params;
      const result = await adminFacade.deleteAsset(buildAuthCtx(req), id);
      res.json(result);
    } catch (err) { next(err); }
  }

  static async runEtl(req, res, next) {
    try {
      const { year, month, providers } = req.body || {};
      const result = await adminFacade.runCostEtl(buildAuthCtx(req), { year, month, providers });
      res.json(result);
    } catch (err) { next(err); }
  }

  static async importCsv(req, res, next) {
    try {
      const { filePath } = req.body || {};
      if (!filePath) return res.status(400).json({ error: 'filePath is required' });
      const result = await adminFacade.importCsv(buildAuthCtx(req), filePath);
      res.json(result);
    } catch (err) { next(err); }
  }

  static async getUserRetention(req, res, next) {
    try {
      const months = parseInt(req.query.months, 10) || 6;
      res.json(await AnalyticsService.getUserRetention({ months }));
    } catch (err) { next(err); }
  }

  static async getTokenUsage(req, res, next) {
    try {
      const months = parseInt(req.query.months, 10) || 1;
      res.json(await AnalyticsService.getTokenUsage({ months }));
    } catch (err) { next(err); }
  }

  static async getAdoption(req, res, next) {
    try {
      res.json(await AnalyticsService.getAdoptionByType());
    } catch (err) { next(err); }
  }

  static async getGmvByType(req, res, next) {
    try {
      const months = parseInt(req.query.months, 10) || 6;
      res.json(await AnalyticsService.getGmvByType({ months }));
    } catch (err) { next(err); }
  }

  static async getMcpMetrics(req, res, next) {
    try {
      res.json(await AnalyticsService.getMcpMetrics());
    } catch (err) { next(err); }
  }

  static async getDocsFeedbackStats(req, res, next) {
    try {
      const DocFeedbackService = require('../services/DocFeedbackService');
      const stats = await DocFeedbackService.getAllStats();
      res.status(200).json({ data: stats });
    } catch (error) { next(error); }
  }

  /**
   * POST /api/admin/utility/recompute — recálculo global del módulo (admin).
   * Body: { ragId?: string } (opcional; si no, todos los RAGs).
   */
  static async recomputeUtility(req, res, next) {
    try {
      const { ragId } = req.body || {};
      const McpVoteService = require('../services/McpVoteService');
      const votes = await McpVoteService.recalculate(ragId || undefined);
      res.status(200).json({ data: { votes, ragId: ragId || null } });
    } catch (err) { next(err); }
  }

  /**
   * GET /api/admin/watchdog — Estado en vivo del SystemHealthGovernor, métricas y decisiones autónomas.
   */
  static async getWatchdogStatus(req, res, next) {
    try {
      const { systemHealthGovernor } = require('../services/monitoring/SystemHealthGovernor');
      const { systemMetricsCollector } = require('../services/monitoring/SystemMetricsCollector');
      // Refrescar snapshot rápido en memoria antes de responder
      systemMetricsCollector.sampleFastMetrics();
      const report = systemHealthGovernor.getStatusReport();
      res.status(200).json(report);
    } catch (err) { next(err); }
  }

  /**
   * POST /api/admin/watchdog/override — Permite forzar manualmente NORMAL / ELEVATED / CRITICAL o volver a AUTO.
   */
  static async overrideWatchdogState(req, res, next) {
    try {
      const { state, reason } = req.body || {};
      const { systemHealthGovernor } = require('../services/monitoring/SystemHealthGovernor');
      const actor = req.adminUser?.email || req.adminUser?.id || 'admin';
      const result = systemHealthGovernor.forceState(state, { reason, actor });
      res.status(200).json({
        success: true,
        ...result,
      });
    } catch (err) { next(err); }
  }

  /**
   * POST /api/admin/watchdog/test-alert — Envía un mensaje de prueba inmediato a Telegram / Webhook.
   */
  static async sendWatchdogTestAlert(req, res, next) {
    try {
      const { alertDispatcher } = require('../services/monitoring/AlertDispatcher');
      const { systemHealthGovernor } = require('../services/monitoring/SystemHealthGovernor');
      const { systemMetricsCollector } = require('../services/monitoring/SystemMetricsCollector');
      const actor = req.adminUser?.email || req.adminUser?.id || 'admin';
      const snap = systemMetricsCollector.sampleFastMetrics();
      const dispatchResult = await alertDispatcher.sendTestAlert(
        actor,
        systemHealthGovernor.getStateName(),
        snap
      );
      res.status(200).json({
        success: dispatchResult.sent,
        ...dispatchResult,
      });
    } catch (err) { next(err); }
  }

  /**
   * GET /api/admin/queues/failed — Inspección de elementos failed/dead_letter (SUPER_ADMIN).
   */
  static async getFailedQueues(req, res, next) {
    try {
      const QueueAdminRepository = require('../repositories/QueueAdminRepository');
      const { queue, limit } = req.query || {};
      const parsedLimit = limit !== undefined ? parseInt(limit, 10) : 50;
      const queues = await QueueAdminRepository.getFailedItems({
        queue: queue || undefined,
        limit: Number.isFinite(parsedLimit) ? parsedLimit : 50,
      });
      res.status(200).json({ queues });
    } catch (err) {
      if (err && err.statusCode === 400) {
        return res.status(400).json({
          error: err.message,
          code: err.code || 'INVALID_QUEUE',
        });
      }
      next(err);
    }
  }

  /**
   * POST /api/admin/queues/:queue/:id/replay — Reencola un elemento failed/dead_letter (SUPER_ADMIN).
   */
  static async replayFailedQueueItem(req, res, next) {
    try {
      const QueueAdminRepository = require('../repositories/QueueAdminRepository');
      const AuditLogService = require('../services/AuditLogService');
      const { queue, id } = req.params || {};

      const result = await QueueAdminRepository.replayFailedItem(queue, id);
      if (!result) {
        return res.status(404).json({
          error: `Elemento '${id}' no encontrado o no elegible para replay en cola '${queue}'.`,
          code: 'QUEUE_ITEM_NOT_FOUND',
        });
      }

      const authCtx = buildAuthCtx(req);
      await AuditLogService.log({
        userId: authCtx.adminId,
        action: 'ADMIN_QUEUE_REPLAY',
        resourceId: `${queue}:${id}`,
        ipAddress: authCtx.ipAddress,
        metadata: {
          actorRole: authCtx.role,
          queue,
          itemId: id,
          newStatus: result.item?.status || null,
        },
      });

      res.status(200).json({
        success: true,
        ...result,
      });
    } catch (err) {
      if (err && err.statusCode === 400) {
        return res.status(400).json({
          error: err.message,
          code: err.code || 'INVALID_QUEUE',
        });
      }
      next(err);
    }
  }
}

module.exports = AdminController;
