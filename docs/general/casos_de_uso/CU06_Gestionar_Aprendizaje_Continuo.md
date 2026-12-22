relacionado con 
- [D_CU](../D_CU.md)
- [CU_Actor_01_Tecnico_Creador](CU_Actor_01_Tecnico_Creador.md)
- [CU02_Ingestar_Fuentes](CU02_Ingestar_Fuentes.md)
- [DER_04_Aprendizaje_Continuo_Utility_Ledger](../D_entidad_Relacion/DER_04_Aprendizaje_Continuo_Utility_Ledger.md)
- [DER_07_Grafo_Vectores_Neo4j](../D_entidad_Relacion/DER_07_Grafo_Vectores_Neo4j.md)

# Arquitectura y Diseño CU06: Gestionar Aprendizaje Continuo (Utility Ledger, Señales y Promoción)

## 1. Ficha Funcional

- **Objetivo**: Registrar observaciones de inferencia, extraer señales de utilidad S1–S8, acumular evidencia en el Utility Ledger, ejecutar el ciclo nocturno de consolidación/poda y embudo de novedad F1–F7, y permitir al propietario aprobar, podar, deshacer decisiones o promover/descartar ítems pendientes con recompensas E3.
- **Actores**:
  - **Iniciador**: Propietario del RAG (`creator_id`) desde `UtilityPanelUI`, o `BackgroundWorker` (ciclo nocturno).
  - **Secundarios**: Supabase PostgreSQL (`observation_records`, `utility_signals`, `utility_ledger_entries`, `utility_decisions`, `pending_knowledge_items`, `rag_sync_outbox`), Upstash Redis (`actionRateLimiter`), Neo4j (`Neo4jGraphDB`), `LLMJudgeAPI`, `RagSyncOutboxWorker`.
- **Precondiciones**:
  - Sesión JWT válida y propiedad del nodo RAG (`verifyOwnership`) para endpoints de UI.
  - Configuración de utilidad inicializada en `rag_configs.advanced`.
- **Flujo Principal**:
  1. `ObservationRecorderService` persiste la observación y notifica a `SignalExtractionObserver` (`SignalRepository.createBatch` $\to$ `rpcAtomicUpsertUtilitySignals` en 1 RTT) y `LedgerAccumulationObserver`.
  2. En el ciclo nocturno (`ejecutarCicloNocturno`), `UtilityLedgerService` solicita veredictos S5 a `LLMJudgeAPI`, recalcula quórum y genera decisiones en `UtilityDecision`.
  3. `CaptureFunnelService.runCaptureFunnel` extrae enunciados y evalúa la puerta de novedad F2 (`_isNovel`) usando `RagExecutionContext.fromLoaded(rag, fullConfig)` (0 queries extra) y `vectorSearchNovelty` en Neo4j.
  4. Los enunciados novedosos sin PII se crean en `PendingKnowledgeItem` con estado `PendingUntestedState`.
  5. Desde `UtilityPanelUI`, el creador configura parámetros (`PATCH /api/rags/:id/utility-config`), aprueba/poda o deshace decisiones (`DecisionCommandInvoker` con `ConsolidateDecisionCommand` / `PruneDecisionCommand`), o promueve/descarta ítems (`PendingUntestedState` $\to$ `PromotedItemState` / `DiscardedItemState`).
  6. Al promover, se encola en `rag_sync_outbox` (`p_is_final_batch = true`) y se despierta `RagSyncOutboxWorker.wake()`; posteriormente `ExpansionRewardsService` liquida recompensas E3 confirmadas.
- **Flujos Alternativos y Errores**:

| Condición | Comportamiento / Código |
| :--- | :--- |
| JWT inválido o sin propiedad del RAG | `401 Unauthorized` / `403 Forbidden` |
| Límite de acciones excedido (`actionRateLimiter`) | `429 Too Many Requests` |
| `SystemHealthGovernor` en `CRITICAL` durante F2 `_isNovel` | `LLMHelper` rechaza con `SYSTEM_CRITICAL_DEFERRED` (`503`); F2 opera *fail-open* (`true`) |
| Decisión deshecha fuera de `utilityUndoWindowDays` | Rechazo de reversión |
| Ítem ya promovido o descartado | Transición bloqueada por `IPendingItemState` |

- **Postcondiciones**: Señales consolidadas en 1 RTT, ledger actualizado, decisiones ejecutadas/revertidas con trazabilidad y conocimiento confirmado sincronizado hacia Neo4j vía outbox.
- **Reglas de Negocio Clave**:
  - `SignalRepository.createBatch` agrupa señales en 1 RTT vía `atomic_upsert_utility_signals(p_signals)`.
  - En F2 (`_isNovel`), se vectoriza con `role="query"`, `priority="cron"` y umbral coseno `0.92` para `e5-*` (`0.90` por defecto).
  - La promoción encola con `p_is_final_batch = true` (ya en estado `'syncing'`) para drenaje inmediato en `RagSyncOutboxWorker`.

---

## 2. Contrato de Interfaz (API / Trigger)

- **Endpoints / Triggers**:
  - `PATCH /api/rags/:id/utility-config`
  - `POST /api/rags/:id/utility/approve` | `/prune/apply` | `/undo` (`actionRateLimiter`, clave por IP `ratelimit:action:<ip>`, **20 acciones / min**)
  - `POST /api/rags/:id/pending/:pendingId/promote` | `/discard`
  - Triggers internos: `ObservationRecorderService` (post-inferencia), `BackgroundWorker` (ciclo nocturno), `RagSyncOutboxWorker`.
- **Entrada Clave**: `{ updates }` (config), `{ decisionId }` (aprobar/podar/deshacer), `{ pendingId }` (promover/descartar).
- **Respuestas HTTP Esperadas**:
  - `200 OK`: Configuración, decisión o ítem actualizado.
  - `400 Bad Request` / `401 Unauthorized` / `403 Forbidden` / `429 Too Many Requests`.

