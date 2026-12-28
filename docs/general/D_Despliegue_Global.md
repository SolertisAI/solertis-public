relacionado con
- [D_Componentes_Global](D_Componentes_Global.md)
- [D_Entidad_Relacion](D_entidad_Relacion/D_Entidad_Relacion.md)
- [Plan_Contingencia_Alta_Demanda](Plan_Contingencia_Alta_Demanda.md)
- [Deudas_Tecnicas](Deudas_Tecnicas.md)

# Diagrama de Despliegue (Infraestructura PaaS, Redis & Edge AI) — Solertis

> **Última actualización:** 2026-12-03 — Actualizado tras completar **Fase 8 (`supabase_vault` Envelope Encryption)**, **Fase 9 (Arquitectura Multi-Tenant de Neo4j en 2 Capas: `aura_personal` en `<NEO4J_AURA_INSTANCE_ID>.databases.neo4j.io` + Docker compartido `render_community` Private Service + Persistent Disk, triple capa de `AuraHeartbeatCron` anti-pausa/destrucción, Waitlist al 85% y rutas `/r/[slug]`)** y la ingesta de los **4 RAGs oficiales de lanzamiento (`6,709` nodos en vivo)**.

Este documento detalla la **Arquitectura de Despliegue** en producción de **Solertis**, ilustrando la distribución física de nodos de cómputo, servicios PaaS en la nube (Vercel, Render, Supabase, Upstash Redis, Neo4j AuraDB, Pinecone, PayPal) y la ejecución distribuida Edge AI en el cliente.

---

## 1. Visión General de la Infraestructura

La infraestructura de Solertis sigue un paradigma de **despliegue híbrido Cloud-Edge**:

1. **Frontend en Vercel (Edge Network)**: Alojamiento estático y renderizado híbrido SSR/ISR de **Next.js 16** (App Router), distribuido globalmente mediante Vercel Edge CDN bajo el dominio `solertis.dev`.
2. **Cliente (Edge AI Runtime)**: Los navegadores modernos actúan como nodos de cómputo distribuidos procesando embeddings localmente con WebAssembly (WASM) y WebGL/WebGPU mediante `@huggingface/transformers`.
3. **Backend REST/SSE/MCP + Neo4j Community Private Service en Render.com (`us-west-2` / Oregon)**:
   - `solertis-backend` (Starter): **Node.js 22 LTS** ejecutando **Express 5**, **20 controladores BCE (`control_*`)**, **8 Proxies**, `Neo4jTenantRouter` + `MandatoryRagScopeWrapper`, **workers en segundo plano** (`JobQueueService` con **15 handlers**, `RagSyncOutboxWorker`, `FinancialOutboxWorker`, `KeyRotationWorker`) y **`AuraHeartbeatCron`** (escritura keep-alive cada **36h** por defecto; `aura-heartbeat.yml` cada **24h**; `uptime-watchdog.yml` cada **60 min** `0 * * * *`).
   - `solertis-neo4j-community` (Private Service Docker + Persistent Disk 10 GB `/data`): Instancia compartida **Neo4j 5 Community Edition** aislada de Internet pública (solo accesible por red privada interna `bolt://solertis-neo4j-community:7687` desde `solertis-backend`) con límites explícitos de memoria JVM (`heap_initial=512m`, `heap_max=768m`, `pagecache=450m`, `db_transaction_timeout=15s`) y freno global al **85%** (`CommunityQuotaAndHardCapGuard` → Waitlist).
