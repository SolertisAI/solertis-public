'use strict';

/**
 * @file slug.routes.js
 * @description Exposición pública por path `/api/r/:slug` (§2 del Plan Multi-Tenant):
 *   - `GET /api/r/:slug`       -> Detalle público del RAG resuelto por slug (o ID)
 *   - `GET /api/r/:slug/route` -> Metadatos de ruteo cacheados en Redis (`target_db`, `status`, `size_bytes`, `node_count`)
 *   - `POST /api/r/:slug/chat` -> Consulta Chat RAG protegida por Rate Limiting `(rag_id, IP)` en Redis
 */

const express = require('express');
const router = express.Router();

const RagNodeController = require('../controllers/RagNodeController');
const RagChatController = require('../controllers/RagChatController');
const { neo4jTenantRouter } = require('../services/rag/Neo4jTenantRouter');
const { createRagScopedRateLimiter } = require('../middleware/ragTenantProtection');
const rateLimiter = require('../middleware/rateLimiter');

const publicReadRateLimiter = rateLimiter({
  windowMs: 60 * 1000,
  max: 60,
  prefix: 'public-read',
  message: 'Demasiadas lecturas públicas. Intente de nuevo más tarde.',
});

const chatRateLimiter = rateLimiter({
  windowMs: 15 * 60 * 1000,
  max: 50,
  prefix: 'chat',
  message: 'Límite de mensajes de chat alcanzado. Intente de nuevo más tarde.',
});

const ragTenantQueryLimiter = createRagScopedRateLimiter({
  windowMs: 60 * 1000,
  maxPerIp: 25,
  maxPerRag: 150,
  scope: 'chat',
});

/**
 * GET /api/r/:slug/route
 * Devuelve los metadatos seguros del registro de ruteo multi-tenant.
 */
router.get('/:slug/route', publicReadRateLimiter, async (req, res, next) => {
  try {
    const route = await neo4jTenantRouter.resolveRoute(req.params.slug);
    if (!route || route.visibility === 'private') {
      return res.status(404).json({ error: 'RAG no encontrado para el slug especificado.' });
    }
    return res.status(200).json({
      slug: route.slug,
      rag_id: route.rag_id,
      target_db: route.target_db,
      status: route.status,
      size_bytes: route.size_bytes,
      node_count: route.node_count,
    });
  } catch (err) {
    return next(err);
  }
});

/**
 * GET /api/r/:slug
 * Resuelve el slug hacia `req.params.id` y delega en `RagNodeController.getRagDetail`.
 */
router.get('/:slug', publicReadRateLimiter, async (req, res, next) => {
  try {
    const route = await neo4jTenantRouter.resolveRoute(req.params.slug);
    req.params.id = route?.rag_id || req.params.slug;
    return RagNodeController.getRagDetail(req, res, next);
  } catch (err) {
    return next(err);
  }
});

/**
 * POST /api/r/:slug/chat
 * Resuelve primero el slug hacia `req.params.id` para compartir exactamente
 * los mismos buckets de rate limiting (`chat` + `rag:rl:chat:*`) que `/api/rags/:id/chat`,
 * y delega en `RagChatController.chat`.
 */
router.post(
  '/:slug/chat',
  chatRateLimiter,
  async (req, res, next) => {
    try {
      const route = await neo4jTenantRouter.resolveRoute(req.params.slug);
      if (!route) {
        return res.status(404).json({ error: 'RAG no encontrado para el slug especificado.' });
      }
      if (route.status === 'SUSPENDED') {
        return res.status(503).json({ error: 'Este nodo RAG se encuentra temporalmente suspendido.' });
      }
      req.params.id = route.rag_id;
      return next();
    } catch (err) {
      return next(err);
    }
  },
  ragTenantQueryLimiter,
  (req, res, next) => RagChatController.chat(req, res, next)
);

module.exports = router;
