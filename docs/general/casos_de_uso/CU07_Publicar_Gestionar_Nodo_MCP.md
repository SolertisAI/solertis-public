relacionado con
- [D_CU](../D_CU.md)
- [CU_Actor_01_Tecnico_Creador](CU_Actor_01_Tecnico_Creador.md)
- [D_Clases_general](../D_Clases_general.md)
- [DER_05_Servidores_MCP_Comunidad_Scripts_Discusiones](../D_entidad_Relacion/DER_05_Servidores_MCP_Comunidad_Scripts_Discusiones.md)
- [DER_01_Identidad_Billetera_PayPal](../D_entidad_Relacion/DER_01_Identidad_Billetera_PayPal.md)
- [D_Entidad_Relacion](../D_entidad_Relacion/D_Entidad_Relacion.md)
- [Deudas_Tecnicas](../Deudas_Tecnicas.md)
- [CU12_Consumir_RAG_Servidor_MCP](CU12_Consumir_RAG_Servidor_MCP.md)

# Arquitectura y Diseño CU07: Publicar y Gestionar Nodo MCP (`/api/mcp`)

---

## 1. Ficha Funcional

| Campo | Especificación |
| :--- | :--- |
| **Objetivo** | Permitir a los creadores publicar, actualizar, consultar, buscar y eliminar nodos MCP externos (`runtime = 'external-http'`) en el catálogo de Solertis, garantizando validación de JSON Schema, protección SSRF, control anti-IDOR y anti-Mass Assignment. |
| **Actores** | **Iniciador:** Usuario autenticado / Creador (`[CU_Actor_01_Tecnico_Creador](CU_Actor_01_Tecnico_Creador.md)`).<br>**Secundarios:** Consumidor / Explorador del catálogo (`[CU_Actor_02_Consumidor_Agente](CU_Actor_02_Consumidor_Agente.md)`), `SsrfValidator`, `Database`. |
| **Precondiciones** | 1. Sesión autenticada con JWT válido para `POST`, `PATCH` y `DELETE` (opcional en `GET /:id`).<br>2. `endpoint_url` pública válida (no loopback, RFC1918 ni IMDS).<br>3. `tool_name` único en `mcp_nodes` y `input_schema` compilable con AJV. |
| **Postcondiciones** | Nodo MCP creado/actualizado con *whitelist* estricta, eventos de ciclo de vida y bloqueos SSRF/IDOR registrados en `audit_logs`, y consultas públicas paginadas sin truncamiento. |

### Flujo Principal
1. `McpPublisherUI` envía la solicitud de publicación, edición, borrado o consulta hacia `/api/mcp`.
2. `AuthMiddleware.requireAuth` valida el JWT; en `PATCH`/`DELETE`, `OwnershipMiddleware.verifyOwnership` verifica `creator_id === userId`.
3. `McpPublishGuardChain` valida secuencialmente el JSON Schema (`McpSchemaGuard`), la URL contra SSRF (`SsrfEndpointGuard` $\to$ `SsrfValidator.validateUrl`) y la unicidad de `tool_name` (`ToolNameUniqueGuard`).
4. `McpNodeBuilder` construye el payload aplicando una *whitelist* estricta y normalizando `camelCase → snake_case`.
5. `McpNodeRepository` persiste en `mcp_nodes` y `AuditLogService` registra el evento en `audit_logs`.
6. En lecturas (`GET /:id`, `GET /`, `GET /search`), `McpVisibilityProxy` aplica control anti-IDOR, escapa metacaracteres PostgREST y enriquece votos vía `McpVoteService`.

### Flujos Alternativos y Errores

| Escenario / Condición | Actor / Componente | Respuesta HTTP | Acción del Sistema |
| :--- | :--- | :---: | :--- |
| URL privada, loopback o IMDS (SSRF) | `SsrfEndpointGuard` | `400 Bad Request` | Rechaza con `SSRF_BLOCKED` y audita en `audit_logs`. |
| `input_schema` inválido o campos faltantes | `McpSchemaGuard` | `400 Bad Request` | Corta la cadena antes de persistir. |
| Token JWT ausente o inválido | `AuthMiddleware` | `401 Unauthorized` | Rechaza la petición de escritura. |
| Usuario no es `creator_id` del nodo | `OwnershipMiddleware` | `403 Forbidden` | Bloquea `PATCH`/`DELETE` sobre nodo ajeno. |
| Acceso a nodo `private` por tercero (IDOR) | `McpVisibilityProxy` | `404 Not Found` | Oculta existencia del nodo y audita `MCP_IDOR_READ_BLOCKED`. |
| `tool_name` ya registrado | `ToolNameUniqueGuard` | `409 Conflict` | Retorna `TOOL_NAME_CONFLICT`. |

### Reglas de Negocio Clave
- **Autorización sin roles UI:** Solo se valida identidad JWT y propiedad (`creator_id === userId`), sin chequeos de rol `Tecnico`/`Consumidor`.
- **Anti-Mass Assignment:** Campos protegidos (`is_verified`, `total_calls`, `unique_users`, `avg_response_ms`, `revenue_generated_cents`, `creator_id`) son inmutables desde API.
- **Límites operativos:** `timeout_ms <= 30000`, `runtime = 'external-http'` forzado y paginación acotada a `limit <= 50`.
- **Hardening de Identidad y Anti-SSRF (Fase 1, 2026-12-30):** `McpController` estandarizado a precedencia `req.user?.id || req.user?.sub` sobre `req.user` sellado por `authorize.js` (`D01`), y validación de `endpoint_url` vía `SsrfValidator` con `ipaddr.js` (`D02`).

---

## 2. Contrato de Interfaz (API / Trigger)

| Aspecto | Detalle |
| :--- | :--- |
| **Endpoints HTTP** | `GET /api/mcp` · `GET /api/mcp/search` · `GET /api/mcp/:id` · `POST /api/mcp` · `PATCH /api/mcp/:id` · `DELETE /api/mcp/:id` |
| **Entrada Clave** | **Headers:** `Authorization: Bearer <JWT>` (obligatorio en `POST`/`PATCH`/`DELETE`; opcional en `GET /:id`).<br>**Body (`POST`/`PATCH`):** `{ title, description, tags, tool_name, tool_description, input_schema, output_schema, endpoint_url, timeout_ms, visibility }`.<br>**Query (`GET`):** `q`, `page`, `limit` (`<= 50`). |
| **Respuestas Esperadas** | `200 OK` (detalle/listado/actualización/borrado) · `201 Created` (nodo publicado) · `400 Bad Request` (`SSRF_BLOCKED` / esquema inválido) · `401 Unauthorized` · `403 Forbidden` · `404 Not Found` · `409 Conflict` (`TOOL_NAME_CONFLICT`). |

