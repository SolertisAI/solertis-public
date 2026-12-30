relacionado con
- [CU_Actor_06_Sistema_Autonomo](CU_Actor_06_Sistema_Autonomo.md)
- [CU_Actor_04_Administrador](CU_Actor_04_Administrador.md)
- [D_CU](../D_CU.md)
- [D_Componentes_Detallado](../D_Componentes_Detallado.md)
- [Plan_Contingencia_Alta_Demanda](../Plan_Contingencia_Alta_Demanda.md)
- [D_Despliegue_Global](../D_Despliegue_Global.md)
- [D_Entidad_Relacion](../D_entidad_Relacion/D_Entidad_Relacion.md)
- [DER_06_Finanzas_Admin_Tesoreria_Costos_Matviews](../D_entidad_Relacion/DER_06_Finanzas_Admin_Tesoreria_Costos_Matviews.md)
- [Deudas_Tecnicas](../Deudas_Tecnicas.md)

# Arquitectura y Diseño CU23 / CU24: Monitoreo Autónomo de Salud y Extensión de Gestión de Recursos ($0)

Este documento especifica el **Caso de Uso 23 (Monitoreo Autónomo de Salud y Métricas del Sistema)** y su caso de uso de extensión **`<< extend >>` CU24 (Gestión Autónoma de Recursos y Autoprotección $0)**, sincronizados 1 a 1 con la implementación real en `prototipo/backend/services/monitoring/` y `.github/workflows/uptime-watchdog.yml`.

> **Característica clave de iniciación (Cron / Proceso Autónomo):**
> **`CU23` NO es instanciado por ningún actor humano.** Se ejecuta de forma continua mediante temporizadores internos no bloqueantes (`.unref()`) en Node.js 22 y un cron externo en GitHub Actions (`uptime-watchdog.yml`). Cuando las métricas superan los umbrales de seguridad (`ELEVATED` / `CRITICAL`) o aparecen eventos en `dead_letter`, el sistema dispara automáticamente su extensión **`CU24`** sin intervención humana ni costos adicionales ($0).

---

## 1. Ficha Funcional y Contrato (CU23 y Extensión CU24)

| Campo | Especificación |
| :--- | :--- |
| **Identificador** | `CU23` (y extensión `<< extend >>` `CU24`) |
| **Nombre** | Monitoreo Autónomo de Salud (`CU23`) y Gestión Autónoma de Recursos $0 (`CU24`) |
| **Objetivo** | Supervisar de forma continua la memoria RSS (`512 MB`), latencia del Event Loop (`p95`), tasa de errores HTTP `5xx`/`429`, colas de BD (`job_queue`, outboxes) y conectividad Redis; activando automáticamente políticas reversibles de autoprotección (`CU24`) y alertas push deduplicadas ante degradación sin intervención humana ni costo adicional (`$0`). |
| **Actores** | - **Sistema Autónomo** (`[CU_Actor_06_Sistema_Autonomo](CU_Actor_06_Sistema_Autonomo.md)`): temporizadores Node.js 22, crons y `SystemHealthGovernor`.<br>- **Administrador** (`[CU_Actor_04_Administrador](CU_Actor_04_Administrador.md)`): actor secundario de observabilidad y override manual (`/api/admin/watchdog*` con JWT + MFA `aal2`). |
| **Precondiciones** | 1. Servidor `backend/index.js` activo fuera de `NODE_ENV=test` con `systemHealthGovernor.start()`.<br>2. Para endpoints administrativos `/api/admin/watchdog*`: JWT válido + rol en `admin_roles` + MFA TOTP `aal2`. |
| **Postcondiciones** | - En estado `NORMAL`: el sistema reporta salud sin degradar lecturas ni ingesta.<br>- En `ELEVATED` / `CRITICAL` (`CU24`): las medidas de contención quedan activas, auditadas en `public.audit_logs` (`SYSTEM_GOVERNOR_TRANSITION`), notificadas por Telegram/Webhook (cooldown 15 min) y se revierten automáticamente tras 5 min continuos bajo umbral. |

### Contrato de Interfaz (Endpoints y Crons Autónomos)

| Tipo | Endpoint / Cron / Worker | Cadencia / Auth | Entrada / Respuesta o Acción Esperada |
| :--- | :--- | :--- | :--- |
| **Endpoint Público** | `GET /health` *(alias de salud `/api/health`)* | Público · `timeout 10s` | `200 OK` `{ status: "OK", systemState: "NORMAL" \| "ELEVATED" \| "CRITICAL" }` |
| **Endpoint Admin** | `GET /api/admin/watchdog` | JWT + `admin_roles` + MFA `aal2` | `200 OK` con snapshot de métricas en vivo, estado del gobernador, workers e historial |
| **Endpoint Admin** | `POST /api/admin/watchdog/override` | JWT + `admin_roles` + MFA `aal2` | Body `{ state, reason }` → fuerza transición manual y audita en `audit_logs` |
| **Endpoint Admin** | `POST /api/admin/watchdog/test-alert` | JWT + `admin_roles` + MFA `aal2` | Dispara alerta de prueba vía `AlertDispatcher.sendTestAlert()` |
| **Cron Externo** | `.github/workflows/uptime-watchdog.yml` | Cada **60 min** (`0 * * * *` = `720–744 min/mes`, deuda **`DT20`**) | `curl` a `/health` con 1 retry a los 20 s; alerta a Telegram si falla |
| **Worker Interno** | `OrphanUploadJanitor` | Cada **10 min** (`setInterval .unref()`) | Limpia fuentes `data_sources` huérfanas en `'uploading'` (`> 15 min`, `SWEEP_LIMIT = 100`) vía `cleanup_uploading_source` |
| **Cron Interno** | `StorageRetentionCron` (`cron/storageRetentionCron.js`) | Inicio diferido **3 min**, luego cada **6 h** (`D16`) | Ejecuta hasta `5` lotes × `500` filas (pausa `200 ms`) vía `MaintenanceRepository.purgeExpiredOperationalData` (`purge_expired_operational_data`), acoplado a `SystemHealthGovernor.shouldDeferNonUrgentCrons()`, reemplazando el intervalo diario duplicado de `ObservationCleaner` |
| **Gobernador** | `SystemHealthGovernor` | Evaluado cada **15s / 60s** · histéresis **5 min** | Orquesta `NormalState`, `ElevatedState` y `CriticalState` + liberación ONNX (`Xenova/multilingual-e5-small`, **`384d`**) |

---

## 2. Frecuencia de Ejecución y Cadencia Operativa (Cada Cuánto se Hace)

