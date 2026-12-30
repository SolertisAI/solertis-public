/**
 * Solertis Backend - Entry Point
 *
 * Servidor Express mínimo que configura middleware global de seguridad,
 * CORS, manejo de errores y el conjunto de rutas base de la API.
 */

"use strict";

const express = require("express");
const cors = require("cors");
const helmet = require("helmet");
const dotenv = require("dotenv");
const dns = require("node:dns");
const { execSync } = require("node:child_process");

// Forzar resolución IPv4 primero para evitar timeouts de fetch (undici) en Node 18+
dns.setDefaultResultOrder("ipv4first");

// Cargar variables de entorno desde .env
dotenv.config();

// ── Validación de arranque: ENCRYPTION_KEY (P6.1 / R1) ──────────────────────
// El cifrado de credenciales (API keys, Neo4j/Pinecone) y de observation_records.payload
// depende de esta clave. Sin ella, el módulo de aprendizaje continuo fallaría en silencio.
if (process.env.NODE_ENV !== "test") {
    const encryptionKey = process.env.ENCRYPTION_KEY || "";
    if (encryptionKey.length < 64) {
        console.error("❌ ENCRYPTION_KEY no está configurada o es inválida (se esperan 64 caracteres hex = 32 bytes).");
        console.error("   Generar con: openssl rand -hex 32");
        process.exit(1);
    }
}

// ── Visibilidad de deploy (P0.1) ──────────────────────────────────────────────
// Resuelve el commit SHA del build para exponerlo en /health. Prioridad:
// variables de entorno de la plataforma (Render/Heroku) → git rev-parse local.
function resolveCommitSha() {
    const envSha =
        process.env.RENDER_GIT_COMMIT ||
        process.env.SOURCE_VERSION || // Heroku
        process.env.COMMIT_SHA ||
        process.env.GIT_COMMIT;
    if (envSha) return envSha;
    try {
        return execSync("git rev-parse HEAD", { encoding: "utf8" }).trim();
    } catch (_) {
        return null;
    }
}

const BUILD_COMMIT = resolveCommitSha();
const BUILT_AT = process.env.BUILT_AT || new Date().toISOString();


const errorHandler = require("./middleware/errorHandler");
const { createCsrfOriginGuard } = require("./middleware/csrfOriginGuard");
const supabase = require("./lib/supabase");
const {
  SESSION_COOKIE_NAME,
  cookieParserMiddleware,
  extractJwtToken,
  invalidateJwtToken,
} = require("./lib/authHelpers");

// ── Importar rutas ────────────────────────────────────────────────────────────
const authRoutes = require("./routes/auth.routes");
const ragRoutes = require("./routes/rag.routes");
const walletRoutes = require("./routes/wallet.routes");
const discussionRoutes = require("./routes/discussion.routes");
const userRoutes = require("./routes/user.routes");
const jobRoutes = require("./routes/job.routes");
const campaignRoutes = require("./routes/campaign.routes");
const modelRoutes = require("./routes/model.routes");
const adminRoutes = require("./routes/admin.routes");
const discoverRoutes = require("./routes/discover.routes");
const mcpRoutes = require("./routes/mcp.routes");
const mcpVoteRoutes = require("./routes/mcpVote.routes");
const utilityRoutes = require("./routes/utility.routes");
const docsRoutes = require("./routes/docs.routes");
const notificationRoutes = require("./routes/notification.routes");
const paypalRoutes = require("./routes/paypal.routes");
const slugRoutes = require("./routes/slug.routes");
const paypalService = require("./services/PayPalService");

