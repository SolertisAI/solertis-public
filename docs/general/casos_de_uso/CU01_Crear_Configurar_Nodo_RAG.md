relacionado con 
- [D_CU](../D_CU.md)
- [CU_Actor_01_Tecnico_Creador](CU_Actor_01_Tecnico_Creador.md)
- [DER_02_Nodos_RAG_Config_Fuentes_Ingesta](../D_entidad_Relacion/DER_02_Nodos_RAG_Config_Fuentes_Ingesta.md)
- [DER_01_Identidad_Billetera_PayPal](../D_entidad_Relacion/DER_01_Identidad_Billetera_PayPal.md)
- [DER_03_Campanas_Escrow_RLHF_RAGAS](../D_entidad_Relacion/DER_03_Campanas_Escrow_RLHF_RAGAS.md)

# Arquitectura y Diseño CU01: Crear y Configurar Nodo RAG (multi-proveedor)

## 1. Ficha Funcional

- **Objetivo**: Permitir a un usuario autenticado crear, validar y desplegar un nuevo nodo RAG multi-proveedor (LLM + Embeddings + Vector Store), con configuración opcional de herramientas, skills, campaña de recompensas en escrow e ingesta inicial de fuentes.
- **Actores**:
  - **Iniciador**: Usuario Autenticado / Creador (`Tecnico` o cualquier usuario con JWT válido).
  - **Secundarios**: Supabase Auth & PostgreSQL (incl. Vault), Upstash Redis (rate limiting), Neo4j / Pinecone (almacén vectorial), JobQueueService (ingesta inicial).
- **Precondiciones**:
  - Sesión JWT válida (`Authorization: Bearer <token>`).
  - Si se habilita campaña con recompensas (`rewardEnabled && campaignPrizePool > 0`), saldo suficiente en `users.credits`.
  - Si se selecciona `render_community`, estar dentro de la cuota comunitaria (máx. 3 RAGs, 60 MB, 25k nodos y por debajo del Hard Cap del 85%).
- **Flujo Principal**:
  1. `CreateRagUI` carga perezosamente el catálogo de modelos vía hooks reactivos `useRegistry` (`useProviderOptions()` / `useProviderModelIds()`), sin fetch global al montar la app (`Providers.tsx`, `D14`), y renderiza el asistente de 11 pasos (`renderWizard()`). Lo mismo aplica a `EvaluationModelsPanel` y `AddEvalModelForm`.
  2. El creador completa los pasos y pulsa *Desplegar* (`POST /api/rags`).
  3. `ipPreLimiter` y `createRagRateLimiter` validan límites por IP normalizada (antes de `authorize()`); `Middleware.requireAuth` autentica el JWT y deriva `creatorId`.
  4. `control_CrearConfigurarNodoRAG` ejecuta la cadena de validación (**Chain of Responsibility**: esquema, cuota comunitaria, saldo en billetera y registro de modelos).
  5. `RagNodeBuilder` ensambla el agregado (`RagNode`, `RagConfig`, credenciales cifradas vía `KeyVaultService`/`CryptoService`, `Tool`, `Skill`), resolviendo el conector vectorial con `RAGInfrastructureFactory`.
  6. `NodeManagerService` persiste el agregado completo en una única transacción ACID vía `rpcAtomicCreateRagAggregate`.
  7. Si aplica, inicia la campaña escrow (`CampaignService`), otorga insignia al creador (`BadgeService`), sanitiza la respuesta (`RagSanitizer`) y encola la ingesta inicial en `JobQueueService` (`wake()`).
- **Flujos Alternativos y Errores**:

| Condición | Comportamiento / Código |
| :--- | :--- |
| Pre-limiter IP excedido (>300 req/min) o cuota creación (>10/15 min) | `429 Too Many Requests` antes de tocar BD |
| Token JWT ausente o inválido | `401 Unauthorized` |
| Errores de esquema en el formulario | `400 Bad Request` (`showValidationErrors`) |
| Payload JSON excede `5 MB` en `POST /api/rags` (o `1 MB` en rutas generales) | `413 Payload Too Large` (tiering `express.json`, `D11`) |
| Cuota comunitaria / Hard Cap >= 85% | `503 Service Unavailable` (`COMMUNITY_CAPACITY_WAITLIST`) |
| Modelo Edge AI retirado (`bge-small` / `nomic-embed`) | `400 Bad Request` (`EDGE_MODEL_REMOVED`) |
| Sin fuentes iniciales estáticas | `201 Created` (nodo listo sin cola de ingesta) |
| Con fuentes iniciales estáticas | `202 Accepted` (`status: "INGESTING"`, `jobId`) |

- **Postcondiciones**: Registro atómico creado en `rag_nodes` y `rag_configs` (más `tools`/`skills`/`data_sources` si aplica), insignia asignada y, de haber fuentes, trabajo `ingest-file` encolado en `job_queue`.
- **Reglas de Negocio Clave**:
  - Todo usuario autenticado puede crear nodos RAG (sin rol fijo `Tecnico`).
  - `storage_tier` clasifica el almacenamiento exclusivamente en **2 tiers**: `render_community` (omitiendo credenciales de servidor en `rag_configs`) o `byodb` (credenciales externas cifradas en `rag_configs`).
  - `Xenova/multilingual-e5-small` (384d) es el único modelo Edge AI activo; `advanced.ragasEnabledMetrics` (booleanos) se mantiene separado de `advanced.ragasMetrics` (puntajes).
  - **Modo Anónimo (solo lectura estricta):** `GET /api/rags/community-capacity` es de solo lectura, mientras que `POST /api/rags/community-waitlist` exige sesión autenticada (`authorize()`) para impedir mutaciones `upsert` anónimas en BD (devuelve `401 Unauthorized` en modo invitado; su único invocador en UI es `Neo4jCredsFields.tsx` dentro del wizard autenticado).
  - **Validación BYODB en 2 Capas y TLS Obligatorio (Fase 1, 2026-12-30):** sobre `neo4j_uri` y `pineconeIndexHost` se aplica validación *Sync + Async* (TLS obligatorio en producción: `neo4j+s://` / `bolt+s://`, con *rollback flag* `ALLOW_INSECURE_BYODB_BOLT=true`), bloqueo de credenciales embebidas, IPs privadas y host comunitario (`solertis-neo4j-community` / `COMMUNITY_NEO4J_URI`). Aplica tanto al formato wizard como al legacy en `RagCreationGuardChain`, con defensa en profundidad en `RagCrudService` y `Neo4jHelper.verifyByodbEndpointAsync`.
  - **Higiene de Borradores en Cliente (Fase 1, 2026-12-30):** el borrador en `localStorage["solertis.create_form"]` (`CreateRagContext.tsx` / `stripSecretsFromCreateForm`) jamás persiste API keys, contraseñas (`neo4jPassword`, `sqlSources[].password`, `pineconeApiKey`, `*.apiKey`) ni `tools[].headers` (se vacían a `""` y los borradores legados se auto-sanean al hidratar).
  - **Carga Perezosa Reactiva de `modelRegistry` y Tiering `express.json` (Fase 2, `D11`, `D14`, 2026-12-30):** `Providers.tsx` no invoca `loadRegistry()` globalmente al montar la aplicación; el wizard `/create/rag` y los paneles `EvaluationModelsPanel` / `AddEvalModelForm` consumen `modelRegistry` bajo demanda mediante los hooks reactivos `useRegistry` (`useProviderOptions()` / `useProviderModelIds()`). En backend (`backend/index.js`), `POST /api/rags` monta explícitamente `express.json({ limit: "5mb" })` antes del límite global endurecido `express.json({ limit: "1mb" })` (`413 Payload Too Large`).

