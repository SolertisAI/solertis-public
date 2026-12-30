relacionado con
- [D_CU](../D_CU.md)
- [CU_Actor_03_Contribuidor_Evaluador](CU_Actor_03_Contribuidor_Evaluador.md)
- [CU06_Gestionar_Aprendizaje_Continuo](CU06_Gestionar_Aprendizaje_Continuo.md)
- [DER_04_Aprendizaje_Continuo_Utility_Ledger](../D_entidad_Relacion/DER_04_Aprendizaje_Continuo_Utility_Ledger.md)
- [D_Entidad_Relacion](../D_entidad_Relacion/D_Entidad_Relacion.md)
- [Deudas_Tecnicas](../Deudas_Tecnicas.md)

# Arquitectura y Diseño CU16: Feedback Explícito en Chat y Reporte de Documentación

En este documento se presenta la arquitectura vigente implementada para el **Caso de Uso 16**, aplicando el patrón GRASP de **Fabricación Pura**, la arquitectura **BCE (Boundary-Control-Entity)** y los **Patrones de Diseño GoF (Gamma et al.)**:
- **`<<boundary>>`**: Interfaz de usuario de chat y documentación (`FeedbackAndDocsUI`), base de datos relacional (`Database`) y caché distribuida (`RedisCache`).
- **`<<control>>`**: Controlador de caso de uso de fabricación pura (`control_GestionarFeedbackYDocs`) que actúa como **Facade**, middleware de autenticación pura JWT (`AuthMiddleware`), cadena de guardas anti-spam y visibilidad (`RagVisibilityGuard`, `FeedbackDeduplicationGuard`), estrategias de canal (`RagUtilityFeedbackStrategy`, `DocsFeedbackStrategy`), puente observador hacia aprendizaje continuo (`UtilityEvidenceBridge`) y servicio compartido de CU06 (`UtilityLedgerService`).
- **`<<interface>>`**: Abstracciones polimórficas para validación en cadena (`IFeedbackGuard`), procesamiento por canal (`IFeedbackChannelStrategy`) y notificación de evidencia (`IFeedbackObserver`).
- **`<<entity>>`**: Entidades del dominio (`User`, `RagNode`, `UtilitySignal`, `UtilityLedgerEntry`, `DocFeedback`).

---

## 1. Ficha Funcional

| Campo | Especificación |
| :--- | :--- |
| **Identificador** | `CU16` |
| **Nombre** | Gestionar Feedback Explícito en Chat y Reporte de Documentación |
| **Objetivo** | Capturar feedback explícito de utilidad sobre respuestas de nodos RAG (chat capa 4 y autoreporte capa 3, señal `S5` con peso `0.85` hacia el libro mayor de CU06) y feedback de utilidad en páginas de documentación (`docs_feedback`), garantizando control de acceso al RAG, deduplicación anti-spam y agregación SQL sin truncamiento. |
| **Actores Iniciadores** | - **Usuario Autenticado** (`JWT` vía `AuthMiddleware.requireAuth` / `authorize()` para feedback RAG `/api/rags/:id/feedback`, `/api/rags/:id/report` y envío de feedback de documentación `POST /api/docs/feedback` — modo anónimo es estrictamente solo lectura).<br>- **Visitante / Usuario** (consulta pública de estadísticas de documentación `GET /api/docs/feedback/stats`, protegida por `publicReadRateLimiter`). |
| **Actores Secundarios** | - **Módulo de Aprendizaje Continuo (CU06)** (`UtilityLedgerService` vía `UtilityEvidenceBridge`).<br>- **Upstash Redis** (rate limiting atómico Lua, claves de deduplicación y caché de estadísticas de documentación).<br>- **Supabase PostgreSQL** (`utility_signals`, `utility_ledger_entries`, `docs_feedback`, `rag_nodes`). |
| **Precondiciones** | 1. Para feedback RAG y envío en docs, el usuario debe presentar Bearer JWT válido.<br>2. Para feedback sobre un nodo RAG, el nodo debe existir y ser público (`visibility = 'public'`) o pertenecer al solicitante (`creator_id === userId`).<br>3. No debe existir un feedback previo del mismo usuario para el mismo `(ragId, itemId, signalKey)` ni superar la cuota del rate limiter (`30 req/min`). |

### Flujo Principal
1. **Feedback explícito / autoreporte RAG (`POST /api/rags/:id/feedback` o `/report`)**: `AuthMiddleware.requireAuth` y `feedbackRateLimiter` (`30 req/min`) validan identidad y cuota. `RagVisibilityGuard` verifica acceso al `RagNode` (`public || owner`) y `FeedbackDeduplicationGuard` valida unicidad en `RedisCache` y en `utility_signals` (índice único parcial `uq_utility_signals_user_feedback`).
2. **Registro de señal S5 y puente a CU06**: `RagUtilityFeedbackStrategy` persiste `UtilitySignal` (`source: 'user_declared'`, `weight: 0.85`) y `UtilityEvidenceBridge` notifica a `UtilityLedgerService.accumulateEvidence()` (CU06), que actualiza `utility_ledger_entries` vía RPC `accumulate_ledger_evidence`.
3. **Reporte de documentación (`POST /api/docs/feedback`)**: `FeedbackDeduplicationGuard` verifica la ventana anti-spam en `RedisCache` (`3600 s`), `DocsFeedbackStrategy` inserta en `docs_feedback`, invalida la clave `docs:stats:<pagePath>` y retorna las métricas recalculadas por la RPC `get_docs_feedback_stats`.
4. **Consulta de estadísticas de documentación (`GET /api/docs/feedback/stats`)**: `control_GestionarFeedbackYDocs` intenta leer de `RedisCache`; en *cache miss*, invoca `rpcGetDocsFeedbackStats(pagePath)` (`COUNT(*) FILTER` en SQL) y cachea el resultado por `300 s`.

### Flujos Alternativos y Errores