// ── Importar servicios de background ──────────────────────────────────────────
const JobQueueService = require("./services/JobQueueService");
const EscrowReconciliationService = require("./services/EscrowReconciliationService");
const CampaignReconciliationService = require("./services/CampaignReconciliationService");
const AnalyticsAggregator = require("./cron/analyticsAggregator");
const storageRetentionCron = require("./cron/storageRetentionCron");
const PendingQueuePurger = require("./cron/pendingQueuePurger");
const ContinuousLearningCron = require("./cron/continuousLearningCron");
const { ragSyncOutboxWorker } = require("./workers/RagSyncOutboxWorker");
const { financialOutboxWorker } = require("./workers/FinancialOutboxWorker");
const { keyVaultService } = require("./services/security/KeyVaultService");
const { systemMetricsCollector } = require("./services/monitoring/SystemMetricsCollector");
const { systemHealthGovernor } = require("./services/monitoring/SystemHealthGovernor");
const { alertDispatcher } = require("./services/monitoring/AlertDispatcher");
const LLMHelper = require("./services/LLMHelper");
const Neo4jHelper = require("./services/Neo4jHelper");
const { redisCache } = require("./lib/redisCache");
const orphanUploadJanitor = require("./services/OrphanUploadJanitor");
const chatStreamSubject = require("./services/chat/ChatStreamSubject");
const { SSEStreamStrategy } = require("./services/gateway/ResponseStrategies");
const mcpSessionContext = require("./lib/mcpSessionContext");

// Suscribir AlertDispatcher (Observer) al SystemHealthGovernor (State/Subject)
systemHealthGovernor.subscribe(alertDispatcher);
// Registrar hook de liberación de pipelines ONNX Edge AI ante presión de memoria (M1 / CU23)
systemHealthGovernor.registerMemoryCleanupHook(function releaseEdgePipelines() {
    return LLMHelper.releaseEdgePipelines();
});

// ── Inicializar app ───────────────────────────────────────────────────────────
const app = express();
const PORT = process.env.PORT || 3001;

// ── Trust proxy (Render) — T13 ────────────────────────────────────────────────
// Render enruta el tráfico detrás de 1 proxy. Con `trust proxy = 1` (fijado
// ANTES de cualquier middleware que use `req.ip`), Express resuelve `req.ip`
// desde el primer `X-Forwarded-For` de confianza — el IP real del cliente que
// inyecta el proxy de Render — en lugar de `req.socket.remoteAddress` (la IP
// del proxy). El header crudo `x-forwarded-for` NO debe usarse como identidad:
// un cliente podría variarlo para eludir el rate limit (ver keyGenerator en
// middleware/rateLimiter.js).
app.set("trust proxy", 1);

// Protección de headers HTTP
app.use(helmet());

// Sensores livianos de tráfico HTTP/SSE y tasas 5xx/429 (SystemHealthGovernor — $0)
app.use(systemMetricsCollector.createTrafficMiddleware());

// Logging HTTP estructurado con pino (Fase 6)
const pinoHttp = require("pino-http");
const logger = require("./lib/logger");
app.use(pinoHttp({
  logger,
  autoLogging: {
    ignore: (req) => { const p = (req.url || '').split('?')[0]; return p === '/health' || p === '/'; }
  },
  redact: {
    paths: [
      'req.headers.authorization',
      'req.headers.cookie',
      'req.headers["x-api-key"]',
      'req.body.access_token',
      'req.body.provider_api_key',
      'req.body.raw_provider_api_key',
      'provider_api_key_encrypted'
    ],
    censor: '[REDACTED_SECRET]'
  }
}));

// ── CORS allowlist estricta — T5 + DT10 (HttpOnly cookie session) ────────────
// El backend corre en Render (no Vercel): sin comodines `*.vercel.app` /
// `*.solertis.dev` / `localhost:*`. Los orígenes de preview/aliases se inyectan
// por env en Render: `FRONTEND_URL` (canónico = https://www.solertis.dev) y
// `CORS_ALLOWED_ORIGINS` (lista separada por comas). `credentials: true`
// habilita el intercambio de la cookie HttpOnly `solertis_session` (DT10).
const ALLOWED_ORIGINS = [
  "https://www.solertis.dev",
  "https://solertis.dev",
  "http://localhost:3000",
  "http://127.0.0.1:3000",
];
const extraOrigins = (process.env.CORS_ALLOWED_ORIGINS || "").split(",").map(s => s.trim()).filter(Boolean);
const isAllowedOrigin = (origin) =>
  ALLOWED_ORIGINS.includes(origin) ||
  extraOrigins.includes(origin) ||
  (process.env.FRONTEND_URL && origin === process.env.FRONTEND_URL);

