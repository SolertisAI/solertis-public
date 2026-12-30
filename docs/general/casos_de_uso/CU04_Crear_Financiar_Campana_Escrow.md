relacionado con 
- [D_CU](../D_CU.md)
- [CU_Actor_01_Tecnico_Creador](CU_Actor_01_Tecnico_Creador.md)
- [DER_03_Campanas_Escrow_RLHF_RAGAS](../D_entidad_Relacion/DER_03_Campanas_Escrow_RLHF_RAGAS.md)
- [DER_01_Identidad_Billetera_PayPal](../D_entidad_Relacion/DER_01_Identidad_Billetera_PayPal.md)

# Arquitectura y Diseño CU04: Crear y Financiar Campaña de Recompensas en Escrow

## 1. Ficha Funcional

- **Objetivo**: Crear, financiar con bloqueo atómico de créditos en escrow, reconciliar al vencimiento, reevaluar asíncronamente con RAGAS y liquidar proporcionalmente por $\Delta Q$ las campañas de recompensas asociadas a un nodo RAG.
- **Actores**:
  - **Iniciador**: Creador / Propietario del RAG (`creator_id`) o `CampaignReconciliationService` (cron cada 5 min).
  - **Secundarios**: Supabase PostgreSQL (RPCs ACID y `financial_events_outbox`), Upstash Redis (rate limiting), `JobQueueService` / `ReevaluateCampaignWorker`, `FinancialOutboxWorker`, `RagasEvaluationService`.
- **Precondiciones**:
  - Sesión JWT válida y propiedad del nodo RAG (`ragNode.creator_id === requestorId`).
  - No existe otra campaña activa para el mismo `ragId`.
  - Saldo suficiente en `users.credits` para cubrir `prizePool`.
- **Flujo Principal**:
  1. `CampaignUI` envía `POST /api/campaigns` con `{ ragId, startDate, endDate, prizePool }`.
  2. `ipPreLimiter`, el rate limiter por usuario (`10 req / 15 min` en `POST /api/campaigns`) y `Middleware.requireAuth` validan límites y JWT; se verifica `Number.isFinite(prizePool) && prizePool > 0 && prizePool <= 10_000_000` y `startDate < endDate`.
  3. `control_GestionarCampanaEscrow` verifica propiedad del RAG, ausencia de campañas activas y crea la campaña en estado `inactive` (`InactiveCampaignState`).
  4. `LockCampaignFundsCommand` ejecuta `rpcAtomicLockCampaignFunds`, transiciona a `ActiveCampaignState` y `RagCompetitionBadgeObserver` activa `is_competition` en `RagNode`.
  5. Al expirar (`CampaignReconciliationService` cada 5 min vía `get_reconcilable_campaigns()`), transiciona a `EvaluatingCampaignState` y `ReevaluationJobObserver` encola `reevaluate-campaign` (*zero-secrets*) con `wake()`.
  6. `ReevaluateCampaignWorker` carga el contexto vía `RagExecutionContext.load(ragId)`, ejecuta `RagasEvaluationService.evaluateAndPersist`, guarda `final_evaluation_id` e invoca `ejecutarLiquidarCampana`.
  7. `DeltaQProportionalDustRefundStrategy` calcula los repartos enteros por $\Delta Q$ y el remanente (*dust*) al creador; `SettleCampaignCommand` ejecuta `rpcAtomicSettleCampaign` y despierta `FinancialOutboxWorker` (`wake()`).
  8. `EndedCampaignState` desactiva la insignia de competición y `PayoutNotificationObserver` emite las notificaciones.
- **Flujos Alternativos y Errores**:

| Condición | Comportamiento / Código |
| :--- | :--- |
| `prizePool` no finito / `<= 0` / `> 10_000_000` o `startDate >= endDate` | `400 Bad Request` (validación estricta previa al bloqueo de fondos) |
| Rate limiter por usuario excedido en `POST /api/campaigns` (`> 10 req / 15 min`) | `429 Too Many Requests` |
| Pre-limiter IP excedido (>300 req/min) | `429 Too Many Requests` antes de `authorize()` |
| Usuario distinto del creador del RAG | `403 Forbidden` |
| Saldo insuficiente en `rpcAtomicLockCampaignFunds` | Rollback (elimina campaña `inactive`) y retorna `400` / `500` |
| `evaluating` atascada 15–30 min (`reeval_retry_count < 2`) | Reintenta hasta 2 veces; luego envejece a liquidación forzada |
| Creación exitosa y fondeada | `201 Created` |

- **Postcondiciones**: Fondos bloqueados en escrow durante la campaña y liquidados atómicamente a contribuidores + reembolso de *dust* al creador al finalizar.
- **Reglas de Negocio Clave**:
  - Reparto proporcional por $\Delta Q$ con `Math.floor` y remanente (*dust*) devuelto al creador.
  - Política *Zero-Secrets* en `job_queue`: `reevaluate-campaign` solo serializa `{ campaignId, ragId }`.
  - Idempotencia de retenciones mediante `escrow_holds.idempotency_key` y outbox financiero (`financial_events_outbox`).
  - **Validación Estricta, Rate Limit y Fallo Cerrado en Escrow (Fase 3, `D07`/`D09`, 2026-12-30):** `POST /api/campaigns` exige `Number.isFinite(prizePool) && prizePool > 0 && prizePool <= 10_000_000` y `startDate < endDate` (`400`) bajo un rate limiter por usuario de **`10 req / 15 min`**. Se eliminan los fallbacks JS no atómicos en `EscrowRepository.settleHold`/`refundHold` y `EscrowReconciliationService.refundHoldFallback` (política *fail-closed* fuera de `NODE_ENV === 'test'` ante errores `42883`/`PGRST202`).

---

## 2. Contrato de Interfaz (API / Trigger)

