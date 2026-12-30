relacionado con
- [D_CU](../D_CU.md)
- [CU_Actor_02_Consumidor_Agente](CU_Actor_02_Consumidor_Agente.md)
- [DER_02_Nodos_RAG_Config_Fuentes_Ingesta](../D_entidad_Relacion/DER_02_Nodos_RAG_Config_Fuentes_Ingesta.md)
- [DER_01_Identidad_Billetera_PayPal](../D_entidad_Relacion/DER_01_Identidad_Billetera_PayPal.md)
- [DER_04_Aprendizaje_Continuo_Utility_Ledger](../D_entidad_Relacion/DER_04_Aprendizaje_Continuo_Utility_Ledger.md)
- [DER_05_Servidores_MCP_Comunidad_Scripts_Discusiones](../D_entidad_Relacion/DER_05_Servidores_MCP_Comunidad_Scripts_Discusiones.md)
- [DER_07_Grafo_Vectores_Neo4j](../D_entidad_Relacion/DER_07_Grafo_Vectores_Neo4j.md)

# Arquitectura y Diseño CU12: Consumir RAG como Servidor MCP (`/mcp/rags`)

---

## 1. Ficha Funcional

| Campo | Especificación |
| :--- | :--- |
| **Objetivo** | Exponer cada nodo RAG como un servidor Model Context Protocol (MCP) sobre SSE y JSON-RPC 2.0 (`/mcp/rags/:ragId`), permitiendo a agentes externos descubrir herramientas (`tools/list`) y ejecutar `search_context`, `run_cypher`, `get_skills` y `execute_mcp_tool` con aislamiento multi-tenant y proxies de seguridad. |
| **Actores** | **Iniciador:** Agente / Cliente MCP externo (`[CU_Actor_02_Consumidor_Agente](CU_Actor_02_Consumidor_Agente.md)`) vía `MCPAgentClient`.<br>**Secundarios:** `SSEServerTransport`, `Neo4jGraphDB`, `ExternalToolEndpoint`, `Database`, `LLMHelper`. |
| **Precondiciones** | 1. API Key `sk-rag-...` válida y activa (`ConsumerApiKey.status === 'active'`) para el `ragId`.<br>2. Límite `ipPreLimiter` (`300 req/min`) y `mcpRateLimit` (`120 req/min` por `callerUserId:ragId`) no excedido.<br>3. Para `execute_mcp_tool`, URL externa aprobada por `SsrfProtectionProxy`; para `run_cypher`, consulta estrictamente de solo lectura. |
| **Postcondiciones** | Sesión SSE activa en la instancia backend, respuesta JSON-RPC 2.0 formateada por `McpProtocolAdapter`, caché de embedding/contexto actualizada en Redis (si aplica) y observación registrada en `observation_records` (excepto `get_skills` y `search_context` con `preComputedEmbedding`). |

### Flujo Principal
1. `MCPAgentClient` abre conexión SSE (`GET /mcp/rags/:ragId`) con su API Key; `ipPreLimiter`, `mcpRateLimit` (`prefix: 'mcp-rag'`) y `McpRagAuthMiddleware` autentican la credencial por hash SHA-256.
2. `control_ConsumirRagServidorMCP` inicia `SSEServerTransport` y emite el evento `endpoint` con `sessionId`.
3. Ante `tools/list`, consulta `RagNode`/`RagConfig` y `McpProtocolAdapter.toMcpToolList` devuelve los descriptores de herramientas habilitadas.
4. Ante `tools/call`, `despacharToolCall` resuelve el comando `IMcpToolCommand`:
   - `SearchContextCommand`: carga `RagExecutionContext.load`, usa `ragQueryCacheService` (`getOrComputeEmbedding` TTL `3600 s`, `getOrComputeContext` TTL `120 s`) y `LLMHelper.getEmbedding(query, { role: "query", priority: "query" })` (o valida `preComputedEmbedding` de 384d), y consulta `RagInferenceService`.
   - `RunCypherCommand`: valida solo lectura en `ReadOnlyCypherProxy` y ejecuta en `Neo4jGraphDB`.
   - `GetSkillsCommand`: recupera `Skill` desde `Database`.
   - `ExecuteMcpToolCommand`: valida SSRF, descifra `Tool.headers_enc` e invoca `ExternalToolEndpoint` vía `SsrfProtectionProxy`.
5. `McpProtocolAdapter.toMcpContentResponse` adapta la salida y `ObservationRecorderService` registra la telemetría cuando corresponde.

### Flujos Alternativos y Errores

| Escenario / Condición | Actor / Componente | Respuesta HTTP / RPC | Acción del Sistema |
| :--- | :--- | :---: | :--- |
| API Key inválida o revocada | `McpRagAuthMiddleware` | `401` (`-32001`) | Emite error JSON-RPC `Unauthorized`. |
| `preComputedEmbedding` inválido o remoto | `SearchContextCommand` | `400 Bad Request` | Rechaza con `PRECOMPUTED_EMBEDDING_*`. |
| Modelo Edge retirado (`bge-small`, `nomic-embed`) | `LLMHelper` | `400 Bad Request` | Rechaza con `EDGE_MODEL_REMOVED`. |
| Cypher de escritura (`CREATE`/`MERGE`/`DELETE`) | `ReadOnlyCypherProxy` | Error JSON-RPC | Bloquea la consulta antes de tocar Neo4j. |
| URL externa bloqueada por SSRF / DNS pinning | `SsrfProtectionProxy` | Error JSON-RPC | Aborta la llamada hacia `ExternalToolEndpoint` (incl. validación de cada IP resuelta al abrir socket TCP/TLS). |
| Respuesta externa excede `2 MB` | `SsrfProtectionProxy` | `502` (`MCP_RESPONSE_TOO_LARGE`) | Corta la lectura del stream HTTP/HTTPS al superar el tope duro de **`2 MB`**. |
| Límite `mcpRateLimit` (`120 req/min`) excedido | `mcpRateLimit` | `429 Too Many Requests` | Rechaza antes de procesar la llamada RPC. |