const corsOptions = {
  origin: (origin, cb) => cb(null, !origin || isAllowedOrigin(origin)),
  credentials: true,
  methods: ["GET", "POST", "PUT", "DELETE", "PATCH", "OPTIONS"],
  allowedHeaders: ["Content-Type", "Authorization", "x-api-key", "X-Api-Key", "X-Idempotency-Key", "x-idempotency-key"],
};

app.use(cors(corsOptions));
app.options("/{*splat}", cors(corsOptions));

// Poblar req.cookies desde req.headers.cookie (DT10)
app.use(cookieParserMiddleware);

// Defensa CSRF / Origin Guard para mutaciones autenticadas por cookie HttpOnly (Fase 3)
app.use(createCsrfOriginGuard({ isAllowedOrigin }));

// Captura el body CRUDO del webhook de PayPal ANTES de que express.json lo
// parsee: la verificación de firma HS256 requiere el body exacto byte a byte.
app.use("/api/paypal/webhook", express.raw({ type: "application/json" }));

// Tiering express.json (Express 5.2.1): 5mb solo en rutas POST de ingesta/creación
app.post(
  [
    "/api/rags",
    "/api/rags/analyze-ingestion",
    "/api/rags/:id/ingest/edge-chunks",
    "/api/rags/:id/sources",
    "/api/rags/:id/notebooks",
  ],
  express.json({ limit: "5mb" })
);

// Parseo de JSON en el body de las peticiones (límite global endurecido a 1mb)
app.use(express.json({ limit: "1mb" }));

// ── Health Check & Root Endpoint ──────────────────────────────────────────────
app.get(["/", "/health"], (req, res) => {
  res.status(200).json({
    status: "OK",
    service: "Solertis Backend",
    version: "1.0.1",
    systemState: systemHealthGovernor.getStateName(),
    commit: BUILD_COMMIT,
    builtAt: BUILT_AT,
    timestamp: new Date().toISOString(),
    // Diagnóstico de la pasarela: `env` es el entorno realmente en uso (se
    // corrige solo si las credenciales pertenecen al otro) y `declaredEnv` lo
    // que dice PAYPAL_ENV. Si difieren, la variable del hosting está mal.
    paypal: {
      configured: paypalService.isConfigured(),
      env: paypalService.getActiveEnv(),
      declaredEnv: paypalService.getDeclaredEnv(),
      envResolved: paypalService.isEnvResolved(),
    },
  });
});

// ── Rutas de la API ───────────────────────────────────────────────────────────
// DT10: Endpoints de sesión HttpOnly (`solertis_session`), montados ANTES de
// `authRoutes` para no ser interceptados por el `router.use(authorize())` de auth.routes.js.
function buildSessionCookieString(tokenValue, maxAgeSeconds) {
  const isSecure =
    process.env.NODE_ENV === "production" ||
    Boolean(process.env.COOKIE_DOMAIN && String(process.env.COOKIE_DOMAIN).trim());
  const cookieDomain = process.env.COOKIE_DOMAIN && String(process.env.COOKIE_DOMAIN).trim();
  const safeMaxAge = Number.isFinite(Number(maxAgeSeconds)) && Number(maxAgeSeconds) >= 0
    ? Math.floor(Number(maxAgeSeconds))
    : 3600;

  const parts = [
    `${SESSION_COOKIE_NAME}=${encodeURIComponent(tokenValue || "")}`,
    "Path=/",
    "HttpOnly",
    "SameSite=Lax",
    `Max-Age=${safeMaxAge}`,
  ];
  if (isSecure) {
    parts.push("Secure");
  }
  if (cookieDomain) {
    parts.push(`Domain=${cookieDomain}`);
  }
  return parts.join("; ");
}

// ── Bypass controlado para pruebas de carga (k6) — fail-closed ──────────────
// Solo activo si ALLOW_LOAD_TEST_BYPASS=true + LOAD_TEST_SECRET (>=16 chars)
// y el request trae el header X-Bypass-Cache coincidiendo en tiempo constante.
const { loadTestBypassMiddleware } = require("./lib/loadTestBypass");
app.use(loadTestBypassMiddleware);