---

## 2. Contrato de Interfaz (API / Trigger)

| Endpoint | Protección / Middlewares | Entrada Clave | Respuestas HTTP Esperadas |
| :--- | :--- | :--- | :--- |
| **`POST /api/rags`** | `express.json({ limit: "5mb" })` (tiering `D11`) → `ipPreLimiter` → `createRagRateLimiter` → `authorize()` (`Middleware.requireAuth`) | Payload JSON del asistente de 11 pasos (`title`, `slug`, `category`, `license`, `storage_tier`, `db_engine`, `inference_model`, `embedding_model`, `top_k`, credenciales BYODB opcionales, `tools[]`, `skills[]`, `sources[]`, `campaign` opcional). | `201 Created` `{ rag, config }` (sin fuentes) · `202 Accepted` `{ rag, config, jobId, status: "INGESTING" }` · `400` (`EDGE_MODEL_REMOVED` / esquema) · `401` · `413` (`> 5 MB`) · `429` · `503` (`COMMUNITY_CAPACITY_WAITLIST`). |
| **`GET /api/rags/community-capacity`** | `ipPreLimiter` → `publicReadRateLimiter` | Sin body (consulta solo lectura del estado de cuota/capacidad de `render_community`). | `200 OK` `{ available, usedPercent, hardCapPercent, waitlistEnabled }` · `429`. |
| **`POST /api/rags/community-waitlist`** | `ipPreLimiter` → `authorize()` *(sin mutaciones anónimas)* | `{ email?, notes?, tier? }` (invocado desde `Neo4jCredsFields.tsx` en sesión autenticada cuando `render_community` alcanza el Hard Cap). | `200/201` `{ registered: true }` · `400` · `401 Unauthorized` (modo anónimo bloqueado) · `429`. |
| **`PATCH /api/rags/:id/models`** | `ipPreLimiter` → `authorize()` → `verifyOwnership()` | `params.id`, `{ inference_model?, embedding_model?, advanced? }` (actualiza configuración de modelos validada contra `ModelRegistry`). | `200 OK` `{ rag, config }` (credenciales sanitizadas) · `400` (`EDGE_MODEL_REMOVED`) · `401` · `403` · `404`. |

---

En este documento se presenta la arquitectura vigente implementada para el **Caso de Uso 01**, integrando la arquitectura **BCE (Boundary-Control-Entity)**, el patrón GRASP de **Fabricación Pura** y los **Patrones de Diseño GoF (Gamma et al.)**:
- **`<<boundary>>`**: Pantallas de interfaz de usuario (`CreateRagUI`) y componentes de comunicación con bases de datos externas (`Database`).
- **`<<control>>`**: Controlador de caso de uso de fabricación pura (`control_CrearConfigurarNodoRAG`), constructores, fábricas, cadenas de validación y servicios de negocio.
- **`<<interface>>`**: Abstracciones polimórficas para las cadenas de validación y conectores de almacenes vectoriales.
- **`<<entity>>`**: Clases de dominio responsables del modelado de datos y estado persistente (`User`, `RagNode`, `RagConfig`, `Tool`, `Skill`).

---

## 3. Patrones de Diseño GoF (Gamma) Aplicados

Para evitar que `control_CrearConfigurarNodoRAG` se convierta en un *God Object* al procesar los 11 pasos del asistente (*wizard*), se aplican los siguientes patrones GoF:

