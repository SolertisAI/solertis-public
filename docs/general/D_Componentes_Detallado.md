relacionado con
- [D_Componentes_Global](D_Componentes_Global.md)
- [D_Despliegue_Global](D_Despliegue_Global.md)
- [D_Entidad_Relacion](D_entidad_Relacion/D_Entidad_Relacion.md)
- [D_CU](D_CU.md)
- [D_Clases_general](D_Clases_general.md)
- [Deudas_Tecnicas](Deudas_Tecnicas.md)
- [Estado_Proyecto](Estado_Proyecto.md)

# Diagrama Detallado de Componentes y Comunicación Asíncrona (Nivel 3) — Solertis

> **Contenido:** [1. Diagrama Detallado (Nivel 3)](#1-diagrama-detallado-de-componentes-interfaces-provistas-y-requeridas) · [2. Catálogo de Interfaces](#2-catálogo-de-interfaces-provistas-y-requeridas-en-el-código-fuente) · [3. Arquitectura Asíncrona (15 Handlers)](#3-arquitectura-asíncrona-job-queue-de-15-handlers-transactional-outbox-workers-y-crons) · [4. Aprendizaje Continuo](#4-flujo-detallado-del-módulo-de-aprendizaje-continuo-cu06--puentes-con-cu15-y-cu16) · [4.5. Monitoreo Autónomo ($0)](#45-subsistema-de-monitoreo-autónomo-y-autoprotección-0--systemhealthgovernor) · [5. Enlaces](#5-enlaces-relacionados)

Este documento expone el **Nivel 3 de Detalle Arquitectónico** de **Solertis**, verificado 1 a 1 contra el código real desplegado en producción (`prototipo/backend/` y `prototipo/frontend/`):
- **Capa Frontend (Next.js 16 en Vercel)**: `workspaceMode` desacoplado de autorización, streaming SSE multi-turno (`ragService.chatStream` + `useChat.ts` con `consumerApiKey` solo en memoria React), **Edge AI endurecido (Fase 3)**: `edgeAiEmbedder.ts` (`releaseEdgeWorker()`, auto-liberación `60s` idle liberando `150–300 MB` WASM, timeout `60s` y sin fallback silencioso al hilo principal con Worker activo) y `massiveIngestionClientStrategy.ts` (streaming `getReader()` tope `15 MB`, `MAX_ZIP_ENTRIES = 200`, presupuesto acumulado `15 MB` ignorando `uncompSize` falsificado y validación de headers/slices), cero secretos en Web Storage (`CreateRagContext.tsx` `stripSecretsFromCreateForm`, `AuthContext.tsx` `purgeClientStorageOnSignOut`), carga perezosa reactiva de `modelRegistry` (`useRegistry`), tráfico cero de visitantes anónimos en landing (`AuthContext`, `page.tsx`), límites de error y 404 diferenciados (`error.tsx` / `global-error.tsx` / `not-found.tsx` con distinción `statusCode` 404 vs 5xx/red), autenticación administrativa con **MFA TOTP AAL2** (`AdminAuthGate`), notificaciones in-app (`useNotifications.ts`) y cliente HTTP con `X-Idempotency-Key`.
- **Capa Gateway & 8 Proxies (`backend/proxies/*.js`)**: `AdminAuthProxy` (**estricto `jwtPayload?.aal === 'aal2'`**), `GatewayProtectionProxy`, `McpVisibilityProxy`, `RagVisibilityAccessProxy`, `ReadOnlyCypherProxy`, `SsrfProtectionProxy`, `DistributedApiKeyCacheProxy` y `CatalogReadCacheProxy`.
- **Capa de 20 Controladores BCE de Fabricación Pura (`backend/controls/control_*.js`)**: Facades por caso de uso (`CU01` a `CU24`, con `CU17–19` unificados y `CU23–24` autónomos).
- **Capa de Servicios GoF (`backend/services/**`), Entidades con `+new(data)` (`backend/domain/`) y 31 Módulos de Repositorio (`backend/repositories/`, incl. `MaintenanceRepository`, `QueueAdminRepository` y `AnalyticsRepository`)**.
- **Contratos Hexagonales (`backend/lib/interfaces/`), Utilidades Acotadas (`backend/lib/boundedLruMap.js`) y Capa de Persistencia Híbrida + Upstash Redis (`lib/redisCache.js`)**.
- **Arquitectura Asíncrona**: `JobQueueService` (**15 handlers**, heartbeat `90s` + fencing `INSTANCE_ID` + `reconcile_expired_job_locks_atomic`), **`RagSyncOutboxWorker`** (`rag_sync_outbox`), **`FinancialOutboxWorker`** (`financial_events_outbox`) y **Crons/Reconciliadores** (incl. `EscrowReconciliationService` con reconciliación MCP 2 fases vía `McpNodeRepository`, `storageRetentionCron` cada **6h** + arranque a **3m** y `analyticsAggregator` vía `MaintenanceRepository`, más `gracefulShutdown` con `drain()` estricto).

---

## 1. Diagrama Detallado de Componentes (Interfaces Provistas y Requeridas)

En este nivel se modelan las **Interfaces Provistas** (`«I...»`) y las **Interfaces Requeridas** que representan los contratos reales del código fuente:
- Contratos hexagonales en `backend/lib/interfaces/` (`IVectorStore`, `IGraphRepository`, `IRelationalDatabaseClient`, `ILlmService`, **`IDocumentFormatStrategy`**, **`IConceptExtractionStrategy`**, **`IMassiveCurationStrategy`**).
- Contratos de Proxies, Estrategias, Comandos, Estados y Observadores GoF en `backend/proxies/` y `backend/services/**`.
- Contrato de caché y estado distribuido `«IRedisCache»` en `backend/lib/redisCache.js` (Upstash Redis TLS con fallback en memoria).
- Contratos de entidades BCE (`DomainEntities.js`, `CommunityEntities.js`) y `BaseRepository.js` (proyecciones tipadas sin `SELECT *`).

```mermaid
graph TD
    %% Hosting e Infraestructura PaaS
    subgraph PaaS_Layer ["Infraestructura Cloud & Hosting «PaaS»"]
        VercelEdge["«PaaS CDN» Vercel Edge Cloud<br/>(Next.js 16 SSR/ISR)"]
        RenderNode["«PaaS Compute» Render.com<br/>(Node.js 22 LTS - Express 5 - Oregon)"]
        RenderNeo4j["«PaaS Private Docker» Render.com<br/>(Neo4j 5 Community - 2GB RAM - /data 10GB)"]
    end

    %% Capa UI (Vercel)
    subgraph UI_Layer ["«boundary / UI» Next.js 16 (en Vercel Edge)"]
        WebPages["WebUI & Vistas<br/>(workspaceMode, useChat SSE multi-turno / consumerApiKey en RAM,<br/>CreateRagContext stripSecrets, AuthContext/page.tsx cero tráfico anónimo,<br/>useRegistry lazy modelRegistry, error/global-error/not-found 404 vs 5xx,<br/>Cost Badges MCP, useNotifications 30s, i18n es/en/pt/zh)"]
        AdminPages["AdminUI (/admin)<br/>(AdminAuthGate MFA TOTP AAL2,<br/>AdminRoleBadge RBAC, expected_version 409)"]
        DataLayer["Capa Cliente de Datos (14 services/*.ts)<br/>(apiClient.ts: Cookie HttpOnly credentials:include + X-Idempotency-Key)"]
        EdgeEngine["«Edge AI & PDF» Client Engine<br/>(edgeAiEmbedder.ts: @huggingface/transformers + SHA-256,<br/>pdfTextExtractor.ts: pdfjs-dist Web Worker)"]
    end

    %% Capa API Gateway y Middlewares (Render)
    subgraph Gateway_Layer ["«boundary / control» API Gateway Express 5 (18 Routers)"]
        HttpEntry["«Router HTTP» backend/index.js<br/>(helmet, CORS allowlist, pino-http ignora /health y /,<br/>express.json 5mb en 5 rutas POST / 1mb global, gracefulShutdown)"]
        MW["Middlewares Transversales<br/>(authorize req.user sellado sin spread + 500 genérico,<br/>req.user?.id || req.user?.sub, verifyOwnership/requireCreator,<br/>createAdminDepositLimiter 10/15m, ragTenantProtection rag_id+IP,<br/>openRagKeyAuth, mcpRagAuth)"]
        GatewayV1["«Gateway IA» /v1<br/>(V1ProxyController - OpenAI-Compatible)"]
        GatewayMCP["«MCP Streamable» /mcp/rags/:ragId<br/>(McpRagController - SSE + JSON-RPC 2.0)"]
    end

    %% Capa de 8 Proxies GoF
    subgraph Proxies_Layer ["Capa de Proxies GoF (backend/proxies/*.js)"]
        P_Admin["AdminAuthProxy<br/>(JWT + admin_roles RBAC + MFA AAL2)"]
        P_Gw["GatewayProtectionProxy<br/>(Rate Limit RPM + Escrow Hold /v1)"]
        P_Vis["McpVisibilityProxy &<br/>RagVisibilityAccessProxy (Anti-IDOR)"]
        P_Sec["SsrfProtectionProxy (Circuit Breaker) &<br/>ReadOnlyCypherProxy (Anti-Mutación)"]
        P_Cache["DistributedApiKeyCacheProxy &<br/>CatalogReadCacheProxy (Redis TTL)"]
    end

    %% Capa de 20 Controladores BCE (Fabricación Pura)
    subgraph Control_Layer ["Controladores BCE de Fabricación Pura (20 controls/control_*.js)"]
        Ctrl_RAG["Controles RAG & Ingesta<br/>(CU01 CrearNodo, CU02 IngestarFuentes,<br/>CU03 ConfigurarCapacidades)"]
        Ctrl_Infer["Controles Inferencia & MCP<br/>(CU08 ChatRAG, CU11 GatewayOpenAI,<br/>CU12 ServidorMCP, CU07 PublicarMCP,<br/>CU09 InvocarMCP, CU15 VotarMCP)"]
        Ctrl_Learn["Controles Calidad & Aprendizaje<br/>(CU05 EvaluarRagasPodar, CU06 Aprendizaje,<br/>CU16 FeedbackYDocs)"]
        Ctrl_Comm["Controles Campañas, RLHF & Comunidad<br/>(CU04 CampanaEscrow, CU14 ContribuirRLHF,<br/>CU13 ComunidadRAG, CU22 CatalogoGlobal)"]
        Ctrl_Gov["Controles Identidad, Pagos & Finanzas<br/>(CU10 ApiKeys, CU20 PayPal, CU21 PerfilGDPR,<br/>CU17/18/19 AuditarFinanzasYTesoreria)"]
    end

    %% Capa de Servicios GoF y Workers
    subgraph Services_Layer ["Servicios de Dominio GoF & Workers Asíncronos (83 módulos)"]
        Svc_RagCtx["Contexto Transversal RAG (services/rag/)<br/>RagExecutionContext (load / fromLoaded)<br/>EmbeddingConfigResolver (resolveEmbeddingSpec)<br/>Neo4jTenantRouter + config/modelRegistry<br/>(CU01/02/04/05/06/08/11/12/14)"]
        Svc_RagIngest["RagNodeBuilder + Neo4jTenantRouter + MandatoryRagScopeWrapper<br/>CommunityQuotaAndHardCapGuard (85% Waitlist)<br/>UnifiedIngestionPipeline + MultiFormatStrategyRegistry<br/>HybridConceptExtractionStrategy + SmartMassiveCurationStrategy"]
        Svc_InferMcp["ReActInferenceTemplate + RetrievalStrategies<br/>ChatStreamSubject (SSEStreamObserver)<br/>AbstractMcpInvocationPipeline + BillingStrategies<br/>McpProtocolAdapter + McpVoteService"]
        Svc_Quality["StandardRagasEvaluator + MetricStrategies<br/>PruningSuggestionObserver (enqueueJob → prune-after-eval)<br/>GraphPruningService + PruneGraphCommand (total_dato_nodes)<br/>ObservationRecorder + UtilityLedgerService<br/>DecisionCommandInvoker + PendingItemStates<br/>CaptureFunnelService + ExpansionRewards"]
        Svc_CampComm["CampaignStates + DeltaQSettlementStrategy<br/>ContributionOrchestrator + FilterChain<br/>CommunityVoteCommands + ArtifactStrategies<br/>SafeSearchFilterBuilder + CatalogStrategies"]
        Svc_GovFin["ApiKeyFactory + AvatarService (MagicBytes)<br/>KeyVaultService (Vault KMS) + KeyRotationWorker<br/>DeleteAccountGdprCommand + PrivacyDecorator<br/>PayPalPaymentProcessor + PayPalOrderStates<br/>AnalyticsContext (5 Strategies) + CostEtlEngine<br/>WalletService + AuditLogService"]
        Async_Workers["Workers Asíncronos, Crons, EventBus & Watchdog ($0)<br/>JobQueueService (15 handlers, pause/resume, drain)<br/>RagSyncOutboxWorker + FinancialOutboxWorker (drain)<br/>storageRetentionCron (6h / +3m · 5×500 · 200ms)<br/>analyticsAggregator (DRY_RUN dinámico → MaintenanceRepository)<br/>SystemHealthGovernor (State) + SystemMetricsCollector + AlertDispatcher (Observer)"]
    end

    %% Capa de Entidades y Repositorios
    subgraph Domain_Repo_Layer ["Capa de Entidades BCE (+new) & Repositorios (30 módulos)"]
        DomainEnt["Entidades de Dominio (+new)<br/>(domain/DomainEntities.js [45 clases],<br/>CommunityEntities.js, Benchmark.js, PayPalPaymentEntity)"]
        BaseRepo["BaseRepository (Proyecciones explícitas sin SELECT *)<br/>+ 30 Repositorios Concretos (RagNode, RagConfig + reference_model_id,<br/>AnalyticsRepository [get_admin_dashboard_snapshot],<br/>MaintenanceRepository [purgeExpiredOperationalData + refreshMaterializedView 2 MVs],<br/>QueueAdminRepository [allowlist 3 colas + redacción recursiva de secretos],<br/>GraphPruning [total_dato_nodes:backup_snapshot->total_dato_nodes],<br/>Signal [RPC atomic_upsert_utility_signals], Tool, Skill, McpNode,<br/>McpTool, McpVote, ApiKey, Escrow, Campaign, Evaluation, UtilityLedger,<br/>UtilityDecision, PendingItem, Observation, DocFeedback, Notification,<br/>Treasury, Expense, Asset, Transaction, User)"]
    end

    %% Persistencia y Caché
    subgraph DB_Layer ["Capa de Persistencia & Caché Distribuida «boundary»"]
        SupabaseDB[("Supabase PostgreSQL 17.6 + Vault KMS<br/>(65 tablas reales + 2 matviews activas + kpi_monthly_projections,<br/>100% RLS, 58 RPCs invocables + 4 triggers, Outbox, Waitlist)")]
        RedisDB[("Upstash Redis (TLS us-west-2)<br/>(Route Registry, Query Cache, Rate Limit rag_id+IP)")]
        SupabaseStorage[("Supabase Storage<br/>(Buckets avatares & notebooks .ipynb)")]
        Neo4jDB[("Neo4j Multi-Tenant (aura_personal + render_community + BYODB)<br/>(:Fuente/:Dato:Dato_<dim>/:Concepto:Concepto_<dim>)")]
        PineconeDB[("Pinecone Cloud<br/>(Vector Store, namespace=ragId)")]
    end

    %% Sistemas Externos
    subgraph External_Systems ["Servicios Externos «boundary»"]
        SupabaseAuthClient["Supabase Auth<br/>(GoTrue JWT + MFA TOTP AAL2 + Admin API)"]
        PayPalGateway["PayPal REST API v2<br/>(Orders & Webhook Signature)"]
        ExternalLLMs["APIs LLM<br/>(OpenAI / Gemini / Claude / DeepSeek)"]
        RemoteMCP["Servidores MCP Remotos<br/>(JSON-RPC 2.0)"]
        ExternalSQL[("BD SQL Externa del Cliente<br/>(PostgreSQL Experimental)")]
        BillingAPIs["APIs Facturación Cloud<br/>(Supabase / Neo4j / Render / CSV)"]
        AlertChannels["Canales de Alerta ($0)<br/>(Telegram Bot API / Discord-Slack Webhook<br/>+ GitHub Actions uptime-watchdog.yml)"]
        MicrosoftClarity["Microsoft Clarity"]
    end

    %% ==========================================
    %% INTERFACES PROVISTAS Y REQUERIDAS
    %% ==========================================

    VercelEdge ===|"«sirve SSR/SPA»"| WebPages
    VercelEdge ===|"«sirve SSR/SPA»"| AdminPages
    RenderNode ===|"«ejecuta Node 22»"| HttpEntry
    RenderNeo4j ===|"«Private Bolt :7687»"| Neo4jDB

    WebPages --> DataLayer
    AdminPages --> DataLayer
    WebPages -. "«IEdgeEmbedder»" .-> EdgeEngine
    MicrosoftClarity -- "Provee" --- I_Clarity(("«IClaritySdk»"))
    I_Clarity -- "Requerida por" ---> WebPages

    HttpEntry -- "Provee" --- I_REST(("«IHttpRestApi»<br/>/api/*, /v1, /mcp/rags"))
    I_REST -- "Requerida por" ---> DataLayer

    HttpEntry --> MW
    HttpEntry --> GatewayV1
    HttpEntry --> GatewayMCP

    %% Middlewares y Proxies
    MW --> P_Admin
    MW --> P_Vis
    MW --> P_Cache
    GatewayV1 --> P_Gw
    GatewayMCP --> Ctrl_Infer

    P_Admin -- "Provee «IAdminAuthGuard»" --> Ctrl_Gov
    P_Gw -- "Provee «IGatewayHandler»" --> Ctrl_Infer
    P_Vis -- "Provee «IVisibilityAccess»" --> Ctrl_Infer
    P_Vis --> Ctrl_Comm
    P_Cache -- "Provee «IApiKeyStore / ICatalogCache»" --> Ctrl_Gov
    P_Cache --> Ctrl_Comm

    MW --> Ctrl_RAG
    MW --> Ctrl_Infer
    MW --> Ctrl_Learn
    MW --> Ctrl_Comm
    MW --> Ctrl_Gov

    %% Controles a Servicios GoF
    Ctrl_RAG --> Svc_RagIngest
    Ctrl_Infer --> Svc_InferMcp
    Ctrl_Learn --> Svc_Quality
    Ctrl_Comm --> Svc_CampComm
    Ctrl_Gov --> Svc_GovFin

    %% Servicios a Proxies de Seguridad Saliente
    Svc_RagIngest --> P_Sec
    Svc_InferMcp --> P_Sec

    %% Contratos Hexagonales y de Persistencia
    Ctrl_RAG --> DomainEnt
    Ctrl_Infer --> DomainEnt
    Ctrl_Learn --> DomainEnt
    Ctrl_Comm --> DomainEnt
    Ctrl_Gov --> DomainEnt
    Svc_RagIngest --> DomainEnt
    Svc_InferMcp --> DomainEnt
    Svc_Quality --> DomainEnt
    Svc_CampComm --> DomainEnt
    Svc_GovFin --> DomainEnt

    DomainEnt --> BaseRepo
    SupabaseDB -- "Provee" --- I_Postgrest(("«IPostgrestClient + 58 RPCs»"))
    I_Postgrest -- "Requerida por" ---> BaseRepo
    I_Postgrest -- "Requerida por" ---> Async_Workers

    %% Contratos Transversales de Ejecución RAG y Embeddings (CU01/02/04/05/06/08/11/12/14)
    Svc_RagCtx --> BaseRepo
    Svc_RagCtx -- "Provee" --- I_RagCtx(("«IRagExecutionContext &<br/>IEmbeddingConfigResolver»"))
    I_RagCtx -- "Requerida por" ---> Svc_RagIngest
    I_RagCtx -- "Requerida por" ---> Svc_InferMcp
    I_RagCtx -- "Requerida por" ---> Svc_Quality
    I_RagCtx -- "Requerida por" ---> Svc_CampComm
    I_RagCtx -- "Requerida por" ---> Async_Workers

    %% Interfaces GoF de Ingesta Multi-Formato y Ruteo Multi-Tenant (Fase 9)
    Svc_RagIngest -- "Provee / Consume" --- I_FormatStrat(("«IDocumentFormatStrategy»<br/>JSON STIX / XML USLM / CSV / ZIP"))
    Svc_RagIngest -- "Provee / Consume" --- I_ConceptStrat(("«IConceptExtractionStrategy»<br/>Hybrid Determinístico + LLM"))
    Svc_RagIngest -- "Provee / Consume" --- I_CurationStrat(("«IMassiveCurationStrategy»<br/>Smart Dedup + Budget"))
    Svc_RagIngest -- "Provee" --- I_TenantScope(("«MandatoryRagScopeWrapper»<br/>$ragId Obligatorio + Quota 60MB / 85%"))
    I_TenantScope -- "Requerida por" ---> Neo4jDB
    I_TenantScope -- "Requerida por" ---> Svc_InferMcp

    RedisDB -- "Provee" --- I_Redis(("«IRedisCache»<br/>(lib/redisCache.js)"))
    I_Redis -- "Requerida por" ---> MW
    I_Redis -- "Requerida por" ---> P_Gw
    I_Redis -- "Requerida por" ---> P_Cache
    I_Redis -- "Requerida por" ---> Svc_InferMcp
    I_Redis -- "Requerida por" ---> Svc_Quality

    Neo4jDB -- "Provee" --- I_VectorStore(("«IVectorStore»<br/>(lib/interfaces/IVectorStore.js)"))
    PineconeDB -- "Provee" --- I_VectorStore
    I_VectorStore -- "Requerida por" ---> Svc_InferMcp
    I_VectorStore -- "Requerida por" ---> Async_Workers

    Neo4jDB -- "Provee" --- I_GraphRepo(("«IGraphRepository»<br/>(lib/interfaces/IGraphRepository.js)"))
    I_GraphRepo -- "Requerida por" ---> Svc_Quality
    I_GraphRepo -- "Requerida por" ---> P_Sec
    I_GraphRepo -- "Requerida por" ---> Async_Workers

    ExternalSQL -- "Provee" --- I_RelDB(("«IRelationalDatabaseClient»<br/>(lib/interfaces/IRelationalDatabaseClient.js)"))
    I_RelDB -- "Requerida por" ---> Svc_RagIngest

    ExternalLLMs -- "Provee" --- I_LLM(("«ILlmService»<br/>(lib/interfaces/ILlmService.js)"))
    I_LLM -- "Requerida por" ---> Svc_InferMcp
    I_LLM -- "Requerida por" ---> Svc_Quality
    I_LLM -- "Requerida por" ---> Svc_RagIngest

    RemoteMCP -- "Provee" --- I_MCP(("«IJsonRpc2»"))
    I_MCP -- "Requerida por" ---> P_Sec

    PayPalGateway -- "Provee" --- I_PayPal(("«IPaymentGateway»<br/>(PayPal REST v2)"))
    I_PayPal -- "Requerida por" ---> Svc_GovFin

    SupabaseAuthClient -- "Provee" --- I_Auth(("«IGoTrueAuth + MFA AAL2»"))
    I_Auth -- "Requerida por" ---> MW
    I_Auth -- "Requerida por" ---> P_Admin
    I_Auth -- "Requerida por" ---> Svc_GovFin

    SupabaseStorage -- "Provee" --- I_Storage(("«IS3Storage»"))
    I_Storage -- "Requerida por" ---> Svc_CampComm
    I_Storage -- "Requerida por" ---> Svc_GovFin

    BillingAPIs -- "Provee" --- I_Billing(("«ICostEtlAdapter»"))
    I_Billing -- "Requerida por" ---> Svc_GovFin

    %% Estilos
    classDef paas fill:#312e81,stroke:#6366f1,stroke-width:2px,color:#fff;
    classDef ui fill:#15803d,stroke:#22c55e,stroke-width:2px,color:#fff;
    classDef gw fill:#be123c,stroke:#fb7185,stroke-width:2px,color:#fff;
    classDef proxy fill:#581c87,stroke:#a855f7,stroke-width:2px,color:#fff;
    classDef ctrl fill:#7e22ce,stroke:#c084fc,stroke-width:2px,color:#fff;
    classDef svc fill:#1e40af,stroke:#60a5fa,stroke-width:2px,color:#fff;
    classDef async fill:#b45309,stroke:#f59e0b,stroke-width:2px,color:#fff;
    classDef repo fill:#0e7490,stroke:#22d3ee,stroke-width:2px,color:#fff;
    classDef iface fill:#ffffff,stroke:#333333,stroke-width:2px,color:#000000;
    classDef db fill:#374151,stroke:#9ca3af,stroke-width:2px,color:#fff;
    classDef ext fill:#450a0a,stroke:#ef4444,stroke-width:2px,color:#fff;

    class VercelEdge,RenderNode paas;
    class WebPages,AdminPages,DataLayer,EdgeEngine ui;
    class HttpEntry,MW,GatewayV1,GatewayMCP gw;
    class P_Admin,P_Gw,P_Vis,P_Sec,P_Cache proxy;
    class Ctrl_RAG,Ctrl_Infer,Ctrl_Learn,Ctrl_Comm,Ctrl_Gov ctrl;
    class Svc_RagCtx,Svc_RagIngest,Svc_InferMcp,Svc_Quality,Svc_CampComm,Svc_GovFin svc;
    class Async_Workers async;
    class DomainEnt,BaseRepo repo;
    class I_Clarity,I_REST,I_Postgrest,I_RagCtx,I_Redis,I_VectorStore,I_GraphRepo,I_RelDB,I_LLM,I_MCP,I_PayPal,I_Auth,I_Storage,I_Billing iface;
    class SupabaseDB,RedisDB,SupabaseStorage,Neo4jDB,PineconeDB db;
    class SupabaseAuthClient,PayPalGateway,ExternalLLMs,RemoteMCP,ExternalSQL,BillingAPIs,MicrosoftClarity ext;
```

---

## 2. Catálogo de Interfaces Provistas y Requeridas en el Código Fuente

### 2.1 Contratos Hexagonales (`backend/lib/interfaces/` y `backend/lib/redisCache.js`)

| Contrato | Archivo Físico | Métodos del Contrato | Implementaciones / Adaptadores Reales |
| :--- | :--- | :--- | :--- |
| **`«IGraphRepository»`** | `lib/interfaces/IGraphRepository.js` | `verifyConnection`, `bulkInsertKnowledge`, `vectorSearch`, `retrieveContext`, `countDataNodes`, `deleteDataNodes`, `cleanOrphans`, `deleteRagSubgraph`, `runQuery`, `runReadOnlyQuery`, `mergeChunksIdempotent`, `restoreNodesSnapshot` | `services/Neo4jHelper.js`, consumido por `ReadOnlyCypherProxy`, `RagSyncOutboxWorker`, `PruneGraphCommand`, `GraphPruningService` |
| **`«IVectorStore»`** | `lib/interfaces/IVectorStore.js` | `upsertChunks`, `queryVectors`, `deleteBySource`, `deleteByIds`, `healthCheck`, `verifyConnection`, `retrieveContext`, `deleteRagData`, `countData` | `services/VectorStoreFactory.js` (`Neo4jVectorStoreAdapter`, `PineconeVectorStoreAdapter`), `services/vector-stores/PineconeHelper.js` |
| **`«IRelationalDatabaseClient»`** | `lib/interfaces/IRelationalDatabaseClient.js` | `connect()`, `disconnect()`, `getTables()`, `queryRows(tableName, columns, limit)`, `getForeignKeys(tableName)` | `services/PostgreSqlClient.js` (único dialecto SQL experimental soportado; instanciado por `DatabaseConnectorFactory.js` e `IngestionInfrastructureFactory.js`) |
| **`«ILlmService»`** | `lib/interfaces/ILlmService.js` | `deepseekChat`, `deepseekChatStream`, `deepseekChatWithTools`, `deepseekJson`, `googleEmbedding`, `googleEmbeddingBatch`, `geminiChat`, `getEmbedding`, `acquireEdgePipeline`, `releaseEdgePipelines`, `formatEdgeEmbeddingInput`, `safeJsonParse` | `services/LLMHelper.js` (`services/llm/shared.js` [timeouts + `AbortSignal`: `LLM_REQUEST_TIMEOUT_MS=45000`, máx. `1` retry en timeout, `0` en aborto cliente, `LLM_STREAM_IDLE_TIMEOUT_MS=30000`], `services/llm/deepseek.js`, `services/llm/gemini.js`, `services/llm/claude.js`, más `@huggingface/transformers` ONNX `q8` nativo con `session_options`, TTL `120000ms` `dispose()` idempotente y prefijos E5 opt-in) |
| **`«IRedisCache»`** | `lib/redisCache.js` | `get(key)`, `setEx(key, ttlSeconds, val)`, `del(keys)`, `invalidatePrefix(prefix)`, `checkAndSetDedupKey(key, ttlSeconds)`, `incrementWindow(key, windowMs)`, **`incrementDualWindow(ipKey, nodeKey, windowSeconds, maxPerIp)`** | `RedisCache` sobre `ioredis` (Upstash Redis TLS `rediss://`) con **micro-caché L1 en RAM (`10s`, allowlist acotada a `1,000` entradas / `<= 256 KB`, kill-switch `REDIS_L1_TTL_MS=0`, `0` negative caching)**, script Lua dual atómico (`1 RTT`) y fallback automático en memoria local |

### 2.2 Contratos de los 8 Proxies (`backend/proxies/*.js`)

| Proxy | Archivo Físico | Patrón GoF | Métodos Expuestos | Consumidores |
| :--- | :--- | :--- | :--- | :--- |
| **`AdminAuthProxy`** | `proxies/AdminAuthProxy.js` | Protection Proxy (`CU17/18/19`, `D07-RBAC`) | `verifyRbacAndMfa(req, allowedRoles)`, `requireAdminRole(allowedRoles)` | `admin.routes.js`, `wallet.routes.js` (`POST /deposit`: `['SUPER_ADMIN', 'FINANCE']` excluye `AUDITOR` + `createAdminDepositLimiter` `10 req / 15 min`), `adminAuthMiddleware.js` |
| **`CatalogReadCacheProxy`** | `proxies/CatalogReadCacheProxy.js` | Caching Proxy (`CU22`) | `getOrFetchCatalog`, `getOrFetchRagsDashboard`, `getOrFetchTopCompetitions`, `getOrFetchTopTrending`, `getOrFetchModelRegistry`, `invalidateCatalog` *(con **`Singleflight`** + `_invalidationEpoch`)* | `control_ExplorarCatalogoGlobal.js`, `RagNodeController.js` |
| **`DistributedApiKeyCacheProxy`** | `proxies/DistributedApiKeyCacheProxy.js` | Caching Proxy (`CU10`) | `findActiveByHash`, `findByApiKey`, `saveKey`, `revokeKey`, `listSafeByUserAndRag`, `countActiveByUserAndRag`, `invalidateHash` | `control_GestionarApiKeysConsumo.js`, `openRagKeyAuth.js`, `mcpRagAuth.js` |
| **`GatewayProtectionProxy`** | `proxies/GatewayProtectionProxy.js` | Protection Proxy (`CU11`) | `handleListModels`, `handleChatCompletions`, `verifyRateLimit`, `acquireEscrowHold`, `finalizeEscrow` | `V1ProxyController.js` → `control_GatewayOpenAICompatible.js` |
| **`McpVisibilityProxy`** | `proxies/McpVisibilityProxy.js` | Protection Proxy (`CU07/09`) | `assertCanAccess`, `getNodeDetail`, `listPublicNodes`, `searchPublicNodes`, `sanitizeSearchQuery` | `control_PublicarNodoMCP.js`, `AbstractMcpInvocationPipeline.js` |
| **`RagVisibilityAccessProxy`** | `proxies/RagVisibilityAccessProxy.js` | Protection Proxy (`CU13`) | `checkAccess`, `assertCanRead`, `assertCanInteract`, `assertCanDeleteArtifact` | `control_GestionarComunidadRAG.js` |
| **`ReadOnlyCypherProxy`** | `proxies/ReadOnlyCypherProxy.js` | Protection Proxy (`CU12`) | `assertReadOnly`, `executeSafeCypher` | `RunCypherCommand` en `services/mcp/McpRagCommands.js` |
| **`SsrfProtectionProxy`** | `proxies/SsrfProtectionProxy.js` | Protection Proxy + Circuit Breaker (`CU03/07/09/12`, `D02`) | `validateSafeUrl`, `executeSafePost`, `invokeExternalTool`, `getCircuitState`, `resetCircuit` *(DNS pinning nativo `node:http`/`node:https` con `lookup` custom preservando TLS SNI y `Host`, cero `undici`; tope duro `2 MB` `_readBoundedBody` -> `502 MCP_RESPONSE_TOO_LARGE` en los 3 modos)* | `ManageToolCommand`, `McpPublishGuardChain`, `AbstractMcpInvocationPipeline`, `ToolExecutionFacade` |

### 2.3 Contratos Transversales de Ejecución RAG (`backend/services/rag/`)

| Componente | Archivo Físico | Patrón / Rol | Métodos Expuestos | Dependencias | Consumidores |
| :--- | :--- | :--- | :--- | :--- | :--- |
| **`RagExecutionContext`** | `services/rag/RagExecutionContext.js` | Fachada + Factory Method (contexto inmutable multi-tenant) | `load(ragIdOrSlug, deps)` (1 RTT paralelo UUID / 2 pasos slug), `fromLoaded(rag, config, deps)` (0 queries hot-path) | `Neo4jTenantRouter`, `EmbeddingConfigResolver`, `RagNodeRepository`, `RagConfigRepository` | `CU01`, `CU02`, `CU04`, `CU05`, `CU06`, `CU08`, `CU11`, `CU12`, `CU14` (servicios, workers y gateways) |
| **`EmbeddingConfigResolver`** | `services/rag/EmbeddingConfigResolver.js` | Contrato único síncrono de resolución de embeddings | `resolveEmbeddingSpec(config, rag, deps)` → `{ provider, registryProvider, model, apiKey, dimensions, isLocal }` | `config/modelRegistry`, `lib/modelCrypto` | `RagExecutionContext` y flujos de embeddings en `CU01/02/04/05/06/08/11/12/14` |

### 2.4 Controles de Hardening Fase 1 P0 (`D01`, `D02`, `D04`, `D07-RBAC` — 2026-12-30)

| Frente | Componentes Actualizados | Garantía Implementada |
| :--- | :--- | :--- |
| **`D01` Identidad / Anti-IDOR** | `backend/middleware/authorize.js`, `securityHelpers.js`, `RagNodeController`, `McpController`, `RagContributionController`, `control_ConsultarChatRAG`, `control_GestionarApiKeysConsumo` | `req.user` sellado `{ id: user.id, sub: user.id, email: user.email \|\| null, metadata: user.user_metadata \|\| {} }` sin spread de `user_metadata`; error genérico `"Error interno al validar token"` en HTTP 500; precedencia estandarizada `req.user?.id \|\| req.user?.sub`. |
| **`D07-RBAC` Tesorería / Depósito Admin** | `backend/routes/wallet.routes.js`, `AdminAuthProxy` | `POST /api/wallet/deposit` exige `AdminAuthProxy.requireAdminRole(['SUPER_ADMIN', 'FINANCE'])` (excluyendo explícitamente a `AUDITOR`) y `createAdminDepositLimiter()` (`10 req / 15 min` por `u:${req.user?.id \|\| req.ip}`, prefijo `admin-deposit`). |
| **`D02` Blindaje SSRF, BYODB y SQL Externo** | `SsrfValidator.js` (`ipaddr.js@2.2.0`), `SsrfProtectionProxy.js`, `validationService`, `Neo4jTenantRouter`, `Neo4jHelper`, `RagCreationGuardChain`, `RagCrudService`, `SourceManagerService`, `IngestionGuardChain`, `DataSourceRepository`, `queryHelpers.js`, `SqlIngestionService` | **SSRF**: conversión IPv4-mapped IPv6, bloqueo NAT64 `64:ff9b::/96` no-unicast, exigencia `addr.range() === 'unicast'`, `allowVpcInternal` deshabilitado en `production` por getter dinámico, `parseAndValidateSqlConnectionString` / `validateSqlConnectionAsync` (anti-`libpq` `?host=`/`?hostaddr=`/`?options=`, anti-Unix socket, anti-multi-host); DNS pinning nativo `node:http`/`node:https` con `lookup` custom (cero `undici`) y tope duro de respuesta **`2 MB`** (`_readBoundedBody`, `502 MCP_RESPONSE_TOO_LARGE` en los 3 modos). **BYODB 2 capas (Sync+Async)**: `validateByodbNeo4jUriSync` y `validatePineconeHostSync` exigen TLS (`neo4j+s://` / `bolt+s://`) en `production` (rollback temporal `ALLOW_INSECURE_BYODB_BOLT=true`), bloquean credenciales embebidas, IPs privadas y el host comunitario (`solertis-neo4j-community` / `COMMUNITY_NEO4J_URI`); `Neo4jTenantRouter.resolveCredentials()` y `Neo4jHelper.getCachedDriver()` validan síncronamente; `Neo4jHelper.verifyByodbEndpointAsync()` añade DNS real con caché positiva de `60s` (máx. `200` entradas); `RagCreationGuardChain` cierra el bypass legacy (`!form.name`) y `RagCrudService` aplica defensa en profundidad en `createRagAggregate` y `_createRagLegacy`. **SQL Externo**: `SourceManagerService.addSource` valida antes del `INSERT INTO data_sources` (cero filas huérfanas); `IngestionGuardChain` (`SsrfGuard`) usa `validateSqlConnectionAsync`; `DataSourceRepository.findByIdAndRagId` y `findSqlConfigForRagSource` eliminan `SELECT *` proyectando `SQL_SOURCE_CONFIG_INGEST_FIELDS` y verificando pertenencia `(id, rag_id)` en `SqlIngestionService.ingestSource` e `ingestSourceViaOutbox`. |
| **`D04` Cero Secretos en Web Storage** | `CreateRagContext.tsx`, `useChat.ts`, `AuthContext.tsx` | `stripSecretsFromCreateForm` vacía a `""` todas las API keys, contraseñas y `tools[].headers` antes de guardar en `localStorage` y auto-sanea borradores legados; `consumerApiKey` vive solo en memoria React conservando únicamente `{ provider, model }` en `solertis_consumer_*`; `purgeClientStorageOnSignOut` barre `solertis.create_*` y `solertis_consumer_*` en `signOut()` y en `onAuthStateChange` (`SIGNED_OUT` / cambio de usuario). |

### 2.5 Estabilidad Operativa, Retención y Frontend Fase 2 (`D10`, `D11`, `D14`, `D15`, `D16` — 2026-12-30)

| Frente | Componentes Actualizados | Garantía Implementada |
| :--- | :--- | :--- |
| **`D16` Mantenimiento y Retención Anti-500 MB** | `repositories/MaintenanceRepository.js` (`BaseRepository.js`), `crons/storageRetentionCron.js`, `crons/analyticsAggregator.js` | `MaintenanceRepository` centraliza `purgeExpiredOperationalData(batchSize)` (RPC `public.purge_expired_operational_data` acotada por `ctid`, sin tocar tablas financieras) y `refreshMaterializedView(viewName)` con allowlist estricta de las **2 vistas materializadas activas** (`mv_monthly_revenue`, `mv_monthly_kpis_by_type`). `storageRetentionCron` se ejecuta al arranque tras `3m` y luego cada `6h`, acoplado a `SystemHealthGovernor.shouldDeferNonUrgentCrons()`, drenando hasta `5` lotes × `500` filas con pausa de `200 ms`. `analyticsAggregator` evalúa `DRY_RUN === 'true'` de forma dinámica por corrida y delega el refresco en `MaintenanceRepository`. |
| **`D10` / `D14` Apagado Ordenado (`gracefulShutdown`) y Borde HTTP** | `backend/index.js`, `JobQueueService.js`, `RagSyncOutboxWorker.js`, `FinancialOutboxWorker.js`, `ChatStreamSubject.js`, `SSEStreamStrategy.js`, `mcpSessionContext.js` | Secuencia estricta en `SIGTERM`/`SIGINT`: `server.close` + `closeIdleConnections` → parada de timers/crons y cierre de streams SSE/MCP (`ChatStreamSubject.closeAllActiveStreams`, `SSEStreamStrategy.closeAllActiveStreams`, `mcpSessionContext.closeAllLocalSessions`) → **`drain()`** sobre `JobQueueService`, `RagSyncOutboxWorker` y `FinancialOutboxWorker` → recién al finalizar se cierran drivers Neo4j, pipelines ONNX y Redis. Además, `express.json` aplica `5mb` únicamente en las 5 rutas `POST` de carga antes del `1mb` global, y `pino-http` silencia `/health` y `/`. |
| **`D11` Timeouts LLM / SSE y Retiro de `verifyConnection`** | `services/llm/shared.js`, `services/llm/{deepseek,gemini,claude}.js`, `Neo4jHelper.js` | Timeouts con `AbortSignal`: `LLM_REQUEST_TIMEOUT_MS=45000` (máx. `1` retry en timeout, `0` retries en aborto del cliente) y `LLM_STREAM_IDLE_TIMEOUT_MS=30000`; retiro de `verifyConnection` del hot-path de inferencia. |
| **`D15` Frontend: Tráfico Cero Anónimo, Lazy Registry y Error Boundaries** | `frontend/src/hooks/useRegistry.ts` (`modelRegistry`), `AuthContext.tsx`, `app/page.tsx`, `app/error.tsx`, `app/global-error.tsx`, `app/not-found.tsx` | Carga perezosa reactiva de `modelRegistry` vía `useRegistry` (sin fetch innecesario al cargar la app), tráfico cero de visitantes anónimos en landing (`AuthContext` y `page.tsx` omiten fetches autenticados cuando no hay sesión), error boundaries dedicados (`error.tsx`, `global-error.tsx`, `not-found.tsx`) y distinción explícita de `statusCode` (`404` vs `5xx`/errores de red) en manejo de errores. |

### 2.6 Integridad Financiera, Colas/DLQ, CSRF, Validación y Memoria Acotada — Fase 3 (`D05`, `D06`, `D07`, `D08`, `D09`, `D12`, `D13` — 2026-12-30)

| Frente | Componentes Actualizados | Garantía Implementada |
| :--- | :--- | :--- |
| **`csrfOriginGuard` & Sesión `HttpOnly`** | `middleware/csrfOriginGuard.js`, `POST /api/auth/session`, `AdminAuthProxy` | Kill-switch `CSRF_ORIGIN_GUARD_ENABLED=false`; exime `/api/paypal/webhook`, `Bearer`, `X-API-Key` y peticiones sin cookie. `POST /api/auth/session`: `400` sintáctico + `401` `getUser` + `Max-Age` clamped `[60s, 86400s]`. `AdminAuthProxy` exige estrictamente `jwtPayload?.aal === 'aal2'`. |
| **Escapado Cypher, Imágenes y Ruteo Slug** | `CypherGeneratorService`, `Neo4jHelper.runReadOnlyQuery`, `AvatarService`, `Neo4jTenantRouter` | `CypherGeneratorService` ejecuta sobre `Neo4jHelper.runReadOnlyQuery` (retorno `Array`, bloquea `UNION`/`CALL`/`OR` top-level/tautologías, permite `AND (a OR b)` agrupado y aplica filtro post-exec por `rag_id`). `AvatarService` valida estructura binaria PNG/JPEG/WebP (`400 INVALID_IMAGE_STRUCTURE`). `Neo4jTenantRouter` valida el formato del slug antes de interpolarlo en `.or()`. |
| **Integridad PayPal, Escrow & Holds MCP 2 Fases** | `PayPalService`, `PayPalPaymentProcessor`, `EscrowRepository`, `EscrowReconciliationService`, `McpNodeRepository` | `PayPalService` verifica webhooks contra `/v1/notifications/verify-webhook-signature` (rechaza `HS256` en producción); `PayPalPaymentProcessor` es fail-closed en prod y exige moneda `USD` estricta. `EscrowRepository`/`EscrowReconciliationService` fail-closed (fallback permitido solo si `NODE_ENV==='test'` + `42883`/`PGRST202`) y reconcilian holds MCP `pending` expirados (`mcp_usage_log.expires_at`) vía `McpNodeRepository` → `atomic_mcp_refund`. |
| **Colas Resilientes, Poison Pills & Replay DLQ Admin** | `JobQueueService`, `QueueAdminRepository`, `routes/admin.routes.js`, `SystemHealthGovernor` | `JobQueueService` añade heartbeat de **`90s`**, fencing por **`INSTANCE_ID`** y RPC `reconcile_expired_job_locks_atomic`. `claim_outbox_event_atomic` mueve *poison pills* con lock expirado en último intento a `dead_letter` y bloquea `data_sources.status = 'uploading'`. Nuevo repositorio **`QueueAdminRepository`** (30.º módulo, sobre `BaseRepository.js`, allowlist `['job_queue', 'rag_sync_outbox', 'financial_events_outbox']` y redacción recursiva de secretos) exponiendo `GET /api/admin/queues/failed` y `POST /api/admin/queues/:queue/:id/replay` (`SUPER_ADMIN` + `audit_logs`). `SystemHealthGovernor` aplica baseline silencioso e incidente independiente `incidentKey: 'job_queue_failed'`. |
| **Memoria Acotada Backend & Frontend Edge AI** | `backend/lib/boundedLruMap.js`, `openRagKeyAuth`, `mcpRagAuth`, `ajvCache`, `RateLimiter`, `edgeAiEmbedder.ts`, `massiveIngestionClientStrategy.ts` | `boundedLruMap.js` acota `openRagKeyAuth`/`mcpRagAuth` (max `1000`), `ajvCache` (max `250`) y fallback `RateLimiter` (max `5000`, TTL `26h`, sin `setTimeout` por request). En cliente, `edgeAiEmbedder.ts` añade `releaseEdgeWorker()`, auto-liberación tras `60s` idle (`150–300 MB` WASM), timeout `60s` y elimina el fallback silencioso al hilo principal con Worker activo; `massiveIngestionClientStrategy.ts` usa streaming `getReader()` tope `15 MB`, `MAX_ZIP_ENTRIES = 200`, presupuesto acumulado `15 MB` ignorando `uncompSize` falsificado y validación de headers/slices. |

### 2.7 Escalabilidad Final, SEO, Fachadas, Guardrails y Ops — Fase 4 Final (`D17`, `D18`, `D19`, `D20`, `D21`, `D22` — 2026-12-30)

| Frente | Componentes Actualizados | Garantía Implementada |
| :--- | :--- | :--- |
| **Dashboard Admin Snapshot & Audit Deduplication** | `repositories/AnalyticsRepository.js` (31.º repo), `control_AuditarFinanzasYTesoreria`, `AuditLoggingDecorator`, RPC `get_admin_dashboard_snapshot` | `GET /api/admin/dashboard` consolidado de **`35–38` queries → `1` RPC** (`SECURITY DEFINER`, `search_path=public, pg_temp`, `service_role`-only, `deleted_at IS NULL` en `operational_costs`/`manual_expenses`/`company_assets`) + caché Redis `60s` (`admin:dashboard:v1:*`) + `Singleflight` + invalidación inmediata en `updateTreasury`, `createExpense`, `deleteExpense`, `createAsset`, `deleteAsset`, `runCostEtl` e `importCsv`. `AuditLoggingDecorator` usa `BoundedLruMap` por instancia deduplicando GET (`300s` prod); mutaciones siguen síncronas. |
| **Caché de Contexto de Inferencia & Micro-Caché JWT** | `backend/lib/inferenceContextCache.js`, `authHelpers.js`, `authorize.js`, `securityHelpers.js`, `RagConfigService`, `RagCrudService`, `KeyRotationWorker`, `CommunityQuotaAndHardCapGuard` | `inferenceContextCache.js`: RAM local (`BoundedLruMap`, máx. `200`, TTL `30s`) para `(ragConfig, ragNode)` en `/v1` y `/mcp`, **CERO escrituras Redis de `*_enc`**, sin cacheo de `null`. Micro-caché JWT `<= 30s` (`maxSize: 2000`, `exp` numérico futuro, índice `userId -> Set<tokenHash>`, revocación inmediata en `DELETE /api/auth/session` / `DeleteAccountGdprCommand`), **excluye estrictamente a `AdminAuthProxy`** (siempre GoTrue live + AAL2). |
| **Perfil `/api/users/:username/rags` & Higiene** | `RagNodeRepository.findByCreatorId`, `ApiKeyRepository.findByApiKey`, `csrfOriginGuard.js`, `logger.js`, `package.json`/`package-lock.json` | Solo RAGs públicos para anónimos/terceros y privados sanitizados solo para owner (`RAG_DASHBOARD_PUBLIC_CONFIG_FIELDS` + `RagSanitizer`). Eliminado fallback legacy `api_key`, exención `Bearer sk-rag-` alineada con `extractJwtToken`, fallback seguro `pino-pretty`, `sequelize` eliminado, `AGPL-3.0-only`, `package-lock.json` regenerado. |
| **Fachadas, Contratos & Model Registry** | `backend/lib/errors.js`, `backend/middleware/validate.js`, `backend/services/llm/edgeOnnxEngine.js`, `backend/workers/handlers/`, `backend/config/modelRegistry.json`, `scripts/sync-model-registry.mjs` | Subclases `AppError` preservando `InvalidApiKeyError` y `QuotaExceededError`; `validate.js` (`req.body || {}` + Ajv vía `ajvCache`); extracción `edgeOnnxEngine.js` (prefijos E5 verificados `true`: `simWithPassagePrefix ≈ 0.998 > simNoPrefix ≈ 0.995` en `ciberseguridad`) y `workers/handlers/`; sincronización automática hacia `frontend/src/data/modelRegistry.fallback.json`. |
| **Frontend & SEO (`D18`, `D21`, `D22`)** | `lib/serverApi.ts`, `/r/[slug]` (`generateMetadata`), `/docs` y `/early-adopter` layouts, `app/robots.ts`, `app/sitemap.ts`, `components/admin/*`, `eslint.config.mjs`, `ragService.ts` | `serverApi.ts` (`2.5s` timeout, `revalidate: 300`), `public/robots.txt` eliminado (reemplazado por `app/robots.ts` Static y `app/sitemap.ts` Revalidate 5m), `metadataBase` + `--font-*` CSS sin `<link>` duplicado de Google Fonts, `@typescript-eslint/no-unused-vars` + `react-hooks/exhaustive-deps`, interfaces tipadas en `ragService.ts` y accesibilidad (`id`/`name`/`htmlFor`/`aria-label`). |
| **Ops, Migraciones & Docs (`D19`, `D20`)** | `scripts/sync-docs.mjs`, `scripts/export-public.sh`, `supabase/migrations_legacy/` (`79`), `supabase/rollbacks/` (`14`), `supabase/schema/baseline.sql` | `--check-sanitized` en CI; `export-public.sh` con soporte regex `re:/.../` y whitelist `"supabase/schema"` (`0` falsos positivos en `README.md:83`); DDL `public`-only sanitizado; guardrail R11 `/^\d{14}_[a-z0-9_]+\.sql$/` (ratchets R7–R12 en `architectureGuardrails.test.js`). |

---

## 3. Arquitectura Asíncrona (Job Queue de 15 Handlers, Transactional Outbox Workers y Crons)

La infraestructura asíncrona de Solertis en `backend/index.js` combina **3 motores de colas/outbox transaccionales** sobre PostgreSQL con `FOR UPDATE SKIP LOCKED` y **6 procesos periódicos de reconciliación y mantenimiento**:

1. **`JobQueueService` (`services/JobQueueService.js`)**: Cola de trabajos asíncronos sobre `public.job_queue` con claim atómico (`claim_job_atomic`), polling adaptativo (`1s → 15s`), **heartbeat `90s` + fencing `INSTANCE_ID`**, reconciliación atómica vía **`reconcile_expired_job_locks_atomic`**, lock TTL de 5 min, backoff exponencial con jitter (máx. 3 reintentos), soporte de `idempotencyKey` y **15 handlers registrados**.
2. **`RagSyncOutboxWorker` (`workers/RagSyncOutboxWorker.js`)**: Worker relé del patrón **Transactional Outbox** sobre `public.rag_sync_outbox` (polling 3s, RPC `claim_outbox_event_atomic` con dead-letter automático de *poison pills* y guard `data_sources.status = 'uploading'`, máx. 5 intentos con backoff exponencial hasta 1h, cola `dead_letter` y purga de completados a 30 días). Sincroniza chunks deduplicados (`rag_chunk_hashes`) hacia Neo4j (`Neo4jHelper.mergeChunksIdempotent`) y Pinecone (`PineconeHelper.upsertVectors`).
3. **`FinancialEventBus` (`services/FinancialEventBus.js`) + `FinancialOutboxWorker` (`workers/FinancialOutboxWorker.js`)**: Bus de eventos financieros durable sobre `public.financial_events_outbox` (polling 5s, RPC `claim_outbox_event_atomic` con dead-letter de *poison pills*) que proyecta deltas en tiempo real sobre `public.kpi_monthly_projections` mediante la RPC `atomic_apply_kpi_delta`. *(Los 3 motores se inspeccionan y replayean desde `QueueAdminRepository` en `GET /api/admin/queues/failed` y `POST /api/admin/queues/:queue/:id/replay`, exclusivo `SUPER_ADMIN` con `audit_logs`).*

```mermaid
graph TD
    subgraph Producers ["Productores (Controladores BCE / Servicios GoF / Crons)"]
        P1["control_CrearConfigurarNodoRAG &<br/>control_IngestarFuentes → ingest-file"]
        P2["control_IngestarFuentes → ingest-sql-source<br/>SqlIngestionService → consolidate-sql-data"]
        P3["control_EvaluarRagasPodarGrafo → evaluate-ragas<br/>(PruningSuggestionObserver → prune-after-eval + evaluationResultId)"]
        P4["control_ContribuirRLHFExperiencias → ingest-contribution"]
        P5["control_GestionarCampanaEscrow<br/>(ReevaluationJobObserver) → reevaluate-campaign"]
        P6["control_InvocarHerramientaMCP<br/>(McpPayoutJobCommand) → mcp-payout"]
        P7["continuousLearningCron (24h) →<br/>utility-judge, utility-consolidate, utility-autovalidate,<br/>capture-funnel, expansion-reward +<br/>McpUsageVoteRecalcObserver → mcp-vote-recalc"]
        P_OutRAG["UnifiedIngestionPipeline →<br/>RPC atomic_enqueue_ingestion_outbox"]
        P_OutFin["control_AuditarFinanzasYTesoreria (FinancialEventBus) &<br/>RPCs atomic_settle_campaign / atomic_settle_paypal_order"]
    end

    subgraph Outbox_And_Queues ["Tablas Transaccionales en Supabase PostgreSQL"]
        JobTable[("public.job_queue<br/>(15 tipos de jobs)")]
        RagOutboxTable[("public.rag_sync_outbox +<br/>public.rag_chunk_hashes")]
        FinOutboxTable[("public.financial_events_outbox")]
    end

    subgraph Workers ["Workers Node.js (Claim Atómico SKIP LOCKED)"]
        JQWorker["JobQueueService Worker<br/>(claim_job_atomic, poll 1s, retry 3x)"]
        RagWorker["RagSyncOutboxWorker<br/>(claim_outbox_event_atomic, poll 3s, DLQ 5x)"]
        FinWorker["FinancialOutboxWorker<br/>(poll 5s · KPI Deltas)"]
    end

    subgraph Engines ["Motores Destino y Proyecciones"]
        Neo4jEngine[("Neo4j AuraDB<br/>(MERGE idempotente :DatoRAG:Dato)")]
        PineconeEngine[("Pinecone Vector<br/>(upsertVectors / deleteVectors)")]
        RagasEngine["StandardRagasEvaluator &<br/>GraphPruningService"]
        LLMJudge["UtilityJudgeService &<br/>CaptureExtractionService (LLM)"]
        EscrowRPCs["RPCs Financieras Atómicas<br/>(atomic_mcp_payout / atomic_settle_campaign /<br/>atomic_expansion_reward)"]
        KpiTable[("public.kpi_monthly_projections<br/>(RPC atomic_apply_kpi_delta)")]
    end

    P1 --> JobTable
    P2 --> JobTable
    P3 --> JobTable
    P4 --> JobTable
    P5 --> JobTable
    P6 --> JobTable
    P7 --> JobTable
    P_OutRAG --> RagOutboxTable
    P_OutFin --> FinOutboxTable

    JQWorker -- "claim_job_atomic" --> JobTable
    RagWorker -- "claim_outbox_event_atomic" --> RagOutboxTable
    FinWorker -- "claim_outbox_event_atomic" --> FinOutboxTable

    JQWorker -- "ingest-file / sql" --> RagOutboxTable
    JQWorker -- "evaluate-ragas / prune-after-eval" --> RagasEngine
    JQWorker -- "utility-judge / autovalidate / funnel" --> LLMJudge
    JQWorker -- "mcp-payout / expansion-reward / settle" --> EscrowRPCs

    RagWorker -- "upsert_chunks / delete / prune / restore" --> Neo4jEngine
    RagWorker -- "upsert_chunks / delete / prune / restore" --> PineconeEngine
    FinWorker -- "atomic_apply_kpi_delta" --> KpiTable

    classDef prod fill:#0f172a,stroke:#3b82f6,stroke-width:2px,color:#fff;
    classDef queue fill:#064e3b,stroke:#10b981,stroke-width:2px,color:#fff;
    classDef worker fill:#701a75,stroke:#d946ef,stroke-width:2px,color:#fff;
    classDef engine fill:#451a03,stroke:#f59e0b,stroke-width:2px,color:#fff;

    class P1,P2,P3,P4,P5,P6,P7,P_OutRAG,P_OutFin prod;
    class JobTable,RagOutboxTable,FinOutboxTable queue;
    class JQWorker,RagWorker,FinWorker worker;
    class Neo4jEngine,PineconeEngine,RagasEngine,LLMJudge,EscrowRPCs,KpiTable engine;
```

### Inventario de los 15 Handlers de `JobQueueService.js`

| # | Tipo de Job | Productor(es) | Acción que Ejecuta |
| :-: | :--- | :--- | :--- |
| 1 | `ingest-file` | `control_CrearConfigurarNodoRAG`, `SourceManagerService.addSource` (`control_IngestarFuentes`) | Ejecuta `IngestionPipelineService.ingestFile` y actualiza `data_sources.status` y `rag_nodes.status`. |
| 2 | `evaluate-ragas` | `control_EvaluarRagasPodarGrafo.ejecutarEvaluacionRagas` | Delega en `control_EvaluarRagasPodarGrafo.procesarEvaluacionWorker(..., { enqueueJob })` (`StandardRagasEvaluator`, preserva `EPSILON_DELTA_Q = 0.02`, payload slim); `PruningSuggestionObserver` encola `prune-after-eval` con `evaluationResultId`. |
| 3 | `prune-after-eval` | Encadenado por `PruningSuggestionObserver` desde `evaluate-ragas` | Ejecuta `GraphPruningService.pruneUnusedDataNodes` (`dryRun: true`, `evaluationResultId`), persiste `total_dato_nodes` en `backup_snapshot` (leído en `RagCrudService.getRagById` vía proyección escalar `total_dato_nodes:backup_snapshot->total_dato_nodes`) y crea sugerencias en `graph_pruning_commands`. |
| 4 | `ingest-contribution` | `ContributionService.submitContribution` (`control_ContribuirRLHFExperiencias`) | Ingesta la contribución RLHF, reevalúa RAGAS ($\Delta Q$) y despacha a `ContributionOrchestrator.processNewMetrics`. |
| 5 | `reevaluate-campaign` | `ReevaluationJobObserver` desde `control_GestionarCampanaEscrow.reconciliarCampanasExpiradas` | Reevalúa el RAG al expirar la campaña, registra `final_evaluation_id` y liquida vía `CampaignService.settleCampaign`. |
| 6 | `ingest-sql-source` | `control_IngestarFuentes.iniciarIngestaSql` | Ejecuta `SqlIngestionService.ingestSource` (nodos staging `frequency_level = 0`) y encadena `consolidate-sql-data`. |
| 7 | `consolidate-sql-data` | Encadenado por `SqlIngestionService.ingestSource` | Ejecuta `SqlIngestionService.consolidateStagingNodes`, promueve a `frequency_level = 1` (+ `ConceptMergeService`) o purga rechazados. |
| 8 | `mcp-payout` | `McpPayoutJobCommand.enqueue` (`control_InvocarHerramientaMCP`) | Liquida ganancias del creador de la tool MCP vía RPC `atomic_mcp_payout` con idempotencia por `usageLogId`. |
| 9 | `utility-judge` | `continuousLearningCron.run()` | Ejecuta `UtilityJudgeService.runScheduled(ragId)` (muestreo determinista, emite señal `S5` de juez con peso `0.85`). |
| 10 | `utility-consolidate` | `continuousLearningCron.run()` | Ejecuta `accumulateFromObservations` → `syncBenchmarkState` → `recountQuorum` (Wilson) → `consolidateAndPrune` (`utility_decisions`). |
| 11 | `utility-autovalidate` | `continuousLearningCron.run()` | Ejecuta `UtilityLedgerService.autoValidateUntested(ragId)` (fase E2: juzga ítems `untested` con `UtilityJudgeService.judgeItemContent`). |
| 12 | `mcp-vote-recalc` | `McpUsageVoteRecalcObserver.onUsageWindowClosed` (`continuousLearningCron` / `control_VotarNodoMCP`) | Ejecuta `control_VotarNodoMCP.recalcularVotosNodo` → `McpVoteService.recalculateForNode` (señales S9–S11 + histéresis + `upsertVotesBatch`). |
| 13 | `capture-funnel` | `continuousLearningCron.run()` | Ejecuta `CaptureFunnelService.run(ragId)` (filtros F1–F7 + extracción LLM + novedad vectorial F2 + dedup SHA-256 → `pending_knowledge_items`). |
| 14 | `expansion-reward` | `continuousLearningCron.run()` | Ejecuta `ExpansionRewardsService.payConfirmed(ragId)` (verifica validación independiente anti-colusión y paga vía RPC `atomic_expansion_reward`). |
| 15 | `rotate-encryption-keys` | `KeyRotationWorker.js` / CLI / Admin | Ejecuta la rotación paginada de claves DEK sobre las 6 tablas cifradas en `supabase_vault` con verificación round-trip y auditoría `KEY_ROTATION_COMPLETED`. |

---

## 4. Flujo Detallado del Módulo de Aprendizaje Continuo (CU06 + Puentes con CU15 y CU16)

El siguiente diagrama detalla la arquitectura real implementada en `control_GestionarAprendizajeContinuo`, `control_GestionarFeedbackYDocs` y `control_VotarNodoMCP`:

```mermaid
graph TD
    subgraph Entries ["Puntos de Entrada de Inferencia y Feedback"]
        E_Chat["CU08: control_ConsultarChatRAG<br/>(ReActInferenceTemplate)"]
        E_V1["CU11: control_GatewayOpenAICompatible<br/>(SSEStreamStrategy / Abort S8)"]
        E_Mcp["CU12: control_ConsumirRagServidorMCP<br/>(registrarObservacion)"]
        E_Fb["CU16: control_GestionarFeedbackYDocs<br/>(FeedbackGuardChain + RagUtilityFeedbackStrategy)"]
        E_Cron["Cron 24h: continuousLearningCron"]
    end

    subgraph Observation_And_Signals ["Observación Cifrada y Extracción de Señales (Observer Pattern)"]
        ObsRec["ObservationRecorderService<br/>(observation_records AES-256-GCM,<br/>banderas S6 Jaccard, S7 negación, S8 aborto)"]
        SigObs["SignalExtractionObserver<br/>(SignalExtractionService: S1 hit 0.10,<br/>S2 prompt 0.30, S3 overlap 0.60, S4 cita 0.80)<br/>SignalRepository.createBatch → RPC atomic_upsert_utility_signals"]
        LedObs["LedgerAccumulationObserver<br/>(RPC accumulate_ledger_evidence)"]
        FbBridge["UtilityEvidenceBridge («IFeedbackObserver»)<br/>(Señal explícita S5 user_declared 0.85)"]
    end

    subgraph Ledger_And_Decisions ["Utility Ledger y Comandos Reversibles (Command Pattern)"]
        Judge["UtilityJudgeService<br/>(utility-judge S5 0.85 &<br/>utility-autovalidate E2)"]
        Ledger["UtilityLedgerService<br/>(utility_ledger_entries:<br/>syncBenchmarkState + recountQuorum Wilson)"]
        Decisions[("utility_decisions<br/>(status: suggested / executed / undone)")]
        CmdInv["DecisionCommandInvoker («IUtilityCommand»)<br/>ConsolidateDecisionCommand / PruneDecisionCommand<br/>(RPCs atomic_execute_utility_decision &<br/>atomic_undo_utility_decision con state_version)"]
    end

    subgraph Expansion_And_State ["Embudo de Captura, Máquina de Estados y Recompensas (State Pattern)"]
        Funnel["CaptureFunnelService (E1)<br/>(F1–F7 PII filter + CaptureExtractionService +<br/>Novedad Vectorial F2 < 0.9 + Dedup SHA-256)"]
        Pending[("pending_knowledge_items<br/>(status: untested / confirmed / discarded)")]
        PendState["PendingItemStateFactory («IPendingItemState»)<br/>PendingUntestedState → Promoted / Discarded<br/>(RPC atomic_transition_pending_item)"]
        Rewards["ExpansionRewardsService (E3)<br/>(Anti-colusión validated_by != user_id →<br/>RPC atomic_expansion_reward)"]
    end

    subgraph Mcp_Reputation ["Reputación Implícita MCP (CU15 Strategy + Observer)"]
        McpObs["McpUsageVoteRecalcObserver («IMcpUsageObserver»)<br/>(Deduplicación mcp-vote:nodeId:windowKey)"]
        McpVote["control_VotarNodoMCP → McpVoteService<br/>(«IVoteScoringStrategy»: Implicit / Hybrid,<br/>histéresis ≥ 2 ventanas → upsertVotesBatch)"]
    end

    E_Chat --> ObsRec
    E_V1 --> ObsRec
    E_Mcp --> ObsRec

    ObsRec --> SigObs
    SigObs --> LedObs
    LedObs --> Ledger

    E_Fb --> FbBridge
    FbBridge --> Ledger

    E_Cron --> Judge
    E_Cron --> Ledger
    E_Cron --> Funnel
    E_Cron --> Rewards
    E_Cron --> McpObs

    Judge --> Ledger
    Ledger --> Decisions
    Decisions --> CmdInv

    Funnel --> Pending
    Pending --> PendState
    PendState --> Rewards

    McpObs --> McpVote

    classDef entry fill:#0f172a,stroke:#3b82f6,stroke-width:2px,color:#fff;
    classDef obs fill:#581c87,stroke:#a855f7,stroke-width:2px,color:#fff;
    classDef svc fill:#9f1239,stroke:#f43f5e,stroke-width:2px,color:#fff;
    classDef store fill:#451a03,stroke:#f59e0b,stroke-width:2px,color:#fff;

    class E_Chat,E_V1,E_Mcp,E_Fb,E_Cron entry;
    class ObsRec,SigObs,LedObs,FbBridge,McpObs obs;
    class Judge,Ledger,CmdInv,Funnel,PendState,Rewards,McpVote svc;
    class Decisions,Pending store;
```

---

## 4.5 Subsistema de Monitoreo Autónomo y Autoprotección ($0) — `SystemHealthGovernor`

El subsistema en `backend/services/monitoring/` provee observabilidad liviana y defensa autónoma sin servicios APM pagos ni nuevas dependencias npm:

- **`SystemMetricsCollector`** (`services/monitoring/SystemMetricsCollector.js`): sensores cada `15s` en memoria (RSS vs `CONTAINER_MEMORY_LIMIT_MB`, Event Loop `p95` vía `perf_hooks.monitorEventLoopDelay`, tráfico HTTP/SSE y tasa `5xx`/`429` en ventana móvil de 60s) y cada `60s` para colas DB (`job_queue`, `rag_sync_outbox`, `financial_events_outbox` usando `.select('id', { count: 'exact', head: true })`), estado Redis, `auraHeartbeatCron.lastStatus` y presupuesto diario subsidiado de `DEEPSEEK_API_KEY` en Redis (`guard:llm:daily_subsidized_calls:YYYY-MM-DD`).
- **`SystemHealthGovernor`** (`services/monitoring/SystemHealthGovernor.js` — **GoF State + Subject**): administra `NormalState`, `ElevatedState` y `CriticalState` con histéresis de recuperación de `5 minutos` continuos, **baseline silencioso al arranque e incidente independiente `incidentKey: 'job_queue_failed'`** (Fase 3). Actúa en caliente sobre `JobQueueService.pause/resume`, `CommunityQuotaAndHardCapGuard.setRuntimeEmergencyFreeze`, `ragTenantProtection.setRuntimeProtectionPolicy`, diferimiento de crons (`AnalyticsAggregator`, `ContinuousLearningCron`, `storageRetentionCron`) y limpieza de cachés locales + **gestión de memoria ONNX** (`_runMemoryReliefHooks()` soporta hooks `async` seguros y ejecuta `LLMHelper.releaseEdgePipelines()` en `ElevatedState.onEnter(governor, ctx)` únicamente ante ascenso `NORMAL → ELEVATED` por presión RSS ≥ 72%, además de `CriticalState`; complementado por `LLMHelper.acquireEdgePipeline` con `inFlight` sincrónico, `onnxruntime-node` `session_options` y TTL `dispose()` idempotente).
- **`AlertDispatcher`** (`services/monitoring/AlertDispatcher.js` — **GoF Observer**): despacha alertas en español mediante `fetch` nativo (timeout `5s`, *fail-safe*) hacia Telegram Bot API y/o Webhook genérico con cooldown anti-spam de `15 minutos` (`ALERT_COOLDOWN_MS=900000`) y auditoría en `public.audit_logs` (`SYSTEM_GOVERNOR_TRANSITION`).
- **Observabilidad y Dead-Man's Switch:** `GET /health` expone `systemState`; `/api/admin/watchdog`, `/api/admin/watchdog/override` y `/api/admin/watchdog/test-alert` quedan detrás de `AdminAuthProxy` (JWT + RBAC + MFA AAL2); y `.github/workflows/uptime-watchdog.yml` monitorea `https://api.solertis.dev/health` cada **60 minutos** (`0 * * * *`) desde GitHub Actions por si el proceso Node en Render cae por completo.

```mermaid
flowchart LR
    Collector["SystemMetricsCollector<br/>(15s RAM/EL/HTTP · 60s Colas HEAD · LLM Budget)"] --> Governor["SystemHealthGovernor<br/>(GoF State: NORMAL / ELEVATED / CRITICAL<br/>Histéresis 5 min)"]
    Governor -->|"pause/resume"| JQ["JobQueueService"]
    Governor -->|"setRuntimeEmergencyFreeze"| Guard["CommunityQuotaAndHardCapGuard<br/>(503 Waitlist solo ingestas)"]
    Governor -->|"setRuntimeProtectionPolicy"| RTP["ragTenantProtection<br/>(TTL 120s/1200s/3600s · RL dinámico)"]
    Governor -->|"shouldDeferNonUrgentCrons"| Crons["AnalyticsAggregator,<br/>ContinuousLearningCron &<br/>storageRetentionCron"]
    Governor -->|"memoryCleanupHook async<br/>(NORMAL→ELEVATED RSS≥72% / CRITICAL)"| ONNX["LLMHelper.releaseEdgePipelines()<br/>(onnxruntime-node session_options +<br/>acquireEdgePipeline inFlight + TTL dispose)"]
    Collector -->|"LLM_BUDGET_GUARD"| ReAct["ReActInferenceTemplate<br/>(429 sin BYOK · BYOK libre)"]
    Governor -. "Observer.update()" .-> Alerts["AlertDispatcher<br/>(Telegram / Webhook · Cooldown 15m<br/>+ audit_logs)"]
    GH["GitHub Actions<br/>uptime-watchdog.yml (60m)"] -. "GET /health" .-> Alerts
```

---

## 5. Enlaces Relacionados

- [General](General.md): Visión general de la plataforma.
- [D_Componentes_Global](D_Componentes_Global.md): Vista global de componentes (Niveles 1 y 2).
- [D_Despliegue_Global](D_Despliegue_Global.md): Infraestructura de despliegue (Vercel, Render Node 22 LTS, Supabase, Upstash Redis, Neo4j, Pinecone).
- [D_Entidad_Relacion](D_entidad_Relacion/D_Entidad_Relacion.md): Modelo entidad-relación de 65 tablas reales en `public` (2 vistas materializadas activas + `kpi_monthly_projections`, 58 RPCs invocables) en producción.
- [D_CU](D_CU.md): Casos de uso globales y por actor.
- [D_Clases_general](D_Clases_general.md): Modelo de clases de dominio.
- [Deudas_Tecnicas](Deudas_Tecnicas.md): Registro actualizado de deudas técnicas.
- [Estado_Proyecto](Estado_Proyecto.md): Reporte general del estado del proyecto.