---

## 3. Arquitectura y Patrones GoF

En este documento se presenta la arquitectura vigente implementada para el **Caso de Uso 07 (Publicar y Gestionar Nodo MCP)**, aplicando el patrón GRASP de **Fabricación Pura**, la arquitectura **BCE (Boundary-Control-Entity)**, los **Patrones de Diseño GoF (Gamma et al.)** y el modelo de autorización desacoplado de roles (`requireAuth` + `verifyOwnership`, sin RBAC por rol de UI) definido en [D_CU](../D_CU.md):
- **`<<boundary>>`**: Interfaz de publicación y exploración de herramientas MCP (`McpPublisherUI`) y capa de persistencia (`Database`).
- **`<<control>>`**: Controlador de caso de uso de fabricación pura (`control_PublicarNodoMCP`) que actúa como **Facade**, middlewares transversales (`AuthMiddleware`, `OwnershipMiddleware`), constructor estricto con *whitelist* (`McpNodeBuilder`), cadena de guardas de publicación (`McpPublishGuardChain`, `McpSchemaGuard`, `SsrfEndpointGuard`, `ToolNameUniqueGuard`), validador de red (`SsrfValidator`), proxy de visibilidad anti-IDOR (`McpVisibilityProxy`), repositorio compartido con CU09 (`McpNodeRepository`), servicio de agregados de votos (`McpVoteService`) y auditoría (`AuditLogService`).
- **`<<interface>>`**: Contratos polimórficas para la cadena de validación (`IMcpPublishGuard`) y el acceso protegido a nodos MCP (`IMcpNodeAccess`).
- **`<<entity>>`**: Entidades de dominio (`McpNode`, `User`, `AuditLog`).

### 3.1 Diagnóstico: Problemas de Mantenibilidad, Performance y Seguridad

La auditoría del código real en `prototipo/backend/routes/mcp.routes.js`, `prototipo/backend/controllers/McpController.js` (`L1–235`) y `prototipo/backend/services/SsrfValidator.js` revela vulnerabilidades de seguridad de severidad crítica/alta y cuellos de botella estructurales:

| Categoría | Severidad | Archivo y Líneas | Hallazgo Técnico en el Código Actual (AS-IS) |
| :--- | :---: | :--- | :--- |
| **Seguridad (Mass Assignment)** | **CRÍTICA** | `controllers/McpController.js:184-209` | `updateMcpNode` clona todo `req.body` (`const updates = { ...req.body }`) y aplica una *blacklist* incompleta (`delete updates.id`, `creator_id`, `created_at`, `source_code`, `sourceCode`, `entrypoint`, `pricePerCallCents`). Un creador puede inyectar y sobrescribir columnas protegidas de negocio y telemetría como **`is_verified`**, **`total_calls`**, **`unique_users`**, **`avg_response_ms`**, **`revenue_generated_cents`**, **`creator_username`** o **`is_active`**. |
| **Seguridad (IDOR de Lectura)** | **CRÍTICA** | `controllers/McpController.js:69-107`<br>`routes/mcp.routes.js:12` | `getMcpTool` atiende la ruta pública `GET /api/mcp/:id` consultando `mcp_nodes` por `id` sin verificar `visibility === 'public'` ni validar si el solicitante es el `creator_id`. Cualquier usuario anónimo o ajeno que conozca o adivine un UUID obtiene `endpoint_url`, `input_schema`, `usage_stats` y `votes` de **nodos MCP privados (`visibility = 'private'`)**. |
| **Seguridad (PostgREST Filter Injection)** | **ALTA** | `controllers/McpController.js:39-48` (`L47`) | `searchMcpTools` interpola directamente `req.query.q` sin escapar caracteres de control de PostgREST (`,`, `(`, `)`, `.`, `*`, `%`, `\`) en `.or(\`title.ilike.%${q}%,tool_name.ilike.%${q}%\`)`. Esto permite inyectar cláusulas de filtro arbitrarias en el AST de PostgREST y alterar la semántica de la consulta. |
| **Performance (Truncamiento 1,000 filas)** | **ALTA** | `controllers/McpController.js:14-18` | `listMcpTools` ejecuta `SELECT PUBLIC_MCP_COLUMNS FROM mcp_nodes WHERE visibility = 'public' ORDER BY created_at DESC` sin paginación (`.range(offset, offset + limit - 1)` ni `count: 'exact'`). Al superar 1,000 nodos públicos, PostgREST trunca silenciosamente el resultado y sobrecarga el enriquecimiento en lote de `McpVoteService.listAggregates` (`L24-31`). |
| **Mantenibilidad (Ausencia de Service/Repository)** | **ALTA** | `controllers/McpController.js:1-235` | Controlador monolítico (382 líneas en total, compartidas entre CRUD de CU07 e invocación de CU09) que mezcla consultas directas a `supabase`, validación manual de ownership duplicada (`L175-182` y `L221-228`), validación SSRF, y enriquecimiento de votos (`L24-31`, `L56-63`, `L91-96`). Impide reutilizar `McpNodeRepository` en CU09 y dificulta pruebas unitarias aisladas. |
| **Seguridad (SSRF sin auditoría y normalización ambigua)** | **MEDIA** | `controllers/McpController.js:126-130, 195-202`<br>`services/SsrfValidator.js:52-130` | `createMcpNode` y `updateMcpNode` invocan `SsrfValidator.defaultInstance.validateUrl(...)`, pero: (1) los intentos SSRF bloqueados no se persisten en `audit_logs` / `mcp_security_audit_log`; (2) `updateMcpNode` lee `updates.endpoint_url || updates.endpointUrl` sin normalizar el nombre de columna antes de `.update()`; (3) `input_schema` no se valida como JSON Schema compilable al publicar, posponiendo el error `500` hasta la invocación (`L270-273`). |
| **Autorización (Ownership embebido)** | **MEDIA** | `routes/mcp.routes.js:11,19,20`<br>`controllers/McpController.js:175-182, 221-228` | Las rutas ya fueron migradas a `authorize()` sin roles (`D_CU`), pero la verificación de propiedad (`creator_id === userId`) sigue duplicada manualmente en el controlador en lugar de centralizarse en `OwnershipMiddleware.verifyOwnership(userId, resourceId)`. |

---

### 3.2 Alcance de la Refactorización (AS-IS vs. TO-BE)

| Dimensión | Estado Actual (AS-IS) | Arquitectura Objetivo (TO-BE) |
| :--- | :--- | :--- |
| **Autenticación y Propiedad** | `authorize()` en rutas + verificación manual repetida `existing.creator_id !== userId` en `updateMcpNode` y `deleteMcpNode`; `getMcpTool` totalmente abierta sin auth opcional. | `AuthMiddleware.requireAuth(req)` en `POST`/`PATCH`/`DELETE`; `OwnershipMiddleware.verifyOwnership(userId, resourceId)` en `PATCH`/`DELETE`; `AuthMiddleware.optionalAuth(req)` en `GET /:id`. **Cero chequeos de roles UI (`Tecnico`/`Consumidor`)**. |
| **Construcción de Payloads (Anti-Mass Assignment)** | Clonado directo `{ ...req.body }` con *blacklist* parcial en `McpController.updateMcpNode`. | **`McpNodeBuilder`** (GoF **Builder**) con *whitelist* estricta de campos editables (`title`, `description`, `tags`, `tool_description`, `input_schema`, `output_schema`, `endpoint_url`, `timeout_ms`, `visibility`), normalización `camelCase → snake_case` e inmutabilidad de campos protegidos. |
| **Validación de Publicación y SSRF** | Validaciones imperativas dispersas en `createMcpNode`/`updateMcpNode`; sin validación de compilación de `input_schema`; sin registro de bloqueos SSRF. | **`McpPublishGuardChain`** (GoF **Chain of Responsibility**): `McpSchemaGuard` → `SsrfEndpointGuard` (delega en `SsrfValidator.validateUrl(rawUrl)` y registra bloqueos en `AuditLogService.logEvent`) → `ToolNameUniqueGuard`. |
| **Control de Visibilidad (Anti-IDOR)** | `GET /api/mcp/:id` retorna nodos privados a cualquier cliente anónimo o ajeno. | **`McpVisibilityProxy`** (GoF **Protection Proxy**): exige `visibility === 'public' || creator_id === requesterId`; rechaza accesos no autorizados registrando el evento en `AuditLogService` antes de cargar `usage_stats` o `votes`. |
| **Búsqueda y Listado Paginado** | `searchMcpTools` vulnerable a PostgREST Filter Injection; `listMcpTools` sin paginación (truncamiento silencioso a 1,000 filas). | **`McpVisibilityProxy.sanitizeSearchQuery(rawQuery)`** escapa metacaracteres PostgREST y delega en `McpNodeRepository.searchPublicPaginated(safeTerm, limit, offset)` y `findPublicPaginated(limit, offset)` con límites acotados (`max 50`) y metadatos `{ page, limit, total, hasMore }`. |
| **Persistencia y Reutilización** | Queries Supabase acopladas en `McpController.js`. | **`McpNodeRepository`** encapsula todo el acceso a `mcp_nodes` y `mcp_usage_log` (compartido directamente con **CU09: Invocar Herramienta MCP**) sobre el boundary `Database`. |
| **Auditoría Persistente** | Solo `logger.warn` en consola; sin rastro auditable de publicaciones, cambios de `endpoint_url`, eliminaciones ni bloqueos SSRF/IDOR. | **`AuditLogService.logEvent(userId, action, resourceId, ipAddress, metadata)`** persiste eventos de ciclo de vida y seguridad en `audit_logs` (y `mcp_security_audit_log` para bloqueos de red/acceso MCP). |

---

### 3.3 Patrones de Diseño GoF (Gamma) Aplicados

| Patrón GoF | Categoría | Responsabilidad arquitectónica que resuelve | Aplicación en la arquitectura actual |
| :--- | :--- | :--- | :--- |
| **Facade** | Estructural | `McpController.js` mezcla validación HTTP, reglas de negocio, SSRF, ownership, consultas Supabase y enriquecimiento de votos en un solo bloque procedimental difícil de mantener. | **`control_PublicarNodoMCP`** actúa como fachada de fabricación pura del CU07, coordinando `McpPublishGuardChain`, `McpNodeBuilder`, `McpVisibilityProxy`, `McpNodeRepository`, `McpVoteService` y `AuditLogService`. |
| **Builder** | Creacional | `updateMcpNode` (`L184-209`) usa `{ ...req.body }` con una *blacklist* incompleta (vulnerabilidad **Mass Assignment**) y `createMcpNode`/`updateMcpNode` mezclan nombres `camelCase` y `snake_case`. | **`McpNodeBuilder`** construye paso a paso los payloads de creación (`buildCreatePayload`) y actualización (`buildUpdatePayload`) aplicando una *whitelist* estricta, acotando `timeout_ms <= 30000`, forzando `runtime = 'external-http'` y bloqueando campos protegidos (`is_verified`, `total_calls`, `revenue_generated_cents`, `creator_id`). |
| **Chain of Responsibility** | Comportamiento | Las validaciones de publicación (campos requeridos, compilación de JSON Schema, validación SSRF de `endpoint_url` y unicidad de `tool_name`) están acopladas secuencialmente en el controlador y no son reutilizables entre creación y actualización. | **`IMcpPublishGuard`** y **`McpPublishGuardChain`** encadenan `McpSchemaGuard` → `SsrfEndpointGuard` (delegando en `SsrfValidator.validateUrl(rawUrl)`) → `ToolNameUniqueGuard`. Cada eslabón corta la ejecución con el código HTTP exacto (`400`, `409`) y dispara auditoría ante bloqueos SSRF. |
| **Proxy** | Estructural | 1) `getMcpTool` (`L69-107`) expone nodos privados a terceros (**IDOR de lectura**).<br>2) `searchMcpTools` (`L47`) interpola texto crudo en PostgREST (**Filter Injection**) y `listMcpTools` (`L14-18`) carece de límites de paginación. | **`McpVisibilityProxy`** (implementa `IMcpNodeAccess`) actúa como *Protection Proxy* frente a `McpNodeRepository`: impone la política `visibility === 'public' || creator_id === requesterId` antes de retornar detalles/métricas, sanitiza búsquedas contra Filter Injection y aplica paginación acotada. |

