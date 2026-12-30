relacionado con
- [D_CU](../D_CU.md)
- [CU_Actor_03_Contribuidor_Evaluador](CU_Actor_03_Contribuidor_Evaluador.md)
- [DER_03_Campanas_Escrow_RLHF_RAGAS](../D_entidad_Relacion/DER_03_Campanas_Escrow_RLHF_RAGAS.md)
- [DER_02_Nodos_RAG_Config_Fuentes_Ingesta](../D_entidad_Relacion/DER_02_Nodos_RAG_Config_Fuentes_Ingesta.md)
- [DER_07_Grafo_Vectores_Neo4j](../D_entidad_Relacion/DER_07_Grafo_Vectores_Neo4j.md)

# Arquitectura y Diseño CU14: Contribuir RLHF & Experiencias Humanas

En este documento se presenta la arquitectura vigente implementada para el **Caso de Uso 14**, aplicando el patrón GRASP de **Fabricación Pura**, la arquitectura **BCE (Boundary-Control-Entity)** y los **Patrones de Diseño GoF (Gamma et al.)**:
- **`<<boundary>>`**: Pantallas de contribución (`ContributionViewUI`), base de datos relacional (`Database`), motor de grafos (`Neo4jGraphDB`) y modelo evaluador externo (`LLMJudgeAPI`).
- **`<<control>>`**: Controlador de caso de uso de fabricación pura (`control_ContribuirRLHFExperiencias`), filtros de cadena de responsabilidad anti-gaming, estados del ciclo de vida de la contribución, observadores de recompensas/gamificación, estrategias de liquidación y capa de contexto de ejecución unificada (`RagExecutionContext`, `Neo4jTenantRouter`, `EmbeddingConfigResolver`) para ejecución *zero-secrets* (R4) en el worker.
- **`<<interface>>`**: Interfaces para filtros de validación (`IContributionFilter`), estados (`IContributionState`), observadores (`IContributionObserver`) y estrategias de recompensa (`IRewardStrategy`).
- **`<<entity>>`**: Entidades del dominio (`User`, `RagNode`, `Campaign`, `EscrowHold`, `Contribution`, `RagConfig`).

---

## 1. Ficha Funcional

| Campo | Especificación |
| :--- | :--- |
| **Identificador** | `CU14` |
| **Nombre** | Contribuir RLHF y Experiencias Humanas |
| **Objetivo** | Permitir a los contribuidores aportar correcciones RLHF y experiencias de conocimiento libre sobre un nodo RAG (con o sin campaña activa), filtrando spam anti-gaming, encolando la ingesta *zero-secrets* en el grafo vectorial, evaluando el impacto semántico ($\Delta Q$) con RAGAS y liquidando insignias y recompensas de campaña de forma desacoplada. |
| **Actores Iniciadores** | - **Contribuidor / Evaluador** (usuario autenticado con JWT vía `Middleware.requireAuth` que envía respuestas o experiencias en `ContributionViewUI`).<br>- **BackgroundWorker** (`JobQueueService` que reclama trabajos `ingest-contribution` de `job_queue`). |
| **Actores Secundarios** | - **Supabase PostgreSQL** (`campaigns`, `contributions`, `escrow_holds`, `user_badges`, `job_queue`, `rag_configs`, `rag_nodes`).<br>- **Motor Vectorial / Grafo** (`Neo4jGraphDB` — `aura_personal`, `render_community`, `byodb` — o Pinecone BYODB).<br>- **LLMJudgeAPI** (modelo juez externo para *Faithfulness* y *Answer Relevance*). |
| **Precondiciones** | 1. El usuario debe estar autenticado con Bearer JWT válido.<br>2. El nodo `rag_nodes` y su configuración `rag_configs` deben existir.<br>3. Si existe campaña activa vinculada, el contribuidor no debe superar la cuota anti-gaming (< 5 contribuciones pendientes en los últimos 15 minutos). |

### Flujo Principal
1. **Recepción y filtrado (Chain of Responsibility)**: `Middleware.requireAuth` (`authorize.js`) autentica al usuario y sella `req.user`; `RagContributionController` resuelve la identidad con precedencia estricta `req.user?.id || req.user?.sub` (`D01`, evitando IDOR vía `user_metadata.sub`) y delega en `control_ContribuirRLHFExperiencias.ejecutarContribucion()`. `AntiGamingRateFilter` valida la cuota de pendientes (< 5 en 15 min) y `ContentSanitizerFilter` extrae y sanea el texto plano.
2. **Persistencia inicial (State) y cola R4**: Se crea `Contribution` en estado `pending` (`PendingContributionState`), se otorga la insignia `FIRST_CONTRIBUTION` y `JobQueueService.enqueue('ingest-contribution', zeroSecretsPayload)` inserta el job sin credenciales en `job_queue`, despertando al scheduler (`wake()` ~0 ms).
3. **Resolución de contexto e ingesta en worker**: `BackgroundWorker` reclama el job y `RagExecutionContext.load(ragId)` resuelve credenciales multi-tenant (`Neo4jTenantRouter`) y especificación de embeddings (`EmbeddingConfigResolver`). `IngestionPipelineService` vectoriza con `priority='ingest'` y fusiona los conceptos en `Neo4jGraphDB`.
4. **Evaluación RAGAS ($\Delta Q$)**: `RagasEvaluationService.evaluateAndPersist()` vectoriza las preguntas del benchmark con `role='query'` y `priority='cron'` en `LLMHelper`, recupera contexto (timeout `8000 ms`) y evalúa métricas con `LLMJudgeAPI` para calcular `deltaQ` (con umbral `EPSILON_DELTA_Q = 0.02`).
5. **Orquestación de recompensas (State + Observer + Strategy)**: `ContributionOrchestrator` transiciona la contribución a `approved` (`ApprovedContributionState`) y notifica a `BadgeRewardObserver` (`QUALITY_CONTRIBUTOR`) y `CampaignEscrowObserver`, que calcula los puntos vía `DeltaQProportionalStrategy` y liquida la recompensa sobre `Campaign` / `EscrowHold`.