// ── Pre-limiter anti-DoS por IP en memoria local (Fase 0) ──────────────────────
// Corre ANTES de `/api/auth/session`, `authorize()`/GoTrue, `/v1` y `/mcp/rags`
// para absorber avalanchas sin consumir comandos Upstash (300 req/min para NAT).
const ipPreLimiter = require("./middleware/ipPreLimiter");
app.use("/api", ipPreLimiter());
app.use("/v1", ipPreLimiter());
app.use("/mcp/rags", ipPreLimiter());

app.post("/api/auth/session", async (req, res) => {
  let accessToken = req.body && typeof req.body.access_token === "string"
    ? req.body.access_token.trim()
    : "";

  if (!accessToken) {
    const authHeader = req.headers && (req.headers.authorization || req.headers.Authorization);
    if (typeof authHeader === "string" && authHeader.startsWith("Bearer ")) {
      accessToken = authHeader.slice(7).trim();
    }
  }

  // Validar primero que access_token sea un string JWT no vacío (3 segmentos separados por '.')
  if (!accessToken || accessToken.split(".").length !== 3) {
    return res.status(400).json({
      error: "access_token JWT válido es requerido.",
    });
  }

  // Validar criptográficamente el token contra Supabase Auth antes de emitir la cookie
  try {
    const { data, error } = await supabase.auth.getUser(accessToken);
    if (error || !data || !data.user) {
      return res.status(401).json({
        error: "Token de sesión inválido o expirado",
        code: "INVALID_SESSION_TOKEN",
      });
    }
  } catch (_err) {
    return res.status(401).json({
      error: "Token de sesión inválido o expirado",
      code: "INVALID_SESSION_TOKEN",
    });
  }

  const rawExpires = req.body && req.body.expires_in;
  const requestedSeconds = Number.isFinite(Number(rawExpires)) && Number(rawExpires) > 0
    ? Math.floor(Number(rawExpires))
    : 3600;
  // Acotar maxAge al rango [60s, 86400s] (equivalente a [60_000ms, 86_400_000ms])
  const maxAge = Math.min(Math.max(requestedSeconds, 60), 86400);

  res.setHeader("Set-Cookie", buildSessionCookieString(accessToken, maxAge));
  return res.status(200).json({ status: "ok", authenticated: true });
});

app.delete("/api/auth/session", (req, res) => {
  invalidateJwtToken(extractJwtToken(req));
  res.setHeader("Set-Cookie", buildSessionCookieString("", 0));
  return res.status(200).json({ status: "ok", authenticated: false });
});

app.use("/api/auth", authRoutes);
app.use("/api/r", slugRoutes);
app.use("/api/rags", ragRoutes);
app.use("/api/wallet", walletRoutes);
app.use("/api/paypal", paypalRoutes);
app.use("/api/discussions", discussionRoutes);
app.use("/api/users", userRoutes);
app.use("/api/jobs", jobRoutes);
app.use("/api/campaigns", campaignRoutes);
app.use("/api/models", modelRoutes);
app.use("/api/admin", adminRoutes);
app.use("/api/discover", discoverRoutes);
// Votos MCP (montado ANTES de mcpRoutes para que /api/mcp/votes no colisione con /:id)
app.use("/api/mcp", mcpVoteRoutes);
app.use("/api/mcp", mcpRoutes);
app.use("/api/docs", docsRoutes);
app.use("/api/notifications", notificationRoutes);

// Módulo de Adquisición de Aprendizaje Continuo (rutas anidadas en /api/rags/:id)
app.use("/api/rags/:id", utilityRoutes);

// ── Solertis AI Gateway (v1) ───────────────────────────────────────────────────
const v1Routes = require("./routes/v1.routes");
app.use("/v1", v1Routes);
app.use("/api/v1", v1Routes);

// ── MCP Streamable HTTP (RAG Nodes as MCP Servers) ────────────────────────────
const mcpRagRoutes = require("./routes/mcpRag.routes");
app.use("/mcp/rags", mcpRagRoutes);

// ── Manejo de rutas no encontradas (404) ─────────────────────────────────────
app.use((req, res, next) => {
  const error = new Error(`Ruta no encontrada: ${req.originalUrl}`);
  error.statusCode = 404;
  next(error);
});

// ── Middleware de errores global (siempre al final) ───────────────────────────
app.use(errorHandler);

