/**
 * @file privacy.test.js
 * @description Pruebas de integración para los endpoints de privacidad (GDPR, Ley 25.326, CCPA).
 */

'use strict';

const request = require('supertest');
const express = require('express');

// Mock de Supabase para evitar llamadas reales
const mockUpdate = jest.fn().mockImplementation(() => ({
  eq: jest.fn().mockResolvedValue({ error: null })
}));
const mockSingle = jest.fn();
const mockEq = jest.fn().mockImplementation(() => ({ single: mockSingle }));
const mockSelect = jest.fn().mockImplementation(() => ({ eq: mockEq }));
const mockFrom = jest.fn().mockImplementation(() => ({
  select: mockSelect,
  update: mockUpdate,
  insert: jest.fn().mockResolvedValue({ error: null })
}));

jest.mock('../lib/supabase', () => ({
  auth: {
    getUser: jest.fn().mockResolvedValue({
      data: { user: { id: 'test-user-uuid', email: 'test@example.com' } },
      error: null
    })
  },
  from: (table) => mockFrom(table)
}));

// Mock de authorize para simplificar las pruebas
jest.mock('../middleware/authorize', () => () => (req, res, next) => {
  req.user = { id: 'test-user-uuid', email: 'test@example.com', role: 'Tecnico' };
  next();
});

const app = express();
app.use(express.json());

const userRoutes = require('../routes/user.routes');
app.use('/api/users', userRoutes);
app.use(require('../middleware/errorHandler'));

describe('Rutas de Privacidad y Cumplimiento', () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  it('POST /api/users/consent debe registrar consentimiento con éxito', async () => {
    const res = await request(app)
      .post('/api/users/consent')
      .set('Authorization', 'Bearer token_valido');

    expect(res.statusCode).toBe(200);
    expect(res.body.message).toContain('Consentimiento');
    expect(mockFrom).toHaveBeenCalledWith('users');
  });

  it('GET /api/users/export debe retornar datos estructurados del usuario', async () => {
    mockSingle.mockResolvedValue({
      data: { id: 'test-user-uuid', username: 'testuser', email: 'test@example.com' },
      error: null
    });
    
    // Configurar retornos de tablas secundarias
    mockSelect.mockImplementation(() => {
      return {
        eq: () => ({
          single: mockSingle,
          data: []
        })
      };
    });

    const res = await request(app)
      .get('/api/users/export')
      .set('Authorization', 'Bearer token_valido');

    expect(res.statusCode).toBe(200);
    expect(res.body.data).toBeDefined();
    expect(res.body.data.profile).toBeDefined();
  });

  it('DELETE /api/users/forget debe anonimizar el perfil del usuario', async () => {
    const res = await request(app)
      .delete('/api/users/forget')
      .set('Authorization', 'Bearer token_valido');

    expect(res.statusCode).toBe(200);
    expect(res.body.message).toContain('anonimizados');
    expect(mockFrom).toHaveBeenCalledWith('users');
  });
});