---

En este documento se presenta la arquitectura vigente implementada para el **Caso de Uso 06**, integrando la arquitectura **BCE (Boundary-Control-Entity)**, el patrón GRASP de **Fabricación Pura** y los **Patrones de Diseño GoF (Gamma et al.)**:
- **`<<boundary>>`**: Pantallas de administración del panel de utilidad (`UtilityPanelUI`), base de datos relacional (`Database`), motor de grafos (`Neo4jGraphDB`) y servicio LLM externo (`LLMJudgeAPI`).
- **`<<control>>`**: Controlador de caso de uso de fabricación pura (`control_GestionarAprendizajeContinuo`), observadores de captura y señales, invocador y comandos de decisión de utilidad, estados del ciclo de vida de ítems pendientes, resolución unificada de contexto/credenciales en runtime (`RagExecutionContext`, `Neo4jTenantRouter`, `EmbeddingConfigResolver`) y servicios de dominio (`UtilityConfigService`, `UtilityLedgerService`, `CaptureFunnelService`, `ExpansionRewardsService`).
- **`<<interface>>`**: Abstracciones polimórficas para observadores de observaciones (`IObservationObserver`), comandos reversibles de decisión (`IUtilityCommand`) y estados de ítems pendientes (`IPendingItemState`).
- **`<<entity>>`**: Entidades de dominio responsables del estado persistente (`RagNode`, `RagConfig`, `ObservationRecord`, `UtilitySignal`, `UtilityLedgerEntry`, `UtilityDecision`, `PendingKnowledgeItem`).

---

## 3. Patrones de Diseño GoF (Gamma) Aplicados

En la implementación actual, la captura de observaciones, la extracción de señales S1–S8 y su acumulación en el ledger dependen de consultas periódicas acopladas; las decisiones de consolidación/poda mutan estados con condicionales directos; y el ciclo de vida de `PendingKnowledgeItem` se maneja con strings sueltos (`untested`, `confirmed`, `discarded`). Se aplican los siguientes patrones GoF:

| Patrón GoF | Categoría | Responsabilidad arquitectónica que resuelve | Aplicación en la arquitectura actual |
| :--- | :--- | :--- | :--- |
| **Observer** | Comportamiento | La captura de observaciones (`ObservationRecorderService`), la extracción de señales (`SignalExtractionService`) y la acumulación en el libro mayor (`UtilityLedgerService`) están desarticuladas mediante polling nocturno y llamadas directas acopladas. | **`IObservationObserver`** suscrito a `ObservationRecorderService` (`attachObserver()`, `notifyObservers()`). Los observadores **`SignalExtractionObserver`** y **`LedgerAccumulationObserver`** reaccionan al evento `onObservationRecorded(observation)` para derivar S1–S8 y acumular evidencia atómica en `UtilityLedgerEntry` de forma desacoplada. |
| **Command** | Comportamiento | `UtilityLedgerService` implementa `approveDecision()`, `applyPruneDecision()` y `undoDecision()` con lógica repetida de validación de estado, actualización de `ux_state` y cálculo de ventana de deshacer. | **`IUtilityCommand`** (`execute()`, `undo()`) implementado por **`ConsolidateDecisionCommand`** y **`PruneDecisionCommand`**, coordinados por **`DecisionCommandInvoker`**. Encapsula la acción sobre `UtilityDecision` y `UtilityLedgerEntry`, guarda el `restore_payload` y soporta reversión segura dentro de `utilityUndoWindowDays`. |
| **State** | Comportamiento | `CaptureFunnelService` y `PendingItemRepository` gestionan el ciclo de vida de `PendingKnowledgeItem` (`pending`/`untested` $\to$ `promoted`/`confirmed` o `discarded`) mediante strings crudos sin validar transiciones inválidas. | **`IPendingItemState`** (`getStateName()`, `promote(item, validatorId)`, `discard(item)`) implementado por **`PendingUntestedState`**, **`PromotedItemState`** y **`DiscardedItemState`**. Solo `PendingUntestedState` permite transicionar hacia `PromotedItemState` o `DiscardedItemState`, evitando re-promociones o descartes inconsistentes; al promover, se encola en `rag_sync_outbox` (`p_is_final_batch = true`) y se despierta **`RagSyncOutboxWorker`** (`wake()`). |
| **Facade / Factory Method** | Estructural / Creacional | La Puerta de Novedad F2 (`CaptureFunnelService._isNovel`) y los workers nocturnos necesitaban resolver credenciales multi-tenant de Neo4j y configuración de embeddings (incluidos modelos locales `edge-ai`) sin repetir consultas a BD ni descifrado manual. | **`RagExecutionContext.fromLoaded(rag, fullConfig)`** (0 queries adicionales sobre el `rag` y `fullConfig` precargados) delega en **`Neo4jTenantRouter`** (`buildCredentials(dbEngine, config, rag)` para `aura_personal`, `render_community` y `byodb`, con `driverCache` LRU+TTL con *refcount*) y **`EmbeddingConfigResolver`** (`resolveEmbeddingSpec` fijando `Xenova/multilingual-e5-small` 384d como único modelo Edge AI activo; 768d/`bge-small`/`nomic-embed` retirados) para que `CaptureFunnelService` (y `ConceptMergeService`) vectoricen con `role: 'query'` y **`priority: 'cron'`** explícito en la cola serializada de `LLMHelper`, consultando `dato_embeddings` en F2 con umbral de similitud `0.92` para modelos `e5-*` frente a `0.90` estándar (M3). |

---

## 4. Diagrama de Clases

El diagrama mantiene una correspondencia estricta 1 a 1 con los métodos invocados en el diagrama de secuencia, integrando **Observer**, **Command** y **State** bajo el controlador de fabricación pura `control_GestionarAprendizajeContinuo`.