| Código HTTP | Condición | Comportamiento |
| :--- | :--- | :--- |
| **`401 Unauthorized`** | Token JWT ausente o inválido en rutas protegidas. | `AuthMiddleware.requireAuth` rechaza la petición. |
| **`403 Forbidden`** | Nodo RAG inexistente o privado ajeno (`visibility != 'public'` y `creator_id != userId`). | `RagVisibilityGuard` bloquea la inyección de señales en nodos privados. |
| **`409 Conflict`** | El usuario ya registró feedback para ese `(ragId, itemId, signalKey)` (`23505` o hit en Redis). | `FeedbackDeduplicationGuard` / `SignalRepository` protege la unicidad (M2). |
| **`413 Payload Too Large`** | Payload JSON supera el límite global `1 MB` en `/api/rags/:id/feedback`, `/report` o `/api/docs/feedback` (`D11`). | Express rechaza antes del controlador; el tier de `5 MB` queda reservado a `POST /api/rags/:id/notebooks` (ver [CU13_Comunidad_RAG_Fork_Estrella_Discusiones](CU13_Comunidad_RAG_Fork_Estrella_Discusiones.md)) y rutas de creación/ingesta RAG. |
| **`429 Too Many Requests`** | Supera `feedbackRateLimiter` (`30/min`) o ventana de deduplicación en `docs_feedback` (`3600 s`). | El limitador / guarda rechaza con cabecera `X-RateLimit-*`. |

### Postcondiciones y Reglas de Negocio
- **Modo Anónimo (solo lectura estricta):** `POST /api/docs/feedback` exige sesión autenticada (`authorize()`, devuelve `401 Unauthorized` en modo anónimo), mientras que `GET /api/docs/feedback/stats` es de lectura pública acotada por `publicReadRateLimiter`.
- **Protección anti-fabricación de evidencia (`S5`, peso `0.85`)**: Un usuario solo puede emitir un voto por `(ragId, itemId, signalKey)` sobre nodos públicos o propios.
- **Desacoplamiento con CU06**: `control_GestionarFeedbackYDocs` no importa repositorios de CU06; delega vía `UtilityEvidenceBridge` (`Observer`) en `UtilityLedgerService`.
- **Agregación SQL en Docs**: Las métricas de documentación se calculan en PostgreSQL vía RPC para evitar el truncamiento silencioso de 1,000 filas de PostgREST.
- **Tiering HTTP (`D11`), Tráfico Cero en `/docs` (`D14`) y Error Boundaries / `statusCode` (`D15`, Fase 2, 2026-12-30)**:
  - **Tiering `express.json` (`D11`):** los endpoints de feedback/documentación de CU16 operan bajo el límite global endurecido `express.json({ limit: "1mb" })` (HTTP `413`), mientras que el soporte de payloads JSON hasta `5mb` se reserva explícitamente en `backend/index.js` a `POST /api/rags/:id/notebooks` (documentado en [CU13_Comunidad_RAG_Fork_Estrella_Discusiones](CU13_Comunidad_RAG_Fork_Estrella_Discusiones.md)) y las rutas de creación/ingesta (`CU01`/`CU02`).
  - **Tráfico cero anónimo en el portal `/docs` (`D14`):** `AuthContext` no invoca `DELETE /api/auth/session` durante `INITIAL_SESSION` sin sesión y `Providers.tsx` no ejecuta `loadRegistry()` al montar, eliminando llamadas innecesarias en visitas anónimas a `/docs`.
  - **Error Boundaries y `ApiRequestError.statusCode` (`D15`):** el portal queda protegido por `app/error.tsx`, `app/global-error.tsx` (auto-reload único anti-bucle en `sessionStorage` ante `ChunkLoadError`) y `app/not-found.tsx`, y los clientes HTTP tipados propagan `ApiRequestError.statusCode` para evitar reintentos inútiles ante errores `4xx`.

---

## 2. Contrato de Interfaz (API / Trigger)

Todas las rutas de `utility.routes.js` (`utilityRoutes`) están montadas bajo el prefijo **`/api/rags/:id/...`**:

| Endpoint | Auth / Rate Limit | Entrada Clave | Respuestas HTTP Esperadas |
| :--- | :--- | :--- | :--- |
| `POST /api/rags/:id/feedback` | `authorize()` + `feedbackRateLimiter` (`30/min`) | `params.id`, `body: { messageId, helpful }` | `200 OK { message, signalId }`, `401`, `403`, `409`, `429` |
| `POST /api/rags/:id/report` | `authorize()` + `feedbackRateLimiter` (`30/min`) | `params.id`, `body: { itemId, polarity }` | `200 OK { message, signalId }`, `401`, `403`, `409`, `429` |
| `GET /api/rags/:id/utility-ledger` · `POST /api/rags/:id/utility-decisions/:decisionId/undo` *(rutas `utilityRoutes`)* | `authorize()` + ownership/visibilidad (`utilityRoutes` bajo `/api/rags/:id/...`) | `params.id`, `params.decisionId` | `200 OK`, `401`, `403`, `404` |
| `POST /api/docs/feedback` | `authorize()` *(exige sesión — modo anónimo solo lectura)* | `body: { pagePath, rating }` | `200 OK { submitted: true, stats }`, `401`, `429` |
| `GET /api/docs/feedback/stats` | Pública + `publicReadRateLimiter` | `query: { pagePath }` (opcional) | `200 OK { total, positive, negative }`, `429` |

---

## 3. Arquitectura y Patrones GoF

### 3.1 Diagnóstico: Problemas de Mantenibilidad, Performance y Seguridad

Al auditar el código real en `prototipo/backend/` y el esquema LIVE de Supabase (`Deudas_Tecnicas.md`, `D_Entidad_Relacion.md`), se identificaron las siguientes brechas críticas en CU16:

#### 3.1.1 Drift de Base de Datos (DT7) y Contrato Inconsistente en Docs
- **`docs_feedback` ausente en producción (DT7):** La tabla `public.docs_feedback` fue definida en `prototipo/supabase/migrations/add_docs_feedback.sql:2-24`, pero **no existe en el esquema LIVE de Supabase** (`Deudas_Tecnicas.md:82`). Además, la migración contiene un defecto en `L24` (`GRANT USAGE ON SEQUENCE public.docs_feedback_id_seq`), ya que `id` es `UUID DEFAULT gen_random_uuid()` y dicha secuencia no existe.
- **Políticas RLS excesivamente permisivas:** `add_docs_feedback.sql:15-23` otorga `SELECT` e `INSERT` directos a `anon, authenticated` con `USING (true)` / `WITH CHECK (true)`, contradiciendo el principio de endurecimiento RLS de `[D_Entidad_Relacion](../D_entidad_Relacion/D_Entidad_Relacion.md)`.
- **Autenticación y rate-limiting en Docs:** En `prototipo/backend/routes/docs.routes.js`, `POST /api/docs/feedback` exige sesión autenticada (`authorize()`, acorde a la política de modo anónimo estrictamente solo lectura) y `GET /api/docs/feedback/stats` aplica `publicReadRateLimiter` junto con caché de estadísticas en `RedisCache`.

#### 3.1.2 Performance y Truncamiento Silencioso (1,000 Filas PostgREST)
- **Descarga completa de tabla a Node.js:** En `prototipo/backend/repositories/DocFeedbackRepository.js:21-48`, tanto `getStats(pagePath)` (`L21-31`) como `getAllStats()` (`L33-48`) ejecutan `.select('rating')` / `.select('page_path, rating')` sin agregación SQL ni paginación, contando las filas en memoria de JavaScript. PostgREST impone un **límite por defecto de 1,000 filas**, por lo que al superar ese volumen las métricas quedan silenciosamente truncadas e inexactas.
- **Amplificación de lectura en escritura:** `prototipo/backend/services/DocFeedbackService.js:7-11` ejecuta `getStats(pagePath)` inmediatamente después de cada `submit()`, repitiendo el escaneo completo en cada voto.
- **Riesgo análogo en señales:** `prototipo/backend/repositories/SignalRepository.js:93-157` (`aggregateByItem`) también proyecta filas de `utility_signals` a memoria JS para agregarlas, lo que se agrava si el feedback explícito permite inserciones repetidas sin control.

#### 3.1.3 Seguridad: Spam de Evidencia (`weight: 0.85`) y Falta de Control de Acceso al RAG
- **Sin validación de acceso ni existencia del RAG:** En `prototipo/backend/routes/utility.routes.js:28, 53-54`, las rutas `POST /api/rags/:id/feedback` y `POST /api/rags/:id/report` solo aplican `authorize()` (JWT) y `feedbackRateLimiter` (`30 req/min`), pero **no verifican que el `ragId` exista ni que el usuario tenga derecho a interactuar con él** (`visibility === 'public' || creator_id === userId`). Un usuario autenticado puede inyectar señales en un RAG privado ajeno.
- **Spam repetido sobre el mismo `itemId`:** En `prototipo/backend/controllers/FeedbackController.js:17, 20-85`, `_recordSignal()` registra cada petición como señal `S5` (`source: 'user_declared'`, `observation_id: null`) con peso alto `FEEDBACK_WEIGHT = 0.85` sin verificar si ese mismo `(userId, ragId, itemId)` ya emitió feedback. Un atacante puede enviar 30 votos por minuto sobre el mismo chunk para manipular `pos_weighted` o `neg_weighted` en `utility_ledger_entries`.

#### 3.1.4 Mantenibilidad y Acoplamiento Directo con CU06
- **Violación de fronteras entre capas y casos de uso:** `prototipo/backend/controllers/FeedbackController.js:14-15, 33-41` importa e invoca directamente `SignalRepository.createBatch()` y `UtilityLedgerRepository.accumulateEvidence()` (repositorios internos de **CU06**), sin una capa de servicio ni contrato de dominio con `UtilityLedgerService`.
- **Dos operaciones de persistencia sin coordinación transaccional:** `FeedbackController.js:33-41` inserta la señal en `utility_signals` y luego invoca la RPC `accumulate_ledger_evidence` en llamadas separadas; si la segunda falla o se reintenta, se acumula deriva entre las señales y el libro mayor.

---

### 3.2 Alcance de la Refactorización (AS-IS vs. TO-BE)

| Dimensión | Estado Actual (AS-IS) | Arquitectura Objetivo (TO-BE) |
| :--- | :--- | :--- |
| **Autenticación y Navegabilidad** | `docs.routes.js:9` y `utility.routes.js:53-54` usan `authorize()` (JWT puro, ya desacoplado de roles UI según `[D_CU](../D_CU.md)`), pero sin verificación de visibilidad del RAG en feedback. | `AuthMiddleware.requireAuth(req)` (JWT puro) + cadena `IFeedbackGuard` con `RagVisibilityGuard` que exige `visibility === 'public' \|\| creator_id === userId` para feedback sobre nodos RAG. |
| **Protección Anti-Spam y Deduplicación** | Solo `feedbackRateLimiter` (`30 req/min` en `utility.routes.js:28`). `FeedbackController.js:20-85` permite votos infinitos del mismo usuario sobre el mismo `itemId` con peso `0.85`. | `feedbackRateLimiter` (`middleware/rateLimiter.js` con prefijo único `'feedback'` y ventana fija atómica) + `FeedbackDeduplicationGuard` que valida clave idempotente `(userId, ragId, itemId, signalKey)` en `RedisCache` (TTL) y respaldada en PostgreSQL por índice único parcial `uq_utility_signals_user_feedback`; `SignalRepository.createBatch` preserva estrictamente el código `23505` para señales `user_declared` / `observation_id IS NULL`, protegiendo el `409 Conflict` (M2). |
| **Acoplamiento con CU06** | `FeedbackController.js:14-15` acoplado directamente a `SignalRepository` y `UtilityLedgerRepository`. | Desacoplado vía **Observer** (`IFeedbackObserver` / `UtilityEvidenceBridge`), que delega la acumulación al contrato canónico `UtilityLedgerService.accumulateEvidence(ragId, itemType, itemId, signalKey, weight)` de `[CU06_Gestionar_Aprendizaje_Continuo](CU06_Gestionar_Aprendizaje_Continuo.md)`. |
| **Canales de Feedback** | Dos controladores aislados (`FeedbackController.js` y `DocController.js`) con flujos procedimentales desconectados. | Orquestación unificada en la fachada `control_GestionarFeedbackYDocs` + **Strategy** (`IFeedbackChannelStrategy`: `RagUtilityFeedbackStrategy` y `DocsFeedbackStrategy`). |
| **Persistencia y Agregación Docs** | `docs_feedback` ausente en prod (DT7) y `DocFeedbackRepository.js:21-48` descarga todas las filas a JS (truncamiento a 1,000 filas). | Reconciliación de `docs_feedback` en BD (`phase1d_community_drift.sql`), agregación en SQL vía RPC `get_docs_feedback_stats(p_page_path)` (`COUNT(*) FILTER`) y caché de lectura/invalidación en `RedisCache`. |