- **Endpoints / Triggers**:
  - `POST /api/campaigns` (creación y bloqueo de fondos; rate limiter por usuario `10 req / 15 min`).
  - `POST /api/campaigns/:id/settle` (liquidación manual/forzada si aplica).
  - Triggers internos: `CampaignReconciliationService` (cada 5 min / 300 s), `JobQueueService` (`reevaluate-campaign`), `FinancialOutboxWorker` (`claim_outbox_event_atomic`, `p_batch_size=10`).
- **Entrada Clave**: `{ ragId, startDate, endDate, prizePool }`.
- **Respuestas HTTP Esperadas**:
  - `201 Created`: `{ campaign }` (en estado `active` con fondos bloqueados).
  - `400 Bad Request` / `401 Unauthorized` / `403 Forbidden` / `429 Too Many Requests` / `500 Internal Server Error`.

---

En este documento se presenta la arquitectura vigente implementada para el **Caso de Uso 04**, aplicando la arquitectura **BCE (Boundary-Control-Entity)**, el patrón GRASP de **Fabricación Pura** y los **Patrones de Diseño GoF (Gamma et al.)**:
- **`<<boundary>>`**: Interfaz de creación/gestión de campañas (`CampaignUI`) y capa de persistencia/RPCs transaccionales (`Database`).
- **`<<control>>`**: Controlador de caso de uso de fabricación pura (`control_GestionarCampanaEscrow`), estados concretos del ciclo de vida de la campaña (**State**), estrategias de cálculo de reparto (**Strategy**), observadores/comandos de reconciliación (**Observer** / **Command**), y servicios de dominio (`WalletService`, `JobQueueService`, `ReevaluateCampaignWorker`, `RagExecutionContext`, `RagasEvaluationService`).
- **`<<interface>>`**: Contratos polimórficos para los estados de campaña (`ICampaignState`), políticas de distribución (`ISettlementStrategy`) y observadores de ciclo de vida (`ICampaignLifecycleObserver`).
- **`<<entity>>`**: Entidades de dominio (`User`, `RagNode`, `Campaign`, `EscrowHold`, `Contribution`, `Transaction`, `Notification`).

---

## 3. Patrones de Diseño GoF (Gamma) Aplicados

En la implementación vigente (`control_GestionarCampanaEscrow.js` junto a `services/campaign/{CampaignStates,DeltaQProportionalDustRefundStrategy,CampaignObservers,EscrowCommands}.js`, tras el retiro del wrapper `CampaignSettlementCalculator.js` en L4), se reemplazan las comparaciones directas de strings y el método estático único por los siguientes patrones GoF:

| Patrón GoF | Categoría | Responsabilidad arquitectónica que resuelve | Aplicación en la arquitectura actual |
| :--- | :--- | :--- | :--- |
| **State** | Comportamiento | Las transiciones `inactive -> active -> evaluating -> settling -> ended` se validan con consultas SQL dispersas (`in('status', ['active', 'evaluating'])`) y strings literales en `CampaignService` y `CampaignReconciliationService`. | **`ICampaignState`** con estados concretos **`InactiveCampaignState`**, **`ActiveCampaignState`**, **`EvaluatingCampaignState`**, **`SettlingCampaignState`** y **`EndedCampaignState`**. Cada estado encapsula `canLockFunds()`, `canEvaluate()`, `canSettle()` y `transitionTo(...)`, evitando transiciones ilegales. |
| **Strategy** | Comportamiento | El antiguo `CampaignSettlementCalculator.calculate()` *(retirado en L4)* fijaba una única fórmula rígida (proporcional por `delta_q` con `Math.floor` y dust al `refund`), acoplando `CampaignService` a una sola política de incentivos. | **`ISettlementStrategy`** implementada por **`DeltaQProportionalDustRefundStrategy`** (mantiene la fórmula actual por $\Delta Q$ entero y remanente al creador), permitiendo incorporar nuevas políticas (p. ej. *Top-K* o bonos mínimos) sin modificar `control_GestionarCampanaEscrow`. |
| **Observer** | Comportamiento | `CampaignService` y `CampaignReconciliationService` ejecutan directamente efectos colaterales (actualizar `rag_nodes.is_competition`, insertar `notifications`, encolar `reevaluate-campaign`), violando el principio de responsabilidad única. | **`ICampaignLifecycleObserver`** con observadores concretos **`RagCompetitionBadgeObserver`** (actualiza `is_competition` y `competition_prize`), **`PayoutNotificationObserver`** (emite notificaciones `payout`) y **`ReevaluationJobObserver`** (encola `reevaluate-campaign` con payload *zero-secrets* `{ campaignId, ragId }` al entrar en `EvaluatingCampaignState`). |
| **Command** | Comportamiento | La reconciliación periódica de campañas y escrows expirados (`CampaignReconciliationService` y `EscrowReconciliationService`) mezcla la detección de expiración con la ejecución y reintentos de fallback. | **`IEscrowCommand`** encapsula operaciones atómicas idempotentes como **`LockCampaignFundsCommand`**, **`SettleCampaignCommand`** (que tras `rpcAtomicSettleCampaign` despierta **`FinancialOutboxWorker`** vía `wake()`) y **`RefundExpiredHoldCommand`** (con `idempotency_key` en `escrow_holds`). La detección periódica se ejecuta cada **5 min (`300 s`)** con **1 `SELECT` consolidado** en `control_GestionarCampanaEscrow` y particionado en memoria sin `.or()` PostgREST. En frontera HTTP, **`ipPreLimiter`** protege `/api` (300 req/min por IP antes de `authorize()`) y, cuando la campaña nace junto a un nodo RAG, se despierta **`RagSyncOutboxWorker`** (`wake()`). |

---

## 4. Diagrama de Clases

El diagrama mantiene una correspondencia estricta 1 a 1 con los métodos invocados en el diagrama de secuencia, integrando **Fabricación Pura** (`control_GestionarCampanaEscrow`), **State**, **Strategy**, **Observer** y **Command**.