### Reglas de Negocio Clave
- **Caché y `preComputedEmbedding` (único punto de entrada público activo):** `search_context` soporta realmente `preComputedEmbedding` (solo `edge-ai` 384d, validado por `lib/preComputedEmbedding.js`, siendo actualmente el único endpoint público cableado — ver **DT22** para CU08/CU11). En consultas por texto usa `getOrComputeEmbedding` (`3600 s`) y `getOrComputeContext` (`120 s`); si llega `preComputedEmbedding`, se omiten ambas cachés y la observación RLHF para evitar envenenamiento multi-usuario.
- **Afinidad de sesión SSE:** `SSEServerTransport` mantiene sesiones activas en memoria de instancia (`1` réplica en Render).
- **Exclusión de telemetría:** `get_skills` y `search_context` con `preComputedEmbedding` omiten `ObservationRecorderService.recordFromMcpRagTool`.
- **Hot-Path Sin `verifyConnection` y Cierre Ordenado de Sesiones MCP (Fase 2, `D10`, `D11`, 2026-12-30):**
  - `SearchContextCommand.execute` (`services/mcp/McpRagCommands.js`) retira `store.verifyConnection` del hot-path, evitando un round-trip de conectividad redundante en cada invocación `search_context` (`D10`).
  - Durante `gracefulShutdown` (`SIGTERM`/`SIGINT` en `backend/index.js`), `mcpSessionContext.closeAllLocalSessions()` (`lib/mcpSessionContext.js`) cierra limpiamente todas las sesiones SSE/MCP locales activas antes de desmontar Neo4j, ONNX y Redis (`D11`).
- **Caché Acotada de API Keys, Contexto de Inferencia RAM-Only y Cypher Read-Only Endurecido (Fase 3 `D06`/`D13` + Fase 4 Final `D17`, 2026-12-30):**
  - `mcpRagAuth.js` utiliza **`BoundedLruMap` (`maxSize: 1000`)** para el caché de autenticación de API keys, acotando la memoria residente (`D13`).
  - **`backend/lib/inferenceContextCache.js` (`D17`):** cableado en `mcpRagAuth.js` (`loadInferenceCtx(targetRagId)`) tanto para claves ligadas a un RAG (`keyRecord.rag_id`) como para claves globales del creador (`keyRecord.rag_id === null`, resueltas por `targetRagId`) — **100% en RAM local de proceso** (`BoundedLruMap`, `maxSize: 200`, `ttlMs: 30s`), **`0` queries PostgREST y `0` escrituras en Upstash Redis de `*_enc`** en *HIT*, sin cachear `null`/pares vacíos, e invalidada vía `invalidateInferenceContext` en `RagConfigService`, `RagCrudService`, `KeyRotationWorker` y `CommunityQuotaAndHardCapGuard`.
  - `CypherGeneratorService.js` endurece la ejecución read-only sobre `Neo4jHelper.runReadOnlyQuery` (retorno `Array`, `defaultAccessMode: READ`, timeout `<= 10s`), bloqueando `UNION`, `CALL`, `OR` de nivel superior (profundidad `0` en `WHERE`) y tautologías (`OR true`, `OR 1=1`), permitiendo disyunciones agrupadas `WHERE d.rag_id = $ragId AND (a OR b)`, y aplicando filtrado recursivo post-ejecución de `rag_id` (`D06`).

---

## 2. Contrato de Interfaz (API / Trigger)

| Aspecto | Detalle |
| :--- | :--- |
| **Endpoints HTTP / SSE** | `GET /mcp/rags/:ragId` (stream SSE `SSEServerTransport`) · `POST /mcp/rags/:ragId` (mensajes JSON-RPC 2.0 `tools/list`, `tools/call`) |
| **Entrada Clave** | **Headers:** `Authorization: Bearer sk-rag-...` (o `X-API-Key`).<br>**Body (`POST`):** `{ jsonrpc: "2.0", id, method: "tools/list" \| "tools/call", params: { name, arguments: { query?, topK?, preComputedEmbedding?, toolId?, input? } } }`. |
| **Respuestas Esperadas** | `200 OK` (stream SSE `endpoint` / JSON-RPC `{ result: { content: [{ type: "text", text }] } }`) · `400 Bad Request` (`PRECOMPUTED_EMBEDDING_*`, `EDGE_MODEL_REMOVED`) · `401 Unauthorized` (`-32001`) · `429 Too Many Requests`. |

---

## 3. Arquitectura y Patrones GoF

En este documento se presenta la arquitectura vigente implementada para el **Caso de Uso 12**, aplicando el patrón GRASP de **Fabricación Pura**, la arquitectura **BCE (Boundary-Control-Entity)** y los **Patrones de Diseño GoF (Gamma et al.)**:
- **`<<boundary>>`**: Clientes/agentes externos (`MCPAgentClient`), transporte SSE (`SSEServerTransport`), persistencia (`Database`), base de grafos (`Neo4jGraphDB`) y herramientas externas (`ExternalToolEndpoint`).
- **`<<control>>`**: Controlador de caso de uso de fabricación pura (`control_ConsumirRagServidorMCP`) que actúa como **Facade**, middlewares de borde y rate limiting (`ipPreLimiter`, `McpRagAuthMiddleware`, `mcpRateLimit`), caché de inferencia (`ragQueryCacheService`), registro de comandos MCP, adaptadores de formato JSON-RPC, proxies de protección (`ReadOnlyCypherProxy`, `SsrfProtectionProxy`), capa de contexto de ejecución unificada (`RagExecutionContext`, `Neo4jTenantRouter`, `EmbeddingConfigResolver`, `RagNodeRepository`, `RagConfigRepository`), motor ONNX/inferencia (`LLMHelper`, `RagInferenceService`) y telemetría (`ObservationRecorderService`).
- **`<<interface>>`**: Interfaz de comando MCP (`IMcpToolCommand`).
- **`<<entity>>`**: Entidades del dominio (`User`, `ConsumerApiKey`, `RagNode`, `RagConfig`, `Tool`, `Skill`, `ObservationRecord`).

En la arquitectura actual, `control_ConsumirRagServidorMCP` (con su `commandRegistry` registrando `'search_context'`, `'run_cypher'`, `'get_skills'` y `'execute_mcp_tool'`, junto con `establecerConexionSSE` y `procesarMensajeRpc`) reemplaza cualquier despacho procedimental previo, desacoplando el formato de protocolo, la validación SSRF y la lógica de dominio mediante los siguientes patrones GoF:

| Patrón GoF | Categoría | Responsabilidad arquitectónica que resuelve | Aplicación en la arquitectura actual |
| :--- | :--- | :--- | :--- |
| **Command** | Comportamiento | El despacho de peticiones `tools/call` de JSON-RPC 2.0 sobre un bloque condicional dificulta añadir nuevas herramientas MCP sin modificar el controlador. | **`IMcpToolCommand`** con comandos concretos (`SearchContextCommand` — admite parámetro opcional **`preComputedEmbedding`** en `search_context` y, si se vectoriza en servidor, usa `role: 'query'` [M3] sobre el único modelo Edge `Xenova/multilingual-e5-small` (384d) encolado en **`LLMHelper`** con `priority: 'query'`, concurrencia `1`, *single-flight dedup* y runtime ONNX acotado [M1] —, `RunCypherCommand`, `GetSkillsCommand`, `ExecuteMcpToolCommand`). El controlador resuelve el comando desde un mapa y ejecuta `execute(args, sessionCtx)`. |
| **Adapter** | Estructural | Los servicios internos (`RagInferenceService`, `Neo4jGraphDB`) retornan estructuras nativas de dominio, mientras que el estándar Model Context Protocol exige `{ content: [{ type: "text", text: "..." }] }`. | **`McpProtocolAdapter`**: Adapta las estructuras internas de nodos, vectores y skills al esquema estricto JSON-RPC 2.0 de Anthropic MCP. |
| **`Proxy`** | Estructural | 1) `execute_mcp_tool` realiza llamadas HTTP a URLs externas con riesgo de SSRF.<br>2) `run_cypher` debe bloquear mutaciones (`CREATE`, `DELETE`, `MERGE`). | **`SsrfProtectionProxy`** y **`ReadOnlyCypherProxy`**: Actúan como *Protection Proxies* que interceptan la llamada del comando, validan la seguridad de red o de sintaxis Cypher y solo delegan al boundary si es seguro. En Fase 1 (`D02`), `SsrfProtectionProxy.invokeExternalTool` hereda el DNS pinning nativo con `node:http` / `node:https` (`lookup` custom validando cada IP resuelta al abrir el socket TCP/TLS, preservando SNI y `Host`) y el tope duro de respuesta de **`2 MB`** (`502 MCP_RESPONSE_TOO_LARGE`). En Fase 3 (`D06`, `D13`), `CypherGeneratorService` se endurece en modo solo lectura sobre `Neo4jHelper.runReadOnlyQuery` y `mcpRagAuth.js` acota su caché con `BoundedLruMap(maxSize: 1000)`. En Fase 4 Final (`D17`), `mcpRagAuth.js` cachea `(ragNode, ragConfig)` en RAM local vía `inferenceContextCache.js` (`maxSize: 200`, `ttlMs: 30s`, `0` PostgREST / `0` Redis `*_enc` en HIT) tanto para claves `rag_id` como para claves globales (`keyRecord.rag_id === null` resueltas por `targetRagId`). |
| **Facade** | Estructural | La gestión del ciclo de vida SSE, autenticación por hash de API key, descubrimiento dinámico de capacidades, resolución de contexto multi-tenant/embeddings y telemetría (`ObservationRecord`) implica múltiples subsistemas. | **`control_ConsumirRagServidorMCP`** actúa como **Fachada** frente al transporte SSE y al cliente MCP; además, **`RagExecutionContext.load(ragId, deps)`** provee una fachada única (fast-path paralelo con `Promise.all` para UUIDs canónicos o ruta segura de 2 pasos para slugs) que coordina `RagNodeRepository`, `RagConfigRepository`, `Neo4jTenantRouter` (`buildCredentials(dbEngine, config, rag)`) y `EmbeddingConfigResolver` (`edge-ai` / `Xenova/multilingual-e5-small` 384d como único modelo Edge vigente). |

---

## 4. Diagrama de Clases

El diagrama modela la fachada `control_ConsumirRagServidorMCP`, la familia de comandos **`IMcpToolCommand`**, el adaptador **`McpProtocolAdapter`**, los proxies de protección **`SsrfProtectionProxy`** (con descifrado de `Tool.headers_enc`) y **`ReadOnlyCypherProxy`**, así como el contexto unificado **`RagExecutionContext`** (`Neo4jTenantRouter`, `EmbeddingConfigResolver`, `RagNodeRepository` y `RagConfigRepository`) utilizado por `SearchContextCommand` y `RunCypherCommand`.

