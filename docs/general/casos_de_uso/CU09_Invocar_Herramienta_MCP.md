relacionado con
- [D_CU](../D_CU.md)
- [CU_Actor_02_Consumidor_Agente](CU_Actor_02_Consumidor_Agente.md)
- [D_Clases_general](../D_Clases_general.md)
- [DER_05_Servidores_MCP_Comunidad_Scripts_Discusiones](../D_entidad_Relacion/DER_05_Servidores_MCP_Comunidad_Scripts_Discusiones.md)
- [DER_01_Identidad_Billetera_PayPal](../D_entidad_Relacion/DER_01_Identidad_Billetera_PayPal.md)
- [D_Entidad_Relacion](../D_entidad_Relacion/D_Entidad_Relacion.md)
- [Deudas_Tecnicas](../Deudas_Tecnicas.md)
- [CU08_Consulta_Chat_RAG_ReAct](CU08_Consulta_Chat_RAG_ReAct.md)
- [CU12_Consumir_RAG_Servidor_MCP](CU12_Consumir_RAG_Servidor_MCP.md)

# Arquitectura y Diseño CU09: Invocar Herramienta MCP (Directa e Integrada)

---

## 1. Ficha Funcional

| Campo | Especificación |
| :--- | :--- |
| **Objetivo** | Unificar la invocación de herramientas MCP externas tanto de forma **directa** (`POST /api/mcp/:id/invoke`) como **integrada** desde nodos RAG (`McpNodeService.execute`), garantizando validación AJV, protección SSRF con Circuit Breaker, facturación atómica gratuita/de pago, reembolso automático ante fallos externos y *payout* idempotente al creador. |
| **Actores** | **Iniciador:** Consumidor (`[CU_Actor_02_Consumidor_Agente](CU_Actor_02_Consumidor_Agente.md)`) o nodo RAG llamador (CU08/CU12).<br>**Secundarios:** `ExternalMcpEndpoint`, `JobQueueBoundary`, `SsrfValidator`, `Database`. |
| **Precondiciones** | 1. Consumidor autenticado con JWT válido (`AuthMiddleware.requireAuth`) o invocación autenticada desde RAG.<br>2. Nodo MCP activo y visible (`visibility === 'public'` o `creator_id === callerUserId`).<br>3. `input` válido contra `input_schema` (AJV) y `endpoint_url` aprobada por `SsrfValidator`.<br>4. Si `price_per_call_cents > 0`, saldo suficiente del pagador (consumidor o dueño del RAG). |
| **Postcondiciones** | Resultado JSON devuelto al invocador, `mcp_usage_log` y métricas atómicas de `mcp_nodes` actualizadas, y `McpPayoutJobCommand` encolado en `job_queue` (si `creatorEarningsCents > 0`) o reembolso atómico ejecutado ante fallo externo. |

### Flujo Principal
1. `McpInvocationClient` invoca `POST /api/mcp/:id/invoke` (o `McpNodeService.execute` en modo integrado) tras pasar `ipPreLimiter` (`300 req/min`) y `AuthMiddleware.requireAuth`.
2. `control_InvocarHerramientaMCP` selecciona el pipeline (`DirectMcpInvocationPipeline` o `IntegratedRagMcpInvocationPipeline`) y ejecuta `AbstractMcpInvocationPipeline.execute`.
3. El pipeline carga el `McpNode`, valida acceso/visibilidad, aplica rate limit (`30 req/min` directo o `free: 10/min` / `paid: 60/min` integrado), valida `input_schema` con AJV y ejecuta *pre-flight* `SsrfValidator.validateUrl(endpoint_url)`.
4. Según `price_per_call_cents`, selecciona `IMcpBillingStrategy`: `FreeMcpBillingStrategy` (registra `mcp_usage_log` sin RPC financiera) o `PaidAtomicMcpBillingStrategy` (calcula comisiones con `BadgeService` y ejecuta `atomic_direct_mcp_charge` / `atomic_mcp_charge`).
5. `SsrfProtectionProxy` verifica el Circuit Breaker por `mcp_node_id` y envía el `POST` HTTP acotado (`timeout_ms <= 30 s`, `redirect: 'manual'`) hacia `ExternalMcpEndpoint`.
6. Ante respuesta `200`, liquida atómicamente vía `atomic_complete_mcp_usage` (`FOR UPDATE`, retorna `{ settled, current_status }`), incrementa métricas atómicamente (`rpcIncrementMcpMetrics`) y, solo si `creatorEarningsCents > 0 && settled !== false`, encola `McpPayoutJobCommand` (`idempotencyKey = "mcp-payout:" + usageLogId`) en `JobQueueService` con `scheduler.wake()`.
7. El worker de `JobQueueService` liquida el pago al creador vía `atomic_mcp_payout`.

### Flujos Alternativos y Errores

| Escenario / Condición | Actor / Componente | Respuesta HTTP | Acción del Sistema |
| :--- | :--- | :---: | :--- |
| Token JWT ausente o inválido | `AuthMiddleware` | `401 Unauthorized` | Rechaza la invocación directa. |
| URL bloqueada por SSRF (*pre-flight*) | `SsrfValidator` | `400 Bad Request` | Registra `ssrf_blocked` en `mcp_security_audit_log` sin cobrar. |
| Saldo insuficiente en `price > 0` | `PaidAtomicMcpBillingStrategy` | `402 Payment Required` | Retorna `INSUFFICIENT_CONSUMER_FUNDS`. |
| Límite de peticiones excedido | `rateLimiter` (`mcp`) | `429 Too Many Requests` | Corta la ejecución antes de invocar el endpoint. |
| Timeout, HTTP 5xx o Circuit Breaker abierto | `SsrfProtectionProxy` | `502 Bad Gateway` | Audita `tool_timeout` y ejecuta `atomic_mcp_refund`. |
| Respuesta externa excede **`2 MB`** (`_readBoundedBody`) | `SsrfProtectionProxy` | `502 Bad Gateway` | Aborta el stream con `MCP_RESPONSE_TOO_LARGE` (`D02`) y ejecuta `atomic_mcp_refund`. |

### Reglas de Negocio Clave
- **Cero falsos `402` en herramientas gratuitas:** Si `price_per_call_cents === 0`, `FreeMcpBillingStrategy` omite cualquier RPC financiera.
- **Integridad de métricas:** Prohibido el *read-modify-write* en Node.js; toda actualización de `total_calls` y `revenue_generated_cents` usa incremento atómico en BD.
- **Idempotencia de payouts:** Todo `mcp-payout` lleva `idempotencyKey = "mcp-payout:" + usageLogId` y asiento único en `transactions`.
- **DNS Pinning Nativo y Límite de Respuesta (Fase 1, 2026-12-30 — `D02`):** `SsrfProtectionProxy` ejecuta DNS pinning nativo con `node:http` / `node:https` y `lookup` custom (validando cada IP resuelta al abrir el socket TCP/TLS, preservando TLS SNI y header `Host`, cerrando el TOCTOU de DNS rebinding) y aplica un límite duro de respuesta de **`2 MB`** (`_readBoundedBody`, abortando con `502 MCP_RESPONSE_TOO_LARGE`).
- **Hold Transaccional de 2 Fases, Liquidación y Reconciliación (Fase 3, `D09`, 2026-12-30):** en llamadas MCP pagadas (`p_amount > 0`), `mcp_usage_log` nace con `status = 'pending'` y `expires_at = NOW() + 2 min` (`p_amount = 0` → `status = 'success'`, `expires_at = NULL`). El cierre exitoso ejecuta `atomic_complete_mcp_usage` (`FOR UPDATE`, retorna `{ settled, current_status }`), y `control_InvocarHerramientaMCP` (`invocarDirecto` e `invocarDesdeRag`) solo encola `mcp-payout` cuando `creatorEarningsCents > 0 && settled !== false`. Las RPCs `atomic_mcp_refund` (`NOT IN ('pending', 'error', 'timeout')`) y `atomic_mcp_payout` (`status IS DISTINCT FROM 'success'`) imponen guardas estrictas `FOR UPDATE`. Los holds expirados se reconcilian cada `5 min` vía `EscrowReconciliationService` → `McpNodeRepository` (cero `.from()` directos).

