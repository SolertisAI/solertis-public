'use strict';

const request = require('supertest');
const express = require('express');

// Mock supabase
jest.mock('../lib/supabase', () => {
  return {
    auth: {
      getUser: jest.fn(async (token) => {
        if (token === 'valid-non-owner-token') {
          return {
            data: { user: { id: 'non-owner-user-id', email: 'other@test.com', user_metadata: {} } },
            error: null,
          };
        }
        return { data: { user: null }, error: new Error('Invalid token') };
      }),
    },
    from: jest.fn((table) => {
      if (table === 'mcp_nodes') {
        return {
          select: jest.fn().mockReturnThis(),
          eq: jest.fn().mockReturnThis(),
          or: jest.fn().mockReturnThis(),
          order: jest.fn().mockReturnThis(),
          limit: jest.fn().mockResolvedValue({
            data: [
              {
                id: 'mcp-1',
                title: 'Community Weather',
                tool_name: 'get_weather',
                tool_description: 'Weather info',
                input_schema: {},
                output_schema: null,
                runtime: 'external-http',
                endpoint_url: 'https://api.weather.com',
                price_per_call_cents: 5,
                visibility: 'public',
              },
            ],
            error: null,
          }),
        };
      }
      if (table === 'rag_nodes') {
        return {
          select: jest.fn().mockReturnThis(),
          eq: jest.fn().mockReturnThis(),
          single: jest.fn().mockResolvedValue({
            data: { id: 'rag-1', creator_id: 'owner-user-id' },
            error: null,
          }),
        };
      }
      return { select: jest.fn().mockReturnThis() };
    }),
    rpc: jest.fn(),
  };
});

const ragRoutes = require('../routes/rag.routes');
const mcpRoutes = require('../routes/mcp.routes');
const errorHandler = require('../middleware/errorHandler');

const app = express();
app.use(express.json());
app.use('/api/rags', ragRoutes);
app.use('/api/mcp', mcpRoutes);
app.use(errorHandler);

describe('MCP Routes & Authorization (Ownership + JWT)', () => {
  it('GET /api/mcp/search debe buscar MCPs públicos', async () => {
    const res = await request(app).get('/api/mcp/search?q=weather');
    expect(res.status).toBe(200);
    expect(Array.isArray(res.body.data)).toBe(true);
    expect(res.body.data[0].tool_name).toBe('get_weather');
  });

  it('POST /api/rags/:ragId/mcp-tools debe responder 401 sin token de autenticación', async () => {
    const res = await request(app)
      .post('/api/rags/rag-1/mcp-tools')
      .send({ mcpNodeId: '12345678-1234-4234-8234-123456789abc' });

    expect(res.status).toBe(401);
  });

  it('POST /api/rags/:ragId/mcp-tools debe denegar 403 si el usuario no es creador del RAG', async () => {
    const res = await request(app)
      .post('/api/rags/rag-1/mcp-tools')
      .set('Authorization', 'Bearer valid-non-owner-token')
      .send({ mcpNodeId: '12345678-1234-4234-8234-123456789abc' });

    expect(res.status).toBe(403);
  });

  it('DELETE /api/rags/:ragId/mcp-tools/:mcpNodeId debe responder 401 sin token de autenticación', async () => {
    const res = await request(app)
      .delete('/api/rags/rag-1/mcp-tools/12345678-1234-4234-8234-123456789abc');

    expect(res.status).toBe(401);
  });

  it('DELETE /api/rags/:ragId/mcp-tools/:mcpNodeId debe denegar 403 si el usuario no es creador del RAG', async () => {
    const res = await request(app)
      .delete('/api/rags/rag-1/mcp-tools/12345678-1234-4234-8234-123456789abc')
      .set('Authorization', 'Bearer valid-non-owner-token');

    expect(res.status).toBe(403);
  });
});