| Patrón GoF | Categoría | Responsabilidad arquitectónica que resuelve | Aplicación en la arquitectura actual |
| :--- | :--- | :--- | :--- |
| **Builder** | Creacional | El formulario de 11 pasos construye un agregado complejo (`RagNode` + `RagConfig` + credenciales cifradas + `Tool` + `Skill`). En el código original, el controlador mapea y muta diccionarios crudos en un único método monolítico. | **`RagNodeBuilder`**: Construye paso a paso las entidades `RagNode` y `RagConfig` (`setIdentityAndMetadata()` con `slug`, `storage_tier` y `license`, `setModelConfiguration()`, `setEncryptedCredentials()` omitiendo credenciales en `rag_configs` para `render_community`, `setToolsAndSkills()`, `build()`), garantizando que el objeto complejo sea consistente antes de su persistencia. |
| **Factory Method / Abstract Factory** | Creacional | El nodo RAG es multi-proveedor (OpenAI, Anthropic, Gemini, Groq, DeepSeek, `edge-ai`) y multi-motor vectorial (Neo4j multi-tenant, Pinecone). Instanciar conectores y validar proveedores con condicionales `if/else` acopla el controlador. | **`RAGInfrastructureFactory`** e **`IVectorStoreConnector`**: Resuelve polimórficamente el conector vectorial (`Neo4jVectorConnector`, `ManagedMultiTenantNeo4jConnector`, `PineconeVectorConnector`), valida modelos y proveedores (incluyendo `DeepSeek`) vía `ModelRegistry` (`isEdgeAiModel`, `getModelDimensions` fijando `Xenova/multilingual-e5-small` 384d como único modelo Edge AI activo; variantes `bge-small` y `nomic-embed` 768d marcadas `removed: true`) y coopera con **`Neo4jTenantRouter`** (gestión de drivers vía `driverCache` LRU+TTL con *refcount*), **`EmbeddingConfigResolver`** y **`RagExecutionContext`** para la ejecución multi-tenant (`render_community` \| `byodb`). |
| **Chain of Responsibility** | Comportamiento | Antes de crear el nodo se ejecutan múltiples validaciones secuenciales: pre-filtrado anti-DoS por IP (`ipPreLimiter`), esquema del formulario, cuota comunitaria, saldo suficiente en billetera para campaña escrow y existencia de los modelos en el registro. | **`IValidationHandler`** con eslabones concretos (`SchemaValidationHandler` $\to$ **`CommunityCapacityGuard`** [calcula `estimatedChunks = Math.ceil(incomingBytes / 1500)`, evalúa `parseHardCapRatio` con `COMMUNITY_HARD_CAP_RATIO=0.0` para pruebas de waitlist / `0.85` por defecto, valida límites `60 MB / 25k nodos / 3 RAGs` y devuelve `503 COMMUNITY_CAPACITY_WAITLIST`] $\to$ `WalletBalanceHandler` $\to$ `ModelRegistryHandler`), precedidos en frontera HTTP por **`ipPreLimiter`** y **`createRagRateLimiter`** (clave por IP normalizada, antes de `authorize()`). Si un eslabón falla, corta la cadena y retorna el error sin acoplar las reglas entre sí. |
| **Strategy** | Comportamiento | El cifrado y resguardo de credenciales varía según el tipo de secreto (API keys de modelos en JSONB vs credenciales de motores Neo4j/Pinecone y bóveda gestionada). | **`CryptoService`** (AES-256-GCM) y **`KeyVaultService`** (`supabase_vault`) actúan como estrategias de protección de secretos inyectadas durante el paso de construcción de credenciales en el `RagNodeBuilder`. |

---

## 4. Diagrama de Clases

El diagrama mantiene una correspondencia estricta 1 a 1 con los métodos invocados en el diagrama de secuencia, integrando la jerarquía de **Chain of Responsibility**, el **Builder** y la **Factory** de infraestructura.