---

## 2. Contrato de Interfaz (API / Trigger)

| Aspecto | Detalle |
| :--- | :--- |
| **Endpoint / Trigger** | **Directo:** `POST /api/mcp/:id/invoke` · **Integrado:** llamada interna `control_InvocarHerramientaMCP.invocarDesdeRag(mcpNodeId, ragId, ragOwnerId, input)` (desde CU08/CU12). |
| **Entrada Clave** | **Headers:** `Authorization: Bearer <JWT>`.<br>**Body:** `{ input: { ... } }` (validado contra `McpNode.input_schema`). |
| **Respuestas Esperadas** | `200 OK` (`{ data: outputJson, meta: { duration_ms, charge_cents, status: "success", usage_log_id } }`) · `400 Bad Request` (`SSRF_BLOCKED` / AJV) · `401 Unauthorized` · `402 Payment Required` (`INSUFFICIENT_CONSUMER_FUNDS`) · `429 Too Many Requests` · `502 Bad Gateway` (con reembolso automático). |

---

## 3. Arquitectura y Patrones GoF

En este documento se presenta la arquitectura vigente implementada para el **Caso de Uso 09**, cubriendo tanto la **invocación directa** (`POST /api/mcp/:id/invoke`) como la **invocación integrada** desde nodos RAG y agentes (`McpNodeService.execute`), aplicando el patrón GRASP de **Fabricación Pura**, la arquitectura **BCE (Boundary-Control-Entity)**, los **Patrones de Diseño GoF (Gamma et al.)** y el modelo de autenticación sin roles (`requireAuth` + validación de visibilidad/propiedad según [D_CU](../D_CU.md)):
- **`<<boundary>>`**: Cliente invocador (`McpInvocationClient`), persistencia transaccional (`Database`), servidor MCP externo (`ExternalMcpEndpoint`) y cola de trabajos asíncronos (`JobQueueBoundary`).
- **`<<control>>`**: Controlador de caso de uso de fabricación pura (`control_InvocarHerramientaMCP` como **Facade**), middleware de autenticación JWT (`AuthMiddleware`), repositorio compartido (`McpNodeRepository`), pipeline unificado (`AbstractMcpInvocationPipeline` y sus especializaciones directa/integrada), estrategias de facturación (`FreeMcpBillingStrategy`, `PaidAtomicMcpBillingStrategy`), proxy anti-SSRF con circuit breaker y auditoría (`SsrfProtectionProxy` + `SsrfValidator`), cálculo de comisiones (`BadgeService`), comando de pago al creador (`McpPayoutJobCommand`) y servicio de colas (`JobQueueService`).
- **`<<interface>>`**: Estrategia de facturación (`IMcpBillingStrategy`) y contrato de comando asíncrono (`IAsyncJobCommand`).
- **`<<entity>>`**: Entidades del dominio (`User`, `McpNode`, `McpUsageLog`, `Transaction`, `McpSecurityAuditLog`).

### 3.1 Diagnóstico: Problemas de Mantenibilidad, Performance y Seguridad

La auditoría del código real en `prototipo/backend/` y del esquema LIVE de Supabase (`[Deudas_Tecnicas](../Deudas_Tecnicas.md)` DT7, `20261122_phase1c_expand_rpcs.sql`) revela fallos críticos en producción, vulnerabilidades de concurrencia y fuerte duplicación de lógica:

| Dimensión | Severidad | Evidencia (`archivo:línea`) | Descripción del Problema |
| :--- | :---: | :--- | :--- |
| **Disponibilidad / ACID (DT7)** | **CRÍTICA** | `McpController.js:280-307`<br>`McpNodeService.js:82-110`<br>`JobQueueService.js:911-916` | **Invocación rota en producción incluso con `price_per_call_cents = 0` → `402`**: Tanto `invokeMcpNode` (`atomic_direct_mcp_charge`, L293) como `execute` (`atomic_mcp_charge`, L95) invocan incondicionalmente RPCs que **no están desplegadas en LIVE** (DT7). Cuando `price_per_call_cents === 0`, el `catch` captura el error de función inexistente y responde erróneamente **`402 INSUFFICIENT_CONSUMER_FUNDS`** (`McpController.js:306`) o `McpInsufficientOwnerFundsError` (`McpNodeService.js:109`). |
| **Concurrencia / Integridad** | **ALTA** | `McpController.js:247-251`<br>`McpController.js:339-342`<br>`McpNodeService.js:126-152` | **Race condition (Lost-Update) en métricas de `mcp_nodes`**: `McpController.js:339-342` ejecuta un *read-modify-write* sobre el snapshot inicial: `total_calls: (node.total_calls || 0) + 1` y `revenue_generated_cents: (node.revenue_generated_cents || 0) + charge`. Bajo llamadas concurrentes se pierden incrementos e ingresos acumulados. Además, `McpNodeService.execute()` ni siquiera actualiza estos contadores en modo integrado. |
| **Mantenibilidad (DRY / SRP)** | **ALTA** | `McpController.js:237-378`<br>`McpNodeService.js:45-162` | **Duplicación severa (~120 líneas)**: La invocación directa (`McpController.invokeMcpNode`) y la integrada (`McpNodeService.execute`) repiten de forma divergente la lectura de `mcp_nodes`, validación AJV (`getCompiledSchema`), chequeo SSRF, cálculo de comisiones (`BadgeService.resolveFeeBreakdown`), cobro RPC, ejecución HTTP, `UPDATE mcp_usage_log`, encolado `mcp-payout` y reembolso `atomic_mcp_refund`. |
| **Seguridad / Resiliencia** | **ALTA** | `McpController.js:262-266`<br>`McpNodeService.js:80, 168-193`<br>`SsrfValidator.js:52-130` | **Falta de Circuit Breaker, doble validación DNS y sin auditoría SSRF persistente**: `_runExternalHttp` (`L168-193`) impone `AbortController` (30 s) y `redirect: 'manual'`, pero carece de **Circuit Breaker** por `mcp_node_id`: un endpoint caído satura workers y dispara bucles continuos de cobro → timeout → reembolso. Además, `McpController.js:263` valida SSRF y `McpNodeService.runExternalHttp` (`L169`) repite la resolución DNS, sin registrar bloqueos SSRF ni timeouts en `mcp_security_audit_log`. |
| **Consistencia Contable** | **MEDIA** | `McpController.js:282-289, 326-336`<br>`20261122_phase1c_expand_rpcs.sql:125-126, 194-195` | **Divergencia de comisiones Badge vs. SQL**: `BadgeService.resolveFeeBreakdown` calcula exenciones de comisión (`0%`) en Node.js, pero `atomic_mcp_charge` y `atomic_direct_mcp_charge` recalculan `ROUND(p_amount * 0.1)` en SQL al insertar `transactions` y `mcp_usage_log`; el backend luego parcha `mcp_usage_log` con un segundo `UPDATE`, dejando el asiento de `transactions` desalineado. |
| **Idempotencia / Rate Limit** | **MEDIA** | `mcp.routes.js:13-18`<br>`McpController.js:346-353`<br>`JobQueueService.js:256-271` | **Encolado `mcp-payout` sin `idempotencyKey` formal y rate limiting asimétrico**: `JobQueueService.enqueue(type, payload)` no recibe `idempotencyKey` explícito (depende de un `SELECT` previo y del índice único en `transactions` al ejecutar el worker, `JobQueueService.js:890-946`). Asimismo, la ruta directa usa un límite fijo de 30 req/min (`mcp.routes.js:16`), mientras la integrada usa `free: 10/min` y `paid: 60/min` (`McpNodeService.js:18-21`). |
| **Gobernanza de Acceso** | **MEDIA** | `mcp.routes.js:15`<br>`D_CU.md` | **Desacoplamiento de Roles**: Anteriormente el endpoint exigía `authorize(['Consumidor', 'Contribuidor', 'Tecnico'])`. El diseño refactorizado estandariza el contrato puro `AuthMiddleware.requireAuth(req)` (JWT sin roles) + verificación de visibilidad (`visibility === 'public' || creator_id === callerUserId`). |