| Proceso / Sensor | Frecuencia / Cadencia | Mecanismo de Disparo | Costo / Impacto CPU |
| :--- | :--- | :--- | :--- |
| **Sensores rápidos en memoria** (`SystemMetricsCollector.sampleFastMetrics`) | **Cada 15 segundos** (`15.000 ms`) | `setInterval(...).unref()` en Node.js 22 | `< 1 ms` CPU · `$0` (APIs nativas: `process.memoryUsage()`, `perf_hooks.monitorEventLoopDelay({ resolution: 20 })`) |
| **Middleware de tráfico HTTP/SSE** (`createTrafficMiddleware`) | **En cada request HTTP / stream SSE** | Middleware Express en `backend/index.js` | `< 0.05 ms` por request · O(1) en memoria (ventana móvil de `60s` para `5xx` y `429`) |
| **Sensores de colas DB y dependencias** (`sampleQueueAndDependencyMetrics`) | **Cada 60 segundos** (`60.000 ms`) | `setInterval(...).unref()` en Node.js 22 | **1 RPC única `get_queue_health_counts()`** (consolida los 6 conteos `HEAD` sin `SELECT *`, con fallback `HEAD` para tests) + estado Redis; en el primer tick inicializa silenciosamente el baseline de `job_queue.failed` y luego emite alertas delta con `incidentKey: 'job_queue_failed'` (`D12`) |
| **Evaluación de Histéresis de Recuperación** (`SystemHealthGovernor.evaluate`) | **Evaluada cada 15s / 60s** · requiere **5 minutos continuos** (`300.000 ms`) bajo umbral | Máquina de Estados GoF (`ElevatedState` / `CriticalState`) | Evita efecto *ping-pong* al bajar de `CRITICAL → ELEVATED/NORMAL` |
| **Deduplicación / Cooldown Anti-Spam de Alertas** (`AlertDispatcher`) | **Máximo 1 alerta cada 15 minutos** (`ALERT_COOLDOWN_MS=900000`) por clave de incidente | `Map<incidentKey, timestampMs>` en memoria | Impide tormentas de mensajes en Telegram/Webhook; transiciones distintas tienen claves distintas |
| **Dead-Man's Switch Externo** (`.github/workflows/uptime-watchdog.yml`) | **Cada 60 minutos** (`0 * * * *` = `720 min/mes` < `2,000 min/mes` Free en repo privado; deuda ligera **`DT20`**) + `workflow_dispatch` | Cron en GitHub Actions | `curl -fsS --max-time 10 https://api.solertis.dev/health` con **1 retry a los 20s** si falla |
| **Limpieza de Subidas Huérfanas** (`OrphanUploadJanitor`) | **Cada 10 minutos** (`600.000 ms`) | `setInterval(...).unref()` en `index.js` | Barre hasta `100` `data_sources` en `'uploading'` > `15 min` vía RPC `cleanup_uploading_source` |
| **Retención Operativa Unificada Anti-500 MB** (`StorageRetentionCron`, `D16`) | **Inicio a los 3 min, luego cada 6 h** (`21.600.000 ms`) | `setTimeout` + `setInterval(...).unref()` en `index.js` | Hasta `5` lotes × `500` filas con pausa `200 ms` vía `MaintenanceRepository.purgeExpiredOperationalData` (diferible por `shouldDeferNonUrgentCrons()`; `observationCleaner` y `mcpLogCleaner` en modo live delegan en esta RPC eliminando `.delete().limit()`) |

---

## 3. Patrones de Diseño GoF (Gamma) Aplicados

| Patrón GoF | Categoría | Problema que Resuelve | Implementación Real en el Código |
| :--- | :--- | :--- | :--- |
| **State** | Comportamiento | Evitar condicionales dispersos y acoplados para decidir TTL de caché, límites de tráfico, pausa de workers y freeze de ingestas según la saturación del contenedor. | **`SystemHealthGovernor`** delega las transiciones y políticas a **`NormalState`**, **`ElevatedState`** y **`CriticalState`** (subclases de `HealthState`), aplicando histéresis de 5 minutos para bajar de nivel. |
| **Observer** | Comportamiento | Desacoplar la lógica de detección/contención (`SystemHealthGovernor`) del envío de notificaciones externas (Telegram, Discord/Slack) y la auditoría en BD. | **`SystemHealthGovernor`** actúa como *Subject* (`subscribe`, `unsubscribe`, `notifyObservers`) y **`AlertDispatcher`** implementa el contrato *Observer* (`update(event)`) con *fail-safe* y cooldown de 15 min. |
| **Protection Proxy** *(reutilizado)* | Estructural | Proteger los endpoints de observabilidad avanzada y override manual sin exponer métricas internas al público. | **`AdminAuthProxy`** exige Bearer JWT + rol en `admin_roles` + MFA TOTP `aal2` para `/api/admin/watchdog*`, mientras `GET /health` expone únicamente `systemState`. |

---

## 4. Clases Participantes (Arquitectura BCE: Entidades, Fabricación Pura y Boundary)

### 4.1. Clasificación BCE

| Estereotipo BCE | Clases / Módulos | Ubicación en el Repositorio | Responsabilidad |
| :--- | :--- | :--- | :--- |
| **`<<entity>>` Entidades de Dominio y Estado** | `AuditLog` (`audit_logs`), `JobQueueItem` (`job_queue`), `RagSyncOutboxEvent` (`rag_sync_outbox`), `FinancialOutboxEvent` (`financial_events_outbox`), `CommunityWaitlistEntry` (`community_rag_waitlist`), `RagNode` (`rag_nodes`) + objetos de estado en memoria (`SystemMetricsSnapshot`, `ProtectionPolicy`, `GovernorDecisionRecord`, `SubsidizedLlmBudget`) | `backend/domain/DomainEntities.js` y tablas de Supabase PostgreSQL | Representan los registros persistentes observados/auditados y las estructuras de estado/métricas evaluadas por el gobernador. |
| **`<<control>>` Clases de Fabricación Pura (Pure Fabrication)** | `SystemMetricsCollector`, `SystemHealthGovernor`, `HealthState`, `NormalState`, `ElevatedState`, `CriticalState`, `AlertDispatcher`, `OrphanUploadJanitor`, `StorageRetentionCron`, `MaintenanceRepository`, `Embedder` / `LLMHelper` (modelo Edge único `Xenova/multilingual-e5-small` + cola de prioridad `query > ingest > cron` + `acquireEdgePipeline` / `releaseEdgePipelines`), `JobQueueService` (`pause`/`resume` + `drain(15000)` + `AdaptivePollScheduler` + `wake()`), `RagSyncOutboxWorker` / `FinancialOutboxWorker` (`AdaptivePollScheduler` + `wake()` + `drain(10000)`), `CommunityQuotaAndHardCapGuard` (`setRuntimeEmergencyFreeze`), `ReActInferenceTemplate` (`enforceSubsidizedLlmBudget` por iteración ReAct), `AuditLogService`, `AuraHeartbeatCron`, `AnalyticsAggregator`, `ContinuousLearningCron` | `backend/services/monitoring/*.js`, `backend/services/ingestion/OrphanUploadJanitor.js`, `backend/cron/storageRetentionCron.js`, `backend/repositories/MaintenanceRepository.js`, `backend/services/ingestion/Embedder.js`, `backend/services/LLMHelper.js`, `backend/lib/AdaptivePollScheduler.js`, `backend/services/JobQueueService.js`, `backend/workers/*.js`, `backend/services/rag/CommunityQuotaAndHardCapGuard.js`, `backend/services/chat/ReActInferenceTemplate.js`, `backend/cron/*.js` | Orquestan el muestreo (RPC única + caché LLM 5–10 min), la máquina de estados con histéresis, la limpieza periódica de subidas huérfanas (`OrphanUploadJanitor`), la retención operativa unificada por lotes (`StorageRetentionCron` + `MaintenanceRepository`, `D16`), el modelo Edge único con cola serializada (`query > ingest > cron`), el polling adaptativo con `wake()` y `drain()` en `gracefulShutdown` (`D11`), la liberación acotada de pipelines ONNX (`edge-ai`), los actuadores reversibles de autoprotección ($0), el freno financiero LLM por iteración ReAct y el despacho deduplicado de alertas. |
| **`<<boundary>>` Clases Frontera (Boundary)** | `ExpressHttpEntrypoint` (`backend/index.js`: middleware HTTP/SSE, `pinoHttp` ignorando `/health` y `/`, `gracefulShutdown` con `drain()`, + `GET /health`), `AdminWatchdogRoutes` (`admin.routes.js` + `AdminAuthProxy` + `AdminController`), `RagTenantProtectionBoundary` (`ragTenantProtection.js`: unidad TTL en **segundos** + cookie `solertis_session`), `RateLimiterBoundary` (`rateLimiter.js`: **prefijo único por ruta + ventana fija atómica**), `RedisCacheBoundary` (`lib/redisCache.js`), `SupabaseClientBoundary` (`lib/supabase.js`), `TelegramBotApiBoundary`, `GenericWebhookBoundary`, `GitHubActionsWatchdog` (`uptime-watchdog.yml` c/ `60 min`, `DT20`) | `backend/index.js`, `backend/routes/admin.routes.js`, `backend/controllers/AdminController.js`, `backend/middleware/*.js`, `backend/lib/*.js`, `.github/workflows/uptime-watchdog.yml` | Interfaz con tráfico HTTP/SSE (sin ruido de logs en `/health` y `/`), apagado ordenado con drenado de workers/streams/sesiones MCP (`D11`), rate limiting por ruta y tenant en segundos, paneles administrativos, Redis, Supabase, Telegram/Discord/Slack y el monitor externo en GitHub Actions. |

