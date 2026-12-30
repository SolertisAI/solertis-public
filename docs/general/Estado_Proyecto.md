relacionado con
- [General](General.md)
- [D_Componentes_Global](D_Componentes_Global.md)
- [D_Despliegue_Global](D_Despliegue_Global.md)
- [D_Entidad_Relacion](D_entidad_Relacion/D_Entidad_Relacion.md)
- [D_CU](D_CU.md)
- [D_Clases_general](D_Clases_general.md)
- [Deudas_Tecnicas](Deudas_Tecnicas.md)
- [Plan_Contingencia_Alta_Demanda](Plan_Contingencia_Alta_Demanda.md)

# Reporte General del Estado del Proyecto — Solertis

> **Fecha**: 2026-12-30 (cierre de **Fase 4 Final — Todas las Fases 1–4 100% completadas y verificadas**: `D17`, `D18`, `D19`, `D20`, `D21`, `D22` sobre Fases 1–3 en arquitectura actual en producción). **Alcance**: estado técnico, de seguridad (`D01`, `D02`, `D03`, `D04`, `D07-RBAC`), integridad financiera, colas/DLQ, CSRF, escapado, memoria acotada y Edge AI (`D05`, `D06`, `D07`, `D08`, `D09`, `D12`, `D13`), estabilidad operativa y retención (`D10`, `D11`, `D14`, `D15`, `D16`), escalabilidad final, SEO/SSR, fachadas, migraciones sanitizadas y guardrails (`D17`–`D22`), base de datos, CI/CD, Edge AI (cliente + servidor ONNX), extracción PDF en navegador, transparencia de costos MCP, sesiones `HttpOnly`, arquitectura multi-tenant Neo4j, autoprotección autónoma (`SystemHealthGovernor`) y despliegue del ecosistema Solertis.

---

## 1. Resumen Ejecutivo

Solertis es una plataforma para **crear, evaluar, monetizar y consumir nodos RAG (GraphRAG) y herramientas MCP**, con economía de incentivos (escrow/campañas) y un módulo de **aprendizaje continuo** que evalúa y expande la red de conocimiento a partir del uso real.

**Estado actual**: la plataforma se encuentra **100% operativa y desplegada en producción** (`https://solertis.dev` en Vercel + `https://api.solertis.dev` en Render Node 22 LTS + Supabase PostgreSQL 17.6 con `supabase_vault` KMS + Upstash Redis TLS + Neo4j AuraDB + Pinecone) bajo la arquitectura **BCE (Boundary-Control-Entity) + Fabricación Pura (`controls/control_*.js`) + Patrones GoF + Transactional Outbox**, con **todas las Fases 1–4 completadas y verificadas** (`D01`–`D22`), **13 deudas técnicas cerradas al 100%** (incluyendo `DT17` sin `aura_personal` ni `AuraHeartbeatCron` en web), el **hardening de seguridad Fase 1 P0 completado y verificado** (`D01`, `D02`, `D03`, `D04`, `D07-RBAC`), la **Fase 2** (`D10`, `D11`, `D14`, `D15`, `D16`), la **Fase 3** (`D05`, `D06`, `D07`, `D08`, `D09`, `D12`, `D13`) y la **Fase 4 Final** (`D17`, `D18`, `D19`, `D20`, `D21`, `D22`) cerradas y verificadas. Las deudas/consideraciones operativas activas o planificadas se mantienen en [Deudas_Tecnicas](Deudas_Tecnicas.md) (incl. `DT28`, `DT29`).

---

## 2. Estado de la Arquitectura Actual