---

### 3.2 Alcance de la Refactorización

| Aspecto | Estado Actual (AS-IS) | Estado Objetivo (TO-BE) |
| :--- | :--- | :--- |
| **Autenticación y Acceso** | Middleware genérico `authorize()` en `mcp.routes.js:15` (históricamente acoplado a roles de UI) y chequeo inline en `McpController.js:257`. | **`AuthMiddleware.requireAuth(req)`** (JWT puro, sin roles) + verificación encapsulada en el pipeline (`visibility === 'public' \|\| creator_id === callerUserId` o pertenencia al RAG llamador). |
| **Flujo Directo vs. Integrado** | Dos implementaciones paralelas y duplicadas en `McpController.invokeMcpNode` (`L237-378`) y `McpNodeService.execute` (`L45-162`). | **Pipeline único (`AbstractMcpInvocationPipeline`)** orquestado por `control_InvocarHerramientaMCP`, con especializaciones limpias `DirectMcpInvocationPipeline` e `IntegratedRagMcpInvocationPipeline`. |
| **Facturación y Herramientas Gratuitas** | Invoca RPCs no desplegadas incluso cuando `price_per_call_cents === 0`, provocando error `402` en producción. | **Strategy (`IMcpBillingStrategy`)**: `FreeMcpBillingStrategy` omite la RPC financiera cuando `price === 0` y solo registra uso; `PaidAtomicMcpBillingStrategy` ejecuta `atomic_direct_mcp_charge` / `atomic_mcp_charge` y `atomic_mcp_refund` con desglose coherente de `BadgeService`. |
| **Seguridad SSRF y Resiliencia** | Doble validación `SsrfValidator` sin persistir incidentes y sin Circuit Breaker ante endpoints caídos. | **`SsrfProtectionProxy`** con validación única vía `SsrfValidator.validateUrl(rawUrl)`, **Circuit Breaker** por `mcp_node_id`, timeout acotado (`<= 30 s`), `redirect: 'manual'` y auditoría persistente en `mcp_security_audit_log`. |
| **Métricas de Uso** | `UPDATE mcp_nodes SET total_calls = node.total_calls + 1` (race condition en `McpController.js:339-342`; omitido en `McpNodeService`). | Incremento atómico en BD (`McpNodeRepository.incrementMetricsAtomic` → `atomic_increment_mcp_metrics`) aplicado uniformemente en ambos modos. |
| **Payout al Creador** | Encolado directo de payload plano sin clave de idempotencia explícita en la firma de `JobQueueService.enqueue`. | **`McpPayoutJobCommand`** encolado mediante `JobQueueService.enqueue('mcp-payout', payload, idempotencyKey)` con `idempotencyKey = "mcp-payout:" + usageLogId` y acreditación vía `atomic_mcp_payout`. |

---

### 3.3 Patrones de Diseño GoF (Gamma) Aplicados

Para erradicar la duplicación entre `McpController.js` y `McpNodeService.js`, desacoplar la facturación gratuita de la atómica de pago, blindar las llamadas salientes contra SSRF/timeouts y garantizar pagos idempotentes al creador, se aplican los siguientes patrones GoF:

| Patrón GoF | Categoría | Responsabilidad arquitectónica que resuelve | Aplicación en la arquitectura actual |
| :--- | :--- | :--- | :--- |
| **Facade** | Estructural | La invocación de herramientas MCP exige coordinar autenticación JWT, carga del nodo, rate limiting, validación AJV, SSRF, comisiones, cobro/reembolso atómico, métricas y cola de payouts desde dos puntos de entrada distintos. | **`control_InvocarHerramientaMCP`**: Controlador de fabricación pura que actúa como fachada unificada exponiendo `invocarDirecto(...)` e `invocarDesdeRag(...)`, manteniendo en memoria el estado transitorio de la invocación y ocultando la complejidad de los subsistemas. |
| **Template Method** | Comportamiento | `McpController.invokeMcpNode` (`L237-378`) y `McpNodeService.execute` (`L45-162`) duplican ~120 líneas del flujo completo, variando solo en reglas de acceso, rate limit y sujeto pagador (consumidor vs. dueño del RAG). | **`AbstractMcpInvocationPipeline`**: Define el esqueleto invariante `execute(invocationCtx)` (cargar nodo → autorizar → rate-limit → validar esquema AJV → cobrar → ejecutar vía proxy → persistir métricas/payout o reembolsar). **`DirectMcpInvocationPipeline`** e **`IntegratedRagMcpInvocationPipeline`** implementan únicamente los pasos variables. |
| **Strategy** | Comportamiento | El cobro está acoplado directamente a `supabase.rpc('atomic_*_mcp_charge')`, provocando fallos `402` en producción cuando `price_per_call_cents === 0` y dificultando extender planes o exenciones. | **`IMcpBillingStrategy`** con dos implementaciones intercambiables: **`FreeMcpBillingStrategy`** (registra uso en `mcp_usage_log` sin RPC financiera ni débito cuando `price === 0`) y **`PaidAtomicMcpBillingStrategy`** (calcula fees con `BadgeService`, cobra atómicamente vía RPC y reembolsa con `atomic_mcp_refund` ante fallo externo). |
| **Proxy** | Estructural | Las llamadas HTTP salientes hacia `node.endpoint_url` presentan riesgo de SSRF, realizan doble resolución DNS (`McpController.js:263` + `McpNodeService.js:169`), carecen de auditoría persistente y no aíslan endpoints caídos. | **`SsrfProtectionProxy`** (*Protection Proxy*): Intercepta toda comunicación hacia `ExternalMcpEndpoint`, valida una única vez vía `SsrfValidator.validateUrl(rawUrl)`, evalúa el estado del **Circuit Breaker**, aplica timeout estricto y registra cualquier bloqueo o timeout en `mcp_security_audit_log`. |
| **Command** | Comportamiento | El encolado del pago al creador (`JobQueueService.enqueue('mcp-payout', ...)`) pasa objetos anónimos sin contrato ni clave de idempotencia explícita en la frontera de la cola. | **`McpPayoutJobCommand`** (implementando **`IAsyncJobCommand`**): Encapsula los datos y la ejecución del payout (`creatorId`, `amountCents`, `mcpNodeId`, `usageLogId`), genera su `idempotencyKey` determinístico y se encola a través de `JobQueueService.enqueue(type, payload, idempotencyKey)` para liquidarse mediante `atomic_mcp_payout`. |