### 4.2. Diagrama de Clases BCE + GoF (CU23 y Extensión CU24)

```mermaid
classDiagram
    class ExpressHttpEntrypoint {
        <<boundary>>
        +use(trafficMiddleware)
        +GET /health() systemState
        +stopMonitoring()
    }

    class AdminWatchdogRoutes {
        <<boundary>>
        +GET /api/admin/watchdog()
        +POST /api/admin/watchdog/override(state, reason)
        +POST /api/admin/watchdog/test-alert()
    }

    class RagTenantProtectionBoundary {
        <<boundary>>
        +setRuntimeProtectionPolicy(policy)
        +getRuntimeProtectionPolicy()
        +createRagScopedRateLimiter(opts)
        +getOrComputeContext(ragId, topK, query)
    }

    class RedisCacheBoundary {
        <<boundary>>
        +get(key)
        +setEx(key, ttlSec, val)
        +incrementWindow(key, windowSec)
        +_isRedisReady() Boolean
    }

    class SupabaseClientBoundary {
        <<boundary>>
        +rpc("get_queue_health_counts")
        +from(table).select("id", head:true)
        +from("audit_logs").insert(entry)
        +rpc("get_community_tier_usage")
    }

    class TelegramBotApiBoundary {
        <<boundary>>
        +POST /sendMessage(chat_id, html)
    }

    class SystemMetricsCollector {
        <<control>>
        -Number memoryLimitMb
        -Number dailySubsidizedLlmLimit
        +start(hooks)
        +stop()
        +createTrafficMiddleware()
        +sampleFastMetrics() SystemMetricsSnapshot
        +sampleQueueAndDependencyMetrics() SystemMetricsSnapshot
        +consumeSubsidizedLlmCall() SubsidizedLlmBudget
    }

    class SystemHealthGovernor {
        <<control>>
        -HealthState _currentState
        -Number _recoverySinceMs
        -Set~IObserver~ _observers
        +start()
        +stop()
        +evaluate(snapshot, nowMs)
        +evaluateAuxiliaryAlerts(snapshot)
        +reportLlmBudgetEvent(budget)
        +forceState(targetState, meta)
        +shouldDeferNonUrgentCrons() Boolean
        +subscribe(observer)
        +notifyObservers(event)
    }

    class HealthState {
        <<interface>>
        +String name
        +getPolicy() ProtectionPolicy
        +onEnter(governor, context) String[]
        +evaluateNextState(snapshot, governor, nowMs)
    }

    class NormalState {
        <<control>>
        +getPolicy()
        +onEnter(governor, context)
        +evaluateNextState(snapshot, governor, nowMs)
    }

    class ElevatedState {
        <<control>>
        +getPolicy()
        +onEnter(governor, context)
        +evaluateNextState(snapshot, governor, nowMs)
    }

    class CriticalState {
        <<control>>
        +getPolicy()
        +onEnter(governor, context)
        +evaluateNextState(snapshot, governor, nowMs)
    }

    class AlertDispatcher {
        <<control>>
        -Map~String,Number~ _cooldownMap
        -Number cooldownMs
        +update(event)
        +dispatchAlert(incidentKey, event)
        +formatMessage(event)
        +sendTestAlert(actor, state, snapshot)
    }

    class JobQueueService {
        <<control>>
        +pause()
        +resume()
        +isPaused() Boolean
    }

    class OrphanUploadJanitor {
        <<control>>
        +start()
        +stop()
        +sweep()
        +findStaleUploading(cutoff, limit)
    }

    class CommunityQuotaAndHardCapGuard {
        <<control>>
        +setRuntimeEmergencyFreeze(enabled, reason)
        +isRuntimeEmergencyFreezeActive() Boolean
        +checkAdmission(params)
    }

    class ReActInferenceTemplate {
        <<control>>
        +resolveModelCredentials(config, consumerOpts, rag)
        +enforceSubsidizedLlmBudget(rag, llmCreds)
    }

    class AuditLog {
        <<entity>>
        +String action
        +String resource_id
        +JSONB metadata
        +Timestamp created_at
    }

    class JobQueueItem {
        <<entity>>
        +UUID id
        +String status
        +Timestamp locked_until
    }

    class CommunityWaitlistEntry {
        <<entity>>
        +UUID id
        +String email
        +String status
    }

    ExpressHttpEntrypoint --> SystemMetricsCollector : registra tráfico HTTP/SSE
    ExpressHttpEntrypoint --> SystemHealthGovernor : lee getStateName()
    AdminWatchdogRoutes --> SystemHealthGovernor : status / override
    AdminWatchdogRoutes --> AlertDispatcher : test-alert

    SystemHealthGovernor --> SystemMetricsCollector : consume snapshots
    SystemHealthGovernor *-- HealthState : GoF State
    HealthState <|.. NormalState
    HealthState <|.. ElevatedState
    HealthState <|.. CriticalState

    SystemHealthGovernor o-- AlertDispatcher : GoF Observer
    SystemHealthGovernor --> JobQueueService : pause() / resume()
    SystemHealthGovernor --> CommunityQuotaAndHardCapGuard : setRuntimeEmergencyFreeze()
    SystemHealthGovernor --> RagTenantProtectionBoundary : setRuntimeProtectionPolicy()

    SystemMetricsCollector --> RedisCacheBoundary : estado + LLM budget
    SystemMetricsCollector --> SupabaseClientBoundary : RPC get_queue_health_counts / fallback HEAD
    OrphanUploadJanitor --> SupabaseClientBoundary : findStaleUploading + RPC cleanup_uploading_source
    ReActInferenceTemplate --> SystemMetricsCollector : consumeSubsidizedLlmCall()
    ReActInferenceTemplate --> SystemHealthGovernor : reportLlmBudgetEvent()

    AlertDispatcher --> TelegramBotApiBoundary : fetch nativo (5s timeout)
    AlertDispatcher --> SupabaseClientBoundary : AuditLogService.logEvent()
    SupabaseClientBoundary ..> AuditLog : inserta SYSTEM_GOVERNOR_TRANSITION
    SupabaseClientBoundary ..> JobQueueItem : cuenta pending/dead_letter
    CommunityQuotaAndHardCapGuard ..> CommunityWaitlistEntry : dispara 503 Waitlist
```