---

### 3.3 Patrones de Diseño GoF (Gamma) Aplicados

| Patrón GoF | Categoría | Responsabilidad arquitectónica que resuelve | Aplicación en la arquitectura actual |
| :--- | :--- | :--- | :--- |
| **Facade** | Estructural | Los flujos de feedback explícito (`POST /api/rags/:id/feedback`), autoreporte (`POST /api/rags/:id/report`), feedback de documentación (`POST /api/docs/feedback`) y consulta de métricas (`GET /api/docs/feedback/stats`) están dispersos en controladores sin coordinación de guardas, caché ni eventos. | **`control_GestionarFeedbackYDocs`** actúa como **Fachada** y clase de fabricación pura que expone operaciones de alto nivel (`registrarFeedbackRag`, `registrarFeedbackDocs`, `obtenerEstadisticasDocs`), coordina la cadena de guardas, despacha la estrategia del canal y notifica a los observadores. |
| **Chain of Responsibility** | Comportamiento | `FeedbackController.js:20-85` no verifica visibilidad/propiedad del RAG ni deduplicación por `(userId, ragId, itemId)`, permitiendo inyección en RAGs privados y spam repetido de señales con peso `0.85`. | **`IFeedbackGuard`** (`setNext()`, `validate(context)`) implementado por **`RagVisibilityGuard`** (valida existencia y acceso `public \|\| owner` del `RagNode`) encadenado con **`FeedbackDeduplicationGuard`** (valida anti-spam en `RedisCache` + `Database`). |
| **Strategy** | Comportamiento | El procesamiento de feedback de utilidad RAG (señal `S5`, peso `0.85`, puente a CU06) y el de documentación (`docs_feedback`, agregación SQL, invalidación de caché) requieren reglas de persistencia y respuesta distintas. | **`IFeedbackChannelStrategy`** (`process(payload, context)`) con estrategias concretas **`RagUtilityFeedbackStrategy`** (chat capa 4 y autoreporte capa 3) y **`DocsFeedbackStrategy`** (reporte de documentación e invalidación de caché). |
| **Observer** | Comportamiento | `FeedbackController.js:14-15, 33-41` acopla directamente la capa HTTP a `SignalRepository` y `UtilityLedgerRepository` de CU06, dificultando pruebas aisladas y evolución del motor de aprendizaje continuo. | **`IFeedbackObserver`** (`onUtilityFeedbackAccepted(signal)`) implementado por **`UtilityEvidenceBridge`**. Al persistirse una `UtilitySignal` válida, la fachada notifica al puente, que invoca el servicio canónico **`UtilityLedgerService.accumulateEvidence(...)`** de `[CU06_Gestionar_Aprendizaje_Continuo](CU06_Gestionar_Aprendizaje_Continuo.md)`. |

---

## 4. Diagrama de Clases

El diagrama mantiene correspondencia estricta 1 a 1 con todos los métodos y entidades utilizados en el diagrama de secuencia, aplicando **Facade**, **Chain of Responsibility**, **Strategy** y **Observer** bajo `control_GestionarFeedbackYDocs`.

