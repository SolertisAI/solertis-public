relacionado con
- [D_CU](../D_CU.md)
- [CU_Actor_02_Consumidor_Agente](CU_Actor_02_Consumidor_Agente.md)
- [DER_01_Identidad_Billetera_PayPal](../D_entidad_Relacion/DER_01_Identidad_Billetera_PayPal.md)
- [DER_02_Nodos_RAG_Config_Fuentes_Ingesta](../D_entidad_Relacion/DER_02_Nodos_RAG_Config_Fuentes_Ingesta.md)
- [DER_04_Aprendizaje_Continuo_Utility_Ledger](../D_entidad_Relacion/DER_04_Aprendizaje_Continuo_Utility_Ledger.md)

# Arquitectura y Diseño CU11: Gateway OpenAI-Compatible (`/v1`)

---

## 1. Ficha Funcional

| Campo | Especificación |
| :--- | :--- |
| **Objetivo** | Exponer un gateway compatible con la API de OpenAI (`/v1/models` y `/v1/chat/completions`) para consumir nodos RAG o modelos base desde SDKs externos mediante `sk-rag-...`, con soporte SSE/JSON, aislamiento multi-tenant y liquidación atómica en escrow. |
| **Actores** | **Iniciador:** Cliente/Agente externo compatible con OpenAI (`[CU_Actor_02_Consumidor_Agente](CU_Actor_02_Consumidor_Agente.md)`) vía `OpenAIClient`.<br>**Secundarios:** `ExternalLLMProvider`, `Database`, `Redis` (`v1RateLimiter` / `ragQueryCacheService`). |
| **Precondiciones** | 1. Header `Authorization: Bearer sk-rag-...` válido, activo y no expirado.<br>2. Si `pricingModel === 'paid'`, saldo suficiente del propietario de la API key para retener el *hold* en escrow.<br>3. Para `render_community` y `byodb`, credenciales LLM BYOK válidas (en `aura_personal` aplica subsidio `DEEPSEEK_API_KEY`). |
| **Postcondiciones** | Respuesta entregada en formato `chat.completion` o `chat.completion.chunk` (SSE), *hold* en escrow liquidado o reembolsado si `hasErrorOccurred && emittedChars === 0`, y registro de aborto en `observation_records` si el cliente cierra la conexión. |

### Flujo Principal
1. `OpenAIClient` envía `POST /v1/chat/completions` con `Bearer sk-rag-...` pasando `ipPreLimiter` (`300 req/min`) y `v1RateLimiter` (`60 req/min`, prefijo `'v1'`).
2. `GatewayProtectionProxy` autentica `ConsumerApiKey` por hash SHA-256, carga `RagNode`/`RagConfig` vía repositorios dedicados y, si es de pago, crea el *hold* idempotente en `EscrowHold`.
3. `control_GatewayOpenAICompatible` traduce la petición con `OpenAICompatibilityAdapter` y selecciona `SSEStreamStrategy` (`stream: true`) o `JSONResponseStrategy` (`stream: false`).
4. Si es un modelo RAG, `RagInferenceService` construye `RagExecutionContext.fromLoaded` (**0 queries extra a BD**), aprovecha `ragQueryCacheService` (`getOrComputeEmbedding` TTL `3600 s`, `getOrComputeContext` TTL `120 s`) y ejecuta el bucle ReAct descontando presupuesto subsidiado en `iter = 0`, `iter > 0` y llamada final forzada.
5. `SSEStreamStrategy` emite `chat.completion.chunk` + `: ping\n\n` cada `5 s` (o `JSONResponseStrategy` emite `chat.completion` `200 OK`).
6. `GatewayProtectionProxy.finalizeEscrow` liquida con `BadgeService` o reembolsa si falló antes de emitir caracteres.

### Flujos Alternativos y Errores

| Escenario / Condición | Actor / Componente | Respuesta HTTP | Acción del Sistema |
| :--- | :--- | :---: | :--- |
| API Key inválida, revocada o expirada | `GatewayProtectionProxy` | `401 Unauthorized` | Retorna error `authentication_error` formato OpenAI. |
| Límite `ipPreLimiter` o `v1RateLimiter` excedido | Middleware Rate Limit | `429 Too Many Requests` | Rechaza antes de consultar BD/LLM. |
| Cupo LLM subsidiado agotado (`iter=0`, `iter>0` o final) | `RagInferenceService` | `200 OK` | Devuelve respuesta degradada con `budgetDegraded = true` y omite `observation_records`. |
| Cliente aborta stream SSE (`req close`) | `SSEStreamStrategy` | N/A (cierre) | Registra `recordFromRagChatAborted` en `observation_records`. |
| Error antes de emitir primer chunk (`emittedChars === 0`) | `GatewayProtectionProxy` | `500 / 502` | Ejecuta `refundEscrowHold` automático. |
| Timeout HTTP/stream LLM (`45s` / `30s` idle) o aborto `AbortSignal` | `services/llm/shared.js` / `SSEStreamStrategy` | `504` / cierre SSE | `LLM_REQUEST_TIMEOUT_MS=45000` (máx. 1 reintento, 0 en `opts.signal`), `LLM_STREAM_IDLE_TIMEOUT_MS=30000` en `fetchStream` con cancelación de reader; en `SIGTERM`/`SIGINT`, `SSEStreamStrategy.closeAllActiveStreams()` cierra ordenadamente todos los streams activos (`D10`, `D11`). |