```mermaid
classDiagram
    class MCPAgentClient {
        <<boundary>>
        +conectarSSE(ragId, apiKey)
        +enviarMensajeRpc(sessionId, method, params)
        +recibirEvento(event, data)
    }

    class SSEServerTransport {
        <<boundary>>
        +iniciarConexion(endpoint, res)
        +enviarEvento(eventName, data)
        +cerrarConexion(sessionId)
    }

    class Database {
        <<boundary>>
        +findApiKeyByHash(keyHash)
        +getRagNode(ragId)
        +getRagConfig(ragId)
        +getSkillsByRagId(ragId)
        +getToolById(toolId, ragId)
        +insertObservation(observationData)
    }

    class Neo4jGraphDB {
        <<boundary>>
        +vectorSearchContext(ragId, query, topK)
        +executeReadOnlyCypher(ragId, query)
    }

    class ExternalToolEndpoint {
        <<boundary>>
        +postExecution(mcpUrl, headers, input)
    }

    class ipPreLimiter {
        <<control>>
        +checkIpLimit(req)
    }

    class McpRagAuthMiddleware {
        <<control>>
        +validarApiKey(req)
    }

    class mcpRateLimit {
        <<control>>
        +checkMcpLimit(callerUserId, ragId)
    }

    class ragQueryCacheService {
        <<control>>
        +getOrComputeEmbedding(model, query, computeFn)
        +getOrComputeContext(ragId, topK, query, retrieveFn)
    }

    class ObservationRecorderService {
        <<control>>
        +recordFromMcpRagTool(toolName, ragId, callerUserId, result)
    }

    %% Patrón Facade en el Controlador de Caso de Uso
    class control_ConsumirRagServidorMCP {
        <<control>>
        -String ragId
        -String sessionId
        -String callerUserId
        -String dbEngine
        -Boolean cypherEnabled
        -Map~String,IMcpToolCommand~ commandRegistry
        +establecerCanalSSE(ragId, callerUserId, res)
        +descubrirHerramientas(ragId)
        +despacharToolCall(toolName, args, sessionCtx)
        +registrarObservacion(toolName, ragId, callerUserId, result)
    }

    %% Patrón Command para Herramientas MCP
    class IMcpToolCommand {
        <<interface>>
        +getToolDescriptor()
        +execute(args, sessionCtx)
    }

    class SearchContextCommand {
        <<control>>
        +getToolDescriptor()
        +execute(args, sessionCtx)
    }

    class RunCypherCommand {
        <<control>>
        +getToolDescriptor()
        +execute(args, sessionCtx)
    }

    class GetSkillsCommand {
        <<control>>
        +getToolDescriptor()
        +execute(args, sessionCtx)
    }

    class ExecuteMcpToolCommand {
        <<control>>
        +getToolDescriptor()
        +execute(args, sessionCtx)
    }

    %% Patrón Adapter para formato JSON-RPC MCP
    class McpProtocolAdapter {
        <<control>>
        +toMcpToolList(commands)
        +toMcpContentResponse(domainResult)
        +toMcpErrorResponse(code, message)
    }

    %% Patrón Protection Proxy para Seguridad Cypher y Anti-SSRF
    class ReadOnlyCypherProxy {
        <<control>>
        +assertReadOnly(query)
        +executeSafeCypher(credentials, ragId, query, auditCtx)
    }

    class SsrfProtectionProxy {
        <<control>>
        +validateSafeUrl(url)
        +decryptToolHeaders(toolRecord)
        +invokeExternalTool(toolRecord, input)
    }

    %% Contexto Unificado de Ejecución Multi-Tenant y Embeddings
    class RagExecutionContext {
        <<control>>
        +load(ragId, deps)
        +fromLoaded(rag, config, deps)
    }

    class Neo4jTenantRouter {
        <<control>>
        +normalizeTier(rawTier, config)
        +buildCredentials(dbEngine, config, rag)
        +resolveCredentials(dbEngine, config, rag)
    }

    class EmbeddingConfigResolver {
        <<control>>
        +resolveEmbeddingSpec(config, rag)
    }

    class RagNodeRepository {
        <<control>>
        +findByIdForInference(ragIdOrSlug)
    }

    class RagConfigRepository {
        <<control>>
        +findByRagId(ragId)
    }

    class RagInferenceService {
        <<control>>
        +retrieveRelevantContext(credentials, embedding, ragId, topK, query)
    }

    class LLMHelper {
        <<control>>
        +formatEdgeEmbeddingInput(text, role)
        +getEmbedding(text, opts)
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
        +String name
        +String status
        +new(data)
        +findByHash(keyHash)
    }

    class RagNode {
        <<entity>>
        +String id
        +UUID creator_id
        +String title
        +String db_engine
        +String storage_tier
        +Integer top_k
        +Boolean is_public
        +Numeric price_per_call
        +new(data)
        +findById(ragId)
    }

    class RagConfig {
        <<entity>>
        +UUID id
        +String rag_id
        +String inference_model
        +String embedding_model
        +String neo4j_uri
        +String neo4j_password_enc
        +JSONB advanced
        +new(data)
        +findByRagId(ragId)
    }

    class Tool {
        <<entity>>
        +UUID id
        +String rag_id
        +String name
        +String description
        +String mcp_url
        +String headers_enc
        +JSONB headers
        +String status
        +new(data)
        +findByIdAndRag(toolId, ragId)
    }

    class Skill {
        <<entity>>
        +UUID id
        +String rag_id
        +String name
        +String description
        +String content
        +new(data)
        +findByRagId(ragId)
    }

    class ObservationRecord {
        <<entity>>
        +UUID id
        +String rag_id
        +UUID user_id
        +String session_id
        +String entry_point
        +JSONB payload
        +String status
        +new(data)
        +create(observationData)
    }

    %% Relaciones de entrada y fachada
    MCPAgentClient ..> ipPreLimiter : conecta_con_api_key
    ipPreLimiter ..> McpRagAuthMiddleware : delega_si_bajo_techo
    McpRagAuthMiddleware ..> ConsumerApiKey : valida_hash_y_estado
    McpRagAuthMiddleware ..> mcpRateLimit : valida_cuota_usuario_rag
    mcpRateLimit ..> control_ConsumirRagServidorMCP : inicia_sesion_mcp
    control_ConsumirRagServidorMCP ..> SSEServerTransport : gestiona_stream_sse

    %% Relaciones del patrón Command y Adapter
    control_ConsumirRagServidorMCP o-- IMcpToolCommand : registra_y_despacha
    control_ConsumirRagServidorMCP ..> McpProtocolAdapter : adapta_respuestas
    IMcpToolCommand <|.. SearchContextCommand
    IMcpToolCommand <|.. RunCypherCommand
    IMcpToolCommand <|.. GetSkillsCommand
    IMcpToolCommand <|.. ExecuteMcpToolCommand

    %% Relaciones de los Comandos hacia Contexto, Proxies y Servicios
    SearchContextCommand ..> RagExecutionContext : load_contexto
    SearchContextCommand ..> ragQueryCacheService : consulta_cache_embedding_y_contexto
    SearchContextCommand ..> LLMHelper : genera_embedding_role_query
    SearchContextCommand ..> RagInferenceService : solicita_contexto
    RagInferenceService ..> Neo4jGraphDB : busqueda_vectorial
    RunCypherCommand ..> RagExecutionContext : load_contexto
    RunCypherCommand ..> Neo4jTenantRouter : buildCredentials
    RunCypherCommand ..> ReadOnlyCypherProxy : delega_consulta_segura
    ReadOnlyCypherProxy ..> Neo4jGraphDB : ejecuta_cypher_lectura
    ExecuteMcpToolCommand ..> SsrfProtectionProxy : delega_peticion_segura
    SsrfProtectionProxy ..> ExternalToolEndpoint : post_http_validado

    %% Relaciones del Contexto de Ejecución y Repositorios
    RagExecutionContext ..> RagNodeRepository : findByIdForInference
    RagExecutionContext ..> RagConfigRepository : findByRagId
    RagExecutionContext ..> Neo4jTenantRouter : buildCredentials
    RagExecutionContext ..> EmbeddingConfigResolver : resolveEmbeddingSpec
    RagNodeRepository ..> RagNode : hidrata
    RagNodeRepository ..> Database : consulta_nodo
    RagConfigRepository ..> RagConfig : hidrata
    RagConfigRepository ..> Database : consulta_config

    %% Relaciones hacia entidades
    control_ConsumirRagServidorMCP ..> RagNode : lee_metadatos
    control_ConsumirRagServidorMCP ..> RagConfig : lee_config
    control_ConsumirRagServidorMCP ..> ObservationRecorderService : registra_telemetria
    ObservationRecorderService ..> ObservationRecord : persiste_observacion
    GetSkillsCommand ..> Skill : recupera
    ExecuteMcpToolCommand ..> Tool : recupera

    %% Dependencias de Entidades hacia Database
    User ..> Database : persiste_en
    ConsumerApiKey ..> Database : persiste_en
    RagNode ..> Database : persiste_en
    RagConfig ..> Database : persiste_en
    Tool ..> Database : persiste_en
    Skill ..> Database : persiste_en
    ObservationRecord ..> Database : persiste_en

    %% Relaciones estructurales entre entidades
    User "1" -- "*" ConsumerApiKey : posee
    ConsumerApiKey "*" -- "1" RagNode : autoriza_acceso
    RagNode "1" *-- "1" RagConfig : provee_parametros
    RagNode "1" o-- "*" Tool : expone
    RagNode "1" o-- "*" Skill : equipa
    RagNode "1" -- "*" ObservationRecord : audita_en
    User "1" -- "*" ObservationRecord : invocado_por
```

