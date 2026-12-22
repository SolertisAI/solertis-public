/**
 * @file rag.routes.js
 * @description Definición de rutas para el recurso RAG.
 *
 * Conecta las URLs de la API con sus controladores y middlewares.
 * Modularizado para usar RagNodeController, RagChatController y RagContributionController.
 */

'use strict';

const express = require('express');
const router = express.Router();

// Middlewares de seguridad y validación (Fase 3)
const authorize = require('../middleware/authorize');
const validate = require('../middleware/validate');
const requireCreator = require('../middleware/requireCreator');
const verifyOwnership = require('../middleware/verifyOwnership');
const rateLimiter = require('../middleware/rateLimiter');
const { createRagScopedRateLimiter } = require('../middleware/ragTenantProtection');
const { communityQuotaGuard } = require('../services/rag/CommunityQuotaAndHardCapGuard');
const { extractOptionalUserId } = require('../lib/securityHelpers');
const catalogReadCacheProxy = require('../proxies/CatalogReadCacheProxy');

// Limitadores de tasa específicos + protección multi-tenant en Redis por (rag_id, IP).
// Fase 0: `prefix` único por limiter (evita colisión cruzada sobre `ratelimit:<ip>`).
const createRagRateLimiter = rateLimiter({ windowMs: 15 * 60 * 1000, max: 10, prefix: 'create-rag', message: "Límite de creación de RAGs alcanzado. Intente de nuevo más tarde." });
const chatRateLimiter = rateLimiter({ windowMs: 15 * 60 * 1000, max: 50, prefix: 'chat', message: "Límite de mensajes de chat alcanzado. Intente de nuevo más tarde." });
const ingestRateLimiter = rateLimiter({ windowMs: 15 * 60 * 1000, max: 10, prefix: 'ingest', message: "Límite de ingestas alcanzado. Intente de nuevo más tarde." });
const waitlistRateLimiter = rateLimiter({ windowMs: 15 * 60 * 1000, max: 10, prefix: 'waitlist', message: "Demasiados intentos de registro en lista de espera." });
const publicReadRateLimiter = rateLimiter({ windowMs: 60 * 1000, max: 60, prefix: 'public-read', message: "Demasiadas lecturas públicas. Intente de nuevo más tarde." });
// Rate limiter dedicado a lotes Edge AI: margen para PDFs grandes (>= 400 req/15 min por usuario),
// con keying por `u:${req.user.id}` cuando hay identidad verificada (evita bloqueos bajo NAT).
const edgeBatchRateLimiter = rateLimiter({
    windowMs: 15 * 60 * 1000,
    max: 400,
    prefix: 'edge-batch',
    keyGenerator: (req) => {
        if (req.user && req.user.id) return `u:${req.user.id}`;
        const ip = req.ip || req.socket?.remoteAddress || 'unknown';
        return ip.replace(/^::ffff:/, '');
    },
    message: "Límite de lotes de ingesta Edge AI alcanzado. Intente de nuevo más tarde.",
});
const ragTenantQueryLimiter = createRagScopedRateLimiter({ windowMs: 60 * 1000, maxPerIp: 25, maxPerRag: 150, scope: 'chat' });
const ragTenantIngestLimiter = createRagScopedRateLimiter({ windowMs: 60 * 1000, maxPerIp: 8, maxPerRag: 20, scope: 'ingest' });
// Scope diferenciado para `edge-chunks`: límites holgados (120 IP / 240 nodo) para no bloquear lotes.
const ragTenantEdgeIngestLimiter = createRagScopedRateLimiter({ windowMs: 60 * 1000, maxPerIp: 120, maxPerRag: 240, scope: 'edge-chunks' });

// Controladores modularizados
const RagNodeController = require('../controllers/RagNodeController');
const RagChatController = require('../controllers/RagChatController');
const RagContributionController = require('../controllers/RagContributionController');
const DiscussionController = require('../controllers/DiscussionController');
const CodeController = require('../controllers/CodeController');
const NotebookController = require('../controllers/NotebookController');
const ForkLikeController = require('../controllers/ForkLikeController');