### Reglas de Negocio Clave
- **Presupuesto ReAct por unidad:** En `aura_personal` subsidiado, `ReActInferenceTemplate` descuenta `1 unidad` en `iter = 0`, `1 unidad` por cada `iter > 0` y `1 unidad` en la llamada final forzada, degradando con `HTTP 200` (`budgetDegraded = true`) si se agota.
- **Caché de inferencia:** `ragQueryCacheService` cachea embeddings (`3600 s`) y contexto (`120 s`). El Gateway `/v1` y `/api/v1` no expone `preComputedEmbedding` en el body OpenAI (optimización pendiente registrada como **DT22** en `[Deudas_Tecnicas](../Deudas_Tecnicas.md)`, operativa solo en CU12 MCP `search_context`).
- **Aislamiento de observabilidad:** Si `budgetDegraded = true` o `skipObservation = true`, no se graba en `observation_records`.
- **Resiliencia LLM/SSE, Hot-Path Sin `verifyConnection` y Cierre Ordenado (Fase 2, `D10`, `D11`, 2026-12-30):**
  - **Timeouts LLM y propagación de `AbortSignal` (`services/llm/shared.js`, `D10`):** `LLM_REQUEST_TIMEOUT_MS=45000` (máx. 1 reintento en timeout, 0 en aborto de `opts.signal` propagado desde `deepseek`/`claude`/`gemini`) y `LLM_STREAM_IDLE_TIMEOUT_MS=30000` por chunk en `fetchStream` con cancelación de reader y limpieza de timers.
  - **Retiro de `verifyConnection` en retrieval hot-path (`RetrievalStrategies.js`, `D10`):** `VectorRetrievalStrategy.retrieve` elimina la verificación `store.verifyConnection` por request en el camino crítico de recuperación.
  - **Registro y cierre ordenado de streams SSE `/v1/chat/completions` (`ResponseStrategies.js`, `D11`):** `SSEStreamStrategy` registra cada stream SSE activo y expone `SSEStreamStrategy.closeAllActiveStreams()`, ejecutado en `gracefulShutdown` (`SIGTERM`/`SIGINT`) antes de cerrar drivers de Neo4j, ONNX y Redis.
- **Caché Acotada de API Keys, Contexto de Inferencia RAM-Only y Exención CSRF Alineada (Fase 3 `D05`/`D13` + Fase 4 Final `D17`/`D21`, 2026-12-30):**
  - `openRagKeyAuth.js` reemplaza el caché sin techo por **`BoundedLruMap` (`maxSize: 1000`)**, acotando el consumo de memoria ante rotación o escaneo de claves (`D13`).
  - **`backend/lib/inferenceContextCache.js` (`D17`):** caché LRU **100% en RAM local de proceso** (`BoundedLruMap`, `maxSize: 200`, `ttlMs: 30s`) que cachea `(ragConfig, ragNode)` en `openRagKeyAuth.js` — **`0` queries PostgREST y `0` escrituras en Upstash Redis de `*_enc`** en *HIT*, sin cachear `null`/pares vacíos (`ragConfig == null && ragNode == null`), e invalidada vía `invalidateInferenceContext` ante mutaciones de configuración/nodo (`RagConfigService`, `RagCrudService`), rotación de llaves (`KeyRotationWorker`) y guardas de cuota (`CommunityQuotaAndHardCapGuard`).
  - **`ApiKeyRepository.findByApiKey` (`D21`):** se elimina el fallback legacy en texto plano `.eq('api_key', ...)` (retirado en fase Contract); la búsqueda opera exclusivamente por hash SHA-256 (`api_key_hash`) devolviendo un `401 Unauthorized` limpio ante claves inválidas o revocadas.
  - **`csrfOriginGuard` (`D05` / `D21`):** alinea la exención explícita de `Authorization: Bearer sk-rag-...` estrictamente con `authHelpers.extractJwtToken` cuando existe la cookie `solertis_session` (un header `Bearer` arbitrario ya no desactiva la protección CSRF en peticiones autenticadas por cookie).

---

## 2. Contrato de Interfaz (API / Trigger)

| Aspecto | Detalle |
| :--- | :--- |
| **Endpoints HTTP** | **Doble montaje:** `GET /v1/models`, `POST /v1/chat/completions` y sus equivalentes bajo `GET /api/v1/models`, `POST /api/v1/chat/completions` (protegidos por `ipPreLimiter` + `v1RateLimiter`). |
| **Entrada Clave** | **Headers:** `Authorization: Bearer sk-rag-...`.<br>**Body (`POST`):** `{ model: "<base>-<ragSlug>", messages: [...], stream?: boolean, temperature?, max_tokens? }`. *(No expone `preComputedEmbedding` — ver **DT22** en `[Deudas_Tecnicas](../Deudas_Tecnicas.md)`.)* |
| **Respuestas Esperadas** | `200 OK` (`application/json` `chat.completion` o `text/event-stream` `chat.completion.chunk`, incl. `budgetDegraded = true` si se agota cupo) · `401 Unauthorized` (`authentication_error`) · `402 Payment Required` · `429 Too Many Requests`. |

---

## 3. Arquitectura y Patrones GoF

En este documento se presenta la arquitectura vigente implementada para el **Caso de Uso 11**, aplicando el patrón **BCE (Boundary-Control-Entity)**, **Fabricación Pura (GRASP)** y **Patrones de Diseño GoF (Gamma et al.)** para desacoplar la traducción del protocolo OpenAI, la protección/cobro por API key y la estrategia de entrega SSE vs JSON en `V1ProxyController` y `openRagKeyAuth`:
- **`<<boundary>>`**: Cliente externo compatible con OpenAI (`OpenAIClient`), base de datos transaccional (`Database`) y proveedores LLM externos (`ExternalLLMProvider`).
- **`<<control>>`**: Controlador de caso de uso de fabricación pura (`control_GatewayOpenAICompatible`), middlewares de borde y rate limiting (`ipPreLimiter`, `v1RateLimiter`), proxy de protección (`GatewayProtectionProxy`), repositorios de acceso (`RagNodeRepository`, `RagConfigRepository`), adaptador de protocolo OpenAI (`OpenAICompatibilityAdapter`), estrategias de entrega (`SSEStreamStrategy`, `JSONResponseStrategy`), fachada de contexto multi-tenant (`RagExecutionContext`, `Neo4jTenantRouter`, `EmbeddingConfigResolver`), servicios de inferencia (`RagInferenceService`, `LLMHelper`), catálogo (`ModelRegistry`), comisiones (`BadgeService`) y auditoría (`ObservationRecorderService`).
- **`<<interface>>`**: Abstracciones `IGatewayTarget` e `IResponseDeliveryStrategy`.
- **`<<entity>>`**: Entidades `User`, `ConsumerApiKey`, `RagNode`, `RagConfig`, `EscrowHold`, `Transaction` y `ObservationRecord`.