```mermaid
classDiagram
    class CreateRagUI {
        <<boundary>>
        +loadRegistry()
        +renderWizard()
        +handleDeploy(form)
        +showValidationErrors(errors)
        +showSuccessNotification(message)
        +resetDraft()
    }

    class Database {
        <<boundary>>
        +getUser(token)
        +getUserCredits(userId)
        +getUsername(userId)
        +rpcAtomicCreateRagAggregate(payload)
        +selectRagNodeExecutionFields(ragId)
        +selectRagConfigCredentials(ragId)
        +insertUserBadge(userId, badgeType)
        +insertJobQueue(type, payload)
    }

    class RagNodeRepository {
        <<control>>
        +String RAG_NODE_EXECUTION_FIELDS
        +findByIdForInference(ragIdOrSlug)
        +findSummaryById(ragId)
        +verifyOwnership(ragId, userId)
    }

    class RagConfigRepository {
        <<control>>
        +String RAG_CONFIG_CREDENTIALS
        +findByRagId(ragId)
        +findCredentials(ragId)
        +findAdvanced(ragId)
    }

    class Neo4jTenantRouter {
        <<control>>
        +normalizeTier(rawTier, config)
        +resolveCredentials(dbEngine, config, rag)
        +getAuraPersonalCredentials()
        +getRenderCommunityCredentials()
    }

    class EmbeddingConfigResolver {
        <<control>>
        +resolveEmbeddingSpec(config, rag)
    }

    class RagExecutionContext {
        <<control>>
        +load(ragIdOrSlug)
        +fromLoaded(rag, config)
    }

    class ipPreLimiter {
        <<control>>
        +checkIpLimit(req)
    }

    class Middleware {
        <<control>>
        +createRagRateLimiter(req)
        +requireAuth(req, token)
        +verifyOwnership(ragId, userId)
    }

    class control_CrearConfigurarNodoRAG {
        <<control>>
        -String creatorId
        -Object rawFormData
        -Object ragData
        -Object configData
        -String dbEngine
        -Numeric campaignPrizePool
        -Boolean rewardEnabled
        -String ragNodeId
        +ejecutarCreacionNodo(form, creatorId)
        +iniciarCampanaSiAplica(campaignData)
        +otorgarInsigniaCreador(creatorId, isFork)
        +encolarIngestaSiAplica(ragId, sources)
    }

    %% Patrón Chain of Responsibility para Validación
    class IValidationHandler {
        <<interface>>
        +setNext(handler)
        +handle(context)
    }

    class SchemaValidationHandler {
        <<control>>
        +setNext(handler)
        +handle(context)
        +validateCreateRagForm(form)
    }

    class CommunityCapacityGuard {
        <<control>>
        +setNext(handler)
        +handle(context)
        +parseHardCapRatio(rawValue)
        +estimateChunks(incomingBytes)
    }

    class WalletBalanceHandler {
        <<control>>
        +setNext(handler)
        +handle(context)
        +verifyBalance(creatorId, requiredPool)
    }

    class ModelRegistryHandler {
        <<control>>
        +setNext(handler)
        +handle(context)
        +validateModels(inferenceModel, embeddingModel)
        +isEdgeAiModel(modelId, provider)
        +getModelDimensions(modelId)
    }

    %% Patrón Builder para ensamblaje paso a paso del RAG
    class RagNodeBuilder {
        <<control>>
        -Object ragNodeDraft
        -Object ragConfigDraft
        +reset()
        +setIdentityAndMetadata(form, creatorId)
        +setModelConfiguration(form)
        +setEncryptedCredentials(form, cryptoSvc)
        +setToolsAndSkills(form)
        +build()
    }

    %% Patrón Factory Method para Infraestructura Multi-Proveedor
    class RAGInfrastructureFactory {
        <<control>>
        +getVectorConnector(dbEngine)
        +resolveProvider(modelId)
    }

    class IVectorStoreConnector {
        <<interface>>
        +prepareConnectionConfig(rawConfig, cryptoSvc)
    }

    class Neo4jVectorConnector {
        <<control>>
        +prepareConnectionConfig(rawConfig, cryptoSvc)
    }

    class ManagedMultiTenantNeo4jConnector {
        <<control>>
        +prepareConnectionConfig(rawConfig, cryptoSvc)
    }

    class PineconeVectorConnector {
        <<control>>
        +prepareConnectionConfig(rawConfig, cryptoSvc)
    }

    class CryptoService {
        <<control>>
        +encryptModelApiKey(modelConfig)
        +encrypt(plainText)
    }

    class KeyVaultService {
        <<control>>
        +storeSecret(secretName, plainText)
        +getSecret(secretId)
    }

    class NodeManagerService {
        <<control>>
        +createRag(ragData, configData, creatorId)
    }

    class CampaignService {
        <<control>>
        +createCampaign(campaignData)
    }

    class BadgeService {
        <<control>>
        +awardBadge(userId, badgeType)
    }

    class RagSanitizer {
        <<control>>
        +sanitizeRagNode(ragNodeWithConfig)
    }

    class JobQueueService {
        <<control>>
        +enqueue(jobType, payload)
        +wake()
    }

    class User {
        <<entity>>
        +UUID id
        +String username
        +Numeric credits
        +Integer rags_created
        +new(data)
        +getCredits(userId)
        +getUsername(userId)
        +awardBadge(userId, badgeType)
    }

    class RagNode {
        <<entity>>
        +String id
        +UUID creator_id
        +String parent_rag_id
        +String slug
        +String title
        +String category
        +String license
        +String[] tags
        +String status
        +String visibility
        +Integer top_k
        +Integer dimensions
        +Numeric price_per_call
        +String db_engine
        +String storage_tier
        +new(data)
        +createAggregate(payload)
    }

    class RagConfig {
        <<entity>>
        +UUID id
        +String rag_id
        +String inference_model
        +String embedding_model
        +Integer embedding_dimension
        +String embedding_model_version
        +String neo4j_uri
        +String neo4j_database
        +String neo4j_password_enc
        +String pinecone_api_key_enc
        +JSONB advanced
        +JSONB benchmarks
        +new(data)
    }

    class Tool {
        <<entity>>
        +UUID id
        +String rag_id
        +String name
        +String description
        +String mcp_url
        +JSONB headers
        +String status
        +new(data)
        +createBatch(toolsList)
    }

    class Skill {
        <<entity>>
        +UUID id
        +String rag_id
        +String name
        +String content
        +new(data)
        +createBatch(skillsList)
    }

    %% Relaciones de invocación inicial
    CreateRagUI ..> Middleware : envia_peticion_http
    Middleware ..> ipPreLimiter : pre_filtra_ip
    Middleware ..> control_CrearConfigurarNodoRAG : delega_ejecucion
    Middleware ..> Database : verifica_identidad

    %% Relaciones del patrón Chain of Responsibility
    IValidationHandler <|.. SchemaValidationHandler
    IValidationHandler <|.. CommunityCapacityGuard
    IValidationHandler <|.. WalletBalanceHandler
    IValidationHandler <|.. ModelRegistryHandler
    SchemaValidationHandler --> IValidationHandler : next
    CommunityCapacityGuard --> IValidationHandler : next
    control_CrearConfigurarNodoRAG ..> IValidationHandler : ejecuta_cadena_validacion
    CommunityCapacityGuard ..> Database : consulta_cuota_comunitaria
    WalletBalanceHandler ..> User : consulta_creditos
    ModelRegistryHandler ..> RAGInfrastructureFactory : verifica_proveedor

    %% Relaciones del patrón Builder y Factory
    control_CrearConfigurarNodoRAG ..> RagNodeBuilder : dirige_construccion
    RagNodeBuilder ..> RAGInfrastructureFactory : solicita_conector
    RagNodeBuilder ..> CryptoService : cifra_secretos
    RagNodeBuilder ..> KeyVaultService : resguarda_secretos_vault
    KeyVaultService ..> Database : supabase_vault
    RAGInfrastructureFactory ..> IVectorStoreConnector : instancia
    IVectorStoreConnector <|.. Neo4jVectorConnector
    IVectorStoreConnector <|.. ManagedMultiTenantNeo4jConnector
    IVectorStoreConnector <|.. PineconeVectorConnector
    RagNodeBuilder ..> RagNode : ensambla
    RagNodeBuilder ..> RagConfig : ensambla

    %% Relaciones hacia servicios de persistencia y post-procesamiento
    control_CrearConfigurarNodoRAG ..> NodeManagerService : orquesta_persistencia
    control_CrearConfigurarNodoRAG ..> CampaignService : inicia_campana
    control_CrearConfigurarNodoRAG ..> BadgeService : otorga_gamificacion
    control_CrearConfigurarNodoRAG ..> RagSanitizer : limpia_credenciales
    control_CrearConfigurarNodoRAG ..> JobQueueService : encola_ingesta

    NodeManagerService ..> User : consulta_username
    NodeManagerService ..> Database : invoca_atomic_create_rag_aggregate
    NodeManagerService ..> RagNode : persiste_e_instancia
    NodeManagerService ..> RagConfig : persiste_e_instancia
    NodeManagerService ..> Tool : persiste_e_instancia
    NodeManagerService ..> Skill : persiste_e_instancia
    RagExecutionContext ..> RagNodeRepository : carga_RAG_NODE_EXECUTION_FIELDS
    RagExecutionContext ..> RagConfigRepository : carga_RAG_CONFIG_CREDENTIALS
    RagExecutionContext ..> Neo4jTenantRouter : resuelve_tier_y_credenciales
    RagExecutionContext ..> EmbeddingConfigResolver : resuelve_spec_embeddings
    RagNodeRepository ..> Database : consulta_rag_nodes
    RagConfigRepository ..> Database : consulta_rag_configs
    BadgeService ..> User : registra_insignia
    JobQueueService ..> Database : inserta_cola_trabajo

    %% Dependencias de Entidades hacia Database
    User ..> Database : persiste_y_consulta
    RagNode ..> Database : persiste_y_consulta
    RagConfig ..> Database : persiste_y_consulta
    Tool ..> Database : persiste_y_consulta
    Skill ..> Database : persiste_y_consulta

    %% Relaciones estructurales entre entidades
    User "1" -- "*" RagNode : crea
    RagNode "1" *-- "1" RagConfig : posee
    RagNode "1" o-- "*" Tool : equipa
    RagNode "1" o-- "*" Skill : equipa
```