```mermaid
classDiagram
    class CampaignUI {
        <<boundary>>
        +renderCampaignForm(ragId)
        +submitCreateCampaign(form)
        +submitSettleCampaign(campaignId)
        +showCampaignStatus(campaign)
        +showError(message)
    }

    class Database {
        <<boundary>>
        +getUser(token)
        +getRagNode(ragId)
        +getRagReferenceModel(ragId)
        +findActiveCampaigns(ragId)
        +selectCampaignsInStatuses(statuses)
        +insertCampaign(campaignData)
        +deleteCampaign(campaignId)
        +updateCampaignStatus(campaignId, status, requestorId)
        +getApprovedContributions(campaign)
        +updateRagCompetition(ragId, isComp, prizeText)
        +insertNotifications(notifications)
        +rpcAtomicLockCampaignFunds(creatorId, amount, campaignId)
        +rpcAtomicSettleCampaign(campaignId, distributions, creatorId, refund)
        +rpcAtomicCreateEscrowHold(userId, amount, ragId, desc, idempotencyKey)
        +rpcAtomicRefundEscrowHold(holdId)
    }

    class Middleware {
        <<control>>
        +ipPreLimiter(req)
        +requireAuth(req, token)
    }

    class control_GestionarCampanaEscrow {
        <<control>>
        -UUID requestorId
        -Text ragId
        -Integer prizePool
        -ISettlementStrategy settlementStrategy
        -List~ICampaignLifecycleObserver~ observers
        +ejecutarCrearCampana(ragId, startDate, endDate, prizePool, requestorId)
        +ejecutarLiquidarCampana(campaignId, requestorId)
        +reconciliarCampanasExpiradas()
        +attachObserver(observer)
        +notifyObservers(event, payload)
    }

    %% Patrón State: Ciclo de vida de la campaña
    class ICampaignState {
        <<interface>>
        +getStateName()
        +canLockFunds()
        +canEvaluate()
        +canSettle()
        +nextState(campaign, targetState)
    }

    class InactiveCampaignState {
        <<control>>
        +getStateName()
        +canLockFunds()
        +canEvaluate()
        +canSettle()
        +nextState(campaign, targetState)
    }

    class ActiveCampaignState {
        <<control>>
        +getStateName()
        +canLockFunds()
        +canEvaluate()
        +canSettle()
        +nextState(campaign, targetState)
    }

    class EvaluatingCampaignState {
        <<control>>
        +getStateName()
        +canLockFunds()
        +canEvaluate()
        +canSettle()
        +nextState(campaign, targetState)
    }

    class SettlingCampaignState {
        <<control>>
        +getStateName()
        +canLockFunds()
        +canEvaluate()
        +canSettle()
        +nextState(campaign, targetState)
    }

    class EndedCampaignState {
        <<control>>
        +getStateName()
        +canLockFunds()
        +canEvaluate()
        +canSettle()
        +nextState(campaign, targetState)
    }

    %% Patrón Strategy: Cálculo de distribución por deltaQ y dust refund
    class ISettlementStrategy {
        <<interface>>
        +calculate(prizePool, contributions)
    }

    class DeltaQProportionalDustRefundStrategy {
        <<control>>
        +calculate(prizePool, contributions)
    }

    %% Patrón Observer: Efectos colaterales desacoplados
    class ICampaignLifecycleObserver {
        <<interface>>
        +onCampaignEvent(event, payload)
    }

    class RagCompetitionBadgeObserver {
        <<control>>
        +onCampaignEvent(event, payload)
    }

    class PayoutNotificationObserver {
        <<control>>
        +onCampaignEvent(event, payload)
    }

    class ReevaluationJobObserver {
        <<control>>
        +onCampaignEvent(event, payload)
    }

    %% Patrón Command: Operaciones atómicas de Escrow
    class IEscrowCommand {
        <<interface>>
        +execute()
    }

    class LockCampaignFundsCommand {
        <<control>>
        -UUID creatorId
        -Integer amount
        -UUID campaignId
        +execute()
    }

    class SettleCampaignCommand {
        <<control>>
        -UUID campaignId
        -List distributions
        -UUID creatorId
        -Integer refund
        +execute()
    }

    class RefundExpiredHoldCommand {
        <<control>>
        -UUID holdId
        +execute()
    }

    class JobQueueService {
        <<control>>
        +enqueue(jobType, payload)
        +wake()
    }

    class FinancialOutboxWorker {
        <<control>>
        +wake()
        +processBatch()
    }

    class RagSyncOutboxWorker {
        <<control>>
        +wake()
    }

    class ReevaluateCampaignWorker {
        <<control>>
        +handleReevaluateCampaign(payload)
    }

    class RagExecutionContext {
        <<control>>
        +load(ragId, deps)
    }

    class RagasEvaluationService {
        <<control>>
        +evaluateAndPersist(ragId, neo4jConfig, evalOpts, benchmark)
        +evaluateNode(ragId, neo4jConfig, opts, benchmark)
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
        +Text id
        +UUID creator_id
        +Boolean is_competition
        +Text competition_prize
        +new(data)
        +findById(ragId)
        +getReferenceModelId(ragId)
        +updateCompetitionBadge(ragId, isComp, prizeText)
    }

    class Campaign {
        <<entity>>
        +UUID id
        +Text rag_id
        +UUID creator_id
        +UUID reference_model_id
        +Timestamptz start_date
        +Timestamptz end_date
        +Integer prize_pool
        +Integer locked_pool
        +Text status
        +new(data)
        +setState(state)
        +findActiveByRag(ragId)
        +create(campaignData)
        +delete(campaignId)
        +updateStatus(campaignId, status, requestorId)
        +lockFundsAtomic(creatorId, amount, campaignId)
        +settleAtomic(campaignId, distributions, creatorId, refund)
    }

    class EscrowHold {
        <<entity>>
        +UUID id
        +UUID user_id
        +Numeric amount
        +Text status
        +Text idempotency_key
        +Timestamptz expires_at
        +new(data)
        +createAtomic(userId, amount, ragId, desc, idempotencyKey)
        +refundAtomic(holdId)
    }

    class Contribution {
        <<entity>>
        +UUID id
        +UUID user_id
        +UUID campaign_id
        +Numeric delta_q
        +Text status
        +new(data)
        +findApprovedByCampaign(campaign)
    }

    class Transaction {
        <<entity>>
        +UUID id
        +UUID user_id
        +Text type
        +Numeric amount
        +new(data)
    }

    class Notification {
        <<entity>>
        +UUID id
        +UUID user_id
        +Text title
        +Text message
        +Text type
        +new(data)
        +createMany(notifications)
    }

    %% Relaciones de entrada
    CampaignUI ..> Middleware : envia_peticion_http
    Middleware ..> Database : autentica_jwt
    Middleware ..> RagSyncOutboxWorker : wake_ingesta_rag_inicial
    Middleware ..> control_GestionarCampanaEscrow : delega_caso_de_uso

    %% Relaciones State
    Campaign o-- ICampaignState : estado_actual
    ICampaignState <|.. InactiveCampaignState
    ICampaignState <|.. ActiveCampaignState
    ICampaignState <|.. EvaluatingCampaignState
    ICampaignState <|.. SettlingCampaignState
    ICampaignState <|.. EndedCampaignState
    control_GestionarCampanaEscrow ..> ICampaignState : valida_y_transiciona

    %% Relaciones Strategy
    control_GestionarCampanaEscrow ..> ISettlementStrategy : calcula_distribucion
    ISettlementStrategy <|.. DeltaQProportionalDustRefundStrategy

    %% Relaciones Observer
    control_GestionarCampanaEscrow o-- ICampaignLifecycleObserver : notifica
    ICampaignLifecycleObserver <|.. RagCompetitionBadgeObserver
    ICampaignLifecycleObserver <|.. PayoutNotificationObserver
    ICampaignLifecycleObserver <|.. ReevaluationJobObserver
    RagCompetitionBadgeObserver ..> RagNode : actualiza_insignia_competicion
    PayoutNotificationObserver ..> Notification : crea_notificaciones_pago
    ReevaluationJobObserver ..> JobQueueService : encola_reevaluacion
    JobQueueService ..> ReevaluateCampaignWorker : despacha_reevaluate_campaign
    ReevaluateCampaignWorker ..> RagExecutionContext : load_ragId
    ReevaluateCampaignWorker ..> RagasEvaluationService : evaluateAndPersist
    RagasEvaluationService ..> RagExecutionContext : load_ragId
    ReevaluateCampaignWorker ..> Campaign : actualiza_final_evaluation_id
    ReevaluateCampaignWorker ..> control_GestionarCampanaEscrow : ejecutarLiquidarCampana

    %% Relaciones Command
    control_GestionarCampanaEscrow ..> IEscrowCommand : ejecuta_comandos
    IEscrowCommand <|.. LockCampaignFundsCommand
    IEscrowCommand <|.. SettleCampaignCommand
    IEscrowCommand <|.. RefundExpiredHoldCommand
    LockCampaignFundsCommand ..> Campaign : lockFundsAtomic
    LockCampaignFundsCommand ..> Transaction : registra_bloqueo
    SettleCampaignCommand ..> Campaign : settleAtomic
    SettleCampaignCommand ..> Transaction : registra_liquidacion
    Campaign ..> FinancialOutboxWorker : despierta_outbox_financiero
    FinancialOutboxWorker ..> Database : claim_outbox_event_atomic
    RagSyncOutboxWorker ..> Database : claim_outbox_event_atomic
    RefundExpiredHoldCommand ..> EscrowHold : refundAtomic

    %% Relaciones de Control hacia Entidades
    control_GestionarCampanaEscrow ..> RagNode : consulta_propiedad_y_modelo
    control_GestionarCampanaEscrow ..> Campaign : instancia_y_gestiona
    control_GestionarCampanaEscrow ..> Contribution : consulta_aprobadas

    %% Relaciones de Entidades hacia Database (Boundary)
    User ..> Database : lee_y_persiste
    RagNode ..> Database : consulta_y_actualiza_competicion
    Campaign ..> Database : persiste_y_ejecuta_rpcs_campana
    EscrowHold ..> Database : ejecuta_rpcs_escrow
    Contribution ..> Database : consulta_contribuciones_aprobadas
    Transaction ..> Database : persiste_movimientos
    Notification ..> Database : inserta_notificaciones

    %% Relaciones estructurales entre Entidades
    User "1" -- "*" Campaign : patrocina
    RagNode "1" -- "*" Campaign : aloja
    Campaign "1" -- "*" Contribution : evalua
    User "1" -- "*" EscrowHold : retiene
    User "1" -- "*" Transaction : registra
    User "1" -- "*" Notification : recibe
```