| Capa | Tecnología y Componentes | Estado |
| :--- | :--- | :--- |
| **Frontend & Edge AI** | Next.js 16 (App Router), React 19, Tailwind 4, TanStack Query v5, ruta pública Server Component `/r/[slug]` (`generateMetadata`), **`frontend/src/lib/serverApi.ts`** (`2.5s` timeout, `revalidate: 300`), SEO layouts `/docs` y `/early-adopter`, **`app/robots.ts`** (eliminado `public/robots.txt`) y **`app/sitemap.ts`**, `metadataBase` + `--font-*` CSS sin `<link>` duplicado de Google Fonts, `components/admin/*`, `eslint.config.mjs` (`@typescript-eslint/no-unused-vars` + `react-hooks/exhaustive-deps`), `ragService.ts` con interfaces tipadas y accesibilidad (`id`/`name`/`htmlFor`/`aria-label`), modo `Solertis Community` vs `BYODB` con Waitlist al 85%, `massiveIngestionClientStrategy.ts` (streaming `getReader()` `15 MB`, `MAX_ZIP_ENTRIES = 200`), `edgeAiEmbedder.ts` (`releaseEdgeWorker()`, `60s` idle/timeout), **cero secretos en Web Storage (`D04`)**, **Fase 2 (`D15`: `useRegistry`, tráfico cero anónimo, error boundaries)**, **mitigación `DT29` (`passwordSecurity.ts` + HIBP k-anonymity SHA-1)**, i18n (`es`, `en`, `pt`, `zh`) | ✅ Desplegado en Vercel (`solertis.dev`) |
| **Backend** | Node.js 22 LTS + Express 5 (`render.yaml`: `healthCheckPath: /health`, `NODE_OPTIONS=--max-old-space-size=320`, `EDGE_AI_PIPELINE_TTL_MS=120000`, `RUN_BACKGROUND_WORKERS=true`): **20 Controladores BCE**, **8 Proxies** (incl. `CatalogReadCacheProxy` `Singleflight` + `AdminAuthProxy` estricto `aal2` sin micro-caché JWT), **31 módulos de repositorio** (+ **`AnalyticsRepository.js`**, `MaintenanceRepository`, `QueueAdminRepository`), **Fase 4 Final (`D17`–`D22`)**: `GET /api/admin/dashboard` consolidado de `35–38` queries → `1` RPC (`get_admin_dashboard_snapshot` + Redis `60s` `admin:dashboard:v1:*` + `Singleflight` + invalidación inmediata), `AuditLoggingDecorator` (`BoundedLruMap` dedup GET `300s` prod), **`backend/lib/inferenceContextCache.js`** (RAM local máx. `200`, TTL `30s`, **CERO Redis `*_enc`**), **micro-caché JWT `<= 30s`** (`maxSize: 2000`, `exp` futuro, `userId -> Set<tokenHash>`, revocación inmediata, excluye `AdminAuthProxy`), `GET /api/users/:username/rags` (`findByCreatorId` + `RAG_DASHBOARD_PUBLIC_CONFIG_FIELDS` + `RagSanitizer`), higiene (`api_key` fallback eliminado, `csrfOriginGuard` `Bearer sk-rag-` alineado con `extractJwtToken`, `logger.js` fallback `pino-pretty`, `sequelize` eliminado, `AGPL-3.0-only`, `package-lock.json` regenerado), fachadas (`backend/lib/errors.js`, `backend/middleware/validate.js`, `backend/services/llm/edgeOnnxEngine.js`, `backend/workers/handlers/`, `backend/config/modelRegistry.json` + `scripts/sync-model-registry.mjs` → `frontend/src/data/modelRegistry.fallback.json`), prefijos E5 verificados `true` (`simWithPassagePrefix ≈ 0.998 > simNoPrefix ≈ 0.995` en `ciberseguridad`) | ✅ Desplegado en Render (`api.solertis.dev`) |
| **Relacional, Vault KMS & Auth** | Supabase PostgreSQL 17.6 (**65 tablas reales en `public`**, 100% RLS, `mcp_usage_log.expires_at`, `idx_mcp_usage_log_pending_expires`), **2 vistas materializadas activas** (`mv_monthly_revenue`, `mv_monthly_kpis_by_type`, más `kpi_monthly_projections`), **58 RPCs invocables** (+1 nueva en Fase 4: **`public.get_admin_dashboard_snapshot(p_months integer DEFAULT 12, p_startup_months integer DEFAULT 12) RETURNS jsonb`**, `SECURITY DEFINER`, `search_path=public, pg_temp`, `service_role`-only, `deleted_at IS NULL` en `operational_costs`/`manual_expenses`/`company_assets`; +2 en Fase 3; +1 en Fase 2) + 4 triggers, migración **`20261230210000_phase4_admin_snapshot_and_rls_initplan.sql`** verificada en LIVE: **`get_advisors(performance)`**: `auth_rls_initplan` **`24 → 0`** (22 políticas con `(select auth.uid())`) y `multiple_permissive_policies` **`12 → 0`** (2 políticas gemelas eliminadas); **`get_advisors(security)`**: **`0` warnings nuevos**. Higiene de migraciones (`D19`/`D20`): `supabase/migrations_legacy/` (`79`), `supabase/rollbacks/` (`14`), `supabase/schema/baseline.sql` (`public`-only sanitizado), guardrail R11 `/^\d{14}_[a-z0-9_]+\.sql$/` | ✅ Operativo en producción |
| **Caché & Estado Distribuido** | Upstash Redis (`us-west-2`, TLS `rediss://`) vía `lib/redisCache.js`: **L1 en RAM (`10s`, `1,000` entradas / `<= 256 KB`)**, `incrementDualWindow`, **`admin:dashboard:v1:*` (`60s` + `Singleflight`)**, **CERO escrituras Redis de `*_enc`** (`inferenceContextCache.js` solo RAM máx. `200`, TTL `30s`), micro-caché JWT `<= 30s` solo RAM (excluye `AdminAuthProxy`), `boundedLruMap.js`, route registry, embeddings/contexto y catálogo | ✅ Operativo en producción |
| **Workers & Outbox** | `JobQueueService` (**15 handlers**, `claim_job_atomic`, **heartbeat `90s` + fencing `INSTANCE_ID` + `reconcile_expired_job_locks_atomic`**, `drain()`), `RagSyncOutboxWorker` (`rag_sync_outbox` → MERGE idempotente, poison-pill `dead_letter` + guard `data_sources.status = 'uploading'`, `drain()`), `FinancialOutboxWorker` (`financial_events_outbox`, poison-pill `dead_letter`, `drain()`), `EscrowReconciliationService` (reconciliación MCP 2 fases vía `McpNodeRepository`) y `storageRetentionCron` (6h / +3m vía `MaintenanceRepository`, acoplado a `SystemHealthGovernor`) — `AuraHeartbeatCron` retirado del backend web (`DT17`, movido a servicio local autónomo `aura-pi-keepalive/` fuera de la web) | ✅ Operativo en producción |
| **CI/CD, Docs & Export** | GitHub Actions (`.github/workflows/ci.yml` en Node 22 LTS): `backend-ci` (Jest + `npm audit`) y `frontend-ci` (`tsc --noEmit` + Vitest + `next build` + `npm audit`); **`scripts/sync-docs.mjs --check-sanitized` en CI**; **`scripts/export-public.sh`** (soporte regex `re:/.../` + whitelist `"supabase/schema"`, `0` falsos positivos en `README.md:83`) | ✅ Activo en `main` |
| **Grafo & Vector (2 `storage_tier`)** | **2 tiers (`byodb` y `render_community`, `DT17` cerrada)**: `byodb` (Neo4j AuraDB / Bolt o Pinecone por propietario, incluidos los 4 RAGs oficiales de lanzamiento con credenciales cifradas en `rag_configs`) y `render_community` (`deploy/neo4j-community/Dockerfile` Private Service + Persistent Disk con `heap_initial=512m`, **`heap_max=768m`**, `pagecache=450m`), con índices HNSW por dimensión (`dato_embeddings_<dim>`) e índices `rag_id` | ✅ Operativo |
| **Observabilidad & Autoprotección ($0)** | Pino structured logging (con redacción de secretos), `SystemHealthGovernor` (GoF State + histéresis 5m: `NORMAL` / `ELEVATED` / `CRITICAL`, **baseline silencioso + incidente independiente `incidentKey: 'job_queue_failed'`**, pausa autónoma de `JobQueueService`, freeze dinámico de Waitlist y freno `LLM_BUDGET_GUARD`), `AlertDispatcher` (Telegram + Webhook con cooldown 15m), `uptime-watchdog.yml` (**60 min** `0 * * * *`), Microsoft Clarity y `/health` | ✅ Operativo |