---

## 4. Diagrama de Clases

El diagrama mantiene una correspondencia estricta 1 a 1 con los métodos invocados en el diagrama de secuencia, integrando **Facade**, **Builder**, **Chain of Responsibility** y **Protection Proxy** bajo el controlador de fabricación pura `control_PublicarNodoMCP`, con `Database` como fabricación pura de persistencia y nombres canónicos compartidos (`AuthMiddleware`, `OwnershipMiddleware`, `SsrfValidator`, `AuditLogService`, `McpNodeRepository`).

```mermaid
classDiagram
    class McpPublisherUI {
        <<boundary>>
        +enviarFormularioPublicacion(rawBody)
        +enviarActualizacionNodo(nodeId, rawBody)
        +solicitarDetalleNodo(nodeId)
        +buscarCatalogoMcp(rawQuery, page, limit)
        +eliminarNodo(nodeId)
        +mostrarResultado(statusCode, payload)
    }

    class Database {
        <<boundary>>
        +getUserById(userId)
        +selectMcpNodeById(nodeId)
        +selectMcpCreatorId(nodeId)
        +existsMcpToolName(toolName, excludeNodeId)
        +insertMcpNode(payload)
        +updateMcpNode(nodeId, payload)
        +deleteMcpNode(nodeId)
        +selectPublicMcpNodes(limit, offset)
        +searchPublicMcpNodes(safeTerm, limit, offset)
        +selectMcpUsageStats(nodeId, limit)
        +insertAuditLog(auditRecord)
    }

    %% Middlewares de Seguridad (Sin Roles de UI)
    class AuthMiddleware {
        <<control>>
        +requireAuth(req)
        +optionalAuth(req)
    }

    class OwnershipMiddleware {
        <<control>>
        +verifyOwnership(userId, resourceId)
    }

    %% Patrón Facade en el Controlador de Caso de Uso (Fabricación Pura)
    class control_PublicarNodoMCP {
        <<control>>
        -UUID currentUserId
        -UUID targetNodeId
        -McpNode activeNode
        -Object sanitizedPayload
        +publicarNodoMCP(userId, rawBody, clientIp)
        +actualizarNodoMCP(userId, nodeId, rawBody, clientIp)
        +eliminarNodoMCP(userId, nodeId, clientIp)
        +consultarNodoMCP(nodeId, requesterId, clientIp)
        +listarNodosPublicos(page, limit)
        +buscarNodosMCP(rawQuery, page, limit)
    }

    %% Patrón Chain of Responsibility para Validación de Publicación
    class IMcpPublishGuard {
        <<interface>>
        +setNext(nextGuard)
        +validate(context)
    }

    class McpPublishGuardChain {
        <<control>>
        -IMcpPublishGuard headGuard
        +validateForCreate(context)
        +validateForUpdate(context)
    }

    class McpSchemaGuard {
        <<control>>
        -IMcpPublishGuard nextGuard
        +setNext(nextGuard)
        +validate(context)
    }

    class SsrfEndpointGuard {
        <<control>>
        -IMcpPublishGuard nextGuard
        +setNext(nextGuard)
        +validate(context)
    }

    class ToolNameUniqueGuard {
        <<control>>
        -IMcpPublishGuard nextGuard
        +setNext(nextGuard)
        +validate(context)
    }

    class SsrfValidator {
        <<control>>
        +validateUrl(rawUrl)
        +validateHost(hostname)
        +isPrivateIp(ip)
    }

    %% Patrón Builder con Whitelist Anti-Mass Assignment
    class McpNodeBuilder {
        <<control>>
        -String[] CREATE_WHITELIST
        -String[] UPDATE_WHITELIST
        +buildCreatePayload(rawBody, userId, username)
        +buildUpdatePayload(rawBody)
    }

    %% Patrón Protection Proxy Anti-IDOR y Sanitización de Búsqueda
    class IMcpNodeAccess {
        <<interface>>
        +getNodeDetail(nodeId, requesterId, clientIp)
        +listPublicNodes(page, limit)
        +searchPublicNodes(rawQuery, page, limit)
    }

    class McpVisibilityProxy {
        <<control>>
        +getNodeDetail(nodeId, requesterId, clientIp)
        +listPublicNodes(page, limit)
        +searchPublicNodes(rawQuery, page, limit)
        +sanitizeSearchQuery(rawQuery)
    }

    %% Repositorio Compartido con CU09 y Servicios Auxiliares
    class McpNodeRepository {
        <<control>>
        +findById(nodeId)
        +findCreatorId(nodeId)
        +existsByToolName(toolName, excludeNodeId)
        +create(payload)
        +update(nodeId, payload)
        +delete(nodeId)
        +findPublicPaginated(limit, offset)
        +searchPublicPaginated(safeTerm, limit, offset)
        +findRecentUsageStats(nodeId, limit)
    }

    class McpVoteService {
        <<control>>
        +getAggregates(mcpNodeIds)
    }

    class AuditLogService {
        <<control>>
        +logEvent(userId, action, resourceId, ipAddress, metadata)
    }

    %% Entidades de Dominio
    class McpNode {
        <<entity>>
        +UUID id
        +UUID creator_id
        +String creator_username
        +String title
        +String description
        +String[] tags
        +String tool_name
        +String tool_description
        +JSONB input_schema
        +JSONB output_schema
        +String runtime
        +String endpoint_url
        +Integer timeout_ms
        +Integer price_per_call_cents
        +String visibility
        +Boolean is_verified
        +Boolean is_active
        +Integer total_calls
        +DateTime created_at
        +DateTime updated_at
        +new(data)
        +findById(nodeId)
        +findCreatorId(nodeId)
        +existsByToolName(toolName, excludeNodeId)
        +create(payload)
        +update(nodeId, payload)
        +delete(nodeId)
        +findPublicPaginated(limit, offset)
        +searchPublicPaginated(safeTerm, limit, offset)
        +findRecentUsageStats(nodeId, limit)
    }

    class User {
        <<entity>>
        +UUID id
        +String username
        +String email
        +Numeric credits
        +new(data)
        +getUsername(userId)
    }

    class AuditLog {
        <<entity>>
        +UUID id
        +UUID user_id
        +String action
        +String resource_id
        +String ip_address
        +JSONB metadata
        +DateTime created_at
        +new(data)
        +create(auditRecord)
    }

    %% Relaciones de Entrada y Seguridad
    McpPublisherUI ..> AuthMiddleware : envia_peticion_http
    AuthMiddleware ..> OwnershipMiddleware : autoriza_mutacion_propia
    AuthMiddleware ..> control_PublicarNodoMCP : invoca_con_identidad
    OwnershipMiddleware ..> McpNodeRepository : consulta_creator_id
    OwnershipMiddleware ..> control_PublicarNodoMCP : permite_edicion_o_borrado

    %% Relaciones de la Fachada (control_PublicarNodoMCP)
    control_PublicarNodoMCP ..> McpPublishGuardChain : valida_reglas_publicacion
    control_PublicarNodoMCP ..> McpNodeBuilder : construye_payload_seguro
    control_PublicarNodoMCP ..> IMcpNodeAccess : consulta_y_busca_protegido
    control_PublicarNodoMCP ..> McpNodeRepository : persiste_y_elimina
    control_PublicarNodoMCP ..> AuditLogService : registra_auditoria
    control_PublicarNodoMCP ..> User : obtiene_username_creador
    control_PublicarNodoMCP ..> McpNode : gestiona_estado

    %% Relaciones del Patrón Chain of Responsibility
    McpPublishGuardChain o-- IMcpPublishGuard : encadena
    IMcpPublishGuard <|.. McpSchemaGuard
    IMcpPublishGuard <|.. SsrfEndpointGuard
    IMcpPublishGuard <|.. ToolNameUniqueGuard
    SsrfEndpointGuard ..> SsrfValidator : valida_url_ssrf
    SsrfEndpointGuard ..> AuditLogService : audita_bloqueo_ssrf
    ToolNameUniqueGuard ..> McpNodeRepository : verifica_unicidad_tool_name

    %% Relaciones del Patrón Protection Proxy
    IMcpNodeAccess <|.. McpVisibilityProxy
    McpVisibilityProxy ..> McpNodeRepository : delega_lectura_autorizada
    McpVisibilityProxy ..> McpVoteService : enriquece_votos
    McpVisibilityProxy ..> AuditLogService : audita_intento_idor

    %% Relaciones de Controls hacia Entidades y de Entidades hacia Database
    McpNodeRepository ..> McpNode : delega_persistencia_y_lectura
    AuditLogService ..> AuditLog : delega_bitacora
    McpNode ..> Database : ejecuta_consultas_sql
    User ..> Database : consulta_usuario
    AuditLog ..> Database : inserta_bitacora

    %% Relaciones Estructurales entre Entidades
    User "1" -- "*" McpNode : publica
    User "1" -- "*" AuditLog : genera
```