```mermaid
classDiagram
    class UtilityPanelUI {
        <<boundary>>
        +renderUtilityPanel(panelData)
        +updateUtilityConfig(updates)
        +clickApproveOrPrune(decisionId)
        +clickUndoDecision(decisionId)
        +clickPromoteOrDiscard(pendingId)
        +showNotification(message)
    }

    class Database {
        <<boundary>>
        +getUser(token)
        +verifyOwnership(ragId, userId)
        +insertObservationRecord(record)
        +rpcAtomicUpsertUtilitySignals(p_signals)
        +accumulateLedgerEvidence(evidence)
        +upsertLedgerEntry(entry)
        +insertUtilityDecision(decision)
        +updateUtilityDecision(decisionId, updates)
        +insertPendingItem(item)
        +updatePendingItem(pendingId, updates)
        +executeAtomicExpansionReward(userId, cents, confirmationId)
    }

    class Neo4jGraphDB {
        <<boundary>>
        +vectorSearchNovelty(storeCredentials, embedding, ragId, statement)
    }

    class LLMJudgeAPI {
        <<boundary>>
        +judgeObservation(observation, config)
        +extractStatements(content, modelCfg)
    }

    class Middleware {
        <<control>>
        +requireAuth(req, token)
        +actionRateLimiter(req)
        +verifyOwnership(ragId, userId)
    }

    class BackgroundWorker {
        <<control>>
        +enqueueNightlyJobs(ragId)
        +processJob(jobType, ragId)
    }

    class control_GestionarAprendizajeContinuo {
        <<control>>
        -String ragId
        -String actorUserId
        -Object utilityConfig
        +registrarObservacion(result, ctx, ragId)
        +ejecutarCicloNocturno(ragId)
        +actualizarConfiguracion(ragId, userId, updates)
        +ejecutarDecisionUtilidad(ragId, decisionId, actionType, userId)
        +deshacerDecisionUtilidad(ragId, decisionId, userId)
        +gestionarPendiente(ragId, pendingId, operation, userId)
    }

    %% Patrón Observer: Captura -> Señales -> Ledger
    class ObservationRecorderService {
        <<control>>
        -List~IObservationObserver~ observers
        +attachObserver(observer)
        +recordObservation(result, ctx, ragId)
        +notifyObservers(observation)
    }

    class IObservationObserver {
        <<interface>>
        +onObservationRecorded(observation)
    }

    class SignalExtractionObserver {
        <<control>>
        +onObservationRecorded(observation)
        +extractSignalsS1toS8(observation)
    }

    class SignalRepository {
        <<control>>
        +createBatch(signals)
    }

    class LedgerAccumulationObserver {
        <<control>>
        +onObservationRecorded(observation)
        +accumulateToLedger(signals)
    }

    %% Patrón Command: Decisiones Reversibles de Utilidad
    class DecisionCommandInvoker {
        <<control>>
        +runCommand(command)
        +undoCommand(command)
    }

    class IUtilityCommand {
        <<interface>>
        +execute()
        +undo()
    }

    class ConsolidateDecisionCommand {
        <<control>>
        -UtilityDecision decision
        -UtilityLedgerEntry entry
        +execute()
        +undo()
    }

    class PruneDecisionCommand {
        <<control>>
        -UtilityDecision decision
        -UtilityLedgerEntry entry
        -Object restorePayload
        +execute()
        +undo()
    }

    %% Patrón State: Ciclo de Vida de PendingKnowledgeItem
    class IPendingItemState {
        <<interface>>
        +getStateName()
        +promote(item, validatorId)
        +discard(item)
    }

    class PendingUntestedState {
        <<control>>
        +getStateName()
        +promote(item, validatorId)
        +discard(item)
    }

    class PromotedItemState {
        <<control>>
        +getStateName()
        +promote(item, validatorId)
        +discard(item)
    }

    class DiscardedItemState {
        <<control>>
        +getStateName()
        +promote(item, validatorId)
        +discard(item)
    }

    %% Servicios de Dominio
    class UtilityConfigService {
        <<control>>
        +getConfig(ragId, userId)
        +updateConfig(ragId, userId, updates)
    }

    class UtilityLedgerService {
        <<control>>
        +syncBenchmarkState(ragId)
        +recountQuorum(ragId)
        +consolidateAndPrune(ragId)
    }

    class CaptureFunnelService {
        <<control>>
        +runCaptureFunnel(ragId)
        +_isNovel(rag, fullConfig, ragId, statement, config)
    }

    class PendingQueuePurger {
        <<control>>
        +run(options)
    }

    %% Fachada unificada de contexto, ruteo multi-tenant y embeddings (F2 y workers)
    class RagExecutionContext {
        <<control>>
        +fromLoaded(rag, fullConfig)
        +load(ragId)
    }

    class Neo4jTenantRouter {
        <<control>>
        +buildCredentials(dbEngine, config, rag)
        +resolveCredentials(dbEngine, config, rag)
        +normalizeTier(rawTier, config)
    }

    class EmbeddingConfigResolver {
        <<control>>
        +resolveEmbeddingSpec(config, rag)
    }

    class ExpansionRewardsService {
        <<control>>
        +payConfirmed(ragId)
        +isIndependentValidation(item)
    }

    class RagSyncOutboxWorker {
        <<control>>
        +wake()
    }

    %% Entidades
    class RagNode {
        <<entity>>
        +String id
        +String db_engine
        +String storage_tier
        +new(data)
        +findByIdForInference(ragId)
        +verifyOwnership(ragId, userId)
    }

    class RagConfig {
        <<entity>>
        +UUID id
        +String rag_id
        +JSONB advanced
        +new(data)
        +findByRagId(ragId)
        +updateAdvanced(ragId, updates)
    }

    class ObservationRecord {
        <<entity>>
        +UUID id
        +String rag_id
        +UUID user_id
        +String session_id
        +JSONB payload
        +String status
        +new(data)
        +create(record)
    }

    class UtilitySignal {
        <<entity>>
        +UUID id
        +UUID observation_id
        +String signal_key
        +String polarity
        +Numeric weight
        +new(data)
        +createBatch(signals)
    }

    class UtilityLedgerEntry {
        <<entity>>
        +UUID id
        +String rag_id
        +String item_id
        +Numeric pos_weighted
        +Numeric neg_weighted
        +String ux_state
        +String benchmark_state
        +new(data)
        +accumulateEvidence(evidence)
        +upsertEntry(entry)
    }

    class UtilityDecision {
        <<entity>>
        +UUID id
        +String rag_id
        +String item_id
        +String action
        +String status
        +JSONB restore_payload
        +DateTime expires_at
        +new(data)
        +create(decision)
        +updateStatus(decisionId, updates)
    }

    class PendingKnowledgeItem {
        <<entity>>
        +UUID id
        +String rag_id
        +UUID user_id
        +String content
        +String status
        +IPendingItemState state
        +new(data)
        +create(item)
        +setState(state)
        +updateStatus(pendingId, updates)
        +payExpansionReward(userId, cents, confirmationId)
    }

    %% Relaciones de Entrada y Orquestación
    UtilityPanelUI ..> Middleware : envia_peticion_http
    Middleware ..> Database : verifica_jwt
    Middleware ..> RagNode : verifica_ownership
    Middleware ..> control_GestionarAprendizajeContinuo : delega_operacion
    BackgroundWorker ..> control_GestionarAprendizajeContinuo : dispara_ciclo_nocturno

    %% Relaciones Observer
    control_GestionarAprendizajeContinuo ..> ObservationRecorderService : registra_observacion
    ObservationRecorderService o-- IObservationObserver : notifica
    IObservationObserver <|.. SignalExtractionObserver
    IObservationObserver <|.. LedgerAccumulationObserver
    ObservationRecorderService ..> ObservationRecord : persiste_observacion
    SignalExtractionObserver ..> SignalRepository : delega_lote_senales
    SignalRepository ..> UtilitySignal : instancia_lote
    SignalRepository ..> Database : rpc_atomic_upsert_utility_signals
    LedgerAccumulationObserver ..> UtilityLedgerEntry : acumula_evidencia

    %% Relaciones Command
    control_GestionarAprendizajeContinuo ..> DecisionCommandInvoker : invoca_decision
    DecisionCommandInvoker o-- IUtilityCommand : ejecuta_o_deshace
    IUtilityCommand <|.. ConsolidateDecisionCommand
    IUtilityCommand <|.. PruneDecisionCommand
    ConsolidateDecisionCommand ..> UtilityDecision : actualiza_decision
    ConsolidateDecisionCommand ..> UtilityLedgerEntry : actualiza_ledger
    PruneDecisionCommand ..> UtilityDecision : actualiza_decision
    PruneDecisionCommand ..> UtilityLedgerEntry : actualiza_ledger

    %% Relaciones State
    control_GestionarAprendizajeContinuo ..> CaptureFunnelService : delega_embudo_y_pendientes
    CaptureFunnelService ..> PendingKnowledgeItem : gestiona_ciclo_vida
    PendingKnowledgeItem o-- IPendingItemState : estado_actual
    IPendingItemState <|.. PendingUntestedState
    IPendingItemState <|.. PromotedItemState
    IPendingItemState <|.. DiscardedItemState
    CaptureFunnelService ..> RagNode : precarga_rag_f2
    CaptureFunnelService ..> RagConfig : precarga_fullConfig_f2
    CaptureFunnelService ..> RagExecutionContext : construye_ctx_fromLoaded
    RagExecutionContext ..> Neo4jTenantRouter : resuelve_storeCredentials
    RagExecutionContext ..> EmbeddingConfigResolver : resuelve_embedding_spec
    CaptureFunnelService ..> Neo4jGraphDB : verifica_novedad_f2
    CaptureFunnelService ..> LLMJudgeAPI : extrae_enunciados

    %% Otros Servicios
    control_GestionarAprendizajeContinuo ..> UtilityConfigService : gestiona_config
    control_GestionarAprendizajeContinuo ..> UtilityLedgerService : consolida_nocturno
    control_GestionarAprendizajeContinuo ..> ExpansionRewardsService : liquida_recompensas
    control_GestionarAprendizajeContinuo ..> RagSyncOutboxWorker : wake_outbox_promocion
    RagSyncOutboxWorker ..> Database : claim_outbox_event_atomic
    UtilityConfigService ..> RagNode : verifica_ownership
    UtilityConfigService ..> RagConfig : actualiza_advanced
    UtilityLedgerService ..> UtilityLedgerEntry : sincroniza_ledger
    UtilityLedgerService ..> UtilityDecision : genera_decisiones
    UtilityLedgerService ..> LLMJudgeAPI : solicita_veredicto_s5
    ExpansionRewardsService ..> PendingKnowledgeItem : liquida_recompensa_confirmada

    %% Relaciones de Entidades hacia Database
    RagNode ..> Database : consulta_ownership
    RagConfig ..> Database : persiste_y_consulta
    ObservationRecord ..> Database : persiste_observacion
    UtilitySignal ..> Database : persiste_senales
    UtilityLedgerEntry ..> Database : acumula_y_persiste
    UtilityDecision ..> Database : persiste_y_actualiza
    PendingKnowledgeItem ..> Database : persiste_y_liquida

    %% Relaciones Estructurales entre Entidades
    RagNode "1" *-- "1" RagConfig : configura
    RagNode "1" -- "*" ObservationRecord : registra
    ObservationRecord "1" -- "*" UtilitySignal : deriva
    UtilitySignal "*" -- "1" UtilityLedgerEntry : alimenta
    UtilityLedgerEntry "1" -- "*" UtilityDecision : origina
    RagNode "1" -- "*" PendingKnowledgeItem : cola_expansion
```