---

## 5. Diagrama de Secuencia

El diagrama de secuencia refleja la ejecución de la cadena de validación (**Chain of Responsibility**), el ensamblaje incremental mediante **`RagNodeBuilder`** (**Builder**) y la resolución polimórfica de conectores vectoriales mediante **`RAGInfrastructureFactory`** (**Factory Method**).

```mermaid
sequenceDiagram
    autonumber
    actor Tec as Usuario Autenticado (Modo Técnico / Creador)
    participant UI as "«boundary»<br/>CreateRagUI"
    participant PreLim as "«control»<br/>ipPreLimiter"
    participant MW as "«control»<br/>Middleware"
    participant Ctrl as "«control»<br/>control_CrearConfigurarNodoRAG"
    participant ValChain as "«control»<br/>SchemaValidationHandler"
    participant CapGuard as "«control»<br/>CommunityCapacityGuard"
    participant WalVal as "«control»<br/>WalletBalanceHandler"
    participant RegVal as "«control»<br/>ModelRegistryHandler"
    participant Builder as "«control»<br/>RagNodeBuilder"
    participant Factory as "«control»<br/>RAGInfrastructureFactory"
    participant Router as "«control»<br/>Neo4jTenantRouter"
    participant EmbRes as "«control»<br/>EmbeddingConfigResolver"
    participant VecConn as "«interface»<br/>IVectorStoreConnector"
    participant Cry as "«control»<br/>CryptoService"
    participant Vault as "«control»<br/>KeyVaultService"
    participant Svc as "«control»<br/>NodeManagerService"
    participant ExecCtx as "«control»<br/>RagExecutionContext"
    participant Camp as "«control»<br/>CampaignService"
    participant Badge as "«control»<br/>BadgeService"
    participant San as "«control»<br/>RagSanitizer"
    participant JQ as "«control»<br/>JobQueueService"
    participant UserEnt as "«entity»<br/>User"
    participant RagEnt as "«entity»<br/>RagNode"
    participant CfgEnt as "«entity»<br/>RagConfig"
    participant ToolEnt as "«entity»<br/>Tool"
    participant SkillEnt as "«entity»<br/>Skill"
    participant DB as "«boundary»<br/>Database"

    Note over UI: Inicialización del catálogo de modelos
    UI->>UI: loadRegistry() y renderWizard()
    Tec->>UI: Completa los 11 pasos y pulsa "Desplegar" (handleDeploy)

    UI->>MW: POST /api/rags (form) + Bearer JWT
    MW->>PreLim: checkIpLimit(req) (app.use('/api'), 300 req/min por IP en memoria, 0 comandos Upstash)
    alt IP por encima del techo del pre-limiter (>300 req/min)
        PreLim-->>UI: 429 Too Many Requests (Demasiadas peticiones desde esta IP)
    else Dentro del límite IP
        MW->>MW: createRagRateLimiter(req) (prefijo create-rag, clave por IP normalizada, ANTES de authorize(), ventana fija atómica sobre ioredis de redisCache)
        alt Cuota de creación excedida (10 creaciones / 15 min por IP normalizada)
            MW-->>UI: 429 Too Many Requests (Límite de creación de RAGs alcanzado)
        else Cuota de creación disponible
            MW->>MW: requireAuth(req, token) (authorize())
            MW->>DB: getUser(token)
            DB-->>MW: user
            alt No autenticado (JWT inválido)
                MW-->>UI: 401 Unauthorized
            else Autenticado (creatorId = req.user.id)
                Note over MW,Ctrl: createRagRateLimiter ya consumió la ventana por IP normalizada antes de authorize(), authorize() deriva creatorId = req.user.id
                alt Operación sobre tier reservado (aura_personal) o PATCH /api/rags/:id/models sin ownership (verifyOwnership)
                    MW-->>UI: 403 Forbidden
                else Permisos válidos
                    MW->>Ctrl: ejecutarCreacionNodo(form, creatorId)
                    Note over Ctrl: Almacena en memoria creatorId y rawFormData

                    %% Fase 1: Patrón Chain of Responsibility
                    rect rgb(240, 248, 255)
                        Note over Ctrl,RegVal: Patrón Chain of Responsibility: Cadena de Validación
                        Ctrl->>ValChain: handle({ form, creatorId })
                        ValChain->>ValChain: validateCreateRagForm(form)
                        alt Errores de esquema en formulario
                            ValChain-->>Ctrl: { valid: false, status: 400, errors }
                            Ctrl-->>UI: showValidationErrors(errors)
                        else Esquema válido
                            ValChain->>CapGuard: handle({ form, creatorId })
                            Note over CapGuard: estimatedChunks = Math.ceil(incomingBytes / 1500), parseHardCapRatio(COMMUNITY_HARD_CAP_RATIO=0.0 | 0.85)
                            alt Cuota render_community o Hard Cap superado (>= COMMUNITY_HARD_CAP_RATIO)
                                CapGuard-->>Ctrl: { valid: false, status: 503, code: "COMMUNITY_CAPACITY_WAITLIST" }
                                Ctrl-->>UI: 503 Service Unavailable (COMMUNITY_CAPACITY_WAITLIST)
                            else Capacidad comunitaria disponible o BYODB
                                CapGuard->>WalVal: handle({ form, creatorId })
                                opt rewardEnabled y campaignPrizePool > 0
                                    WalVal->>UserEnt: getCredits(creatorId)
                                    UserEnt->>DB: getUserCredits(creatorId)
                                    DB-->>UserEnt: credits
                                    UserEnt-->>WalVal: credits
                                    WalVal->>WalVal: verifyBalance(creatorId, campaignPrizePool)
                                end
                                WalVal->>RegVal: handle({ form, creatorId })
                                RegVal->>Factory: resolveProvider(inference_model)
                                Factory-->>RegVal: providerKey
                                RegVal->>Factory: resolveProvider(embedding_model)
                                Factory-->>RegVal: providerKey (edge-ai único Xenova/multilingual-e5-small, retirados bge-small/nomic-embed)
                                RegVal->>RegVal: validateModels(inference_model, embedding_model) y getModelDimensions
                                Note over RegVal,Factory: cola ONNX de concurrencia 1 para edge-ai: prioridad query > ingest > cron, queueTimeoutMs 15 s query / 120 s ingest-cron (EMBEDDING_QUEUE_TIMEOUT -> 503), dedup single-flight inFlightEmbeddings, modelos Edge retirados devuelven código EDGE_MODEL_REMOVED (400)
                                RegVal-->>ValChain: { valid: true }
                                ValChain-->>Ctrl: { valid: true }
                            end
                        end
                    end

                    %% Fase 2: Patrones Builder + Factory Method + Strategy
                    rect rgb(245, 255, 245)
                        Note over Ctrl,Vault: Patrones Builder + Factory Method + Strategy: Construcción del Agregado RAG
                        Ctrl->>Builder: reset()
                        Ctrl->>Builder: setIdentityAndMetadata(form, creatorId)
                        Note over Builder: Normaliza storage_tier (aura_personal reservado | render_community | byodb)
                        Ctrl->>Builder: setModelConfiguration(form)
                        Note over Builder: Regla R5: persiste flags booleanos en advanced.ragasEnabledMetrics sin pisar advanced.ragasMetrics
                        Builder->>EmbRes: resolveEmbeddingSpec(configDraft, ragDraft)
                        EmbRes-->>Builder: { provider, model, dimensions (384d para edge-ai), isLocal }
                        Ctrl->>Builder: setEncryptedCredentials(form, Cry)
                        Builder->>Cry: encryptModelApiKey(modelConfig)
                        Cry-->>Builder: keysCifradas
                        opt Secreto gestionado en supabase_vault
                            Builder->>Vault: storeSecret(secretName, plainText)
                            Vault->>DB: supabase_vault.create_secret(...)
                            DB-->>Vault: secretId
                            Vault-->>Builder: secretId
                        end
                        Builder->>Router: normalizeTier(storage_tier, configDraft)
                        Router-->>Builder: storageTier
                        Builder->>Factory: getVectorConnector(form.dbEngine)
                        Factory-->>Builder: VecConn (Neo4jVectorConnector, ManagedMultiTenantNeo4jConnector o PineconeVectorConnector)
                        Builder->>VecConn: prepareConnectionConfig(form, Cry)
                        VecConn->>Cry: encrypt(secretCredential)
                        Cry-->>VecConn: credentialEnc
                        VecConn-->>Builder: connectionConfig
                        Ctrl->>Builder: setToolsAndSkills(form)
                        Ctrl->>Builder: build()
                        Builder-->>Ctrl: { ragData, configData, toolsList, skillsList, sources, mcpTools, evalModels }
                    end

                    %% Fase 3: Persistencia Transaccional Atómica (ACID)
                    Ctrl->>Svc: createRag(ragData, configData, creatorId)
                    Svc->>DB: rpcAtomicCreateRagAggregate(payload)
                    alt Error de validación o constraint en RPC
                        DB-->>Svc: ROLLBACK automático (sin nodos huérfanos)
                        Svc-->>Ctrl: throw aggregateError
                        Ctrl-->>UI: 500 Internal Server Error
                    else Agregado persistido en 1 transacción ACID
                        DB-->>Svc: { ragNodeRow, ragConfigRow, toolsRows, skillsRows }
                        Svc->>RagEnt: new(ragNodeRow)
                        RagEnt-->>Svc: ragNode (ragNodeId)
                        Svc->>CfgEnt: new(ragConfigRow)
                        CfgEnt-->>Svc: ragConfig
                        opt Si toolsList no está vacía
                            Svc->>ToolEnt: new(toolsRows)
                            ToolEnt-->>Svc: tools
                        end
                        opt Si skillsList no está vacía
                            Svc->>SkillEnt: new(skillsRows)
                            SkillEnt-->>Svc: skills
                        end

                        Svc->>UserEnt: getUsername(creatorId)
                        UserEnt->>DB: getUsername(creatorId)
                        DB-->>UserEnt: username
                        UserEnt-->>Svc: username
                        Svc-->>Ctrl: { ragNode, ragConfig }
                        Note over ExecCtx: Consultas/workers posteriores cargan el contexto vía RagExecutionContext.load(ragId) usando RAG_NODE_EXECUTION_FIELDS y RAG_CONFIG_CREDENTIALS

                        %% Fase 4: Efectos colaterales y encolamiento
                        opt rewardEnabled y campaignPrizePool > 0
                            Ctrl->>Ctrl: iniciarCampanaSiAplica(campaignData)
                            Ctrl->>Camp: createCampaign(campaignData)
                        end

                        Ctrl->>Ctrl: otorgarInsigniaCreador(creatorId, isFork)
                        Ctrl->>Badge: awardBadge(creatorId, badgeType)
                        Badge->>UserEnt: awardBadge(creatorId, badgeType)
                        UserEnt->>DB: insertUserBadge(creatorId, badgeType)
                        DB-->>UserEnt: true
                        UserEnt-->>Badge: true
                        Badge-->>Ctrl: true

                        Ctrl->>San: sanitizeRagNode(ragConfig)
                        San-->>Ctrl: configSanitizada

                        alt Existen fuentes estáticas para ingestar
                            Ctrl->>Ctrl: encolarIngestaSiAplica(ragNodeId, sources)
                            Ctrl->>JQ: enqueue("ingest-file", payload)
                            JQ->>DB: insertJobQueue("ingest-file", payload)
                            DB-->>JQ: jobId
                            JQ->>JQ: wake()
                            Note over JQ: wake() del AdaptivePollScheduler: drenaje inmediato, backoff de 1 s a 15 s en reposo y reconciliación de locks cada 60 s
                            JQ-->>Ctrl: jobId
                            Ctrl-->>UI: 202 Accepted { rag, config: configSanitizada, jobId, status: "INGESTING" }
                            Note over Ctrl,DB: Fuentes persistidas por atomic_create_rag_aggregate, en la subida por lotes Edge (ingestEdgeChunksBatched en lotes de 128 chunks, preloadEdgeModel en Web Worker singleton, createdRagRef + completedSourceIdsRef, beforeunload, navigator.wakeLock y ETA dinámico) quedan en data_sources.status = 'uploading' (índice único parcial uq_data_sources_rag_source, atomic_enqueue_ingestion_outbox) hasta isLastBatch = true
                            Note over DB: OrphanUploadJanitor (cada 10 min) limpia fuentes 'uploading' con updated_at anterior a now() - 15 min vía DataSourceRepository + cleanup_uploading_source
                        else Sin fuentes iniciales
                            Ctrl-->>UI: 201 Created { rag, config: configSanitizada }
                        end

                        UI->>UI: resetDraft()
                        UI-->>Tec: showSuccessNotification("Nodo RAG desplegado")
                    end
                end
            end
        end
    end
```