| Patrón GoF | Categoría | Responsabilidad arquitectónica que resuelve | Aplicación en la arquitectura actual |
| :--- | :--- | :--- | :--- |
| **Adapter** | Estructural | `V1ProxyController` mezcla la extracción de mensajes OpenAI (`messages[last]`), el parseo de sufijos `-{ragSlug}` / `-rag_{id}` y el formateo de `chat.completion` / `chat.completion.chunk` directamente en el controlador. | **`OpenAICompatibilityAdapter`**: Traduce los DTOs de entrada/salida de OpenAI (`/v1/models` y `/v1/chat/completions`) al contrato interno de `RagInferenceService` y `LLMHelper`, aislando el protocolo externo del núcleo de inferencia. |
| **Protection Proxy / Decorator** | Estructural | La validación de `sk-rag-...`, el rate limit (`60 req/min`), la resolución de pricing y el cobro/reembolso en escrow (`createHold` / `settleHold` / `refundHold`) están repartidos entre `openRagKeyAuth.js` y bloques `try/catch` de `V1ProxyController`. | **`GatewayProtectionProxy`** envuelve la ejecución de **`IGatewayTarget`** (`control_GatewayOpenAICompatible`): autentica la `ConsumerApiKey` (hash SHA-256 estricto en `ApiKeyRepository.findByApiKey` sin fallback legacy `.eq('api_key', ...)` — `401` limpio en inválidas, `D21`; caché **`BoundedLruMap(maxSize: 1000)`** en `openRagKeyAuth.js`, `D13`; contexto `(ragConfig, ragNode)` en RAM local vía **`inferenceContextCache.js`** `maxSize: 200`, `ttlMs: 30s` con `0` queries PostgREST y `0` escrituras Redis de `*_enc` en HIT, `D17`; y exención CSRF `Bearer sk-rag-...` alineada con `extractJwtToken` cuando hay cookie `solertis_session`, `D05`/`D21`), aplica `v1RateLimiter` (`middleware/rateLimiter.js` con prefijo único `'v1'` y ventana fija atómica) y cuota RPM por clave, ejecuta el hold idempotente en escrow y garantiza la liquidación o reembolso atómico al finalizar. |
| **Strategy** | Comportamiento | `V1ProxyController.chatCompletions` contiene dos ramas extensas (`if (stream) { ... } else { ... }`) acoplando el ciclo de inferencia al manejo de cabeceras SSE, pings cada 5s y eventos `close`. | **`IResponseDeliveryStrategy`** con **`SSEStreamStrategy`** (`services/gateway/ResponseStrategies.js`: emite chunks `chat.completion.chunk`, pings `: ping\n\n` cada 5s, propaga `AbortController`/`AbortSignal` a los adaptadores LLM, registra streams activos con cierre ordenado vía `SSEStreamStrategy.closeAllActiveStreams()` en `gracefulShutdown` [`D11`], y registra `recordFromRagChatAborted`) y **`JSONResponseStrategy`** (entrega `chat.completion` único). |
| **Facade / Factory Method** | Estructural / Creacional | Las consultas vía SDKs OpenAI externos no envían `preComputedEmbedding` (no expuesto en `/v1` ni `/api/v1` — **DT22**) y deben respetar el aislamiento multi-tenant (`storage_tier`) sin repetir lecturas a PostgreSQL ni caer en fallbacks rotos a `'gemini'` con modelos `Xenova/*`. | **`RagExecutionContext.fromLoaded(rag, config)`** (puro, **0 queries adicionales a BD** en el *hot-path*) centraliza el enrutamiento multi-tenant vía **`Neo4jTenantRouter`** (`buildCredentials(dbEngine, config, rag)` / `resolveCredentials`) y la resolución de embeddings vía **`EmbeddingConfigResolver.resolveEmbeddingSpec(config, rag)`** (vectorizando en servidor con **`Xenova/multilingual-e5-small`** de 384d —único modelo Edge vigente— a través de la **cola de prioridad de `LLMHelper`** con `priority: 'query'`, concurrencia `1`, *single-flight dedup* `inFlightEmbeddings`, `role: 'query'` — M3 — y runtime ONNX acotado `EDGE_AI_ONNX_THREADS=1`, TTL `300s`, `dispose()` idempotente — M1; el soporte de `preComputedEmbedding` en `/v1` está pendiente como **DT22**), respaldado por el fallback automático `CypherRetrievalStrategy` $\to$ `VectorRetrievalStrategy` ante `zero_results` o `cypher_error` con telemetría estructurada Pino `(obj, msg)` y fusión inmutable en `metadata.retrieval` (M7), y optimizaciones Neo4j/Pinecone (caché `SHOW INDEXES` TTL 5 min, `driverCache` LRU+TTL con `activeSessions` refcount, timeout `8000 ms` en `vectorSearch()`, filtro `{ frequency_level: { $ne: 0 } }` en Pinecone Serverless). A nivel LLM, `rag.storage_tier === 'aura_personal'` habilita subsidio de plataforma (`DEEPSEEK_API_KEY`) con descuento del presupuesto subsidiado en **cada iteración del bucle ReAct** (incluyendo llamada final forzada y cierre degradado controlado), mientras `render_community` y `byodb` exigen BYOK. |

---

## 4. Diagrama de Clases

El diagrama mantiene una correspondencia estricta 1 a 1 con los métodos invocados en el diagrama de secuencia.