---

## 5. Especificación de Flujos (CU23 y Extensión CU24)

### 5.1. Flujo Principal — `CU23: Monitoreo Autónomo (Estado NORMAL)`
1. Al arrancar el servidor (`backend/index.js` fuera de `NODE_ENV=test`), `systemHealthGovernor.start()` suscribe `alertDispatcher` e inicia `systemMetricsCollector.start()`.
2. En cada request HTTP/SSE entrante, el middleware liviano incrementa `inFlightRequests` (y `activeSseStreams` si corresponde) y, al cerrar la respuesta (`finish`/`close`), decrementa y registra códigos `5xx` y `429` en la ventana móvil de `60s`.
3. **Cada 15 segundos**, `SystemMetricsCollector.sampleFastMetrics()` lee `process.memoryUsage().rss`, calcula `rssPercent` respecto a `CONTAINER_MEMORY_LIMIT_MB` (`512 MB`), obtiene `p95` de `monitorEventLoopDelay` (y resetea el histograma), captura contadores HTTP/SSE, estado de Redis y `auraHeartbeatCron.lastStatus`.
4. Entrega el snapshot a `SystemHealthGovernor.evaluate(snapshot)`. Como `RSS < 72%`, `p95 < 120ms` y `5xx/min < 5`, `NormalState` mantiene el estado `NORMAL` sin disparar `CU24`.
5. **Cada 60 segundos**, `SystemMetricsCollector.sampleQueueAndDependencyMetrics()` invoca la **RPC única `get_queue_health_counts()`** (con fallback a los 6 conteos `HEAD` para tests) para medir `pending` y `dead_letter` en `job_queue`, `rag_sync_outbox` y `financial_events_outbox`, y consulta `getSubsidizedLlmUsage()` (cacheado `5–10 min` en memoria / cambio de día UTC), ejecutando `evaluate()` + `evaluateAuxiliaryAlerts()`. En su primer tick, `SystemHealthGovernor` inicializa silenciosamente el baseline de `job_queue.failed` y en ticks posteriores despacha alertas delta independientes con **`incidentKey: 'job_queue_failed'`** (Fase 3, `D12`). Mientras tanto, `JobQueueService` opera con `AdaptivePollScheduler` + `wake()`, **heartbeat cada `90s`** (+`5 min` de extensión de lock), fencing por **`INSTANCE_ID`** y reconciliación atómica vía **`reconcile_expired_job_locks_atomic`**; por su parte, **`claim_outbox_event_atomic`** transiciona filas *poison-pill* expiradas con `attempts >= max_attempts` a `dead_letter` antes de seleccionar trabajo (preservando la guarda `data_source_id='uploading'`).
6. En paralelo, **cada 60 minutos** (`0 * * * *` = `720 min/mes` < `2,000 min/mes` Free en repo privado; ver deuda técnica ligera **DT20** en `[Deudas_Tecnicas](../Deudas_Tecnicas.md)`), GitHub Actions (`uptime-watchdog.yml`) consulta `GET https://api.solertis.dev/health` y verifica HTTP `200` con `systemState: "NORMAL"`.

### 5.2. Flujo de Extensión — `CU24: Gestión Autónoma de Recursos ante Situación Crítica`
1. **Punto de extensión (`<< extend >>`)**: `SystemHealthGovernor.evaluate()` detecta que las métricas superan los umbrales de **`ELEVATED`** (`RSS 72%–84%` **O** `p95 > 150ms` **O** `job_queue.pending > 20`) o de **`CRITICAL`** (`RSS >= 85%` **O** `p95 > 350ms` **O** `5xx/min >= 15`), o bien `ReActInferenceTemplate` alcanza el tope diario LLM tras descontar el presupuesto subsidiado **en cada iteración ReAct** (`iter >= 0` y cierre; aplicando respuesta degradada controlada si se agota tras ejecutar herramientas).
2. **Alivio preventivo en `ELEVATED` y gestión ONNX (M1)**:
   - `ElevatedState.onEnter(governor, { fromState, reason, snapshot })` dispara los hooks `async` de alivio de memoria (invocados con `.catch(...)`, incluido `releaseEdgePipelines()` registrado en `backend/index.js`) **exclusivamente** en ascenso `NORMAL → ELEVATED` por `RSS >= 72%` — **nunca** en descenso `CRITICAL → ELEVATED` ni cuando la transición obedece solo a `job_queue.pending > 20`.
   - `Embedder` / `LLMHelper` queda fijado al **único modelo Edge AI (`Xenova/multilingual-e5-small`, 384d)** con cola interna serializada (concurrencia `1`) y prioridad explícita (**`query > ingest > cron`**, diferiendo/rechazando tareas `cron` en estado `CRITICAL`), operando bajo `EDGE_AI_ONNX_THREADS=1`, `MALLOC_ARENA_MAX=2`, `NODE_OPTIONS=--max-old-space-size=320` y `EDGE_AI_PIPELINE_TTL_MS=120000` en `render.yaml` (`dispose()` idempotente, `D11`).
3. **Transición inmediata a `CRITICAL`** (`CriticalState.onEnter(governor, context)`):
   - Llama `JobQueueService.pause()` (detiene nuevos claims sin matar el job en curso; la cola queda intacta en Supabase PG).
   - Llama `communityQuotaGuard.setRuntimeEmergencyFreeze(true)` (toda nueva creación/ingesta gratuita responde `503 COMMUNITY_CAPACITY_WAITLIST`; lecturas y chats continúan al 100%).
   - Llama `ragTenantProtection.setRuntimeProtectionPolicy({ contextCacheTtlSec: 3600, maxPerIp: 10, maxPerRag: 60, anonMaxPerIp: 6 })`.
   - Ejecuta hooks `async` de liberación de memoria con `.catch(...)` (`rateLimiter.clearMemoryRateLimits()`, `releaseEdgePipelines()` registrado en `index.js` y `global.gc()` si existe).
   - Pospone `AnalyticsAggregator`, `ContinuousLearningCron` y `StorageRetentionCron` (`shouldDeferNonUrgentCrons() === true`, `D16`).
   - En apagado (`SIGTERM`/`SIGINT`), `gracefulShutdown` (`backend/index.js`, `D11`) detiene `storageRetentionCron`, cierra streams SSE (`ChatStreamSubject.closeAllActiveStreams()`, `SSEStreamStrategy.closeAllActiveStreams()`) y sesiones MCP locales (`mcpSessionContext.closeAllLocalSessions()`), y drena workers (`JobQueueService.drain(15000)`, `RagSyncOutboxWorker.drain(10000)`, `FinancialOutboxWorker.drain(10000)`) antes de cerrar Neo4j/ONNX/Redis.