---

## 5. Diagrama de Secuencia

El diagrama de secuencia ilustra a `control_ConsumirRagServidorMCP` operando como **Facade**, transformando los descriptores y resultados mediante **`McpProtocolAdapter`** (**Adapter**), ejecutando polimórficamente cada herramienta mediante **`IMcpToolCommand`** (**Command**) y protegiendo la infraestructura con **`ReadOnlyCypherProxy`** y **`SsrfProtectionProxy`** (**Proxy**).

```mermaid
sequenceDiagram
    autonumber
    actor Agent as "«boundary»<br/>MCPAgentClient"
    participant Pre as "«control»<br/>ipPreLimiter (300 req/min por IP, memoria local)"
    participant MW as "«control»<br/>McpRagAuthMiddleware"
    participant MRL as "«control»<br/>mcpRateLimit (prefix 'mcp-rag', 120 req/min por usuario+RAG)"
    participant Cache as "«control»<br/>ragQueryCacheService"
    participant Transport as "«boundary»<br/>SSEServerTransport"
    participant Ctrl as "«control»<br/>control_ConsumirRagServidorMCP"
    participant Adapter as "«control»<br/>McpProtocolAdapter"
    participant Cmd as "«interface»<br/>IMcpToolCommand"
    participant ExecCtx as "«control»<br/>RagExecutionContext"
    participant RagRepo as "«control»<br/>RagNodeRepository"
    participant CfgRepo as "«control»<br/>RagConfigRepository"
    participant Router as "«control»<br/>Neo4jTenantRouter"
    participant EmbRes as "«control»<br/>EmbeddingConfigResolver"
    participant LLMH as "«control»<br/>LLMHelper"
    participant InfSvc as "«control»<br/>RagInferenceService"
    participant CypherProxy as "«control»<br/>ReadOnlyCypherProxy"
    participant SsrfProxy as "«control»<br/>SsrfProtectionProxy"
    participant ObsSvc as "«control»<br/>ObservationRecorderService"
    participant KeyEnt as "«entity»<br/>ConsumerApiKey"
    participant RagEnt as "«entity»<br/>RagNode"
    participant CfgEnt as "«entity»<br/>RagConfig"
    participant SkillEnt as "«entity»<br/>Skill"
    participant ToolEnt as "«entity»<br/>Tool"
    participant ObsEnt as "«entity»<br/>ObservationRecord"
    participant DB as "«boundary»<br/>Database"
    participant Neo4j as "«boundary»<br/>Neo4jGraphDB"
    participant ExtTool as "«boundary»<br/>ExternalToolEndpoint"

    %% 1. Establecimiento del canal SSE (Facade)
    Agent->>Pre: conectarSSE(ragId, apiKey)
    Pre->>Pre: checkIpLimit(req) — 300 req/min por IP en memoria local (tope MAX_MEMORY_ENTRIES = 10000, 0 comandos Upstash), montado en index.js sobre /api, /v1 y /mcp/rags
    alt req.ip superó 300 req/min
        Pre-->>Agent: 429 Too Many Requests
    else Dentro de límite IP
        Pre->>MW: validarApiKey(req)
        MW->>KeyEnt: findByHash(keyHash)
        KeyEnt->>DB: findApiKeyByHash(keyHash)
        DB-->>KeyEnt: keyRow
        KeyEnt->>KeyEnt: new(keyRow)
        KeyEnt-->>MW: keyRecord { user_id, rag_id, status }
        alt API Key inválida o revocada
            MW->>Adapter: toMcpErrorResponse(-32001, "Unauthorized")
            Adapter-->>MW: rpcError
            MW-->>Agent: 401 Unauthorized (JSON-RPC Error)
        else API Key sin acceso al ragId solicitado (scope/propiedad)
            MW->>Adapter: toMcpErrorResponse(-32003, "Forbidden")
            Adapter-->>MW: rpcError
            MW-->>Agent: 403 Forbidden (JSON-RPC Error)
        else API Key válida y autorizada
            MW->>MRL: checkMcpLimit(callerUserId, ragId) — ventana fija atómica Lua (prefix 'mcp-rag', 120 req/min)
            alt Límite mcpRateLimit excedido (> 120 req/min)
                MRL-->>Agent: 429 Too Many Requests
            else Dentro de cuota MCP
                MRL->>Ctrl: establecerCanalSSE(ragId, callerUserId, res)
                Ctrl->>Transport: iniciarConexion("/mcp/rags/:ragId", res)
                Transport-->>Agent: recibirEvento("endpoint", "/mcp/rags/:ragId?sessionId=...")
            end
        end
    end

    %% 2. Descubrimiento de Herramientas (Facade + Command + Adapter)
    Agent->>Ctrl: enviarMensajeRpc(sessionId, "tools/list", {})
    Ctrl->>Ctrl: descubrirHerramientas(ragId)
    Ctrl->>RagEnt: findById(ragId)
    RagEnt->>DB: getRagNode(ragId)
    DB-->>RagEnt: ragRow
    alt Nodo RAG o sesión SSE no encontrados
        Ctrl->>Adapter: toMcpErrorResponse(-32004, "Not Found")
        Adapter-->>Ctrl: rpcError
        Ctrl-->>Agent: 404 Not Found (JSON-RPC Error)
    else Nodo RAG encontrado
        RagEnt->>RagEnt: new(ragRow)
        RagEnt-->>Ctrl: node
        Ctrl->>CfgEnt: findByRagId(ragId)
        CfgEnt->>DB: getRagConfig(ragId)
        DB-->>CfgEnt: cfgRow
        CfgEnt->>CfgEnt: new(cfgRow)
        CfgEnt-->>Ctrl: config
        Ctrl->>Cmd: getToolDescriptor()
        Cmd-->>Ctrl: descriptors[]
        Ctrl->>Adapter: toMcpToolList(descriptors)
        Adapter-->>Ctrl: mcpToolsSchema
        Ctrl-->>Agent: 200 OK JSON-RPC { tools: mcpToolsSchema }
    end

    %% 3. Despacho Polimórfico de Comandos (Command + Proxy + Adapter)
    rect rgb(240, 248, 255)
        Note over Agent,ExtTool: Patrones Command + Protection Proxy + Adapter en tools/call
        Agent->>Ctrl: enviarMensajeRpc(sessionId, "tools/call", { name, arguments })
        Ctrl->>Ctrl: despacharToolCall(name, arguments, sessionCtx)

        alt Comando == SearchContextCommand ("search_context")
            Ctrl->>Cmd: execute({ query, topK, preComputedEmbedding }, sessionCtx)
            Note over Cmd,ExecCtx: Fase 3: si llega preComputedEmbedding se valida con validateAndNormalizePreComputedEmbedding (solo embSpec.isLocal, 384 dimensiones exactas, typeof x === 'number' && Number.isFinite(x) sin coerción null/boolean, re-normalización L2 y rechazo de norma 0 -> 400 PRECOMPUTED_EMBEDDING_*), en caso contrario se resuelve el embedding por texto
            Cmd->>ExecCtx: load(ragId, deps)
            alt ragId es UUID canónico (Fast-path paralelo 1 RTT)
                ExecCtx->>RagRepo: findByIdForInference(ragId)
                ExecCtx->>CfgRepo: findByRagId(ragId)
            else ragId es slug textual (Ruta segura de 2 pasos)
                ExecCtx->>RagRepo: findByIdForInference(slug)
                RagRepo-->>ExecCtx: rag { id, storage_tier, db_engine }
                ExecCtx->>CfgRepo: findByRagId(rag.id)
            end
            RagRepo-->>ExecCtx: rag
            CfgRepo-->>ExecCtx: config
            ExecCtx->>Router: buildCredentials(dbEngine, config, rag)
            Router-->>ExecCtx: storeCredentials (aura_personal / render_community / byodb)
            ExecCtx->>EmbRes: resolveEmbeddingSpec(config, rag)
            EmbRes-->>ExecCtx: embSpec { provider: edge-ai / Xenova/multilingual-e5-small (384d) | remoto, model, apiKey }
            ExecCtx-->>Cmd: ctx { ragId, dbEngine, storeCredentials, embedding }
            Note over Cmd,InfSvc: SearchContextCommand.execute admite preComputedEmbedding opcional | sin él, edge-ai usa Xenova/multilingual-e5-small (384d) vía cola LLMHelper (priority='query', concurrencia 1, single-flight inFlightEmbeddings con role en la clave y waiters independientes AbortSignal/timeout, role='query' [M3], ONNX 1 thread + TTL 300s + dispose [M1]) | Neo4j: caché SHOW INDEXES (invalidada en errores de índice), SAFE_INDEX_NAME_RE, driverCache LRU+TTL con refcount activeSessions (incl. runReadOnlyQuery/verifyConnection), timeout 8000 ms en vectorSearch (corta fallback coseno si expira) | Pinecone: frequency_level $ne 0
            Note over Cmd,InfSvc: Fase 3: dos vías — 1) consulta por texto: embedding y contexto se sirven de ragQueryCacheService (getOrComputeEmbedding con TTL 3600 s, getOrComputeContext con TTL 120 s, clave rag:qemb:<modelo>:<sha256> y rag:qctx:<ragId>:<topK>:<sha256>), 2) preComputedEmbedding: se omite la caché de contexto, la caché del vector y el registro en ObservationRecorderService (evita envenenamiento de caché multi-usuario)
            Note over Cmd,LLMH: Fase 1: la cola ONNX tiene concurrencia 1 y prioridad query (0) > ingest (1) > cron (2) con EDGE_QUEUE_TIMEOUT_MS.query = 15000 ms, resolveEdgeModelName consulta getModelConfig('edge-ai', raw) y rechaza bge-small y nomic-embed (768d, removed: true) con EDGE_MODEL_REMOVED
            opt Consulta por texto sin preComputedEmbedding
                Cmd->>Cache: getOrComputeEmbedding(model, query, computeFn) [TTL 3600 s]
                opt Cache miss de embedding
                    Cmd->>LLMH: getEmbedding(query, { role: "query", priority: "query" })
                    LLMH-->>Cmd: embedding[] (384d)
                end
                Cmd->>Cache: getOrComputeContext(ragId, topK, query, retrieveFn) [TTL 120 s]
            end
            Cmd->>InfSvc: retrieveRelevantContext(storeCredentials, embedding, ctx.ragId, topK, query)
            InfSvc->>Neo4j: vectorSearchContext(ctx.ragId, query, topK)
            Neo4j-->>InfSvc: contextChunks
            InfSvc-->>Cmd: contextChunks
            Cmd-->>Ctrl: domainResult

        else Comando == RunCypherCommand ("run_cypher")
            Ctrl->>Cmd: execute({ query }, sessionCtx)
            Cmd->>ExecCtx: load(ragId, { resolveStoreCredentials: false })
            ExecCtx->>RagRepo: findByIdForInference(ragId)
            ExecCtx->>CfgRepo: findByRagId(rag.id)
            RagRepo-->>ExecCtx: rag
            CfgRepo-->>ExecCtx: config
            ExecCtx-->>Cmd: ctx { rag, config, dbEngine }
            Cmd->>Router: buildCredentials(dbEngine, config, rag)
            Router-->>Cmd: credentials
            Cmd->>CypherProxy: executeSafeCypher(credentials, ctx.ragId, query, auditCtx)
            CypherProxy->>CypherProxy: assertReadOnly(query)
            CypherProxy->>Neo4j: executeReadOnlyCypher(ctx.ragId, query)
            Neo4j-->>CypherProxy: graphRecords
            CypherProxy-->>Cmd: graphRecords
            Cmd-->>Ctrl: domainResult

        else Comando == GetSkillsCommand ("get_skills")
            Ctrl->>Cmd: execute({}, sessionCtx)
            Cmd->>SkillEnt: findByRagId(ragId)
            SkillEnt->>DB: getSkillsByRagId(ragId)
            DB-->>SkillEnt: skillRows
            SkillEnt->>SkillEnt: new(skillRows)
            SkillEnt-->>Cmd: skillsList
            Cmd-->>Ctrl: domainResult

        else Comando == ExecuteMcpToolCommand ("execute_mcp_tool")
            Ctrl->>Cmd: execute({ toolId, input }, sessionCtx)
            Cmd->>ToolEnt: findByIdAndRag(toolId, ragId)
            ToolEnt->>DB: getToolById(toolId, ragId)
            DB-->>ToolEnt: toolRow
            ToolEnt->>ToolEnt: new(toolRow)
            ToolEnt-->>Cmd: toolRecord { mcp_url, headers_enc }
            Cmd->>SsrfProxy: invokeExternalTool(toolRecord, input)
            SsrfProxy->>SsrfProxy: validateSafeUrl(toolRecord.mcp_url)
            SsrfProxy->>SsrfProxy: decryptToolHeaders(toolRecord.headers_enc)
            Note over SsrfProxy,ExtTool: Fase 1 (D02): DNS pinning nativo node:http/https (lookup custom por IP al abrir socket TCP/TLS, preservando SNI y Host) y tope duro de respuesta 2 MB (502 MCP_RESPONSE_TOO_LARGE)
            SsrfProxy->>ExtTool: postExecution(safeUrl, decryptedHeaders, input)
            ExtTool-->>SsrfProxy: externalResponse
            SsrfProxy-->>Cmd: externalResponse
            Cmd-->>Ctrl: domainResult
        end

        Ctrl->>Adapter: toMcpContentResponse(domainResult)
        Adapter-->>Ctrl: mcpFormattedResponse
        alt toolName !== 'get_skills' && !(toolName === 'search_context' && Array.isArray(args?.preComputedEmbedding))
            Ctrl->>ObsSvc: recordFromMcpRagTool(name, ragId, callerUserId, domainResult)
            ObsSvc->>ObsEnt: create(observationData)
            ObsEnt->>DB: insertObservation(observationData)
            DB-->>ObsEnt: obsRow
            ObsEnt->>ObsEnt: new(obsRow)
            ObsEnt-->>ObsSvc: observationEntity
            ObsSvc-->>Ctrl: observationEntity
        else get_skills o search_context con preComputedEmbedding
            Note over Ctrl,ObsSvc: despacharToolCall omite explícitamente ObservationRecorderService.recordFromMcpRagTool
        end
        Ctrl-->>Agent: 200 OK JSON-RPC Result (mcpFormattedResponse)
    end
```

