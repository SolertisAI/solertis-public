relacionado con
- [D_CU](../D_CU.md)
- [CU_Actor_02_Consumidor_Agente](CU_Actor_02_Consumidor_Agente.md)
- [DER_02_Nodos_RAG_Config_Fuentes_Ingesta](../D_entidad_Relacion/DER_02_Nodos_RAG_Config_Fuentes_Ingesta.md)
- [DER_01_Identidad_Billetera_PayPal](../D_entidad_Relacion/DER_01_Identidad_Billetera_PayPal.md)
- [DER_04_Aprendizaje_Continuo_Utility_Ledger](../D_entidad_Relacion/DER_04_Aprendizaje_Continuo_Utility_Ledger.md)
- [DER_07_Grafo_Vectores_Neo4j](../D_entidad_Relacion/DER_07_Grafo_Vectores_Neo4j.md)

# Arquitectura y Diseño CU08: Consulta Chat RAG (híbrida Grafo-Vector + ReAct)

---

## 1. Ficha Funcional

| Campo | Especificación |
| :--- | :--- |
| **Objetivo** | Permitir a un consumidor consultar un nodo RAG mediante chat web con recuperación híbrida (Cypher + búsqueda vectorial), bucle agéntico ReAct (máx. 3 iteraciones + llamada final forzada), streaming SSE en tiempo real y liquidación atómica vía escrow. |
| **Actores** | **Iniciador:** Consumidor (`[CU_Actor_02_Consumidor_Agente](CU_Actor_02_Consumidor_Agente.md)`) desde `ChatWebUI`.<br>**Secundarios:** `ExternalVectorDB` (Neo4j/Pinecone), `ExternalLLMProvider`, `ExternalToolEndpoint`, `Database`. |
| **Precondiciones** | 1. Consumidor autenticado vía JWT o `X-API-Key` válida (en modo anónimo el chat está bloqueado y devuelve `401 Unauthorized` conforme a la política de solo lectura estricta).<br>2. Nodo RAG existente y accesible (`public` o del creador).<br>3. Si `pricingModel === 'paid'`, saldo suficiente para el *hold* en escrow.<br>4. Credenciales LLM válidas: `api_key_enc` cifrada por el creador en `rag_configs.advanced.inferenceModel` o BYOK del consumidor (`consumerApiKey`), sin ningún subsidio ni lectura de `process.env`. |
| **Postcondiciones** | Respuesta emitida por SSE (`text/event-stream`), contexto verificado (`UtilityLedgerService`), escrow liquidado o reembolsado atómicamente y observación asíncrona registrada en `observation_records`. |

### Flujo Principal
1. `ChatWebUI` envía `POST /api/rags/:id/chat` (o su alias por slug `POST /api/r/:slug/chat`) con `X-Idempotency-Key` y abre el stream SSE.
2. `ipPreLimiter`, `chatRateLimiter` y `ragTenantQueryLimiter` (compartiendo el mismo bucket por `rag_id` tras resolver el slug) validan los límites de tráfico; `AuthMiddleware` resuelve la identidad (`callerUserId`) y rechaza peticiones anónimas con `401 Unauthorized`.
3. `control_ConsultarChatRAG` carga `RagNode` y `RagConfig` desde repositorios dedicados y, si el nodo es de pago, crea un *hold* idempotente vía `EscrowService.createIdempotentHold`.
4. `ReActInferenceTemplate` resuelve credenciales de forma igualitaria para todos los nodos (BYOK del consumidor o `api_key_enc` del creador), aplica el límite diario por usuario (`enforceUserDailyChatLimit`, configurable en Danger Zone vía `advanced.dailyChatLimitPerUser`, **exclusivamente en `entryPoint === 'chat_web'`** y nunca en API Gateway), carga `Skill` y `Tool`, y delega la recuperación a `IContextRetrievalStrategy` (`CypherRetrievalStrategy` con fallback automático a `VectorRetrievalStrategy`).
5. En `VectorRetrievalStrategy`, se vectoriza la consulta en servidor (`ragQueryCacheService.getOrComputeEmbedding` + cola ONNX `LLMHelper` o proveedor remoto) y se consulta `ExternalVectorDB`. *(Nota: el parámetro `preComputedEmbedding` no está expuesto en `POST /api/rags/:id/chat`; el offload de embeddings desde navegador está registrado como deuda técnica **DT22** en `[Deudas_Tecnicas](../Deudas_Tecnicas.md)`, estando cableado actualmente solo en CU12 MCP `search_context`.)*
6. El bucle ReAct ejecuta hasta 3 iteraciones de razonamiento/herramientas (`ToolExecutionFacade.executeTool`) más una llamada final forzada, emitiendo tokens vía `SSEStreamObserver`.
7. `UtilityLedgerService` construye `retrieved_context`, `EscrowService` liquida el *hold* con `BadgeService` y `ObservationRecorderService` persiste la observación asíncrona con `metadata.retrieval`.

### Flujos Alternativos y Errores

| Escenario / Condición | Actor / Componente | Respuesta HTTP | Acción del Sistema |
| :--- | :--- | :---: | :--- |
| Sesión anónima / sin credenciales (Modo Invitado) | `AuthMiddleware` / `control_ConsultarChatRAG` | `401 Unauthorized` | Rechaza el chat en `POST /api/rags/:id/chat`, `POST /api/rags/chat` y `POST /api/r/:slug/chat` (política de solo lectura estricta). |
| Saldo insuficiente en `pricingModel === 'paid'` | `EscrowService` | `402 Payment Required` | Rechaza la retención en escrow antes de iniciar inferencia. |
| Límite de tasa excedido | `ipPreLimiter` / `chatRateLimiter` / `ragTenantQueryLimiter` | `429 Too Many Requests` | Corta la petición antes de consultar GoTrue/BD. |
| Cola ONNX saturada (`EMBEDDING_QUEUE_TIMEOUT`) | `LLMHelper` | `503 Service Unavailable` | Aborta la espera de embedding local tras exceder `15 s` sin bloquear el event loop. |
| `holdResult.already_processed` (idempotencia) | `EscrowService` | `200 OK` | Devuelve `response_payload` cacheado sin nuevo cobro. |
| `holdResult.in_progress` | `EscrowService` | `409 Conflict` | Evita doble ejecución concurrente. |
| `0` resultados o error Cypher (`M7`) | `CypherRetrievalStrategy` | `200 OK` (stream) | Emite `opts.onRetrievalMeta(...)` y hace fallback a `VectorRetrievalStrategy`. |
| Cupo diario de Chat Web por usuario excedido (`dailyChatLimitPerUser`) | `ReActInferenceTemplate` | `429 Too Many Requests` | Rechaza con `USER_DAILY_CHAT_LIMIT_EXCEEDED` solo en `chat_web` cuando consume tokens del creador (no afecta BYOK, al propio creador ni al API Gateway). |
| Timeout HTTP/stream LLM (`45s` / `30s` idle) o `AbortSignal` | `services/llm/shared.js` | Error SSE / `504` | `LLM_REQUEST_TIMEOUT_MS=45000` (máx. 1 reintento en timeout, 0 en aborto `opts.signal`); `LLM_STREAM_IDLE_TIMEOUT_MS=30000` por chunk en `fetchStream` con cancelación del `reader` y limpieza de timers (`D10`). |
| Inactividad SSE cliente (`45s`) o EOF prematuro sin `event: complete` / `data: [DONE]` | `ragService.ts` / `useChat.ts` | `STREAM_TRUNCATED` (UI) | Watchdog reiniciado en cada chunk crudo (incl. `: ping\n\n`); ante corte/truncado emite `STREAM_TRUNCATED`, avisa en UI y no guarda respuestas parciales truncadas como definitivas (`D10`). |