// ── Graceful Shutdown Factory (aislada de Supertest — D11) ──────────────────
/**
 * Construye un handler de apagado ordenado idempotente.
 * No registra listeners de proceso al importar el módulo; se arma únicamente en `startServer()`.
 *
 * @param {object} [deps={}]
 * @returns {(signal?: string) => Promise<void>}
 */
function createGracefulShutdown(deps = {}) {
  const {
    server = null,
    exitFn = process.exit,
    timeoutMs = 25000,
    stopTimers = null,
    systemHealthGovernor: gov = systemHealthGovernor,
    escrowReconciliation = EscrowReconciliationService,
    campaignReconciliation = CampaignReconciliationService,
    keyVaultService: kv = keyVaultService,
    storageRetentionCron: retentionCron = storageRetentionCron,
    chatStreamSubject: chatStreams = chatStreamSubject,
    sseStreamStrategy = SSEStreamStrategy,
    mcpSessionContext: mcpSessions = mcpSessionContext,
    jobQueueService = JobQueueService,
    ragSyncOutboxWorker: ragOutbox = ragSyncOutboxWorker,
    financialOutboxWorker: finOutbox = financialOutboxWorker,
    neo4jHelper = Neo4jHelper,
    llmHelper = LLMHelper,
    redisCache: cache = redisCache,
    logger: log = logger,
  } = deps;

  let isShuttingDown = false;

  return async function gracefulShutdown(signal = "SIGTERM") {
    if (isShuttingDown) {
      return;
    }
    isShuttingDown = true;

    log?.info?.({ signal, timeoutMs }, "[Shutdown] Iniciando apagado ordenado");

    // 1. Armar watchdog (unref para no mantener vivo el loop si el cierre termina antes)
    const watchdog = setTimeout(() => {
      log?.error?.({ signal, timeoutMs }, "[Shutdown] Timeout de apagado alcanzado; forzando exit(1)");
      exitFn(1);
    }, timeoutMs);
    if (typeof watchdog.unref === "function") {
      watchdog.unref();
    }

    try {
      // 2. Cerrar aceptación de nuevas conexiones HTTP y conexiones idle
      let serverClosePromise = null;
      if (server && typeof server.close === "function" && server.listening !== false) {
        serverClosePromise = new Promise((resolve) => {
          let settled = false;
          const done = () => {
            if (!settled) {
              settled = true;
              resolve();
            }
          };
          try {
            const maybePromise = server.close(done);
            if (maybePromise && typeof maybePromise.then === "function") {
              maybePromise.then(done, done);
            }
          } catch (_) {
            done();
          }
        });
      }
      if (server && typeof server.closeIdleConnections === "function") {
        try {
          server.closeIdleConnections();
        } catch (_) {
          /* best-effort */
        }
      }

      // 3. Detener timers/servicios y cerrar streams SSE/MCP activos
      try { stopTimers?.(); } catch (err) { log?.warn?.({ err }, "[Shutdown] Error en stopTimers"); }
      try { gov?.stop?.(); } catch (err) { log?.warn?.({ err }, "[Shutdown] Error deteniendo systemHealthGovernor"); }
      try { escrowReconciliation?.stop?.(); } catch (err) { log?.warn?.({ err }, "[Shutdown] Error deteniendo escrowReconciliation"); }
      try { campaignReconciliation?.stop?.(); } catch (err) { log?.warn?.({ err }, "[Shutdown] Error deteniendo campaignReconciliation"); }
      try { kv?.stopAutoRefresh?.(); } catch (err) { log?.warn?.({ err }, "[Shutdown] Error deteniendo keyVaultService"); }
      try { retentionCron?.stop?.(); } catch (err) { log?.warn?.({ err }, "[Shutdown] Error deteniendo storageRetentionCron"); }

      try { chatStreams?.closeAllActiveStreams?.(); } catch (err) { log?.warn?.({ err }, "[Shutdown] Error cerrando ChatStreamSubject streams"); }
      try { sseStreamStrategy?.closeAllActiveStreams?.(); } catch (err) { log?.warn?.({ err }, "[Shutdown] Error cerrando SSEStreamStrategy streams"); }
      try { await mcpSessions?.closeAllLocalSessions?.(); } catch (err) { log?.warn?.({ err }, "[Shutdown] Error cerrando sesiones MCP locales"); }

      // 4. Drenar trabajos en vuelo
      await Promise.allSettled([
        jobQueueService?.drain?.(15000),
        ragOutbox?.drain?.(10000),
        finOutbox?.drain?.(10000),
      ]);

      // Esperar cierre de sockets HTTP ya drenados (si server.close fue disparado)
      if (serverClosePromise) {
        await serverClosePromise;
      }

      // 5. Recién después del drain, cerrar conexiones de infraestructura
      await Promise.allSettled([
        neo4jHelper?.closeAllDrivers?.(),
        llmHelper?.releaseEdgePipelines?.(),
        cache?.disconnect?.(),
      ]);

      // 6. Desarmar watchdog y salir limpiamente
      clearTimeout(watchdog);
      log?.info?.({ signal }, "[Shutdown] Apagado ordenado completado");
      exitFn(0);
    } catch (err) {
      clearTimeout(watchdog);
      log?.error?.({ err, signal }, "[Shutdown] Error durante apagado ordenado");
      exitFn(1);
    }
  };
}