```mermaid
classDiagram
    class FeedbackAndDocsUI {
        <<boundary>>
        +enviarFeedbackChat(ragId, messageId, helpful)
        +enviarAutoreporte(ragId, itemId, polarity)
        +enviarFeedbackDocs(pagePath, rating)
        +consultarStatsDocs(pagePath)
        +mostrarConfirmacion(respuesta)
        +mostrarError(codigo, mensaje)
    }

    class Database {
        <<boundary>>
        +getRagNodeVisibility(ragId)
        +existsUserFeedbackSignal(userId, ragId, itemId, signalKey)
        +insertUtilitySignal(signalData)
        +rpcAccumulateLedgerEvidence(ragId, itemType, itemId, polarity, weight, userId)
        +insertDocFeedback(pagePath, userId, rating)
        +rpcGetDocsFeedbackStats(pagePath)
    }

    class RedisCache {
        <<boundary>>
        +checkAndSetDedupKey(dedupKey, ttlSeconds)
        +get(cacheKey)
        +setEx(cacheKey, ttlSeconds, payload)
        +del(cacheKey)
    }

    class AuthMiddleware {
        <<control>>
        +requireAuth(req)
    }

    %% Patrón Facade + Fabricación Pura
    class control_GestionarFeedbackYDocs {
        <<control>>
        -String currentUserId
        -String currentRagId
        -String activeChannel
        -Object cachedStats
        -IFeedbackGuard guardChain
        -Map~String,IFeedbackChannelStrategy~ channelStrategies
        -List~IFeedbackObserver~ observers
        +registrarFeedbackRag(ragId, userId, payload)
        +registrarFeedbackDocs(pagePath, userId, rating)
        +obtenerEstadisticasDocs(pagePath)
        +notificarObservadores(signal)
    }

    %% Patrón Chain of Responsibility: Visibilidad + Anti-Spam
    class IFeedbackGuard {
        <<interface>>
        +setNext(guard)
        +validate(context)
    }

    class RagVisibilityGuard {
        <<control>>
        -IFeedbackGuard nextGuard
        +setNext(guard)
        +validate(context)
    }

    class FeedbackDeduplicationGuard {
        <<control>>
        -IFeedbackGuard nextGuard
        +setNext(guard)
        +validate(context)
    }

    %% Patrón Strategy: Canales de Feedback
    class IFeedbackChannelStrategy {
        <<interface>>
        +process(payload, context)
    }

    class RagUtilityFeedbackStrategy {
        <<control>>
        +process(payload, context)
    }

    class DocsFeedbackStrategy {
        <<control>>
        +process(payload, context)
    }

    %% Patrón Observer: Puente desacoplado hacia CU06
    class IFeedbackObserver {
        <<interface>>
        +onUtilityFeedbackAccepted(signal)
    }

    class UtilityEvidenceBridge {
        <<control>>
        +onUtilityFeedbackAccepted(signal)
    }

    %% Servicio compartido de CU06
    class UtilityLedgerService {
        <<control>>
        +accumulateEvidence(ragId, itemType, itemId, signalKey, weight)
    }

    %% Entidades del Dominio
    class User {
        <<entity>>
        +UUID id
        +String username
        +String email
        +String preferred_role
        +new(data)
        +findById(userId)
    }

    class RagNode {
        <<entity>>
        +String id
        +UUID creator_id
        +String title
        +String visibility
        +String status
        +new(data)
        +getVisibility(ragId)
    }

    class UtilitySignal {
        <<entity>>
        +UUID id
        +UUID observation_id
        +String rag_id
        +UUID user_id
        +String item_id
        +String item_type
        +String signal_key
        +String polarity
        +Numeric weight
        +String source
        +DateTime created_at
        +new(data)
        +existsUserFeedbackSignal(userId, ragId, itemId, signalKey)
        +create(signalData)
    }

    class UtilityLedgerEntry {
        <<entity>>
        +UUID id
        +String rag_id
        +String item_id
        +String item_type
        +Numeric pos_weighted
        +Numeric neg_weighted
        +Integer pos_users
        +Integer neg_users
        +String ux_state
        +String benchmark_state
        +Numeric utility_score
        +Integer state_version
        +new(data)
        +accumulateEvidence(ragId, itemType, itemId, polarity, weight, userId)
    }

    class DocFeedback {
        <<entity>>
        +UUID id
        +String page_path
        +UUID user_id
        +Boolean rating
        +DateTime created_at
        +new(data)
        +create(pagePath, userId, rating)
        +getStats(pagePath)
    }

    %% Relaciones de entrada y fachada
    FeedbackAndDocsUI ..> AuthMiddleware : envia_peticion_con_jwt
    FeedbackAndDocsUI ..> control_GestionarFeedbackYDocs : consulta_stats_publicas
    AuthMiddleware ..> User : resuelve_identidad_jwt
    AuthMiddleware ..> control_GestionarFeedbackYDocs : delega_operacion

    %% Relaciones Chain of Responsibility
    control_GestionarFeedbackYDocs o-- IFeedbackGuard : ejecuta_cadena_guardas
    IFeedbackGuard <|.. RagVisibilityGuard
    IFeedbackGuard <|.. FeedbackDeduplicationGuard
    RagVisibilityGuard ..> RagNode : verifica_acceso
    FeedbackDeduplicationGuard ..> RedisCache : verifica_ventana_dedup
    FeedbackDeduplicationGuard ..> UtilitySignal : verifica_duplicado_persistente

    %% Relaciones Strategy
    control_GestionarFeedbackYDocs o-- IFeedbackChannelStrategy : selecciona_estrategia_canal
    IFeedbackChannelStrategy <|.. RagUtilityFeedbackStrategy
    IFeedbackChannelStrategy <|.. DocsFeedbackStrategy
    RagUtilityFeedbackStrategy ..> UtilitySignal : persiste_senal_s5
    DocsFeedbackStrategy ..> RedisCache : invalida_cache_stats
    DocsFeedbackStrategy ..> DocFeedback : persiste_y_consulta_stats
    control_GestionarFeedbackYDocs ..> RedisCache : lee_y_cachea_stats
    control_GestionarFeedbackYDocs ..> DocFeedback : consulta_stats

    %% Relaciones Observer y Puente con CU06
    control_GestionarFeedbackYDocs o-- IFeedbackObserver : notifica_evidencia
    IFeedbackObserver <|.. UtilityEvidenceBridge
    UtilityEvidenceBridge ..> UtilityLedgerService : delega_acumulacion_cu06
    UtilityLedgerService ..> UtilityLedgerEntry : actualiza_libro_mayor

    %% Relaciones Entidades -> Database
    User ..> Database : consulta_identidad
    RagNode ..> Database : consulta_visibilidad_rag
    UtilitySignal ..> Database : verifica_e_inserta_senal_s5
    UtilityLedgerEntry ..> Database : ejecuta_rpc_acumulacion
    DocFeedback ..> Database : persiste_y_agrega_sql

    %% Relaciones estructurales entre entidades
    User "1" -- "*" RagNode : crea
    User "1" -- "*" UtilitySignal : declara
    User "1" -- "*" DocFeedback : reporta
    RagNode "1" -- "*" UtilitySignal : recibe_senales
    RagNode "1" -- "*" UtilityLedgerEntry : mantiene_ledger
    UtilitySignal "*" -- "1" UtilityLedgerEntry : alimenta
```

---

## 5. Diagrama de Secuencia

El diagrama de secuencia detalla ambos flujos de CU16 con sus datos explícitos de entrada y salida:
1. **Feedback explícito en chat / autoreporte (`POST /api/rags/:id/feedback` o `/report`)**: autenticación JWT, cadena de guardas (`RagVisibilityGuard` → `FeedbackDeduplicationGuard`), persistencia de `UtilitySignal` vía `RagUtilityFeedbackStrategy` y notificación desacoplada a `UtilityLedgerService` (CU06) vía `UtilityEvidenceBridge`.
2. **Reporte y estadísticas de documentación (`POST /api/docs/feedback` y `GET /api/docs/feedback/stats`)**: deduplicación anti-spam, inserción en `docs_feedback`, invalidación de `RedisCache` y agregación en SQL mediante RPC sin truncamiento de 1,000 filas.