### Reglas de Negocio Clave
- **Modo Anónimo (solo lectura estricta):** Ni `POST /api/rags/:id/chat` ni `POST /api/r/:slug/chat` admiten ejecución anónima; toda invocación sin JWT ni `X-API-Key` válida responde `401 Unauthorized`.
- **Igualdad de Nodos y Cero Subsidio por `.env`:** Ningún nodo lee claves LLM desde `process.env`; todos los nodos (`byodb` y `render_community`) usan `api_key_enc` cifrada del creador o BYOK del consumidor (`consumerApiKey`).
- **Límite Diario por Usuario en Chat Web (`dailyChatLimitPerUser`):** Configurable por cada creador en `DangerZone` (`0` = sin límite). Protege los tokens del creador en `entryPoint === 'chat_web'` (`chat:daily_user:<ragId>:<userId>:<fecha>`), eximiendo siempre al dueño del nodo, a consultas con BYOK del visitante y a cualquier consumo por API Gateway (`/v1` o `sk-rag-...`).
- **Cobro de herramientas MCP en ReAct:** `ToolExecutionFacade.executeTool` recibe `callerUserId` para imputar el pago de herramientas MCP comunitarias al consumidor o al dueño según corresponda, y `ChatWebUI` muestra `showPaidMcpWarningBadge(communityMcpTools)` cuando aplica.
- **Offload de embeddings (`DT22`):** `POST /api/rags/:id/chat` y `POST /api/r/:slug/chat` no aceptan `preComputedEmbedding` en el body; el soporte en `VectorRetrievalStrategy` solo está cableado en CU12 (`search_context`) y su exposición en Chat Web es una mejora pendiente registrada como **DT22** (`[Deudas_Tecnicas](../Deudas_Tecnicas.md)`).
- **Hardening BYOK, BYODB e Identidad (Fase 1, 2026-12-30):**
  - `useChat.ts` mantiene `consumerApiKey` BYOK exclusivamente en memoria React (`useState("")`), persistiendo solo `{ provider, model }` en `localStorage["solertis_consumer_<nodeId>"]` y purgando cualquier `apiKey` legada al montar (`D04`).
  - `Neo4jTenantRouter` / `Neo4jHelper` validan endpoints BYODB en 2 capas (sync + `verifyByodbEndpointAsync` con caché DNS 60s) antes de abrir sesiones Bolt (`D02`).
  - `control_ConsultarChatRAG` usa precedencia `req.user?.id || req.user?.sub` sobre el objeto `req.user` sellado por `authorize.js` (`D01`).
- **Resiliencia LLM/SSE, Hot-Path Limpio, Hooks Reactivos y Cierre Ordenado (Fase 2, `D10`, `D11`, `D14`, 2026-12-30):**
  - **Timeouts duros y propagación de `AbortSignal` (`services/llm/shared.js`, `D10`):** `LLM_REQUEST_TIMEOUT_MS=45000` (máx. 1 reintento ante timeout, 0 reintentos ante aborto de `opts.signal` propagado desde `deepseek.js`, `claude.js` y `gemini.js`) y `LLM_STREAM_IDLE_TIMEOUT_MS=30000` por chunk en `fetchStream` con cancelación explícita del `reader` y limpieza de timers.
  - **Retiro de `verifyConnection` en el hot-path (`RetrievalStrategies.js`, `D10`):** `VectorRetrievalStrategy.retrieve` elimina `store.verifyConnection` del camino crítico de recuperación por consulta.
  - **Watchdog SSE y detección de truncado en cliente (`ragService.ts` / `useChat.ts`, `D10`):** `chatStream` mantiene un watchdog de inactividad de `45s` reiniciado en cada chunk crudo (incluyendo heartbeats `: ping\n\n` durante iteraciones ReAct), detecta EOF prematuro sin `event: complete` ni `data: [DONE]` lanzando `STREAM_TRUNCATED`, y `useChat.ts` muestra aviso en UI sin persistir respuestas parciales truncadas como definitivas.
  - **Catálogo reactivo y cierre ordenado de streams (`D14`, `D11`):** `chat-view.tsx` consume `modelRegistry` bajo demanda vía hooks reactivos `useProviderOptions()` / `useProviderModelIds()`; durante `gracefulShutdown` (`SIGTERM`/`SIGINT`), `ChatStreamSubject.closeAllActiveStreams()` cierra ordenadamente todos los streams SSE activos antes de desmontar dependencias.
- **Endurecimiento de Cypher Read-Only y Enrutamiento por Slug (Fase 3, `D06`, 2026-12-30):**
  - `CypherGeneratorService.js` migra a `Neo4jHelper.runReadOnlyQuery` (retorno `Array`, `defaultAccessMode: READ`, timeout `<= 10s`), bloquea `UNION`, `CALL`, operadores `OR` de nivel superior (profundidad `0` en `WHERE`) y tautologías (`OR true`, `OR 1=1`) permitiendo disyunciones agrupadas `WHERE d.rag_id = $ragId AND (a OR b)`, y aplica filtrado recursivo de `rag_id` post-ejecución.
  - `Neo4jTenantRouter` valida un slug seguro antes de ejecutar el fallback PostgREST `.or()`.

---

## 2. Contrato de Interfaz (API / Trigger)

| Aspecto | Detalle |
| :--- | :--- |
| **Endpoints HTTP** | `POST /api/rags/:id/chat` · `POST /api/rags/chat` · `POST /api/r/:slug/chat` (alias por slug; todos exigen autenticación y devuelven `401` en modo anónimo; streaming SSE `text/event-stream` o JSON síncrono) |
| **Entrada Clave** | **Headers:** `Authorization: Bearer <JWT>` o `X-API-Key: sk-rag-...`, `X-Idempotency-Key: <uuid>`.<br>**Body:** `{ message, history?, llmApiKey?, llmProvider?, stream? }`. *(No expone `preComputedEmbedding` — ver **DT22** en `[Deudas_Tecnicas](../Deudas_Tecnicas.md)`.)* |
| **Respuestas Esperadas** | `200 OK` (`text/event-stream` con tokens, `retrieved_context` y `paidMcpTools` o JSON) · `400 Bad Request` · `401 Unauthorized` (incl. modo anónimo) · `402 Payment Required` · `404 Not Found` · `409 Conflict` · `429 Too Many Requests` · `503 Service Unavailable` (`EMBEDDING_QUEUE_TIMEOUT`). |

---

## 3. Arquitectura y Patrones GoF