### Flujos Alternativos y Errores

| Código / Evento | Condición | Comportamiento |
| :--- | :--- | :--- |
| **`401 Unauthorized`** | Token JWT ausente o inválido en `POST /api/rags/:id/contributions`. | `Middleware.requireAuth` rechaza la petición antes de iniciar el flujo. |
| **`429 Too Many Requests`** | `pendingCount >= 5` en los últimos 15 minutos para `(userId, campaignId)`. | `AntiGamingRateFilter` bloquea la entrada y la UI muestra alerta anti-gaming. |
| **Error transitorio en Worker (`503` / `429`)** | `SYSTEM_CRITICAL_DEFERRED`, `EMBEDDING_QUEUE_TIMEOUT` o rate limit en `evaluateAndPersist`. | Se re-lanza el error para reintento exponencial en `job_queue` (`5 s → 300 s`, máx. 3 reintentos) **sin** invocar `ContributionOrchestrator` con `deltaQ = 0` falso. |
| **Contenido vacío** | `rawContent` resulta vacío tras el saneamiento. | Se persiste la contribución sin encolar trabajo de ingesta en Neo4j. |

### Postcondiciones y Reglas de Negocio
- **R4 Zero-Secrets en `job_queue`**: El payload encolado jamás incluye contraseñas de Neo4j ni API keys; el worker las resuelve en runtime mediante `RagExecutionContext.load(ragId)`.
- **Protección contra $\Delta Q$ falso**: Ante saturación de la cola ONNX o estado `CRITICAL` en `SystemHealthGovernor`, el job se difiere/reintenta sin aprobar la contribución con `deltaQ = 0`.
- **Anti-gaming y saneamiento**: Máximo 4 contribuciones pendientes por usuario y campaña en ventana de 15 minutos; insignias y puntos escrow solo se liquidan tras evaluación válida.
- **Precedencia de identidad anti-IDOR (Fase 1, `D01`)**: `RagContributionController` estandariza la lectura del sujeto autenticado a `req.user?.id || req.user?.sub` sobre `req.user` sellado por `authorize.js`, eliminando cualquier riesgo de IDOR vía `user_metadata.sub`.

---

## 2. Contrato de Interfaz (API / Trigger)

| Endpoint / Trigger | Auth / Mecanismo | Entrada Clave | Respuestas / Salida Esperada |
| :--- | :--- | :--- | :--- |
| `GET /api/rags/:id/tasks` | Pública (`publicReadRateLimiter`) | `params.id` (`ragId`) | `200 OK { tasks[] }` |
| `POST /api/rags/:id/contributions` | `requireAuth` (JWT) | `params.id`, `body: { taskId, correction, experienceText }` | `201/202 { contributionId, status: "pending", jobId }`, `401`, `429` |
| `GET /api/rags/:id/contributions` | `requireAuth` (JWT) | `params.id` | `200 OK { contributions[] }`, `401` |
| `PUT /api/rags/:id/questions` | `requireAuth` (JWT) | `params.id`, `body: { questions[] }` | `200 OK { updated: true }`, `401`, `403` |
| **Trigger Worker**: `ingest-contribution` | `JobQueueService` (`AdaptivePollScheduler` `1s → 15s` + `wake()`) | `{ ragId, contributionId, campaignId, contributorId, contributorName, content }` | Job `completed` tras ingesta, evaluación RAGAS y liquidación; o reintento exponencial (`MAX_RETRIES=3`). |

---

## 3. Arquitectura y Patrones GoF

### 3.1 Patrones de Diseño GoF (Gamma) Aplicados

En la implementación actual de `ContributionService` y `ContributionOrchestrator`, el control anti-gaming, el cambio de estado de la contribución (`pending` $\to$ `approved`) y la liquidación de incentivos están acoplados en secuencia directa. Se aplican los siguientes patrones GoF:

| Patrón GoF | Categoría | Responsabilidad arquitectónica que resuelve | Aplicación en la arquitectura actual |
| :--- | :--- | :--- | :--- |
| **Chain of Responsibility** | Comportamiento | La entrada de una contribución requiere validaciones sucesivas: cuota anti-gaming (< 5 pendientes en 15 min), saneamiento de texto plano y verificación de campaña activa. | **`IContributionFilter`** con filtros encadenados: `AntiGamingRateFilter` $\to$ `ContentSanitizerFilter`. Permite agregar filtros (ej. detector de spam o duplicados) sin alterar el controlador. |
| **State** | Comportamiento | La entidad `Contribution` cambia su comportamiento según su estado (`pending`, `ingesting`, `approved`, `rejected`), gestionado hoy con condicionales y strings sueltos. | **`IContributionState`** implementado por `PendingContributionState`, `ApprovedContributionState` y `RejectedContributionState`. Encapsula las transiciones válidas (`transitionToApproved()`, `canSettleReward()`). |
| **Observer** | Comportamiento | Cuando se calcula el Semantic Lift ($\Delta Q$) de una contribución aprobada, el orquestador debe disparar múltiples efectos colaterales: otorgar insignias, liquidar puntos de campaña escrow y auditar. | **`IContributionObserver`** suscrito a `ContributionOrchestrator`. Los observadores `BadgeRewardObserver` y `CampaignEscrowObserver` reaccionan al evento `notifyContributionEvaluated()` de forma desacoplada. |
| **Strategy** | Comportamiento | La fórmula de asignación de puntos/recompensas en campañas puede variar según las reglas de la campaña (proporcional al $\Delta Q$ vs recompensa fija por aporte validado). | **`IRewardStrategy`** (`DeltaQProportionalStrategy`, `FlatContributionStrategy`) utilizada por `CampaignEscrowObserver` para calcular los créditos a acreditar. |