```mermaid
classDiagram
    class OpenAIClient {
        <<boundary>>
        +requestModels(apiKey)
        +requestChatCompletions(payload, apiKey)
        +consumeSSEChunks()
    }

    class Database {
        <<boundary>>
        +findApiKeyByHash(hash)
        +selectRagForInference(ragIdOrSlug)
        +selectRagConfigByRagId(ragId)
        +rpcCreateEscrowHold(userId, amountCents, ragId, desc, idempotencyKey)
        +rpcSettleEscrowWithFee(holdId, realCostCents, ragId, feeCents)
        +refundEscrowHold(holdId)
        +insertObservation(record)
    }

    class ExternalLLMProvider {
        <<boundary>>
        +chatStream(prompt, opts)
        +chatSync(prompt, opts)
    }

    class ipPreLimiter {
        <<control>>
        +checkIpLimit(req)
    }

    class v1RateLimiter {
        <<control>>
        +checkV1Limit(req)
    }

    %% Patrón Protection Proxy / Decorator
    class IGatewayTarget {
        <<interface>>
        +listAvailableModels(context)
        +executeChatCompletion(request, context)
    }

    class GatewayProtectionProxy {
        <<control>>
        -IGatewayTarget target
        +handleListModels(req, res)
        +handleChatCompletions(req, res)
        +verifyRateLimitAndApiKey(headers)
        +acquireEscrowHold(context, idempotencyKey)
        +finalizeEscrow(holdRecord, outcome, context)
    }

    class control_GatewayOpenAICompatible {
        <<control>>
        -OpenAICompatibilityAdapter adapter
        +listAvailableModels(context)
        +executeChatCompletion(request, context)
    }

    %% Patrón Adapter
    class OpenAICompatibilityAdapter {
        <<control>>
        +toInternalInferenceRequest(openAiBody, context)
        +toOpenAIModelsList(models)
        +toOpenAIChatCompletion(model, answer, totalTokens)
        +toOpenAIStreamChunk(model, token)
    }

    %% Patrón Strategy para entrega SSE vs JSON
    class IResponseDeliveryStrategy {
        <<interface>>
        +executeAndDeliver(res, req, targetCall, adapter, model)
    }

    class SSEStreamStrategy {
        <<control>>
        +executeAndDeliver(res, req, targetCall, adapter, model)
        +startKeepAlivePing(res)
        +handleClientAbort(ragId, userId, message)
    }

    class JSONResponseStrategy {
        <<control>>
        +executeAndDeliver(res, req, targetCall, adapter, model)
    }

    class RagNodeRepository {
        <<control>>
        +findByIdForInference(ragIdOrSlug)
    }

    class RagConfigRepository {
        <<control>>
        +findByRagId(ragId)
    }

    %% Patrón Facade / Factory Method para contexto multi-tenant (0 queries en hot-path)
    class RagExecutionContext {
        <<control>>
        +fromLoaded(rag, config, deps)
        +load(ragIdOrSlug, deps)
    }

    class Neo4jTenantRouter {
        <<control>>
        +buildCredentials(dbEngine, config, rag)
        +resolveCredentials(dbEngine, config, rag)
        +normalizeTier(rawTier, config)
    }

    class EmbeddingConfigResolver {
        <<control>>
        +resolveEmbeddingSpec(config, rag, deps)
    }

    class ModelRegistry {
        <<control>>
        +listModels(provider, ragId, ragSlug)
    }

    class RagInferenceService {
        <<control>>
        +chat(ragId, message, baseModel, apiKey, provider, userId, opts)
    }

    class LLMHelper {
        <<control>>
        +deepseekChatStream(systemPrompt, userMessage, opts)
        +deepseekChat(systemPrompt, userMessage, opts)
    }

    class BadgeService {
        <<control>>
        +resolveFeeBreakdown(grossCostCents, opts)
    }

    class ObservationRecorderService {
        <<control>>
        +recordFromRagChatAborted(ctx, ragId)
    }

    class User {
        <<entity>>
        +UUID id
        +String username
        +Numeric credits
        +new(data)
        +findById(userId)
    }

    class ConsumerApiKey {
        <<entity>>
        +UUID id
        +String rag_id
        +UUID user_id
        +String api_key_hash
        +String provider_name
        +String status
        +new(data)
        +findByHash(hash)
    }

    class RagNode {
        <<entity>>
        +String id
        +UUID creator_id
        +String db_engine
        +String storage_tier
        +Numeric price_per_call
        +Integer top_k
        +Boolean is_public
        +new(data)
    }

    class RagConfig {
        <<entity>>
        +String inference_model
        +String embedding_model
        +JSONB advanced
        +new(data)
    }

    class EscrowHold {
        <<entity>>
        +UUID id
        +Integer amount_cents
        +String status
        +new(data)
        +createHold(userId, amountCents, ragId, desc, idempotencyKey)
        +settleHoldWithFee(holdId, realCostCents, ragId, feeCents)
        +refundHold(holdId)
    }

    class Transaction {
        <<entity>>
        +UUID id
        +UUID user_id
        +Numeric amount
        +String type
        +new(data)
    }

    class ObservationRecord {
        <<entity>>
        +UUID id
        +String rag_id
        +UUID user_id
        +String entry_point
        +JSONB payload
        +new(data)
        +create(record)
    }

    %% Relaciones Protection Proxy y Controlador
    OpenAIClient ..> ipPreLimiter : envia_peticion_v1
    ipPreLimiter ..> v1RateLimiter : permite_si_bajo_techo
    v1RateLimiter ..> GatewayProtectionProxy : delega_si_permitido
    GatewayProtectionProxy ..> ConsumerApiKey : autentica_hash
    GatewayProtectionProxy ..> RagNodeRepository : carga_nodo_inferencia
    GatewayProtectionProxy ..> RagConfigRepository : carga_configuracion
    RagNodeRepository ..> RagNode : hidrata
    RagNodeRepository ..> Database : select_rag_nodes
    RagConfigRepository ..> RagConfig : hidrata
    RagConfigRepository ..> Database : select_rag_configs
    GatewayProtectionProxy ..> EscrowHold : retiene_liquida_o_reembolsa
    GatewayProtectionProxy ..> Transaction : registra_asiento
    GatewayProtectionProxy ..> BadgeService : calcula_comision
    GatewayProtectionProxy o-- IGatewayTarget : protege_acceso
    IGatewayTarget <|.. control_GatewayOpenAICompatible

    %% Relaciones Adapter, Strategy y Contexto Multi-Tenant
    control_GatewayOpenAICompatible --> OpenAICompatibilityAdapter : traduce_protocolo
    control_GatewayOpenAICompatible ..> ModelRegistry : consulta_catalogo
    control_GatewayOpenAICompatible ..> IResponseDeliveryStrategy : selecciona_entrega
    IResponseDeliveryStrategy <|.. SSEStreamStrategy
    IResponseDeliveryStrategy <|.. JSONResponseStrategy

    SSEStreamStrategy ..> RagInferenceService : invoca_stream_rag
    SSEStreamStrategy ..> LLMHelper : invoca_stream_directo
    SSEStreamStrategy ..> ObservationRecorderService : registra_aborto_s8
    JSONResponseStrategy ..> RagInferenceService : invoca_sync_rag
    JSONResponseStrategy ..> LLMHelper : invoca_sync_directo
    RagInferenceService ..> RagExecutionContext : fromLoaded_0_queries
    RagExecutionContext ..> Neo4jTenantRouter : buildCredentials
    RagExecutionContext ..> EmbeddingConfigResolver : resolveEmbeddingSpec
    LLMHelper ..> ExternalLLMProvider : ejecuta_llamada
    ObservationRecorderService ..> ObservationRecord : persiste_observacion

    %% Dependencias de Entidades hacia Database
    User ..> Database : persiste_en
    ConsumerApiKey ..> Database : persiste_en
    RagNode ..> Database : persiste_en
    RagConfig ..> Database : persiste_en
    EscrowHold ..> Database : persiste_en
    Transaction ..> Database : persiste_en
    ObservationRecord ..> Database : persiste_en

    %% Relaciones entre entidades
    User "1" -- "*" ConsumerApiKey : posee
    ConsumerApiKey "*" -- "1" RagNode : autoriza_acceso
    RagNode "1" *-- "1" RagConfig : provee_parametros
    User "1" -- "*" EscrowHold : inicia_retencion
    User "1" -- "*" Transaction : debita_creditos
    RagNode "1" -- "*" ObservationRecord : audita
```

