'use strict';

const McpNodeService = require('../services/McpNodeService');
const supabase = require('../lib/supabase');

jest.mock('../lib/supabase', () => {
  const mcpNodeMock = {
    id: 'mcp-uuid-1',
    title: 'Weather MCP Tool',
    tool_name: 'get_weather',
    tool_description: 'Obtiene clima',
    input_schema: { type: 'object', properties: { city: { type: 'string' } }, required: ['city'] },
    runtime: 'external-http',
    endpoint_url: 'https://api.external-mcp.com/weather',
    price_per_call_cents: 10,
    timeout_ms: 5000,
    creator_id: 'owner-uuid-1',
    visibility: 'public',
  };

  return {
    from: jest.fn((table) => {
      if (table === 'mcp_nodes') {
        return {
          select: jest.fn().mockReturnThis(),
          eq: jest.fn().mockReturnThis(),
          single: jest.fn().mockResolvedValue({ data: mcpNodeMock, error: null }),
        };
      }
      if (table === 'mcp_usage_log') {
        return {
          update: jest.fn().mockReturnThis(),
          eq: jest.fn().mockResolvedValue({ data: null, error: null }),
        };
      }
      return { select: jest.fn().mockReturnThis(), eq: jest.fn().mockReturnThis() };
    }),
    rpc: jest.fn(),
  };
});

describe('McpNodeService - External-HTTP & Billing', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    jest.spyOn(McpNodeService.ssrfValidator, 'dnsLookup').mockResolvedValue(['93.184.216.34']);
  });

  it('debe ejecutar exitosamente una MCP tool externa cobrando al propietario del RAG', async () => {
    supabase.rpc
      .mockResolvedValueOnce({ data: 'usage-log-123', error: null })
      .mockResolvedValueOnce({ data: { settled: true, current_status: 'success' }, error: null });

    const globalFetch = global.fetch;
    global.fetch = jest.fn().mockResolvedValueOnce({
      ok: true,
      json: async () => ({ temperature: 25, unit: 'C' }),
    });

    const result = await McpNodeService.execute(
      'mcp-uuid-1',
      'rag-node-1',
      'owner-uuid-1',
      { city: 'Bogota' }
    );

    expect(supabase.rpc).toHaveBeenCalledWith('atomic_mcp_charge', {
      p_rag_owner_id: 'owner-uuid-1',
      p_rag_id: 'rag-node-1',
      p_mcp_node_id: 'mcp-uuid-1',
      p_amount: 10,
      p_description: 'Consumo de herramienta MCP: Weather MCP Tool',
    });

    expect(result).toEqual({ temperature: 25, unit: 'C' });

    global.fetch = globalFetch;
  });

  it('debe lanzar McpInsufficientOwnerFundsError cuando el propietario no tiene saldo', async () => {
    supabase.rpc.mockResolvedValueOnce({
      data: null,
      error: { message: 'INSUFFICIENT_RAG_OWNER_FUNDS: Saldo insuficiente' },
    });

    await expect(
      McpNodeService.execute('mcp-uuid-1', 'rag-node-1', 'owner-uuid-1', { city: 'Bogota' })
    ).rejects.toThrow(McpNodeService.McpInsufficientOwnerFundsError);
  });

  it('debe cobrar siempre al consumidor (callerUserId) cuando un consumidor invoca un MCP pago asociado al RAG', async () => {
    supabase.rpc
      .mockResolvedValueOnce({ data: 'usage-log-consumer-1', error: null })
      .mockResolvedValueOnce({ data: { settled: true, current_status: 'success' }, error: null });

    const globalFetch = global.fetch;
    global.fetch = jest.fn().mockResolvedValueOnce({
      ok: true,
      json: async () => ({ temperature: 22, unit: 'C' }),
    });

    const result = await McpNodeService.execute(
      'mcp-uuid-1',
      'rag-node-1',
      'owner-uuid-1',
      { city: 'Madrid' },
      { callerUserId: 'consumer-uuid-99' }
    );

    expect(supabase.rpc).toHaveBeenCalledWith('atomic_direct_mcp_charge', {
      p_consumer_user_id: 'consumer-uuid-99',
      p_mcp_node_id: 'mcp-uuid-1',
      p_amount: 10,
      p_description: 'Consumo de herramienta MCP (rag-node-1): Weather MCP Tool',
    });
    expect(supabase.rpc).not.toHaveBeenCalledWith('atomic_mcp_charge', expect.anything());
    expect(result).toEqual({ temperature: 22, unit: 'C' });

    global.fetch = globalFetch;
  });
});