---

## 5. Diagrama de Secuencia

El diagrama de secuencia muestra la orquestación mediante **`control_GestionarCampanaEscrow`**, la validación de transiciones con **`ICampaignState`** (**State**), la ejecución atómica mediante **`LockCampaignFundsCommand`** y **`SettleCampaignCommand`** (**Command**), el cálculo desacoplado vía **`DeltaQProportionalDustRefundStrategy`** (**Strategy**), la propagación de eventos a **`ICampaignLifecycleObserver`** (**Observer**) y la intermediación de las entidades (`RagNode`, `Campaign`, `Contribution`, `Notification`) frente a `Database`.

```mermaid
sequenceDiagram
    autonumber
    actor Creator as Técnico / Creador
    participant UI as "«boundary»<br/>CampaignUI"
    participant MW as "«control»<br/>Middleware"
    participant Ctrl as "«control»<br/>control_GestionarCampanaEscrow"
    participant State as "«interface»<br/>ICampaignState"
    participant LockCmd as "«control»<br/>LockCampaignFundsCommand"
    participant Strat as "«control»<br/>DeltaQProportionalDustRefundStrategy"
    participant SettleCmd as "«control»<br/>SettleCampaignCommand"
    participant ObsRag as "«control»<br/>RagCompetitionBadgeObserver"
    participant ObsNotif as "«control»<br/>PayoutNotificationObserver"
    participant ObsJob as "«control»<br/>ReevaluationJobObserver"
    participant JQ as "«control»<br/>JobQueueService"
    participant OutW as "«control»<br/>FinancialOutboxWorker"
    participant RagW as "«control»<br/>RagSyncOutboxWorker"
    participant Worker as "«control»<br/>ReevaluateCampaignWorker"
    participant ExecCtx as "«control»<br/>RagExecutionContext"
    participant RagasSvc as "«control»<br/>RagasEvaluationService"
    participant RagEnt as "«entity»<br/>RagNode"
    participant CampEnt as "«entity»<br/>Campaign"
    participant ContribEnt as "«entity»<br/>Contribution"
    participant NotifEnt as "«entity»<br/>Notification"
    participant DB as "«boundary»<br/>Database"

    %% 1. Creación y financiamiento en Escrow
    Creator->>UI: submitCreateCampaign(form)
    opt La campana nace junto al nodo RAG (POST /api/rags con limitador create-rag)
        UI->>MW: POST /api/rags + lotes edge-chunks (rateLimiters create-rag / edge-batch / ingest)
        MW->>MW: ipPreLimiter() global sobre /api: 300 req/min por IP en memoria local, ANTES de authorize()
        MW->>MW: createRagRateLimiter (prefix create-rag) -> authorize()
        MW->>DB: inserta data_sources con status = 'uploading' hasta isLastBatch = true (UNIQUE(rag_id, source_id))
        MW->>DB: rpc atomic_enqueue_ingestion_outbox(p_is_final_batch)
        MW->>RagW: wake() (drenaje inmediato, AdaptivePollScheduler 3 s -> 15 s)
        Note over DB,RagW: OrphanUploadJanitor barre cada 10 min las fuentes 'uploading' con updated_at < now() - 15 min
    end
    UI->>MW: POST /api/campaigns { ragId, startDate, endDate, prizePool } + Bearer JWT
    MW->>MW: ipPreLimiter() sobre /api (300 req/min por IP en memoria, ANTES de authorize)
    opt Pre-limiter excedido (mas de 300 req/min desde la misma IP)
        MW-->>UI: 429 Demasiadas peticiones desde esta IP
        UI-->>Creator: showError(message)
    end
    MW->>MW: requireAuth(req, token)
    MW->>MW: rateLimiter con prefijo propio (paypal en /api/paypal/create-order y /capture-order, action, create-rag)
    Note over MW: ioredis compartido de redisCache + Lua atomico (INCR y EXPIRE solo si count === 1), el prefijo aisla los contadores de cada limiter
    MW->>DB: getUser(token)
    DB-->>MW: user
    alt JWT ausente o inválido
        MW-->>UI: 401 Unauthorized
        UI-->>Creator: showError("Usuario no autenticado")
    else Autenticado
        MW->>Ctrl: ejecutarCrearCampana(ragId, startDate, endDate, prizePool, requestorId)

        Ctrl->>RagEnt: findById(ragId)
        RagEnt->>DB: getRagNode(ragId)
        DB-->>RagEnt: ragRow
        RagEnt->>RagEnt: new(ragRow)
        RagEnt-->>Ctrl: ragNode
        alt ragNode.creator_id !== requestorId
            Ctrl-->>UI: 403 Forbidden
            UI-->>Creator: showError("Solo el creador del RAG puede iniciar una campaña")
        else Ownership verificado
            Ctrl->>CampEnt: findActiveByRag(ragId)
            CampEnt->>DB: findActiveCampaigns(ragId)
            DB-->>CampEnt: activeCampaigns[]
            CampEnt-->>Ctrl: activeCampaigns[]
            alt Ya existe una campaña activa para el RAG
                Ctrl-->>UI: 409 Conflict ("Ya existe una campaña activa para este RAG")
                UI-->>Creator: showError("Conflicto: campaña activa existente")
            else Sin campaña activa
                Ctrl->>RagEnt: getReferenceModelId(ragId)
                RagEnt->>DB: getRagReferenceModel(ragId)
                DB-->>RagEnt: referenceModelId
                RagEnt-->>Ctrl: referenceModelId
                Ctrl->>CampEnt: create({ ragId, requestorId, prizePool, status: "inactive", referenceModelId })
                CampEnt->>DB: insertCampaign({ ragId, requestorId, prizePool, status: "inactive", referenceModelId })
                DB-->>CampEnt: campaignRow
                CampEnt->>CampEnt: new(campaignRow)
                CampEnt->>CampEnt: setState(InactiveCampaignState)
                CampEnt-->>Ctrl: campaign

                rect rgb(240, 248, 255)
                    Note over Ctrl,DB: Patrones State + Command: Bloqueo Atómico de Fondos vía Campaign
                    Ctrl->>State: canLockFunds()
                    State-->>Ctrl: true
                    Ctrl->>LockCmd: execute()
                    LockCmd->>CampEnt: lockFundsAtomic(requestorId, prizePool, campaignId)
                    CampEnt->>DB: rpcAtomicLockCampaignFunds(requestorId, prizePool, campaignId)
                    alt Saldo insuficiente en billetera
                        DB-->>CampEnt: { success: false, code: "INSUFFICIENT_CREDITS" }
                        CampEnt-->>LockCmd: throw InsufficientCreditsError
                        LockCmd-->>Ctrl: throw InsufficientCreditsError
                        Ctrl->>CampEnt: delete(campaignId)
                        CampEnt->>DB: deleteCampaign(campaignId)
                        DB-->>CampEnt: deleted
                        CampEnt-->>Ctrl: deleted
                        Ctrl-->>UI: 402 Payment Required ("Saldo insuficiente en billetera")
                    else Fallo técnico RPC
                        DB-->>CampEnt: { success: false }
                        CampEnt-->>LockCmd: throw Error
                        LockCmd-->>Ctrl: throw Error
                        Ctrl->>CampEnt: delete(campaignId)
                        CampEnt->>DB: deleteCampaign(campaignId)
                        DB-->>CampEnt: deleted
                        CampEnt-->>Ctrl: deleted
                        Ctrl-->>UI: 400 / 500 Error
                    else Fondos bloqueados
                        DB-->>CampEnt: { success: true, locked_amount }
                        CampEnt-->>LockCmd: { success: true, locked_amount }
                        LockCmd-->>Ctrl: lockResult
                        Ctrl->>State: nextState(CampEnt, ActiveCampaignState)
                        State->>CampEnt: setState(ActiveCampaignState)
                    end
                end

                rect rgb(245, 255, 245)
                    Note over Ctrl,DB: Patrón Observer: Activación de insignia de competición vía RagNode
                    Ctrl->>Ctrl: notifyObservers("CAMPAIGN_ACTIVATED", { ragId, prizePool })
                    Ctrl->>ObsRag: onCampaignEvent("CAMPAIGN_ACTIVATED", payload)
                    ObsRag->>RagEnt: updateCompetitionBadge(ragId, true, prizePool)
                    RagEnt->>DB: updateRagCompetition(ragId, true, prizePool)
                    DB-->>RagEnt: updatedRagRow
                    RagEnt->>RagEnt: new(updatedRagRow)
                    RagEnt-->>ObsRag: ragNode
                end

                Ctrl-->>UI: 201 Created { campaign }
                UI-->>Creator: showCampaignStatus(campaign)
            end
        end
    end

    %% 2. Transición a evaluación asíncrona por reconciliación
    rect rgb(255, 250, 240)
        Note over Ctrl,DB: Transición active -> evaluating (CampaignReconciliationService cada 5 min / 300 s con 1 SELECT consolidado)
        Ctrl->>Ctrl: reconciliarCampanasExpiradas()
        Ctrl->>DB: rpc get_reconcilable_campaigns() (1 RPC consolida los 3 SELECT anteriores)
        opt Fallback si la RPC get_reconcilable_campaigns() no responde
        Ctrl->>DB: selectCampaignsInStatuses(['active', 'scheduled', 'evaluating']) (1 solo SELECT + filtro JS disjunto)
        end
        DB-->>Ctrl: campaigns[]
        opt Rama 2: evaluating atascada 15-30 min con reeval_retry_count < MAX_REEVAL_RETRIES (2)
            Ctrl->>DB: touchUpdatedAt(campaignId, now, { reeval_retry_count: retry + 1 })
            Ctrl->>Ctrl: notifyObservers("CAMPAIGN_EVALUATING", { campaignId, ragId, retry: true })
            Note over Ctrl: al agotar los 2 reintentos no se refresca updated_at y la campana envejece hacia la Rama 3 (liquidacion forzada)
        end
        Ctrl->>State: canEvaluate()
        State-->>Ctrl: true
        Ctrl->>State: nextState(CampEnt, EvaluatingCampaignState)
        State->>CampEnt: setState(EvaluatingCampaignState)
        Ctrl->>CampEnt: updateStatus(campaignId, "evaluating", null)
        CampEnt->>DB: updateCampaignStatus(campaignId, "evaluating", null)
        DB-->>CampEnt: evaluatingCampRow
        CampEnt->>CampEnt: new(evaluatingCampRow)
        CampEnt-->>Ctrl: campaign
        Ctrl->>Ctrl: notifyObservers("CAMPAIGN_EVALUATING", { campaignId, ragId })
        Ctrl->>ObsJob: onCampaignEvent("CAMPAIGN_EVALUATING", { campaignId, ragId })
        Note over ObsJob,JQ: Zero-secrets en job_queue: solo { campaignId, ragId }, sin credenciales Neo4j ni API keys
        ObsJob->>JQ: enqueue("reevaluate-campaign", { campaignId, ragId })
        JQ->>JQ: wake() (drenaje inmediato, AdaptivePollScheduler 1 s -> 15 s, locks expirados cada 60 s)
    end

    %% 2b. Ejecución del Worker reevaluate-campaign (Zero-Secrets + Multi-Tenant)
    rect rgb(248, 244, 255)
        Note over JQ,RagasSvc: Worker reevaluate-campaign: contexto multi-tenant y 0 queries extra vía RagExecutionContext (R1/M5)
        JQ->>Worker: handleReevaluateCampaign({ campaignId, ragId })
        Worker->>ExecCtx: load(ragId, { required: true })
        ExecCtx-->>Worker: ctx { dbEngine, storeCredentials (multi-tenant Neo4j), rag (top_k), config (reference_model_id) }
        Worker->>RagasSvc: evaluateAndPersist(ragId, neo4jConfig, { topK: ctx.rag.top_k, evaluationModelId: ctx.config.reference_model_id }, benchmark)
        RagasSvc->>RagasSvc: evaluateNode(ragId, neo4jConfig, opts, benchmark)
        Note right of RagasSvc: Resuelve inferenceKey + judgeKey + judgeProvider<br/>y embeddings (priority: 'cron' en cola LLMHelper)<br/>en runtime desde BD cifrada (zero-secrets)
        RagasSvc-->>Worker: { evaluationResultId, deltaQ }
        Worker->>DB: update campaigns.final_evaluation_id = evaluationResultId
        Worker->>Ctrl: ejecutarLiquidarCampana(campaignId, null)
    end

    %% 3. Liquidación final (Strategy + Command + Observer; disparada por worker o manualmente vía POST /api/campaigns/:id/settle)
    opt Liquidación manual/forzada por HTTP (POST /api/campaigns/:id/settle)
        Creator->>UI: submitSettleCampaign(campaignId)
        UI->>MW: POST /api/campaigns/:id/settle + Bearer JWT
        MW->>MW: ipPreLimiter(req) y requireAuth(req, token)
        alt JWT inválido / sin ownership / estado no liquidable
            MW-->>UI: 401 Unauthorized / 403 Forbidden / 409 Conflict
        else Autorizado y estado liquidable
            MW->>Ctrl: ejecutarLiquidarCampana(campaignId, requestorId)
        end
    end
    Ctrl->>Ctrl: ejecutarLiquidarCampana(campaignId, requestorId)
    Ctrl->>State: canSettle()
    State-->>Ctrl: true
    Ctrl->>CampEnt: updateStatus(campaignId, "settling", requestorId)
    CampEnt->>DB: updateCampaignStatus(campaignId, "settling", requestorId)
    DB-->>CampEnt: settlingCampRow
    CampEnt->>CampEnt: new(settlingCampRow)
    CampEnt-->>Ctrl: campaign
    Ctrl->>State: nextState(CampEnt, SettlingCampaignState)
    State->>CampEnt: setState(SettlingCampaignState)
    Ctrl->>ContribEnt: findApprovedByCampaign(CampEnt)
    ContribEnt->>DB: getApprovedContributions(CampEnt)
    DB-->>ContribEnt: contribRows[]
    ContribEnt->>ContribEnt: new(contribRows)
    ContribEnt-->>Ctrl: contributions

    rect rgb(240, 248, 255)
        Note over Ctrl,DB: Patrones Strategy + Command: Cálculo por ΔQ y Liquidación Atómica vía Campaign
        Ctrl->>Strat: calculate(prizePool, contributions)
        Strat-->>Ctrl: { distributions, refund, totalAllocated }
        Ctrl->>SettleCmd: execute()
        SettleCmd->>CampEnt: settleAtomic(campaignId, distributions, creatorId, refund)
        CampEnt->>DB: rpcAtomicSettleCampaign(campaignId, distributions, creatorId, refund)
        DB-->>CampEnt: { success: true }
        CampEnt->>OutW: wake() (CampaignRepository.rpcAtomicSettleCampaign, tras el INSERT en financial_events_outbox)
        OutW->>OutW: processBatch() -> claim_outbox_event_atomic p_batch_size=10
        opt hadWork (claimed > 0)
            Note over OutW: drenaje inmediato al intervalo minimo de 5 s
        end
        Note over OutW: en reposo el AdaptivePollScheduler aplica backoff acotado 5 s -> 30 s, wake() es no-op si el worker no esta iniciado o esta pausado
        CampEnt-->>SettleCmd: { success: true }
        SettleCmd-->>Ctrl: settlementResult
        Ctrl->>State: nextState(CampEnt, EndedCampaignState)
        State->>CampEnt: setState(EndedCampaignState)
    end

    rect rgb(245, 255, 245)
        Note over Ctrl,DB: Patrón Observer: Limpieza de competición (RagNode) y notificaciones (Notification)
        Ctrl->>Ctrl: notifyObservers("CAMPAIGN_ENDED", { ragId, distributions })
        Ctrl->>ObsRag: onCampaignEvent("CAMPAIGN_ENDED", { ragId })
        ObsRag->>RagEnt: updateCompetitionBadge(ragId, false, null)
        RagEnt->>DB: updateRagCompetition(ragId, false, null)
        DB-->>RagEnt: endedRagRow
        RagEnt->>RagEnt: new(endedRagRow)
        RagEnt-->>ObsRag: ragNode
        Ctrl->>ObsNotif: onCampaignEvent("CAMPAIGN_ENDED", { distributions })
        ObsNotif->>NotifEnt: createMany(notifications)
        NotifEnt->>DB: insertNotifications(notifications)
        DB-->>NotifEnt: notifRows[]
        NotifEnt->>NotifEnt: new(notifRows)
        NotifEnt-->>ObsNotif: createdNotifications
    end
```