### 5.1 Niveles de Seguridad Transaccional (ACID y Cerramiento)

| Transacción / Operación | Cerramiento (*Locking*) | Aislamiento (ANSI SQL) | Consistencia | Durabilidad | Atomicidad |
| :--- | :--- | :--- | :--- | :--- | :--- |
| **Creación del agregado RAG** (`atomic_create_rag_aggregate` sobre `rag_nodes`, `rag_configs`, `tools`, `skills`, `data_sources`) | Nivel de **fila** (índices `UNIQUE` en `slug` y `uq_data_sources_rag_source`, *row locks* en inserción) | **Read Committed** (default PostgreSQL) | **Fuerte (Strong)** | **Síncrona / Estricta (Strict)** (WAL PostgreSQL) | **Atómica (1 RTT ACID)**: RPC `atomic_create_rag_aggregate` inserta todo el agregado o hace `ROLLBACK` completo sin nodos huérfanos. |
| **Resguardo de secretos** (`KeyVaultService` $\to$ `supabase_vault.create_secret`) | Nivel de **fila** en tabla interna de Vault | **Read Committed** | **Fuerte (Strong)** | **Síncrona / Estricta (Strict)** (WAL PostgreSQL) | **Atómica por secreto**: creación cifrada individual antes de persistir el agregado. |
| **Encolado inicial e ingesta diferida** (`job_queue`, `atomic_enqueue_ingestion_outbox`, `cleanup_uploading_source`) | Nivel de **fila** (`SELECT status ... FOR UPDATE` en `cleanup_uploading_source`; `FOR UPDATE SKIP LOCKED` al reclamar en worker) | **Read Committed** | **Eventual (Eventual)** (Outbox `rag_sync_outbox` hacia Neo4j/Pinecone) | **Síncrona / Estricta (Strict)** en PG y Neo4j al drenar | **Atómica por etapa**: `atomic_enqueue_ingestion_outbox` y `cleanup_uploading_source` garantizan transición atómica de `data_sources.status` y outbox. |
| **Control de tráfico en borde** (`ipPreLimiter` LRU en memoria y `createRagRateLimiter` Lua en Upstash Redis) | **Sin bloqueo BD** (script Lua atómico `INCR` + `EXPIRE` en Redis / memoria local) | N/A (No SQL) | **Eventual (Eventual)** (TTL ventana fija) | **En Memoria (No Durability)** (Upstash `Eviction: ON` / LRU local) | **Atómica por comando**: ejecución indivisible del script Lua por IP normalizada. |