---

## 4. Diagrama de Clases

El diagrama modela la fachada de fabricación pura `control_InvocarHerramientaMCP`, el template method `AbstractMcpInvocationPipeline`, las estrategias `IMcpBillingStrategy`, el proxy de protección `SsrfProtectionProxy` con `SsrfValidator`, el comando asíncrono `McpPayoutJobCommand` con `JobQueueService`, el repositorio compartido `McpNodeRepository` y las entidades de dominio.

```mermaid
classDiagram
    %% ===== BOUNDARIES =====
    class McpInvocationClient {
        <<boundary>>
        +postInvokeMcp(mcpNodeId, input, jwtToken)
        +invokeFromRag(mcpNodeId, ragId, ragOwnerId, input)
    }

    class Database {
        <<boundary>>
        +selectMcpNodeById(mcpNodeId)
        +insertFreeUsageLog(logData)
        +rpcAtomicDirectMcpCharge(consumerUserId, mcpNodeId, amountCents, description)
        +rpcAtomicMcpCharge(ragOwnerId, ragId, mcpNodeId, amountCents, description)
        +updateUsageLogResult(usageLogId, outputJson, durationMs, platformFeeCents, creatorEarningsCents)
        +rpcIncrementMcpMetrics(mcpNodeId, revenueDeltaCents)
        +rpcAtomicMcpRefund(usageLogId, errorMessage)
        +rpcAtomicMcpPayout(creatorId, amountCents, description, usageLogId)
        +insertSecurityAuditLog(auditEntry)
    }

    class ExternalMcpEndpoint {
        <<boundary>>
        +postToolExecution(safeUrl, inputJson, timeoutMs)
    }

    class JobQueueBoundary {
        <<boundary>>
        +insertJob(type, payload, idempotencyKey)
        +claimNextJob(instanceId)
    }

    %% ===== CONTROLS: AUTH & FACADE =====
    class AuthMiddleware {
        <<control>>
        +requireAuth(req)
    }

    class control_InvocarHerramientaMCP {
        <<control>>
        -UUID mcpNodeId
        -UUID callerUserId
        -String callerRagId
        -McpNode currentNode
        -UUID currentUsageLogId
        -Integer chargeCents
        -Integer platformFeeCents
        -Integer creatorEarningsCents
        -String invocationMode
        +invocarDirecto(mcpNodeId, callerUserId, input)
        +invocarDesdeRag(mcpNodeId, ragId, ragOwnerId, input)
        +seleccionarPipeline(invocationMode)
        +encolarPayoutCreador(node, usageLogId, creatorEarningsCents)
    }

    %% ===== TEMPLATE METHOD: INVOCATION PIPELINE =====
    class AbstractMcpInvocationPipeline {
        <<control>>
        +execute(invocationCtx)
        #loadNode(mcpNodeId)
        #authorizeAccess(node, invocationCtx)
        #applyRateLimit(node, invocationCtx)
        #validateInputSchema(node, input)
        #resolveBillingStrategy(node)
        #completeSuccess(node, usageLogId, result, durationMs, feeBreakdown)
        #handleFailure(billingStrategy, usageLogId, errorMsg)
    }

    class DirectMcpInvocationPipeline {
        <<control>>
        #authorizeAccess(node, invocationCtx)
        #applyRateLimit(node, invocationCtx)
        #resolveBillingStrategy(node)
    }

    class IntegratedRagMcpInvocationPipeline {
        <<control>>
        #authorizeAccess(node, invocationCtx)
        #applyRateLimit(node, invocationCtx)
        #resolveBillingStrategy(node)
    }

    %% ===== STRATEGY: BILLING =====
    class IMcpBillingStrategy {
        <<interface>>
        +charge(node, payerCtx)
        +refund(usageLogId, errorMsg)
    }

    class FreeMcpBillingStrategy {
        <<control>>
        +charge(node, payerCtx)
        +refund(usageLogId, errorMsg)
    }

    class PaidAtomicMcpBillingStrategy {
        <<control>>
        +charge(node, payerCtx)
        +refund(usageLogId, errorMsg)
    }

    class BadgeService {
        <<control>>
        +resolveFeeBreakdown(grossCents, feeCtx)
    }

    %% ===== PROTECTION PROXY: SSRF & CIRCUIT BREAKER =====
    class SsrfProtectionProxy {
        <<control>>
        +executeSafePost(node, input, auditCtx)
        -checkCircuitBreaker(mcpNodeId)
        -recordSecurityAudit(auditCtx, eventType, reason, targetUrl)
    }

    class SsrfValidator {
        <<control>>
        +validateUrl(rawUrl)
    }

    %% ===== COMMAND & ASYNC QUEUE =====
    class IAsyncJobCommand {
        <<interface>>
        +getJobType()
        +getIdempotencyKey()
        +toPayload()
        +execute(payload)
    }

    class McpPayoutJobCommand {
        <<control>>
        -UUID creatorId
        -Integer amountCents
        -UUID mcpNodeId
        -UUID usageLogId
        -String description
        +getJobType()
        +getIdempotencyKey()
        +toPayload()
        +execute(payload)
    }

    class JobQueueService {
        <<control>>
        +enqueue(type, payload, idempotencyKey)
        +processPayoutJob(command)
    }

    %% ===== REPOSITORY (COMPARTIDO CON CU07) =====
    class McpNodeRepository {
        <<control>>
        +findById(mcpNodeId)
        +incrementMetricsAtomic(mcpNodeId, revenueDeltaCents)
        +createFreeUsageLog(logData)
        +updateUsageLogSuccess(usageLogId, outputJson, durationMs, platformFeeCents, creatorEarningsCents)
    }

    %% ===== ENTITIES =====
    class User {
        <<entity>>
        +UUID id
        +String username
        +Numeric credits
        +new(data)
        +findById(userId)
        +getCredits(userId)
    }

    class McpNode {
        <<entity>>
        +UUID id
        +UUID creator_id
        +String title
        +String tool_name
        +JSONB input_schema
        +String endpoint_url
        +Integer timeout_ms
        +Integer price_per_call_cents
        +Integer revenue_generated_cents
        +String visibility
        +Boolean is_active
        +Integer total_calls
        +new(data)
        +findById(mcpNodeId)
        +incrementMetricsAtomic(mcpNodeId, revenueDeltaCents)
    }

    class McpUsageLog {
        <<entity>>
        +UUID id
        +UUID mcp_node_id
        +String caller_rag_id
        +UUID caller_user_id
        +String session_id
        +JSONB input_json
        +JSONB output_json
        +String status
        +String error_message
        +Integer duration_ms
        +Integer charge_cents
        +Integer platform_fee_cents
        +Integer creator_earnings_cents
        +new(data)
        +createFreeUsageLog(logData)
        +updateUsageLogSuccess(usageLogId, outputJson, durationMs, platformFeeCents, creatorEarningsCents)
    }

    class Transaction {
        <<entity>>
        +UUID id
        +UUID user_id
        +Numeric amount
        +Numeric balance_after
        +String type
        +UUID reference_id
        +String resource_type
        +String resource_id
        +Integer platform_fee_cents
        +Integer creator_earnings_cents
        +String idempotency_key
        +new(data)
        +chargeDirectAtomic(consumerUserId, mcpNodeId, amountCents, description)
        +chargeIntegratedAtomic(ragOwnerId, ragId, mcpNodeId, amountCents, description)
        +refundAtomic(usageLogId, errorMessage)
        +payoutAtomic(creatorId, amountCents, description, usageLogId)
    }

    class McpSecurityAuditLog {
        <<entity>>
        +UUID id
        +String rag_id
        +UUID user_id
        +String session_id
        +String event_type
        +String blocked_reason
        +String target_url
        +String ip_address
        +JSONB metadata
        +new(data)
        +create(auditEntry)
    }

    %% ===== RELACIONES DE ENTRADA Y FACHADA =====
    McpInvocationClient ..> AuthMiddleware : envia_jwt
    AuthMiddleware ..> control_InvocarHerramientaMCP : delega_invocacion_autenticada
    McpInvocationClient ..> control_InvocarHerramientaMCP : invoca_desde_rag
    control_InvocarHerramientaMCP ..> AbstractMcpInvocationPipeline : selecciona_y_ejecuta
    control_InvocarHerramientaMCP ..> McpPayoutJobCommand : construye_comando
    control_InvocarHerramientaMCP ..> JobQueueService : encola_payout

    %% ===== HERENCIA TEMPLATE METHOD =====
    AbstractMcpInvocationPipeline <|-- DirectMcpInvocationPipeline
    AbstractMcpInvocationPipeline <|-- IntegratedRagMcpInvocationPipeline

    %% ===== DEPENDENCIAS DEL PIPELINE =====
    AbstractMcpInvocationPipeline ..> McpNodeRepository : consulta_y_actualiza
    AbstractMcpInvocationPipeline ..> IMcpBillingStrategy : delega_cobro_y_reembolso
    AbstractMcpInvocationPipeline ..> SsrfProtectionProxy : invoca_endpoint_seguro
    AbstractMcpInvocationPipeline ..> McpSecurityAuditLog : audita_pre_flight_ssrf

    %% ===== STRATEGY DE FACTURACIÓN =====
    IMcpBillingStrategy <|.. FreeMcpBillingStrategy
    IMcpBillingStrategy <|.. PaidAtomicMcpBillingStrategy
    FreeMcpBillingStrategy ..> McpNodeRepository : registra_uso_gratuito
    PaidAtomicMcpBillingStrategy ..> BadgeService : resuelve_comisiones
    PaidAtomicMcpBillingStrategy ..> Transaction : ejecuta_cobro_y_reembolso_atomico
    PaidAtomicMcpBillingStrategy ..> McpUsageLog : registra_uso_pagado
    PaidAtomicMcpBillingStrategy ..> User : actualiza_saldo

    %% ===== PROXY SSRF Y CIRCUIT BREAKER =====
    SsrfProtectionProxy ..> SsrfValidator : valida_url_y_dns
    SsrfProtectionProxy ..> ExternalMcpEndpoint : post_http_acotado
    SsrfProtectionProxy ..> McpSecurityAuditLog : registra_evento

    %% ===== COMMAND Y COLA ASÍNCRONA =====
    IAsyncJobCommand <|.. McpPayoutJobCommand
    JobQueueService ..> JobQueueBoundary : persiste_y_reclama_job
    JobQueueService ..> IAsyncJobCommand : ejecuta_comando
    McpPayoutJobCommand ..> Transaction : ejecuta_payout_atomico
    McpPayoutJobCommand ..> User : acredita_creador

    %% ===== REPOSITORIO Y ENTIDADES HACIA DATABASE =====
    McpNodeRepository ..> McpNode : delega_consultas_y_metricas
    McpNodeRepository ..> McpUsageLog : delega_persistencia_log
    McpNode ..> Database : ejecuta_queries_nodo
    McpUsageLog ..> Database : ejecuta_queries_uso
    Transaction ..> Database : ejecuta_rpcs_atomicas
    McpSecurityAuditLog ..> Database : inserta_auditoria_ssrf
    User ..> Database : consulta_y_actualiza_saldo

    %% ===== RELACIONES ESTRUCTURALES ENTRE ENTIDADES =====
    User "1" -- "*" McpNode : publica
    User "1" -- "*" McpUsageLog : invoca
    McpNode "1" -- "*" McpUsageLog : registra_uso
    User "1" -- "*" Transaction : posee_asientos
    User "1" -- "*" McpSecurityAuditLog : origina_evento
```