// Campos requeridos para crear un RAG (según Arquitectura.md y DOC-005)
const RAG_REQUIRED_FIELDS = [
    'title',
    'inference_model',
    'embedding_model',
    'neo4j_uri',
    'neo4j_user',
    'privacy_mode',
];

/**
 * GET /api/rags/community/search
 * Busca RAGs públicos con benchmarks comunitarios (antes de :id para evitar conflicto).
 */
router.get('/community/search', authorize(), RagNodeController.searchCommunityBenchmarks);

// ── Rutas públicas (no requieren autenticación) ───────────────────────────────

/**
 * GET /api/rags/dashboard
 * Devuelve la lista de todos los RAGs públicos y activos para el marketplace.
 * Ruta pública — no requiere JWT (rate limit + caché corta solo para invitados puros).
 */
router.get('/dashboard', publicReadRateLimiter, RagNodeController.getDashboard);

/**
 * GET /api/rags/top-competitions
 * Devuelve el top de competiciones ordenadas por reward pool (descendente).
 * Ruta pública — no requiere JWT.
 */
router.get('/top-competitions', publicReadRateLimiter, RagNodeController.getTopCompetitions);

/**
 * GET /api/rags/top-trending
 * Devuelve el top de nodos trending ordenados por estrellas (descendente).
 * Ruta pública — no requiere JWT.
 */
router.get('/top-trending', publicReadRateLimiter, RagNodeController.getTopTrending);

/**
 * GET /api/rags/community-capacity
 * Devuelve el estado de capacidad de la instancia comunitaria `render_community`
 * (cuota del usuario si está autenticado + estado del Freno de Mano Global al 85%).
 */
router.get('/community-capacity', publicReadRateLimiter, async (req, res, next) => {
    try {
        const userId = await extractOptionalUserId(req);
        const summary = await communityQuotaGuard.getCapacitySummary(userId);
        return res.status(200).json({ status: 'ok', data: summary });
    } catch (err) {
        return next(err);
    }
});

/**
 * POST /api/rags/community-waitlist
 * Registra al usuario autenticado en la Waitlist cuando el Freno de Mano Global (85–90%) está activo.
 */
router.post('/community-waitlist', waitlistRateLimiter, authorize(), async (req, res, next) => {
    try {
        const userId = req.user?.id || null;
        const entry = await communityQuotaGuard.joinWaitlist({
            userId,
            email: req.body?.email || req.user?.email,
            desiredRagName: req.body?.desiredRagName || req.body?.desired_rag_name,
            useCase: req.body?.useCase || req.body?.use_case,
            estimatedMb: req.body?.estimatedMb ?? req.body?.estimated_mb,
        });
        const alreadyRegistered = Boolean(entry?.alreadyRegistered);
        return res.status(alreadyRegistered ? 200 : 201).json({
            status: 'ok',
            message: alreadyRegistered
                ? 'Ya estabas registrado en la lista de espera prioritaria de Solertis Community.'
                : 'Te hemos registrado en la lista de espera prioritaria de Solertis Community.',
            data: entry,
        });
    } catch (err) {
        return next(err);
    }
});

/**
 * POST /api/rags/analyze-ingestion
 * Analiza un conjunto de fuentes propuestas usando `IMassiveCurationStrategy` (`SmartMassiveCurationStrategy`)
 * y recomienda parámetros de curación inteligente cuando detecta ingesta masiva o multi-formato.
 */
router.post('/analyze-ingestion', authorize(), (req, res, next) => {
    try {
        const { smartMassiveCurationStrategy } = require('../services/ingestion/strategies/HybridConceptAndMassiveCurationStrategy');
        const analysis = smartMassiveCurationStrategy.analyzeSources(req.body?.sources || []);
        return res.status(200).json({ status: 'ok', data: analysis });
    } catch (err) {
        return next(err);
    }
});