En este documento se presenta la arquitectura vigente implementada para el **Caso de Uso 08**, aplicando el patrón **BCE (Boundary-Control-Entity)**, **Fabricación Pura (GRASP)** y **Patrones de Diseño GoF (Gamma et al.)** tras haber resuelto el diagnóstico histórico pre-Fase 4 sobre el antiguo `RagChatController` monolítico (hoy `RagChatController.js` solo tiene 56 líneas y delega directamente en `controlConsultarChatRAG` / `control_ConsultarChatRAG`), desacoplando `RagInferenceService`, habilitando streaming SSE en el chat web (resolviendo **DT9**) y aislando las estrategias de recuperación híbrida (mitigando **DT1**):
- **`<<boundary>>`**: Interfaz de chat web (`ChatWebUI`), persistencia transaccional (`Database`), motores vectoriales/grafo externos (`ExternalVectorDB`), proveedores LLM (`ExternalLLMProvider`) y endpoints de herramientas externas (`ExternalToolEndpoint`).
- **`<<control>>`**: Controlador de caso de uso de fabricación pura (`control_ConsultarChatRAG`), middlewares de borde y tráfico (`ipPreLimiter`, `AuthMiddleware`), repositorios de acceso (`RagNodeRepository`, `RagConfigRepository`), plantilla de inferencia ReAct (`ReActInferenceTemplate`), fachada de contexto multi-tenant (`RagExecutionContext`, `Neo4jTenantRouter`, `EmbeddingConfigResolver`), estrategias de recuperación (`CypherRetrievalStrategy`, `VectorRetrievalStrategy`), cola local ONNX (`LLMHelper`), emisor de eventos SSE (`ChatStreamSubject`), servicios de escrow (`EscrowService`), verificación (`UtilityLedgerService`), comisiones (`BadgeService`) y auditoría (`ObservationRecorderService`).
- **`<<interface>>`**: Abstracciones polimórficas `IContextRetrievalStrategy`, `IChatStreamObserver` e `IVectorStore`.
- **`<<entity>>`**: Entidades de dominio `User`, `RagNode`, `RagConfig`, `Skill`, `Tool`, `EscrowHold`, `Transaction` y `ObservationRecord`.

| Patrón GoF | Categoría | Responsabilidad arquitectónica que resuelve | Aplicación en la arquitectura actual |
| :--- | :--- | :--- | :--- |
| **Template Method** | Comportamiento | `RagInferenceService.chat` mezcla en un único método estático la resolución de credenciales agnósticas, carga de skills/tools, recuperación de contexto, el bucle ReAct (máx. 3 iteraciones) y la emisión de chunks con `setImmediate`. | **`ReActInferenceTemplate`** define el esqueleto fijo de inferencia (`executeInference()`): `resolveModelCredentials(config, consumerOpts, rag)` (diferenciando subsidio de plataforma con `DEEPSEEK_API_KEY` + `enforceSubsidizedLlmBudget()` al inicio —*fail-fast* antes de tocar Neo4j/embeddings— únicamente para `rag.storage_tier === 'aura_personal'` frente a BYOK obligatorio en `render_community` y `byodb`) $\to$ `loadCapabilities()` $\to$ `retrieveContext()` (recibe metadatos de recuperación vía `opts.onRetrievalMeta` y los fusiona en `metadata.retrieval` sin mutar `opts.ctx.metadata` — M7) $\to$ `runReActLoop()` (descontando presupuesto LLM subsidiado por **cada iteración adicional del bucle ReAct**, incluyendo la llamada final forzada, con **cierre degradado controlado** si el cupo se agota a mitad del bucle tras haber ejecutado herramientas) $\to$ `emitAndRecord()`. Permite variar la recuperación o el canal de salida sin duplicar el bucle ReAct. |
| **Strategy** | Comportamiento | `RagInferenceService.retrieveRagContext` usa condicionales `if/else` rígidos para decidir entre `CypherGeneratorService` y búsqueda vectorial, dificultando incorporar nuevos motores como Qdrant o particionamiento Neo4j Fabric (**DT1**). | **`IContextRetrievalStrategy`** con implementaciones intercambiables: **`CypherRetrievalStrategy`** (respaldada por `CypherGeneratorService.js` endurecido sobre `Neo4jHelper.runReadOnlyQuery` — retorno `Array`, `defaultAccessMode: READ`, timeout `<= 10s`, bloqueo de `UNION`/`CALL`/`OR` en profundidad `0` de `WHERE` y tautologías `OR true`/`OR 1=1`, disyunciones agrupadas `WHERE d.rag_id = $ragId AND (a OR b)` permitidas y filtrado recursivo post-ejecución de `rag_id`, `D06` — con fallback automático a `VectorRetrievalStrategy` ante `zero_results` o `cypher_error`, emitiendo telemetría estructurada Pino `(obj, msg)` y callback `opts.onRetrievalMeta` — M7) y **`VectorRetrievalStrategy`** (apoyada en `IVectorStore` / `VectorStoreFactory`, vectorizando consultas en backend con `role: 'query'` — M3 — vía la **cola de prioridad de `LLMHelper`** con `priority: 'query'`, concurrencia `1`, *single-flight dedup* mediante `inFlightEmbeddings`, timeout de cola `15 s` y runtime ONNX acotado sobre el único modelo Edge `Xenova/multilingual-e5-small` con `EDGE_AI_ONNX_THREADS=1`, TTL `300s` y `dispose()` idempotente — M1; el soporte interno de `preComputedEmbedding` no está expuesto en CU08 — ver **DT22** —; respaldado por optimizaciones en `IVectorStore`: caché de `SHOW INDEXES` con TTL 5 min, `driverCache` LRU+TTL con `activeSessions` refcount y timeout explícito `8000 ms` en `vectorSearch()` para Neo4j, y filtro `{ frequency_level: { $ne: 0 } }` en Pinecone Serverless). Ambas construyen su contexto en el *hot-path* con `RagExecutionContext.fromLoaded(rag, config)` (**0 queries adicionales a BD**). |
| **Facade / Factory Method** | Estructural / Creacional | La resolución de credenciales multi-tenant Neo4j/Pinecone y la detección del proveedor de embeddings (incluyendo modelos locales `edge-ai` / `Xenova/*`) estaban dispersas y producían fallbacks rotos a `'gemini'` con API key vacía. | **`RagExecutionContext.fromLoaded(rag, config)`** (puro, 0 queries a BD en el *hot-path*) centraliza el enrutamiento multi-tenant vía **`Neo4jTenantRouter`** (`buildCredentials(dbEngine, config, rag)` / `resolveCredentials` según `storage_tier`: `aura_personal` \| `render_community` \| `byodb`, validando slug seguro antes del fallback PostgREST `.or()`, `D06`) y la especificación de embeddings vía **`EmbeddingConfigResolver.resolveEmbeddingSpec(config, rag)`** (soporte nativo para `edge-ai` con **`Xenova/multilingual-e5-small`** de 384d como único modelo Edge vigente, rechazando modelos Edge retirados de distinta dimensión sin fallback erróneo a `'gemini'`). |
| **Observer / Stream** | Comportamiento | *(Diagnóstico histórico pre-Fase 4 — ya resuelto)*: El antiguo `RagChatController.chat` solo respondía con un `POST` JSON bloqueante (**DT9**); hoy `RagChatController.js` tiene 56 líneas y delega en `controlConsultarChatRAG`. | **`IChatStreamObserver`** y **`ChatStreamSubject`**: `RagInferenceService` notifica tokens incrementalmente (`onToken`, `onComplete`, `onError`). `SSEStreamObserver` escribe eventos SSE hacia `ChatWebUI`, mientras `BufferedJsonObserver` mantiene compatibilidad para clientes síncronos. |

> [!IMPORTANT]
> **Mitigación de Deudas Técnicas (DT1, DT7, DT9)**:
> - **DT9 (Resuelta)**: `ChatWebUI` y `control_ConsultarChatRAG` adoptan `SSEStreamObserver` para entregar tokens progresivamente vía `text/event-stream`.
> - **DT1 (Mitigada)**: Al encapsular la recuperación detrás de `IContextRetrievalStrategy` + `IVectorStore`, migrar índices vectoriales de alta escala a Pinecone/Qdrant manteniendo solo la topología en Neo4j no requiere modificar `control_ConsultarChatRAG` ni el bucle ReAct.
> - **DT7 (Alineación)**: `EscrowService` centraliza el uso de `atomic_create_escrow_hold` y `atomic_settle_chat_escrow_with_fee` (con `X-Idempotency-Key` y `response_payload` cacheado) exigiendo verificación de despliegue de RPCs en producción.