---

## 4. Diagrama de Clases

El diagrama incorpora los patrones **Chain of Responsibility**, **State**, **Observer** y **Strategy**, asegurando correspondencia exacta 1 a 1 con el diagrama de secuencia.

```mermaid
classDiagram
    class ContributionViewUI {
        <<boundary>>
        +completarRespuestas(answers)
        +ingresarExperienciaLibre(text)
        +enviarContribucion(taskId, correction)
        +mostrarMensajeEstado(status)
        +mostrarAlertaAntiGaming(error)
    }

    class Database {
        <<boundary>>
        +getUser(token)
        +getActiveCampaign(ragId)
        +countRecentPendingContributions(userId, campaignId)
        +insertContribution(contributionData)
        +getRagConfig(ragId)
        +insertUserBadge(userId, badgeType)
        +insertJobQueue(type, payload)
        +claimNextJob(jobType)
        +updateJobQueue(jobId, status)
        +updateContributionStatus(contributionId, status, deltaQ)
        +assignCampaignReward(campaignId, userId, points)
    }

    class Neo4jGraphDB {
        <<boundary>>
        +mergeConceptoExperiencia(contributorName, content)
        +retrieveContextForEval(ragId, query)
    }

    class LLMJudgeAPI {
        <<boundary>>
        +evaluateFaithfulness(context, answer)
        +evaluateRelevance(query, answer)
    }

    class Middleware {
        <<control>>
        +requireAuth(req, token)
    }

    class BackgroundWorker {
        <<control>>
        +pollContributionJobs()
    }

    class control_ContribuirRLHFExperiencias {
        <<control>>
        -String ragId
        -String userId
        -String campaignId
        -String contributionId
        -String rawContent
        -Numeric deltaQ
        +ejecutarContribucion(ragId, taskData, userId)
        +persistirContribucionPendiente(ragId, taskData, userId, campaignId)
        +encolarIngestaNeo4j(payload)
        +procesarIngestaWorker(payload)
    }

    %% Patrón Chain of Responsibility para Filtros de Entrada
    class IContributionFilter {
        <<interface>>
        +setNext(filter)
        +filter(context)
    }

    class AntiGamingRateFilter {
        <<control>>
        +setNext(filter)
        +filter(context)
        +checkPendingQuota(userId, campaignId)
    }

    class ContentSanitizerFilter {
        <<control>>
        +setNext(filter)
        +filter(context)
        +extractPlainText(correctionData)
    }

    %% Patrón State para Ciclo de Vida de la Contribución
    class IContributionState {
        <<interface>>
        +getStateName()
        +evaluateImpact(contribution, deltaQ)
        +canSettleReward()
    }

    class PendingContributionState {
        <<control>>
        +getStateName()
        +evaluateImpact(contribution, deltaQ)
        +canSettleReward()
    }

    class ApprovedContributionState {
        <<control>>
        +getStateName()
        +evaluateImpact(contribution, deltaQ)
        +canSettleReward()
    }

    class RejectedContributionState {
        <<control>>
        +getStateName()
        +evaluateImpact(contribution, deltaQ)
        +canSettleReward()
    }

    %% Patrón Observer + Strategy para Orquestación de Recompensas
    class ContributionOrchestrator {
        <<control>>
        -List~IContributionObserver~ observers
        +attachObserver(observer)
        +processNewMetrics(metricsPayload)
        +notifyObservers(eventPayload)
    }

    class IContributionObserver {
        <<interface>>
        +onContributionEvaluated(eventPayload)
    }

    class BadgeRewardObserver {
        <<control>>
        +onContributionEvaluated(eventPayload)
        +awardBadge(userId, badgeType)
    }

    class CampaignEscrowObserver {
        <<control>>
        -IRewardStrategy rewardStrategy
        +setRewardStrategy(strategy)
        +onContributionEvaluated(eventPayload)
    }

    class IRewardStrategy {
        <<interface>>
        +calculatePoints(deltaQ, prizePool)
    }

    class DeltaQProportionalStrategy {
        <<control>>
        +calculatePoints(deltaQ, prizePool)
    }

    class FlatContributionStrategy {
        <<control>>
        +calculatePoints(deltaQ, prizePool)
    }

    class RagExecutionContext {
        <<control>>
        +load(ragId, deps)
    }

    class Neo4jTenantRouter {
        <<control>>
        +normalizeTier(rawTier, config)
        +resolveCredentials(dbEngine, config, rag)
    }

    class EmbeddingConfigResolver {
        <<control>>
        +resolveEmbeddingSpec(config, rag)
    }

    class IngestionPipelineService {
        <<control>>
        +ingestContribution(params)
    }

    class RagasEvaluationService {
        <<control>>
        +evaluateAndPersist(ragId, storeCredentials, evalOpts, benchmark)
        +evaluateNode(ragId, storeCredentials, opts, benchmark)
    }

    class JobQueueService {
        <<control>>
        +enqueue(jobType, zeroSecretsPayload)
    }

    class User {
        <<entity>>
        +UUID id
        +String username
        +Numeric credits
        +Integer contributions
        +new(data)
        +awardBadge(userId, badgeType)
    }

    class RagNode {
        <<entity>>
        +String id
        +String title
        +Integer reward_pool_cents
        +new(data)
        +findById(ragId)
    }

    class Campaign {
        <<entity>>
        +UUID id
        +String rag_id
        +UUID creator_id
        +Integer prize_pool
        +Integer locked_pool
        +String status
        +new(data)
        +getActiveByRag(ragId)
        +assignReward(campaignId, userId, points)
    }

    class EscrowHold {
        <<entity>>
        +UUID id
        +UUID campaign_id
        +UUID user_id
        +Integer amount_cents
        +String idempotency_key
        +new(data)
    }

    class Contribution {
        <<entity>>
        +UUID id
        +String rag_id
        +UUID user_id
        +UUID campaign_id
        +String status
        +Numeric delta_q
        +DateTime created_at
        +new(data)
        +setState(state)
        +countRecentPending(userId, campaignId)
        +create(contributionData)
        +updateStatus(contributionId, status, deltaQ)
    }

    class RagConfig {
        <<entity>>
        +UUID id
        +String rag_id
        +String neo4j_password_enc
        +new(data)
        +findByRagId(ragId)
    }

    %% Invocación inicial
    ContributionViewUI ..> Middleware : envia_contribucion
    Middleware ..> Database : autentica_jwt
    Middleware ..> control_ContribuirRLHFExperiencias : delega_ejecucion
    BackgroundWorker ..> Database : reclama_y_actualiza_job
    BackgroundWorker ..> control_ContribuirRLHFExperiencias : ejecuta_worker

    %% Relaciones Chain of Responsibility
    IContributionFilter <|.. AntiGamingRateFilter
    IContributionFilter <|.. ContentSanitizerFilter
    AntiGamingRateFilter --> IContributionFilter : next
    control_ContribuirRLHFExperiencias ..> IContributionFilter : filtra_entrada
    AntiGamingRateFilter ..> Contribution : cuenta_pendientes

    %% Relaciones State
    Contribution o-- IContributionState : estado_actual
    IContributionState <|.. PendingContributionState
    IContributionState <|.. ApprovedContributionState
    IContributionState <|.. RejectedContributionState
    ContributionOrchestrator ..> IContributionState : transiciona_estado

    %% Relaciones Observer y Strategy
    ContributionOrchestrator o-- IContributionObserver : notifica
    IContributionObserver <|.. BadgeRewardObserver
    IContributionObserver <|.. CampaignEscrowObserver
    CampaignEscrowObserver o-- IRewardStrategy : calcula_incentivo
    IRewardStrategy <|.. DeltaQProportionalStrategy
    IRewardStrategy <|.. FlatContributionStrategy
    BadgeRewardObserver ..> User : registra_insignia
    CampaignEscrowObserver ..> Campaign : acredita_recompensa
    CampaignEscrowObserver ..> EscrowHold : referencia_fondos
    ContributionOrchestrator ..> Contribution : persiste_estado_contribucion

    %% Relaciones hacia servicios y entidades
    control_ContribuirRLHFExperiencias ..> Campaign : busca_activa
    control_ContribuirRLHFExperiencias ..> Contribution : instancia_y_persiste
    control_ContribuirRLHFExperiencias ..> RagConfig : consulta_config
    control_ContribuirRLHFExperiencias ..> RagNode : consulta_nodo
    control_ContribuirRLHFExperiencias ..> BadgeRewardObserver : otorga_insignia_inicial
    control_ContribuirRLHFExperiencias ..> JobQueueService : encola_trabajo_sin_secretos
    control_ContribuirRLHFExperiencias ..> RagExecutionContext : load_en_worker
    control_ContribuirRLHFExperiencias ..> IngestionPipelineService : delega_ingesta
    control_ContribuirRLHFExperiencias ..> RagasEvaluationService : delega_evaluacion
    control_ContribuirRLHFExperiencias ..> ContributionOrchestrator : delega_liquidacion

    RagExecutionContext ..> Neo4jTenantRouter : resolveCredentials
    RagExecutionContext ..> EmbeddingConfigResolver : resolveEmbeddingSpec
    RagExecutionContext ..> RagNode : lee_metadatos
    RagExecutionContext ..> RagConfig : lee_config
    RagasEvaluationService ..> RagExecutionContext : load_en_evaluateNode
    JobQueueService ..> Database : inserta_cola
    IngestionPipelineService ..> Neo4jGraphDB : fusiona_conceptos
    RagasEvaluationService ..> Neo4jGraphDB : recupera_contexto
    RagasEvaluationService ..> LLMJudgeAPI : evalua_calidad

    %% Relaciones de persistencia Entidad -> Database
    User ..> Database : persiste_identidad_e_insignias
    RagNode ..> Database : consulta_nodo
    Campaign ..> Database : consulta_y_liquida_campana
    EscrowHold ..> Database : persiste_hold
    Contribution ..> Database : persiste_y_actualiza_contribucion
    RagConfig ..> Database : consulta_config_neo4j

    %% Relaciones estructurales entre entidades
    User "1" -- "*" Contribution : aporta
    RagNode "1" -- "*" Campaign : aloja
    Campaign "1" -- "*" EscrowHold : asegura_fondos
    Campaign "1" -- "*" Contribution : recompensa
    RagNode "1" *-- "1" RagConfig : posee
```