### 5.1 Niveles de Seguridad Transaccional (ACID y Cerramiento)

| Transacción / Operación | Cerramiento (*Locking*) | Aislamiento (ANSI SQL) | Consistencia | Durabilidad | Atomicidad |
| :--- | :--- | :--- | :--- | :--- | :--- |
| **Bloqueo de fondos de campaña** (`atomic_lock_campaign_funds` sobre `users`, `campaigns`, `transactions`) | Nivel de **fila** (`SELECT ... FOR UPDATE` ordenado por `id` sobre billetera y campaña) | **Read Committed** (default PostgreSQL) | **Fuerte (Strong)** | **Síncrona / Estricta (Strict)** (WAL PostgreSQL) | **Atómica (RPC)**: descuenta `users.credits`, fija `locked_pool` y registra asiento en `transactions` en 1 transacción; ante fallo, compensación elimina la campaña `inactive`. |
| **Liquidación proporcional por $\Delta Q$ y *dust*** (`atomic_settle_campaign` sobre `campaigns`, `users`, `transactions`, `financial_events_outbox`) | Nivel de **fila** (`SELECT ... FOR UPDATE` ordenado por `id` en cuentas de contribuidores y creador para evitar *deadlocks*) | **Read Committed** | **Fuerte (Strong)** en saldos/ledger; **Eventual (Eventual)** en proyección de eventos vía `financial_events_outbox` | **Síncrona / Estricta (Strict)** (WAL PostgreSQL) | **Atómica (RPC)**: abona repartos + reembolso de *dust*, cierra campaña (`ended`) e inserta evento en `financial_events_outbox` todo-o-nada. |
| **Retenciones y reembolsos de escrow** (`atomic_create_escrow_hold`, `atomic_refund_escrow_hold`) | Nivel de **fila** (`SELECT ... FOR UPDATE` + índice `UNIQUE` en `escrow_holds.idempotency_key`) | **Read Committed** | **Fuerte (Strong)** | **Síncrona / Estricta (Strict)** (WAL PostgreSQL) | **Atómica e idempotente (RPC)**: evita doble débito o doble reembolso ante reintentos concurrentes. Sin fallbacks JS no atómicos en `EscrowRepository.settleHold`/`refundHold` ni `EscrowReconciliationService.refundHoldFallback` (*fail-closed* fuera de `NODE_ENV === 'test'` + `42883`/`PGRST202`). |
| **Reconciliación y drenaje Outbox** (`get_reconcilable_campaigns`, `claim_outbox_event_atomic`, `job_queue`) | Nivel de **fila** (`SELECT ... FOR UPDATE SKIP LOCKED` al reclamar lotes `p_batch_size = 10` en `FinancialOutboxWorker` y `JobQueueService`) | **Read Committed** | **Eventual (Eventual)** (outbox financiero y reevaluación asíncrona) | **Síncrona / Estricta (Strict)** (WAL PostgreSQL) | **Atómica por lote/job**: cada evento/job se reclama una sola vez sin bloqueo mutuo entre workers. |
| **Pre-limitador y rate limiters HTTP** (`ipPreLimiter`, `create-rag`, `action`, `paypal`) | **Sin bloqueo BD** (script Lua atómico `INCR` + `EXPIRE` en Redis / memoria local) | N/A (No SQL) | **Eventual (Eventual)** (TTL ventana fija) | **En Memoria (No Durability)** (Upstash `Eviction: ON` / LRU local) | **Atómica por comando**: evaluación e incremento en 1 RTT Lua. |