---

## 5. Diagrama de Secuencia

El diagrama de secuencia detalla los cinco flujos críticos de **CU07** con entradas y salidas explícitas en cada invocación: (1) publicación validada por cadena de guardas y *builder*, (2) actualización protegida por *ownership* y *whitelist* anti-Mass Assignment, (3) consulta individual protegida por `McpVisibilityProxy` anti-IDOR, (4) listado público paginado (`GET /api/mcp`) y búsqueda pública sanitizada (`GET /api/mcp/search`) contra PostgREST Filter Injection, y (5) eliminación protegida por *ownership* y auditoría (`DELETE /api/mcp/:id`).

```mermaid
sequenceDiagram
    autonumber
    actor UI as "«boundary»<br/>McpPublisherUI"
    participant Auth as "«control»<br/>AuthMiddleware"
    participant Own as "«control»<br/>OwnershipMiddleware"
    participant Ctrl as "«control»<br/>control_PublicarNodoMCP"
    participant Chain as "«control»<br/>McpPublishGuardChain"
    participant Ssrf as "«control»<br/>SsrfValidator"
    participant Builder as "«control»<br/>McpNodeBuilder"
    participant Proxy as "«control»<br/>McpVisibilityProxy"
    participant Repo as "«control»<br/>McpNodeRepository"
    participant Votes as "«control»<br/>McpVoteService"
    participant Audit as "«control»<br/>AuditLogService"
    participant UserEnt as "«entity»<br/>User"
    participant NodeEnt as "«entity»<br/>McpNode"
    participant AuditEnt as "«entity»<br/>AuditLog"
    participant DB as "«boundary»<br/>Database"

    %% 1. Publicar Nodo MCP (POST /api/mcp)
    rect rgb(240, 248, 255)
        Note over UI,DB: Flujo 1: Publicar Nodo MCP (Chain of Responsibility + Builder + Audit)
        UI->>Auth: enviarFormularioPublicacion(rawBody { title, toolName, inputSchema, endpointUrl, visibility })
        Auth->>Auth: requireAuth(req)
        Auth-->>Ctrl: publicarNodoMCP(userId, rawBody, clientIp)

        Ctrl->>Chain: validateForCreate({ rawBody, userId, clientIp })
        Note right of Chain: McpSchemaGuard valida campos + compila input_schema (AJV)
        Chain->>Ssrf: validateUrl(rawBody.endpointUrl)
        alt URL inválida o IP privada/IMDS (SSRF)
            Ssrf-->>Chain: throws SsrfValidationError("SSRF_BLOCKED")
            Chain->>Audit: logEvent(userId, "MCP_SSRF_BLOCKED", rawBody.toolName, clientIp, { endpointUrl })
            Audit->>AuditEnt: create(auditRecord)
            AuditEnt->>DB: insertAuditLog(auditRecord)
            DB-->>AuditEnt: auditRow
            AuditEnt->>AuditEnt: new(auditRow)
            AuditEnt-->>Audit: auditLog (AuditLog)
            Chain-->>Ctrl: ValidationFailure(400, "SSRF_BLOCKED")
            Ctrl-->>UI: mostrarResultado(400, { error, code: "SSRF_BLOCKED" })
        else URL segura -> ToolNameUniqueGuard
            Ssrf-->>Chain: parsedUrl (OK)
            Chain->>Repo: existsByToolName(rawBody.toolName, null)
            Repo->>NodeEnt: existsByToolName(rawBody.toolName, null)
            NodeEnt->>DB: existsMcpToolName(rawBody.toolName, null)
            DB-->>NodeEnt: exists (boolean)
            NodeEnt-->>Repo: exists (boolean)
            Repo-->>Chain: exists (boolean)
            alt tool_name duplicado (exists == true)
                Chain-->>Ctrl: ValidationFailure(409, "TOOL_NAME_CONFLICT")
                Ctrl-->>UI: mostrarResultado(409, { error: "tool_name ya existe" })
            else Validación completa aprobada
                Chain-->>Ctrl: ValidationSuccess(OK)
                Ctrl->>UserEnt: getUsername(userId)
                UserEnt->>DB: getUserById(userId)
                DB-->>UserEnt: userRecord { id, username }
                UserEnt->>UserEnt: new(userRecord)
                UserEnt-->>Ctrl: username
                Ctrl->>Builder: buildCreatePayload(rawBody, userId, username)
                Builder-->>Ctrl: sanitizedPayload { title, tool_name, endpoint_url, runtime: "external-http", price_per_call_cents: 0, visibility }
                Ctrl->>Repo: create(sanitizedPayload)
                Repo->>NodeEnt: create(sanitizedPayload)
                NodeEnt->>DB: insertMcpNode(sanitizedPayload)
                DB-->>NodeEnt: createdRow
                NodeEnt->>NodeEnt: new(createdRow)
                NodeEnt-->>Repo: createdNode (McpNode)
                Repo-->>Ctrl: createdNode (McpNode)
                Ctrl->>Audit: logEvent(userId, "MCP_NODE_CREATED", createdNode.id, clientIp, { tool_name, visibility })
                Audit->>AuditEnt: create(auditRecord)
                AuditEnt->>DB: insertAuditLog(auditRecord)
                DB-->>AuditEnt: auditRow
                AuditEnt->>AuditEnt: new(auditRow)
                AuditEnt-->>Audit: auditLog (AuditLog)
                Ctrl-->>UI: mostrarResultado(201, { data: createdNode })
            end
        end
    end

    %% 2. Actualizar Nodo MCP con Whitelist (PATCH /api/mcp/:id)
    rect rgb(245, 255, 245)
        Note over UI,DB: Flujo 2: Actualizar Nodo MCP (Ownership + Builder Whitelist Anti-Mass Assignment)
        UI->>Auth: enviarActualizacionNodo(nodeId, rawBody)
        Auth->>Auth: requireAuth(req)
        Auth->>Own: verifyOwnership(userId, nodeId)
        Own->>Repo: findCreatorId(nodeId)
        Repo->>NodeEnt: findCreatorId(nodeId)
        NodeEnt->>DB: selectMcpCreatorId(nodeId)
        DB-->>NodeEnt: creatorId
        NodeEnt-->>Repo: creatorId
        Repo-->>Own: creatorId
        alt creatorId !== userId
            Own-->>UI: mostrarResultado(403, { error: "No tienes permisos sobre este nodo MCP" })
        else Propietario verificado
            Own-->>Ctrl: actualizarNodoMCP(userId, nodeId, rawBody, clientIp)
            Ctrl->>Builder: buildUpdatePayload(rawBody)
            Note right of Builder: Filtra por UPDATE_WHITELIST, descarta is_verified, total_calls, revenue_generated_cents, creator_id
            Builder-->>Ctrl: safeUpdates { title?, description?, endpoint_url?, visibility?, updated_at }
            opt safeUpdates contiene endpoint_url o input_schema
                Ctrl->>Chain: validateForUpdate({ safeUpdates, nodeId, userId, clientIp })
                Chain->>Ssrf: validateUrl(safeUpdates.endpoint_url)
                Ssrf-->>Chain: parsedUrl (OK)
                Chain-->>Ctrl: ValidationSuccess(OK)
            end
            Ctrl->>Repo: update(nodeId, safeUpdates)
            Repo->>NodeEnt: update(nodeId, safeUpdates)
            NodeEnt->>DB: updateMcpNode(nodeId, safeUpdates)
            DB-->>NodeEnt: updatedRow
            NodeEnt->>NodeEnt: new(updatedRow)
            NodeEnt-->>Repo: updatedNode (McpNode)
            Repo-->>Ctrl: updatedNode (McpNode)
            Ctrl->>Audit: logEvent(userId, "MCP_NODE_UPDATED", nodeId, clientIp, { updatedFields })
            Audit->>AuditEnt: create(auditRecord)
            AuditEnt->>DB: insertAuditLog(auditRecord)
            DB-->>AuditEnt: auditRow
            AuditEnt->>AuditEnt: new(auditRow)
            AuditEnt-->>Audit: auditLog (AuditLog)
            Ctrl-->>UI: mostrarResultado(200, { data: updatedNode })
        end
    end

    %% 3. Consultar Nodo MCP con Guarda Anti-IDOR (GET /api/mcp/:id)
    rect rgb(255, 248, 240)
        Note over UI,DB: Flujo 3: Consultar Nodo MCP (McpVisibilityProxy Anti-IDOR)
        UI->>Auth: solicitarDetalleNodo(nodeId)
        Auth->>Auth: optionalAuth(req)
        Auth-->>Ctrl: consultarNodoMCP(nodeId, requesterId, clientIp)
        Ctrl->>Proxy: getNodeDetail(nodeId, requesterId, clientIp)
        Proxy->>Repo: findById(nodeId)
        Repo->>NodeEnt: findById(nodeId)
        NodeEnt->>DB: selectMcpNodeById(nodeId)
        DB-->>NodeEnt: nodeRow
        NodeEnt->>NodeEnt: new(nodeRow)
        NodeEnt-->>Repo: nodeRecord (McpNode | null)
        Repo-->>Proxy: nodeRecord
        alt nodeRecord.visibility == "private" y nodeRecord.creator_id !== requesterId
            Proxy->>Audit: logEvent(requesterId, "MCP_IDOR_READ_BLOCKED", nodeId, clientIp, { visibility: "private" })
            Audit->>AuditEnt: create(auditRecord)
            AuditEnt->>DB: insertAuditLog(auditRecord)
            DB-->>AuditEnt: auditRow
            AuditEnt->>AuditEnt: new(auditRow)
            AuditEnt-->>Audit: auditLog (AuditLog)
            Proxy-->>Ctrl: AccessDenied(404, "MCP Node no encontrado")
            Ctrl-->>UI: mostrarResultado(404, { error: "MCP Node no encontrado." })
        else Acceso autorizado (public o creator_id == requesterId)
            Proxy->>Repo: findRecentUsageStats(nodeId, 50)
            Repo->>NodeEnt: findRecentUsageStats(nodeId, 50)
            NodeEnt->>DB: selectMcpUsageStats(nodeId, 50)
            DB-->>NodeEnt: usageStats[]
            NodeEnt-->>Repo: usageStats[]
            Repo-->>Proxy: usageStats[]
            Proxy->>Votes: getAggregates([nodeId])
            Votes-->>Proxy: voteSummary { likes, dislikes, total_uses }
            Proxy-->>Ctrl: nodeDetail { ...nodeRecord, total_calls, usage_stats, votes }
            Ctrl-->>UI: mostrarResultado(200, { data: nodeDetail })
        end
    end

    %% 4. Listado Público y Búsqueda Sanitizada Paginada (GET /api/mcp y GET /api/mcp/search)
    rect rgb(248, 244, 255)
        Note over UI,DB: Flujo 4: Listado Público (GET /api/mcp) y Búsqueda Sanitizada (GET /api/mcp/search) — Anti-PostgREST Injection + Sin Truncamiento
        UI->>Ctrl: buscarCatalogoMcp(rawQuery, page, limit)
        alt Sin término de búsqueda (GET /api/mcp?page=1&limit=20)
            Ctrl->>Ctrl: listarNodosPublicos(page, limit)
            Ctrl->>Proxy: listPublicNodes(page, limit)
            Note right of Proxy: Acota limit <= 50 y calcula offset
            Proxy->>Repo: findPublicPaginated(limit, offset)
            Repo->>NodeEnt: findPublicPaginated(limit, offset)
            NodeEnt->>DB: selectPublicMcpNodes(limit, offset)
            DB-->>NodeEnt: { rows, totalCount }
            NodeEnt->>NodeEnt: new(rows)
            NodeEnt-->>Repo: { rows: McpNode[], totalCount }
            Repo-->>Proxy: { rows, totalCount }
        else Con término de búsqueda (GET /api/mcp/search?q=...&page=1&limit=20)
            Ctrl->>Ctrl: buscarNodosMCP(rawQuery, page, limit)
            Ctrl->>Proxy: searchPublicNodes(rawQuery, page, limit)
            Proxy->>Proxy: sanitizeSearchQuery(rawQuery)
            Note right of Proxy: Escapa , ( ) . * % \ y acota limit <= 50
            Proxy->>Repo: searchPublicPaginated(safeTerm, limit, offset)
            Repo->>NodeEnt: searchPublicPaginated(safeTerm, limit, offset)
            NodeEnt->>DB: searchPublicMcpNodes(safeTerm, limit, offset)
            DB-->>NodeEnt: { rows, totalCount }
            NodeEnt->>NodeEnt: new(rows)
            NodeEnt-->>Repo: { rows: McpNode[], totalCount }
            Repo-->>Proxy: { rows, totalCount }
        end
        Proxy->>Votes: getAggregates(nodeIds)
        Votes-->>Proxy: voteAggregates[]
        Proxy-->>Ctrl: paginatedResult { data: enrichedNodes, pagination: { page, limit, total, hasMore } }
        Ctrl-->>UI: mostrarResultado(200, paginatedResult)
    end

    %% 5. Eliminar Nodo MCP (DELETE /api/mcp/:id)
    rect rgb(255, 240, 240)
        Note over UI,DB: Flujo 5: Eliminar Nodo MCP (DELETE /api/mcp/:id — Auth + Ownership + Audit)
        UI->>Auth: eliminarNodo(nodeId)
        Auth->>Auth: requireAuth(req)
        alt Token JWT ausente o inválido
            Auth-->>UI: mostrarResultado(401, { error: "Unauthorized" })
        else Sesión válida
            Auth->>Own: verifyOwnership(userId, nodeId)
            Own->>Repo: findCreatorId(nodeId)
            Repo->>NodeEnt: findCreatorId(nodeId)
            NodeEnt->>DB: selectMcpCreatorId(nodeId)
            DB-->>NodeEnt: creatorId
            NodeEnt-->>Repo: creatorId
            Repo-->>Own: creatorId
            alt creatorId == null
                Own-->>UI: mostrarResultado(404, { error: "MCP Node no encontrado" })
            else creatorId !== userId
                Own-->>UI: mostrarResultado(403, { error: "No tienes permisos sobre este nodo MCP" })
            else Propietario verificado
                Own-->>Ctrl: eliminarNodoMCP(userId, nodeId, clientIp)
                Ctrl->>Repo: delete(nodeId)
                Repo->>NodeEnt: delete(nodeId)
                NodeEnt->>DB: deleteMcpNode(nodeId)
                DB-->>NodeEnt: deleted (boolean)
                NodeEnt-->>Repo: deleted (boolean)
                Repo-->>Ctrl: deleted (boolean)
                Ctrl->>Audit: logEvent(userId, "MCP_NODE_DELETED", nodeId, clientIp, {})
                Audit->>AuditEnt: create(auditRecord)
                AuditEnt->>DB: insertAuditLog(auditRecord)
                DB-->>AuditEnt: auditRow
                AuditEnt->>AuditEnt: new(auditRow)
                AuditEnt-->>Audit: auditLog (AuditLog)
                Ctrl-->>UI: mostrarResultado(200, { deleted: true, id: nodeId })
            end
        end
    end
```