---

## 5. Diagrama de Secuencia

El diagrama de secuencia refleja el flujo desacoplado mediante **Observer** (captura $\to$ señales $\to$ ledger), la ejecución y reversión de decisiones mediante **Command** (`ConsolidateDecisionCommand` / `PruneDecisionCommand`), y la máquina de estados **State** sobre `PendingKnowledgeItem` (`PendingUntestedState` $\to$ `PromotedItemState` / `DiscardedItemState`).

```mermaid
sequenceDiagram
    autonumber
    actor Tec as Propietario del RAG (Modo Técnico)
    participant UI as "«boundary»<br/>UtilityPanelUI"
    participant MW as "«control»<br/>Middleware"
    participant Worker as "«control»<br/>BackgroundWorker"
    participant Outbox as "«control»<br/>RagSyncOutboxWorker"
    participant Ctrl as "«control»<br/>control_GestionarAprendizajeContinuo"
    participant ObsRec as "«control»<br/>ObservationRecorderService"
    participant SigObs as "«control»<br/>SignalExtractionObserver"
    participant LedObs as "«control»<br/>LedgerAccumulationObserver"
    participant Invoker as "«control»<br/>DecisionCommandInvoker"
    participant Cmd as "«interface»<br/>IUtilityCommand"
    participant State as "«interface»<br/>IPendingItemState"
    participant CfgSvc as "«control»<br/>UtilityConfigService"
    participant LedgerSvc as "«control»<br/>UtilityLedgerService"
    participant FunnelSvc as "«control»<br/>CaptureFunnelService"
    participant Ctx as "«control»<br/>RagExecutionContext"
    participant Router as "«control»<br/>Neo4jTenantRouter"
    participant EmbRes as "«control»<br/>EmbeddingConfigResolver"
    participant RewSvc as "«control»<br/>ExpansionRewardsService"
    participant DB as "«boundary»<br/>Database"
    participant Neo4j as "«boundary»<br/>Neo4jGraphDB"
    participant LLM as "«boundary»<br/>LLMJudgeAPI"
    participant RagEnt as "«entity»<br/>RagNode"
    participant CfgEnt as "«entity»<br/>RagConfig"
    participant ObsEnt as "«entity»<br/>ObservationRecord"
    participant SigRepo as "«control»<br/>SignalRepository"
    participant SigEnt as "«entity»<br/>UtilitySignal"
    participant LedgerEnt as "«entity»<br/>UtilityLedgerEntry"
    participant DecEnt as "«entity»<br/>UtilityDecision"
    participant PendEnt as "«entity»<br/>PendingKnowledgeItem"

    %% Fase 1: Patrón Observer (Captura -> Señales -> Ledger)
    rect rgb(240, 248, 255)
        Note over Ctrl,LedgerEnt: Patrón Observer: Captura, Extracción de Señales y Acumulación
        Ctrl->>ObsRec: recordObservation(result, ctx, ragId)
        ObsRec->>ObsEnt: create(record)
        ObsEnt->>DB: insertObservationRecord(record)
        DB-->>ObsEnt: obsRow
        ObsEnt->>ObsEnt: new(obsRow)
        ObsEnt-->>ObsRec: ObsEnt
        ObsRec->>ObsRec: notifyObservers(ObsEnt)
        ObsRec->>SigObs: onObservationRecorded(ObsEnt)
        SigObs->>SigObs: extractSignalsS1toS8(ObsEnt)
        SigObs->>SigRepo: createBatch(signals)
        SigRepo->>DB: rpcAtomicUpsertUtilitySignals(p_signals) (1 RTT)
        DB-->>SigRepo: sigRows
        SigRepo->>SigEnt: new(sigRows)
        SigEnt-->>SigRepo: persistedSignals
        SigRepo-->>SigObs: persistedSignals
        ObsRec->>LedObs: onObservationRecorded(ObsEnt)
        LedObs->>LedObs: accumulateToLedger(signals)
        LedObs->>LedgerEnt: accumulateEvidence(evidence)
        LedgerEnt->>DB: accumulateLedgerEvidence(evidence)
        DB-->>LedgerEnt: ok
        LedgerEnt-->>LedObs: ok
    end

    %% Fase 2: Ciclo Nocturno (Juez, Consolidación y Embudo)
    rect rgb(245, 255, 245)
        Note over Worker,PendEnt: Procesamiento Nocturno: Juez S5, Consolidación y Embudo F1-F7
        Worker->>Ctrl: ejecutarCicloNocturno(ragId)
        Ctrl->>LedgerSvc: syncBenchmarkState(ragId)
        LedgerSvc->>LLM: judgeObservation(observation, config)
        LLM-->>LedgerSvc: verdicts S5
        Ctrl->>LedgerSvc: recountQuorum(ragId)
        LedgerSvc->>LedgerEnt: upsertEntry(entry)
        LedgerEnt->>DB: upsertLedgerEntry(entry)
        DB-->>LedgerEnt: ledgerRow
        LedgerEnt->>LedgerEnt: new(ledgerRow)
        LedgerEnt-->>LedgerSvc: ledgerEntry
        Ctrl->>LedgerSvc: consolidateAndPrune(ragId)
        LedgerSvc->>DecEnt: create(decision)
        DecEnt->>DB: insertUtilityDecision(decision)
        DB-->>DecEnt: decRow
        DecEnt->>DecEnt: new(decRow)
        DecEnt-->>LedgerSvc: DecEnt

        Ctrl->>FunnelSvc: runCaptureFunnel(ragId)
        FunnelSvc->>RagEnt: findByIdForInference(ragId)
        RagEnt-->>FunnelSvc: rag { db_engine, storage_tier }
        FunnelSvc->>CfgEnt: findByRagId(ragId)
        CfgEnt-->>FunnelSvc: fullConfig
        FunnelSvc->>LLM: extractStatements(content, modelCfg)
        LLM-->>FunnelSvc: statements
        Note over FunnelSvc,Neo4j: Puerta de Novedad F2 (_isNovel): 0 queries extra vía RagExecutionContext.fromLoaded, vectoriza con role="query", priority="cron" en LLMHelper y umbral coseno 0.92 para e5-* (0.90 defecto)
        Note over FunnelSvc,LLM: Fase 1: CaptureFunnelService y ConceptMergeService encolan en la cola ONNX de concurrencia 1 (query > ingest > cron, timeout 120 s en cron, single-flight inFlightEmbeddings), único Edge Xenova/multilingual-e5-small (384d), bge/nomic con removed: true
        Note over FunnelSvc,Neo4j: Fase 1: si SystemHealthGovernor está en CRITICAL, LLMHelper rechaza la tarea cron con SYSTEM_CRITICAL_DEFERRED (503) y el gate de novedad opera fail-open (devuelve true) sin bloquear la captura
        FunnelSvc->>Ctx: fromLoaded(rag, fullConfig)
        Ctx->>Router: buildCredentials(dbEngine, fullConfig, rag)
        Router-->>Ctx: storeCredentials (aura_personal | render_community | byodb)
        Ctx->>EmbRes: resolveEmbeddingSpec(fullConfig, rag)
        EmbRes-->>Ctx: embeddingSpec (edge-ai Xenova/multilingual-e5-small 384d o remoto)
        Ctx-->>FunnelSvc: ctx { storeCredentials, embedding }
        FunnelSvc->>Neo4j: vectorSearchNovelty(ctx.storeCredentials, embedding, ragId, statement)
        Note right of Neo4j: driverCache LRU+TTL con refcount, caché SHOW INDEXES (5 min) y timeout 8000 ms en vectorSearch
        Neo4j-->>FunnelSvc: noveltyScore
        opt Novedoso y sin PII
            FunnelSvc->>PendEnt: create(item)
            PendEnt->>DB: insertPendingItem(item)
            DB-->>PendEnt: pendRow
            PendEnt->>PendEnt: new(pendRow)
            PendEnt-->>FunnelSvc: PendEnt
            PendEnt->>PendEnt: setState(PendingUntestedState)
        end
    end

    %% Fase 3: Configuración y Patrón Command para Decisiones
    rect rgb(255, 250, 240)
        Note over Tec,DecEnt: Patrón Command: Aplicación y Reversión de Decisiones
        Tec->>UI: Modifica parámetros de utilidad (updateUtilityConfig)
        UI->>MW: PATCH /api/rags/:id/utility-config + Bearer JWT
        MW->>MW: requireAuth(req, token)
        MW->>DB: getUser(token)
        DB-->>MW: user
        alt JWT ausente o inválido
            MW-->>UI: 401 Unauthorized
        else Autenticado
            MW->>Ctrl: actualizarConfiguracion(ragId, userId, updates)
            Ctrl->>CfgSvc: updateConfig(ragId, userId, updates)
            CfgSvc->>RagEnt: verifyOwnership(ragId, userId)
            RagEnt->>DB: verifyOwnership(ragId, userId)
            DB-->>RagEnt: isOwner
            RagEnt-->>CfgSvc: isOwner
            alt No es propietario del RAG (!isOwner)
                CfgSvc-->>Ctrl: error(403)
                Ctrl-->>UI: 403 Forbidden
            else Propietario verificado
                CfgSvc->>CfgEnt: updateAdvanced(ragId, updates)
                CfgEnt->>DB: findByRagId(ragId)
                DB-->>CfgEnt: cfgRow
                CfgEnt->>CfgEnt: new(cfgRow)
                CfgEnt-->>CfgSvc: configSanitizada
                CfgSvc-->>Ctrl: configSanitizada
                Ctrl-->>UI: showNotification("Configuración actualizada")
            end
        end

        alt Aprueba consolidación o aplica poda
            Tec->>UI: Pulsa aprobar o podar (clickApproveOrPrune)
            UI->>MW: POST /api/rags/:id/utility/approve (o /prune/apply)
            MW->>MW: requireAuth(req, token) y actionRateLimiter(req) (ventana fija atómica por IP, clave ratelimit:action:<ip>, 20 acciones / min)
            alt JWT inválido / sin ownership / cuota excedida (>20 acciones/min por IP)
                MW-->>UI: 401 Unauthorized / 403 Forbidden / 429 Too Many Requests
            else Autorizado y dentro de cuota
                MW->>Ctrl: ejecutarDecisionUtilidad(ragId, decisionId, actionType, userId)
                Ctrl->>Invoker: runCommand(Cmd)
                Invoker->>Cmd: execute()
                Cmd->>DecEnt: updateStatus(decisionId, { status: "executed" })
                DecEnt->>DB: updateUtilityDecision(decisionId, { status: "executed" })
                DB-->>DecEnt: updatedDecRow
                DecEnt->>DecEnt: new(updatedDecRow)
                DecEnt-->>Cmd: decisionEjecutada
                Cmd-->>Invoker: decisionEjecutada
                Invoker-->>Ctrl: decisionEjecutada
                Ctrl-->>UI: showNotification("Decisión ejecutada")
            end
        else Deshace decisión dentro de ventana
            Tec->>UI: Pulsa deshacer (clickUndoDecision)
            UI->>MW: POST /api/rags/:id/utility/undo
            MW->>MW: requireAuth(req, token) y actionRateLimiter(req) (clave ratelimit:action:<ip>, 20 acciones / min)
            alt Cuota excedida (>20 acciones/min por IP)
                MW-->>UI: 429 Too Many Requests
            else Cuota disponible
                MW->>Ctrl: deshacerDecisionUtilidad(ragId, decisionId, userId)
                Ctrl->>Invoker: undoCommand(Cmd)
                Invoker->>Cmd: undo()
                Cmd->>DecEnt: updateStatus(decisionId, { status: "undone" })
                DecEnt->>DB: updateUtilityDecision(decisionId, { status: "undone" })
                DB-->>DecEnt: restoredDecRow
                DecEnt->>DecEnt: new(restoredDecRow)
                DecEnt-->>Cmd: decisionRevertida
                Cmd-->>Invoker: decisionRevertida
                Invoker-->>Ctrl: decisionRevertida
                Ctrl-->>UI: showNotification("Decisión revertida")
            end
        end
    end

    %% Fase 4: Patrón State para Promoción/Descarte y Recompensas E3
    rect rgb(248, 240, 255)
        Note over Tec,PendEnt: Patrón State: Transición de PendingKnowledgeItem y Recompensa E3
        Tec->>UI: Promueve o descarta ítem (clickPromoteOrDiscard)
        UI->>MW: POST /api/rags/:id/pending/:pendingId/promote (o /discard)
        MW->>Ctrl: gestionarPendiente(ragId, pendingId, operation, userId)
        alt operation === "promote"
            Ctrl->>State: promote(PendEnt, userId, opts) (pre-vectoriza con Embedder role='passage' y valida BYOK)
            State->>DB: rpc atomic_transition_pending_item(p_new_status='confirmed', p_validated_by=userId)
            DB-->>State: { status: 'confirmed', state_version }
            State->>PendEnt: setState(PromotedItemState)
            Ctrl->>DB: rpc atomic_enqueue_ingestion_outbox(p_is_final_batch = true, Zero-Secrets R4)
            Ctrl->>Outbox: ragSyncOutboxWorker.wake() (wake-on-enqueue, arranque ~0 ms)
            Note over Outbox,DB: Fase 0/2: RagSyncOutboxWorker usa AdaptivePollScheduler (3 s -> 15 s en reposo) y claim_outbox_event_atomic retiene eventos de fuentes data_sources en status 'uploading', la promoción se encola con p_is_final_batch = true, es decir ya en estado 'syncing'
        else operation === "discard"
            Ctrl->>State: discard(PendEnt, userId, opts)
            State->>DB: rpc atomic_transition_pending_item(p_new_status='discarded', p_validated_by=userId)
            DB-->>State: { status: 'discarded', state_version }
            State->>PendEnt: setState(DiscardedItemState)
        end
        Ctrl-->>UI: showNotification("Ítem actualizado")

        Worker->>Ctrl: ejecutarCicloNocturno(ragId) (incl. PendingQueuePurger: expireBefore + evictOverLimit, respeta CU23)
        Ctrl->>RewSvc: payConfirmed(ragId) (filtra reward_paid_at IS NULL vía idx_pending_knowledge_unpaid_confirmed)
        RewSvc->>RewSvc: isIndependentValidation(item) (lee columna SQL validated_by || provenance.validated_by)
        opt Validación independiente confirmada
            RewSvc->>PendEnt: payExpansionReward(userId, cents, confirmationId)
            PendEnt->>DB: executeAtomicExpansionReward(userId, cents, confirmationId) + sella reward_paid_at
            DB-->>PendEnt: rewardResult
            PendEnt-->>RewSvc: rewardResult
        end
    end
```