---

## 4. Diagrama de Clases

El diagrama mantiene una correspondencia estricta 1 a 1 con los métodos invocados en el diagrama de secuencia.

```mermaid
classDiagram
    class ChatWebUI {
        <<boundary>>
        +sendMessage(ragId, message, idempotencyKey)
        +openEventStream(request)
        +appendStreamToken(token)
        +showVerifiedContextBadge(retrievedContext)
        +showPaidMcpWarningBadge(communityMcpTools)
        +showError(message)
    }

    class Database {
        <<boundary>>
        +getUser(token)
        +findApiKeyByHash(hash)
        +selectRagForInference(ragIdOrSlug)
        +selectRagConfigByRagId(ragId)
        +findCapabilities(ragId)
        +rpcCreateEscrowHold(userId, amountCents, ragId, desc, idempotencyKey)
        +rpcSettleEscrowWithFee(holdId, realCostCents, ragId, feeCents, payload)
        +refundEscrowHold(holdId)
        +insertObservation(record)
    }

    class ExternalVectorDB {
        <<boundary>>
        +executeCypherQuery(credentials, query)
        +similaritySearch(credentials, embedding, ragId, topK)
    }

    class ExternalLLMProvider {
        <<boundary>>
        +createEmbedding(text, modelConfig)
        +chatWithTools(systemPrompt, messages, tools, opts)
    }

    class ExternalToolEndpoint {
        <<boundary>>
        +invokeTool(toolDef, args)
    }

    class ipPreLimiter {
        <<control>>
        +checkIpLimit(req)
        +applyChatRateLimit(req)
    }

    class AuthMiddleware {
        <<control>>
        +authenticateConsumer(headers, body)
    }

    class LLMHelper {
        <<control>>
        +getEmbedding(text, opts)
    }

    class control_ConsultarChatRAG {
        <<control>>
        -String ragId
        -UUID callerUserId
        -String idempotencyKey
        +ejecutarConsulta(requestContext, streamObserver)
        +gestionarRetencionEscrow(pricingModel, pricePerCall)
        +liquidarEscrowPostInferencia(holdRecord, result, pricePerCall)
    }

    class RagNodeRepository {
        <<control>>
        +findByIdForInference(ragIdOrSlug)
    }

    class RagConfigRepository {
        <<control>>
        +findByRagId(ragId)
    }

    %% Patrón Facade / Factory Method para contexto de ejecución multi-tenant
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

    %% Patrón Template Method
    class ReActInferenceTemplate {
        <<control>>
        #IContextRetrievalStrategy retrievalStrategy
        #ChatStreamSubject streamSubject
        +executeInference(rag, config, message, consumerOpts, opts)
        #resolveModelCredentials(config, consumerOpts, rag)
        #enforceSubsidizedLlmBudget(rag, llmCreds)
        #loadCapabilities(ragId)
        #retrieveContext(rag, config, message, llmCreds, opts)
        #runReActLoop(systemPrompt, message, tools, llmCreds)
        #emitCompletionAndRecord(result, ctx, ragId, retrievalMeta)
    }

    %% Patrón Strategy para recuperación híbrida
    class IContextRetrievalStrategy {
        <<interface>>
        +retrieve(rag, config, message, llmCreds, opts)
    }

    class CypherRetrievalStrategy {
        <<control>>
        -IContextRetrievalStrategy fallbackStrategy
        +retrieve(rag, config, message, llmCreds, opts)
    }

    class VectorRetrievalStrategy {
        <<control>>
        +retrieve(rag, config, message, llmCreds, opts)
    }

    class VectorStoreFactory {
        <<control>>
        +getVectorStore(dbEngine)
    }

    class IVectorStore {
        <<interface>>
        +verifyConnection(credentials)
        +retrieveContext(credentials, embedding, ragId, topK, textQuery)
    }

    %% Patrón Observer / Stream (resuelve DT9)
    class IChatStreamObserver {
        <<interface>>
        +onToken(token)
        +onComplete(result)
        +onError(error)
    }

    class SSEStreamObserver {
        <<control>>
        +onToken(token)
        +onComplete(result)
        +onError(error)
    }

    class BufferedJsonObserver {
        <<control>>
        +onToken(token)
        +onComplete(result)
        +onError(error)
    }

    class ChatStreamSubject {
        <<control>>
        -IChatStreamObserver[] observers
        +subscribe(observer)
        +notifyToken(token)
        +notifyComplete(result)
        +notifyError(error)
    }

    class EscrowService {
        <<control>>
        +createIdempotentHold(userId, amountCents, ragId, title, idempotencyKey)
        +settleHold(holdId, userId, realCostCents, ragId, feeCents, payload)
        +refundHoldSafely(holdId, settleFailed)
    }

    class ToolExecutionFacade {
        <<control>>
        +executeTool(toolDef, rawArgs, ragId, ownerId, callerUserId)
    }

    class UtilityLedgerService {
        <<control>>
        +buildRetrievedContext(ragId, context)
    }

    class BadgeService {
        <<control>>
        +resolveFeeBreakdown(grossCostCents, opts)
    }

    class ObservationRecorderService {
        <<control>>
        +recordFromRagChat(result, ctx, ragId)
    }

    class User {
        <<entity>>
        +UUID id
        +Numeric credits
        +new(data)
        +findById(userId)
    }

    class RagNode {
        <<entity>>
        +String id
        +UUID creator_id
        +String db_engine
        +String storage_tier
        +Integer top_k
        +Numeric price_per_call
        +new(data)
    }

    class RagConfig {
        <<entity>>
        +UUID id
        +String rag_id
        +String inference_model
        +String embedding_model
        +JSONB advanced
        +new(data)
    }

    class Skill {
        <<entity>>
        +UUID id
        +String name
        +String content
        +new(data)
        +findByRagId(ragId)
    }

    class Tool {
        <<entity>>
        +UUID id
        +String name
        +String mcp_url
        +new(data)
        +findByRagId(ragId)
    }

    class EscrowHold {
        <<entity>>
        +UUID id
        +Integer amount_cents
        +String status
        +String idempotency_key
        +JSONB response_payload
        +new(data)
        +createHold(userId, amountCents, ragId, desc, idempotencyKey)
        +settleHoldWithFee(holdId, realCostCents, ragId, feeCents, payload)
        +refundHold(holdId)
    }

    class Transaction {
        <<entity>>
        +UUID id
        +Integer amount
        +String type
        +new(data)
    }

    class ObservationRecord {
        <<entity>>
        +UUID id
        +String session_id
        +JSONB payload
        +new(data)
        +create(record)
    }

    %% Relaciones de control y fronteras
    ChatWebUI ..> ipPreLimiter : envia_peticion_chat
    ipPreLimiter ..> AuthMiddleware : delega_si_bajo_limite
    AuthMiddleware ..> Database : valida_jwt
    AuthMiddleware ..> control_ConsultarChatRAG : delega_consulta

    control_ConsultarChatRAG ..> RagNodeRepository : carga_nodo_inferencia
    control_ConsultarChatRAG ..> RagConfigRepository : carga_configuracion
    RagNodeRepository ..> RagNode : hidrata
    RagNodeRepository ..> Database : select_rag_nodes
    RagConfigRepository ..> RagConfig : hidrata
    RagConfigRepository ..> Database : select_rag_configs
    control_ConsultarChatRAG ..> EscrowService : gestiona_escrow
    control_ConsultarChatRAG ..> ReActInferenceTemplate : ejecuta_plantilla_react
    control_ConsultarChatRAG ..> UtilityLedgerService : construye_badge_verificacion
    control_ConsultarChatRAG ..> BadgeService : calcula_fee_plataforma
    EscrowService ..> EscrowHold : retiene_y_liquida
    EscrowService ..> Transaction : registra_asiento

    %% Relaciones Template Method, Strategy, Facade y Observer
    ReActInferenceTemplate ..> Skill : carga_skills
    ReActInferenceTemplate ..> Tool : carga_tools
    ReActInferenceTemplate --> IContextRetrievalStrategy : delega_recuperacion
    IContextRetrievalStrategy <|.. CypherRetrievalStrategy
    IContextRetrievalStrategy <|.. VectorRetrievalStrategy
    CypherRetrievalStrategy --> VectorRetrievalStrategy : fallbackStrategy
    CypherRetrievalStrategy ..> RagExecutionContext : fromLoaded_0_queries
    VectorRetrievalStrategy ..> RagExecutionContext : fromLoaded_0_queries
    RagExecutionContext ..> Neo4jTenantRouter : buildCredentials
    RagExecutionContext ..> EmbeddingConfigResolver : resolveEmbeddingSpec
    CypherRetrievalStrategy ..> ExternalVectorDB : ejecuta_cypher
    VectorRetrievalStrategy ..> VectorStoreFactory : solicita_store
    VectorStoreFactory ..> IVectorStore : retorna
    VectorRetrievalStrategy ..> LLMHelper : encola_embedding_edge_ai
    VectorRetrievalStrategy ..> ExternalLLMProvider : genera_embedding_remoto
    VectorRetrievalStrategy ..> ExternalVectorDB : busca_similitud

    ReActInferenceTemplate ..> ExternalLLMProvider : ejecuta_bucle_react
    ReActInferenceTemplate ..> ToolExecutionFacade : invoca_tools_mcp
    ToolExecutionFacade ..> ExternalToolEndpoint : ejecuta_llamada_externa
    ReActInferenceTemplate --> ChatStreamSubject : notifica_eventos
    ChatStreamSubject o-- IChatStreamObserver : observers
    IChatStreamObserver <|.. SSEStreamObserver
    IChatStreamObserver <|.. BufferedJsonObserver
    SSEStreamObserver ..> ChatWebUI : emite_sse
    ReActInferenceTemplate ..> ObservationRecorderService : registra_async
    ObservationRecorderService ..> ObservationRecord : persiste_observacion

    %% Dependencias de Entidades hacia Database
    User ..> Database : persiste_en
    RagNode ..> Database : persiste_en
    RagConfig ..> Database : persiste_en
    Skill ..> Database : persiste_en
    Tool ..> Database : persiste_en
    EscrowHold ..> Database : persiste_en
    Transaction ..> Database : persiste_en
    ObservationRecord ..> Database : persiste_en

    %% Relaciones entre entidades
    User "1" -- "*" EscrowHold : posee
    User "1" -- "*" Transaction : registra
    RagNode "1" *-- "1" RagConfig : configura
    RagNode "1" o-- "*" Skill : posee
    RagNode "1" o-- "*" Tool : equipa
    RagNode "1" -- "*" ObservationRecord : audita
```