### 5.1 Niveles de Seguridad Transaccional (ACID y Cerramiento)

| Transacción / Operación | Cerramiento (*Locking*) | Aislamiento (ANSI SQL) | Consistencia | Durabilidad | Atomicidad |
| :--- | :--- | :--- | :--- | :--- | :--- |
| **Cobro y reembolso de herramienta MCP integrada (`execute_mcp_tool`)** | Nivel de **fila** (`FOR UPDATE` sobre `users` y `mcp_usage_log`) | **Read Committed** (default PostgreSQL) | **Fuerte (Strong)** | **Síncrona / Estricta (Strict)** | RPCs `atomic_mcp_charge` y `atomic_mcp_refund`: debitan créditos del dueño del RAG antes de invocar `ExternalToolEndpoint` y reembolsan atómicamente si ocurre timeout, HTTP 5xx o bloqueo SSRF. |
| **Persistencia de sesiones MCP y auditoría de seguridad** | Nivel de **fila** (`INSERT`/`UPDATE` en `mcp_sessions` y `mcp_security_audit_log`) | **Read Committed** (default PostgreSQL) | **Fuerte (Strong)** | **Síncrona / Estricta (Strict)** | Operaciones ACID individuales sobre `mcp_sessions` (indexada por `idx_mcp_sessions_rag_status_exp`) y `mcp_security_audit_log` (bloqueos de `ReadOnlyCypherProxy` y `SsrfProtectionProxy`). |
| **Telemetría de herramientas MCP (`observation_records`)** | Nivel de **fila** (`INSERT` en `observation_records`) | **Read Committed** (default PostgreSQL) | **Eventual (Eventual)** | **Asíncrona / Relajada (Relaxed)** | `ObservationRecorderService.recordFromMcpRagTool` registra evidencia *fire-and-forget* (omitida explícitamente en `get_skills` y `search_context` con `preComputedEmbedding`). |
| **Transporte SSE, rate limit y caché de consulta** | **Sin bloqueo BD** (script Lua en Redis para `ratelimit:mcp-rag:<userId>:<ragId>` y `ragQueryCacheService`; RAM en `SSEServerTransport` e `ipPreLimiter`) | N/A (Redis / memoria local) | **Eventual (Eventual)** (embeddings TTL 3600 s, contexto TTL 120 s, API key TTL 60 s) | **En Memoria (No Durability)** | Estado de sesión `SSEServerTransport` en memoria de instancia única; script Lua `INCR + EXPIRE` (`120 req/min`) y caché de embeddings/contexto en Upstash Redis (omitida si llega `preComputedEmbedding`). |