---

## 5. Diagrama de Secuencia

El diagrama de secuencia refleja el filtrado anti-gaming y saneamiento vía **Chain of Responsibility**, la transición de estados en la entidad `Contribution` vía **State**, y la liquidación desacoplada de insignias y recompensas mediante **Observer** y **Strategy**.

```mermaid
sequenceDiagram
    autonumber
    actor Contrib as Contribuidor / Evaluador
    participant UI as "«boundary»<br/>ContributionViewUI"
    participant MW as "«control»<br/>Middleware"
    participant Ctrl as "«control»<br/>control_ContribuirRLHFExperiencias"
    participant AntiGam as "«control»<br/>AntiGamingRateFilter"
    participant Sanit as "«control»<br/>ContentSanitizerFilter"
    participant State as "«interface»<br/>IContributionState"
    participant JQ as "«control»<br/>JobQueueService"
    participant Worker as "«control»<br/>BackgroundWorker"
    participant ExecCtx as "«control»<br/>RagExecutionContext"
    participant Router as "«control»<br/>Neo4jTenantRouter"
    participant EmbRes as "«control»<br/>EmbeddingConfigResolver"
    participant IngestSvc as "«control»<br/>IngestionPipelineService"
    participant RagasSvc as "«control»<br/>RagasEvaluationService"
    participant Orch as "«control»<br/>ContributionOrchestrator"
    participant BadgeObs as "«control»<br/>BadgeRewardObserver"
    participant EscrowObs as "«control»<br/>CampaignEscrowObserver"
    participant RewStrat as "«interface»<br/>IRewardStrategy"
    participant UserEnt as "«entity»<br/>User"
    participant CampEnt as "«entity»<br/>Campaign"
    participant ContribEnt as "«entity»<br/>Contribution"
    participant ConfigEnt as "«entity»<br/>RagConfig"
    participant DB as "«boundary»<br/>Database"
    participant Neo4j as "«boundary»<br/>Neo4jGraphDB"
    participant LLM as "«boundary»<br/>LLMJudgeAPI"

    %% Fase 0: Consultas Auxiliares y Gestión de Preguntas (tasks / contributions / questions)
    rect rgb(252, 248, 240)
        Note over Contrib,DB: Fase 0 — Endpoints Complementarios (GET /tasks, GET /contributions, PUT /questions)
        alt GET /api/rags/:id/tasks (pública + publicReadRateLimiter)
            UI->>MW: GET /api/rags/:id/tasks
            alt Cuota publicReadRateLimiter excedida
                MW-->>UI: 429 Too Many Requests
            else Dentro de cuota
                MW->>DB: selectTasksByRag(ragId)
                DB-->>UI: 200 OK { tasks[] }
            end
        else GET /api/rags/:id/contributions (requireAuth)
            UI->>MW: GET /api/rags/:id/contributions + Bearer JWT
            alt Token JWT ausente o inválido
                MW-->>UI: 401 Unauthorized
            else Sesión válida
                MW->>DB: selectContributionsByRag(ragId, userId)
                DB-->>UI: 200 OK { contributions[] }
            end
        else PUT /api/rags/:id/questions (requireAuth + ownership)
            UI->>MW: PUT /api/rags/:id/questions { questions[] } + Bearer JWT
            alt Token JWT ausente o inválido
                MW-->>UI: 401 Unauthorized
            else Usuario no es propietario del RAG
                MW-->>UI: 403 Forbidden
            else Propietario verificado
                MW->>DB: updateRagQuestions(ragId, questions[])
                DB-->>UI: 200 OK { updated: true }
            end
        end
    end

    Contrib->>UI: Completa respuestas y pulsa enviar (enviarContribucion)
    UI->>MW: POST /api/rags/:id/contributions { taskId, correction } + Bearer JWT
    MW->>MW: requireAuth(req, token)
    alt Token JWT ausente o inválido
        MW-->>UI: 401 Unauthorized
    else Sesión válida
        MW->>DB: getUser(token)
        DB-->>MW: user
        Note over MW,Ctrl: Fase 1 (D01): RagContributionController usa req.user?.id || req.user?.sub sobre req.user sellado por authorize.js (anti-IDOR frente a user_metadata.sub)
        MW->>Ctrl: ejecutarContribucion(ragId, taskData, userId)
    end
    Ctrl->>CampEnt: getActiveByRag(ragId)
    CampEnt->>DB: getActiveCampaign(ragId)
    DB-->>CampEnt: campaignRow
    CampEnt->>CampEnt: new(campaignRow)
    CampEnt-->>Ctrl: activeCampaign

    %% Fase 1: Patrón Chain of Responsibility
    rect rgb(240, 248, 255)
        Note over Ctrl,Sanit: Patrón Chain of Responsibility: Anti-Gaming y Saneamiento
        Ctrl->>AntiGam: filter({ userId, campaignId, correction })
        opt Hay campaña activa vinculada
            AntiGam->>AntiGam: checkPendingQuota(userId, campaignId)
            AntiGam->>ContribEnt: countRecentPending(userId, campaignId)
            ContribEnt->>DB: countRecentPendingContributions(userId, campaignId)
            DB-->>ContribEnt: pendingCount
            ContribEnt-->>AntiGam: pendingCount
        end
        alt pendingCount >= 5 (Cuota excedida en 15 min)
            AntiGam-->>Ctrl: { allowed: false, status: 429 }
            Ctrl-->>UI: mostrarAlertaAntiGaming("Espera 15 min antes de enviar otra contribución")
        else Cuota permitida
            AntiGam->>Sanit: filter({ userId, campaignId, correction })
            Sanit->>Sanit: extractPlainText(correction)
            Sanit-->>AntiGam: { allowed: true, rawContent }
            AntiGam-->>Ctrl: { allowed: true, rawContent }
        end
    end

    %% Fase 2: Creación en Estado Inicial (PendingContributionState) y Encolamiento
    Ctrl->>Ctrl: persistirContribucionPendiente(ragId, taskData, userId, campaignId)
    Ctrl->>ContribEnt: create({ ragId, userId, campaignId, status: "pending" })
    ContribEnt->>DB: insertContribution({ ragId, userId, campaignId, status: "pending" })
    DB-->>ContribEnt: contribRow { id }
    ContribEnt->>ContribEnt: new(contribRow)
    ContribEnt->>ContribEnt: setState(PendingContributionState)
    ContribEnt-->>Ctrl: contribution { id }

    Ctrl->>BadgeObs: awardBadge(userId, "FIRST_CONTRIBUTION")
    BadgeObs->>UserEnt: awardBadge(userId, "FIRST_CONTRIBUTION")
    UserEnt->>DB: insertUserBadge(userId, "FIRST_CONTRIBUTION")
    DB-->>UserEnt: badgeRow
    UserEnt-->>BadgeObs: true
    BadgeObs-->>Ctrl: true

    Ctrl->>ConfigEnt: findByRagId(ragId)
    ConfigEnt->>DB: getRagConfig(ragId)
    DB-->>ConfigEnt: configRow
    ConfigEnt->>ConfigEnt: new(configRow)
    ConfigEnt-->>Ctrl: ragConfig (solo verificación de existencia)
    opt rawContent no vacío
        Note over Ctrl,DB: R4 Zero-Secrets: job_queue recibe solo { ragId, contributionId, campaignId, contributorId, contributorName, content } (sin neo4jConfig ni API keys)
        Ctrl->>Ctrl: encolarIngestaNeo4j(zeroSecretsPayload)
        Ctrl->>JQ: enqueue("ingest-contribution", zeroSecretsPayload)
        JQ->>DB: insertJobQueue("ingest-contribution", zeroSecretsPayload)
        DB-->>JQ: jobId
        JQ->>JQ: scheduler.wake() (wake-on-enqueue, arranque ~0 ms)
        Note over JQ,Worker: JobQueueService usa AdaptivePollScheduler (backoff 1s -> 15s en reposo, reconciliación de locks cada 60s) + wake() en enqueue() para inicio inmediato (~0 ms). Frontend (useAsyncJob) mantiene 2s con refetchOnWindowFocus: true.
    end
    Ctrl-->>UI: mostrarMensajeEstado("Contribución registrada en estado pendiente")

    %% Fase 3: Procesamiento Asíncrono en Worker (R4 Zero-Secrets)
    Worker->>Worker: pollContributionJobs()
    Worker->>DB: claimNextJob("ingest-contribution")
    DB-->>Worker: jobPayload { ragId, contributionId, campaignId, contributorId, contributorName, content }
    Worker->>Ctrl: procesarIngestaWorker(jobPayload)

    rect rgb(248, 244, 255)
        Note over Ctrl,EmbRes: Resolución en runtime (Worker): contexto multi-tenant + edge-ai + M5 (0 queries extra, sin query redundante a rag_configs.top_k)
        Ctrl->>ExecCtx: load(ragId, { required: true })
        ExecCtx->>Router: resolveCredentials(dbEngine, config, rag)
        Router-->>ExecCtx: storeCredentials (aura_personal / render_community / byodb)
        ExecCtx->>EmbRes: resolveEmbeddingSpec(config, rag)
        EmbRes-->>ExecCtx: embSpec { provider: edge-ai / Xenova/multilingual-e5-small (384d) | remoto, model, apiKey }
        ExecCtx-->>Ctrl: ctx { dbEngine, storeCredentials, embedding, rag (top_k), config (reference_model_id) }
    end

    Ctrl->>IngestSvc: ingestContribution({ ragId, contributionId, content, storeCredentials, dbEngine })
    Note over IngestSvc,Neo4j: Fase 1: la ingesta vectoriza con priority='ingest' (Embedder / SqlIngestionService), en la cola ONNX de concurrencia 1 con EDGE_QUEUE_TIMEOUT_MS.ingest = 120000 ms y single-flight inFlightEmbeddings
    IngestSvc->>Neo4j: mergeConceptoExperiencia(contributorName, rawContent)
    Note over IngestSvc,Neo4j: Neo4j: caché SHOW INDEXES (TTL 5m), driverCache LRU+TTL con activeSessions refcount | Pinecone: frequency_level=1 y filtro frequency_level $ne 0
    Neo4j-->>IngestSvc: nodesCreated
    IngestSvc-->>Ctrl: { nodesCreated }

    Ctrl->>RagasSvc: evaluateAndPersist(ragId, ctx.storeCredentials, { topK: ctx.rag.top_k, evaluationModelId: ctx.config.reference_model_id }, benchmark)
    RagasSvc->>RagasSvc: evaluateNode(ragId, storeCredentials, opts, benchmark)
    Note right of RagasSvc: Resolución unificada en evaluateNode():<br/>inferenceKey + judgeKey + judgeProvider + embSpec (Xenova/multilingual-e5-small 384d) vía RagExecutionContext.<br/>Vectoriza preguntas del benchmark con role='query' y priority='cron' explícito en LLMHelper (concurrencia 1, diferible en CRITICAL) y timeout 8000 ms en Neo4j vectorSearch.
    RagasSvc->>Neo4j: retrieveContextForEval(ragId, query)
    Neo4j-->>RagasSvc: context
    RagasSvc->>LLM: evaluateFaithfulness(context, answer) y evaluateRelevance(query, answer)
    LLM-->>RagasSvc: metricScores
    RagasSvc-->>Ctrl: { deltaQ, metrics }
    alt evaluateAndPersist lanza error transitorio de capacidad (isTransientCapacityError: SYSTEM_CRITICAL_DEFERRED, EMBEDDING_QUEUE_TIMEOUT, 429, 503)
        Ctrl->>DB: re-lanzar el error -> job_queue reintenta con backoff exponencial (INITIAL_RETRY_MS = 5000, MAX_RETRY_MS = 300000, MAX_RETRIES = 3)
        Note over Ctrl,DB: Fase 1: NO se invoca ContributionOrchestrator.processNewMetrics con deltaQ = 0, evitando aprobar la contribución RLHF con un deltaQ falso por saturación de la cola de embeddings
    else evaluación completada (o error no transitorio, registrado con warn)
        Ctrl->>Ctrl: deltaQ = |rawDelta| < EPSILON_DELTA_Q (0.02) ? 0.0 : rawDelta
    end

    %% Fase 4: Patrones State + Observer + Strategy en Orquestación de Incentivos
    rect rgb(245, 255, 245)
        Note over Ctrl,DB: Patrones State + Observer + Strategy: Transición de Estado y Recompensas
        Ctrl->>Orch: processNewMetrics({ contributionId, userId, campaignId, deltaQ, metrics })
        Orch->>State: evaluateImpact(ContribEnt, deltaQ)
        State->>ContribEnt: setState(ApprovedContributionState)
        State-->>Orch: nextStatus ("approved")
        Orch->>ContribEnt: updateStatus(contributionId, "approved", deltaQ)
        ContribEnt->>DB: updateContributionStatus(contributionId, "approved", deltaQ)
        DB-->>ContribEnt: updatedContribRow
        ContribEnt->>ContribEnt: new(updatedContribRow)
        ContribEnt-->>Orch: updatedContribution

        Orch->>Orch: notifyObservers({ contributionId, userId, campaignId, deltaQ, prizePool })
        Orch->>BadgeObs: onContributionEvaluated(eventPayload)
        BadgeObs->>UserEnt: awardBadge(userId, "QUALITY_CONTRIBUTOR")
        UserEnt->>DB: insertUserBadge(userId, "QUALITY_CONTRIBUTOR")
        DB-->>UserEnt: badgeRow
        UserEnt-->>BadgeObs: true

        Orch->>EscrowObs: onContributionEvaluated(eventPayload)
        EscrowObs->>State: canSettleReward()
        State-->>EscrowObs: true
        opt deltaQ > 0 y campaignId activo
            EscrowObs->>RewStrat: calculatePoints(deltaQ, prizePool)
            Note right of RewStrat: DeltaQProportionalStrategy (proporcional a deltaQ) o FlatContributionStrategy (recompensa fija)
            RewStrat-->>EscrowObs: rewardPoints
            EscrowObs->>CampEnt: assignReward(campaignId, userId, rewardPoints)
            CampEnt->>DB: assignCampaignReward(campaignId, userId, rewardPoints)
            DB-->>CampEnt: settlementResult
            CampEnt->>CampEnt: new(settlementResult)
            CampEnt-->>EscrowObs: settlementResult
        end
    end

    Worker->>DB: updateJobQueue(jobId, "completed")
```