---

## 5. Diagrama de Secuencia

```mermaid
sequenceDiagram
    autonumber
    actor Cons as Consumidor
    participant UI as "«boundary»<br/>ChatWebUI"
    participant Gate as "«control»<br/>ipPreLimiter + rateLimiter"
    participant Auth as "«control»<br/>AuthMiddleware"
    participant Ctrl as "«control»<br/>control_ConsultarChatRAG"
    participant RagRepo as "«control»<br/>RagNodeRepository"
    participant CfgRepo as "«control»<br/>RagConfigRepository"
    participant Esc as "«control»<br/>EscrowService"
    participant Tpl as "«control»<br/>ReActInferenceTemplate"
    participant Strat as "«interface»<br/>IContextRetrievalStrategy"
    participant ExecCtx as "«control»<br/>RagExecutionContext"
    participant Router as "«control»<br/>Neo4jTenantRouter"
    participant EmbRes as "«control»<br/>EmbeddingConfigResolver"
    participant ToolF as "«control»<br/>ToolExecutionFacade"
    participant Subj as "«control»<br/>ChatStreamSubject"
    participant ObsSSE as "«control»<br/>SSEStreamObserver"
    participant Util as "«control»<br/>UtilityLedgerService"
    participant Badge as "«control»<br/>BadgeService"
    participant Rec as "«control»<br/>ObservationRecorderService"
    participant RagEnt as "«entity»<br/>RagNode"
    participant CfgEnt as "«entity»<br/>RagConfig"
    participant SkillEnt as "«entity»<br/>Skill"
    participant ToolEnt as "«entity»<br/>Tool"
    participant EscEnt as "«entity»<br/>EscrowHold"
    participant TxEnt as "«entity»<br/>Transaction"
    participant ObsEnt as "«entity»<br/>ObservationRecord"
    participant DB as "«boundary»<br/>Database"
    participant VDB as "«boundary»<br/>ExternalVectorDB"
    participant EdgeQ as "«control»<br/>LLMHelper (cola ONNX edge-ai)"
    participant LLM as "«boundary»<br/>ExternalLLMProvider"

    Cons->>UI: Envía consulta en el chat web
    UI->>Gate: openEventStream(POST /api/rags/:id/chat, /api/rags/chat o /api/r/:slug/chat + X-Idempotency-Key)
    Gate->>Gate: ipPreLimiter(req.ip) — ventana 60 s, techo 300 req/min, tope MAX_MEMORY_ENTRIES = 10000 (0 comandos Upstash, 0 llamadas a GoTrue)
    Gate->>Gate: applyChatRateLimit(req) — chatRateLimiter prefix 'chat' (50 msg/15 min) + ragTenantQueryLimiter scope 'chat' (60 s, 25/IP y 150/nodo, Lua dual incrementDualWindow en 1 RTT sin incrementar nodeKey si IP > maxPerIp)
    Note over Gate,Auth: Orden real en routes/rag.routes.js (POST /:id/chat, /chat y /api/r/:slug/chat): ipPreLimiter() global -> chatRateLimiter -> ragTenantQueryLimiter -> AuthMiddleware / control_ConsultarChatRAG, el limitador nunca espera a GoTrue
    alt Límite de tasa excedido (ipPreLimiter, chatRateLimiter o ragTenantQueryLimiter)
        Gate-->>UI: 429 Too Many Requests
    else Dentro de límites de tráfico
        Gate->>Auth: authenticateConsumer(headers, body) (resuelve X-API-Key o JWT vía supabase.auth.getUser)
        Auth->>DB: getUser(token)
        DB-->>Auth: callerUserId / null
        alt Sesión anónima o credencial inválida (Modo Invitado bloqueado)
            Auth-->>UI: 401 Unauthorized (política de solo lectura estricta)
        else Identidad válida (callerUserId)
            Auth->>Ctrl: ejecutarConsulta(requestContext, ObsSSE)
        end
    end

    %% Fase 1: Retención Idempotente de Escrow
    rect rgb(240, 248, 255)
        Note over Ctrl,DB: Fase 1: Validación de Nodo (Repositorios Dedicados) y Hold Idempotente en Escrow
        Ctrl->>RagRepo: findByIdForInference(ragId)
        RagRepo->>DB: selectRagForInference(ragId)
        DB-->>RagRepo: ragRow (incl. storage_tier)
        RagRepo->>RagEnt: new(ragRow)
        RagRepo-->>Ctrl: rag
        Ctrl->>CfgRepo: findByRagId(ragId)
        CfgRepo->>DB: selectRagConfigByRagId(ragId)
        DB-->>CfgRepo: configRow
        CfgRepo->>CfgEnt: new(configRow)
        CfgRepo-->>Ctrl: config
        opt pricingModel === 'paid'
            Ctrl->>Ctrl: gestionarRetencionEscrow(pricingModel, pricePerCall)
            Ctrl->>Esc: createIdempotentHold(callerUserId, estimatedCents, ragId, title, idempotencyKey)
            Esc->>EscEnt: createHold(callerUserId, estimatedCents, ragId, title, idempotencyKey)
            EscEnt->>DB: rpcCreateEscrowHold(...)
            DB-->>EscEnt: holdRow
            EscEnt->>EscEnt: new(holdRow)
            EscEnt-->>Esc: holdResult
            alt holdResult.already_processed
                Esc-->>Ctrl: response_payload cacheado
                Ctrl-->>UI: 200 OK (respuesta idempotente sin cobro)
            else holdResult.in_progress
                Ctrl-->>UI: 409 Conflict (inferencia en curso)
            else Saldo insuficiente (INSUFFICIENT_FUNDS)
                Esc-->>Ctrl: error("INSUFFICIENT_FUNDS")
                Ctrl-->>UI: 402 Payment Required (saldo insuficiente)
            end
        end
    end

    %% Fase 2: Template Method + Strategy + Observer/Stream
    rect rgb(245, 255, 245)
        Note over Ctrl,LLM: Fase 2: Template Method (ReAct) + Strategy (Híbrido) + Observer (SSE)
        Ctrl->>Tpl: executeInference(rag, config, message, consumerOpts, opts)
        Tpl->>Subj: subscribe(ObsSSE)
        Tpl->>Tpl: resolveModelCredentials(config, consumerOpts, rag)
        Note over Tpl: storage_tier === 'aura_personal': subsidio DEEPSEEK_API_KEY + enforceSubsidizedLlmBudget() fail-fast inicial (BYOK obligatorio en render_community/byodb)
        Tpl->>Tpl: enforceSubsidizedLlmBudget(rag, llmCreds)
        Tpl->>SkillEnt: findByRagId(ragId)
        SkillEnt->>DB: findCapabilities(ragId)
        DB-->>SkillEnt: skillRows
        SkillEnt->>SkillEnt: new(skillRows)
        SkillEnt-->>Tpl: skills
        Tpl->>ToolEnt: findByRagId(ragId)
        ToolEnt->>DB: findCapabilities(ragId)
        DB-->>ToolEnt: toolRows
        ToolEnt->>ToolEnt: new(toolRows)
        ToolEnt-->>Tpl: tools

        Tpl->>Strat: retrieve(rag, config, message, llmCreds, opts)
        Strat->>ExecCtx: fromLoaded(rag, config) (0 queries a BD)
        ExecCtx->>Router: buildCredentials(dbEngine, config, rag)
        Router-->>ExecCtx: storeCredentials (aura_personal | render_community | byodb)
        ExecCtx->>EmbRes: resolveEmbeddingSpec(config, rag)
        EmbRes-->>ExecCtx: embeddingSpec { provider, model, apiKey, isLocal }
        ExecCtx-->>Strat: ctx { dbEngine, storageTier, storeCredentials, embedding }
        alt CypherRetrievalStrategy (Neo4j + cypherRetrievalEnabled)
            Strat->>VDB: executeCypherQuery(ctx.storeCredentials, query)
            VDB-->>Strat: contexts
            opt 0 resultados o error Cypher (M7)
                Note over Strat: Registra log Pino estructurado (obj, msg) y notifica motivo de fallback sin mutar opts.ctx.metadata
                Strat->>Tpl: opts.onRetrievalMeta({ strategy: "cypher_fallback_vector", reason: "zero_results | cypher_error" })
                Strat->>Strat: fallbackStrategy.retrieve(rag, config, message, llmCreds, opts)
            end
        else VectorRetrievalStrategy (Neo4j / Pinecone)
            Note over Strat: POST /api/rags/:id/chat y POST /api/r/:slug/chat no exponen preComputedEmbedding (DT22 — cableado solo en CU12 MCP search_context), el chat web siempre vectoriza la consulta por texto
            alt embeddingSpec.isLocal (edge-ai / Xenova/multilingual-e5-small 384d)
                Note over Strat,EdgeQ: Caché en ragQueryCacheService.getOrComputeEmbedding(model, message, computeFn) (TTL 3600 s en Redis), si hay miss encola en EdgeQ
                Strat->>EdgeQ: getEmbedding(message, { role: 'query', priority: 'query' })
                Note over EdgeQ: Cola ONNX edge-ai con concurrencia 1 (drenaje secuencial), prioridad query > ingest > cron, queueTimeoutMs 15 s y single-flight inFlightEmbeddings (clave modelo:role:sha256, waiters independientes con AbortSignal/timeout sin cancelar a otros callers). resolveEdgeModelName consulta getModelConfig('edge-ai', raw) rechazando modelos retirados/768d con EDGE_MODEL_REMOVED. M3, role query y prefijo opcional con EDGE_AI_E5_PREFIXES_ENABLED. M1, pipeline ONNX acotado con EDGE_AI_ONNX_THREADS=1, TTL de inactividad y dispose. En estado CRITICAL las tareas cron se difieren con SYSTEM_CRITICAL_DEFERRED
                alt Timeout de cola ONNX (> 15 s)
                    EdgeQ-->>Strat: throw EMBEDDING_QUEUE_TIMEOUT
                    Strat-->>Ctrl: error 503 EMBEDDING_QUEUE_TIMEOUT
                    Ctrl-->>UI: 503 Service Unavailable (EMBEDDING_QUEUE_TIMEOUT)
                else Embedding calculado
                    EdgeQ-->>Strat: embedding[] de 384d (q8, EDGE_AI_ONNX_THREADS=1)
                end
            else Proveedor remoto (gemini / openai)
                Note over Strat,LLM: Caché previa vía ragQueryCacheService.getOrComputeEmbedding(model, message, computeFn)
                Strat->>LLM: createEmbedding(message, embeddingSpec)
                LLM-->>Strat: embedding[]
            end
            Strat->>VDB: similaritySearch(ctx.storeCredentials, embedding, ragId, topK)
            Note over VDB: Neo4j con deadline compartido de 8000 ms en vectorSearch (corta antes del fallback coseno si expira), validación de índices con SAFE_INDEX_NAME_RE, caché SHOW INDEXES TTL 5 min (invalidada en errores de índice) y driverCache LRU 15 + TTL 30 min + refcount activeSessions (incl. runReadOnlyQuery y verifyConnection vía createConnection/closeConnection). Pinecone con deleteVectors por lotes de 1000 y frequency_level 1 por defecto
            VDB-->>Strat: contexts
        end
        Strat-->>Tpl: contextNodes (metadata.retrieval fusionado sin mutar opts.ctx.metadata — M7)

        loop Bucle ReAct (máx. 3 iteraciones + llamada final forzada)
            opt iter > 0 (iteración adicional del bucle)
                Tpl->>Tpl: _consumeSubsidizedBudgetUnit(rag, llmCreds) descuenta 1 unidad del presupuesto subsidiado
                alt !budget.allowed (cupo diario agotado a mitad del bucle)
                    Tpl-->>Ctrl: result con budgetDegraded = true y _degradedBudgetAnswer(), sin nueva llamada al LLM
                end
            end
            Tpl->>LLM: chatWithTools(systemPrompt, messages, tools, opts)
            LLM-->>Tpl: { content, tool_calls }
            opt tool_calls no vacío
                Tpl->>ToolF: executeTool(toolDef, rawArgs, ragId, ownerId, callerUserId)
                Note over ToolF: Si la herramienta es MCP comunitaria de pago, imputa el cobro por callerUserId (consumidor) en lugar de ownerId
                ToolF-->>Tpl: toolResult
            end
            opt última iteración (iter === MAX_REACT_ITERATIONS - 1), llamada final forzada sin herramientas
                Tpl->>Tpl: _consumeSubsidizedBudgetUnit(rag, llmCreds) descuenta 1 unidad adicional
                alt !finalBudget.allowed
                    Tpl-->>Ctrl: result con budgetDegraded = true y _degradedBudgetAnswer()
                end
                Tpl->>LLM: chatWithTools(systemPrompt + orden de responder sin herramientas, messages, [])
                LLM-->>Tpl: { content }
            end
        end

        loop Emisión progresiva de tokens (resuelve DT9)
            Tpl->>Subj: notifyToken(chunk)
            Subj->>ObsSSE: onToken(chunk)
            ObsSSE-->>UI: appendStreamToken(chunk)
        end

        alt !result.budgetDegraded && !result.skipObservation
            Tpl->>Rec: recordFromRagChat(result, ctx, ragId, { metadata: { retrieval: retrievalMeta } })
            Note over Rec: setImmediate, persistencia asíncrona fuera del hot path con metadata.retrieval: retrievalMeta, presupuesto leído de SystemMetricsCollector.getSubsidizedLlmUsage() con caché en memoria de 5 min
            Rec->>ObsEnt: create(record)
            ObsEnt->>DB: insertObservation(record)
            DB-->>ObsEnt: obsRow
            ObsEnt->>ObsEnt: new(obsRow)
            ObsEnt-->>Rec: observationEntity
        else result.budgetDegraded === true o skipObservation
            Note over Tpl,Rec: Se omite ObservationRecorderService.recordFromRagChat para no corromper utility_signals y pending_knowledge_items
        end
        Tpl-->>Ctrl: result { answer, context, metrics }
    end

    %% Fase 3: Enriquecimiento y Liquidación Atómica
    rect rgb(255, 248, 240)
        Note over Ctrl,DB: Fase 3: Verificación de Contexto y Liquidación Atómica
        Ctrl->>Util: buildRetrievedContext(ragId, result.context)
        Util-->>Ctrl: retrieved_context
        opt pricingModel === 'paid'
            Ctrl->>Ctrl: liquidarEscrowPostInferencia(holdRecord, result, pricePerCall)
            Ctrl->>Badge: resolveFeeBreakdown(grossCostCents, opts)
            Badge-->>Ctrl: { consumerChargeCents, platformFeeCents }
            Ctrl->>Esc: settleHold(holdId, callerUserId, realCostCents, ragId, feeCents, result)
            Esc->>EscEnt: settleHoldWithFee(holdId, realCostCents, ragId, feeCents, result)
            EscEnt->>DB: rpcSettleEscrowWithFee(...)
            DB-->>EscEnt: settledRow
            EscEnt->>TxEnt: new(settledRow)
            EscEnt-->>Esc: settled
        end
        Ctrl->>Subj: notifyComplete(result)
        Subj->>ObsSSE: onComplete(result)
        ObsSSE-->>UI: showVerifiedContextBadge(retrieved_context) + fin de stream
    end
```