---

> [!NOTE]
> **Postcondición y Trazabilidad de Estereotipos**:
> - **`<<boundary>>`**: `CampaignUI` y `Database` (tablas `campaigns`, `escrow_holds`, `contributions`, `transactions`, `notifications`, `rag_nodes` y RPCs `atomic_lock_campaign_funds`, `atomic_settle_campaign`, `atomic_create_escrow_hold`, `atomic_refund_escrow_hold`).
> - **`<<interface>>`**: `ICampaignState`, `ISettlementStrategy`, `ICampaignLifecycleObserver` e `IEscrowCommand`.
> - **`<<control>>`**: `control_GestionarCampanaEscrow` (fabricación pura), `Middleware` (`ipPreLimiter`, `requireAuth`), `InactiveCampaignState`, `ActiveCampaignState`, `EvaluatingCampaignState`, `SettlingCampaignState`, `EndedCampaignState`, `DeltaQProportionalDustRefundStrategy`, `RagCompetitionBadgeObserver`, `PayoutNotificationObserver`, `ReevaluationJobObserver`, `LockCampaignFundsCommand`, `SettleCampaignCommand`, `RefundExpiredHoldCommand`, `JobQueueService`, `FinancialOutboxWorker`, `RagSyncOutboxWorker`, `ReevaluateCampaignWorker`, `RagExecutionContext` y `RagasEvaluationService`.
> - **`<<entity>>`**: `User`, `RagNode`, `Campaign`, `EscrowHold`, `Contribution`, `Transaction` y `Notification`.