### 5.1 Niveles de Seguridad Transaccional (ACID y Cerramiento)

| Transacción / Operación | Cerramiento (*Locking*) | Aislamiento (ANSI SQL) | Consistencia | Durabilidad | Atomicidad |
| :--- | :--- | :--- | :--- | :--- | :--- |
| **Upsert en lote de señales S1–S8** (`atomic_upsert_utility_signals` en `utility_signals`) | Nivel de **fila** (*row locks* e índice `UNIQUE` de deduplicación de señal) | **Read Committed** (default PostgreSQL) | **Fuerte (Strong)** | **Síncrona / Estricta (Strict)** (WAL PostgreSQL) | **Atómica (1 RTT RPC)**: `atomic_upsert_utility_signals(p_signals)` persiste o actualiza el lote completo de señales en una sola transacción. |
| **Ejecución y reversión de decisiones de utilidad** (`atomic_execute_utility_decision`, `atomic_undo_utility_decision` en `utility_decisions` y `utility_ledger_entries`) | Nivel de **fila** (`SELECT ... FOR UPDATE` sobre `utility_decisions` y `utility_ledger_entries`) | **Read Committed** | **Fuerte (Strong)** | **Síncrona / Estricta (Strict)** (WAL PostgreSQL) | **Atómica (RPC)**: valida estado/ventana `utilityUndoWindowDays`, guarda/aplica `restore_payload` y sincroniza `ux_state` en una sola transacción ACID. |
| **Transición de ítems pendientes y promoción** (`atomic_transition_pending_item` + `atomic_enqueue_ingestion_outbox`) | Nivel de **fila** con **bloqueo optimista por `state_version`** en `pending_knowledge_items` (`FOR UPDATE SKIP LOCKED` al drenar outbox) | **Read Committed** | **Fuerte (Strong)** en PG; **Eventual (Eventual)** hacia Neo4j vía `rag_sync_outbox` (`p_is_final_batch = true`) | **Síncrona / Estricta (Strict)** (WAL PostgreSQL y Neo4j) | **Atómica por transición**: `atomic_transition_pending_item` impide doble promoción/descarte concurrente; al promover, encola en `rag_sync_outbox` y despierta `RagSyncOutboxWorker`. |
| **Liquidación de recompensa E3** (`atomic_expansion_reward` sobre `users`, `transactions`, `pending_knowledge_items`) | Nivel de **fila** (`SELECT ... FOR UPDATE` en billetera e ítem confirmado + filtro `reward_paid_at IS NULL`) | **Read Committed** | **Fuerte (Strong)** | **Síncrona / Estricta (Strict)** (WAL PostgreSQL) | **Atómica e idempotente (RPC)**: acredita recompensa al contribuidor y sella `reward_paid_at` en una sola transacción ACID. |
| **Captura de observaciones** (`observation_records`) | Nivel de **fila** (`INSERT` sin bloqueo previo) | **Read Committed** | **Eventual (Eventual)** (procesamiento asíncrono de señales/ciclo nocturno) | **Asíncrona / Relajada (Relaxed)** (registro *best-effort* desacoplado del *hot-path*) | **Atómica por registro**: inserción individual; fallos no bloquean el flujo principal de inferencia. |
| **Limitador de acciones** (`actionRateLimiter` en Upstash Redis, `ratelimit:action:<ip>`) | **Sin bloqueo BD** (script Lua atómico `INCR` + `EXPIRE` en Redis) | N/A (No SQL) | **Eventual (Eventual)** (TTL 60 s) | **En Memoria (No Durability)** (Upstash `Eviction: ON`) | **Atómica por comando**: 20 acciones/min por IP en 1 RTT Lua. |