/**
 * GET /api/rags/:id
 * Obtiene el detalle completo de un RAG específico por su ID.
 * Ruta pública — no requiere JWT (rate limit + caché corta solo para invitados puros).
 */
router.get('/:id', publicReadRateLimiter, RagNodeController.getRagDetail);

/**
 * GET /api/rags/:id/forks
 * Obtiene los forks de un RAG específico.
 */
router.get('/:id/forks', publicReadRateLimiter, RagNodeController.getForks);

/**
 * GET /api/rags/:id/campaign
 * Obtiene la campaña activa/programada de un RAG (proyección segura).
 * Lectura no secreta (visible en /top-competitions público) → authorize() sin
 * ownership estricto. Reemplaza la query directa del frontend a Supabase (T2).
 */
router.get('/:id/campaign', authorize(), RagNodeController.getActiveCampaign);

/**
 * DELETE /api/rags/:id
 * Elimina un RAG. Requiere que el usuario sea el creador.
 */
router.delete('/:id', authorize(), RagNodeController.deleteRag);

/**
 * PATCH /api/rags/:id/status
 * Actualiza el estado del RAG (online/degraded). Requiere ser el creador.
 */
router.patch('/:id/status', authorize(), RagNodeController.updateStatus);

/**
 * PATCH /api/rags/:id/top-k
 * Actualiza el parámetro top_k del RAG. Requiere ser el creador.
 */
router.patch('/:id/top-k', authorize(), RagNodeController.updateTopK);

/**
 * PATCH /api/rags/:id/models
 * Actualiza los modelos de inferencia, embeddings e ingestión. Requiere ser el creador.
 */
router.patch('/:id/models', authorize(), verifyOwnership(), RagNodeController.updateModels);

/**
 * PATCH /api/rags/:id/pricing
 * Actualiza el modelo de monetización (free/paid). Requiere ser el creador.
 */
router.patch('/:id/pricing', authorize(), RagNodeController.updatePricing);

/**
 * PATCH /api/rags/:id/license
 * Actualiza la licencia del RAG. Requiere ser el creador.
 */
router.patch('/:id/license', authorize(), RagNodeController.updateLicense);

/**
 * PATCH /api/rags/:id/advanced-config
 * Actualiza la configuración avanzada del RAG de forma genérica. Requiere ser el creador.
 */
router.patch('/:id/advanced-config', authorize(), RagNodeController.updateAdvancedConfig);


/**
 * POST /api/rags/:id/evaluate
 * Ejecuta evaluación RAGAS completa (inferencia + métricas + poda).
 * Requiere ser el creador del RAG.
 * Body opcional: { evaluationModelId } — si se omite, evalúa con todos los modelos configurados.
 */
router.post('/:id/evaluate', authorize(), RagNodeController.evaluateRagas);

/**
 * GET /api/rags/:id/evaluation-models
 * Lista los modelos de evaluación configurados para este RAG.
 */
router.get('/:id/evaluation-models', publicReadRateLimiter, RagNodeController.getEvaluationModels);

/**
 * POST /api/rags/:id/evaluation-models
 * Añade un modelo de evaluación. Requiere ser el creador.
 * Body: { provider, modelName, apiKey }
 */
router.post('/:id/evaluation-models', authorize(), RagNodeController.addEvaluationModel);

/**
 * DELETE /api/rags/:id/evaluation-models/:modelId
 * Elimina un modelo de evaluación. Requiere ser el creador.
 */
router.delete('/:id/evaluation-models/:modelId', authorize(), RagNodeController.deleteEvaluationModel);

/**
 * GET /api/rags/:id/evaluation-results
 * Obtiene los resultados de evaluación por modelo.
 */
router.get('/:id/evaluation-results', publicReadRateLimiter, RagNodeController.getEvaluationResults);

/**
 * GET /api/rags/:id/eval-detail/:resultId
 * Devuelve el detalle completo (Q, ground truth, contexto, respuesta) de una evaluación.
 * Solo accesible por el creador del RAG (ownership check en el handler + JWT obligatorio).
 */