```mermaid
sequenceDiagram
    autonumber
    actor Usuario as Usuario Autenticado / Visitante
    participant UI as "«boundary»<br/>FeedbackAndDocsUI"
    participant Auth as "«control»<br/>AuthMiddleware"
    participant Ctrl as "«control»<br/>control_GestionarFeedbackYDocs"
    participant VisGuard as "«control»<br/>RagVisibilityGuard"
    participant DedupGuard as "«control»<br/>FeedbackDeduplicationGuard"
    participant RagStrat as "«control»<br/>RagUtilityFeedbackStrategy"
    participant DocsStrat as "«control»<br/>DocsFeedbackStrategy"
    participant Bridge as "«control»<br/>UtilityEvidenceBridge"
    participant LedgerSvc as "«control»<br/>UtilityLedgerService"
    participant Redis as "«boundary»<br/>RedisCache"
    participant RagEnt as "«entity»<br/>RagNode"
    participant SigEnt as "«entity»<br/>UtilitySignal"
    participant LedEnt as "«entity»<br/>UtilityLedgerEntry"
    participant DocEnt as "«entity»<br/>DocFeedback"
    participant DB as "«boundary»<br/>Database"

    %% Flujo 1: Feedback explícito en Chat / Autoreporte (RAG -> CU06)
    rect rgb(240, 248, 255)
        Note over Usuario,DB: Flujo 1 — Feedback Explícito (POST /api/rags/:id/feedback) y Autoreporte (POST /api/rags/:id/report) -> CU06
        alt Feedback explícito en Chat (POST /api/rags/:id/feedback)
            Usuario->>UI: enviarFeedbackChat(ragId, messageId, helpful)
            UI->>Auth: POST /api/rags/:id/feedback { messageId, helpful } + Bearer JWT
        else Autoreporte capa 3 (POST /api/rags/:id/report)
            Usuario->>UI: enviarAutoreporte(ragId, itemId, polarity)
            UI->>Auth: POST /api/rags/:id/report { itemId, polarity } + Bearer JWT
        end
        %% [OPT-FASE0-INGRESS]
        Note over Auth,Ctrl: Fase 0 — ipPreLimiter() (300 req/min por IP, memoria local) corre antes de requireAuth(), despues feedbackRateLimiter (prefix "feedback", 30/min) o actionRateLimiter (prefix "action", 20/min) verifican cuota con Lua atomico (1 RTT Redis)
        Auth->>Auth: requireAuth(req)
        Auth->>Ctrl: registrarFeedbackRag(ragId, userId, { itemId, polarity, itemType: "chunk", signalKey: "S5", weight: 0.85 })

        Ctrl->>VisGuard: validate({ ragId, userId, itemId, signalKey })
        VisGuard->>RagEnt: getVisibility(ragId)
        RagEnt->>DB: getRagNodeVisibility(ragId)
        DB-->>RagEnt: ragNode { id, creator_id, visibility, status }
        RagEnt->>RagEnt: new(ragNode)
        RagEnt-->>VisGuard: ragNode

        alt RAG inexistente o privado ajeno (visibility != "public" y creator_id != userId)
            VisGuard-->>Ctrl: ValidationError(403, "Acceso denegado al nodo RAG")
            Ctrl-->>UI: mostrarError(403, "Acceso denegado al nodo RAG")
        else Acceso autorizado al RAG
            VisGuard->>DedupGuard: validate({ ragId, userId, itemId, signalKey })
            DedupGuard->>Redis: checkAndSetDedupKey("fb:" + ragId + ":" + userId + ":" + itemId + ":S5", 86400)
            Redis-->>DedupGuard: isNewKey (boolean)
            DedupGuard->>SigEnt: existsUserFeedbackSignal(userId, ragId, itemId, "S5")
            SigEnt->>DB: existsUserFeedbackSignal(userId, ragId, itemId, "S5")
            DB-->>SigEnt: alreadyExists (boolean)
            SigEnt-->>DedupGuard: alreadyExists (boolean)

            alt Feedback duplicado (isNewKey == false o alreadyExists == true)
                DedupGuard-->>Ctrl: ValidationError(409, "Feedback ya registrado para este ítem")
                Ctrl-->>UI: mostrarError(409, "Feedback ya registrado para este ítem")
            else Feedback único y válido
                DedupGuard-->>Ctrl: guardResult { allowed: true }
                Ctrl->>RagStrat: process(payload, { ragId, userId })
                RagStrat->>SigEnt: create({ rag_id, user_id, item_id, item_type: "chunk", signal_key: "S5", polarity, weight: 0.85, source: "user_declared" })
                SigEnt->>SigEnt: new(signalData)
                SigEnt->>DB: insertUtilitySignal(signalData)
                DB-->>SigEnt: createdSignal { id, rag_id, item_id, polarity, weight }
                SigEnt-->>RagStrat: createdSignal
                RagStrat-->>Ctrl: createdSignal

                Ctrl->>Ctrl: notificarObservadores(createdSignal)
                Ctrl->>Bridge: onUtilityFeedbackAccepted(createdSignal)
                Bridge->>LedgerSvc: accumulateEvidence(ragId, "chunk", itemId, "S5", 0.85)
                LedgerSvc->>LedEnt: accumulateEvidence(ragId, "chunk", itemId, polarity, 0.85, userId)
                LedEnt->>DB: rpcAccumulateLedgerEvidence(ragId, "chunk", itemId, polarity, 0.85, userId)
                DB-->>LedEnt: ledgerRow { pos_weighted, neg_weighted, state_version }
                LedEnt->>LedEnt: new(ledgerRow)
                LedEnt-->>LedgerSvc: ledgerUpdated { ok: true }
                LedgerSvc-->>Bridge: ledgerUpdated
                Bridge-->>Ctrl: ack

                Ctrl-->>UI: mostrarConfirmacion({ status: 200, message: "Feedback registrado", signalId: createdSignal.id })
            end
        end
    end

    %% Flujo 2: Reporte y Estadísticas de Documentación (Strategy + Agregación SQL + Caché)
    rect rgb(245, 255, 245)
        Note over Usuario,DB: Flujo 2 — Reporte de Documentación y Consulta de Stats por Agregación SQL
        Usuario->>UI: enviarFeedbackDocs(pagePath, rating)
        UI->>Auth: POST /api/docs/feedback { pagePath, rating } + Bearer JWT
        Auth->>Auth: requireAuth(req)
        Auth->>Ctrl: registrarFeedbackDocs(pagePath, userId, rating)

        Ctrl->>DedupGuard: validate({ channel: "docs", pagePath, userId })
        DedupGuard->>Redis: checkAndSetDedupKey("docfb:" + userId + ":" + pagePath, 3600)
        Redis-->>DedupGuard: isNewKey (boolean)

        alt Voto duplicado en ventana anti-spam
            DedupGuard-->>Ctrl: ValidationError(429, "Ya enviaste feedback reciente para esta página")
            Ctrl-->>UI: mostrarError(429, "Ya enviaste feedback reciente para esta página")
        else Voto aceptado
            DedupGuard-->>Ctrl: guardResult { allowed: true }
            Ctrl->>DocsStrat: process({ pagePath, rating }, { userId })
            DocsStrat->>DocEnt: create(pagePath, userId, rating)
            DocEnt->>DocEnt: new({ page_path: pagePath, user_id: userId, rating })
            DocEnt->>DB: insertDocFeedback(pagePath, userId, rating)
            DB-->>DocEnt: docFeedbackRecord { id, page_path, user_id, rating }
            DocEnt-->>DocsStrat: docFeedbackRecord
            DocsStrat->>Redis: del("docs:stats:" + pagePath)
            Redis-->>DocsStrat: invalidated (true)
            DocsStrat->>DocEnt: getStats(pagePath)
            DocEnt->>DB: rpcGetDocsFeedbackStats(pagePath)
            DB-->>DocEnt: pageStats { page_path, total, positive, negative }
            DocEnt-->>DocsStrat: pageStats
            DocsStrat-->>Ctrl: { submitted: true, stats: pageStats }
            Ctrl-->>UI: mostrarConfirmacion({ status: 200, data: { submitted: true, stats: pageStats } })
        end

        Usuario->>UI: consultarStatsDocs(pagePath)
        Note over UI,Ctrl: GET /api/docs/feedback/stats protegido por ipPreLimiter -> publicReadRateLimiter (60 req/min)
        UI->>Ctrl: obtenerEstadisticasDocs(pagePath)
        Ctrl->>Redis: get("docs:stats:" + pagePath)
        alt Cache Hit en Redis
            Redis-->>Ctrl: cachedStats { total, positive, negative }
        else Cache Miss en Redis
            Redis-->>Ctrl: null
            Ctrl->>DocEnt: getStats(pagePath)
            DocEnt->>DB: rpcGetDocsFeedbackStats(pagePath)
            DB-->>DocEnt: aggregatedStats { total, positive, negative }
            DocEnt-->>Ctrl: aggregatedStats
            Ctrl->>Redis: setEx("docs:stats:" + pagePath, 300, aggregatedStats)
            Redis-->>Ctrl: ok
        end
        Ctrl-->>UI: mostrarConfirmacion({ status: 200, data: aggregatedStats })
    end
    %% [OPT-FASES-TAIL] Fase 0/1 — Rate limiting con prefijo unico y cierre ordenado
    rect rgb(250, 245, 255)
        Note over Auth,Redis: Fase 0 — clave ratelimit:<prefix>:<ip> con prefijo unico por limitador (el fallback en memoria usa el mismo prefijo)
        Auth->>Redis: incrementWindowAtomic("ratelimit:feedback:<ip>", 60) — script Lua INCR + EXPIRE solo si count == 1 (1 RTT)
        Redis-->>Auth: count
        alt count <= 30 (feedbackRateLimiter) o count <= 20 (actionRateLimiter)
            Auth-->>UI: 200 OK + cabeceras X-RateLimit-Limit / X-RateLimit-Remaining
        else Cuota excedida
            Auth-->>UI: 429 Demasiados feedbacks / Demasiadas acciones (next(error), statusCode 429)
        end
        Note over Auth,Redis: Si redisCache._isRedisReady() es false entra el fallback en memoria (MAX_MEMORY_ENTRIES = 10000, tope LRU, purga de expirados cada 60 s con .unref())
        Note over Ctrl,Redis: CU24 — SystemHealthGovernor invoca rateLimiter.clearMemoryRateLimits(), que purga solo lo expirado y NO resetea contadores vigentes de un atacante
        Note over Ctrl,DB: Fase 1 — SIGTERM/SIGINT en index.js: redisCache.disconnect() cierra el socket unico de ioredis compartido por ipPreLimiter, feedbackRateLimiter y actionRateLimiter
    end
```