4. **Caché y Estado Distribuido en Upstash Redis (`us-west-2` / Oregon)**: Instancia serverless Redis sobre TLS (`rediss://:6379`) compartida para **tabla de ruteo multi-tenant** (`rag:route:<slug>`), **caché de embeddings y contexto RAG** (`ragQueryCacheService` con serialización JSON simple), **rate limiting dual atómico** (`incrementDualWindow` Lua en `1 RTT`), invalidación inmediata de API keys revocadas (`CU10`), metadatos de sesiones MCP con throttle adaptativo `touchSession` (`CU12`), deduplicación anti-spam (`CU16`) y caché de catálogo/dashboard con **`Singleflight` + `_invalidationEpoch`** (`CU22`). Delante de Upstash, `lib/redisCache.js` interpone una **micro-caché L1 en RAM** (`10s`, allowlist acotada a `1,000` entradas / `<= 256 KB` ≈ `1–3 MB` RAM, kill-switch `REDIS_L1_TTL_MS=0`) que reduce el consumo de `3–10` a `~0.4–1.5 cmds/req`. Incluye fallback automático en memoria en desarrollo/single-instance.
5. **Base de Datos Relacional, Vault KMS, Auth y Storage en Supabase Cloud**: Clúster administrado de PostgreSQL 17.6 con **Supavisor**, **65 tablas reales en `public`** (58 con `CREATE TABLE` + 7 preexistentes, 100% RLS; incl. `encryption_key_registry` y `community_rag_waitlist`), **4 vistas materializadas**, **54 RPCs invocables** (+ 4 funciones trigger) `SECURITY DEFINER` hardened, **`supabase_vault` Envelope Encryption** (`v1:...`), trigger *append-only* en `transactions`, **Supabase Auth (GoTrue JWT + MFA TOTP AAL2 + cookie `HttpOnly` `solertis_session`)** y **Supabase Storage**.
6. **Motores Grafo-Vectoriales Multi-Tenant (2 Capas Gestionadas + BYODB)**:
   - **Capa 1 (`aura_personal`)**: Neo4j AuraDB Free (`neo4j+s://<NEO4J_AURA_INSTANCE_ID>.databases.neo4j.io`) con los 4 RAGs oficiales de lanzamiento (`/r/ciberseguridad`, `/r/jurisprudencia-tecnologica`, `/r/proteccion-de-datos`, `/r/inteligencia-militar`, `6,709` nodos totales), protegida contra auto-pausa (72h) y destrucción (30d) por triple capa de Heartbeat (`systemd --user` 12h + `AuraHeartbeatCron` 36h en backend + GitHub Actions `06:00 UTC`).
   - **Capa 2 (`render_community`)**: Contenedor **Docker compartido** (`deploy/neo4j-community/Dockerfile`) desplegado como **Private Service en Render** con Persistent Disk (`10 GB /data`) para todos los RAGs gratuitos de usuarios del marketplace *(ver [Deudas_Tecnicas](Deudas_Tecnicas.md) DT15/DT16 sobre futuro desacoplamiento a VPS dedicado y aprovisionamiento de VPS pagos)*.
   - **BYODB**: Neo4j AuraDB o Pinecone Cloud propios del creador (`rag_configs`). Todos usan aislamiento obligatorio por `$ragId` e índices vectoriales por dimensión (`dato_embeddings_<dim>`).
7. **Servicios Externos**: **PayPal REST API v2** (Orders + Webhooks RSA X.509), **Proveedores LLM** (DeepSeek, OpenAI, Gemini, Anthropic), **Servidores MCP Remotos** (siempre vía `SsrfProtectionProxy` con circuit-breaker) y **Microsoft Clarity** (telemetría UX en cliente).

---

## 2. Diagrama de Despliegue (Producción Actual)