### 5.1 Niveles de Seguridad Transaccional (ACID y Cerramiento)

| Transacción / Operación | Cerramiento (*Locking*) | Aislamiento (ANSI SQL) | Consistencia | Durabilidad | Atomicidad |
| :--- | :--- | :--- | :--- | :--- | :--- |
| **Retención idempotente de escrow** (`createHold` $\to$ `atomic_create_escrow_hold` sobre `escrow_holds`, `users`) | Nivel de **fila** (`SELECT ... FOR UPDATE` en `users` + índice `UNIQUE` en `escrow_holds.idempotency_key`) | **Read Committed** (default PostgreSQL) | **Fuerte (Strong)** | **Síncrona / Estricta (Strict)** (WAL PostgreSQL) | **Atómica e idempotente (RPC)**: bloquea saldo y crea retención en 1 transacción ACID; devuelve `already_processed` o `in_progress` (`409`) ante reintentos concurrentes. |
| **Liquidación post-inferencia con comisión** (`atomic_settle_chat_escrow_with_fee` / `refundHold` sobre `escrow_holds`, `users`, `transactions`) | Nivel de **fila** (`SELECT ... FOR UPDATE` sobre `escrow_holds` y cuentas `users` implicadas) | **Read Committed** | **Fuerte (Strong)** | **Síncrona / Estricta (Strict)** (WAL PostgreSQL) | **Atómica (RPC)**: liquida costo real, imputa comisión de plataforma, acredita al creador, cachea `response_payload` y asienta `transactions` todo-o-nada (o reembolsa `hold` en error). |
| **Historial de conversación** (`chat_sessions`, `chat_messages`) | Nivel de **fila** (*row locks* en `INSERT`/`UPDATE`, índice `chat_messages(session_id, created_at ASC)`) | **Read Committed** | **Fuerte (Strong)** | **Síncrona / Estricta (Strict)** (WAL PostgreSQL) | **Atómica por mensaje/sesión**: cada turno persistido es indivisible en PostgreSQL. |
| **Telemetría y observación de inferencia** (`ObservationRecorderService.recordFromRagChat` $\to$ `observation_records`) | Nivel de **fila** (`INSERT` fuera del *hot-path* vía `setImmediate`) | **Read Committed** | **Eventual (Eventual)** (alimenta `utility_signals` asíncronamente; omitida si `budgetDegraded = true`) | **Asíncrona / Relajada (Relaxed)** (*best-effort* `setImmediate`) | **Atómica por registro**: escritura desacoplada que no revierte ni bloquea el stream SSE ante fallo. |
| **Caché de embeddings y rate limiting** (`ragQueryCacheService` TTL 3600 s, `chatRateLimiter`, `ragTenantQueryLimiter`, `ipPreLimiter`) | **Sin bloqueo BD** (script Lua atómico `INCR` + `EXPIRE` en Redis / LRU en memoria `MAX_MEMORY_ENTRIES = 10000`) | N/A (No SQL) | **Eventual (Eventual)** (TTL en Redis / memoria) | **En Memoria (No Durability)** (Upstash `Eviction: ON` / LRU local) | **Atómica por comando**: operaciones Redis individuales en 1 RTT Lua; en fallo de caché se recalcula sin pérdida de integridad. |

