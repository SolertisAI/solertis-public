'use strict';

jest.mock('../lib/supabase', () => ({
  from: jest.fn(),
  rpc: jest.fn(),
}));

const supabase = require('../lib/supabase');
const MaintenanceRepository = require('../repositories/MaintenanceRepository');
const McpToolRepository = require('../repositories/McpToolRepository');
const ObservationRepository = require('../repositories/ObservationRepository');
const mcpLogCleaner = require('../cron/mcpLogCleaner');
const observationCleaner = require('../cron/observationCleaner');
const { StorageRetentionCron } = require('../cron/storageRetentionCron');
const analyticsAggregator = require('../cron/analyticsAggregator');

describe('Sprint 2.3 (D16) — Operational Retention & MaintenanceRepository', () => {
  const originalDryRun = process.env.DRY_RUN;

  beforeEach(() => {
    jest.clearAllMocks();
    jest.restoreAllMocks();
    delete process.env.DRY_RUN;
  });

  afterAll(() => {
    if (originalDryRun === undefined) {
      delete process.env.DRY_RUN;
    } else {
      process.env.DRY_RUN = originalDryRun;
    }
  });

  describe('MaintenanceRepository', () => {
    it('invoca purge_expired_operational_data con batchSize acotado [1, 5000]', async () => {
      const payload = { mcp_usage_log_truncated: 10, mcp_usage_log_deleted: 4, total_affected: 14, batch_size: 500 };
      supabase.rpc.mockResolvedValueOnce({ data: payload, error: null });

      const res = await MaintenanceRepository.purgeExpiredOperationalData(500);
      expect(supabase.rpc).toHaveBeenCalledWith('purge_expired_operational_data', { p_batch_size: 500 });
      expect(res).toEqual(payload);

      supabase.rpc.mockResolvedValueOnce({ data: { total_affected: 0, batch_size: 5000 }, error: null });
      await MaintenanceRepository.purgeExpiredOperationalData(99999);
      expect(supabase.rpc).toHaveBeenLastCalledWith('purge_expired_operational_data', { p_batch_size: 5000 });
    });

    it('propaga errores devueltos por purge_expired_operational_data', async () => {
      supabase.rpc.mockResolvedValueOnce({ data: null, error: { message: 'rpc failed', code: '42501' } });
      await expect(MaintenanceRepository.purgeExpiredOperationalData(200)).rejects.toThrow(/rpc failed/);
    });

    it('valida allowlist estricta en refreshMaterializedView', async () => {
      supabase.rpc.mockResolvedValue({ data: null, error: null });

      await MaintenanceRepository.refreshMaterializedView('mv_monthly_revenue');
      await MaintenanceRepository.refreshMaterializedView('mv_monthly_kpis_by_type');

      expect(supabase.rpc).toHaveBeenNthCalledWith(1, 'refresh_materialized_view', {
        view_name: 'mv_monthly_revenue',
      });
      expect(supabase.rpc).toHaveBeenNthCalledWith(2, 'refresh_materialized_view', {
        view_name: 'mv_monthly_kpis_by_type',
      });

      await expect(MaintenanceRepository.refreshMaterializedView('mv_active_resources')).rejects.toThrow(
        /no permitida/i
      );
      await expect(MaintenanceRepository.refreshMaterializedView('mv_platform_kpis')).rejects.toThrow(
        /no permitida/i
      );
    });
  });

  describe('mcpLogCleaner.run() delegation', () => {
    it('delega el modo real a MaintenanceRepository.purgeExpiredOperationalData', async () => {
      const purgeSpy = jest.spyOn(MaintenanceRepository, 'purgeExpiredOperationalData').mockResolvedValue({
        mcp_usage_log_truncated: 25,
        mcp_usage_log_deleted: 10,
        total_affected: 35,
      });
      const legacyTruncateSpy = jest.spyOn(McpToolRepository, 'truncatePayloadsBefore');
      const legacyPurgeSpy = jest.spyOn(McpToolRepository, 'purgeLogsBefore');

      const result = await mcpLogCleaner.run({
        retentionDays: 60,
        truncateDays: 7,
        dryRun: false,
        batchSize: 500,
      });

      expect(purgeSpy).toHaveBeenCalledWith(500);
      expect(legacyTruncateSpy).not.toHaveBeenCalled();
      expect(legacyPurgeSpy).not.toHaveBeenCalled();
      expect(result).toEqual({ truncated: 25, deleted: 10, dryRun: false });
    });

    it('cuenta registros sin mutar DB en modo dryRun', async () => {
      jest.spyOn(McpToolRepository, 'countTruncatablePayloads').mockResolvedValue(40);
      jest.spyOn(McpToolRepository, 'countPurgableLogs').mockResolvedValue(12);
      const purgeSpy = jest.spyOn(MaintenanceRepository, 'purgeExpiredOperationalData');

      const result = await mcpLogCleaner.run({
        retentionDays: 60,
        truncateDays: 7,
        dryRun: true,
        batchSize: 500,
      });

      expect(purgeSpy).not.toHaveBeenCalled();
      expect(result).toEqual({ truncated: 40, deleted: 12, dryRun: true });
    });
  });

  describe('observationCleaner.run() delegation', () => {
    it('delega el modo real a MaintenanceRepository.purgeExpiredOperationalData', async () => {
      const purgeSpy = jest.spyOn(MaintenanceRepository, 'purgeExpiredOperationalData').mockResolvedValue({
        observation_records_truncated: 18,
        observation_records_deleted: 7,
        total_affected: 25,
      });
      const legacyTruncateSpy = jest.spyOn(ObservationRepository, 'truncatePayloadsBefore');
      const legacyPurgeSpy = jest.spyOn(ObservationRepository, 'purgeBefore');

      const result = await observationCleaner.run({ dryRun: false, batchSize: 300 });

      expect(purgeSpy).toHaveBeenCalledWith(300);
      expect(legacyTruncateSpy).not.toHaveBeenCalled();
      expect(legacyPurgeSpy).not.toHaveBeenCalled();
      expect(result).toEqual({ truncated: 18, deleted: 7, dryRun: false });
    });

    it('mantiene conteo de solo lectura en dryRun', async () => {
      jest.spyOn(ObservationRepository, 'countTruncatablePayloads').mockResolvedValue(9);
      jest.spyOn(ObservationRepository, 'countPurgableRecords').mockResolvedValue(3);
      const purgeSpy = jest.spyOn(MaintenanceRepository, 'purgeExpiredOperationalData');

      const result = await observationCleaner.run({ dryRun: true, batchSize: 300 });

      expect(purgeSpy).not.toHaveBeenCalled();
      expect(result).toEqual({ truncated: 9, deleted: 3, dryRun: true });
    });
  });

  describe('StorageRetentionCron', () => {
    it('difiere ejecución si SystemHealthGovernor indica alta carga', async () => {
      const mockRepo = { purgeExpiredOperationalData: jest.fn() };
      const mockGovernor = {
        shouldDeferNonUrgentCrons: jest.fn().mockReturnValue(true),
        getStateName: jest.fn().mockReturnValue('ELEVATED'),
      };
      const cron = new StorageRetentionCron({ maintenanceRepository: mockRepo, governor: mockGovernor });

      const res = await cron.run({ maxBatches: 5, batchSize: 500, pauseMs: 0 });
      expect(res.deferred).toBe(true);
      expect(mockRepo.purgeExpiredOperationalData).not.toHaveBeenCalled();
    });

    it('corta temprano cuando un lote no alcanza batchSize en ninguna operación', async () => {
      const mockRepo = {
        purgeExpiredOperationalData: jest
          .fn()
          .mockResolvedValueOnce({ job_queue_completed_deleted: 500, total_affected: 500, batch_size: 500 })
          .mockResolvedValueOnce({ job_queue_completed_deleted: 120, total_affected: 120, batch_size: 500 }),
      };
      const mockGovernor = { shouldDeferNonUrgentCrons: jest.fn().mockReturnValue(false) };
      const cron = new StorageRetentionCron({
        maintenanceRepository: mockRepo,
        governor: mockGovernor,
        sleepFn: jest.fn().mockResolvedValue(),
      });

      const res = await cron.run({ maxBatches: 5, batchSize: 500, pauseMs: 10 });
      expect(mockRepo.purgeExpiredOperationalData).toHaveBeenCalledTimes(2);
      expect(res.batches).toBe(2);
      expect(res.totalAffected).toBe(620);
    });

    it('bloquea ejecuciones reentrantes mientras isRunning es true', async () => {
      let release;
      const pending = new Promise((resolve) => {
        release = resolve;
      });
      const mockRepo = { purgeExpiredOperationalData: jest.fn().mockReturnValue(pending) };
      const mockGovernor = { shouldDeferNonUrgentCrons: jest.fn().mockReturnValue(false) };
      const cron = new StorageRetentionCron({ maintenanceRepository: mockRepo, governor: mockGovernor });

      const firstRun = cron.run({ maxBatches: 1, batchSize: 500, pauseMs: 0 });
      const secondRun = await cron.run({ maxBatches: 1, batchSize: 500, pauseMs: 0 });

      expect(secondRun).toMatchObject({ skipped: true, reason: 'already_running' });

      release({ total_affected: 0, batch_size: 500 });
      await firstRun;
      expect(cron.isRunning).toBe(false);
    });
  });

  describe('analyticsAggregator DRY_RUN & MV refresh', () => {
    it('ejecuta refresh de las 2 MVs reales cuando DRY_RUN no está definido y omite mcpLogCleaner', async () => {
      const mockQuery = {
        select: jest.fn().mockReturnThis(),
        gte: jest.fn().mockReturnThis(),
        in: jest.fn().mockResolvedValue({ data: [], error: null }),
      };
      supabase.from.mockReturnValue(mockQuery);

      const refreshSpy = jest.spyOn(MaintenanceRepository, 'refreshMaterializedView').mockResolvedValue(null);
      const mcpSpy = jest.spyOn(mcpLogCleaner, 'run');

      await analyticsAggregator.run();

      expect(refreshSpy.mock.calls.map(([v]) => v)).toEqual([
        'mv_monthly_revenue',
        'mv_monthly_kpis_by_type',
      ]);
      expect(mcpSpy).not.toHaveBeenCalled();
    });

    it('respeta DRY_RUN=true dinámico sin invocar refreshMaterializedView', async () => {
      process.env.DRY_RUN = 'true';
      const mockQuery = {
        select: jest.fn().mockReturnThis(),
        gte: jest.fn().mockReturnThis(),
        in: jest.fn().mockResolvedValue({ data: [], error: null }),
      };
      supabase.from.mockReturnValue(mockQuery);

      const refreshSpy = jest.spyOn(MaintenanceRepository, 'refreshMaterializedView');
      await analyticsAggregator.run();

      expect(refreshSpy).not.toHaveBeenCalled();
    });
  });
});