```mermaid
graph TD
    subgraph ClientDevice ["Navegador Cliente (Edge Compute Node)"]
        BrowserEnv["Navegador Web (Chrome / Edge / Firefox / Safari)"]
        WASM_Engine["Runtime WebAssembly / WebGPU (ONNX / Transformers.js)"]
        BrowserStorage["Local Cache (IndexedDB / localStorage workspaceMode)"]

        BrowserEnv --> WASM_Engine
        WASM_Engine <--> BrowserStorage
    end

    subgraph DonDominioReg ["DonDominio (Registrador solertis.dev)"]
        DNSZone["Zona DNS de solertis.dev (A / CNAME → Vercel)"]
    end

    subgraph VercelPaaS ["Vercel Edge Cloud Platform<br/>📧 cuenta @solertis.dev"]
        NextJS_CDN["Vercel Global CDN (Next.js 16 App Router)"]
        EdgeMiddleware["Vercel Edge Headers (CSP + HSTS + Routing)"]

        NextJS_CDN --> EdgeMiddleware
    end

    subgraph RenderPaaS ["Render.com Compute Cloud — Oregon (us-west-2)<br/>📧 cuenta @solertis.dev"]
        ExpressServer["Express 5 Server (Node.js 22 LTS — Port 5000)<br/>20 Controls BCE + Neo4jTenantRouter + /api/r/:slug"]
        OutboxWorkers["Workers & Crons Embebidos<br/>JobQueue + RagSyncOutbox + FinancialOutbox + KeyRotation + AuraHeartbeat (36h)"]
        RenderNeo4jComm[("Docker Neo4j 5 Community Compartido (Private Service pserv)<br/>RAGs Comunitarios Gratis · Persistent Disk 10GB /data · JVM 512m/768m + PageCache 450m")]
        LoggerSystem["Pino Logger (JSON Estructurado + /health)"]

        ExpressServer --- OutboxWorkers
        ExpressServer -- "Red Privada Render (bolt://:7687)" --> RenderNeo4jComm
        OutboxWorkers -- "Sync MERGE Multi-Tenant ($ragId)" --> RenderNeo4jComm
        ExpressServer --> LoggerSystem
    end

    subgraph UpstashCloud ["Upstash Serverless Redis — Oregon (us-west-2)<br/>📧 cuenta @solertis.dev"]
        RedisCluster[("Upstash Redis TLS (Port 6379 — Eviction ON)<br/>Routing Registry, RAG Query Cache, Rate Limit (ragId+IP), MCP Sessions")]
    end

    subgraph SupabaseCloud ["Supabase Managed Cloud Infrastructure<br/>📧 cuenta @solertis.dev"]
        SupaPooler["Supavisor Connection Pooler (Transaction Mode)"]
        SupaPostgres[("Supabase PostgreSQL 17.6 (65 tablas reales, 4 matviews, 100% RLS,<br/>54 RPCs invocables + 4 triggers, supabase_vault KMS, Waitlist)")]
        SupaAuthService["Supabase Auth (GoTrue JWT + MFA TOTP AAL2)"]
        SupaStorage["Supabase Storage (Avatares & Notebooks .ipynb)"]

        SupaPooler --> SupaPostgres
    end

    subgraph VectorGraphCloud ["Almacenamiento Grafo-Vectorial Externo (Aura Personal + BYODB) & Keep-Alive"]
        Neo4jInstance[("Neo4j AuraDB Free <NEO4J_AURA_INSTANCE_ID> (aura_personal + BYODB)<br/>bolt+s:// Port 7687 · 4 Launch RAGs (6,709 nodos)")]
        HeartbeatCloud["Triple Cron Keep-Alive Anti-Pausa/Destrucción<br/>Systemd 12h + Backend 36h + GitHub Actions 24h"]
        PineconeCloud[("Pinecone Cloud (BYODB Vector Store)<br/>HTTPS Port 443")]
        HeartbeatCloud -- "MERGE Heartbeat (id:1)" --> Neo4jInstance
    end

    subgraph ExternalServices ["Servicios Externos y APIs"]
        LLM_APIs["LLM APIs (DeepSeek, OpenAI, Gemini, Anthropic)"]
        PayPal_API["PayPal REST API v2 (Orders & Webhooks RSA)"]
        RemoteMCP_Hosts["Servidores MCP Remotos (vía SsrfProtectionProxy)"]
        Clarity["Microsoft Clarity (scripts.clarity.ms)"]
    end

    %% Protocolos y Comunicaciones
    BrowserEnv -- "0. DNS solertis.dev (UDP/TCP 53)" --> DNSZone
    DNSZone -- "Apunta a Vercel" --> NextJS_CDN
    BrowserEnv -- "1. Carga SPA / Assets (HTTPS TLS 1.3)" --> NextJS_CDN
    BrowserEnv -- "2. Login & MFA TOTP AAL2 (HTTPS REST)" --> SupaAuthService
    BrowserEnv -- "3. API REST / SSE Chat / Notifications (HTTPS)" --> ExpressServer
    BrowserEnv -. "Telemetría UX (HTTPS)" .-> Clarity

    ExpressServer -- "4. Caché, Rate Limit, Dedup (rediss:// TLS 6379)" --> RedisCluster
    ExpressServer -- "5. PostgREST / RPCs Atómicas (HTTPS / PG SSL)" --> SupaPooler
    ExpressServer -- "6. Avatares & Signed URLs (HTTPS)" --> SupaStorage
    OutboxWorkers -- "7. Claim Outbox & Jobs (FOR UPDATE SKIP LOCKED)" --> SupaPooler
    OutboxWorkers -- "8. Sync Idempotente MERGE (bolt+s:// 7687)" --> Neo4jInstance
    OutboxWorkers -- "9. Upsert/Delete Vectores (HTTPS 443)" --> PineconeCloud

    ExpressServer -- "10. Lectura RAG / ReadOnlyCypherProxy (bolt+s://)" --> Neo4jInstance
    ExpressServer -- "11. Query Vectores (HTTPS 443)" --> PineconeCloud
    ExpressServer -- "12. Inferencia & Jueces RAGAS (HTTPS / SSE)" --> LLM_APIs
    ExpressServer <-- "13. Órdenes & Webhooks Firmados (HTTPS 443)" --> PayPal_API
    ExpressServer -- "14. Invocación Tools MCP (HTTPS + Circuit Breaker)" --> RemoteMCP_Hosts

    classDef client fill:#0f172a,stroke:#3b82f6,stroke-width:2px,color:#fff;
    classDef vercel fill:#022c22,stroke:#10b981,stroke-width:2px,color:#fff;
    classDef render fill:#3b0764,stroke:#a855f7,stroke-width:2px,color:#fff;
    classDef redis fill:#7f1d1d,stroke:#f97316,stroke-width:2px,color:#fff;
    classDef supabase fill:#064e3b,stroke:#34d399,stroke-width:2px,color:#fff;
    classDef neo4j fill:#701a75,stroke:#d946ef,stroke-width:2px,color:#fff;
    classDef dns fill:#1e3a8a,stroke:#60a5fa,stroke-width:2px,color:#fff;
    classDef ext fill:#450a0a,stroke:#ef4444,stroke-width:2px,color:#fff;

    class BrowserEnv,WASM_Engine,BrowserStorage client;
    class NextJS_CDN,EdgeMiddleware vercel;
    class ExpressServer,OutboxWorkers,RenderNeo4jComm,LoggerSystem render;
    class RedisCluster redis;
    class SupaPooler,SupaPostgres,SupaAuthService,SupaStorage supabase;
    class Neo4jInstance,HeartbeatCloud,PineconeCloud neo4j;
    class DNSZone dns;
    class LLM_APIs,PayPal_API,RemoteMCP_Hosts,Clarity ext;
```