---

## 5. Diagrama de Secuencia

El diagrama detalla el flujo completo de invocación (mostrando la ruta directa con `AuthMiddleware.requireAuth` y su correspondencia con la invocación integrada), evidenciando las entradas y salidas explícitas en cada mensaje: validación SSRF previa al cobro, bifurcación de estrategia de facturación (`FreeMcpBillingStrategy` vs `PaidAtomicMcpBillingStrategy`), ejecución protegida con `SsrfProtectionProxy`, actualización atómica de métricas, reembolso automático en caso de fallo del endpoint externo y encolado/procesamiento idempotente del `McpPayoutJobCommand`.

```mermaid
sequenceDiagram
    autonumber
    actor Client as "«boundary»<br/>McpInvocationClient"
    participant Auth as "«control»<br/>AuthMiddleware"
    participant Ctrl as "«control»<br/>control_InvocarHerramientaMCP"
    participant Pipe as "«control»<br/>AbstractMcpInvocationPipeline"
    participant Repo as "«control»<br/>McpNodeRepository"
    participant Bill as "«interface»<br/>IMcpBillingStrategy"
    participant Badge as "«control»<br/>BadgeService"
    participant Proxy as "«control»<br/>SsrfProtectionProxy"
    participant Ssrf as "«control»<br/>SsrfValidator"
    participant Ext as "«boundary»<br/>ExternalMcpEndpoint"
    participant Cmd as "«control»<br/>McpPayoutJobCommand"
    participant Queue as "«control»<br/>JobQueueService"
    participant JQBound as "«boundary»<br/>JobQueueBoundary"
    participant NodeEnt as "«entity»<br/>McpNode"
    participant LogEnt as "«entity»<br/>McpUsageLog"
    participant TxEnt as "«entity»<br/>Transaction"
    participant SecAuditEnt as "«entity»<br/>McpSecurityAuditLog"
    participant DB as "«boundary»<br/>Database"

    %% 1. Autenticación JWT pura (sin roles) y entrada a la Fachada
    Client->>Client: postInvokeMcp(mcpNodeId, input, jwtToken)
    Client->>Auth: requireAuth(req)
    alt Token JWT ausente o inválido
        Auth-->>Client: 401 Unauthorized { error: "Usuario no autenticado" }
    else Token JWT válido → req.user = { id: callerUserId, email }
        Auth->>Ctrl: invocarDirecto(mcpNodeId, callerUserId, input)
        Ctrl->>Ctrl: seleccionarPipeline("direct")
        Note over Ctrl,Pipe: En modo integrado (CU08/CU12) entra por invocarDesdeRag(mcpNodeId, ragId, ragOwnerId, input) y selecciona IntegratedRagMcpInvocationPipeline.
        Ctrl->>Pipe: execute({ mcpNodeId, callerUserId, callerRagId: null, input, mode: "direct" })
    end

    %% 2. Carga del nodo, autorización por visibilidad/propiedad, rate limit y esquema AJV
    Pipe->>Repo: findById(mcpNodeId)
    Repo->>NodeEnt: findById(mcpNodeId)
    NodeEnt->>DB: selectMcpNodeById(mcpNodeId)
    DB-->>NodeEnt: nodeRow { id, creator_id, visibility, endpoint_url, input_schema, price_per_call_cents, timeout_ms, is_active }
    NodeEnt->>NodeEnt: new(nodeRow)
    NodeEnt-->>Repo: node (McpNode)
    Repo-->>Pipe: node (McpNode)
    Pipe->>Pipe: authorizeAccess(node, invocationCtx)
    Pipe->>Pipe: applyRateLimit(node, invocationCtx)
    Pipe->>Pipe: validateInputSchema(node, input)
    Note over Pipe,DB: Fase 0: antes de authorize() corre ipPreLimiter (300 req/min por IP, en memoria local, 0 comandos Upstash, montado en index.js sobre /api y /v1), POST /api/mcp/:id/invoke añade rateLimiter({ windowMs: 60000, max: 30, prefix: 'mcp' }) con ventana fija atómica Lua en Redis y prefijo único ratelimit:mcp:<ip>

    %% 3. Pre-flight SSRF ANTES de cobrar créditos
    Pipe->>Ssrf: validateUrl(node.endpoint_url)
    alt URL bloqueada por SSRF (loopback / IMDS / RFC1918 / esquema inválido)
        Ssrf-->>Pipe: throw SsrfValidationError { code: "SSRF_BLOCKED", reason }
        Pipe->>SecAuditEnt: create({ rag_id, user_id: callerUserId, event_type: "ssrf_blocked", blocked_reason: reason, target_url })
        SecAuditEnt->>DB: insertSecurityAuditLog({ rag_id, user_id: callerUserId, event_type: "ssrf_blocked", blocked_reason: reason, target_url })
        DB-->>SecAuditEnt: auditRow
        SecAuditEnt->>SecAuditEnt: new(auditRow)
        SecAuditEnt-->>Pipe: auditLog (McpSecurityAuditLog)
        Pipe-->>Ctrl: throw 400 SSRF_BLOCKED
        Ctrl-->>Client: 400 Bad Request { code: "SSRF_BLOCKED", error: reason }
    else URL válida (safeUrl)
        Ssrf-->>Pipe: safeUrl (URL)
    end

    %% 4. Selección y ejecución de Estrategia de Facturación (Strategy)
    rect rgb(240, 248, 255)
        Note over Pipe,DB: Patrón Strategy (IMcpBillingStrategy) — Evita fallo 402 cuando price_per_call_cents == 0
        Pipe->>Pipe: resolveBillingStrategy(node)
        alt node.price_per_call_cents == 0 (FreeMcpBillingStrategy)
            Pipe->>Bill: charge(node, { callerUserId, callerRagId })
            Bill->>Repo: createFreeUsageLog({ mcpNodeId, callerUserId, callerRagId, inputJson: input, chargeCents: 0 })
            Repo->>LogEnt: createFreeUsageLog({ mcpNodeId, callerUserId, callerRagId, inputJson: input, chargeCents: 0 })
            LogEnt->>DB: insertFreeUsageLog(logData)
            DB-->>LogEnt: usageLogId
            LogEnt->>LogEnt: new({ id: usageLogId, status: "pending", charge_cents: 0 })
            LogEnt-->>Repo: usageLogId
            Repo-->>Bill: usageLogId
            Bill-->>Pipe: billingResult { usageLogId, chargeCents: 0, platformFeeCents: 0, creatorEarningsCents: 0 }
        else node.price_per_call_cents > 0 (PaidAtomicMcpBillingStrategy)
            Pipe->>Bill: charge(node, { callerUserId, callerRagId, creatorId: node.creator_id })
            Bill->>Badge: resolveFeeBreakdown(node.price_per_call_cents, { creatorId: node.creator_id, consumerId: callerUserId })
            Badge-->>Bill: feeBreakdown { consumerChargeCents, platformFeeCents, creatorEarningsCents }
            Bill->>TxEnt: chargeDirectAtomic(callerUserId, mcpNodeId, consumerChargeCents, description)
            TxEnt->>DB: rpcAtomicDirectMcpCharge(callerUserId, mcpNodeId, consumerChargeCents, description)
            Note right of DB: En modo integrado invoca TxEnt.chargeIntegratedAtomic -> rpcAtomicMcpCharge(ragOwnerId, ragId, mcpNodeId, amount, desc) con FOR UPDATE en users.
            alt Saldo insuficiente (INSUFFICIENT_CONSUMER_FUNDS)
                DB-->>TxEnt: error("INSUFFICIENT_CONSUMER_FUNDS")
                TxEnt-->>Bill: error("INSUFFICIENT_CONSUMER_FUNDS")
                Bill-->>Pipe: throw 402 INSUFFICIENT_CONSUMER_FUNDS
                Pipe-->>Ctrl: throw 402
                Ctrl-->>Client: 402 Payment Required { code: "INSUFFICIENT_CONSUMER_FUNDS" }
            else Cobro atómico exitoso
                DB-->>TxEnt: usageLogId
                TxEnt->>LogEnt: new({ id: usageLogId, charge_cents: consumerChargeCents })
                TxEnt->>TxEnt: new({ type: "mcp_debit", amount: consumerChargeCents, reference_id: usageLogId })
                TxEnt-->>Bill: usageLogId
                Bill-->>Pipe: billingResult { usageLogId, chargeCents: consumerChargeCents, platformFeeCents, creatorEarningsCents }
            end
        end
    end

    %% 5. Ejecución externa protegida por SsrfProtectionProxy + Circuit Breaker
    rect rgb(245, 255, 245)
        Note over Pipe,DB: Patrón Protection Proxy (SsrfProtectionProxy) con Circuit Breaker y Timeout acotado
        Pipe->>Proxy: executeSafePost(node, input, { userId: callerUserId, ragId: callerRagId })
        Proxy->>Proxy: checkCircuitBreaker(node.id)
        Note over Proxy,Ext: Reutiliza safeUrl ya validada en el pre-flight (validación SSRF única, sin doble resolución DNS)
        Proxy->>Ext: postToolExecution(safeUrl, input, node.timeout_ms)

        alt Ejecución externa exitosa (HTTP 200 JSON)
            Ext-->>Proxy: outputJson
            Proxy-->>Pipe: { outputJson, durationMs }

            %% 6A. Persistencia de resultado, incremento atómico de métricas y encolado payout
            Pipe->>Pipe: completeSuccess(node, usageLogId, outputJson, durationMs, feeBreakdown)
            Pipe->>Repo: updateUsageLogSuccess(usageLogId, outputJson, durationMs, platformFeeCents, creatorEarningsCents)
            Repo->>LogEnt: updateUsageLogSuccess(usageLogId, outputJson, durationMs, platformFeeCents, creatorEarningsCents)
            LogEnt->>DB: updateUsageLogResult(usageLogId, outputJson, durationMs, platformFeeCents, creatorEarningsCents)
            DB-->>LogEnt: updatedLogRow
            LogEnt->>LogEnt: new(updatedLogRow)
            LogEnt-->>Repo: updatedLog
            Repo-->>Pipe: updatedLog
            Pipe->>Repo: incrementMetricsAtomic(mcpNodeId, chargeCents)
            Repo->>NodeEnt: incrementMetricsAtomic(mcpNodeId, chargeCents)
            NodeEnt->>DB: rpcIncrementMcpMetrics(mcpNodeId, chargeCents)
            DB-->>NodeEnt: { total_calls, revenue_generated_cents }
            NodeEnt-->>Repo: { total_calls, revenue_generated_cents }
            Repo-->>Pipe: { total_calls, revenue_generated_cents }
            Pipe-->>Ctrl: invocationResult { outputJson, durationMs, chargeCents, creatorEarningsCents, usageLogId }

            opt creatorEarningsCents > 0 (Patrón Command + Cola Asíncrona Idempotente)
                Ctrl->>Ctrl: encolarPayoutCreador(node, usageLogId, creatorEarningsCents)
                Ctrl->>Cmd: getJobType() / getIdempotencyKey() / toPayload()
                Cmd-->>Ctrl: { type: "mcp-payout", idempotencyKey: "mcp-payout:" + usageLogId, payload }
                Ctrl->>Queue: enqueue("mcp-payout", payload, idempotencyKey)
                Queue->>JQBound: insertJob("mcp-payout", payload, idempotencyKey)
                JQBound-->>Queue: jobId
                Queue->>Queue: scheduler.wake() (wake-on-enqueue, latencia ~0 ms)
                Note over Queue,JQBound: JobQueueService usa AdaptivePollScheduler (backoff 1s -> 15s en reposo, drenaje inmediato si hadWork, reconciliación de locks cada 60s) + wake() en enqueue() para inicio inmediato (~0 ms), en reposo el sondeo de job_queue deja de ser de 1 s fijo
                Queue-->>Ctrl: jobId
            end

            Ctrl-->>Client: 200 OK { data: outputJson, meta: { duration_ms, charge_cents, status: "success", usage_log_id } }

        else Fallo HTTP 5xx / Timeout / Circuit Breaker abierto → Reembolso automático
            Ext-->>Proxy: throw TimeoutOrHttpError(errorMsg)
            Proxy->>SecAuditEnt: create({ rag_id, user_id: callerUserId, event_type: "tool_timeout", blocked_reason: errorMsg, target_url })
            SecAuditEnt->>DB: insertSecurityAuditLog({ rag_id, user_id: callerUserId, event_type: "tool_timeout", blocked_reason: errorMsg, target_url })
            DB-->>SecAuditEnt: auditRow
            SecAuditEnt->>SecAuditEnt: new(auditRow)
            SecAuditEnt-->>Proxy: auditLog (McpSecurityAuditLog)
            Proxy-->>Pipe: throw ExternalExecutionError(errorMsg)
            Pipe->>Pipe: handleFailure(billingStrategy, usageLogId, errorMsg)
            Pipe->>Bill: refund(usageLogId, errorMsg)
            Bill->>TxEnt: refundAtomic(usageLogId, errorMsg)
            TxEnt->>DB: rpcAtomicMcpRefund(usageLogId, errorMsg)
            DB-->>TxEnt: void
            TxEnt->>LogEnt: new({ id: usageLogId, status: "refunded", error_message: errorMsg })
            TxEnt->>TxEnt: new({ type: "mcp_refund", amount: chargeCents, reference_id: usageLogId })
            TxEnt-->>Bill: void
            Bill-->>Pipe: refunded = true
            Pipe-->>Ctrl: throw 502 ExternalExecutionError(errorMsg)
            Ctrl-->>Client: 502 Bad Gateway { error: "Fallo en ejecución de MCP Node externo", usage_log_id }
        end
    end

    %% 7. Liquidación asíncrona de earnings al creador (Worker Command)
    rect rgb(255, 250, 240)
        Note over Queue,DB: Worker Asíncrono — Ejecución idempotente de McpPayoutJobCommand
        JQBound-->>Queue: claimNextJob(instanceId) → job { id, type: "mcp-payout", payload }
        Queue->>Queue: processPayoutJob(command)
        Queue->>Cmd: execute(payload)
        Cmd->>TxEnt: payoutAtomic(creatorId, amountCents, description, usageLogId)
        TxEnt->>DB: rpcAtomicMcpPayout(creatorId, amountCents, description, usageLogId)
        DB-->>TxEnt: { credited: true }
        TxEnt->>TxEnt: new({ type: "mcp_credit", amount: amountCents, reference_id: usageLogId })
        TxEnt-->>Cmd: { credited: true }
        Cmd-->>Queue: { credited: true, referenceId: usageLogId }
    end
```