### 5.1 Niveles de Seguridad Transaccional (ACID y Cerramiento)

| Transacción / Operación | Cerramiento (*Locking*) | Aislamiento (ANSI SQL) | Consistencia | Durabilidad | Atomicidad |
| :--- | :--- | :--- | :--- | :--- | :--- |
| **Registro de señal explícita `S5` (`utility_signals`)** | Nivel de **fila** (índice único parcial `uq_utility_signals_user_feedback` con código PostgreSQL `23505` ante duplicado) | **Read Committed** (default PostgreSQL) | **Fuerte (Strong)** | **Síncrona / Estricta (Strict)** | `insertUtilitySignal` garantiza unicidad por `(user_id, rag_id, item_id, signal_key)` y preserva estrictamente el error `23505` para responder `409 Conflict` (M2). |
| **Acumulación de evidencia en el libro mayor de CU06** | Nivel de **fila** (bloqueo implícito `UPDATE` + control de versión `state_version` en `utility_ledger_entries`) | **Read Committed** (default PostgreSQL) | **Fuerte (Strong)** dentro de la RPC; **Eventual (Eventual)** respecto al `INSERT` previo en `utility_signals` | **Síncrona / Estricta (Strict)** | RPC `accumulate_ledger_evidence`: actualiza atómicamente `pos_weighted`, `neg_weighted`, contadores de usuarios y `state_version` en `utility_ledger_entries`. |
| **Reporte y agregación SQL de documentación (`docs_feedback`)** | Nivel de **fila** (`INSERT` en `docs_feedback`; lectura MVCC en `get_docs_feedback_stats`) | **Read Committed** (default PostgreSQL) | **Fuerte (Strong)** en escritura; **Eventual (Eventual)** en lecturas cacheadas en Redis | **Síncrona / Estricta (Strict)** | `insertDocFeedback` persiste el voto atómicamente y la RPC `get_docs_feedback_stats` (`COUNT(*) FILTER`) agrega en SQL evitando el truncamiento de 1,000 filas de PostgREST. |
| **Rate limiting (`feedbackRateLimiter` / `actionRateLimiter`), deduplicación y caché `docs:stats:*`** | **Sin bloqueo BD** (script Lua atómico en Upstash Redis; fallback LRU en memoria local máx. `10000` entradas) | N/A (Redis / memoria local) | **Eventual (Eventual)** (dedup `86400 s` RAG / `3600 s` Docs; caché `docs:stats:*` TTL `300 s` con `DEL` al escribir) | **En Memoria (No Durability)** | Script Lua `INCR + EXPIRE` en 1 RTT (`30/min` en `feedback`, `20/min` en `action`) y clave idempotente en Redis antes de impactar PostgreSQL. |