### 5.1 Niveles de Seguridad Transaccional (ACID y Cerramiento)

| Transacción / Operación | Cerramiento (*Locking*) | Aislamiento (ANSI SQL) | Consistencia | Durabilidad | Atomicidad |
| :--- | :--- | :--- | :--- | :--- | :--- |
| **Filtro `AntiGamingRateFilter` y registro inicial (`contributions`)** | Nivel de **fila** (`INSERT` en `contributions` y `user_badges` tras consulta de cuota `< 5` pendientes en 15 min) | **Read Committed** (default PostgreSQL) | **Fuerte (Strong)** | **Síncrona / Estricta (Strict)** | Inserción ACID de la contribución en estado `pending`, otorgamiento de `FIRST_CONTRIBUTION` y encolado *zero-secrets* (R4) del job `ingest-contribution` en `job_queue`. |
| **Reclamo de trabajo en worker (`claim_job_atomic`)** | Nivel de **fila** (`FOR UPDATE SKIP LOCKED` sobre `job_queue`) | **Read Committed** (default PostgreSQL) | **Fuerte (Strong)** | **Síncrona / Estricta (Strict)** | RPC `claim_job_atomic`: asigna cada job `ingest-contribution` a un único worker sin contención ni doble procesamiento; ante fallos transitorios reintenta con backoff exponencial (`MAX_RETRIES = 3`). |
| **Aprobación RLHF y liquidación de campaña/escrow** | Nivel de **fila** (`FOR UPDATE` sobre `contributions`, `campaigns` y `escrow_holds`) | **Read Committed** (default PostgreSQL) | **Eventual (Eventual)** respecto al envío HTTP inicial; **Fuerte (Strong)** al aprobar y liquidar | **Síncrona / Estricta (Strict)** | RPCs `atomic_approve_and_record_contribution` y `atomic_settle_campaign`: transicionan estado (`approved`), registran `delta_q`, asignan recompensa y liquidan fondos en escrow atómicamente (nunca se invoca con `deltaQ = 0` falso ante error transitorio). |
| **Ingesta en grafo vectorial y evaluación RAGAS** | **Sin bloqueo BD** en PostgreSQL (escritura idempotente `MERGE` en Neo4j / upsert en Pinecone y cola ONNX concurrencia `1` en memoria) | N/A (Neo4j / Pinecone / RAM worker) | **Eventual (Eventual)** | **Síncrona / Estricta (Strict)** en Neo4j/Pinecone; **En Memoria (No Durability)** en cola ONNX | Fusión de conceptos en `Neo4jGraphDB` y persistencia de métricas en `rag_evaluation_results` como paso previo a la aprobación ACID. |