4. **Notificación Observer (`AlertDispatcher.update`)**:
   - Verifica cooldown de `15 min` por `incidentKey` (`state_transition:ELEVATED->CRITICAL`).
   - Persiste registro inmutable en `public.audit_logs` (`SYSTEM_GOVERNOR_TRANSITION`).
   - Envía mensaje claro en español vía `fetch` nativo (timeout `5s`, *fail-safe*) a **Telegram Bot API** (y/o Webhook Discord/Slack).
5. **Recuperación automática con Histéresis (5 minutos)**:
   - Cuando las métricas descienden por debajo de umbrales críticos, `CriticalState` inicia `_recoverySinceMs`.
   - Si ocurre un nuevo pico antes de completar 5 minutos continuos, `_recoverySinceMs` se reinicia (sin ping-pong).
   - Al cumplirse **5 minutos continuos** en zona saludable, transiciona automáticamente a `NORMAL` (o `ELEVATED`), ejecuta `JobQueueService.resume()`, `setRuntimeEmergencyFreeze(false)`, restaura TTL `120s` y rate-limit `20/120`, y envía alerta Telegram confirmando recuperación automática.

### 5.3. Flujo Administrativo de Observabilidad y Override (`/api/admin/watchdog*`)
Protegidos por `AdminAuthProxy` (JWT + rol activo en `admin_roles` + MFA TOTP `aal2`; responde `401` sin JWT o `403 MFA_REQUIRED` sin `aal2`):
1. **`GET /api/admin/watchdog`**: Retorna en `200 OK` el snapshot en vivo de `SystemMetricsCollector`, estado actual de `SystemHealthGovernor`, estado de workers/reconciliadores e historial de transiciones.
2. **`POST /api/admin/watchdog/override`**: Recibe `{ state, reason }`, invoca `SystemHealthGovernor.forceState(targetState, meta)` para forzar una transición manual (`NORMAL` / `ELEVATED` / `CRITICAL`), ejecuta los actuadores correspondientes, audita en `public.audit_logs` y notifica vía `AlertDispatcher`.
3. **`POST /api/admin/watchdog/test-alert`**: Invoca `AlertDispatcher.sendTestAlert(actor, state, snapshot)` para validar conectividad de extremo a extremo con Telegram/Webhook sin alterar el estado del gobernador.

---

## 6. Diagramas de Secuencia

### 6.1. Secuencia de Monitoreo Normal (`CU23` — Estado `NORMAL`, sin disparar `CU24`)

```mermaid
sequenceDiagram
    autonumber
    participant Timer as ⏱️ Timer Node 22<br/>(15s / 60s)
    participant Collector as «control»<br/>SystemMetricsCollector
    participant Governor as «control»<br/>SystemHealthGovernor<br/>(NormalState)
    participant Redis as «boundary»<br/>Upstash Redis
    participant PG as «boundary»<br/>Supabase PG
    participant GHA as ⏱️ GitHub Actions<br/>(uptime-watchdog.yml · 60m)
    participant API as «boundary»<br/>Express /health (Render)

    Note over Timer,Governor: Ciclo Rápido en Memoria (cada 15 segundos · < 1 ms CPU)
    Timer->>Collector: tick 15s → sampleFastMetrics()
    Collector->>Collector: process.memoryUsage().rss vs 512 MB<br/>monitorEventLoopDelay.percentile(95)<br/>contadores HTTP/SSE + 5xx/429 (60s)
    Collector->>Redis: _isRedisReady() (sin comando de red)
    Collector-->>Governor: onFastSample(snapshot)
    Governor->>Governor: NormalState.evaluateNextState(snapshot)<br/>RSS < 72%, p95 < 120ms, 5xx/min < 5
    Governor-->>Collector: { state: "NORMAL", transitioned: false }

    Note over Timer,PG: Ciclo de Colas DB y Dependencias (cada 60 segundos)
    Timer->>Collector: tick 60s → sampleQueueAndDependencyMetrics()
    par 1 RPC consolidada (sin SELECT *) + LLM caché 5-10m
        Collector->>PG: RPC get_queue_health_counts() (fallback 6 HEAD en tests)
        Collector->>Redis: GET guard:llm:daily_subsidized_calls (si caché 5–10m expiró)
    end
    PG-->>Collector: conteos exactos (dead_letter = 0, pending <= 20)
    Redis-->>Collector: count < limit
    Collector-->>Governor: onQueueSample(snapshot)
    Governor->>Governor: evaluate() + evaluateAuxiliaryAlerts() → Todo OK (NORMAL)

    Note over GHA,API: Dead-Man's Switch Externo (cada 60 minutos · 0 * * * *)
    GHA->>API: GET https://api.solertis.dev/health (timeout 10s)
    API->>Governor: getStateName()
    Governor-->>API: "NORMAL"
    API-->>GHA: 200 OK { status: "OK", systemState: "NORMAL" }

    opt Observabilidad y Control Admin (/api/admin/watchdog*, JWT + admin_roles + MFA aal2)
        Note over API,Governor: Endpoints protegidos por AdminAuthProxy (401 sin JWT / 403 MFA_REQUIRED sin aal2)
        API->>Governor: GET /api/admin/watchdog -> snapshot métricas + estado + historial
        API->>Governor: POST /api/admin/watchdog/override { state, reason } -> forceState() + audit_logs
        API->>Governor: POST /api/admin/watchdog/test-alert -> AlertDispatcher.sendTestAlert()
    end

    %% [OPT-FASES-TAIL] Fase 1 — Presupuesto de memoria acotado y apagado limpio
    rect rgb(250, 245, 255)
        Note over Collector,API: Fase 1 — Neo4j con techo explícito (render.yaml, servicio solertis-neo4j-community): NEO4J_server_memory_heap_max__size = 768m, pagecache = 450m, NEO4J_db_memory_transaction_total_max = 256m, NEO4J_db_memory_transaction_max = 64m, transaction_timeout = 15s
        Note over PG,API: El HEALTHCHECK HTTP contra :7474 marca el private service como no sano sin depender solo de AuraHeartbeatCron
        Note over Collector,PG: Fase 1 — contenedor web: MALLOC_ARENA_MAX = "2" (arenas de malloc acotadas) y un unico modelo Edge activo (edge-multilingual-e5-small, ~90 MB)
        Note over Collector,PG: Fase 1 — Neo4jHelper: cache de SHOW INDEXES con VECTOR_INDEX_CACHE_TTL_MS = 5 min (nombres validados con SAFE_INDEX_NAME_RE e invalidada en errores de indice), driverCache con LRU + TTL 30 min + refcount activeSessions (incl. runReadOnlyQuery y verifyConnection via createConnection/closeConnection) y vectorSearch con deadline compartido de 8000 ms (corta fallback coseno si expira)
        Note over Collector,PG: Fase 0 — la RPC get_queue_health_counts() sustituye 6 HEAD por 1 RTT cada 60 s, el fallback a 6 HEAD queda solo para tests
        Note over GHA,API: Fase 0 — uptime-watchdog.yml con cron 0 * * * * (60 min) = 720-744 min/mes de GitHub Actions, dentro de la cuota gratuita de 2000 min/mes
        Note over Collector,API: Fase 1 — SIGTERM/SIGINT en index.js: systemHealthGovernor.stop() es el PRIMER paso (evita una transicion espuria con alerta falsa a Telegram), seguido de los workers, los reconciliadores, Neo4jHelper.closeAllDrivers(), LLMHelper.releaseEdgePipelines() y redisCache.disconnect()
    end
```