---

> [!NOTE]
> **Desacoplamiento de Roles de Navegación**: `Middleware.requireAuth(req, token)` únicamente valida el JWT y deriva `creatorId = req.user.id` sin exigir un rol fijo `Tecnico` (cualquier usuario autenticado puede crear nodos RAG). Ver [D_CU](../D_CU.md).
>
> **Postcondición y Trazabilidad de Estereotipos**:
> - **`<<boundary>>`**: `CreateRagUI` (interfaz del creador) y `Database` (persistencia en Supabase PostgreSQL).
> - **`<<interface>>`**: `IValidationHandler` (eslabón de Chain of Responsibility) e `IVectorStoreConnector` (producto de Factory Method).
> - **`<<control>>`**: `control_CrearConfigurarNodoRAG` (fabricación pura), `ipPreLimiter`, `Middleware`, `SchemaValidationHandler`, `CommunityCapacityGuard`, `WalletBalanceHandler`, `ModelRegistryHandler`, `RagNodeBuilder`, `RAGInfrastructureFactory`, `Neo4jTenantRouter`, `EmbeddingConfigResolver`, `RagExecutionContext`, `RagNodeRepository`, `RagConfigRepository`, `Neo4jVectorConnector`, `ManagedMultiTenantNeo4jConnector`, `PineconeVectorConnector`, `CryptoService`, `KeyVaultService`, `NodeManagerService`, `CampaignService`, `BadgeService`, `RagSanitizer` y `JobQueueService`.
> - **`<<entity>>`**: `User`, `RagNode`, `RagConfig`, `Tool` y `Skill`.
>
> **Reglas de Alineación Arquitectónica Vigentes**:
> - **Multi-Tenancy (`storage_tier`)**: `rag_nodes.storage_tier` clasifica el nodo en `aura_personal` (reservado para aprovisionamiento oficial interno), `render_community` (Neo4j Community Edition gestionado, `pricing_model = 'free'`) o `byodb` (instancia Neo4j/Pinecone propia del creador). `Neo4jTenantRouter` resuelve las credenciales en runtime sin exponer secretos de servidor en `rag_configs`.
> - **Embeddings Edge AI (`EmbeddingConfigResolver` y `LLMHelper`)**: `resolveEmbeddingSpec(config, rag)` fija **`Xenova/multilingual-e5-small` (384d)** como único modelo Edge AI activo (`edge-bge-small-en-v1.5` y `edge-nomic-embed-text-v1.5` 768d quedan marcados con `removed: true` en `modelRegistry` para ocultar su selección preservando lectura histórica de dimensiones, y `LLMHelper` rechaza explícitamente vectorizar modelos Edge retirados sin redirigir silenciosamente a 384d), evitando fallbacks erróneos a `'gemini'`.
> - **Conectores Neo4j (`Neo4jTenantRouter` / `Neo4jHelper`) y Cola (`JobQueueService`)**: El pool de drivers BYODB utiliza `driverCache` LRU+TTL con contador de sesiones activas (`activeSessions` refcount, patrón `inFlight + closePending`) para no cerrar drivers con transacciones activas y cierra limpiamente en `SIGTERM`/`SIGINT`; `JobQueueService` opera con `AdaptivePollScheduler` (backoff adaptativo 1 s $\to$ 15 s en reposo, reconciliación de locks cada 60 s y `wake()` inmediato en `enqueue()`).
> - **Separación RAGAS (Regla R5)**: Los flags booleanos de métricas habilitadas configurados en el wizard se guardan en `rag_configs.advanced.ragasEnabledMetrics`, reservando `rag_configs.advanced.ragasMetrics` exclusivamente para los puntajes numéricos de evaluación.
> - **Proyecciones Canónicas**: `RagNodeRepository` expone `RAG_NODE_EXECUTION_FIELDS` (incluyendo `storage_tier`, `db_engine`, `top_k`, `dimensions`) y `RagConfigRepository` expone `RAG_CONFIG_CREDENTIALS` (incluyendo `embedding_dimension`, `embedding_model_version`, `neo4j_database`), consumidos por `RagExecutionContext.load(ragIdOrSlug)` y `RagExecutionContext.fromLoaded(rag, config)`.