---

> [!NOTE]
> **Postcondición y Trazabilidad de Estereotipos**:
> - **`<<boundary>>`**: `FeedbackAndDocsUI`, `Database` y `RedisCache`.
> - **`<<interface>>`**: `IFeedbackGuard`, `IFeedbackChannelStrategy` y `IFeedbackObserver`.
> - **`<<control>>`**: `control_GestionarFeedbackYDocs` (Facade y fabricación pura), `AuthMiddleware`, `RagVisibilityGuard`, `FeedbackDeduplicationGuard`, `RagUtilityFeedbackStrategy`, `DocsFeedbackStrategy`, `UtilityEvidenceBridge` y `UtilityLedgerService` (compartido con CU06).
> - **`<<entity>>`**: `User`, `RagNode`, `UtilitySignal`, `UtilityLedgerEntry` y `DocFeedback`.

---

## 6. Persistencia, Infraestructura y Recursos

### Objetos de Base de Datos (Supabase PostgreSQL)
Esquemas de referencia: [DER_04_Aprendizaje_Continuo_Utility_Ledger](../D_entidad_Relacion/DER_04_Aprendizaje_Continuo_Utility_Ledger.md), [DER_02_Nodos_RAG_Config_Fuentes_Ingesta](../D_entidad_Relacion/DER_02_Nodos_RAG_Config_Fuentes_Ingesta.md), [DER_05_Servidores_MCP_Comunidad_Scripts_Discusiones](../D_entidad_Relacion/DER_05_Servidores_MCP_Comunidad_Scripts_Discusiones.md) y [D_Entidad_Relacion](../D_entidad_Relacion/D_Entidad_Relacion.md).

| Tipo | Objeto | Rol en CU16 |
| :--- | :--- | :--- |
| **Tabla** | `utility_signals` | Almacena señales `S5` (`source='user_declared'`, `weight=0.85`) con índice único parcial `uq_utility_signals_user_feedback` (`23505`). |
| **Tabla** | `utility_ledger_entries` | Libro mayor de utilidad actualizado vía CU06 (`pos_weighted`, `neg_weighted`, `state_version`). |
| **Tabla** | `docs_feedback` | Registra votos de utilidad sobre páginas de documentación (`page_path`, `user_id`, `rating`). |
| **Tabla** | `rag_nodes` / `users` | Verificación de visibilidad/propiedad del nodo RAG e identidad del votante. |
| **RPCs** | `accumulate_ledger_evidence`, `get_docs_feedback_stats` | Acumulación atómica en el ledger de CU06 y agregación SQL (`COUNT(*) FILTER`) sin truncamiento de 1,000 filas. |

### Infraestructura y Recursos

| Nodo (`Recursos_hardware/`) | Función en CU16 | Parámetro / Restricción Clave |
| :--- | :--- | :--- |
| **[01_Cliente_Navegador_Edge](../Recursos_hardware/01_Cliente_Navegador_Edge.md)** | Renderiza `FeedbackAndDocsUI` (botones de utilidad en chat, autoreporte y portal `/docs`). | Envío con Bearer JWT en mutaciones; tráfico cero en visitas anónimas a `/docs` (`D14`); cubierto por `app/error.tsx`, `app/global-error.tsx`, `app/not-found.tsx` y `ApiRequestError.statusCode` (`D15`). |
| **[02_Vercel_Edge_CDN](../Recursos_hardware/02_Vercel_Edge_CDN.md)** | Sirve el frontend Next.js y enruta peticiones `/api/rags/:id/*` y `/api/docs/*`. | Distribución Edge sin estado. |
| **[03_Render_Backend_API_Workers](../Recursos_hardware/03_Render_Backend_API_Workers.md)** | Ejecuta Express API (`control_GestionarFeedbackYDocs`, guardas, estrategias y puente `UtilityEvidenceBridge`). | Límite global `express.json({ limit: "1mb" })` (`413`, vs `5mb` en `POST /api/rags/:id/notebooks` y rutas de ingesta, `D11`); `ipPreLimiter` (`300 req/min` local) + fallback en memoria LRU máx. `10000` entradas si Redis cae. |
| **[05_Upstash_Redis](../Recursos_hardware/05_Upstash_Redis.md)** | Rate limiting atómico Lua (`feedback` `30/min`, `action` `20/min`), deduplicación (`86400 s` RAG / `3600 s` Docs) y caché `docs:stats:*` (`300 s`, servida delante por **micro-caché L1 de `10s`** en `RedisCache` con allowlist acotada y kill-switch `REDIS_L1_TTL_MS=0`). | `1 RTT` por incremento de ventana; socket único `ioredis`; invalidación sincrónica L1 + Redis en `del('docs:stats:*')`. |
| **[06_Supabase_Cloud](../Recursos_hardware/06_Supabase_Cloud.md)** | Persistencia relacional, índice único parcial anti-duplicado y RPCs SQL de agregación y ledger. | Evita truncamiento PostgREST de `1,000` filas. |