---

### 6.2. Secuencia de Extensión ante Situación Crítica (`CU23 ──«extend»──▶ CU24` + Recuperación por Histéresis)

```mermaid
sequenceDiagram
    autonumber
    participant Timer as ⏱️ Timer Node 22<br/>(15s)
    participant Collector as «control»<br/>SystemMetricsCollector
    participant Governor as «control»<br/>SystemHealthGovernor
    participant JQ as «control»<br/>JobQueueService
    participant Janitor as «control»<br/>OrphanUploadJanitor
    participant Guard as «control»<br/>CommunityQuotaAndHardCapGuard
    participant RTP as «boundary»<br/>ragTenantProtection / Redis
    participant Alerts as «control / Observer»<br/>AlertDispatcher
    participant PG as «boundary»<br/>Supabase PG (audit_logs)
    participant TG as «boundary»<br/>Telegram Bot API ($0)
    participant Vercel as «boundary»<br/>Vercel Frontend (Usuario)

    Note over Timer,Governor: 1. Detección de Saturación Severa (CU23 dispara << extend >> CU24)
    Timer->>Collector: tick 15s → sampleFastMetrics()
    Collector-->>Governor: snapshot (RSS = 452 MB / 88.3% >= 85%)
    Governor->>Governor: Transición inmediata → CriticalState.onEnter()

    Note over Governor,RTP: 2. Ejecución Autónoma de Autoprotección ($0, reversible)
    Governor->>JQ: pause() (detiene nuevos claims, jobs seguros en PG)
    Governor->>Guard: setRuntimeEmergencyFreeze(true, "CRITICAL")
    Governor->>RTP: setRuntimeProtectionPolicy({ ttl: 3600s, anonMaxPerIp: 6, maxPerRag: 60 })
    Governor->>Governor: clearMemoryRateLimits() + releaseEdgePipelines() (async .catch) + global.gc()

    Note over Governor,TG: 3. Alerta Push Instantánea con Cooldown Anti-Spam (15 min)
    Governor->>Alerts: notifyObservers(event: ELEVATED/NORMAL -> CRITICAL)
    Alerts->>Alerts: Verifica cooldownMap (15 min) → permitido
    Alerts->>PG: INSERT audit_logs (action: SYSTEM_GOVERNOR_TRANSITION)
    Alerts->>TG: POST /sendMessage (timeout 5s, fail-safe, mensaje en español)
    TG-->>Alerts: 200 OK (Notificación push recibida)

    Note over Vercel,Guard: 4. Comportamiento Degradado Elegante hacia el Usuario (Vercel)
    Vercel->>Guard: POST /api/rags (crear RAG comunitario gratuito)
    Guard-->>Vercel: 503 COMMUNITY_CAPACITY_WAITLIST → UI abre Modal Waitlist
    Vercel->>RTP: POST /api/rags/:id/chat (o /api/r/:slug/chat — lectura / chat existente)
    RTP-->>Vercel: 200 OK (100% lecturas activas con caché extendido 1h)

    Note over Timer,TG: 5. Auto-Recuperación con Histéresis (5 minutos continuos bajo umbrales)
    loop Durante 5 minutos continuos (RSS < 72%, p95 < 120ms, 5xx < 5)
        Timer->>Collector: sampleFastMetrics()
        Collector-->>Governor: snapshot saludable
        Governor->>Governor: Acumula _recoverySinceMs (sin ping-pong)
    end
    Governor->>Governor: 5 min cumplidos → Transición automática CRITICAL -> NORMAL
    Governor->>JQ: resume()
    Governor->>Guard: setRuntimeEmergencyFreeze(false)
    Governor->>RTP: setRuntimeProtectionPolicy({ ttl: 120s, maxPerIp: 20, maxPerRag: 120 })
    Governor->>Alerts: notifyObservers(event: CRITICAL -> NORMAL)
    Alerts->>PG: INSERT audit_logs (SYSTEM_GOVERNOR_TRANSITION)
    Alerts->>TG: POST /sendMessage ("✅ Recuperación Automática -> NORMAL")
    %% [OPT-FASES-TAIL] Fase 2 — Higiene de fuentes 'uploading' y sensores consolidados
    rect rgb(250, 245, 255)
        Note over Collector,PG: Fase 0 — SystemHealthGovernor se alimenta de una unica RPC get_queue_health_counts() por ciclo de 60 s
        Note over Janitor,PG: Fase 2 — OrphanUploadJanitor cada 10 min (setInterval .unref() en index.js)
        Janitor->>PG: findStaleUploading(cutoff = now - 15 min, SWEEP_LIMIT = 100)
        PG-->>Janitor: data_sources con status = 'uploading' huerfanas
        Janitor->>PG: RPC cleanup_uploading_source(id) (limpieza ACID sin userId de sesion)
        Note over Janitor,PG: claim_outbox_event_atomic retiene los eventos de una fuente en 'uploading' hasta que llega el lote con isLastBatch = true
        Note over JQ,PG: SourceManagerService.deleteSource pagina rag_chunk_hashes con .range() en PAGE = 1000 y solo hace el DELETE local si la limpieza externa (Neo4j/Pinecone) tuvo exito, si no, lanza 502 y conserva el manifiesto
        Note over Governor,JQ: LLM_BUDGET_GUARD se evalua al inicio de executeInference() y en CADA iteracion ReAct (iter > 0 y cierre), 1 unidad atomica en Redis con TTL 26h por llamada subsidiada, tope DAILY_SUBSIDIZED_LLM_MAX_CALLS = 1000
    end
```

### 6.3 Niveles de Seguridad Transaccional (ACID y Cerramiento)

