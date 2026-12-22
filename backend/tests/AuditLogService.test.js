/**
 * @file AuditLogService.test.js
 * @description Pruebas unitarias para el servicio AuditLogService.
 */

'use strict';

const mockInsert = jest.fn().mockResolvedValue({ error: null });
const mockFrom = jest.fn().mockImplementation(() => ({ insert: mockInsert }));

jest.mock('../lib/supabase', () => ({
  from: (table) => mockFrom(table)
}));

const AuditLogService = require('../services/AuditLogService');

describe('Service: AuditLogService', () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  it('debe registrar un log de auditoría en Supabase y escribir en consola', async () => {
    const consoleSpy = jest.spyOn(console, 'log').mockImplementation(() => {});
    
    await AuditLogService.log({
      userId: 'user-123',
      action: 'CREATE_RAG',
      resourceId: 'rag-789',
      ipAddress: '1.1.1.1',
      metadata: { category: 'Finance' }
    });

    expect(mockFrom).toHaveBeenCalledWith('audit_logs');
    expect(mockInsert).toHaveBeenCalledWith(expect.objectContaining({
      user_id: 'user-123',
      action: 'CREATE_RAG',
      resource_id: 'rag-789',
      ip_address: '1.1.1.1',
      metadata: { category: 'Finance' }
    }));
    
    expect(consoleSpy).toHaveBeenCalled();
    consoleSpy.mockRestore();
  });
});