### 5.1 Niveles de Seguridad Transaccional (ACID y Cerramiento)

| Transacción / Operación | Cerramiento (*Locking*) | Aislamiento (ANSI SQL) | Consistencia | Durabilidad | Atomicidad |
| :--- | :--- | :--- | :--- | :--- | :--- |
| **Cobro MCP de pago (directo o integrado)** | Nivel de **fila** (`FOR UPDATE` sobre `users`) | **Read Committed** (default PostgreSQL) | **Fuerte (Strong)** | **Síncrona / Estricta (Strict)** | RPC `atomic_direct_mcp_charge` / `atomic_mcp_charge`: descuenta saldo en `users`, inserta `transactions` y crea `mcp_usage_log` en hold de 2 fases (`p_amount > 0` → `status = 'pending'`, `expires_at = NOW() + 2 min`; `p_amount = 0` → `'success'`, `expires_at = NULL`) en una sola transacción (o falla `402` sin efectos parciales). |
| **Reembolso automático por fallo externo** | Nivel de **fila** (`FOR UPDATE` sobre `users` y `mcp_usage_log`) | **Read Committed** (default PostgreSQL) | **Fuerte (Strong)** | **Síncrona / Estricta (Strict)** | RPC `atomic_mcp_refund`: guarda estricta `FOR UPDATE` (`NOT IN ('pending', 'error', 'timeout')`), acredita reembolso en `users`, marca `mcp_usage_log.status = 'refunded'` y registra asiento `mcp_refund` en `transactions` atómicamente. Reconciliación de holds expirados cada `5 min` vía `EscrowReconciliationService` → `McpNodeRepository` (cero `.from()` directos). |
| **Actualización de resultado y métricas MCP** | Nivel de **fila** (`FOR UPDATE` vía `atomic_complete_mcp_usage` + bloqueo `UPDATE` en `mcp_nodes`) | **Read Committed** (default PostgreSQL) | **Fuerte (Strong)** | **Síncrona / Estricta (Strict)** | RPC `atomic_complete_mcp_usage` (`FOR UPDATE`, retorna `{ settled, current_status }`) + `atomic_increment_mcp_metrics`: evita *lost updates* y doble liquidación. |
| **Encolado y liquidación diferida de payout (`mcp-payout`)** | Nivel de **fila** (`FOR UPDATE SKIP LOCKED` en `job_queue`; `UNIQUE` / `idempotency_key` en `transactions` + `FOR UPDATE` en `users` y `mcp_usage_log`) | **Read Committed** (default PostgreSQL) | **Eventual (Eventual)** entre invocación y acreditación; **Fuerte (Strong)** en ejecución del payout | **Síncrona / Estricta (Strict)** | `control_InvocarHerramientaMCP` (`invocarDirecto` e `invocarDesdeRag`) solo encola cuando `creatorEarningsCents > 0 && settled !== false` con `idempotencyKey = "mcp-payout:" + usageLogId`; el worker ejecuta `atomic_mcp_payout` con guarda estricta `FOR UPDATE` (`status IS DISTINCT FROM 'success'`) y asiento único `mcp_credit`. |
| **Registro gratuito y auditoría SSRF/timeout** | Nivel de **fila** (`INSERT` directo en `mcp_usage_log` y `mcp_security_audit_log`) | **Read Committed** (default PostgreSQL) | **Fuerte (Strong)** | **Síncrona / Estricta (Strict)** | Inserción atómica individual (`insertFreeUsageLog` sin RPC financiera cuando `price_per_call_cents === 0`; `insertSecurityAuditLog` en bloqueos SSRF o timeouts). |
| **Rate limiting de borde y Circuit Breaker** | **Sin bloqueo BD** (script Lua atómico en Redis para `ratelimit:mcp:<ip>`; memoria local en `ipPreLimiter` y Circuit Breaker) | N/A (Redis / memoria local) | **Eventual (Eventual)** | **En Memoria (No Durability)** | Script Lua `INCR + EXPIRE` atómico en 1 RTT en Upstash Redis (`30 req/min`); contador y estado de circuito en RAM de la instancia Node.js. |

