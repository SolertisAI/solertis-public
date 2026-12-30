'use strict';

const McpController = require('../controllers/McpController');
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
    creator_id: 'creator-uuid-1',
    creator_username: 'weather_creator',
    visibility: 'public',
    total_calls: 5,
    revenue_generated_cents: 50,
  };

  return {
    from: jest.fn((table) => {
      if (table === 'mcp_nodes') {
        return {
          select: jest.fn().mockReturnThis(),
          eq: jest.fn().mockReturnThis(),
          single: jest.fn().mockResolvedValue({ data: mcpNodeMock, error: null }),
          update: jest.fn().mockReturnThis(),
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

const SsrfValidator = require('../services/SsrfValidator');

describe('McpController.invokeMcpNode', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    jest.spyOn(SsrfValidator.defaultInstance, 'dnsLookup').mockResolvedValue(['93.184.216.34']);
  });

  it('debe invocar exitosamente un MCP Node desde el API Gateway cobrando al consumidor', async () => {
    supabase.rpc
      .mockResolvedValueOnce({ data: 'usage-log-456', error: null })
      .mockResolvedValueOnce({ data: { settled: true, current_status: 'success' }, error: null });

    const globalFetch = global.fetch;
    global.fetch = jest.fn().mockResolvedValueOnce({
      ok: true,
      json: async () => ({ status: 'sunny', temp: 22 }),
    });

    const req = {
      params: { id: 'mcp-uuid-1' },
      user: { id: 'consumer-uuid-999' },
      body: { city: 'Buenos Aires' },
    };

    const res = {
      status: jest.fn().mockReturnThis(),
      json: jest.fn(),
    };
    const next = jest.fn();

    await McpController.invokeMcpNode(req, res, next);

    expect(supabase.rpc).toHaveBeenCalledWith('atomic_direct_mcp_charge', {
      p_consumer_user_id: 'consumer-uuid-999',
      p_mcp_node_id: 'mcp-uuid-1',
      p_amount: 10,
      p_description: 'Consumo directo de herramienta MCP: Weather MCP Tool',
    });

    expect(res.status).toHaveBeenCalledWith(200);
    expect(res.json).toHaveBeenCalledWith(
      expect.objectContaining({
        data: { status: 'sunny', temp: 22 },
        meta: expect.objectContaining({ status: 'success', charge_cents: 10 }),
      })
    );

    global.fetch = globalFetch;
  });

  it('debe retornar 400 si el payload no cumple con el input_schema', async () => {
    const req = {
      params: { id: 'mcp-uuid-1' },
      user: { id: 'consumer-uuid-999' },
      body: {},
    };

    const res = {
      status: jest.fn().mockReturnThis(),
      json: jest.fn(),
    };
    const next = jest.fn();

    await McpController.invokeMcpNode(req, res, next);

    expect(res.status).toHaveBeenCalledWith(400);
    expect(res.json).toHaveBeenCalledWith(
      expect.objectContaining({ error: expect.stringContaining('Input inválido') })
    );
  });
});