---

## 3. Especificación de Red y Protocolos

| Conexión Origen → Destino | Protocolo | Puerto / Cifrado | Propósito |
| :--- | :--- | :--- | :--- |
| **Cliente → Vercel CDN** | HTTPS / TLS 1.3 | 443 | Descarga de bundles Next.js 16 y páginas SSR/estáticas. |
| **Cliente → Supabase Auth** | HTTPS REST | 443 / TLS | Autenticación JWT y verificación/enrolamiento **MFA TOTP (AAL2)**. |
| **Cliente → Render Backend** | HTTPS / SSE | 443 / TLS | API REST, streaming SSE de chat (`/chat`, `/v1/chat/completions`) y `/api/notifications`. |
| **Render → Upstash Redis** | Redis sobre TLS (`rediss://`) | 6379 / TLS | Rate limiting distribuido, caché de API keys, sesiones MCP, anti-spam y caché de catálogo. |
| **Render → Supabase (Supavisor/PG)** | HTTPS (PostgREST) / PG SSL | 443 / 5432-6543 | Consultas con proyección explícita, RPCs `SECURITY DEFINER`, outboxes y `job_queue`. |
| **Render → Neo4j AuraDB** | Bolt Protocol (`bolt+s://`) | 7687 / TLS | Consultas Cypher de solo lectura (`ReadOnlyCypherProxy`) y sync idempotente desde `RagSyncOutboxWorker`. |
| **Render → Pinecone Cloud** | HTTPS REST | 443 / TLS | Búsqueda y upsert/borrado de vectores por `ragId`. |
| **Render ↔ PayPal API v2** | HTTPS REST + Webhooks RSA | 443 / TLS | Creación/captura de órdenes y recepción de webhooks verificados con X.509 + CRC-32. |
| **Render → LLM APIs** | HTTPS REST / SSE | 443 / TLS | Inferencia RAG, embeddings y evaluación RAGAS/Utility Judge. |
| **Render → Servidores MCP** | HTTPS / SSE JSON-RPC | 443 / TLS | Invocación externa filtrada por `SsrfProtectionProxy` (sin redirects 3xx + circuit-breaker). |