---

> [!NOTE]
> **Postcondición y Trazabilidad de Estereotipos**:
> - **`<<boundary>>`**: `ContributionViewUI`, `Database`, `Neo4jGraphDB` y `LLMJudgeAPI`.
> - **`<<interface>>`**: `IContributionFilter`, `IContributionState`, `IContributionObserver` e `IRewardStrategy`.
> - **`<<control>>`**: `control_ContribuirRLHFExperiencias` (fabricación pura), `Middleware`, `BackgroundWorker`, `AntiGamingRateFilter`, `ContentSanitizerFilter`, `PendingContributionState`, `ApprovedContributionState`, `RejectedContributionState`, `ContributionOrchestrator`, `BadgeRewardObserver`, `CampaignEscrowObserver`, `DeltaQProportionalStrategy`, `FlatContributionStrategy`, `RagExecutionContext`, `Neo4jTenantRouter`, `EmbeddingConfigResolver`, `IngestionPipelineService`, `RagasEvaluationService` y `JobQueueService`.
> - **`<<entity>>`**: `User`, `RagNode`, `Campaign`, `EscrowHold`, `Contribution` y `RagConfig`.

---

## 6. Persistencia, Infraestructura y Recursos

### Objetos de Base de Datos (Supabase PostgreSQL)
Esquemas de referencia: [DER_03_Campanas_Escrow_RLHF_RAGAS](../D_entidad_Relacion/DER_03_Campanas_Escrow_RLHF_RAGAS.md), [DER_02_Nodos_RAG_Config_Fuentes_Ingesta](../D_entidad_Relacion/DER_02_Nodos_RAG_Config_Fuentes_Ingesta.md), [DER_07_Grafo_Vectores_Neo4j](../D_entidad_Relacion/DER_07_Grafo_Vectores_Neo4j.md) y [D_Entidad_Relacion](../D_entidad_Relacion/D_Entidad_Relacion.md).