### 5.1 Niveles de Seguridad Transaccional (ACID y Cerramiento)

| Transacción / Operación | Cerramiento (*Locking*) | Aislamiento (ANSI SQL) | Consistencia | Durabilidad | Atomicidad |
| :--- | :--- | :--- | :--- | :--- | :--- |
| **Publicación, edición y borrado de nodo MCP** (`insertMcpNode`, `updateMcpNode`, `deleteMcpNode` en `mcp_nodes` tras `McpPublishGuardChain` + `McpNodeBuilder`) | Nivel de **fila** (índice `UNIQUE` en `mcp_nodes.tool_name` y *row lock* por `id` en `UPDATE`/`DELETE`) | **Read Committed** (default PostgreSQL) | **Fuerte (Strong)** | **Síncrona / Estricta (Strict)** (WAL PostgreSQL) | **Atómica por operación CRUD**: cada `INSERT`/`UPDATE`/`DELETE` sobre `mcp_nodes` es atómico y solo se ejecuta tras superar `McpPublishGuardChain` (`McpSchemaGuard` $\to$ `SsrfEndpointGuard` $\to$ `ToolNameUniqueGuard`) y la *whitelist* de `McpNodeBuilder`. |
| **Auditoría de ciclo de vida y bloqueos SSRF/IDOR** (`AuditLogService.logEvent` en `audit_logs` / `mcp_security_audit_log`) | Nivel de **fila** (`INSERT` append-only sin bloqueo de lectura) | **Read Committed** | **Fuerte (Strong)** en escritura directa; **Eventual (Eventual)** en trazabilidad post-mutación | **Síncrona / Estricta (Strict)** (WAL PostgreSQL) | **Atómica por evento**: inserción independiente del registro de auditoría tras la mutación o el bloqueo de seguridad. |
| **Consultas públicas y búsqueda paginada** (`McpVisibilityProxy`: `GET /api/mcp`, `/search`, `/:id` + `McpVoteService`) | **Sin bloqueo de escritura** (lectura MVCC con snapshot) | **Read Committed** | **Fuerte (Strong)** (lectura de último estado comprometido en PG) | N/A (Solo lectura) | **Atómica por consulta**: lectura consistente MVCC con paginación acotada (`limit <= 50`) y guarda anti-IDOR. |

