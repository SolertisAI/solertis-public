relacionado con
- [D_Componentes_Detallado](D_Componentes_Detallado.md)
- [D_Entidad_Relacion](D_entidad_Relacion/D_Entidad_Relacion.md)
- [D_CU](D_CU.md)
- [D_Despliegue_Global](D_Despliegue_Global.md)

# Diagrama de Componentes (Arquitectura Global) — Solertis

> **Contenido:** [1. Características Clave](#1-características-clave-de-la-arquitectura-actual) · [2. Nivel 1: Subdominios DDD](#2-nivel-1-agrupamiento-por-subdominios-ddd-11-módulos--24-cus) · [3. Nivel 2: Vista Global](#3-nivel-2-vista-global-de-componentes) · [4. Mapeo Físico](#4-mapeo-físico-de-implementación-módulos--código-y-persistencia) · [5. Directorios Backend](#5-estructura-de-directorios-del-backend) · [6. Invariantes](#6-checklist-de-invariantes-verificados-en-producción-fases-07)

> **Estado:** **IMPLEMENTADO Y DESPLEGADO EN PRODUCCIÓN** (Fases 0–9 + Hardening Integral Fases 1–4 Final `D01`–`D22` completadas el `2026-12-30`: Multi-Tenant Neo4j 2 Capas + Strategy Ingesta Multi-Formato + Vault KMS + 4 RAGs Oficiales + `get_admin_dashboard_snapshot` + Performance RLS `24→0`/`12→0` + SEO/SSR + `sync-docs`/`export-public`).

Este documento define la **Arquitectura Global de Componentes** vigente de **Solertis** en `prototipo/backend/` y `prototipo/frontend/`.

Consolida en una sola vista coherente:
- Los **20 documentos de diseño por Caso de Uso** en `clases_por_cu/` y `secuencia/` (**24 Casos de Uso**, con `CU19` integrado en `CU17_CU18` y `CU24` como extensión de `CU23`).
- El rediseño de base de datos en `[D_Entidad_Relacion](D_entidad_Relacion/D_Entidad_Relacion.md)` (**65 tablas reales en `public`** [58 con `CREATE TABLE` + 7 preexistentes] y **2 vistas materializadas activas** [`mv_monthly_revenue`, `mv_monthly_kpis_by_type`, más `kpi_monthly_projections`] con 100% RLS, **58 RPCs invocables** + 4 funciones trigger `SECURITY DEFINER` hardened, *Envelope Encryption* con `supabase_vault` + `encryption_key_registry`, Ruteo Multi-Tenant Neo4j 2 Capas + Waitlist (`community_rag_waitlist`), Transactional Outbox, `transactions` *append-only* y `0` secretos en claro tras `DROP COLUMN`).
- El desacoplamiento de **Roles UI (`workspaceMode`) vs. Seguridad (`requireAuth` + `verifyOwnership`)** en `[D_CU](D_CU.md)`, más el retiro definitivo de `X-Active-Role` y `x-admin-password` en Fase 7.
- La integración de **Upstash Redis (`lib/redisCache.js`)** como capa transversal de caché y estado distribuido (con fallback seguro en memoria en single-instance/dev y alerta en arranque de producción si falta `REDIS_URL`).

> **Estilo Arquitectónico:** Solertis se mantiene como un **monolito modular** (Express 5 + Next.js), evolucionado hacia **BCE (Boundary–Control–Entity) + Fabricación Pura (`control_*`) + Patrones GoF + Puertos y Adaptadores + Transactional Outbox**. El flujo canónico por request es:
> **`Route → Middleware / Protection Proxy → control_* (Facade) → Domain Service / Strategy / Command → Repository → Boundary (DB / Redis / Outbox / Externos)`**.

---

## 1. Características Clave de la Arquitectura Actual

| Área | Arquitectura Previa | Arquitectura Actual (`D_Componentes_Global.md`) |
| :--- | :--- | :--- |
| **Controladores** | God-objects (`RagNodeController.js` 1,729 L, `McpController.js` 382 L) saltando directo a servicios. | **20 Controladores de Fabricación Pura (`control_*`)** actuando como Facades por caso de uso + **Proxies** de seguridad y caché. |
| **Ingesta y Sincronización** | `Ingestion` escribía síncronamente a Neo4j y Pinecone en el request/job (`DT1`). | **Transactional Outbox (`rag_sync_outbox`)**: `Ingestion` persiste hashes (`rag_chunk_hashes`) + evento outbox en PostgreSQL; **`RagSyncOutboxWorker`** sincroniza con Neo4j/Pinecone vía `MERGE` idempotente. |
| **Analítica y KPIs** | Cron pesado cada 6–24h sobre matviews con truncamiento PostgREST (`DT5`). | **`FinancialEventBus` + `FinancialOutboxWorker`** (`financial_events_outbox`) aplicando deltas atómicos sobre `kpi_monthly_projections`. |
| **Caché y Estado Distribuido** | Omitido en el diagrama; `LRUCache` y sesiones SSE MCP en memoria local. | **Upstash Redis (`RedisCache`)** como boundary transversal: rate limiting (`CU11/12`), invalidación de API keys (`CU10`), sesiones SSE MCP (`CU12`), deduplicación anti-spam (`CU16`) y caché de catálogo (`CU22`). |
| **Fronteras de Subdominios** | `WalletService` duplicado en 2 subdominios; `GraphPruningService` dentro de `Community`; gestión de API keys dentro de `Social`. | **11 Subdominios DDD limpios sin duplicaciones**, trazados 1-a-1 con los 22 CUs: `WalletService` único en Finanzas, `GraphPruningService` en Calidad/Evaluación (`CU05`), `control_GestionarApiKeysConsumo` + `ApiKeyFactory` en Identidad & Acceso API (`CU10`). |
| **Seguridad y Admin** | `authorize(['Tecnico'])`, `x-admin-password` compartido (`DT8`), `audit_logs` inexistente en prod (`DT7`). | **`authorize` (JWT puro) + `verifyOwnership` (`requireCreator.js`)**, **`AdminAuthProxy` (JWT + `admin_roles` RBAC + MFA)** y **`AuditLogService`** escribiendo en `audit_logs` (*append-only*). |
| **Persistencia** | 39 tablas + 2 matviews (desactualizado). | **65 tablas reales en `public` + 2 vistas materializadas activas** (`mv_monthly_revenue`, `mv_monthly_kpis_by_type`, más `kpi_monthly_projections`) con **100% RLS**, **58 RPCs invocables** (+ 4 funciones trigger), `auth_rls_initplan` `0` / `multiple_permissive_policies` `0`, `supabase_vault` KMS (`v1:...`), trigger *append-only* `trg_transactions_append_only`, `uq_utility_signals_obs_item_key`, `community_rag_waitlist` y `0` secretos en claro (`DROP COLUMN`). |

---

## 2. Nivel 1: Agrupamiento por Subdominios DDD (11 Módulos → 24 CUs)

```mermaid
graph TD
    subgraph Core_Space ["Dominios Core (Ventaja Competitiva)"]
        SD_RagMgmt["1. Gestión y Configuración RAG<br/>CU01, CU03<br/>(control_CrearConfigurarNodoRAG, control_ConfigurarCapacidadesRAG)"]
        SD_Ingest["2. Ingesta Grafo-Vectorial & Outbox<br/>CU02<br/>(control_IngestarFuentes, UnifiedIngestionPipeline, RagSyncOutboxWorker)"]
        SD_Infer["3. Inferencia RAG & Gateways IA<br/>CU08, CU11, CU12<br/>(control_ConsultarChatRAG, control_GatewayOpenAICompatible, control_ConsumirRagServidorMCP)"]
        SD_Mcp["4. Ecosistema MCP (Marketplace, Ejecución & Votos)<br/>CU07, CU09, CU15<br/>(control_PublicarNodoMCP, control_InvocarHerramientaMCP, control_VotarNodoMCP)"]
        SD_Learn["5. Aprendizaje Continuo & Feedback<br/>CU06, CU16<br/>(control_GestionarAprendizajeContinuo, control_GestionarFeedbackYDocs)"]
    end

    subgraph Support_Space ["Dominios de Soporte (Calidad, Incentivos y Comunidad)"]
        SD_Eval["6. Calidad, Evaluación RAGAS & Poda de Grafo<br/>CU05<br/>(control_EvaluarRagasPodarGrafo, StandardRagasEvaluator, PruneGraphCommand)"]
        SD_Camp["7. Campañas, Escrow & Contribuciones RLHF<br/>CU04, CU14<br/>(control_GestionarCampanaEscrow, control_ContribuirRLHFExperiencias)"]
        SD_Comm["8. Comunidad & Discovery Global<br/>CU13, CU22<br/>(control_GestionarComunidadRAG, control_ExplorarCatalogoGlobal)"]
    end

    subgraph Generic_Space ["Dominios Genéricos (Identidad, Dinero y Gobierno)"]
        SD_Auth["9. Identidad, Perfil GDPR & Acceso API<br/>CU10, CU21<br/>(control_GestionarPerfilYPrivacidadGDPR, control_GestionarApiKeysConsumo)"]
        SD_Fin["10. Billetera, Pagos & Escrow Core<br/>CU20<br/>(control_RecargarSaldoPayPal, WalletService, EscrowService)"]
        SD_Admin["11. Analítica, Auditoría, ETL & Admin RBAC<br/>CU17, CU18, CU19<br/>(control_AuditarFinanzasYTesoreria, AdminAuthProxy, FinancialEventBus)"]
    end

    %% Dependencias direccionales permitidas (sin ciclos)
    SD_Ingest --> SD_RagMgmt
    SD_Infer --> SD_RagMgmt
    SD_Infer --> SD_Mcp
    SD_Infer --> SD_Learn
    SD_Eval --> SD_RagMgmt
    SD_Camp --> SD_Eval
    SD_Camp --> SD_Fin
    SD_Infer --> SD_Fin
    SD_Mcp --> SD_Fin
    SD_Comm --> SD_RagMgmt
    SD_Comm --> SD_Mcp
    SD_Fin --> SD_Admin
    SD_Auth --> SD_Admin

    classDef core fill:#fbcfe8,stroke:#f43f5e,stroke-width:2px,color:#881337;
    classDef support fill:#fef08a,stroke:#eab308,stroke-width:2px,color:#713f12;
    classDef generic fill:#bfdbfe,stroke:#3b82f6,stroke-width:2px,color:#1e3a8a;

    class SD_RagMgmt,SD_Ingest,SD_Infer,SD_Mcp,SD_Learn core;
    class SD_Eval,SD_Camp,SD_Comm support;
    class SD_Auth,SD_Fin,SD_Admin generic;
```

### Reglas de Frontera entre Subdominios (Guía de Implementación)
1. **Prohibido importar controladores de otro subdominio:** La comunicación entre subdominios ocurre únicamente a través de **Servicios de Dominio / Interfaces** (`EscrowService`, `UtilityLedgerService`, `McpVoteService`, `AuditLogService`, `BadgeService`) o de **Eventos / Outbox** (`rag_sync_outbox`, `financial_events_outbox`, `job_queue`).
2. **Única fuente de verdad por entidad crítica:**
   - Saldo, holds y `transactions` solo se mutan vía **Subdominio 10 (`WalletService`/`EscrowService` + RPCs atómicas)**.
   - Evidencia del Utility Ledger solo se acumula vía **`UtilityLedgerService.accumulateEvidence`** (Subdominio 5; `CU16` nunca escribe directo a `UtilityLedgerRepository`).
   - Reputación MCP solo se agrega vía **`McpVoteService.getAggregates`** (Subdominio 4; `CU07` consume esa firma).
   - Escrituras en Neo4j/Pinecone de ingesta solo ocurren desde **`RagSyncOutboxWorker`** (Subdominio 2).
   - La resolución de contexto multi-tenant (credenciales Neo4j/Pinecone, `storageTier`) y especificación de embeddings (`provider`, `model`, `dimensions`, `isLocal`) se centraliza en **`RagExecutionContext`** (`load` / `fromLoaded`) y **`EmbeddingConfigResolver`** (`resolveEmbeddingSpec`), consumidos transversalmente por `CU01/02/04/05/06/08/11/12/14`.
3. **Autorización uniforme:** Ningún módulo inspecciona roles de UI (`consumidor`/`contribuidor`/`tecnico`). Toda ruta protegida usa **`authorize`** (`middleware/authorize.js`) + **`verifyOwnership`** (`middleware/requireCreator.js`) (o **`AdminAuthProxy`** en `/api/admin/*`).

---

## 3. Nivel 2: Vista Global de Componentes

```mermaid
graph LR
    subgraph Hosting_PaaS ["Hosting Cloud «PaaS»"]
        VercelCDN["«PaaS CDN»<br/>Vercel Edge"]
        RenderHost["«PaaS Compute»<br/>Render.com (Node 22 LTS + Private Neo4j Docker - Oregon)"]
    end

    subgraph UI_Layer ["Capa de Presentación «boundary / UI»"]
        WebUI["«UI» WebUI (Next.js 16)<br/>/r/slug + Community/BYODB + Waitlist + Cost Badges MCP"]
        AdminUI["«UI» AdminUI (/admin)<br/>JWT + admin_roles RBAC + MFA TOTP (AAL2) + Optimistic Lock"]
        EdgeEngine["«Edge AI & Multi-Format» Client Engine<br/>Transformers.js ONNX + pdfjs-dist + MassiveCurator"]
    end

    subgraph Gateway_Layer ["API Gateway & Proxies «boundary / control»"]
        APIGateway["«API Gateway» Express 5<br/>helmet + CORS + pino-http + /api/r/:slug"]
        SecMW["Seguridad Transversal<br/>authorize (JWT), verifyOwnership (requireCreator),<br/>ragTenantProtection (rag_id+IP), SsrfValidator"]
        AdminProxy["«Proxy» AdminAuthProxy<br/>RBAC (SUPER_ADMIN/FINANCE/AUDITOR) + MFA"]
        V1Proxy["«Gateway IA» /v1<br/>GatewayProtectionProxy + OpenAIAdapter"]
        McpGateway["«MCP Streamable» /mcp/rags<br/>McpProtocolAdapter + ReadOnlyCypherProxy"]
    end

    subgraph Control_Layer ["Controladores BCE (20 Facades control_*)"]
        CtrlCore["Core Controls<br/>CU01, CU02, CU03, CU06, CU07,<br/>CU08, CU09, CU11, CU12, CU15, CU16"]
        CtrlSupport["Support Controls<br/>CU04, CU05, CU13, CU14, CU22"]
        CtrlGeneric["Generic Controls<br/>CU10, CU17/18/19, CU20, CU21"]
    end

    subgraph Domain_Layer ["Servicios de Dominio, Estrategias y Comandos"]
        RagCtx["Contexto Transversal RAG (CU01/02/04/05/06/08/11/12/14)<br/>RagExecutionContext (load/fromLoaded), EmbeddingConfigResolver<br/>→ Neo4jTenantRouter, modelRegistry"]
        ModRag["RAG Mgmt & Ingesta (GoF Strategy)<br/>RagNodeBuilder, Neo4jTenantRouter, MandatoryRagScopeWrapper,<br/>CommunityQuotaAndHardCapGuard, UnifiedIngestionPipeline,<br/>IDocumentFormat/ConceptExtraction/MassiveCurationStrategy"]
        ModInfer["Inferencia & MCP<br/>ReActInferenceTemplate, VectorStoreFactory,<br/>McpInvocationPipeline, McpVoteService"]
        ModLearn["Aprendizaje & Calidad<br/>ObservationRecorder, UtilityLedgerService,<br/>StandardRagasEvaluator, PruneGraphCommand"]
        ModCamp["Campañas, RLHF & Comunidad<br/>CampaignState, ContributionOrchestrator,<br/>ArtifactStrategies, CatalogQueryStrategies"]
        ModGov["Identidad, Finanzas & Gobierno<br/>WalletService, EscrowService, PayPalProcessor,<br/>User/Avatar/GDPR, AnalyticsStrategies, AuditLogService"]
    end

    subgraph Async_Layer ["Infraestructura Asíncrona & Eventos"]
        JobWorker["«Worker» JobQueueService<br/>(15 handlers sobre job_queue)"]
        RagOutbox["«Worker» RagSyncOutboxWorker<br/>(rag_sync_outbox → MERGE idempotente)"]
        FinOutbox["«EventBus» FinancialEventBus +<br/>FinancialOutboxWorker (KPI Deltas)"]
        Crons["Crons & Purgadores<br/>AuraHeartbeatCron (12h/36h/24h),<br/>ContinuousLearning, Reconciliation, CostEtlEngine"]
    end

    subgraph Repo_Layer ["Capa de Repositorios (BaseRepository sin SELECT *)"]
        Repos["Repositorios Tipados por Dominio<br/>RagNode, RagConfig, Tool/Skill, McpNode, McpVote, ApiKey,<br/>Escrow, Transaction, Evaluation, UtilityLedger,<br/>ChatSession, Notification, Outbox, AuditLog, User"]
    end

    subgraph DB_Layer ["Persistencia & Caché «boundary»"]
        SupaRel[("Supabase PostgreSQL + Vault KMS<br/>65 tablas reales + 2 matviews + kpi_monthly_projections<br/>100% RLS + 58 RPCs Invocables")]
        Redis[("Upstash Redis (TLS us-west-2)<br/>Route Registry (/r/slug), Query/Emb Cache,<br/>Rate Limit (rag_id+IP), API Key Cache, MCP Sessions")]
        SupaStorage[("Supabase Storage<br/>Avatares y Notebooks .ipynb")]
        NeoGraph[("Neo4j Multi-Tenant (2 Capas + BYODB)<br/>aura_personal + render_community (Docker Disk)<br/>dato_embeddings_<dim> + rag_id idx")]
        Pinecone[("Pinecone Cloud<br/>Vector Store por ragId")]
    end

    subgraph External ["Servicios Externos «boundary»"]
        SupaAuth["Supabase Auth<br/>(GoTrue JWT + MFA TOTP AAL2 + Admin API)"]
        PayPalAPI["PayPal REST API<br/>(Orders v2 & Webhooks)"]
        LLM["LLM APIs<br/>(DeepSeek, OpenAI, Claude, Gemini)"]
        MCPExt["Servidores MCP Externos<br/>(vía SsrfProtectionProxy)"]
        Clarity["Microsoft Clarity"]
    end

    %% Despliegue
    VercelCDN -.-> WebUI
    VercelCDN -.-> AdminUI
    RenderHost -.-> APIGateway
    RenderHost -.-> Async_Layer

    %% UI -> Gateway
    WebUI --> APIGateway
    WebUI -. "edge chunks" .-> EdgeEngine
    WebUI --> Clarity
    AdminUI --> APIGateway

    %% Gateway -> Proxies -> Controls
    APIGateway --> SecMW
    APIGateway --> AdminProxy
    APIGateway --> V1Proxy
    APIGateway --> McpGateway

    SecMW --> CtrlCore
    SecMW --> CtrlSupport
    SecMW --> CtrlGeneric
    AdminProxy --> CtrlGeneric
    V1Proxy --> CtrlCore
    McpGateway --> CtrlCore

    %% Controls -> Domain
    CtrlCore --> ModRag
    CtrlCore --> ModInfer
    CtrlCore --> ModLearn
    CtrlSupport --> ModLearn
    CtrlSupport --> ModCamp
    CtrlGeneric --> ModGov

    %% Domain -> Contexto Transversal RAG -> Repos / Redis / Externos
    ModRag --> RagCtx
    ModInfer --> RagCtx
    ModLearn --> RagCtx
    ModCamp --> RagCtx
    RagCtx --> Repos

    ModRag --> Repos
    ModInfer --> Repos
    ModLearn --> Repos
    ModCamp --> Repos
    ModGov --> Repos

    SecMW --> Redis
    ModInfer --> Redis
    ModLearn --> Redis
    ModCamp --> Redis
    ModGov --> Redis

    Repos --> SupaRel

    %% Asíncrono y Outbox (desacoplado)
    SupaRel --> JobWorker
    SupaRel --> RagOutbox
    SupaRel --> FinOutbox
    Crons --> JobWorker
    JobWorker --> ModLearn
    JobWorker --> ModCamp
    JobWorker --> ModInfer
    FinOutbox --> SupaRel

    %% Grafo y Vectores (lectura/poda y escritura vía Outbox)
    RagOutbox --> NeoGraph
    RagOutbox --> Pinecone
    ModInfer --> NeoGraph
    ModInfer --> Pinecone
    ModLearn --> NeoGraph

    %% Storage y Externos
    ModCamp --> SupaStorage
    ModGov --> SupaStorage
    ModGov --> SupaAuth
    ModGov --> PayPalAPI
    ModInfer --> LLM
    ModLearn --> LLM
    ModInfer --> MCPExt

    classDef paas fill:#312e81,stroke:#6366f1,stroke-width:2px,color:#fff;
    classDef ui fill:#15803d,stroke:#22c55e,stroke-width:2px,color:#fff;
    classDef gateway fill:#be123c,stroke:#fb7185,stroke-width:2px,color:#fff;
    classDef ctrl fill:#7e22ce,stroke:#c084fc,stroke-width:2px,color:#fff;
    classDef domain fill:#1d4ed8,stroke:#60a5fa,stroke-width:2px,color:#fff;
    classDef async fill:#b45309,stroke:#f59e0b,stroke-width:2px,color:#fff;
    classDef repo fill:#0e7490,stroke:#22d3ee,stroke-width:2px,color:#fff;
    classDef db fill:#374151,stroke:#9ca3af,stroke-width:2px,color:#fff;
    classDef ext fill:#991b1b,stroke:#f87171,stroke-width:2px,color:#fff;

    class VercelCDN,RenderHost paas;
    class WebUI,AdminUI,EdgeEngine ui;
    class APIGateway,SecMW,AdminProxy,V1Proxy,McpGateway gateway;
    class CtrlCore,CtrlSupport,CtrlGeneric ctrl;
    class RagCtx,ModRag,ModInfer,ModLearn,ModCamp,ModGov domain;
    class JobWorker,RagOutbox,FinOutbox,Crons async;
    class Repos repo;
    class SupaRel,Redis,SupaStorage,NeoGraph,Pinecone db;
    class SupaAuth,PayPalAPI,LLM,MCPExt,Clarity ext;
```

---

## 4. Mapeo Físico de Implementación (Módulos → Código y Persistencia)

Esta tabla documenta el mapeo físico de los módulos implementados en producción:

| Subdominio | CUs | Controlador BCE (`backend/controls/` o `controllers/`) | Servicios, Estrategias y Proxies (`backend/services/`, `middleware/`) | Repositorios & Persistencia |
| :--- | :---: | :--- | :--- | :--- |
| **1. Gestión y Configuración RAG** | `CU01`, `CU03` | `control_CrearConfigurarNodoRAG`, `control_ConfigurarCapacidadesRAG` *(reemplazan partes de `RagNodeController.js` y retiran `NodeManagerService.js`)* | `RagNodeBuilder`, `RAGInfrastructureFactory`, `ManageTool/Skill/Prompt/AttachMcpCommand`, `SsrfProtectionProxy`, `EncryptedToolHeadersDecorator`, `CryptoService` | `RagNodeRepository`, `RagConfigRepository`, `ToolRepository`, `SkillRepository`, `McpToolRepository` → PG (`rag_nodes`, `rag_configs`, `tools.headers_enc`, `skills`, `rag_mcp_tools`) |
| **2. Ingesta & Outbox** | `CU02` | `control_IngestarFuentes` | `UnifiedIngestionPipeline`, `PdfMarkdown/Sql/EdgeAiExtractorStrategy` (texto PDF pre-extraído en cliente vía `pdfTextExtractor.ts`, sin LFI local; SQL experimental PostgreSQL), `ContentHashDeduplicationHandler`, `VectorDimensionGuardHandler`, `RagSyncOutboxWorker` | `SourceRepository`, `OutboxRepository` → PG (`data_sources`, `sql_source_configs`, `rag_chunk_hashes`, `rag_sync_outbox`) → **Worker** → Neo4j / Pinecone |
| **3. Inferencia & Gateways IA** | `CU08`, `CU11`, `CU12` | `control_ConsultarChatRAG`, `control_GatewayOpenAICompatible`, `control_ConsumirRagServidorMCP` | `ReActInferenceTemplate`, `Cypher/VectorRetrievalStrategy`, `LLMHelper` (`@huggingface/transformers` ONNX `q8` local para modelos Edge AI), `SSEStreamObserver`, `GatewayProtectionProxy`, `OpenAICompatibilityAdapter`, `McpProtocolAdapter`, `ReadOnlyCypherProxy`, `SsrfProtectionProxy` | `ChatSessionRepository`, `ApiKeyRepository`, `EscrowRepository`, `McpSessionRepository` → PG (`chat_sessions`, `chat_messages`, `api_key_usage_logs`, `mcp_sessions`, `mcp_security_audit_log`), Redis, Neo4j, Pinecone, LLM APIs |
| **4. Ecosistema MCP** | `CU07`, `CU09`, `CU15` | `control_PublicarNodoMCP`, `control_InvocarHerramientaMCP`, `control_VotarNodoMCP` *(reemplazan `McpController.js`)* | `McpNodeBuilder`, `McpPublishGuardChain`, `McpVisibilityProxy`, `AbstractMcpInvocationPipeline`, `Free/PaidAtomicMcpBillingStrategy` *(el consumidor `callerUserId` paga siempre, directo o vía RAG)*, `McpPayoutJobCommand`, `McpVoteService`, `IVoteScoringStrategy` | `McpNodeRepository`, `McpVoteRepository`, `McpToolRepository` → PG (`mcp_nodes`, `mcp_usage_log`, `mcp_votes`, RPCs `atomic_mcp_*`, `get_mcp_vote_aggregates*`), `ExternalMcpEndpoint` |
| **5. Aprendizaje Continuo & Feedback** | `CU06`, `CU16` | `control_GestionarAprendizajeContinuo`, `control_GestionarFeedbackYDocs` | `ObservationRecorderService`, `SignalExtractionObserver`, `UtilityLedgerService`, `DecisionCommandInvoker`, `IPendingItemState`, `FeedbackDeduplicationGuard`, `UtilityEvidenceBridge`, `DocFeedbackService` | `ObservationRepository`, `SignalRepository`, `UtilityLedgerRepository`, `UtilityDecisionRepository`, `PendingItemRepository`, `DocFeedbackRepository` → PG (`observation_records`, `utility_*`, `pending_knowledge_items`, `docs_feedback`), Redis, Neo4j, LLM APIs |
| **6. Calidad, RAGAS & Poda** | `CU05` | `control_EvaluarRagasPodarGrafo` | `StandardRagasEvaluator`, `Faithfulness/AnswerRelevance/ContextRecallMetricStrategy`, `ZeroHit/OrphanNodePruningStrategy`, `PruneGraphCommand`, `PruningSuggestionObserver` | `BenchmarkRepository`, `EvaluationRepository`, `GraphPruningRepository` → PG (`rag_evaluation_models`, `rag_evaluation_results`, `graph_pruning_commands`), Neo4j, LLM APIs |
| **7. Campañas, Escrow & RLHF** | `CU04`, `CU14` | `control_GestionarCampanaEscrow`, `control_ContribuirRLHFExperiencias` | `ICampaignState` (5 estados), `DeltaQProportionalDustRefundStrategy`, `ICampaignLifecycleObserver`, `AntiGamingRateFilter`, `IContributionState`, `ContributionOrchestrator`, `NotificationService` | `CampaignRepository`, `ContributionRepository`, `NotificationRepository`, `EscrowRepository` → PG (`campaigns`, `campaign_settlement_ledger`, `contributions`, `notifications`) |
| **8. Comunidad & Discovery** | `CU13`, `CU22` | `control_GestionarComunidadRAG`, `control_ExplorarCatalogoGlobal` *(+ Overlay `GET /api/rags/dashboard` y rankings en `RagNodeController`)* | `RagVisibilityAccessProxy`, `ToggleStar/ForkLike/ScriptVote/DiscussionVoteCommand`, `Script/NotebookArtifactStrategy`, `SafeSearchFilterBuilder`, `CatalogReadCacheProxy` (`Singleflight` + `_invalidationEpoch` + L1 `10s`), `ICatalogQueryStrategy` | `RagNodeRepository` (`RAG_DASHBOARD_PUBLIC_CONFIG_FIELDS`), `StarRepository`, `CommunityRepository`, `DiscoverRepository` → PG (`rag_stars`, `fork_likes`, `discussions`, `discussion_comments`, `rag_scripts`, `script_votes`, RPCs `get_top_*`), Supabase Storage, Redis |
| **9. Identidad, GDPR & API Keys** | `CU10`, `CU21` | `control_GestionarApiKeysConsumo`, `control_GestionarPerfilYPrivacidadGDPR` | `authorize`, `verifyOwnership` (`requireCreator`), `RagAccessGuard`, `KeyQuotaGuard`, `DistributedApiKeyCacheProxy`, `ApiKeyFactory`, `AvatarService` (`MagicBytesGuard`), `DeleteAccountGdprCommand`, `AuditedPrivacyOperationDecorator` | `UserRepository`, `ApiKeyRepository` → PG (`users`, `consumer_api_keys`, `audit_logs`), Redis, Supabase Auth, Supabase Storage |
| **10. Billetera & Pagos** | `CU20` | `control_RecargarSaldoPayPal` | `WalletService` *(única ubicación)*, `EscrowService`, `PayPalGatewayStrategy`, `AuditedPaymentGatewayDecorator`, `PayPalPaymentProcessor`, `IPaymentOrderState` | `TransactionRepository`, `EscrowRepository`, `PayPalRepository` → PG (`paypal_payments`, `transactions` append-only, `escrow_holds`, `financial_events_outbox`), PayPal API |
| **11. Analítica, Auditoría & Admin** | `CU17`, `CU18`, `CU19` | `control_AuditarFinanzasYTesoreria` | `AdminAuthProxy` (RBAC + MFA live, sin micro-caché JWT), `AuditLoggingDecorator` (`BoundedLruMap` dedup GET `300s`), `AuditLogService`, `FinancialEventBus`, `FinancialOutboxWorker`, 5 `IMetricAggregationStrategy`, `CostEtlEngine` | `AnalyticsRepository` (`get_admin_dashboard_snapshot` + Redis `60s`), `TreasuryRepository`, `ExpenseRepository`, `AssetRepository`, `KpiProjectionRepository`, `AuditLogRepository` → PG (`admin_roles`, `audit_logs`, `company_treasury*`, `manual_expenses`, `company_assets`, `operational_costs`, `kpi_monthly_projections`) |
| **Contexto Transversal RAG** | `CU01`, `CU02`, `CU04`, `CU05`, `CU06`, `CU08`, `CU11`, `CU12`, `CU14` | `services/rag/` *(Fachada + Factory Method transversal)* | `RagExecutionContext` (`load` / `fromLoaded`), `EmbeddingConfigResolver` (`resolveEmbeddingSpec`), `Neo4jTenantRouter`, `config/modelRegistry` | `RagNodeRepository`, `RagConfigRepository` → PG (`rag_nodes`, `rag_configs`), Neo4j / Pinecone |
| **Infraestructura Asíncrona** | Transversal | `backend/workers/` + `backend/cron/` | `JobQueueService` (15 handlers), `RagSyncOutboxWorker`, `FinancialOutboxWorker`, `EscrowReconciliationService`, `CampaignReconciliationService`, `ContinuousLearningCron`, `CostEtlRunner`, purgadores TTL | PG (`job_queue`, `rag_sync_outbox`, `financial_events_outbox`), Neo4j, Pinecone |

---

## 5. Estructura de Directorios del Backend

Para mantener el monolito modular limpio sin romper rutas ni imports durante la migración progresiva (*Expand-and-Contract*):

```text
prototipo/backend/
├── index.js                      # Boot Express 5 + workers (JobQueue, RagSyncOutbox, FinancialOutbox) + crons + aviso REDIS_URL
├── routes/                       # Enrutado fino (+ notification.routes.js; solo path + Auth/Ownership/AdminAuthProxy → control_*)
├── middleware/                   # authorize, requireCreator (verifyOwnership), adminAuthMiddleware (delega en AdminAuthProxy), openRagKeyAuth, mcpRagAuth, rateLimiter
├── controls/                     # 20 Controladores BCE de Fabricación Pura (control_*.js)
├── proxies/                      # 8 Proxies: AdminAuthProxy, SsrfProtectionProxy, ReadOnlyCypherProxy, McpVisibilityProxy,
│                                 # RagVisibilityAccessProxy, GatewayProtectionProxy, DistributedApiKeyCacheProxy, CatalogReadCacheProxy
├── services/                     # Servicios de dominio, Strategies, Commands, States, Builders y Observers por subdominio (incl. rag/RagExecutionContext, EmbeddingConfigResolver, Neo4jTenantRouter, llm/edgeOnnxEngine)
├── config/                       # modelRegistry.json + modelRegistry.js (catálogo sincronizado vía scripts/sync-model-registry.mjs)
├── workers/                      # RagSyncOutboxWorker.js, FinancialOutboxWorker.js, handlers/ (+ JobQueueService.js)
├── repositories/                 # BaseRepository (sin SELECT *) + 30 repositorios tipados por dominio (31 módulos, incl. AnalyticsRepository, MaintenanceRepository, QueueAdminRepository)
├── lib/                          # redisCache.js, inferenceContextCache.js (RAM-only), boundedLruMap.js, errors.js (AppError), authHelpers.js (micro-caché JWT <=30s excl. AdminAuthProxy), crypto.js, securityHelpers.js, interfaces/
└── cron/                         # Reconciliadores, aprendizaje continuo, CostEtlRunner y purgadores de retención
```

---

## 6. Checklist de Invariantes Verificados en Producción (Fases 0–7)

1. **Sin roles UI ni contraseña compartida en el backend:** Cero referencias a `X-Active-Role`, `x-admin-password` ni `authorize(['Tecnico'|'Consumidor'|'Contribuidor'])`; `/admin` exige JWT + `admin_roles` + **MFA TOTP (AAL2)**.
2. **Sin escrituras duales síncronas PG + Neo4j/Pinecone:** Toda ingesta (`CU02`) pasa por `rag_sync_outbox` + `RagSyncOutboxWorker`.
3. **Sin truncamiento silencioso PostgREST:** Toda agregación (`CU15`, `CU16`, `CU17/18`, `CU22`) y todo listado (`CU07`, `CU13`, `CU22`) usa RPC SQL (`GROUP BY`) o paginación real (`.range()`).
4. **Idempotencia e inmutabilidad financiera:** `X-Idempotency-Key` en `CU04`, `CU06`, `CU08`, `CU11`, `CU20`; `public.transactions` protegida por trigger *append-only* (`trg_transactions_append_only`) y `0` `.rpc(...).catch()`.
5. **Auditoría real y sin secretos en claro:** Todo evento sensible (Admin, PayPal, API Keys, GDPR, MCP Publish) registra en `AuditLogService` → `audit_logs`; cero secretos en texto plano en BD (columnas secretas `tools.headers` y `consumer_api_keys.api_key` eliminadas físicamente con `DROP COLUMN`; se usan `headers_enc` y `api_key_hash`).
6. **Complejidad operativa de Upstash Redis controlada:** `lib/redisCache.js` encapsula todo acceso a Redis con degradación automática a memoria en dev/single-instance, política `Eviction` recomendada en Upstash y monitoreo documentado en `[D_Despliegue_Global](D_Despliegue_Global.md)`. **CERO escrituras Redis de `*_enc`** (`inferenceContextCache.js` solo RAM) y micro-caché JWT `<= 30s` solo RAM (excluyendo estrictamente a `AdminAuthProxy`).
7. **Guardrails de arquitectura, SEO y sanitización (Fase 4 Final `D17`–`D22`):** `98` suites Jest (`1,007` tests, ratchets `R7`–`R12` en `architectureGuardrails.test.js` y `phase16.scalabilityAndGuardrails.test.js`), `16` suites Vitest (`104` tests), SSR/SEO (`serverApi.ts`, `/r/[slug]`, `app/robots.ts`, `app/sitemap.ts`), `scripts/sync-docs.mjs --check-sanitized` en CI, `scripts/export-public.sh` (`re:/.../` + `"supabase/schema"`), `supabase/migrations_legacy/` (`79`), `supabase/rollbacks/` (`14`) y `supabase/schema/baseline.sql`.
