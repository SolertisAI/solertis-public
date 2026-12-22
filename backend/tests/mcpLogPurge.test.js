'use strict';

const McpToolRepository = require('../repositories/McpToolRepository');
const mcpLogCleaner = require('../cron/mcpLogCleaner');

jest.mock('../lib/supabase', () => {
  return {
    from: jest.fn(),
  };
});

const supabase = require('../lib/supabase');

describe('Automated MCP Log Purge TDD Tests', () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  describe('McpToolRepository Methods', () => {
    it('should call update to set input_json and output_json to NULL for records older than cutoffDate', async () => {
      const mockLimit = jest.fn().mockResolvedValue({ data: [{ id: '1' }, { id: '2' }], error: null });
      const mockSelect = jest.fn().mockReturnValue({ limit: mockLimit });
      const mockOr = jest.fn().mockReturnValue({ select: mockSelect });
      const mockLt = jest.fn().mockReturnValue({ or: mockOr });
      const mockUpdate = jest.fn().mockReturnValue({ lt: mockLt });

      supabase.from.mockReturnValue({
        update: mockUpdate,
      });

      const cutoffDate = new Date('2026-07-29T00:00:00.000Z');
      const res = await McpToolRepository.truncatePayloadsBefore(cutoffDate, 100);

      expect(supabase.from).toHaveBeenCalledWith('mcp_usage_log');
      expect(mockUpdate).toHaveBeenCalledWith({ input_json: null, output_json: null });
      expect(mockLt).toHaveBeenCalledWith('created_at', cutoffDate.toISOString());
      expect(mockOr).toHaveBeenCalledWith('input_json.not.is.null,output_json.not.is.null');
      expect(mockSelect).toHaveBeenCalledWith('id');
      expect(mockLimit).toHaveBeenCalledWith(100);
      expect(res).toEqual({ affected: 2 });
    });

    it('should call delete for records older than cutoffDate', async () => {
      const mockLimit = jest.fn().mockResolvedValue({ data: [{ id: '1' }], error: null });
      const mockSelect = jest.fn().mockReturnValue({ limit: mockLimit });
      const mockLt = jest.fn().mockReturnValue({ select: mockSelect });
      const mockDelete = jest.fn().mockReturnValue({ lt: mockLt });

      supabase.from.mockReturnValue({
        delete: mockDelete,
      });

      const cutoffDate = new Date('2026-07-05T00:00:00.000Z');
      const res = await McpToolRepository.purgeLogsBefore(cutoffDate, 50);

      expect(supabase.from).toHaveBeenCalledWith('mcp_usage_log');
      expect(mockDelete).toHaveBeenCalled();
      expect(mockLt).toHaveBeenCalledWith('created_at', cutoffDate.toISOString());
      expect(mockSelect).toHaveBeenCalledWith('id');
      expect(mockLimit).toHaveBeenCalledWith(50);
      expect(res).toEqual({ affected: 1 });
    });
  });

  describe('mcpLogCleaner.run() Orchestrator', () => {
    it('should execute both truncation and purge in live mode', async () => {
      jest.spyOn(McpToolRepository, 'truncatePayloadsBefore').mockResolvedValue({ affected: 25 });
      jest.spyOn(McpToolRepository, 'purgeLogsBefore').mockResolvedValue({ affected: 10 });

      const result = await mcpLogCleaner.run({
        retentionDays: 30,
        truncateDays: 7,
        dryRun: false,
        batchSize: 500,
      });

      expect(McpToolRepository.truncatePayloadsBefore).toHaveBeenCalled();
      expect(McpToolRepository.purgeLogsBefore).toHaveBeenCalled();
      expect(result).toEqual({ truncated: 25, deleted: 10, dryRun: false });
    });

    it('should count records without mutating DB in dryRun mode', async () => {
      jest.spyOn(McpToolRepository, 'countTruncatablePayloads').mockResolvedValue(40);
      jest.spyOn(McpToolRepository, 'countPurgableLogs').mockResolvedValue(12);
      jest.spyOn(McpToolRepository, 'truncatePayloadsBefore');
      jest.spyOn(McpToolRepository, 'purgeLogsBefore');

      const result = await mcpLogCleaner.run({
        retentionDays: 30,
        truncateDays: 7,
        dryRun: true,
        batchSize: 500,
      });

      expect(McpToolRepository.truncatePayloadsBefore).not.toHaveBeenCalled();
      expect(McpToolRepository.purgeLogsBefore).not.toHaveBeenCalled();
      expect(result).toEqual({ truncated: 40, deleted: 12, dryRun: true });
    });
  });
});
