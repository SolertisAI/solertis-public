# Diagrama de Clases y Modelo del Dominio — Solertis

> **Contenido:** [1. Diagrama de Clases (UML en Mermaid)](#1-diagrama-de-clases-uml-en-mermaid) · [Enlaces Relacionados](#2-enlaces-relacionados)

> **Última actualización:** 2026-12-30 — Incorpora **Fase 4 Final (`D17`–`D22`)** (`AnalyticsRepository` + RPC `get_admin_dashboard_snapshot`, `inferenceContextCache` RAM-only, micro-caché JWT `<= 30s` excluyendo `AdminAuthProxy`, `AppError` en `backend/lib/errors.js`, `edgeOnnxEngine.js`, `workers/handlers/`, `modelRegistry.json` + sync script, `serverApi.ts`/SEO), **Plan Maestro v3 (M1–M7)** (`LLMHelper` con ciclo de vida ONNX `acquireEdgePipeline`/`releaseEdgePipelines` y `formatEdgeEmbeddingInput`, `ElevatedState.onEnter(governor, ctx)`, `SignalRepository.createBatch` vía RPC `atomic_upsert_utility_signals`, `PruningSuggestionObserver` con `enqueueJob`, `control_EvaluarRagasPodarGrafo.createDefaultEvaluator(deps)`, `GraphPruningRepository.createSuggestion(..., totalDatoNodes)` y `CypherRetrievalStrategy` con `onRetrievalMeta`), además de Fase 9 (Ruteo Multi-Tenant `aura_personal` / `render_community` / `owner_byodb`, `CommunityRagWaitlist`, `MandatoryRagScopeWrapper`, `AuraHeartbeatCron` cada **36h**), los servicios transversales (`RagExecutionContext` y `EmbeddingConfigResolver`) y el Subsistema GoF Strategy de Ingesta Multi-Formato y Curación Masiva.

Este documento presenta el **Modelo del Dominio** y el **Diagrama de Clases UML** de **Solertis**, mapeado desde el esquema real en producción de Supabase (**65 tablas reales en `public`** [58 con `CREATE TABLE` + 7 preexistentes] + **2 vistas materializadas activas** [`mv_monthly_revenue`, `mv_monthly_kpis_by_type`, más `kpi_monthly_projections`] + **58 RPCs invocables**), el catálogo de entidades `domain/DomainEntities.js` y `domain/CommunityEntities.js`, los servicios multi-tenant/Strategy de `backend/services/` y el modelo de grafo Neo4j (`:Fuente`/`:Dato`/`:Concepto`).

> **Correcciones de esquema (actualizadas)**: el balance de usuario es `users.credits` (no existe tabla `wallet`); los benchmarks viven en `rag_configs.benchmarks` JSONB (no existe `benchmark_datasets`); las evaluaciones son `rag_evaluation_models`/`rag_evaluation_results`; los notebooks se reutilizan en `rag_scripts`; el log de MCP es `mcp_usage_log` (singular); `tools.headers` y `Tool.promoteTool()` fueron eliminados (`DT11`/`DT14`, usando `tools.headers_enc`).

---

## 1. Diagrama de Clases (UML en Mermaid)

```mermaid
classDiagram
    class User {
        +new(data)
        +UUID id
        +String username
        +String email
        +Numeric credits
        +String headline
        +String bio
        +String preferred_role
        +String[] skills
        +Integer rags_created
        +Integer contributions
        +Boolean privacy_consent
        +DateTime created_at
        +registerUser()
        +updateProfile()
        +anonymizeUserData()
        +exportUserData()
        +uploadAvatar()
        +addCredits()
    }

    class RagNode {
        +new(data)
        +String id
        +UUID creator_id
        +String parent_rag_id
        +String slug
        +String storage_tier
        +String tenant_status
        +BigInt size_bytes
        +Integer node_count
        +String title
        +String domain
        +String category
        +String license
        +String[] tags
        +Integer stars
        +Integer forks
        +String status
        +Boolean is_public
        +Boolean is_free
        +Numeric price_per_call
        +Integer query_price_cents
        +Integer top_k
        +Integer reward_pool_cents
        +String db_engine
        +DateTime updated_at
        +createRag()
        +fork()
        +changeVisibility()
        +changeTopK()
        +changePricePerCall()
        +manageStatus()
        +pruneNodes()
    }

    class RagConfig {
        +new(data)
        +UUID id
        +String rag_id
        +String inference_model
        +String embedding_model
        +String neo4j_uri
        +String neo4j_password_enc
        +String pinecone_api_key_enc
        +String pinecone_index_host
        +String reference_model
        +String privacy_mode
        +JSONB benchmarks
        +JSONB advanced
        +updateModels()
        +updatePricing()
        +updateRagasMetrics()
        +updateAdvancedConfig()
    }

    class DataSource {
        +new(data)
        +UUID id
        +String rag_id
        +String type
        +String source_id
        +String name
        +String url
        +String status
        +addSource()
        +deleteSource()
        +ingestFile()
        +ingestEdgeChunks()
    }

    class SqlSourceConfig {
        +new(data)
        +UUID id
        +UUID data_source_id
        +String db_type
        +String connection_string_enc
        +JSONB tables_to_ingest
        +String ingestion_status
        +String last_error
        +testConnection()
        +extractSchema()
        +ingestSqlDatabase()
    }

    class McpNode {
        +new(data)
        +UUID id
        +UUID creator_id
        +String title
        +String description
        +String tool_name
        +String tool_description
        +JSONB input_schema
        +JSONB output_schema
        +String runtime
        +String endpoint_url
        +Integer timeout_ms
        +Integer price_per_call_cents
        +Integer revenue_generated_cents
        +String visibility
        +Boolean is_verified
        +Integer total_calls
        +createMcpNode()
        +invokeTool()
        +attachToRag()
    }

    class McpUsageLog {
        +new(data)
        +UUID id
        +UUID mcp_node_id
        +String caller_rag_id
        +UUID caller_user_id
        +JSONB input_json
        +JSONB output_json
        +String status
        +Integer duration_ms
        +Integer charge_cents
        +Integer platform_fee_cents
        +Integer creator_earnings_cents
        +logUsage()
        +calculateEarnings()
    }

    class McpVote {
        +new(data)
        +UUID id
        +UUID mcp_node_id
        +UUID user_id
        +String verdict
        +Integer confidence
        +DateTime created_at
        +emitVote()
        +recalcWithHysteresis()
    }

    class ConsumerApiKey {
        +new(data)
        +UUID id
        +String rag_id
        +UUID user_id
        +String api_key_hash
        +String name
        +String status
        +createKey()
        +findByHash()
        +revokeKey()
    }

    class Campaign {
        +new(data)
        +UUID id
        +String rag_id
        +UUID creator_id
        +String title
        +Integer prize_pool
        +Integer locked_pool
        +String status
        +UUID reference_model_id
        +UUID final_evaluation_id
        +DateTime end_date
        +createCampaign()
        +atomicLockFunds()
        +settleCampaign()
    }

    class EscrowHold {
        +new(data)
        +UUID id
        +UUID campaign_id
        +UUID user_id
        +Integer amount_cents
        +String idempotency_key
        +JSONB response_payload
        +String status
        +createHold()
        +settleHold()
        +refundHold()
    }

    class Transaction {
        +new(data)
        +UUID id
        +UUID user_id
        +Numeric amount
        +String type
        +String description
        +recordTransaction()
        +reconcileLedger()
    }

    class RagEvaluationModel {
        +new(data)
        +UUID id
        +String rag_id
        +String provider
        +String model_name
        +String api_key_enc
        +registerModel()
    }

    class RagEvaluationResult {
        +new(data)
        +UUID id
        +String rag_id
        +UUID evaluation_model_id
        +String provider
        +String model_name
        +Numeric faithfulness
        +Numeric answer_relevance
        +Numeric context_precision
        +Numeric context_recall
        +Numeric delta_q
        +Numeric overall_score
        +JSONB details
        +calculateRagasMetrics()
        +computeDeltaQ()
    }

    class Contribution {
        +new(data)
        +UUID id
        +String rag_id
        +UUID user_id
        +UUID campaign_id
        +UUID evaluation_model_id
        +String status
        +Numeric delta_q
        +submitContribution()
        +processNewMetrics()
    }

    class ObservationRecord {
        +new(data)
        +UUID id
        +String rag_id
        +UUID user_id
        +String session_id
        +String entry_point
        +JSONB payload
        +String status
        +record()
    }

    class UtilitySignal {
        +new(data)
        +UUID id
        +UUID observation_id
        +String item_type
        +String item_id
        +String signal
        +String polarity
        +Numeric weight
        +extractSignals()
    }

    class UtilityLedgerEntry {
        +new(data)
        +UUID id
        +String rag_id
        +String item_type
        +String item_id
        +Numeric positive_evidence
        +Numeric negative_evidence
        +String status
        +accumulateEvidence()
    }

    class UtilityDecision {
        +new(data)
        +UUID id
        +String rag_id
        +String item_type
        +String item_id
        +String action
        +String status
        +JSONB evidence
        +applyDecision()
        +undoDecision()
    }

    class PendingKnowledgeItem {
        +new(data)
        +UUID id
        +String rag_id
        +UUID origin_user_id
        +String content
        +String status
        +String provenance
        +promoteItem()
        +discardItem()
    }

    class Notebook {
        +new(data)
        +UUID id
        +String rag_id
        +UUID uploader_id
        +String name
        +String file_path
        +BIGINT file_size
        +uploadNotebook()
        +downloadNotebook()
    }

    class Discussion {
        +new(data)
        +UUID id
        +String rag_id
        +UUID author_id
        +String title
        +String content
        +Integer comments_count
        +createDiscussion()
        +postComment()
    }

    class CompanyTreasury {
        +new(data)
        +UUID id
        +Numeric balance
        +String currency
        +recordEntry()
    }

    class CompanyAsset {
        +new(data)
        +UUID id
        +String name
        +Numeric initial_cost
        +Numeric depreciation_rate
        +Numeric residualValue()
    }

    class Tool {
        +new(data)
        +UUID id
        +String rag_id
        +String name
        +String description
        +String mcp_url
        +String headers_enc
        +String status
        +addTool()
        +deleteTool()
    }

    class Skill {
        +new(data)
        +UUID id
        +String rag_id
        +String name
        +String description
        +String content
        +addSkill()
        +deleteSkill()
    }

    class PayPalPayment {
        +new(data)
        +UUID id
        +String paypal_order_id
        +String capture_id
        +UUID user_id
        +Numeric amount
        +String badge_type
        +String status
        +DateTime created_at
        +DateTime captured_at
        +createOrder()
        +captureOrder()
        +verifyWebhook()
    }

    class AuditLog {
        +new(data)
        +UUID id
        +UUID user_id
        +String action
        +String resource_id
        +String ip_address
        +JSONB metadata
        +DateTime created_at
        +log()
    }

    class ManualExpense {
        +new(data)
        +UUID id
        +String category
        +Numeric amount
        +DateTime incurred_at
        +recordExpense()
    }

    %% Infraestructura Multi-Tenant Neo4j (Fase 9)
    class CommunityRagWaitlist {
        <<entity>>
        +UUID id
        +UUID user_id
        +String email
        +String requested_rag_title
        +BigInt estimated_bytes
        +String status
        +DateTime created_at
        +enqueueWaitlist()
    }

    class Neo4jTenantRouter {
        <<control>>
        +getAuraPersonalCredentials()
        +getCommunityCredentials()
        +resolveRouteBySlug(slugOrId)
        +resolveCredentialsForRag(ragNode, ragConfig)
        +invalidateRouteCache(slug, ragId)
    }

    class MandatoryRagScopeWrapper {
        <<control>>
        +assertTenantScopedQuery(ragId, cypher)
        +executeScoped(targetDbOrCreds, ragId, cypher, params, opts)
        +ensureTenantIndexes(creds)
    }

    class CommunityQuotaAndHardCapGuard {
        <<control>>
        +checkAdmission(userId, incomingBytes, isNewRag)
        +getUsageMetrics(userId)
        +registerWaitlist(payload)
    }

    class AuraHeartbeatCron {
        <<control>>
        +ping()
        +start()
        +stop()
    }

    %% Servicios Transversales de Contexto RAG y Resolución de Embeddings (CU01/02/04/05/06/08/11/12/14)
    class RagExecutionContext {
        <<control>>
        +String ragId
        +String dbEngine
        +String storageTier
        +Object storeCredentials
        +Object embedding
        +load(ragIdOrSlug, deps)
        +fromLoaded(rag, config, deps)
    }

    class EmbeddingConfigResolver {
        <<control>>
        +resolveEmbeddingSpec(config, rag, deps)
    }

    class modelRegistry {
        <<config>>
        +findProviderByModel(model)
        +resolveProviderKey(raw)
        +getInternalProvider(key)
        +getModelDimensions(model)
        +isEdgeAiModel(model, provider)
    }

    class RagNodeRepository {
        <<repository>>
        +findByIdForInference(ragIdOrSlug)
    }

    class RagConfigRepository {
        <<repository>>
        +findByRagId(ragId)
    }

    %% Subsistema GoF Strategy: Ingesta Multi-Formato y Curacion Masiva
    class IDocumentFormatStrategy {
        <<interface>>
        +canHandle(fileName, content, mimeType)
        +extractUnits(context)
    }

    class StructuredJsonFormatStrategy {
        <<control>>
        +canHandle(fileName, content, mimeType)
        +extractUnits(context)
    }

    class StructuredXmlFormatStrategy {
        <<control>>
        +canHandle(fileName, content, mimeType)
        +extractUnits(context)
    }

    class TabularCsvXlsxFormatStrategy {
        <<control>>
        +canHandle(fileName, content, mimeType)
        +extractUnits(context)
    }

    class ZipArchiveFormatStrategy {
        <<control>>
        +canHandle(fileName, content, mimeType)
        +extractUnits(context)
    }

    class IConceptExtractionStrategy {
        <<interface>>
        +extractConcepts(unit, options)
    }

    class HybridConceptExtractionStrategy {
        <<control>>
        +extractConcepts(unit, options)
    }

    class IMassiveCurationStrategy {
        <<interface>>
        +analyzeSources(files, options)
        +curateUnits(units, budgetOptions)
    }

    class SmartMassiveCurationStrategy {
        <<control>>
        +analyzeSources(files, options)
        +curateUnits(units, budgetOptions)
    }

    %% Mejoras Operativas y Calidad RAG (Plan Maestro v3: M1-M7)
    class LLMHelper {
        <<service>>
        +getEmbedding(text, opts)
        +acquireEdgePipeline(modelName)
        +releaseEdgePipelines()
        +formatEdgeEmbeddingInput(text, modelName, role)
    }

    class ElevatedState {
        <<state>>
        +onEnter(governor, ctx)
        +evaluate(governor, snapshot)
    }

    class SignalRepository {
        <<repository>>
        +createBatch(signals)
        +findByObservation(observationId)
    }

    class control_EvaluarRagasPodarGrafo {
        <<control>>
        +createDefaultEvaluator(deps)
        +procesarEvaluacionWorker(ragId, neo4jConfig, opts, benchmark, deps)
        +ejecutarEvaluacionRagas(ragId, opts)
    }

    class PruningSuggestionObserver {
        <<observer>>
        +Function enqueueJob
        +onEvaluationCompleted(ragId, usageTracker, metrics, meta)
    }

    class GraphPruningRepository {
        <<repository>>
        +createSuggestion(ragId, strategyName, targetNodes, evaluationResultId, totalDatoNodes)
        +markExecuted(commandId, backupSnapshot)
    }

    class CypherRetrievalStrategy {
        <<strategy>>
        +retrieve(rag, query, opts)
        +onRetrievalMeta(meta)
    }

    %% Fase 4 Final (D17-D22): Escalabilidad, Fachadas y Caché RAM Local
    class AnalyticsRepository {
        <<repository>>
        +getAdminDashboardSnapshot(months, startupMonths)
    }

    class inferenceContextCache {
        <<cache>>
        +get(key)
        +set(key, ragConfig, ragNode)
        +invalidate(ragId)
    }

    class AppError {
        <<error>>
        +String code
        +Integer statusCode
    }

    class edgeOnnxEngine {
        <<service>>
        +acquireEdgePipeline(modelName)
        +releaseEdgePipelines()
        +formatEdgeEmbeddingInput(text, modelName, role)
    }

    %% Relaciones
    User "1" -- "*" RagNode : crea
    User "1" -- "*" McpNode : publica
    User "1" -- "*" Campaign : patrocina
    User "1" -- "*" ConsumerApiKey : posee
    User "1" -- "*" Contribution : aporta
    User "1" -- "*" ObservationRecord : genera
    User "1" -- "*" PayPalPayment : realiza
    User "1" -- "*" AuditLog : genera

    RagNode "1" *-- "1" RagConfig : posee
    RagNode "1" o-- "*" DataSource : ingesta
    RagNode "1" o-- "*" Tool : equipa
    RagNode "1" o-- "*" Skill : equipa
    RagNode "1" o-- "*" McpNode : vincula
    RagNode "1" -- "*" Campaign : participa_en
    RagNode "1" o-- "*" Notebook : contiene
    RagNode "1" o-- "*" Discussion : contiene
    RagNode "1" -- "*" RagEvaluationResult : evaluado_por
    RagNode "1" -- "*" UtilityLedgerEntry : libro_mayor

    DataSource "1" *-- "0..1" SqlSourceConfig : extiende

    McpNode "1" -- "*" McpUsageLog : registra_uso
    McpNode "1" -- "*" McpVote : recibe_votos

    Campaign "1" -- "*" EscrowHold : respalda
    Campaign "1" -- "*" Contribution : fondea
    User "1" -- "*" Transaction : realiza

    RagEvaluationModel "1" -- "*" RagEvaluationResult : produce

    ObservationRecord "1" -- "*" UtilitySignal : deriva
    UtilitySignal "*" -- "1" UtilityLedgerEntry : alimenta
    UtilityLedgerEntry "1" -- "*" UtilityDecision : genera
    User "1" -- "*" PendingKnowledgeItem : origina
    User "1" -- "*" CommunityRagWaitlist : solicita

    Neo4jTenantRouter ..> RagNode : resuelve_storage_tier
    Neo4jTenantRouter ..> RagConfig : lee_byodb_o_tier
    MandatoryRagScopeWrapper ..> Neo4jTenantRouter : obtiene_pool_driver
    CommunityQuotaAndHardCapGuard ..> CommunityRagWaitlist : registra_al_85_pct
    AuraHeartbeatCron ..> Neo4jTenantRouter : ping_cada_36h

    RagExecutionContext ..> Neo4jTenantRouter : normaliza_tier_y_credenciales
    RagExecutionContext ..> EmbeddingConfigResolver : resuelve_embeddings
    RagExecutionContext ..> RagNodeRepository : carga_rag_node
    RagExecutionContext ..> RagConfigRepository : carga_rag_config
    RagExecutionContext ..> RagNode : produce_contexto
    RagExecutionContext ..> RagConfig : normaliza_config
    EmbeddingConfigResolver ..> modelRegistry : resuelve_proveedor_y_dims
    RagNodeRepository ..> RagNode : persiste
    RagConfigRepository ..> RagConfig : persiste

    IDocumentFormatStrategy <|.. StructuredJsonFormatStrategy
    IDocumentFormatStrategy <|.. StructuredXmlFormatStrategy
    IDocumentFormatStrategy <|.. TabularCsvXlsxFormatStrategy
    IDocumentFormatStrategy <|.. ZipArchiveFormatStrategy
    IConceptExtractionStrategy <|.. HybridConceptExtractionStrategy
    IMassiveCurationStrategy <|.. SmartMassiveCurationStrategy
    DataSource ..> IDocumentFormatStrategy : extrae_unidades
    DataSource ..> IConceptExtractionStrategy : extrae_conceptos
    DataSource ..> IMassiveCurationStrategy : depura_ingesta_masiva

    ElevatedState ..> LLMHelper : libera_pipelines_onnx_por_rss
    SignalRepository ..> UtilitySignal : upsert_batch_rpc
    control_EvaluarRagasPodarGrafo ..> PruningSuggestionObserver : inyecta_enqueueJob
    PruningSuggestionObserver ..> RagEvaluationResult : vincula_evaluationResultId
    GraphPruningRepository ..> RagEvaluationResult : persiste_totalDatoNodes
    CypherRetrievalStrategy ..> RagExecutionContext : fallback_con_onRetrievalMeta
    AnalyticsRepository ..> CompanyTreasury : snapshot_rpc_read_only
    inferenceContextCache ..> RagConfig : ram_local_sin_redis_enc
    inferenceContextCache ..> RagNode : ram_local_sin_redis_enc
    LLMHelper ..> edgeOnnxEngine : delega_onnx_e5
```

---

## 2. Enlaces Relacionados

- [General](General.md): Visión general de la plataforma.
- [D_Componentes_Global](D_Componentes_Global.md) y [D_Componentes_Detallado](D_Componentes_Detallado.md): Arquitectura de componentes.
- [D_Despliegue_Global](D_Despliegue_Global.md): Infraestructura de despliegue (Vercel, Render, Supabase, Upstash Redis, Neo4j).
- [D_Entidad_Relacion](D_entidad_Relacion/D_Entidad_Relacion.md): Modelo entidad-relación (65 tablas reales en `public`, 2 vistas materializadas activas + `kpi_monthly_projections`, 58 RPCs invocables).
- [Maquinas_de_Estados](Maquinas_de_Estados.md): Estados GoF de Campañas y `SystemHealthGovernor`.

