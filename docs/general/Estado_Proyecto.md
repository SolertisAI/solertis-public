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

> **Fecha**: 2026-12-03 (arquitectura actual en producción). **Alcance**: estado técnico, de seguridad, base de datos, CI/CD, Edge AI (cliente + servidor ONNX), extracción PDF en navegador, transparencia de costos MCP, sesiones `HttpOnly`, arquitectura multi-tenant Neo4j, autoprotección autónoma (`SystemHealthGovernor`) y despliegue del ecosistema Solertis.

---

## 1. Resumen Ejecutivo

Solertis es una plataforma para **crear, evaluar, monetizar y consumir nodos RAG (GraphRAG) y herramientas MCP**, con economía de incentivos (escrow/campañas) y un módulo de **aprendizaje continuo** que evalúa y expande la red de conocimiento a partir del uso real.

**Estado actual**: la plataforma se encuentra **100% operativa y desplegada en producción** (`https://solertis.dev` en Vercel + `https://api.solertis.dev` en Render Node 22 LTS + Supabase PostgreSQL 17.6 con `supabase_vault` KMS + Upstash Redis TLS + Neo4j AuraDB + Pinecone) bajo la arquitectura **BCE (Boundary-Control-Entity) + Fabricación Pura (`controls/control_*.js`) + Patrones GoF + Transactional Outbox**, con **13 deudas técnicas cerradas al 100%** (incluyendo `DT17` sin `aura_personal` ni `AuraHeartbeatCron` en web) y **11 deudas/consideraciones operativas activas o planificadas** (más `DT23` resuelta en LIVE) documentadas en [Deudas_Tecnicas](Deudas_Tecnicas.md) (incl. `DT28`).

---

## 2. Estado de la Arquitectura Actual

| Capa | Tecnología y Componentes | Estado |
| :--- | :--- | :--- |
| **Frontend & Edge AI** | Next.js 16 (App Router), React 19, Tailwind 4, TanStack Query v5, ruta pública `/r/[slug]`, modo `Solertis Community` vs `BYODB` con formulario de **Waitlist** al 85% de capacidad, detector interactivo de **Ingesta Masiva / Multi-Formato** (`massiveIngestionClientStrategy.ts`), `@huggingface/transformers` + Web Worker (`edgeAiEmbedder.ts` con SHA-256), extracción PDF en navegador (`pdfTextExtractor.ts`), badges de precios MCP, SQL PostgreSQL, cookie `HttpOnly`, SSE Chat multi-turno, MFA TOTP (`AdminAuthGate`), i18n (`es`, `en`, `pt`, `zh`) | ✅ Desplegado en Vercel (`solertis.dev`) |
| **Backend** | Node.js 22 LTS + Express 5: **20 Controladores BCE (`controls/control_*.js`)**, **8 Proxies (`proxies/*.js`, incl. `CatalogReadCacheProxy` con `Singleflight` + `_invalidationEpoch`)**, ruteo multi-tenant Neo4j de **2 `storage_tier`** (`byodb` y `render_community`; `DT17` cerrada sin `aura_personal` ni `AuraHeartbeatCron` en web), wrapper obligatorio por `rag_id` (`MandatoryRagScopeWrapper`), cuotas + Hard Cap 85% (`CommunityQuotaAndHardCapGuard`), subsistema Strategy de ingesta multi-formato (`IDocumentFormatStrategy`, `IConceptExtractionStrategy`, `IMassiveCurationStrategy`), `@huggingface/transformers` ONNX `q8` (`Xenova/multilingual-e5-small`, 384d) en `LLMHelper.js` y cobro garantizado al consumidor en MCPs | ✅ Desplegado en Render (`api.solertis.dev`) |
| **Relacional, Vault KMS & Auth** | Supabase PostgreSQL 17.6 (**65 tablas reales en `public`** [58 con `CREATE TABLE` + 7 preexistentes] con 100% RLS incl. `community_rag_waitlist` y `encryption_key_registry`, **4 vistas materializadas**, **54 RPCs invocables** + 4 funciones trigger `SECURITY DEFINER` con `search_path=public, pg_temp`, *Envelope Encryption* con `supabase_vault` + `KeyRotationWorker`, `transactions` *append-only* y `0` secretos en texto plano) + Supabase Auth (GoTrue JWT + MFA TOTP AAL2 + cookie `solertis_session`) | ✅ Operativo en producción |
| **Caché & Estado Distribuido** | Upstash Redis (`us-west-2`, TLS `rediss://`) vía `lib/redisCache.js`: **micro-caché L1 en RAM (`10s`, allowlist acotada a `1,000` entradas / `<= 256 KB`, kill-switch `REDIS_L1_TTL_MS=0`)**, script Lua dual atómico **`incrementDualWindow`** (`1 RTT`), throttle adaptativo `touchSession` en sesiones SSE MCP, `Singleflight` + `_invalidationEpoch` en `CatalogReadCacheProxy`, tabla de ruteo multi-tenant (`rag:route:<slug>`), caché de embeddings/contexto (`ragQueryCacheService`), invalidación de API keys y caché de catálogo | ✅ Operativo en producción |
| **Workers & Outbox** | `JobQueueService` (**15 handlers**, `claim_job_atomic`), `RagSyncOutboxWorker` (`rag_sync_outbox` → MERGE idempotente) y `FinancialOutboxWorker` (`financial_events_outbox`) — `AuraHeartbeatCron` retirado del backend web (`DT17`, movido a servicio local autónomo `aura-pi-keepalive/` fuera de la web) | ✅ Operativo en producción |
| **CI/CD Automatizado** | GitHub Actions (`.github/workflows/ci.yml` en Node 22 LTS): jobs `backend-ci` (Jest + `npm audit`) y `frontend-ci` (`tsc --noEmit` + Vitest + `next build` + `npm audit`) | ✅ Activo en `main` |
| **Grafo & Vector (2 `storage_tier`)** | **2 tiers (`byodb` y `render_community`, `DT17` cerrada)**: `byodb` (Neo4j AuraDB / Bolt o Pinecone por propietario, incluidos los 4 RAGs oficiales de lanzamiento con credenciales cifradas en `rag_configs`) y `render_community` (`deploy/neo4j-community/Dockerfile` Private Service + Persistent Disk con `heap_initial=512m`, **`heap_max=768m`**, `pagecache=450m`), con índices HNSW por dimensión (`dato_embeddings_<dim>`) e índices `rag_id` | ✅ Operativo |
| **Observabilidad & Autoprotección ($0)** | Pino structured logging (con redacción de secretos), `SystemHealthGovernor` (GoF State + histéresis 5m: `NORMAL` / `ELEVATED` / `CRITICAL` con pausa autónoma de `JobQueueService`, freeze dinámico de Waitlist y freno `LLM_BUDGET_GUARD`), `AlertDispatcher` (Telegram + Webhook con cooldown 15m), `uptime-watchdog.yml` (**60 min** `0 * * * *`), Microsoft Clarity y `/health` | ✅ Operativo |