---

> [!NOTE]
> **Postcondición y Trazabilidad de Estereotipos**:
> - **`<<boundary>>`**: `ChatWebUI`, `Database`, `ExternalVectorDB`, `ExternalLLMProvider`, `ExternalToolEndpoint`.
> - **`<<interface>>`**: `IContextRetrievalStrategy`, `IChatStreamObserver`, `IVectorStore`.
> - **`<<control>>`**: `control_ConsultarChatRAG` (fabricación pura), `ipPreLimiter`, `AuthMiddleware`, `LLMHelper`, `RagNodeRepository`, `RagConfigRepository`, `RagExecutionContext`, `Neo4jTenantRouter`, `EmbeddingConfigResolver`, `ReActInferenceTemplate`, `CypherRetrievalStrategy`, `VectorRetrievalStrategy`, `VectorStoreFactory`, `ChatStreamSubject`, `SSEStreamObserver`, `BufferedJsonObserver`, `EscrowService`, `ToolExecutionFacade`, `UtilityLedgerService`, `BadgeService`, `ObservationRecorderService`.
> - **`<<entity>>`**: `User`, `RagNode`, `RagConfig`, `Skill`, `Tool`, `EscrowHold`, `Transaction`, `ObservationRecord`.

---

## 6. Persistencia, Infraestructura y Recursos