---

> [!NOTE]
> **Postcondición y Trazabilidad de Estereotipos**:
> - **`<<boundary>>`**: `UtilityPanelUI`, `Database`, `Neo4jGraphDB` y `LLMJudgeAPI`.
> - **`<<interface>>`**: `IObservationObserver`, `IUtilityCommand` y `IPendingItemState`.
> - **`<<control>>`**: `control_GestionarAprendizajeContinuo` (fabricación pura), `Middleware`, `BackgroundWorker`, `RagSyncOutboxWorker`, `ObservationRecorderService`, `SignalExtractionObserver`, `SignalRepository`, `LedgerAccumulationObserver`, `DecisionCommandInvoker`, `ConsolidateDecisionCommand`, `PruneDecisionCommand`, `PendingUntestedState`, `PromotedItemState`, `DiscardedItemState`, `UtilityConfigService`, `UtilityLedgerService`, `CaptureFunnelService`, `PendingQueuePurger`, `RagExecutionContext`, `Neo4jTenantRouter`, `EmbeddingConfigResolver` y `ExpansionRewardsService`.
> - **`<<entity>>`**: `RagNode`, `RagConfig`, `ObservationRecord`, `UtilitySignal`, `UtilityLedgerEntry`, `UtilityDecision` y `PendingKnowledgeItem`.