---

## 4. Estrategia de Variables de Entorno y Secretos (Post-Fase 7)

Todas las credenciales viven exclusivamente como variables cifradas en las plataformas PaaS (nunca en el repositorio Git):

- **Render.com (`solertis-backend` — `https://api.solertis.dev`):**
  - `NODE_VERSION=22`, `NODE_ENV=production`, `PORT=5000`
  - `FRONTEND_URL=https://solertis.dev`, `COOKIE_DOMAIN=.solertis.dev`, `CORS_ALLOWED_ORIGINS=https://solertis.dev,https://www.solertis.dev,https://api.solertis.dev` (con `credentials: true` para intercambio de la cookie `HttpOnly` `solertis_session`; `X-Active-Role` y `x-admin-password` retirados)
  - `SUPABASE_URL`, `SUPABASE_SERVICE_ROLE_KEY`: Acceso backend exclusivo con `service_role`
  - `REDIS_URL=rediss://default:<token>@<host>.upstash.io:6379`: Conexión TLS a Upstash Redis (si se omite en producción, `index.js` emite `logger.warn` y usa fallback en memoria single-instance)
  - `ENCRYPTION_KEY`: Clave maestra AES-256-GCM para `tools.headers_enc`, credenciales Neo4j/Pinecone y modelos de evaluación
  - `PAYPAL_CLIENT_ID`, `PAYPAL_CLIENT_SECRET`, `PAYPAL_WEBHOOK_ID`, `PAYPAL_WEBHOOK_SECRET`, `PAYPAL_ENV` (`sandbox` | `live`)
  - `AURA_PERSONAL_NEO4J_URI`, `AURA_PERSONAL_NEO4J_USER`, `AURA_PERSONAL_NEO4J_PASSWORD`, `AURA_PERSONAL_NEO4J_DATABASE`: Credenciales de Capa 1 (`<NEO4J_AURA_INSTANCE_ID>`)
  - `COMMUNITY_NEO4J_URI=bolt://solertis-neo4j-community:7687`, `COMMUNITY_NEO4J_USER=neo4j`, `COMMUNITY_NEO4J_PASSWORD`, `COMMUNITY_HARD_CAP_RATIO=0.85`: Acceso privado a Capa 2 Docker comunitario en Render
  - `NEO4J_URI`, `NEO4J_USER`, `NEO4J_PASSWORD`, `PINECONE_API_KEY`, `DEEPSEEK_API_KEY`, `OPENAI_API_KEY`, `GEMINI_API_KEY`
  - *(Retirada en Fase 7: `ADMIN_PANEL_PASSWORD` ya no existe; `/admin` usa JWT en cookie `HttpOnly` + `admin_roles` + MFA TOTP AAL2).*

