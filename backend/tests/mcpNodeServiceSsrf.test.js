'use strict';

const McpNodeService = require('../services/McpNodeService');
const SsrfValidator = require('../services/SsrfValidator');

jest.mock('../lib/supabase', () => ({
  from: jest.fn(),
  rpc: jest.fn(),
}));

const supabase = require('../lib/supabase');

describe('McpNodeService SSRF Protection Integration (TDD)', () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  it('should block execution for SSRF endpoints BEFORE calling atomic_mcp_charge RPC', async () => {
    const mockMcpNode = {
      id: 'mcp-123',
      title: 'Internal Probe Tool',
      endpoint_url: 'http://169.254.169.254/latest/meta-data/',
      timeout_ms: 5000,
      price_per_call_cents: 10,
      input_schema: { type: 'object' },
      is_active: true,
    };

    supabase.from.mockReturnValue({
      select: jest.fn().mockReturnThis(),
      eq: jest.fn().mockReturnThis(),
      single: jest.fn().mockResolvedValue({ data: mockMcpNode, error: null }),
    });

    const mockSsrfValidator = {
      validateUrl: jest.fn().mockRejectedValue(new SsrfValidator.SsrfValidationError('SSRF bloqueado: IP privada detectada')),
    };

    await expect(
      McpNodeService.execute('mcp-123', 'rag-456', 'user-789', {}, { ssrfValidator: mockSsrfValidator })
    ).rejects.toThrow('SSRF bloqueado');

    // Crucial security check: RPC atomic_mcp_charge should NEVER be called if SSRF fails
    expect(supabase.rpc).not.toHaveBeenCalledWith('atomic_mcp_charge', expect.anything());
  });

  it('should validate URL in runExternalHttp before fetching', async () => {
    const mockSsrfValidator = {
      validateUrl: jest.fn().mockRejectedValue(new SsrfValidator.SsrfValidationError('Protocolo no permitido: ftp:')),
    };

    await expect(
      McpNodeService._runExternalHttp('ftp://127.0.0.1/test', {}, 5000, mockSsrfValidator)
    ).rejects.toThrow('Protocolo no permitido');
  });

  it('should reject HTTP redirects (301/302) to prevent SSRF bypass', async () => {
    const mockSsrfValidator = {
      validateUrl: jest.fn().mockResolvedValue(),
    };

    const originalFetch = global.fetch;
    global.fetch = jest.fn().mockResolvedValueOnce({
      ok: false,
      status: 302,
      text: async () => 'Found',
    });

    try {
      await expect(
        McpNodeService._runExternalHttp('https://public-api.com/redirect', {}, 5000, mockSsrfValidator)
      ).rejects.toThrow('HTTP 302');

      expect(global.fetch).toHaveBeenCalledWith(
        'https://public-api.com/redirect',
        expect.objectContaining({ redirect: 'manual' })
      );
    } finally {
      global.fetch = originalFetch;
    }
  });
});