---

## 6. Persistencia, Infraestructura y Recursos

- **Tablas y RPCs principales**:
  - Tablas: `rag_nodes`, `rag_configs`, `tools`, `skills`, `data_sources`, `users`, `user_badges`, `campaigns` (opcional) y `job_queue`.
  - RPCs / Funciones: `atomic_create_rag_aggregate` (creación ACID del agregado completo), `atomic_enqueue_ingestion_outbox` y `cleanup_uploading_source` (limpieza de huérfanos).
  - Referencias de modelo de datos: [DER_02_Nodos_RAG_Config_Fuentes_Ingesta](../D_entidad_Relacion/DER_02_Nodos_RAG_Config_Fuentes_Ingesta.md), [DER_01_Identidad_Billetera_PayPal](../D_entidad_Relacion/DER_01_Identidad_Billetera_PayPal.md), [DER_03_Campanas_Escrow_RLHF_RAGAS](../D_entidad_Relacion/DER_03_Campanas_Escrow_RLHF_RAGAS.md), [D_Entidad_Relacion](../D_entidad_Relacion/D_Entidad_Relacion.md).

- **Infraestructura y Recursos**:

| Capa / Servicio | Rol en CU01 | Parámetro / Restricción clave | Referencia |
| :--- | :--- | :--- | :--- |
| **Navegador (Edge)** | Renderiza el wizard de 11 pasos, carga perezosamente `modelRegistry` vía `useRegistry` (`useProviderOptions`/`useProviderModelIds`) en `/create/rag`, `EvaluationModelsPanel` y `AddEvalModelForm`, precarga el modelo Edge AI en Web Worker singleton y envía lotes iniciales de ingesta. | Lotes de 128 chunks (`isLastBatch`), modelo único `Xenova/multilingual-e5-small` (384d); `stripSecretsFromCreateForm` purga secretos y `tools[].headers` en `localStorage["solertis.create_form"]`; sin fetch global de `modelRegistry` al montar la app (`D14`). | [01_Cliente_Navegador_Edge](../Recursos_hardware/01_Cliente_Navegador_Edge.md), [DS_Ingesta_Edge_AI](../diagramas_de_secuencia/DS_Ingesta_Edge_AI.md) |
| **Render Backend** | Ejecuta tiering `express.json({ limit: "5mb" })` en `POST /api/rags` (antes del límite global `1mb`), `ipPreLimiter`, validaciones (`Chain` + `CommunityCapacityGuard`), `RagNodeBuilder`, cifrado, persistencia ACID y workers de cola. | `express.json` `5mb` en `POST /api/rags` (`1mb` global, `413`, `D11`); `ipPreLimiter` 300 req/min en memoria; `AdaptivePollScheduler` (`wake()` inmediato, 1 s $\to$ 15 s); cola ONNX con `EMBEDDING_QUEUE_TIMEOUT` (`503`). | [03_Render_Backend_API_Workers](../Recursos_hardware/03_Render_Backend_API_Workers.md), [DS_Borde_HTTP_y_RateLimit](../diagramas_de_secuencia/DS_Borde_HTTP_y_RateLimit.md), [DS_Cola_Trabajos_y_Outbox](../diagramas_de_secuencia/DS_Cola_Trabajos_y_Outbox.md) |
| **Upstash Redis** | Contabiliza ventana fija atómica para `createRagRateLimiter` (prefijo `create-rag`, antes de `authorize()`). | 10 creaciones / 15 min **por IP normalizada** vía script Lua sobre `ioredis`. | [05_Upstash_Redis](../Recursos_hardware/05_Upstash_Redis.md) |
| **Supabase PG** | Persiste el agregado RAG en 1 RTT ACID (`atomic_create_rag_aggregate`), Vault (`supabase_vault`) y cola `job_queue`. | Cuota comunitaria: máx. 3 RAGs, 60 MB, 25k nodos, `estimatedChunks = Math.ceil(incomingBytes / 1500)`, `COMMUNITY_HARD_CAP_RATIO` (`0.0` / `0.85`, `503 COMMUNITY_CAPACITY_WAITLIST`). | [06_Supabase_Cloud](../Recursos_hardware/06_Supabase_Cloud.md) |
| **Neo4j / Pinecone** | Aprovisiona / valida conectividad del almacén vectorial (`render_community`, `aura_personal` o `byodb`). | `driverCache` LRU+TTL (`DRIVER_MAX_CACHE_SIZE = 15`, `DRIVER_IDLE_TTL_MS = 30 min`) con *refcount* (`activeSessions`) y cierre limpio en `SIGTERM`/`SIGINT`; validación BYODB 2 capas (`neo4j+s://`/`bolt+s://`, `Neo4jHelper.verifyByodbEndpointAsync`). | [DER_07_Grafo_Vectores_Neo4j](../D_entidad_Relacion/DER_07_Grafo_Vectores_Neo4j.md) |