// ── Iniciar servidor y sincronizar base de datos ──────────────────────────────
/**
 * Función de arranque asíncrona.
 * Levanta el servidor HTTP.
 */
const startServer = async () => {
  try {
    if (process.env.NODE_ENV === "production" && !process.env.REDIS_URL) {
      logger.warn(
        "REDIS_URL no está configurada en producción; RedisCache opera en modo fallback en memoria de instancia única."
      );
    }

    // Cargar DEKs desde Supabase Vault KMS (Envelope Encryption — DT2) SIEMPRE activo
    // (fuera del gate RUN_BACKGROUND_WORKERS) para que las rutas HTTP puedan descifrar credenciales.
    if (process.env.NODE_ENV !== "test") {
      await keyVaultService.initialize({ bootstrapFromEnv: true });
      keyVaultService.startAutoRefresh();
    }

    const backgroundTimers = [];
    const trackInterval = (fn, ms) => {
      const handle = setInterval(fn, ms);
      if (typeof handle.unref === "function") handle.unref();
      backgroundTimers.push({ type: "interval", handle });
      return handle;
    };
    const trackTimeout = (fn, ms) => {
      const handle = setTimeout(fn, ms);
      if (typeof handle.unref === "function") handle.unref();
      backgroundTimers.push({ type: "timeout", handle });
      return handle;
    };
    const stopTimers = () => {
      while (backgroundTimers.length > 0) {
        const entry = backgroundTimers.pop();
        if (entry.type === "interval") clearInterval(entry.handle);
        else clearTimeout(entry.handle);
      }
    };

    const runBackgroundWorkers = process.env.RUN_BACKGROUND_WORKERS !== "false";
    if (runBackgroundWorkers) {
      // Iniciar workers de background
      JobQueueService.start();
      EscrowReconciliationService.start();
      CampaignReconciliationService.start();

      // Analytics aggregation cada 6 horas (no bloqueante al startup)
      const analyticsInterval = trackInterval(() => {
        if (systemHealthGovernor.shouldDeferNonUrgentCrons()) {
          logger.info({ state: systemHealthGovernor.getStateName() }, '[SystemHealthGovernor] AnalyticsAggregator pospuesto por alta carga');
          return;
        }
        AnalyticsAggregator.run().catch(err => logger.error(err, 'Analytics aggregation cycle failed'));
      }, 6 * 3600000);
      // Primera ejecución a los 60s para dar tiempo a que todo inicialice
      const analyticsInitialTimeout = trackTimeout(() => {
        if (systemHealthGovernor.shouldDeferNonUrgentCrons()) {
          logger.info({ state: systemHealthGovernor.getStateName() }, '[SystemHealthGovernor] AnalyticsAggregator inicial pospuesto por alta carga');
          return;
        }
        AnalyticsAggregator.run().catch(err => logger.error(err, 'Analytics initial aggregation failed'));
      }, 60000);

      // ── Módulo de Adquisición de Aprendizaje Continuo (cron nocturno) ─────────
      // Orquestador nocturno: encola utility-judge/consolidate, recalc de votos,
      // embudo de captura y recompensas por nodo (idempotente, vía job_queue).
      const continuousLearningInterval = trackInterval(() => {
        if (systemHealthGovernor.shouldDeferNonUrgentCrons()) {
          logger.info({ state: systemHealthGovernor.getStateName() }, '[SystemHealthGovernor] ContinuousLearningCron pospuesto por alta carga');
          return;
        }
        ContinuousLearningCron.run().catch(err => logger.error(err, 'Continuous learning nightly cycle failed'));
      }, 24 * 3600000);
      const continuousLearningInitialTimeout = trackTimeout(() => {
        if (systemHealthGovernor.shouldDeferNonUrgentCrons()) {
          logger.info({ state: systemHealthGovernor.getStateName() }, '[SystemHealthGovernor] ContinuousLearningCron inicial pospuesto por alta carga');
          return;
        }
        ContinuousLearningCron.run().catch(err => logger.error(err, 'Continuous learning initial cycle failed'));
      }, 300000);

      // Retención operativa unificada anti-500 MB (RPC purge_expired_operational_data).
      storageRetentionCron.start();

      // Expiración diaria de pendientes (retención de observation_records cubierta por storageRetentionCron).
      const pendingQueuePurgerInterval = trackInterval(() => {
        PendingQueuePurger.run().catch(err => logger.error(err, 'Pending queue purger cycle failed'));
      }, 24 * 3600000);

      // ── Workers de Transactional Outbox y Purgador Diario (Fase 1) ────────────
      if (process.env.NODE_ENV !== "test") {
        ragSyncOutboxWorker.start();
        financialOutboxWorker.start();
        systemHealthGovernor.start();

        // Fase 2: recolector de fuentes 'uploading' huérfanas (cada 10 min).
        const orphanJanitorInterval = trackInterval(() => {
          orphanUploadJanitor.sweep().catch((err) =>
            logger.error(err, 'OrphanUploadJanitor sweep failed')
          );
        }, 10 * 60 * 1000);

        const outboxPurgerInterval = trackInterval(() => {
          ragSyncOutboxWorker.purgeCompleted(30).catch(err =>
            logger.error(err, 'RagSyncOutboxWorker daily purge failed')
          );
          financialOutboxWorker.purgeCompleted(30).catch(err =>
            logger.error(err, 'FinancialOutboxWorker daily purge failed')
          );
        }, 24 * 3600000);

        void orphanJanitorInterval;
        void outboxPurgerInterval;
      }

      void analyticsInterval;
      void analyticsInitialTimeout;
      void continuousLearningInterval;
      void continuousLearningInitialTimeout;
      void pendingQueuePurgerInterval;
    } else {
      logger.info('[Startup] RUN_BACKGROUND_WORKERS=false — workers y crons periódicos omitidos');
    }

    const server = app.listen(PORT, () => {
      logger.info({ port: PORT }, `Solertis Backend corriendo en http://localhost:${PORT}`);
      logger.info({ healthUrl: `http://localhost:${PORT}/health` }, 'Health check listo');
      // Resuelve el entorno de PayPal y calienta el token sin bloquear el arranque.
      paypalService.warmUp();
    });

    const gracefulShutdown = createGracefulShutdown({
      server,
      stopTimers,
    });

    process.on("SIGTERM", () => { gracefulShutdown("SIGTERM"); });
    process.on("SIGINT", () => { gracefulShutdown("SIGINT"); });
    process.on("unhandledRejection", (reason) => {
      logger.error({ err: reason }, "[Process] unhandledRejection detectada");
    });
    process.on("uncaughtException", (err) => {
      logger.fatal({ err }, "[Process] uncaughtException detectada; iniciando apagado ordenado");
      gracefulShutdown("uncaughtException");
    });
  } catch (error) {
    logger.error({ err: error?.message || error }, 'Error al iniciar el servidor');
    process.exit(1);
  }
};

// Solo iniciar si se ejecuta directamente (no en tests)
if (require.main === module) {
  startServer();
}

// Hook de cierre limpio para tests
app.stopMonitoring = () => {
  systemHealthGovernor.stop();
};
app.createGracefulShutdown = createGracefulShutdown;
app.isAllowedOrigin = isAllowedOrigin;

module.exports = app; // Exportar para tests con Supertest