---

## 5. Diagrama de Secuencia

```mermaid
sequenceDiagram
    autonumber
    actor Client as "«boundary»<br/>OpenAIClient"
    participant Pre as "«control»<br/>ipPreLimiter (300 req/min por IP, memoria local)"
    participant V1RL as "«control»<br/>v1RateLimiter (prefix 'v1', 60 req/min)"
    participant Proxy as "«control»<br/>GatewayProtectionProxy"
    participant RagRepo as "«control»<br/>RagNodeRepository"
    participant CfgRepo as "«control»<br/>RagConfigRepository"
    participant Ctrl as "«control»<br/>control_GatewayOpenAICompatible"
    participant Reg as "«control»<br/>ModelRegistry"
    participant Adapter as "«control»<br/>OpenAICompatibilityAdapter"
    participant Strat as "«interface»<br/>IResponseDeliveryStrategy"
    participant InfSvc as "«control»<br/>RagInferenceService"
    participant ExecCtx as "«control»<br/>RagExecutionContext"
    participant Router as "«control»<br/>Neo4jTenantRouter"
    participant EmbRes as "«control»<br/>EmbeddingConfigResolver"
    participant LLM as "«control»<br/>LLMHelper"
    participant Badge as "«control»<br/>BadgeService"
    participant Obs as "«control»<br/>ObservationRecorderService"
    participant KeyEnt as "«entity»<br/>ConsumerApiKey"
    participant RagEnt as "«entity»<br/>RagNode"
    participant CfgEnt as "«entity»<br/>RagConfig"
    participant EscEnt as "«entity»<br/>EscrowHold"
    participant TxEnt as "«entity»<br/>Transaction"
    participant ObsEnt as "«entity»<br/>ObservationRecord"
    participant DB as "«boundary»<br/>Database"
    participant ExtLLM as "«boundary»<br/>ExternalLLMProvider"

    Client->>Pre: GET /v1/models o POST /v1/chat/completions (también /api/v1/*) con Bearer sk-rag-...

    %% Fase 1: Protection Proxy (Rate Limit, Auth, Escrow Hold)
    rect rgb(240, 248, 255)
        Note over Pre,DB: Patrón Protection Proxy: Rate Limit de Borde, Autenticación y Hold Idempotente
        Pre->>Pre: checkIpLimit(req) — 300 req/min por IP en memoria local (tope MAX_MEMORY_ENTRIES = 10000, 0 comandos Upstash), montado en index.js sobre /api (incl. /api/v1 y /api/auth/session), /v1 y /mcp/rags
        alt req.ip superó 300 req/min
            Pre-->>Client: 429 Too Many Requests (rate_limit_exceeded)
        else Dentro de límite IP
            Pre->>V1RL: checkV1Limit(req) — ventana fija atómica (Lua INCR + EXPIRE en 1 RTT vía incrementWindowAtomic), prefix 'v1' -> ratelimit:v1:<ip>, 60 req/min
            alt Límite v1RateLimiter excedido (> 60 req/min)
                V1RL-->>Client: 429 Too Many Requests (rate_limit_exceeded)
            else Dentro de límite /v1
                V1RL->>Proxy: verifyRateLimitAndApiKey(headers)
                Proxy->>KeyEnt: findByHash(sha256(rawApiKey))
                KeyEnt->>DB: findApiKeyByHash(sha256(rawApiKey))
                DB-->>KeyEnt: keyRow
                KeyEnt->>KeyEnt: new(keyRow)
                KeyEnt-->>Proxy: keyRecord { user_id, rag_id, providerCredentials }
                alt API Key inválida o revocada
                    Proxy-->>Client: 401 Unauthorized (authentication_error)
                else API Key válida
                    alt Endpoint GET /v1/models (o GET /api/v1/models)
                        Proxy->>Ctrl: listAvailableModels(context)
                        Ctrl->>Reg: listModels(provider, ragId, ragSlug)
                        Reg-->>Ctrl: models[]
                        Ctrl->>Adapter: toOpenAIModelsList(models)
                        Adapter-->>Ctrl: { object: "list", data: models[] }
                        Ctrl-->>Proxy: modelsPayload
                        Proxy-->>Client: 200 OK { object: "list", data: models[] }
                    else Endpoint POST /v1/chat/completions (o POST /api/v1/chat/completions)
                        Proxy->>RagRepo: findByIdForInference(ragId)
                        RagRepo->>DB: selectRagForInference(ragId)
                        DB-->>RagRepo: ragRow (incl. storage_tier)
                        RagRepo->>RagEnt: new(ragRow)
                        RagRepo-->>Proxy: ragNode
                        Proxy->>CfgRepo: findByRagId(ragId)
                        CfgRepo->>DB: selectRagConfigByRagId(ragId)
                        DB-->>CfgRepo: cfgRow
                        CfgRepo->>CfgEnt: new(cfgRow)
                        CfgRepo-->>Proxy: ragConfig (pricingModel, pricePerCall)
                        opt pricingModel === 'paid'
                            Proxy->>Proxy: acquireEscrowHold(context, idempotencyKey)
                            Proxy->>EscEnt: createHold(userId, estimatedCents, ragId, desc, idempotencyKey)
                            EscEnt->>DB: rpcCreateEscrowHold(userId, estimatedCents, ragId, desc, idempotencyKey)
                            alt Saldo insuficiente (INSUFFICIENT_FUNDS)
                                DB-->>EscEnt: error("INSUFFICIENT_FUNDS")
                                EscEnt-->>Proxy: error("INSUFFICIENT_FUNDS")
                                Proxy-->>Client: 402 Payment Required (insufficient_quota)
                            else Hold creado
                                DB-->>EscEnt: holdRow
                                EscEnt->>EscEnt: new(holdRow)
                                EscEnt-->>Proxy: holdRecord
                            end
                        end
                    end
                end
            end
        end
    end

    %% Fase 2: Adapter + Strategy (SSE vs JSON)
    rect rgb(245, 255, 245)
        Note over Proxy,ExtLLM: Patrones Adapter + Strategy: Traducción OpenAI y Entrega SSE/JSON
        Proxy->>Ctrl: executeChatCompletion(request, context)
        Ctrl->>Adapter: toInternalInferenceRequest(openAiBody, context)
        Adapter-->>Ctrl: { isRagModel, baseModel, routeProvider, userMessage, stream }

        alt stream === true (SSEStreamStrategy)
            Ctrl->>Strat: executeAndDeliver(res, req, targetCall, Adapter, model)
            Strat->>Strat: startKeepAlivePing(res)
            alt isRagModel && ragId
                Strat->>InfSvc: chat(ragId, userMessage, baseModel, apiKey, routeProvider, userId, { onToken, signal })
                InfSvc->>ExecCtx: fromLoaded(ragNode, ragConfig) (0 queries a BD)
                ExecCtx->>Router: buildCredentials(dbEngine, ragConfig, ragNode)
                Router-->>ExecCtx: storeCredentials (aura_personal | render_community | byodb)
                ExecCtx->>EmbRes: resolveEmbeddingSpec(ragConfig, ragNode)
                EmbRes-->>ExecCtx: embeddingSpec { provider, model, apiKey, isLocal }
                ExecCtx-->>InfSvc: ctx { dbEngine, storageTier, storeCredentials, embedding }
                Note over InfSvc: storage_tier='aura_personal': subsidio DEEPSEEK_API_KEY con descuento por cada iteración ReAct y cierre degradado controlado (BYOK en render_community/byodb). Vectoriza edge-ai (Xenova/multilingual-e5-small 384d) vía cola LLMHelper (priority='query', concurrencia 1, single-flight inFlightEmbeddings con role en la clave y waiters independientes AbortSignal/timeout, resolveEdgeModelName via getModelConfig('edge-ai', raw), M1/M3). Neo4j: caché SHOW INDEXES (invalidada en errores de índice), SAFE_INDEX_NAME_RE, driverCache LRU+TTL con refcount activeSessions (incl. runReadOnlyQuery/verifyConnection), timeout 8000 ms en vectorSearch (corta fallback coseno si expira) | Pinecone: frequency_level $ne 0. Fallback Cypher→Vector emite log Pino + metadata.retrieval (M7).
                Note over InfSvc: Fase 1 (presupuesto ReAct por iteración): ReActInferenceTemplate descuenta 1 unidad subsidiada en iter = 0 (al inicio, fail-fast), 1 unidad por cada iteración adicional (iter > 0) y 1 unidad para la llamada final forzada, si el cupo se agota devuelve HTTP 200 con respuesta degradada (budgetDegraded = true) sin lanzar excepción
                Note over InfSvc: Caché ragQueryCacheService: getOrComputeEmbedding (TTL 3600 s) y getOrComputeContext (TTL 120 s) en Upstash Redis antes de invocar LLMHelper / VectorDB
                Note over InfSvc: DT22: el Gateway /v1 y /api/v1 no expone ni inyecta preComputedEmbedding desde el body OpenAI (solo cableado en CU12 MCP search_context)
                Note over InfSvc,Obs: Fase 1/3: cuando budgetDegraded = true o skipObservation = true, no se invoca ObservationRecorderService.recordFromRagChat(...), por lo que la consulta no contamina utility_signals ni pending_knowledge_items
                loop Por cada token emitido
                    InfSvc-->>Strat: onToken(token)
                    Strat->>Adapter: toOpenAIStreamChunk(model, token)
                    Adapter-->>Strat: chat.completion.chunk
                    Strat-->>Client: data: {chunk}\n\n
                end
            else Modelo base directo
                Strat->>LLM: deepseekChatStream('', userMessage, opts)
                LLM->>ExtLLM: chatStream(prompt, opts)
                ExtLLM-->>Strat: tokens
            end
            opt Cliente aborta conexión (req close)
                Strat->>Obs: recordFromRagChatAborted({ entryPoint: 'openai_compat', userId, message }, ragId)
                Obs->>ObsEnt: create(record)
                ObsEnt->>DB: insertObservation(record)
                DB-->>ObsEnt: obsRow
                ObsEnt->>ObsEnt: new(obsRow)
                ObsEnt-->>Obs: observationEntity
            end
            Strat-->>Ctrl: outcome { emittedChars, hasErrorOccurred, contextTokensUsed }
        else stream === false (JSONResponseStrategy)
            Ctrl->>Strat: executeAndDeliver(res, req, targetCall, Adapter, model)
            Strat->>InfSvc: chat(...) o LLMHelper.deepseekChat(...)
            InfSvc-->>Strat: resultAnswer
            Strat->>Adapter: toOpenAIChatCompletion(model, resultAnswer, totalTokens)
            Adapter-->>Strat: chat.completion JSON
            Strat-->>Client: 200 OK chat.completion
            Strat-->>Ctrl: outcome { emittedChars, hasErrorOccurred: false }
        end
        Ctrl-->>Proxy: outcome
    end

    %% Fase 3: Liquidación o Reembolso en Escrow
    rect rgb(255, 248, 240)
        Note over Proxy,DB: Liquidación Atómica o Reembolso en Escrow
        opt holdRecord !== null
            Proxy->>Proxy: finalizeEscrow(holdRecord, outcome, context)
            alt hasErrorOccurred && emittedChars === 0
                Proxy->>EscEnt: refundHold(holdRecord.id)
                EscEnt->>DB: refundEscrowHold(holdRecord.id)
                DB-->>EscEnt: refundedRow
                EscEnt->>EscEnt: new(refundedRow)
                EscEnt-->>Proxy: refundedHold
            else Inferencia exitosa
                Proxy->>Badge: resolveFeeBreakdown(grossCostCents, { creatorId, consumerId })
                Badge-->>Proxy: { consumerChargeCents, platformFeeCents }
                Proxy->>EscEnt: settleHoldWithFee(holdId, realCostCents, ragId, feeCents)
                EscEnt->>DB: rpcSettleEscrowWithFee(holdId, realCostCents, ragId, feeCents)
                DB-->>EscEnt: settledRow
                EscEnt->>TxEnt: new(settledRow)
                EscEnt-->>Proxy: settledHold
            end
        end
    end
```