---

> [!NOTE]
> **Postcondición y Trazabilidad de Estereotipos**:
> - **`<<boundary>>`**: `McpPublisherUI` y `Database`.
> - **`<<interface>>`**: `IMcpPublishGuard` y `IMcpNodeAccess`.
> - **`<<control>>`**: `control_PublicarNodoMCP` (Facade y fabricación pura), `AuthMiddleware`, `OwnershipMiddleware`, `McpPublishGuardChain`, `McpSchemaGuard`, `SsrfEndpointGuard`, `ToolNameUniqueGuard`, `SsrfValidator`, `McpNodeBuilder`, `McpVisibilityProxy`, `McpNodeRepository`, `McpVoteService` y `AuditLogService`.
> - **`<<entity>>`**: `McpNode`, `User` y `AuditLog`.
> - **Eliminación de nodo (`DELETE /api/mcp/:id`)**: sigue el mismo encadenamiento de `AuthMiddleware.requireAuth(req)` → `OwnershipMiddleware.verifyOwnership(userId, nodeId)` → `control_PublicarNodoMCP.eliminarNodoMCP(userId, nodeId, clientIp)` → `McpNodeRepository.delete(nodeId)` → `AuditLogService.logEvent(...)`.

---

## 6. Persistencia, Infraestructura y Recursos