---

> [!NOTE]
> **Postcondición y Trazabilidad de Estereotipos**:
> - **`<<boundary>>`**: `MCPAgentClient`, `SSEServerTransport`, `Database`, `Neo4jGraphDB` y `ExternalToolEndpoint`.
> - **`<<interface>>`**: `IMcpToolCommand`.
> - **`<<control>>`**: `control_ConsumirRagServidorMCP` (Facade y fabricación pura), `ipPreLimiter`, `McpRagAuthMiddleware`, `mcpRateLimit`, `ragQueryCacheService`, `SearchContextCommand`, `RunCypherCommand`, `GetSkillsCommand`, `ExecuteMcpToolCommand`, `McpProtocolAdapter`, `ReadOnlyCypherProxy`, `SsrfProtectionProxy`, `RagExecutionContext`, `Neo4jTenantRouter`, `EmbeddingConfigResolver`, `RagNodeRepository`, `RagConfigRepository`, `LLMHelper`, `RagInferenceService` y `ObservationRecorderService`.
> - **`<<entity>>`**: `User`, `ConsumerApiKey`, `RagNode`, `RagConfig`, `Tool`, `Skill` y `ObservationRecord`.

---

## 6. Persistencia, Infraestructura y Recursos

### 6.1 Tablas y RPCs Afectadas
- **Tablas:** `consumer_api_keys` (lookup por `api_key_hash`), `rag_nodes`, `rag_configs`, `tools` (incl. `headers_enc`), `skills`, `mcp_sessions`, `mcp_security_audit_log`, `observation_records` (`recordFromMcpRagTool`).
- **Índices clave:** `idx_mcp_sessions_rag_status_exp` (sesiones activas y expiración en `mcp_sessions`) e `idx_mcp_security_audit_rag_created` (auditoría cronológica en `mcp_security_audit_log`).
- **Códigos de error de validación `preComputedEmbedding` (`400 Bad Request`):** `PRECOMPUTED_EMBEDDING_NOT_ALLOWED`, `INVALID_DIMENSION`, `INVALID_VALUES`, `ZERO_NORM`.
- **Modelos relacionados:** [DER_02_Nodos_RAG_Config_Fuentes_Ingesta](../D_entidad_Relacion/DER_02_Nodos_RAG_Config_Fuentes_Ingesta.md), [DER_01_Identidad_Billetera_PayPal](../D_entidad_Relacion/DER_01_Identidad_Billetera_PayPal.md), [DER_04_Aprendizaje_Continuo_Utility_Ledger](../D_entidad_Relacion/DER_04_Aprendizaje_Continuo_Utility_Ledger.md), [DER_05_Servidores_MCP_Comunidad_Scripts_Discusiones](../D_entidad_Relacion/DER_05_Servidores_MCP_Comunidad_Scripts_Discusiones.md), [DER_07_Grafo_Vectores_Neo4j](../D_entidad_Relacion/DER_07_Grafo_Vectores_Neo4j.md) y [D_Entidad_Relacion](../D_entidad_Relacion/D_Entidad_Relacion.md).