### 5.1 Niveles de Seguridad Transaccional (ACID y Cerramiento)

| Transacción / Operación | Cerramiento (*Locking*) | Aislamiento (ANSI SQL) | Consistencia | Durabilidad | Atomicidad |
| :--- | :--- | :--- | :--- | :--- | :--- |
| **Retención idempotente en escrow (`createHold`)** | Nivel de **fila** (`FOR UPDATE` en `users` + `UNIQUE` sobre `Idempotency-Key` en `escrow_holds`) | **Read Committed** (default PostgreSQL) | **Fuerte (Strong)** | **Síncrona / Estricta (Strict)** | RPC `atomic_create_escrow_hold`: verifica saldo, retiene monto estimado en `escrow_holds` y registra débito sin duplicar cargos ante reintentos con la misma `Idempotency-Key`. |
| **Liquidación o reembolso final de escrow** | Nivel de **fila** (`FOR UPDATE` sobre `escrow_holds` y `users`) | **Read Committed** (default PostgreSQL) | **Fuerte (Strong)** | **Síncrona / Estricta (Strict)** | RPC `atomic_settle_chat_escrow_with_fee` (liquida costo real, comisión `BadgeService`, crédito al creador y asiento en `transactions`) o `refundEscrowHold` automático si `hasErrorOccurred && emittedChars === 0`. |
| **Registro de uso de API Key (`api_key_usage_logs`)** | Nivel de **fila** (`INSERT` en `api_key_usage_logs` / `UPDATE last_used_at` en `consumer_api_keys`) | **Read Committed** (default PostgreSQL) | **Eventual (Eventual)** respecto al stream de respuesta | **Asíncrona / Relajada (Relaxed)** | Inserción individual de métricas de consumo por invocación `/v1` sin bloquear la entrega SSE/JSON. |
| **Observabilidad de aborto / inferencia (`observation_records`)** | Nivel de **fila** (`INSERT` en `observation_records`) | **Read Committed** (default PostgreSQL) | **Eventual (Eventual)** | **Asíncrona / Relajada (Relaxed)** | `ObservationRecorderService` (`recordFromRagChatAborted`) persiste telemetría *fire-and-forget* (omitida si `budgetDegraded = true` o `skipObservation = true`). |
| **Rate limiting `/v1` y cachés de inferencia/API Key** | **Sin bloqueo BD** (script Lua en Redis para `ratelimit:v1:<ip>`, `ragQueryCacheService` y caché API key TTL 60 s; RAM en `ipPreLimiter`) | N/A (Redis / memoria local) | **Eventual (Eventual)** (embeddings TTL 3600 s, contexto TTL 120 s, API key TTL 60 s) | **En Memoria (No Durability)** | Script Lua `INCR + EXPIRE` atómico en 1 RTT en Upstash Redis (`60 req/min`); `ipPreLimiter` (`300 req/min`) y *single-flight* `inFlightEmbeddings` en memoria local. |