router.get('/:id/eval-detail/:resultId', authorize(), RagNodeController.getEvalDetail);

/**
 * POST /api/rags/:id/prune/apply
 * Aplica las sugerencias de poda guardadas (no destructivo por defecto).
 * Requiere ser el creador del RAG.
 * Referencia: REPORT-Ideal-Flows.md §3 (Dry-Run + Apply manual)
 */
router.post('/:id/prune/apply', authorize(), RagNodeController.applyPruning);
router.post('/:id/prune/:commandId/undo', authorize(), RagNodeController.undoPrune);
router.get('/:id/prune/history', authorize(), RagNodeController.getPruningHistory);

/**
 * PUT /api/rags/:id/benchmarks
 * Reemplaza los test cases del benchmark. Invalidá evaluaciones previas.
 * Body: { testCases: [{ id, question, ground_truth }] }
 * Requiere ser el creador del RAG.
 */
router.put('/:id/benchmarks', authorize(), RagNodeController.updateBenchmarks);

/**
 * POST /api/rags/:id/benchmarks/community
 * Importa un benchmark comunitario por referencia.
 */
router.post('/:id/benchmarks/community', authorize(), RagNodeController.addCommunityBenchmark);

/**
 * DELETE /api/rags/:id/benchmarks/community/:refId
 * Elimina una referencia comunitaria.
 */
router.delete('/:id/benchmarks/community/:refId', authorize(), RagNodeController.deleteCommunityBenchmark);

/**
 * PATCH /api/rags/:id/ragas-metrics
 * Actualiza las métricas de RAGAS. Requiere ser el creador.
 */
router.patch('/:id/ragas-metrics', authorize(), RagNodeController.updateRagasMetrics);

/**
 * PATCH /api/rags/:id/visibility
 * Actualiza la visibilidad del RAG (public/private). Requiere ser el creador.
 */
router.patch('/:id/visibility', authorize(), RagNodeController.updateVisibility);

/**
 * POST /api/rags/:id/sources
 * Añade una nueva fuente de datos (data_source) a un RAG existente.
 * Requiere ser el creador del RAG.
 */
router.post('/:id/sources', authorize(), ragTenantIngestLimiter, RagNodeController.addSource);
router.delete('/:id/sources/:sourceId', authorize(), RagNodeController.deleteSource);
router.post('/:id/sources/:sourceId/ingest', authorize(), ingestRateLimiter, ragTenantIngestLimiter, RagNodeController.ingestSqlSource);

/**
 * POST /api/rags/:id/ingest/edge-chunks
 * Ingiere chunks pre-vectorizados por Edge AI en el cliente.
 * Fase 0: `authorize()` primero (para keying por `u:${req.user.id}`) + limiters
 * dedicados con margen para lotes (edgeBatchRateLimiter + scope `edge-chunks`).
 */
router.post('/:id/ingest/edge-chunks', authorize(), edgeBatchRateLimiter, ragTenantEdgeIngestLimiter, RagNodeController.ingestEdgeChunks);

/**
 * POST /api/rags/:id/tools
 * Añade una nueva herramienta a un RAG existente.
 */
router.post('/:id/tools', authorize(), RagNodeController.addTool);
router.delete('/:id/tools/:toolId', authorize(), RagNodeController.deleteTool);

/**
 * POST /api/rags/:ragId/mcp-tools
 * DELETE /api/rags/:ragId/mcp-tools/:mcpNodeId
 * Gestiona vinculación de herramientas MCP comunitarias en el RAG.
 */
router.post('/:ragId/mcp-tools', authorize(), RagNodeController.addCommunityMcpTool);
router.delete('/:ragId/mcp-tools/:mcpNodeId', authorize(), RagNodeController.removeCommunityMcpTool);

/**
 * POST /api/rags/:id/skills
 * Añade una nueva habilidad (.md skill) a un RAG existente.
 */