---

> [!NOTE]
> **Postcondición y Trazabilidad de Estereotipos**:
> - **`<<boundary>>`**: `McpInvocationClient`, `Database`, `ExternalMcpEndpoint` y `JobQueueBoundary`.
> - **`<<interface>>`**: `IMcpBillingStrategy` y `IAsyncJobCommand`.
> - **`<<control>>`**: `AuthMiddleware`, `control_InvocarHerramientaMCP` (Facade y fabricación pura), `AbstractMcpInvocationPipeline`, `DirectMcpInvocationPipeline`, `IntegratedRagMcpInvocationPipeline`, `FreeMcpBillingStrategy`, `PaidAtomicMcpBillingStrategy`, `BadgeService`, `SsrfProtectionProxy`, `SsrfValidator`, `McpPayoutJobCommand`, `JobQueueService` y `McpNodeRepository`.
> - **`<<entity>>`**: `User`, `McpNode`, `McpUsageLog`, `Transaction` y `McpSecurityAuditLog`.

---

## 6. Persistencia, Infraestructura y Recursos

### 6.1 Tablas y RPCs Afectadas
- **Tablas:** `mcp_nodes`, `mcp_usage_log`, `users`, `transactions`, `mcp_security_audit_log`, `job_queue`.
- **RPCs atómicas:** `atomic_direct_mcp_charge`, `atomic_mcp_charge`, `atomic_complete_mcp_usage`, `atomic_mcp_refund`, `atomic_mcp_payout`, `atomic_increment_mcp_metrics`.
- **Modelos relacionados:** [DER_05_Servidores_MCP_Comunidad_Scripts_Discusiones](../D_entidad_Relacion/DER_05_Servidores_MCP_Comunidad_Scripts_Discusiones.md), [DER_01_Identidad_Billetera_PayPal](../D_entidad_Relacion/DER_01_Identidad_Billetera_PayPal.md) y [D_Entidad_Relacion](../D_entidad_Relacion/D_Entidad_Relacion.md).