---

## 3. Estado de Calidad, Seguridad y Pruebas

| Indicador | Resultado Actual |
| :--- | :--- |
| **Backend (Jest)** | **98 suites en verde (`1,007` tests)** (incl. Fase 1–3 + Fase 4 Final `phase16.scalabilityAndGuardrails.test.js` + ratchet guardrails `R7`–`R12` en `architectureGuardrails.test.js`) ✅ |
| **Frontend (Vitest)** | **16 suites en verde (`104` tests)** (incl. `CreateRagContext.test.tsx`, `passwordSecurity.test.ts`, `csp.test.ts`, Fase 2 `D15` y Fase 3 Edge AI/ZIP) ✅ |
| **TypeScript & Build** | `npx tsc --noEmit` (`0` errores) + `npm run build` limpio (`/robots.txt` Static, `/sitemap.xml` Revalidate 5m, `/r/[slug]`, `error.tsx`, `global-error.tsx`, `not-found.tsx`) ✅ |
| **Dependencias (`npm audit`)** | `0` vulnerabilidades en backend y `0` en frontend (`sequelize` eliminado, `AGPL-3.0-only`, `package-lock.json` regenerado) ✅ |
| **Row Level Security & Performance Advisor** | `65 / 65` tablas reales en `public` con `rowsecurity = true`; **`get_advisors(performance)`**: `auth_rls_initplan` **`24 → 0`** (22 políticas con `(select auth.uid())`) y `multiple_permissive_policies` **`12 → 0`** (2 políticas gemelas eliminadas) ✅ |
| **Hardening RPCs & Snapshot (`D03`, `D16`, Fases 3–4)** | **58 RPCs invocables**: migraciones `20261230120000_phase1_security_rpc_hardening.sql`, `20261230150000_phase2_operational_retention_rpc.sql`, `20261230180000_phase3_mcp_escrow_and_outbox_poison_pill.sql` y **`20261230210000_phase4_admin_snapshot_and_rls_initplan.sql`** (`get_admin_dashboard_snapshot`, `SECURITY DEFINER`, `search_path=public, pg_temp`, exclusiva `service_role`) verificadas en LIVE con `get_advisors(security)`: `0` warnings nuevos. Aviso `WARN` `auth_leaked_password_protection` confirmado bloqueado por plan Supabase Free y registrado en [DT29](Deudas_Tecnicas.md) ✅ |
| **Secretos en BD y Cliente (`D04`)** | `0` columnas de secretos en texto plano en BD (`consumer_api_keys.api_key` y `tools.headers` eliminadas físicamente con `DROP COLUMN`), `0` JWT persistidos en `localStorage` (cookie `HttpOnly` `solertis_session`) y `0` secretos/API keys/headers en Web Storage (`CreateRagContext.tsx`, `useChat.ts`, `AuthContext.tsx`) ✅ |

