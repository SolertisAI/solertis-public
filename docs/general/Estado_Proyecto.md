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

**Estado actual**: la plataforma se encuentra **100% operativa y desplegada en producción** (`https://solertis.dev` en Vercel + `https://api.solertis.dev` en Render Node 22 LTS + Supabase PostgreSQL 17.6 con `supabase_vault` KMS + Upstash Redis TLS + Neo4j AuraDB + Pinecone) bajo la arquitectura **BCE (Boundary-Control-Entity) + Fabricación Pura (`controls/control_*.js`) + Patrones GoF + Transactional Outbox**, con **13 deudas técnicas cerradas al 100%** y **8 deudas/consideraciones operativas activas** documentadas en [Deudas_Tecnicas](Deudas_Tecnicas.md).

---

## 2. Estado de la Arquitectura Actual

| Capa | Tecnología y Componentes | Estado |
| :--- | :--- | :--- |
| **Frontend & Edge AI** | Next.js 16 (App Router), React 19, Tailwind 4, TanStack Query v5, ruta pública `/r/[slug]`, modo `Solertis Community` vs `BYODB` con formulario de **Waitlist** al 85% de capacidad, detector interactivo de **Ingesta Masiva / Multi-Formato** (`massiveIngestionClientStrategy.ts`), `@huggingface/transformers` + Web Worker (`edgeAiEmbedder.ts` con SHA-256), extracción PDF en navegador (`pdfTextExtractor.ts`), badges de precios MCP, SQL PostgreSQL, cookie `HttpOnly`, SSE Chat multi-turno, MFA TOTP (`AdminAuthGate`), i18n (`es`, `en`, `pt`, `zh`) | ✅ Desplegado en Vercel (`solertis.dev`) |
| **Backend** | Node.js 22 LTS + Express 5: **20 Controladores BCE (`controls/control_*.js`)**, **8 Proxies (`proxies/*.js`)**, ruteo multi-tenant Neo4j (`Neo4jTenantRouter`: `aura_personal` / `render_community` / `byodb`), wrapper obligatorio por `rag_id` (`MandatoryRagScopeWrapper`), cuotas + Hard Cap 85% (`CommunityQuotaAndHardCapGuard`), `AuraHeartbeatCron` (**36h** por defecto), subsistema Strategy de ingesta multi-formato (`IDocumentFormatStrategy`, `IConceptExtractionStrategy`, `IMassiveCurationStrategy`), `@huggingface/transformers` ONNX `q8` (`Xenova/multilingual-e5-small`, 384d) en `LLMHelper.js` y cobro garantizado al consumidor en MCPs | ✅ Desplegado en Render (`api.solertis.dev`) |
| **Relacional, Vault KMS & Auth** | Supabase PostgreSQL 17.6 (**65 tablas reales en `public`** [58 con `CREATE TABLE` + 7 preexistentes] con 100% RLS incl. `community_rag_waitlist` y `encryption_key_registry`, **4 vistas materializadas**, **54 RPCs invocables** + 4 funciones trigger `SECURITY DEFINER` con `search_path=public, pg_temp`, *Envelope Encryption* con `supabase_vault` + `KeyRotationWorker`, `transactions` *append-only* y `0` secretos en texto plano) + Supabase Auth (GoTrue JWT + MFA TOTP AAL2 + cookie `solertis_session`) | ✅ Operativo en producción |
| **Caché & Estado Distribuido** | Upstash Redis (`us-west-2`, TLS `rediss://`) vía `lib/redisCache.js`: tabla de ruteo multi-tenant (`rag:route:<slug>`), caché de embeddings/contexto (`ragQueryCacheService`), rate limiting por `(rag_id, IP)`, invalidación de API keys, sesiones SSE MCP, deduplicación y caché de catálogo | ✅ Operativo en producción |
| **Workers & Outbox** | `JobQueueService` (**15 handlers**, `claim_job_atomic`), `RagSyncOutboxWorker` (`rag_sync_outbox` → MERGE idempotente), `FinancialOutboxWorker` (`financial_events_outbox`) y `AuraHeartbeatCron` (escritura keep-alive cada **36h** por defecto sobre `aura_personal`) | ✅ Operativo en producción |
| **CI/CD Automatizado** | GitHub Actions (`.github/workflows/ci.yml` en Node 22 LTS): jobs `backend-ci` (Jest + `npm audit`) y `frontend-ci` (`tsc --noEmit` + Vitest + `next build` + `npm audit`) | ✅ Activo en `main` |
| **Grafo & Vector (Multi-Tenant 2 Capas + BYODB)** | Capa 1 `aura_personal` (Neo4j AuraDB Free con 4 RAGs oficiales de lanzamiento), Capa 2 `render_community` (`deploy/neo4j-community/Dockerfile` Private Service + Persistent Disk con `heap_initial=512m`, **`heap_max=768m`**, `pagecache=450m`) y BYODB (Neo4j / Pinecone por propietario), con índices HNSW por dimensión (`dato_embeddings_<dim>`) e índices `rag_id` | ✅ Operativo |
| **Observabilidad & Autoprotección ($0)** | Pino structured logging (con redacción de secretos), `SystemHealthGovernor` (GoF State + histéresis 5m: `NORMAL` / `ELEVATED` / `CRITICAL` con pausa autónoma de `JobQueueService`, freeze dinámico de Waitlist y freno `LLM_BUDGET_GUARD`), `AlertDispatcher` (Telegram + Webhook con cooldown 15m), `uptime-watchdog.yml` (**60 min** `0 * * * *`), `aura-heartbeat.yml` (**24h**), Microsoft Clarity y `/health` | ✅ Operativo |