| Transacción / Operación | Cerramiento (*Locking*) | Aislamiento (ANSI SQL) | Consistencia | Durabilidad | Atomicidad |
| :--- | :--- | :--- | :--- | :--- | :--- |
| **Muestreo de colas de BD** (`SystemMetricsCollector` → `get_queue_health_counts()`) | Sin bloqueo exclusivo (lectura MVCC agregada en `job_queue`, `rag_sync_outbox`, `financial_events_outbox`) | **Read Committed** (default PostgreSQL) | **Eventual (Eventual)** (muestreo periódico cada `60 s`) | **Síncrona / Estricta (Strict)** (origen en PostgreSQL) | RPC única `get_queue_health_counts()` (`SECURITY DEFINER`) consolida los 6 conteos en 1 RTT sin `SELECT *` ni mutación |
| **Limpieza de subidas huérfanas** (`OrphanUploadJanitor` → `cleanup_uploading_source()`) | Nivel de **fila** (bloqueo de fila sobre `data_sources` en `'uploading'` > `15 min`, `SWEEP_LIMIT = 100`) | **Read Committed** (default PostgreSQL) | **Fuerte (Strong)** | **Síncrona / Estricta (Strict)** | RPC `cleanup_uploading_source(id)` ejecuta la limpieza ACID sin requerir `userId` de sesión; si falla un registro no corrompe el resto del barrido |
| **Gobernador autónomo y políticas de autoprotección** (`SystemHealthGovernor`, `Normal/Elevated/CriticalState`, `AlertDispatcher`) | **Sin bloqueo BD** (máquina de estados en proceso Node.js 22 y `cooldownMap` de `15 min`) | N/A (estado en memoria de proceso) | **Eventual (Eventual)** (ventanas de histéresis de `5 min` para recuperación `CRITICAL → NORMAL`) | **En Memoria (No Durability)** | Transición in-process con actuadores reversibles (`JobQueueService.pause/resume`, `setRuntimeEmergencyFreeze`, `setRuntimeProtectionPolicy`, `releaseEdgePipelines`) |
| **Override manual y trazabilidad de transiciones** (`POST /api/admin/watchdog/override` y eventos del gobernador) | Nivel de **fila** (`INSERT` *append-only* en `audit_logs`) | **Read Committed** (default PostgreSQL) | **Fuerte (Strong)** en `audit_logs` | **Síncrona / Estricta (Strict)** | Registro atómico e inmutable (`SYSTEM_GOVERNOR_TRANSITION`) en `audit_logs` ante cada transición autónoma u override manual protegido por `AdminAuthProxy` |
| **Freno financiero diario LLM (`LLM_BUDGET_GUARD`)** (`ReActInferenceTemplate.enforceSubsidizedLlmBudget`) | **Sin bloqueo BD** (operación atómica `incrementWindow` en Upstash Redis con `TTL 26 h`) | N/A (Upstash Redis) | **Fuerte (Strong)** en escritura atómica de cuota / **Eventual (Eventual)** en caché de lectura `5–10 min` del colector | **En Memoria (No Durability)** | Descuento atómico de 1 unidad por iteración ReAct en `guard:llm:daily_subsidized_calls:YYYY-MM-DD` (tope `1000`); corte degradado o `429 SUBSIDIZED_LLM_DAILY_LIMIT` al agotarse |

---

## 7. Persistencia, Infraestructura y Recursos

### 7.1. Tablas de Base de Datos y RPCs ([D_Entidad_Relacion](../D_entidad_Relacion/D_Entidad_Relacion.md), [DER_06_Finanzas_Admin_Tesoreria_Costos_Matviews](../D_entidad_Relacion/DER_06_Finanzas_Admin_Tesoreria_Costos_Matviews.md))

Todas las consultas periódicas del colector cumplen la regla estricta de **`0` `SELECT *`**, consolidadas en **1 sola RPC `get_queue_health_counts()`** cada `60s` (`SECURITY DEFINER`, `SET search_path = public, pg_temp`, ejecutable solo por `service_role`), manteniendo fallback automático a las 6 consultas `.select('id', { count: 'exact', head: true })` cuando `supabase.rpc` no está disponible (p. ej. mocks de tests unitarios):

| Tabla / RPC (`public.*`) | Operación | Cuándo / Frecuencia | Propósito en CU23 / CU24 |
| :--- | :--- | :--- | :--- |
| **`public.job_queue`** | Agregada vía `RPC get_queue_health_counts()` (fallback `HEAD`) + `AdaptivePollScheduler` (`1 s → 15 s` + `wake()`) + heartbeat `90s` (`+5 min` lock) + fencing `INSTANCE_ID` + `reconcile_expired_job_locks_atomic` | Cada `60s` (`CU23`) y al pausar worker (`CU24 CRITICAL`) | Detecta backlog (`pending > 20` dispara `ELEVATED`) y fallos (`failed`/`dead_letter`, con baseline silencioso en el 1er tick y alertas delta `incidentKey: 'job_queue_failed'`, `D12`). Al ejecutar `JobQueueService.pause()` en `CRITICAL`, los jobs nuevos y pendientes quedan persistidos de forma segura en PostgreSQL sin perderse. |
| **`public.rag_sync_outbox`** | Agregada vía `RPC get_queue_health_counts()` (fallback `HEAD`) + `AdaptivePollScheduler` (`3 s → 15 s` + `wake()`) + `claim_outbox_event_atomic` (marca *poison-pills* `attempts >= max_attempts` como `dead_letter` antes de pickear, preservando guarda `data_source_id='uploading'`) | Cada `60s` (`CU23`) | Mide `pending` y `dead_letter`. Si `dead_letter > 0`, dispara alerta inmediata vía `AlertDispatcher`. |
| **`public.financial_events_outbox`** | Agregada vía `RPC get_queue_health_counts()` (fallback `HEAD`) + `AdaptivePollScheduler` (`5 s → 30 s` + `wake()`) + `claim_outbox_event_atomic` (marca *poison-pills* `attempts >= max_attempts` como `dead_letter`) | Cada `60s` (`CU23`) | Mide `pending` y `dead_letter`. Si `dead_letter > 0`, dispara alerta operativa inmediata. |
| **`public.audit_logs`** | `INSERT` (*append-only*) | En cada transición de estado, override manual o alerta (`CU24`) | Registra trazabilidad inmutable con `action = 'SYSTEM_GOVERNOR_TRANSITION'`, estado anterior/nuevo, métrica disparadora y acciones autónomas ejecutadas. |
| **`public.community_rag_waitlist`** | `UPSERT` (indirecto desde flujo de usuario) | Cuando `CRITICAL` activa `runtimeEmergencyFreeze` (`CU24`) | Recibe los correos de usuarios que intentaron crear/ingestar un RAG gratuito y recibieron `503 COMMUNITY_CAPACITY_WAITLIST`. |
| **`public.rag_nodes`** | Lectura agregada vía RPC `get_community_tier_usage` | Durante `CommunityQuotaAndHardCapGuard.checkAdmission` | Evalúa el hard cap del 85% junto al flag dinámico `runtimeEmergencyFreeze`. |
| **`public.data_sources`** | `SELECT` + `RPC cleanup_uploading_source(id)` | Cada `10 min` (`OrphanUploadJanitor`) | Limpia de forma ACID fuentes atascadas en `'uploading'` por más de `15 min` (`SWEEP_LIMIT = 100`). |
| **RPC `public.purge_expired_operational_data(p_batch_size)`** *(Fase 2, `D16`)* | `DELETE` / truncado por lotes `ctid` (`SECURITY DEFINER`, `SET search_path = public, pg_temp`) | Inicio `3 min`, luego cada `6 h` (`StorageRetentionCron`, hasta `5 × 500`, pausa `200 ms`) | Purga/trunca tablas operativas efímeras (`job_queue`, `mcp_sessions`, `notifications`, `api_key_usage_logs`, `pending_knowledge_items`, `mcp_security_audit_log`, `mcp_usage_log`, `observation_records`) evitando rebasar 500 MB en Supabase; `observationCleaner` y `mcpLogCleaner` delegan aquí en modo live (eliminando `.delete().limit()` en prod). Jamás toca tablas financieras ni `audit_logs`. |