---

## 4. Estado de Deudas Técnicas (Resumen Ejecutivo)

El registro completo de las **13 deudas técnicas cerradas al 100%** (`DT2`, `DT4`–`DT11`, `DT13`, `DT14`, `DT17`, `DT18`), **todas las Fases 1–4 Final completadas y verificadas** (`D01`–`D22`: Fase 1 P0, Fase 2, Fase 3 y Fase 4 Final) y las consideraciones operativas y de escalado activas o planificadas (`DT0`, `DT1`, `DT12`, `DT15`, `DT16`, `DT19`, `DT20`, `DT21`, `DT22`, `DT24`, `DT25`, `DT26`, `DT27`, `DT28`, `DT29` — más `DT23` resuelta en LIVE) se mantiene centralizado en [Deudas_Tecnicas](Deudas_Tecnicas.md).

---

## 5. Enlaces Relacionados

- [General](General.md): Visión general de la plataforma.
- [D_Componentes_Global](D_Componentes_Global.md) y [D_Componentes_Detallado](D_Componentes_Detallado.md): Arquitectura de componentes.
- [D_Entidad_Relacion](D_entidad_Relacion/D_Entidad_Relacion.md): Modelo relacional (65 tablas reales en `public`, 2 vistas materializadas activas + `kpi_monthly_projections`, 58 RPCs invocables).
- [D_CU](D_CU.md): Mapa global de casos de uso (`CU01`–`CU24`).
- [D_Clases_general](D_Clases_general.md): Modelo del dominio y clases entidad.
- [D_Despliegue_Global](D_Despliegue_Global.md): Infraestructura de despliegue (Vercel, Render, Supabase, Upstash Redis, Neo4j, Pinecone).