- **Vercel (`solertis-frontend` — `https://solertis.dev`):**
  - `NEXT_PUBLIC_SUPABASE_URL`, `NEXT_PUBLIC_SUPABASE_ANON_KEY`: Llaves públicas del SDK cliente de Supabase
  - `NEXT_PUBLIC_API_BASE_URL=https://api.solertis.dev/api`
  - `NEXT_PUBLIC_PAYPAL_CLIENT_ID`, `NEXT_PUBLIC_PAYPAL_ENV`

---

## 5. Escalabilidad Multinodo, Resiliencia y Monitoreo de Servicios Externos

### 5.1 Sesiones MCP SSE en Multinodo
A partir de la refactorización (`CU12`), `backend/lib/mcpSessionContext.js` persiste los metadatos de sesión en **`mcp_sessions` (PostgreSQL) + Upstash Redis**, dejando en memoria local únicamente la referencia al socket HTTP/SSE activo:
- En despliegues con múltiples réplicas, **Sticky Sessions** sigue siendo recomendable para enrutar mensajes `POST /mcp/rags/:ragId?sessionId=...` a la instancia dueña del socket SSE abierto.
- El estado de autenticación, expiración y auditoría (`mcp_security_audit_log`) es compartido entre réplicas.

### 5.2 Matriz de Monitoreo y Degradación Controlada (Servicios Externos)

La incorporación de **Upstash Redis** añade una dependencia externa adicional que debe monitorearse junto con el resto del stack:

| Servicio Externo | Qué Monitorear | Impacto si Cae / Alcanza Cuota | Mitigación / Degradación Incorporada |
| :--- | :--- | :--- | :--- |
| **Upstash Redis** | Comandos/día (límite free tier), uso de memoria, latencia en `us-west-2` y tasa de errores TLS | Sin caché distribuida; rate limits y revocaciones de API keys vuelven a ser por instancia | Activar **`Eviction: ON`** en Upstash; `lib/redisCache.js` degrada a fallback local sin tumbar el servidor; anti-spam respaldado por `uq_utility_signals_user_feedback` y sesiones MCP respaldadas en `mcp_sessions`. |
| **Render.com** | `GET /health` (`status: "OK"`, `commit`, `paypal.configured`), memoria y reinicios | Caída de API y workers embebidos | Al reiniciar, `JobQueue`, `RagSyncOutboxWorker` y `FinancialOutboxWorker` retoman automáticamente eventos pendientes/expirados (`FOR UPDATE SKIP LOCKED`). |
| **Supabase Cloud** | Saturación de Supavisor, filas en `status = 'dead_letter'` en `rag_sync_outbox` / `financial_events_outbox` | Bloqueo de lecturas/escrituras y pagos | Alertar cuando `dead_letter > 0`; purgador automático cada 24h limpia eventos `completed > 30d`. |
| **Neo4j AuraDB / Pinecone** | Estado de instancia (Aura free pausa por inactividad), latencia de consultas | Fallo en ingesta/recuperación de RAGs que usen ese motor | `RagSyncOutboxWorker` reintenta con backoff exponencial hasta `dead_letter` sin perder el documento en PostgreSQL (`data_sources.status = 'failed'`). |
| **PayPal API v2** | Errores en captura/webhooks (`audit_logs`) y entorno (`sandbox` vs `live`) | Recargas no acreditadas | Idempotencia ACID (`atomic_claim_paypal_order` + `atomic_settle_paypal_order`) + webhook de respaldo si el cliente cierra la pestaña. |
