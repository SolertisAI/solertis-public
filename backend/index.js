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
const { SESSION_COOKIE_NAME, cookieParserMiddleware } = require("./lib/authHelpers");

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
const ObservationCleaner = require("./cron/observationCleaner");
const PendingQueuePurger = require("./cron/pendingQueuePurger");
const ContinuousLearningCron = require("./cron/continuousLearningCron");
const { auraHeartbeatCron } = require("./cron/auraHeartbeatCron");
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

// Captura el body CRUDO del webhook de PayPal ANTES de que express.json lo
// parsee: la verificación de firma HS256 requiere el body exacto byte a byte.
app.use("/api/paypal/webhook", express.raw({ type: "application/json" }));

// Parseo de JSON en el body de las peticiones
app.use(express.json({ limit: "5mb" }));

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

app.post("/api/auth/session", (req, res) => {
  let accessToken = req.body && typeof req.body.access_token === "string"
    ? req.body.access_token.trim()
    : "";

  if (!accessToken) {
    const authHeader = req.headers && (req.headers.authorization || req.headers.Authorization);
    if (typeof authHeader === "string" && authHeader.startsWith("Bearer ")) {
      accessToken = authHeader.slice(7).trim();
    }
  }

  // Validar que access_token sea un string JWT no vacío (3 segmentos separados por '.')
  if (!accessToken || accessToken.split(".").length !== 3) {
    return res.status(400).json({
      error: "access_token JWT válido es requerido.",
    });
  }

  const rawExpires = req.body && req.body.expires_in;
  const maxAge = Number.isFinite(Number(rawExpires)) && Number(rawExpires) > 0
    ? Math.floor(Number(rawExpires))
    : 3600;

  res.setHeader("Set-Cookie", buildSessionCookieString(accessToken, maxAge));
  return res.status(200).json({ status: "ok", authenticated: true });
});

app.delete("/api/auth/session", (_req, res) => {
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

    // Cargar DEKs desde Supabase Vault KMS (Envelope Encryption — DT2) antes de iniciar workers
    if (process.env.NODE_ENV !== "test") {
      await keyVaultService.initialize({ bootstrapFromEnv: true });
      keyVaultService.startAutoRefresh();
    }

    // Iniciar workers de background
    JobQueueService.start();
    EscrowReconciliationService.start();
    CampaignReconciliationService.start();

    // Analytics aggregation cada 6 horas (no bloqueante al startup)
    setInterval(() => {
      if (systemHealthGovernor.shouldDeferNonUrgentCrons()) {
        logger.info({ state: systemHealthGovernor.getStateName() }, '[SystemHealthGovernor] AnalyticsAggregator pospuesto por alta carga');
        return;
      }
      AnalyticsAggregator.run().catch(err => logger.error(err, 'Analytics aggregation cycle failed'));
    }, 6 * 3600000).unref();
    // Primera ejecución a los 60s para dar tiempo a que todo inicialice
    setTimeout(() => {
      if (systemHealthGovernor.shouldDeferNonUrgentCrons()) {
        logger.info({ state: systemHealthGovernor.getStateName() }, '[SystemHealthGovernor] AnalyticsAggregator inicial pospuesto por alta carga');
        return;
      }
      AnalyticsAggregator.run().catch(err => logger.error(err, 'Analytics initial aggregation failed'));
    }, 60000).unref();

    // ── Módulo de Adquisición de Aprendizaje Continuo (cron nocturno) ─────────
    // Orquestador nocturno: encola utility-judge/consolidate, recalc de votos,
    // embudo de captura y recompensas por nodo (idempotente, vía job_queue).
    setInterval(() => {
      if (systemHealthGovernor.shouldDeferNonUrgentCrons()) {
        logger.info({ state: systemHealthGovernor.getStateName() }, '[SystemHealthGovernor] ContinuousLearningCron pospuesto por alta carga');
        return;
      }
      ContinuousLearningCron.run().catch(err => logger.error(err, 'Continuous learning nightly cycle failed'));
    }, 24 * 3600000).unref();
    setTimeout(() => {
      if (systemHealthGovernor.shouldDeferNonUrgentCrons()) {
        logger.info({ state: systemHealthGovernor.getStateName() }, '[SystemHealthGovernor] ContinuousLearningCron inicial pospuesto por alta carga');
        return;
      }
      ContinuousLearningCron.run().catch(err => logger.error(err, 'Continuous learning initial cycle failed'));
    }, 300000).unref();

    // Limpieza de payloads de observación (TTL 7d / purge 90d) y expiración de pendientes.
    setInterval(() => {
      ObservationCleaner.run().catch(err => logger.error(err, 'Observation cleaner cycle failed'));
      PendingQueuePurger.run().catch(err => logger.error(err, 'Pending queue purger cycle failed'));
    }, 24 * 3600000).unref();

    // ── Workers de Transactional Outbox y Purgador Diario (Fase 1) ────────────
    let outboxPurgerInterval = null;
    if (process.env.NODE_ENV !== "test") {
      ragSyncOutboxWorker.start();
      financialOutboxWorker.start();
      auraHeartbeatCron.start();
      systemHealthGovernor.start();

      // Fase 2: recolector de fuentes 'uploading' huérfanas (cada 10 min).
      let orphanJanitorInterval = setInterval(() => {
        orphanUploadJanitor.sweep().catch((err) =>
          logger.error(err, 'OrphanUploadJanitor sweep failed')
        );
      }, 10 * 60 * 1000);
      orphanJanitorInterval.unref();

      outboxPurgerInterval = setInterval(() => {
        ragSyncOutboxWorker.purgeCompleted(30).catch(err =>
          logger.error(err, 'RagSyncOutboxWorker daily purge failed')
        );
        financialOutboxWorker.purgeCompleted(30).catch(err =>
          logger.error(err, 'FinancialOutboxWorker daily purge failed')
        );
      }, 24 * 3600000);
      outboxPurgerInterval.unref();

      const shutdownOutboxWorkers = () => {
        systemHealthGovernor.stop();
        ragSyncOutboxWorker.stop();
        financialOutboxWorker.stop();
        auraHeartbeatCron.stop();
        JobQueueService.stop();
        CampaignReconciliationService.stop();
        EscrowReconciliationService.stop();
        keyVaultService.stopAutoRefresh();
        if (orphanJanitorInterval) {
          clearInterval(orphanJanitorInterval);
          orphanJanitorInterval = null;
        }
        if (outboxPurgerInterval) {
          clearInterval(outboxPurgerInterval);
          outboxPurgerInterval = null;
        }
        // Cierre limpio de drivers Bolt, pipelines ONNX y sockets Redis (Fase 0/1).
        Promise.resolve(Neo4jHelper.closeAllDrivers()).catch(() => {});
        Promise.resolve(LLMHelper.releaseEdgePipelines()).catch(() => {});
        Promise.resolve(redisCache.disconnect()).catch(() => {});
      };
      process.once("SIGTERM", shutdownOutboxWorkers);
      process.once("SIGINT", shutdownOutboxWorkers);
    }

    app.listen(PORT, () => {
      logger.info({ port: PORT }, `Solertis Backend corriendo en http://localhost:${PORT}`);
      logger.info({ healthUrl: `http://localhost:${PORT}/health` }, 'Health check listo');
      // Resuelve el entorno de PayPal y calienta el token sin bloquear el arranque.
      paypalService.warmUp();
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

module.exports = app; // Exportar para tests con Supertest