| Tipo | Objeto | Rol en CU14 |
| :--- | :--- | :--- |
| **Tabla** | `contributions` | Registra la contribución RLHF/experiencia, su estado (`pending` → `approved` / `rejected`) y el `delta_q` obtenido. |
| **Tabla** | `campaigns` / `escrow_holds` | Alojan la campaña activa del RAG, `prize_pool`, `locked_pool` y los fondos retenidos para liquidación. |
| **Tabla** | `job_queue` | Cola persistente para trabajos `ingest-contribution` con payload *zero-secrets* (R4) y reintentos exponenciales. |
| **Tabla** | `rag_nodes` / `rag_configs` | Metadatos del nodo (`top_k`, `db_engine`, `storage_tier`) y configuración de embeddings/modelo juez. |
| **Tabla** | `rag_evaluation_results` | Persiste las métricas RAGAS y el historial de evaluación asociado al cálculo de $\Delta Q$. |
| **Tabla** | `users` / `user_badges` | Identidad del contribuidor e insignias otorgadas (`FIRST_CONTRIBUTION`, `QUALITY_CONTRIBUTOR`). |
| **RPCs** | `claim_job_atomic`, `atomic_approve_and_record_contribution`, `atomic_settle_campaign` | Reclamo atómico de trabajos por el worker y aprobación/liquidación transaccional de contribuciones de campaña. |