### 6.1 Tablas y RPCs Afectadas
- **Tablas:** `rag_nodes`, `rag_configs`, `skills`, `tools`, `users`, `chat_messages`, `escrow_holds`, `transactions`, `observation_records` (`utility_signals` / `pending_knowledge_items` vía flujo posterior).
- **Índices clave:** `chat_messages(session_id, created_at ASC)` (lectura ordenada del historial de sesión).
- **RPCs atómicas:** `atomic_create_escrow_hold`, `atomic_settle_chat_escrow_with_fee` (con `X-Idempotency-Key` y `response_payload` cacheado).
- **Modelos relacionados:** [DER_02_Nodos_RAG_Config_Fuentes_Ingesta](../D_entidad_Relacion/DER_02_Nodos_RAG_Config_Fuentes_Ingesta.md), [DER_01_Identidad_Billetera_PayPal](../D_entidad_Relacion/DER_01_Identidad_Billetera_PayPal.md), [DER_04_Aprendizaje_Continuo_Utility_Ledger](../D_entidad_Relacion/DER_04_Aprendizaje_Continuo_Utility_Ledger.md), [DER_07_Grafo_Vectores_Neo4j](../D_entidad_Relacion/DER_07_Grafo_Vectores_Neo4j.md) y [D_Entidad_Relacion](../D_entidad_Relacion/D_Entidad_Relacion.md).

### 6.2 Infraestructura y Nodos de Hardware

| Nodo de Hardware | Rol en CU08 | Parámetro / Restricción Clave |
| :--- | :--- | :--- |
| **[01_Cliente_Navegador_Edge](../Recursos_hardware/01_Cliente_Navegador_Edge.md)** | `ChatWebUI` (`chat-view.tsx` / `useChat.ts`) renderiza stream SSE, consume `modelRegistry` vía `useProviderOptions()`/`useProviderModelIds()` (`D14`), muestra badge de contexto verificado y `showPaidMcpWarningBadge`. | Envía texto plano autenticado; `useChat.ts` conserva `consumerApiKey` BYOK solo en memoria (`useState("")`) y purga `apiKey` legada en `localStorage["solertis_consumer_<nodeId>"]` (`D04`); watchdog SSE `45s` en `ragService.ts` (reiniciado con `: ping\n\n`) + detección `STREAM_TRUNCATED` sin guardar parciales como definitivos (`D10`). Offload `preComputedEmbedding` pendiente (**DT22**). |
| **[02_Vercel_Edge_CDN](../Recursos_hardware/02_Vercel_Edge_CDN.md)** | Sirve SPA y proxifica `POST /api/rags/:id/chat` (SSE). | Streaming continuo para evitar timeout de respuesta inicial. |
| **[03_Render_Backend_API_Workers](../Recursos_hardware/03_Render_Backend_API_Workers.md)** | Ejecuta `control_ConsultarChatRAG`, ReAct, cola ONNX `LLMHelper` y `SSEStreamObserver` (`ChatStreamSubject`). | `EDGE_AI_ONNX_THREADS=1`, concurrencia `1`, timeout cola `15 s` (`503 EMBEDDING_QUEUE_TIMEOUT`), `DRIVER_MAX_CACHE_SIZE = 15`, `DRIVER_IDLE_TTL_MS = 30 min`; sin `store.verifyConnection` en `VectorRetrievalStrategy.retrieve` (`D10`); cierre ordenado de streams activos vía `ChatStreamSubject.closeAllActiveStreams()` en `SIGTERM`/`SIGINT` (`D11`). |
| **[04_Render_Neo4j_Community_Docker](../Recursos_hardware/04_Render_Neo4j_Community_Docker.md)** | Almacén grafo/vectorial para `storage_tier = 'render_community'`. | `vectorSearchDeadlineMs = 8000 ms`, caché `SHOW INDEXES` TTL `5 min`. |
| **[05_Upstash_Redis](../Recursos_hardware/05_Upstash_Redis.md)** | Rate limiting (`chatRateLimiter`, `ragTenantQueryLimiter` vía **1 solo script Lua atómico `incrementDualWindow` en `1 RTT`**, con cortocircuito anti-noisy-neighbor que no incrementa `nodeKey` cuando una IP supera `maxPerIp`) y caché `ragQueryCacheService` / `Neo4jTenantRouter` con **serialización JSON simple** (lectura retrocompatible de strings legados) y micro-caché L1 (`10s`). | `getOrComputeEmbedding` TTL `3600 s`, `incrementDualWindow` en `1 RTT`; fallback en memoria `MAX_MEMORY_ENTRIES = 10000`. |
| **[06_Supabase_Cloud](../Recursos_hardware/06_Supabase_Cloud.md)** | Auth JWT, repositorios `rag_nodes`/`rag_configs`, RPCs de escrow y `observation_records`. | `RagExecutionContext.fromLoaded` garantiza **0 queries extra** en el *hot-path*. |
| **[07_Neo4j_AuraDB_Personal_y_BYODB](../Recursos_hardware/07_Neo4j_AuraDB_Personal_y_BYODB.md)** | Almacén grafo/vectorial para `aura_personal` y `byodb`. | Timeout lectura `8000 ms` (`10 s` driver), pool `20`; validación BYODB 2 capas (sync + `verifyByodbEndpointAsync`, caché DNS 60s) antes de abrir sesiones Bolt (`D02`). |
| **[08_Pinecone_Cloud_BYODB](../Recursos_hardware/08_Pinecone_Cloud_BYODB.md)** | Búsqueda vectorial BYODB aislada por `namespace = ragId`. | Filtro `{ frequency_level: { $ne: 0 } }` en consultas. |
| **[09_Servicios_Externos_APIs](../Recursos_hardware/09_Servicios_Externos_APIs.md)** | Proveedores LLM (`DEEPSEEK_API_KEY` o BYOK), embeddings remotos y herramientas MCP externas. | Cupo subsidiado `DAILY_SUBSIDIZED_LLM_MAX_CALLS` (`1,000`/día) solo en `aura_personal`; timeouts duros en `services/llm/shared.js` (`LLM_REQUEST_TIMEOUT_MS=45000`, máx. 1 retry; `LLM_STREAM_IDLE_TIMEOUT_MS=30000` en `fetchStream`; propagación `opts.signal` con 0 retries, `D10`). |

- **Flujos transversales:** [DS_Borde_HTTP_y_RateLimit](../diagramas_de_secuencia/DS_Borde_HTTP_y_RateLimit.md) (`ipPreLimiter` + `chatRateLimiter` + `ragTenantQueryLimiter`).