---

## 6. Persistencia, Infraestructura y Recursos

- **Tablas y RPCs principales**:
  - Tablas: `campaigns`, `escrow_holds`, `contributions`, `transactions`, `notifications`, `rag_nodes`, `financial_events_outbox` y `job_queue`.
  - RPCs / Funciones: `atomic_lock_campaign_funds`, `atomic_settle_campaign`, `atomic_create_escrow_hold`, `atomic_refund_escrow_hold`, `get_reconcilable_campaigns` y `claim_outbox_event_atomic`.
  - Referencias de modelo de datos: [DER_03_Campanas_Escrow_RLHF_RAGAS](../D_entidad_Relacion/DER_03_Campanas_Escrow_RLHF_RAGAS.md), [DER_01_Identidad_Billetera_PayPal](../D_entidad_Relacion/DER_01_Identidad_Billetera_PayPal.md), [D_Entidad_Relacion](../D_entidad_Relacion/D_Entidad_Relacion.md).

- **Infraestructura y Recursos**:

| Capa / Servicio | Rol en CU04 | Parámetro / Restricción clave | Referencia |
| :--- | :--- | :--- | :--- |
| **Navegador (Edge)** | Formulario de creación/fondeo de campaña y visualización de estado. | Envía `POST /api/campaigns` con JWT. | [01_Cliente_Navegador_Edge](../Recursos_hardware/01_Cliente_Navegador_Edge.md) |
| **Render Backend** | Ejecuta `control_GestionarCampanaEscrow`, `CampaignReconciliationService`, `ReevaluateCampaignWorker` y `FinancialOutboxWorker`. | `ipPreLimiter` 300 req/min; reconciliación cada 300 s (1 `SELECT` consolidado); `AdaptivePollScheduler` (1 s $\to$ 15 s en `JobQueueService`, 5 s $\to$ 30 s en `FinancialOutboxWorker`). | [03_Render_Backend_API_Workers](../Recursos_hardware/03_Render_Backend_API_Workers.md), [DS_Borde_HTTP_y_RateLimit](../diagramas_de_secuencia/DS_Borde_HTTP_y_RateLimit.md), [DS_Cola_Trabajos_y_Outbox](../diagramas_de_secuencia/DS_Cola_Trabajos_y_Outbox.md) |
| **Upstash Redis** | Rate limiting atómico por usuario/ruta mediante script Lua sobre `ioredis`. | Prefijos aislados (`create-rag`, `action`, `paypal`). | [05_Upstash_Redis](../Recursos_hardware/05_Upstash_Redis.md) |
| **Supabase PG** | Ejecuta RPCs ACID de bloqueo/liquidación de escrow, outbox financiero y cola `job_queue`. | `claim_outbox_event_atomic` (`p_batch_size=10`), `MAX_REEVAL_RETRIES = 2`. | [06_Supabase_Cloud](../Recursos_hardware/06_Supabase_Cloud.md) |
| **Neo4j / Pinecone + APIs LLM** | Reevaluación RAGAS al cierre de campaña (`RagasEvaluationService`). | Embeddings con `priority: 'cron'` en cola `LLMHelper` y credenciales vía `RagExecutionContext.load`. | [DER_07_Grafo_Vectores_Neo4j](../D_entidad_Relacion/DER_07_Grafo_Vectores_Neo4j.md) |