---

## 3. Estado de Calidad, Seguridad y Pruebas

| Indicador | Resultado Actual |
| :--- | :--- |
| **Backend (Jest)** | **94 suites en verde** (incl. optimizaciones Fase 1A + 2B) ✅ |
| **Frontend (Vitest)** | **13 suites en verde** ✅ |
| **TypeScript & Build** | `npx tsc --noEmit` (`0` errores) + `npm run build` limpio (15 rutas incl. `/r/[slug]`) ✅ |
| **Dependencias (`npm audit`)** | `0` vulnerabilidades en backend y `0` en frontend ✅ |
| **Row Level Security (RLS)** | `65 / 65` tablas reales en `public` con `rowsecurity = true` (+ 4 vistas materializadas) ✅ |
| **Hardening RPCs** | `54 / 54` RPCs invocables (+ 4 funciones trigger) `SECURITY DEFINER` con `search_path = public, pg_temp` ✅ |
| **Secretos en BD y Cliente** | `0` columnas de secretos en texto plano en BD (`consumer_api_keys.api_key` y `tools.headers` eliminadas físicamente con `DROP COLUMN`) y `0` JWT persistidos en `localStorage` (migrados a cookie `HttpOnly` `solertis_session`) ✅ |

---

## 4. Estado de Deudas Técnicas (Resumen Ejecutivo)

El registro completo de las **13 deudas técnicas cerradas al 100%** (`DT2`, `DT4`–`DT11`, `DT13`, `DT14`, `DT17`, `DT18`) y las **11 consideraciones operativas y de escalado activas o planificadas** (`DT0`, `DT1`, `DT12`, `DT15`, `DT16`, `DT19`, `DT20`, `DT21`, `DT22`, `DT24`, `DT28` — más `DT23` resuelta en LIVE) se mantiene centralizado en [Deudas_Tecnicas](Deudas_Tecnicas.md).

---

## 5. Enlaces Relacionados

- [General](General.md): Visión general de la plataforma.
- [D_Componentes_Global](D_Componentes_Global.md) y [D_Componentes_Detallado](D_Componentes_Detallado.md): Arquitectura de componentes.
- [D_Entidad_Relacion](D_entidad_Relacion/D_Entidad_Relacion.md): Modelo relacional (65 tablas reales en `public`, 4 vistas materializadas, 54 RPCs invocables).
- [D_CU](D_CU.md): Mapa global de casos de uso (`CU01`–`CU24`).
- [D_Clases_general](D_Clases_general.md): Modelo del dominio y clases entidad.
- [D_Despliegue_Global](D_Despliegue_Global.md): Infraestructura de despliegue (Vercel, Render, Supabase, Upstash Redis, Neo4j, Pinecone).