router.post('/:id/skills', authorize(), RagNodeController.addSkill);
router.delete('/:id/skills/:skillId', authorize(), RagNodeController.deleteSkill);

/**
 * POST /api/rags/:id/prompts
 * DELETE /api/rags/:id/prompts/:promptId
 * Añade/elimina prompts atómicamente del JSONB array de un RAG por UUID estable
 * (con compatibilidad temporal para índice numérico legado).
 */
router.post('/:id/prompts', authorize(), RagNodeController.addPrompt);
router.delete('/:id/prompts/:promptId', authorize(), RagNodeController.deletePrompt);

/**
 * PATCH /api/rags/:id/about
 * Actualiza la descripción larga (long_description) de un RAG.
 */
router.patch('/:id/about', authorize(), RagNodeController.updateAbout);

/**
 * PATCH /api/rags/:id/structured-about
 * Actualiza la descripción estructurada (structured_description) de un RAG.
 */
router.patch('/:id/structured-about', authorize(), RagNodeController.updateStructuredAbout);

// ── Rutas protegidas (requieren JWT válido) ───────────────────────────────────

/**
 * POST /api/rags
 * Crea un nuevo RAG completo: guarda en Supabase y genera el manifiesto YAML.
 * Requiere autenticación JWT.
 */
router.post(
    '/',
    createRagRateLimiter,
    authorize(),
    requireCreator,
    RagNodeController.createRag
);

// ── Rutas de Inferencia y RLHF (Fase 5) ───────────────────────────────────────

/**
 * POST /api/rags/:id/chat
 * Inferencia Neo4j para un RAG específico (por chat directo o API key).
 */
router.post('/:id/chat', chatRateLimiter, ragTenantQueryLimiter, RagChatController.chat);

/**
 * POST /api/rags/chat
 * Inferencia Neo4j genérica para clientes externos usando API key.
 */
router.post('/chat', chatRateLimiter, RagChatController.chat);

/**
 * GET /api/rags/:id/sessions
 * Lista las sesiones de chat multi-turno del usuario autenticado para este RAG (CU08).
 */
router.get('/:id/sessions', authorize(), RagChatController.listSessions);

/**
 * GET /api/rags/:id/sessions/:sessionId/messages
 * Obtiene el historial de mensajes de una sesión de chat del usuario (CU08).
 */
router.get('/:id/sessions/:sessionId/messages', authorize(), RagChatController.getSessionMessages);

/**
 * GET /api/rags/:id/tasks
 * Obtiene las tareas de contribución para un RAG.
 */
router.get('/:id/tasks', publicReadRateLimiter, RagContributionController.getContributionTasks);

/**
 * PUT /api/rags/:id/questions
 * Actualiza las preguntas de contribución (RLHF) para el RAG.
 */
router.put('/:id/questions', authorize(), RagContributionController.updateQuestions);

/**
 * POST /api/rags/:id/contributions
 * Registra una contribución RLHF.
 */
router.post('/:id/contributions', authorize(), RagContributionController.addContribution);

/**
 * GET /api/rags/:id/contributions
 * Obtiene la lista de contribuciones enviadas para este RAG.
 */
router.get('/:id/contributions', authorize(), RagContributionController.getContributions);

/**
 * GET /api/rags/:id/star
 * Devuelve si el usuario actual ya dio estrella al RAG y el total actual.
 */
router.get('/:id/star', authorize(), RagNodeController.getStarStatus);

/**
 * POST /api/rags/:id/star
 * Toggle de estrella: si el usuario ya la dio → la quita; si no → la agrega.
 */
router.post('/:id/star', authorize(), RagNodeController.toggleStar);

/**
 * GET /api/rags/:id/keys
 * Obtiene la API key del usuario para el RAG.
 */
router.get('/:id/keys', authorize(), RagChatController.getApiKey);

/**
 * POST /api/rags/:id/keys
 * Crea una nueva API key para el usuario.
 */