### 6.2 Infraestructura y Nodos de Hardware

| Nodo de Hardware | Rol en CU09 | Parámetro / Restricción Clave |
| :--- | :--- | :--- |
| **[02_Vercel_Edge_CDN](../Recursos_hardware/02_Vercel_Edge_CDN.md)** | Proxifica `POST /api/mcp/:id/invoke` cuando se invoca desde el frontend. | Sin estado; respeta límites de payload JSON. |
| **[03_Render_Backend_API_Workers](../Recursos_hardware/03_Render_Backend_API_Workers.md)** | Ejecuta `AbstractMcpInvocationPipeline`, `SsrfProtectionProxy`, Circuit Breaker y worker `JobQueueService`. | `AdaptivePollScheduler` (`1s → 15s` en reposo + `wake()` ~0 ms); timeout HTTP saliente `<= 30 s`. |
| **[05_Upstash_Redis](../Recursos_hardware/05_Upstash_Redis.md)** | Rate limiting por IP/endpoint (`ratelimit:mcp:<ip>`). | Ventana fija atómica Lua (`INCR + EXPIRE` en 1 RTT); `30 req/min` directo. |
| **[06_Supabase_Cloud](../Recursos_hardware/06_Supabase_Cloud.md)** | Persiste `mcp_usage_log`, `job_queue`, `mcp_security_audit_log` y ejecuta RPCs ACID de cobro/reembolso/payout. | Bloqueo `FOR UPDATE` en `users` e idempotencia por `usageLogId`. |
| **[09_Servicios_Externos_APIs](../Recursos_hardware/09_Servicios_Externos_APIs.md)** | Ejecución HTTP `POST` hacia `ExternalMcpEndpoint` validado contra SSRF. | `redirect: 'manual'`, DNS pinning nativo (`node:http`/`node:https` + `lookup` custom preservando TLS SNI/`Host`), límite duro **`2 MB`** (`502 MCP_RESPONSE_TOO_LARGE`, `D02`) y aislamiento por Circuit Breaker. |

- **Flujos transversales:** [DS_Borde_HTTP_y_RateLimit](../diagramas_de_secuencia/DS_Borde_HTTP_y_RateLimit.md) (`ipPreLimiter` + `rateLimiter` `mcp`) y [DS_Cola_Trabajos_y_Outbox](../diagramas_de_secuencia/DS_Cola_Trabajos_y_Outbox.md) (encolado y drenaje de `mcp-payout` en `JobQueueService`).