---

## 3. Estado de Calidad, Seguridad y Pruebas

| Indicador | Resultado Actual |
| :--- | :--- |
| **Backend (Jest)** | **80 / 80 suites, 770 / 770 tests en verde** ✅ |
| **Frontend (Vitest)** | **9 / 9 suites, 56 / 56 tests en verde** ✅ |
| **TypeScript & Build** | `npx tsc --noEmit` (`0` errores) + `npm run build` limpio (15 rutas incl. `/r/[slug]`) ✅ |
| **Dependencias (`npm audit`)** | `0` vulnerabilidades en backend y `0` en frontend ✅ |
| **Row Level Security (RLS)** | `65 / 65` tablas reales en `public` con `rowsecurity = true` (+ 4 vistas materializadas) ✅ |
| **Hardening RPCs** | `54 / 54` RPCs invocables (+ 4 funciones trigger) `SECURITY DEFINER` con `search_path = public, pg_temp` ✅ |
| **Secretos en BD y Cliente** | `0` columnas de secretos en texto plano en BD (`consumer_api_keys.api_key` y `tools.headers` eliminadas físicamente con `DROP COLUMN`) y `0` JWT persistidos en `localStorage` (migrados a cookie `HttpOnly` `solertis_session`) ✅ |

---

## 4. Estado de Deudas Técnicas (Resumen Ejecutivo)

El registro completo de las **13 deudas técnicas cerradas al 100%** (`DT2`, `DT4`–`DT11`, `DT13`, `DT14`, `DT17`, `DT18`) y las **8 consideraciones operativas y de escalado activas** (`DT0`, `DT1`, `DT12`, `DT15`, `DT16`, `DT19`, `DT20`, `DT21`) se mantiene centralizado en [Deudas_Tecnicas](Deudas_Tecnicas.md).

---

## 5. Enlaces Relacionados

- [General](General.md): Visión general de la plataforma.
- [D_Componentes_Global](D_Componentes_Global.md) y [D_Componentes_Detallado](D_Componentes_Detallado.md): Arquitectura de componentes.
- [D_Entidad_Relacion](D_entidad_Relacion/D_Entidad_Relacion.md): Modelo relacional (65 tablas reales en `public`, 4 vistas materializadas, 54 RPCs invocables).
- [D_CU](D_CU.md): Mapa global de casos de uso (`CU01`–`CU24`).
- [D_Clases_general](D_Clases_general.md): Modelo del dominio y clases entidad.
- [D_Despliegue_Global](D_Despliegue_Global.md): Infraestructura de despliegue (Vercel, Render, Supabase, Upstash Redis, Neo4j, Pinecone).