### 7.2. Relación con la Infraestructura ([D_Despliegue_Global](../D_Despliegue_Global.md))

| Plataforma / Servicio | Rol en CU23 (Monitoreo) | Rol en CU24 (Extensión Gestión de Recursos) |
| :--- | :--- | :--- |
| **Upstash Redis** (`[05_Upstash_Redis](../Recursos_hardware/05_Upstash_Redis.md)`, `lib/redisCache.js`) | - Audita conectividad (`_isRedisReady()`: `redis` vs `memory_fallback`).<br/>- `RedisCache` interpone **micro-caché L1 en RAM (`10s`, allowlist acotada a `1,000` entradas / `<= 256 KB`, kill-switch `REDIS_L1_TTL_MS=0`)** delante de Upstash en prefijos seguros (`catalog:`, `rag:route:`, `apikey:hash:`, `rag:qemb:`, `rag:qctx:`, `mcp:session:`, `docs:stats:`), nunca en contadores/guards.<br/>- `SystemMetricsCollector.getSubsidizedLlmUsage()` cachea en memoria `5–10 min` (o cambio de día UTC) las lecturas del contador diario `guard:llm:daily_subsidized_calls:YYYY-MM-DD` (TTL `26h`), mientras `consumeSubsidizedLlmCall()` sigue yendo atómicamente a Redis. | - Recibe los TTL extendidos de `RagQueryCacheService` (`120s → 1200s` en `ELEVATED`, `→ 3600s` en `CRITICAL`).<br/>- `RagTenantProtectionBoundary` (`ragTenantProtection.js`) corrige la unidad de TTL a **segundos** (`Math.ceil(windowMs / 1000)`), usa **`incrementDualWindow` Lua (`1 RTT`)** y reconoce `solertis_session` en `isAnonymous`; aplica endurecimiento por `(rag_id, IP)` (`20→10→6/min`) y `rag_id` (`120→60/min`).<br/>- `RateLimiterBoundary` opera con **prefijo único por ruta**, **ventana fija atómica** (`incrementWindowAtomic()`) y tope `MAX_MEMORY_ENTRIES = 10000`.<br/>- Dispara `429 SUBSIDIZED_LLM_DAILY_LIMIT` al superar `DAILY_SUBSIDIZED_LLM_MAX_CALLS = 1000`. |
| **Supabase** (`[06_Supabase_Cloud](../Recursos_hardware/06_Supabase_Cloud.md)`) | - Responde **1 RPC única `get_queue_health_counts()`** cada 60s consolidando los 6 conteos de `job_queue` y ambos outboxes.<br/>- `JobQueueService` y outboxes operan con `AdaptivePollScheduler` + `wake()`.<br/>- Valida JWT + `admin_roles` + MFA TOTP `aal2` para `/api/admin/watchdog*`. | - Actúa como **buffer durable** de `job_queue` mientras `JobQueueService` está pausado en `CRITICAL`.<br/>- Persiste la auditoría inmutable `SYSTEM_GOVERNOR_TRANSITION` en `audit_logs`.<br/>- Captura leads en `community_rag_waitlist` durante el freeze temporal sin perder usuarios. |
| **Render Backend & Neo4j** (`[03_Render_Backend_API_Workers](../Recursos_hardware/03_Render_Backend_API_Workers.md)`, `[04_Render_Neo4j_Community_Docker](../Recursos_hardware/04_Render_Neo4j_Community_Docker.md)`) | - Runtime Node.js 22 (`MALLOC_ARENA_MAX=2`, `EDGE_AI_ONNX_THREADS=1`, `CONTAINER_MEMORY_LIMIT_MB=512`, `NODE_OPTIONS=--max-old-space-size=320`, `EDGE_AI_PIPELINE_TTL_MS=120000`, `RUN_BACKGROUND_WORKERS=true` en `render.yaml`, `D11`) y Event Loop `p95`.<br/>- `pinoHttp` ignora `/health` y `/` en `autoLogging.ignore` para eliminar ruido de healthchecks (`D11`).<br/>- `solertis-neo4j-community` opera con techo explícito **`NEO4J_server_memory_heap_max__size=768m`**, `pagecache=450m`, `transaction_total_max=256m`, `transaction_max=64m` y `HEALTHCHECK` HTTP `:7474`.<br/>- Expone `GET /health` (`healthCheckPath: /health`) para `uptime-watchdog.yml` cada **60 min** (`0 * * * *` = `720–744 min/mes`, deuda **`DT20`**). | - **Previene `OOMKilled` (502)** fijando `Embedder` / `LLMHelper` al **único modelo Edge (`Xenova/multilingual-e5-small`, `384d`, `~90 MB`)** con cola serializada (`query > ingest > cron`), pausando `JobQueueService`, posponiendo crons (`AnalyticsAggregator`, `ContinuousLearningCron`, `StorageRetentionCron` vía `shouldDeferNonUrgentCrons()`, `D16`), liberando pipelines ONNX (`releaseEdgePipelines()`), limpiando `memoryRateLimits` e invocando `global.gc()`.<br/>- **Apagado ordenado (`gracefulShutdown`, `D11`):** en `SIGTERM`/`SIGINT`, detiene crons, cierra streams SSE (`ChatStreamSubject`/`SSEStreamStrategy`) y sesiones MCP locales (`mcpSessionContext`), y ejecuta `drain()` (`JobQueueService.drain(15000)`, `RagSyncOutboxWorker.drain(10000)`, `FinancialOutboxWorker.drain(10000)`) antes de cerrar Neo4j/ONNX/Redis.<br/>- Si el proceso Node muere, `uptime-watchdog.yml` detecta 2 fallos seguidos (retry 20s) y alerta a Telegram (`[09_Servicios_Externos_APIs](../Recursos_hardware/09_Servicios_Externos_APIs.md)`). |
| **Vercel** (`[02_Vercel_Edge_CDN](../Recursos_hardware/02_Vercel_Edge_CDN.md)`) | - Sirve `/admin` y consulta `GET /api/admin/watchdog` para métricas en vivo e historial de decisiones autónomas. | - Absorbe tráfico estático/SSR en Edge CDN.<br/>- Ante `503 COMMUNITY_CAPACITY_WAITLIST` (`CRITICAL`), abre modal de Waitlist solo en creación/ingesta manteniendo **100% de lecturas y chats activos**.<br/>- Ante `429 SUBSIDIZED_LLM_DAILY_LIMIT`, solicita BYOK al usuario. |