### 6.2 Infraestructura y Nodos de Hardware

| Nodo de Hardware | Rol en CU12 | Parámetro / Restricción Clave |
| :--- | :--- | :--- |
| **[03_Render_Backend_API_Workers](../Recursos_hardware/03_Render_Backend_API_Workers.md)** | Mantiene sesiones `SSEServerTransport`, ejecuta `control_ConsumirRagServidorMCP`, cola ONNX `LLMHelper` y proxies. | **1 réplica** por afinidad SSE; `EDGE_QUEUE_TIMEOUT_MS.query = 15000 ms`, `EDGE_AI_ONNX_THREADS=1`; `inferenceContextCache.js` en RAM local (`maxSize: 200`, `ttlMs: 30s`, `0` PostgREST / `0` Redis `*_enc` en HIT para claves ligadas y globales, `D17`); sin `store.verifyConnection` en `SearchContextCommand.execute` (`McpRagCommands.js`, `D10`); cierre limpio de sesiones locales vía `mcpSessionContext.closeAllLocalSessions()` en `SIGTERM`/`SIGINT` (`D11`). |
| **[04_Render_Neo4j_Community_Docker](../Recursos_hardware/04_Render_Neo4j_Community_Docker.md)** | Ejecuta `vectorSearchContext` y `executeReadOnlyCypher` para `render_community`. | `vectorSearch` timeout `8000 ms`, caché `SHOW INDEXES` TTL `5 min`. |
| **[05_Upstash_Redis](../Recursos_hardware/05_Upstash_Redis.md)** | `mcpRateLimit` (`ratelimit:mcp-rag:<userId>:<ragId>`), caché `ragQueryCacheService` (serialización JSON simple + L1 `10s`) y sesiones `mcp:session:*`. `mcpSessionContext.touchSession(sessionId, metadata)` reutiliza `metadata` ya leído (evita `1 GET` redundante) y aplica **throttle adaptativo `min(60s, ttlMs/3)`** actualizando `lastRedisHeartbeat` **solo tras `setEx` exitoso**. | `getOrComputeEmbedding` TTL `3600 s`, `getOrComputeContext` gobernado por `runtimeProtectionPolicy.contextCacheTtlSec` (`120 s`); `120 req/min`. |
| **[06_Supabase_Cloud](../Recursos_hardware/06_Supabase_Cloud.md)** | Auth por `api_key_hash`, `RagExecutionContext.load` (parallel `Promise.all` en UUID) y `observation_records`. | Fast-path de `1 RTT` para UUIDs canónicos. |
| **[07_Neo4j_AuraDB_Personal_y_BYODB](../Recursos_hardware/07_Neo4j_AuraDB_Personal_y_BYODB.md)** | Consultas vectoriales y Cypher de solo lectura para `aura_personal` y `byodb`. | `driverCache` LRU `15` / TTL `30 min` con refcount `activeSessions`. |
| **[08_Pinecone_Cloud_BYODB](../Recursos_hardware/08_Pinecone_Cloud_BYODB.md)** | Búsqueda vectorial BYODB en `search_context` aislada por `namespace = ragId`. | Filtro `{ frequency_level: { $ne: 0 } }`. |
| **[09_Servicios_Externos_APIs](../Recursos_hardware/09_Servicios_Externos_APIs.md)** | Ejecución `execute_mcp_tool` hacia `ExternalToolEndpoint` validado por `SsrfProtectionProxy`. | Descifrado de `headers_enc`, DNS pinning nativo `node:http`/`node:https` (SNI + `Host` preservados) y tope de **`2 MB`** (`502 MCP_RESPONSE_TOO_LARGE`, `D02`). |

- **Flujos transversales:** [DS_Borde_HTTP_y_RateLimit](../diagramas_de_secuencia/DS_Borde_HTTP_y_RateLimit.md) (`ipPreLimiter` + `mcpRateLimit` + `McpRagAuthMiddleware`).