router.post('/:id/keys', authorize(), RagChatController.createApiKey);

/**
 * DELETE /api/rags/:id/keys/:keyId
 * Elimina una API key específica por su UUID.
 */
router.delete('/:id/keys/:keyId', authorize(), RagChatController.deleteApiKey);


/**
 * GET /api/rags/:id/discussions
 * Obtiene la lista de discusiones para el RAG
 */
router.get('/:id/discussions', publicReadRateLimiter, DiscussionController.getDiscussions);

/**
 * POST /api/rags/:id/discussions
 * Crea una nueva discusión en el RAG
 */
router.post('/:id/discussions', authorize(), DiscussionController.createDiscussion);


/**
 * GET /api/rags/:id/scripts/votes
 * Obtiene el estado de votos del usuario para todos los scripts/notebooks
 */
router.get('/:id/scripts/votes', authorize(), CodeController.getVoteStatuses);

/**
 * GET /api/rags/:id/scripts
 * Obtiene la lista de scripts para el RAG
 */
router.get('/:id/scripts', publicReadRateLimiter, CodeController.getScripts);

/**
 * GET /api/rags/:id/scripts/:scriptId
 * Obtiene el contenido de un script específico en solo lectura (anti-IDOR).
 */
router.get('/:id/scripts/:scriptId', publicReadRateLimiter, CodeController.getScriptById);

/**
 * POST /api/rags/:id/scripts
 * Crea un nuevo script en el RAG
 */
router.post('/:id/scripts', authorize(), CodeController.createScript);

/**
 * POST /api/rags/:id/scripts/:scriptId/vote
 * Toggle voto del usuario en un script/notebook.
 */
router.post('/:id/scripts/:scriptId/vote', authorize(), CodeController.toggleScriptVote);

/**
 * DELETE /api/rags/:id/scripts/:scriptId
 * Elimina un script (solo el uploader o el owner del RAG).
 */
router.delete('/:id/scripts/:scriptId', authorize(), CodeController.deleteScript);

/**
 * GET /api/rags/:id/notebooks
 * Lista los Jupyter notebooks subidos para este RAG node.
 */
router.get('/:id/notebooks', publicReadRateLimiter, NotebookController.getNotebooks);

/**
 * POST /api/rags/:id/notebooks
 * Sube un nuevo Jupyter notebook (.ipynb) para este RAG node.
 * Body: { name: string, content: string (JSON stringified .ipynb) }
 */
router.post('/:id/notebooks', authorize(), NotebookController.uploadNotebook);

/**
 * GET /api/rags/:id/notebooks/:nid/download
 * Genera una URL firmada de Supabase Storage para descargar el notebook.
 * Exige JWT: la descarga `.ipynb` queda bloqueada a invitados a nivel API.
 */
router.get('/:id/notebooks/:nid/download', authorize(), NotebookController.downloadNotebook);

/**
 * GET /api/rags/:id/notebooks/:nid/file
 * Entrega el archivo .ipynb directamente de la base de datos.
 * Exige JWT: política estricta de solo lectura en modo anónimo (sin descarga `.ipynb`).
 */
router.get('/:id/notebooks/:nid/file', publicReadRateLimiter, authorize(), NotebookController.getNotebookFile);

/**
 * DELETE /api/rags/:id/notebooks/:nid
 * Elimina un notebook (solo el uploader o el owner del RAG).
 */
router.delete('/:id/notebooks/:nid', authorize(), NotebookController.deleteNotebook);

/**
 * GET /api/rags/:id/forks/:forkId/like
 * Obtiene el estado de like del usuario autenticado para un fork.
 */
router.get('/:id/forks/:forkId/like', authorize(), ForkLikeController.getLikeStatus);

/**
 * POST /api/rags/:id/forks/:forkId/like
 * Toggle like en un fork. Requiere autenticación.
 */
router.post('/:id/forks/:forkId/like', authorize(), ForkLikeController.toggleLike);

module.exports = router;