---

> [!NOTE]
> **Postcondición y Trazabilidad de Estereotipos**:
> - **`<<boundary>>`**: `OpenAIClient`, `Database`, `ExternalLLMProvider`.
> - **`<<interface>>`**: `IGatewayTarget`, `IResponseDeliveryStrategy`.
> - **`<<control>>`**: `control_GatewayOpenAICompatible` (fabricación pura), `ipPreLimiter`, `v1RateLimiter`, `GatewayProtectionProxy`, `RagNodeRepository`, `RagConfigRepository`, `RagExecutionContext`, `Neo4jTenantRouter`, `EmbeddingConfigResolver`, `OpenAICompatibilityAdapter`, `SSEStreamStrategy`, `JSONResponseStrategy`, `ModelRegistry`, `RagInferenceService`, `LLMHelper`, `BadgeService`, `ObservationRecorderService`.
> - **`<<entity>>`**: `User`, `ConsumerApiKey`, `RagNode`, `RagConfig`, `EscrowHold`, `Transaction`, `ObservationRecord`.

---

## 6. Persistencia, Infraestructura y Recursos

### 6.1 Tablas y RPCs Afectadas
- **Tablas:** `consumer_api_keys` (lookup por `api_key_hash`), `rag_nodes`, `rag_configs`, `users`, `escrow_holds`, `transactions`, `observation_records`.
- **RPCs atómicas:** `atomic_create_escrow_hold`, `atomic_settle_chat_escrow_with_fee` (vía `EscrowHold.settleHoldWithFee`).
- **Modelos relacionados:** [DER_01_Identidad_Billetera_PayPal](../D_entidad_Relacion/DER_01_Identidad_Billetera_PayPal.md), [DER_02_Nodos_RAG_Config_Fuentes_Ingesta](../D_entidad_Relacion/DER_02_Nodos_RAG_Config_Fuentes_Ingesta.md), [DER_04_Aprendizaje_Continuo_Utility_Ledger](../D_entidad_Relacion/DER_04_Aprendizaje_Continuo_Utility_Ledger.md) y [D_Entidad_Relacion](../D_entidad_Relacion/D_Entidad_Relacion.md).