---

## 6. Persistencia, Infraestructura y Recursos

- **Tablas y RPCs principales**:
  - Tablas: `rag_nodes`, `rag_configs` (`advanced`), `observation_records`, `utility_signals`, `utility_ledger_entries`, `utility_decisions`, `pending_knowledge_items` y `rag_sync_outbox`.
  - RPCs / Funciones: `atomic_upsert_utility_signals` (1 RTT vía `SignalRepository.createBatch`), `atomic_enqueue_ingestion_outbox`, `claim_outbox_event_atomic` y `execute_atomic_expansion_reward`.
  - Referencias de modelo de datos: [DER_04_Aprendizaje_Continuo_Utility_Ledger](../D_entidad_Relacion/DER_04_Aprendizaje_Continuo_Utility_Ledger.md), [DER_07_Grafo_Vectores_Neo4j](../D_entidad_Relacion/DER_07_Grafo_Vectores_Neo4j.md), [D_Entidad_Relacion](../D_entidad_Relacion/D_Entidad_Relacion.md).

- **Infraestructura y Recursos**:

| Capa / Servicio | Rol en CU06 | Parámetro / Restricción clave | Referencia |
| :--- | :--- | :--- | :--- |
| **Navegador (Edge)** | Panel de utilidad, aprobación/poda/reversión de decisiones y promoción/descarte de ítems pendientes. | Ventana de reversión configurable (`utilityUndoWindowDays`). | [01_Cliente_Navegador_Edge](../Recursos_hardware/01_Cliente_Navegador_Edge.md) |
| **Render Backend** | Ejecuta `ObservationRecorderService`, ciclo nocturno, `DecisionCommandInvoker`, `CaptureFunnelService` y `RagSyncOutboxWorker`. | `AdaptivePollScheduler` (`3 s -> 15 s` + `wake()` en outbox); cola ONNX `priority: 'cron'`. | [03_Render_Backend_API_Workers](../Recursos_hardware/03_Render_Backend_API_Workers.md), [DS_Cola_Trabajos_y_Outbox](../diagramas_de_secuencia/DS_Cola_Trabajos_y_Outbox.md) |
| **Upstash Redis** | Contabiliza ventana fija atómica por IP para `actionRateLimiter` (clave `ratelimit:action:<ip>`). | **20 acciones / min por IP** sobre `ioredis` compartido. | [05_Upstash_Redis](../Recursos_hardware/05_Upstash_Redis.md), [DS_Borde_HTTP_y_RateLimit](../diagramas_de_secuencia/DS_Borde_HTTP_y_RateLimit.md) |
| **Supabase PG** | Persiste observaciones, señales (`atomic_upsert_utility_signals`), ledger, decisiones, ítems pendientes y outbox. | 1 RTT para lote de señales en `SignalRepository.createBatch()` (con fallback ante códigos PostgreSQL `42883` / `PGRST202` / `42P10`); outbox con `p_is_final_batch = true` en promoción. | [06_Supabase_Cloud](../Recursos_hardware/06_Supabase_Cloud.md) |
| **Neo4j / Pinecone** | Búsqueda vectorial de novedad F2 (`_isNovel`) sobre `dato_embeddings` y sincronización de ítems promovidos. | Umbral coseno `0.92` para `e5-*` (`0.90` defecto), `driverCache` LRU+TTL con *refcount*, timeout `8000 ms`. | [DER_07_Grafo_Vectores_Neo4j](../D_entidad_Relacion/DER_07_Grafo_Vectores_Neo4j.md) |
| **APIs LLM** | Veredicto juez S5 y extracción de enunciados en el embudo F1–F7. | Si `SystemHealthGovernor` está en `CRITICAL`, `LLMHelper` devuelve `SYSTEM_CRITICAL_DEFERRED` y F2 opera *fail-open*. | [03_Render_Backend_API_Workers](../Recursos_hardware/03_Render_Backend_API_Workers.md) |