### 6.1 Tablas y RPCs Afectadas
- **Tablas principales:** `mcp_nodes` (CRUD con *whitelist* estricta y búsqueda paginada), `mcp_usage_log` (lectura de estadísticas recientes de uso), `mcp_votes` (agregados de likes/dislikes vía `McpVoteService`), `users` (resolución de `creator_username`), `audit_logs` / `mcp_security_audit_log` (registro de eventos de ciclo de vida y bloqueos SSRF/IDOR).
- **Modelos relacionados:** [DER_05_Servidores_MCP_Comunidad_Scripts_Discusiones](../D_entidad_Relacion/DER_05_Servidores_MCP_Comunidad_Scripts_Discusiones.md), [DER_01_Identidad_Billetera_PayPal](../D_entidad_Relacion/DER_01_Identidad_Billetera_PayPal.md) y [D_Entidad_Relacion](../D_entidad_Relacion/D_Entidad_Relacion.md).

### 6.2 Infraestructura y Nodos de Hardware

| Nodo de Hardware | Rol en CU07 | Parámetro / Restricción Clave |
| :--- | :--- | :--- |
| **[01_Cliente_Navegador_Edge](../Recursos_hardware/01_Cliente_Navegador_Edge.md)** | Renderiza `McpPublisherUI` (asistente de publicación, edición y catálogo MCP). | Sin procesamiento pesado en cliente; envío JSON directo. |
| **[02_Vercel_Edge_CDN](../Recursos_hardware/02_Vercel_Edge_CDN.md)** | Sirve frontend estático y hace *rewrite* de `/api/mcp/*` hacia el backend. | Timeout proxy Edge; payload JSON liviano. |
| **[03_Render_Backend_API_Workers](../Recursos_hardware/03_Render_Backend_API_Workers.md)** | Ejecuta `control_PublicarNodoMCP`, validación AJV de `input_schema` y resolución DNS SSRF. | `plan: starter` (512 MB RAM); `timeout_ms <= 30000` en nodos registrados. |
| **[06_Supabase_Cloud](../Recursos_hardware/06_Supabase_Cloud.md)** | Persiste `mcp_nodes`, consulta `mcp_usage_log`/`mcp_votes` y registra `audit_logs`. | Paginación acotada (`limit <= 50`) para evitar truncamiento de 1,000 filas de PostgREST y cuidar Supavisor (`60` conns). |
| **[09_Servicios_Externos_APIs](../Recursos_hardware/09_Servicios_Externos_APIs.md)** | Resolución DNS pública del `endpoint_url` durante `SsrfValidator.validateUrl`. | Bloqueo estricto vía `ipaddr.js` (`D02`) de loopback, RFC1918, IPv6 privadas, IPv4-mapped/NAT64 e IMDS (`169.254.169.254`). |

- **Flujos transversales:** [DS_Borde_HTTP_y_RateLimit](../diagramas_de_secuencia/DS_Borde_HTTP_y_RateLimit.md) (protección de borde HTTP `ipPreLimiter` y autenticación JWT).