### Infraestructura y Recursos

| Nodo (`Recursos_hardware/`) | Función en CU14 | Parámetro / Restricción Clave |
| :--- | :--- | :--- |
| **[01_Cliente_Navegador_Edge](../Recursos_hardware/01_Cliente_Navegador_Edge.md)** | Renderiza `ContributionViewUI` y consulta el progreso del trabajo asíncrono. | Polling `useAsyncJob` cada `2 s` con `refetchOnWindowFocus: true`. |
| **[02_Vercel_Edge_CDN](../Recursos_hardware/02_Vercel_Edge_CDN.md)** | Sirve la aplicación Next.js y enruta las peticiones hacia el backend. | Distribución Edge sin estado. |
| **[03_Render_Backend_API_Workers](../Recursos_hardware/03_Render_Backend_API_Workers.md)** | Ejecuta Express API, `BackgroundWorker` (`AdaptivePollScheduler` `1 s → 15 s` + `wake()`) e inferencia local ONNX (`Xenova/multilingual-e5-small` 384d). | Cola ONNX concurrencia `1` (`query > ingest > cron`); timeouts `120000 ms` (`ingest`/`cron`), `EDGE_AI_ONNX_THREADS=1`. |
| **[06_Supabase_Cloud](../Recursos_hardware/06_Supabase_Cloud.md)** | Persistencia relacional de contribuciones, campañas, escrow, insignias y `job_queue`. | Reintentos de worker: `INITIAL_RETRY_MS=5000`, `MAX_RETRY_MS=300000`, `MAX_RETRIES=3`. |
| **[04_Render_Neo4j_Community_Docker](../Recursos_hardware/04_Render_Neo4j_Community_Docker.md)** / **[07_Neo4j_AuraDB_Personal_y_BYODB](../Recursos_hardware/07_Neo4j_AuraDB_Personal_y_BYODB.md)** / **[08_Pinecone_Cloud_BYODB](../Recursos_hardware/08_Pinecone_Cloud_BYODB.md)** | Almacén vectorial multi-tenant resuelto por `Neo4jTenantRouter` para ingesta de conceptos y recuperación RAGAS. | `driverCache` LRU+TTL con *refcount*, caché `SHOW INDEXES` (`5 min`), timeout `vectorSearch` `8000 ms`. |
| **[09_Servicios_Externos_APIs](../Recursos_hardware/09_Servicios_Externos_APIs.md)** | `LLMJudgeAPI` para evaluar *Faithfulness* y *Answer Relevance* (y embeddings remotos opcionales). | Claves resueltas en runtime en el worker (R4). |