### 6.2 Infraestructura y Nodos de Hardware

| Nodo de Hardware | Rol en CU11 | Parámetro / Restricción Clave |
| :--- | :--- | :--- |
| **[02_Vercel_Edge_CDN](../Recursos_hardware/02_Vercel_Edge_CDN.md)** | Proxifica `/v1/*` y `/api/v1/*` cuando el tráfico entra por el dominio principal. | Streaming SSE continuo con keep-alive `: ping\n\n` cada `5 s`. |
| **[03_Render_Backend_API_Workers](../Recursos_hardware/03_Render_Backend_API_Workers.md)** | Ejecuta `GatewayProtectionProxy`, `OpenAICompatibilityAdapter`, `RagInferenceService`, `SSEStreamStrategy` y cola ONNX. | Concurrencia `1` ONNX, `EDGE_AI_ONNX_THREADS=1`, `driverCache` LRU `15` / TTL `30 min`; `inferenceContextCache.js` en RAM local (`maxSize: 200`, `ttlMs: 30s`, `0` PostgREST / `0` Redis `*_enc` en HIT, `D17`); sin `store.verifyConnection` en `VectorRetrievalStrategy.retrieve` (`D10`); cierre ordenado de streams SSE `/v1/chat/completions` vía `SSEStreamStrategy.closeAllActiveStreams()` en `gracefulShutdown` (`D11`). |
| **[04_Render_Neo4j_Community_Docker](../Recursos_hardware/04_Render_Neo4j_Community_Docker.md)** | Recuperación grafo/vectorial para `render_community`. | `vectorSearch` timeout `8000 ms`, caché `SHOW INDEXES` TTL `5 min`. |
| **[05_Upstash_Redis](../Recursos_hardware/05_Upstash_Redis.md)** | `v1RateLimiter` (`ratelimit:v1:<ip>`) y caché `ragQueryCacheService`. | `getOrComputeEmbedding` TTL `3600 s`, `getOrComputeContext` TTL `120 s`; `60 req/min` por IP. |
| **[06_Supabase_Cloud](../Recursos_hardware/06_Supabase_Cloud.md)** | Auth por `api_key_hash` (sin fallback legacy `.eq('api_key', ...)`, `D21`), `rag_nodes`, `rag_configs`, escrow y `observation_records`. | `RagExecutionContext.fromLoaded` (**0 queries extra** en *hot-path*) e `inferenceContextCache.js` (**0 queries PostgREST** en HIT, `D17`). |
| **[07_Neo4j_AuraDB_Personal_y_BYODB](../Recursos_hardware/07_Neo4j_AuraDB_Personal_y_BYODB.md)** | Recuperación para `aura_personal` y `byodb`. | Timeout lectura `8000 ms`, pool `20`. |
| **[08_Pinecone_Cloud_BYODB](../Recursos_hardware/08_Pinecone_Cloud_BYODB.md)** | Búsqueda vectorial BYODB aislada por `namespace = ragId`. | Filtro `{ frequency_level: { $ne: 0 } }`. |
| **[09_Servicios_Externos_APIs](../Recursos_hardware/09_Servicios_Externos_APIs.md)** | Proveedores LLM externos (`DEEPSEEK_API_KEY` subsidiada o BYOK). | Descuento unitario en `iter=0`, `iter>0` y llamada final forzada; timeouts duros en `services/llm/shared.js` (`LLM_REQUEST_TIMEOUT_MS=45000`, máx. 1 retry; `LLM_STREAM_IDLE_TIMEOUT_MS=30000` en `fetchStream`; propagación `AbortSignal` con 0 retries, `D10`). |

- **Flujos transversales:** [DS_Borde_HTTP_y_RateLimit](../diagramas_de_secuencia/DS_Borde_HTTP_y_RateLimit.md) (`ipPreLimiter` + `v1RateLimiter` + `solertisKeyAuth`).
