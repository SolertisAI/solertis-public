relacionado con
- [D_CU](../D_CU.md)
- [CU_Actor_05_Usuario_General](CU_Actor_05_Usuario_General.md)
- [DER_01_Identidad_Billetera_PayPal](../D_entidad_Relacion/DER_01_Identidad_Billetera_PayPal.md)
- [D_Despliegue_Global](../D_Despliegue_Global.md)

# Arquitectura y Diseño CU20: Recargar Saldo con Pasarela PayPal

En este documento se presenta la arquitectura vigente implementada para el **Caso de Uso 20**, aplicando el patrón GRASP de **Fabricación Pura**, la arquitectura **BCE (Boundary-Control-Entity)** y los **Patrones de Diseño GoF (Gamma et al.)**:
- **`<<boundary>>`**: Pantalla de recarga (`PaymentGatewayPageUI`), pasarela externa de PayPal (`PayPalAPIv2`) y persistencia relacional (`Database`).
- **`<<control>>`**: Controlador de caso de uso de fabricación pura (`control_RecargarSaldoPayPal`), procesador abstracto de pagos (**Template Method**), adaptador de pasarela (**Strategy/Bridge**), decorador de auditoría (**Decorator**) y estados de orden (**State**).
- **`<<interface>>`**: Abstracción de pasarela de pago (`IPaymentGateway`) y estado de orden (`IPaymentOrderState`).
- **`<<entity>>`**: Entidades del dominio (`User`, `PayPalPayment`, `Transaction`, `AuditLog`).

---

## 1. Ficha Funcional

| Campo | Especificación |
| :--- | :--- |
| **Identificador** | `CU20` |
| **Nombre** | Recargar Saldo con Pasarela PayPal |
| **Objetivo** | Permitir a un usuario autenticado adquirir créditos en su billetera de plataforma mediante una orden de pago en PayPal REST v2, garantizando liquidación idempotente (síncrona vía frontend o asíncrona vía webhook), asiento contable en ledger y otorgamiento automático de insignia de patrocinador cuando aplique. |
| **Actores Iniciadores** | - **Usuario Autenticado** (`[CU_Actor_05_Usuario_General](CU_Actor_05_Usuario_General.md)`) desde `PaymentGatewayPageUI`.<br>- **PayPalAPIv2** (actor externo asíncrono mediante webhook server-to-server). |
| **Actores Secundarios** | - **PayPalAPIv2** (creación, autorización en modal y captura REST v2).<br>- **Supabase PostgreSQL** (`users`, `paypal_payments`, `transactions`, `user_badges`, `audit_logs`, `financial_events_outbox`).<br>- **Upstash Redis** (rate limiting distribuido por operación e identidad). |
| **Precondiciones** | 1. El usuario posee una sesión JWT válida verificada por `Middleware.requireAuth` (para creación y captura desde frontend).<br>2. El monto solicitado (`amount`) supera la validación de rango/paquete en `control_RecargarSaldoPayPal.validarMonto()`.<br>3. Para liquidación vía webhook, la firma criptográfica de PayPal (`verifyWebhookSignature`) debe ser válida. |

### Flujo Principal
1. El usuario selecciona un paquete o monto de recarga en `PaymentGatewayPageUI` y solicita `POST /api/paypal/create-order`.
2. `Middleware` aplica `ipPreLimiter` (300 req/min en memoria), `createOrderLimiter` (15 req / 15 min) y `requireAuth`.
3. `control_RecargarSaldoPayPal.ejecutarCrearOrden()` valida el monto y delega en `AuditedPaymentGatewayDecorator` → `PayPalGatewayStrategy.createGatewayOrder()`.
4. `PayPalAPIv2` crea la orden y retorna `{ id, status: "CREATED" }`; el controlador persiste `PayPalPayment` en estado `CreatedOrderState` y responde `201 Created`.
5. El usuario aprueba el cargo en el modal de PayPal y el frontend dispara `POST /api/paypal/capture-order` con `{ orderId }` (en paralelo o respaldo, PayPal puede enviar webhook a `POST /api/paypal/webhook`).
6. `PayPalPaymentProcessor.settlePayment()` consulta `PayPalPayment`, verifica idempotencia mediante `IPaymentOrderState.canCapture()`, ejecuta la captura en `PayPalAPIv2` (si proviene de frontend) y registra auditoría vía `AuditedPaymentGatewayDecorator`.
7. `WalletService.deposit()` acredita los créditos en `User` y crea el asiento tipo `"deposit"` en `Transaction`; `BadgeService` otorga la insignia si corresponde; `IPaymentOrderState.markCaptured()` transiciona la orden a `CapturedOrderState` y despierta `financialOutboxWorker.wake()`.

### Flujos Alternativos y Errores

| Código HTTP | Condición | Comportamiento |
| :--- | :--- | :--- |
| **`200 OK` (Idempotente)** | La orden ya se encuentra en `CapturedOrderState` (`canCapture() === false`) por doble clic o carrera entre frontend y webhook. | `PayPalPaymentProcessor` omite la recarga duplicada y retorna `{ alreadyCaptured: true }`. |
| **`400 Bad Request`** | Monto inválido/negativo, `orderId` ausente, `currency !== 'USD'` (frontend o webhook) o firma de webhook inválida (`HS256` rechazado en prod, cert URL no oficial o timestamp fuera de `±5 min`). | `control_RecargarSaldoPayPal` o `PayPalGatewayStrategy` rechaza la petición sin mutar saldo. |
| **`401 Unauthorized`** | Token JWT ausente, expirado o inválido en `/create-order` o `/capture-order`. | `Middleware.requireAuth` interrumpe la solicitud. |
| **`429 Too Many Requests`** | Exceso en `ipPreLimiter` (300/min), `createOrderLimiter` (15/15 min), `captureOrderLimiter` (20/15 min) o `webhookLimiter` (120/15 min). | El limitador retorna `429` con cabeceras `X-RateLimit-Limit` y `X-RateLimit-Remaining`. |
| **`502 / 500`** | Error de comunicación con `PayPalAPIv2` o fallo transaccional en PostgreSQL. | Se aborta la acreditación manteniendo el estado `CREATED` para reintento seguro. |

### Postcondiciones y Reglas de Negocio
- **Idempotencia Determinista**: Una orden capturada (`CapturedOrderState`) jamás puede acreditarse dos veces, independientemente de si la confirmación llega primero por frontend o por webhook.
- **Trazabilidad Financiera y Auditoría**: Cada captura exitosa genera un registro en `transactions`, un evento en `audit_logs` (`WALLET_DEPOSIT_PAYPAL`) y despierta `financialOutboxWorker.wake()` para proyección inmediata en KPIs.
- **Aislamiento de Rate Limiting**: El prefijo `"paypal"` separa las cuotas por operación (`create:<userId>`, `capture:<userId>`, `webhook:<ip>`), evitando que webhooks server-to-server consuman la cuota del usuario.
- **Endurecimiento de Webhook, Fallo Cerrado y Moneda Estricta (Fase 3, `D05`/`D09`, 2026-12-30):**
  - `/api/paypal/webhook` queda explícitamente exento en `csrfOriginGuard` (autenticación server-to-server por firma PayPal).
  - `PayPalService.verifyWebhook` rechaza firmas `HS256` en `NODE_ENV === 'production'` y verifica vía endpoint oficial `POST /v1/notifications/verify-webhook-signature` (timeout `10s`, URL de certificado HTTPS oficial de PayPal y frescura de timestamp `±5 min`).
  - `PayPalPaymentProcessor` opera *fail-closed* en producción (eliminado el fallback `inMemoryPayments`).
  - Validación estricta `currency === 'USD'` tanto en la ruta de captura frontend como en el procesamiento de webhook.

---

## 2. Contrato de Interfaz (API / Trigger)

| Endpoint / Trigger | Auth & Rate Limit | Entrada Clave | Respuestas HTTP Esperadas |
| :--- | :--- | :--- | :--- |
| **`POST /api/paypal/create-order`** | Bearer JWT (`requireAuth`) · `createOrderLimiter` (15 req / 15 min por `userId`) | Body JSON: `{ "amount": Number }` | `201 Created` `{ id, status: "CREATED" }` · `400` · `401` · `429` |
| **`POST /api/paypal/capture-order`** | Bearer JWT (`requireAuth`) · `captureOrderLimiter` (20 req / 15 min por `userId`) | Body JSON: `{ "orderId": String }` | `200 OK` `{ success: true, capturedAmount }` o `{ alreadyCaptured: true }` · `400` · `401` · `429` |
| **`POST /api/paypal/webhook`** | Firma PayPal (`verifyWebhookSignature`, sin JWT; exento en `csrfOriginGuard`, rechaza `HS256` en prod, timeout `10s`, cert HTTPS oficial PayPal, `±5 min`) · `webhookLimiter` (120 req / 15 min por IP) | Headers PayPal + `rawBody` (evento `PAYMENT.CAPTURE.COMPLETED`, `currency === 'USD'`) | `200 OK` `{ received: true }` · `400` (firma o moneda inválida) · `429` |

---

## 3. Arquitectura y Patrones GoF (Gamma) Aplicados

En `PayPalController.js` y `PayPalService.js`, el flujo de creación de órdenes, captura idempotente (frontend vs webhook), acreditación en `WalletService` y registro en `AuditLogService` se encuentra acoplado directamente a la API REST v2 de PayPal. Se aplican los siguientes patrones GoF:

| Patrón GoF | Categoría | Responsabilidad arquitectónica que resuelve | Aplicación en la arquitectura actual |
| :--- | :--- | :--- | :--- |
| **Strategy / Bridge** | Comportamiento / Estructural | El controlador y el flujo de billetera están fuertemente acoplados a PayPal (`PayPalService`). Incorporar Stripe o MercadoPago obligaría a duplicar el controlador. | **`IPaymentGateway`** implementada por **`PayPalGatewayStrategy`**. Abstrae las primitivas `createGatewayOrder()`, `captureGatewayOrder()` y `verifyWebhook()` detrás de una interfaz común. |
| **Decorator** | Estructural | Las llamadas a la pasarela requieren trazabilidad de auditoría y control de fallos transversales sin contaminar la lógica del adaptador de PayPal ni del controlador. | **`AuditedPaymentGatewayDecorator`** implementa `IPaymentGateway`, envuelve a `PayPalGatewayStrategy` y registra automáticamente los eventos de auditoría en `AuditLogService` tras cada captura exitosa. |
| **Template Method** | Comportamiento | Tanto la captura síncrona desde el frontend como la captura asíncrona por Webhook ejecutan el mismo algoritmo de liquidación: verificar idempotencia $\to$ confirmar captura $\to$ depositar créditos $\to$ otorgar insignia $\to$ actualizar estado. | **`AbstractPaymentProcessor`** define el método plantilla `settlePayment()`, estandarizando la liquidación idempotente en `PayPalPaymentProcessor`. |
| **State** | Comportamiento | El control de idempotencia se realiza comparando strings (`status === 'CAPTURED'`) antes de acreditar saldo, con riesgo de condiciones de carrera entre el frontend y el webhook. | **`IPaymentOrderState`** (`CreatedOrderState`, `CapturedOrderState`). En `CapturedOrderState`, el método `canCapture()` retorna `false`, bloqueando de forma determinista cualquier doble acreditación. |

---

## 4. Diagrama de Clases

El diagrama incorpora la abstracción **`IPaymentGateway`**, su implementación **`PayPalGatewayStrategy`**, el decorador **`AuditedPaymentGatewayDecorator`**, el procesador **`AbstractPaymentProcessor`** y los 5 estados **`IPaymentOrderState`** (`CreatedOrderState`, `CapturingOrderState`, `CapturedOrderState`, `FailedOrderState`, `RefundedOrderState`). Todos los endpoints de `paypal.routes.js` comparten `prefix: 'paypal'` diferenciados por `keyGenerator`.

```mermaid
classDiagram
    class PaymentGatewayPageUI {
        <<boundary>>
        +seleccionarPaquete(amount)
        +iniciarOrdenPago(amount)
        +autorizarEnModalPayPal(orderId)
        +capturarOrdenPago(orderId)
        +mostrarSaldoRecargado(data)
    }

    class PayPalAPIv2 {
        <<boundary>>
        +createOrder(amount, customId)
        +captureOrder(orderId)
        +verifyWebhookSignature(headers, rawBody)
    }

    class Database {
        <<boundary>>
        +getUser(token)
        +findPayPalPayment(orderId)
        +insertPayPalPayment(paymentData)
        +updatePayPalPaymentCaptured(orderId, captureId)
        +depositUserCredits(userId, amount)
        +insertTransaction(transactionData)
        +insertUserBadge(userId, badgeType)
        +insertAuditLog(auditData)
    }

    class RedisCache {
        <<boundary>>
        +incrementWindowAtomic(key, windowSec)
        +disconnect()
    }

    class FinancialOutboxWorker {
        <<control>>
        +wake()
        +processBatch()
        +stop()
    }

    class Middleware {
        <<control>>
        +requireAuth(req, token)
    }

    class control_RecargarSaldoPayPal {
        <<control>>
        -String userId
        -Numeric requestedAmount
        -String paypalOrderId
        -String captureId
        -Numeric capturedAmount
        -String badgeType
        +ejecutarCrearOrden(amount, userId)
        +validarMonto(amount)
        +ejecutarCapturaOrden(orderId, userId)
        +procesarWebhookCaptura(headers, rawBody)
    }

    %% Patrón Strategy / Bridge + Decorator para Pasarela de Pagos
    class IPaymentGateway {
        <<interface>>
        +createGatewayOrder(amount, userId)
        +captureGatewayOrder(orderId)
        +verifyWebhook(headers, rawBody)
    }

    class PayPalGatewayStrategy {
        <<control>>
        +createGatewayOrder(amount, userId)
        +captureGatewayOrder(orderId)
        +verifyWebhook(headers, rawBody)
    }

    class AuditedPaymentGatewayDecorator {
        <<control>>
        -IPaymentGateway wrappedGateway
        +createGatewayOrder(amount, userId)
        +captureGatewayOrder(orderId)
        +verifyWebhook(headers, rawBody)
    }

    %% Patrón Template Method para Liquidación Idempotente
    class AbstractPaymentProcessor {
        <<control>>
        +settlePayment(orderId, userId, captureSource)
        #verifyIdempotency(paymentEntity)*
        #executeGatewayCaptureIfNeeded(orderId, captureSource)*
        #creditUserWallet(userId, amount)*
        #awardSponsorBadge(userId, badgeType)*
    }

    class PayPalPaymentProcessor {
        <<control>>
        +verifyIdempotency(paymentEntity)
        +executeGatewayCaptureIfNeeded(orderId, captureSource)
        +creditUserWallet(userId, amount)
        +awardSponsorBadge(userId, badgeType)
    }

    %% Patrón State para Ciclo de Vida e Idempotencia de la Orden
    class IPaymentOrderState {
        <<interface>>
        +getStateName()
        +canCapture()
        +markCaptured(paymentEntity, captureId)
    }

    class CreatedOrderState {
        <<control>>
        +getStateName()
        +canCapture()
        +markCaptured(paymentEntity, captureId)
    }

    class CapturedOrderState {
        <<control>>
        +getStateName()
        +canCapture()
        +markCaptured(paymentEntity, captureId)
    }

    class WalletService {
        <<control>>
        +deposit(userId, amount)
    }

    class BadgeService {
        <<control>>
        +awardBadge(userId, badgeType)
    }

    class AuditLogService {
        <<control>>
        +log(auditEvent)
    }

    class User {
        <<entity>>
        +UUID id
        +String username
        +Numeric credits
        +new(data)
        +depositCredits(userId, amount)
        +awardBadge(userId, badgeType)
    }

    class PayPalPayment {
        <<entity>>
        +UUID id
        +String paypal_order_id
        +String capture_id
        +UUID user_id
        +Numeric amount
        +String badge_type
        +String status
        +DateTime created_at
        +DateTime captured_at
        +new(data)
        +create(paymentData)
        +findByOrderId(orderId)
        +updateCaptured(orderId, captureId)
        +setState(state)
    }

    class Transaction {
        <<entity>>
        +UUID id
        +UUID user_id
        +Numeric amount
        +String type
        +DateTime created_at
        +new(data)
        +create(transactionData)
    }

    class AuditLog {
        <<entity>>
        +UUID id
        +UUID user_id
        +String action
        +JSONB metadata
        +DateTime created_at
        +new(data)
        +create(auditData)
    }

    %% Relaciones de entrada
    PaymentGatewayPageUI ..> Middleware : solicita_orden_y_captura
    PaymentGatewayPageUI ..> PayPalAPIv2 : autoriza_en_modal
    Middleware ..> RedisCache : aplica_rate_limit_paypal
    Middleware ..> Database : autentica_jwt
    Middleware ..> control_RecargarSaldoPayPal : delega_operacion
    PayPalAPIv2 ..> control_RecargarSaldoPayPal : notifica_webhook

    %% Relaciones Strategy y Decorator
    IPaymentGateway <|.. PayPalGatewayStrategy
    IPaymentGateway <|.. AuditedPaymentGatewayDecorator
    AuditedPaymentGatewayDecorator o-- IPaymentGateway : decora
    PayPalGatewayStrategy ..> PayPalAPIv2 : invoca_rest_v2
    AuditedPaymentGatewayDecorator ..> AuditLogService : registra_auditoria
    control_RecargarSaldoPayPal ..> IPaymentGateway : opera_pasarela

    %% Relaciones Template Method y State
    AbstractPaymentProcessor <|-- PayPalPaymentProcessor
    control_RecargarSaldoPayPal ..> PayPalPaymentProcessor : delega_liquidacion
    PayPalPaymentProcessor ..> IPaymentGateway : confirma_captura
    PayPalPaymentProcessor ..> IPaymentOrderState : verifica_idempotencia
    PayPalPaymentProcessor ..> WalletService : deposita_creditos
    PayPalPaymentProcessor ..> BadgeService : otorga_insignia
    PayPalPaymentProcessor ..> PayPalPayment : consulta_y_actualiza_orden
    PayPalPaymentProcessor ..> FinancialOutboxWorker : wake_inmediato

    PayPalPayment o-- IPaymentOrderState : estado_actual
    IPaymentOrderState <|.. CreatedOrderState
    IPaymentOrderState <|.. CapturedOrderState

    %% Relaciones hacia servicios, entidades y Database
    control_RecargarSaldoPayPal ..> PayPalPayment : crea_orden_inicial
    WalletService ..> User : acredita_saldo
    WalletService ..> Transaction : crea_asiento
    BadgeService ..> User : otorga_insignia
    AuditLogService ..> AuditLog : crea_registro

    User ..> Database : persiste_creditos_e_insignias
    PayPalPayment ..> Database : persiste_orden_pago
    Transaction ..> Database : persiste_transaccion
    AuditLog ..> Database : persiste_auditoria

    %% Relaciones estructurales entre entidades
    User "1" -- "*" PayPalPayment : efectua
    User "1" -- "*" Transaction : tiene
    User "1" -- "*" AuditLog : genera
```

---

## 5. Diagrama de Secuencia

El diagrama de secuencia muestra la creación de la orden a través de **`IPaymentGateway`** decorada con **`AuditedPaymentGatewayDecorator`** (**Strategy + Decorator**), y la liquidación unificada (tanto para Frontend como para Webhook) mediante el método plantilla de **`PayPalPaymentProcessor`** (**Template Method**) apoyado en **`IPaymentOrderState`** (**State**) para garantizar la idempotencia.

```mermaid
sequenceDiagram
    autonumber
    actor User as Usuario Autenticado
    participant UI as "«boundary»<br/>PaymentGatewayPageUI"
    participant MW as "«control»<br/>Middleware"
    participant Ctrl as "«control»<br/>control_RecargarSaldoPayPal"
    participant GateDec as "«control»<br/>AuditedPaymentGatewayDecorator"
    participant GateStrat as "«control»<br/>PayPalGatewayStrategy"
    participant Proc as "«control»<br/>PayPalPaymentProcessor"
    participant State as "«interface»<br/>IPaymentOrderState"
    participant Wal as "«control»<br/>WalletService"
    participant Badge as "«control»<br/>BadgeService"
    participant Audit as "«control»<br/>AuditLogService"
    participant Outbox as "«control»<br/>FinancialOutboxWorker"
    participant PayPalAPI as "«boundary»<br/>PayPalAPIv2"
    participant Redis as "«boundary»<br/>RedisCache"
    participant PayEnt as "«entity»<br/>PayPalPayment"
    participant UserEnt as "«entity»<br/>User"
    participant TxEnt as "«entity»<br/>Transaction"
    participant AuditEnt as "«entity»<br/>AuditLog"
    participant DB as "«boundary»<br/>Database"

    %% 1. Creación de Orden (Strategy + Decorator + State)
    User->>UI: seleccionarPaquete(amount) e iniciarOrdenPago(amount)
    UI->>MW: POST /api/paypal/create-order { amount } + Bearer JWT
    %% [OPT-FASE0-INGRESS]
    Note over MW,Ctrl: Fase 0 — ipPreLimiter() (300 req/min por IP, memoria local, 0 RTT Redis) corre antes de requireAuth(), despues createOrderLimiter / captureOrderLimiter (prefix "paypal", 15 y 20 req cada 15 min)
    MW->>MW: requireAuth(req, token)
    MW->>DB: getUser(token)
    alt JWT ausente, inválido o expirado
        DB-->>MW: null / authError
        MW-->>UI: 401 Unauthorized
    else Sesión válida
        DB-->>MW: user
        MW->>Ctrl: ejecutarCrearOrden(amount, userId)
        Ctrl->>Ctrl: validarMonto(amount)

        rect rgb(240, 248, 255)
            Note over Ctrl,PayPalAPI: Patrones Strategy + Decorator: Creación de Orden Desacoplada
            Ctrl->>GateDec: createGatewayOrder(amount, userId)
            GateDec->>GateStrat: createGatewayOrder(amount, userId)
            GateStrat->>PayPalAPI: createOrder(amount, userId)
            alt Error de comunicación con PayPal REST v2
                PayPalAPI-->>GateStrat: 5xx / timeout
                GateStrat-->>GateDec: GatewayError
                GateDec-->>Ctrl: error 502 Bad Gateway
                Ctrl-->>UI: 502 Bad Gateway (orden no creada)
            else Orden creada en PayPal
                PayPalAPI-->>GateStrat: orderData { id, status: "CREATED" }
                GateStrat-->>GateDec: orderData
                GateDec-->>Ctrl: orderData
            end
        end

        Ctrl->>PayEnt: create({ paypal_order_id, user_id, amount, badge_type, status: "CREATED" })
        PayEnt->>DB: insertPayPalPayment({ paypal_order_id, user_id, amount, badge_type, status: "CREATED" })
        DB-->>PayEnt: paymentRow
        PayEnt->>PayEnt: new(paymentRow)
        PayEnt->>PayEnt: setState(CreatedOrderState)
        PayEnt-->>Ctrl: PayEnt
        Ctrl-->>UI: 201 Created { id: orderData.id, status: "CREATED" }
    end

    %% 2. Aprobación del Usuario en Modal PayPal
    UI->>PayPalAPI: autorizarEnModalPayPal(orderId)
    User->>PayPalAPI: Aprueba cargo en pasarela PayPal
    PayPalAPI-->>UI: { orderID }

    %% 3. Liquidación Unificada mediante Template Method + State (Frontend o Webhook)
    alt Vía A: Captura Síncrona disparada desde Frontend
        UI->>MW: capturarOrdenPago(orderId) (POST /api/paypal/capture-order)
        MW->>Ctrl: ejecutarCapturaOrden(orderId, userId)
        Ctrl->>Proc: settlePayment(orderId, userId, "FRONTEND")
    else Vía B: Captura Asíncrona vía Webhook de PayPal
        PayPalAPI->>Ctrl: procesarWebhookCaptura(headers, rawBody)
        Ctrl->>GateDec: verifyWebhook(headers, rawBody)
        GateDec->>GateStrat: verifyWebhook(headers, rawBody)
        GateStrat->>PayPalAPI: verifyWebhookSignature(headers, rawBody)
        PayPalAPI-->>GateStrat: verified
        GateStrat-->>GateDec: verified
        GateDec-->>Ctrl: verified
        Ctrl->>Proc: settlePayment(orderId, userId, "WEBHOOK")
    end

    rect rgb(245, 255, 245)
        Note over Proc,DB: Patrones Template Method + State + Decorator: Liquidación Idempotente
        Proc->>PayEnt: findByOrderId(orderId)
        PayEnt->>DB: findPayPalPayment(orderId)
        DB-->>PayEnt: paymentRow
        PayEnt->>PayEnt: new(paymentRow)
        PayEnt-->>Proc: PayEnt
        Proc->>Proc: verifyIdempotency(PayEnt)
        Proc->>State: canCapture()

        alt Estado es CapturedOrderState (canCapture() == false — Idempotencia / 409)
            State-->>Proc: false
            Proc-->>Ctrl: { alreadyCaptured: true } (o 409 Conflict si captura concurrente)
            Ctrl-->>UI: 200 OK { alreadyCaptured: true } / 409 Conflict
        else Estado es CreatedOrderState (canCapture() == true)
            State-->>Proc: true
            Proc->>Proc: executeGatewayCaptureIfNeeded(orderId, captureSource)
            opt captureSource == "FRONTEND"
                Proc->>GateDec: captureGatewayOrder(orderId)
                GateDec->>GateStrat: captureGatewayOrder(orderId)
                GateStrat->>PayPalAPI: captureOrder(orderId)
                alt Error de red o rechazo upstream de PayPal
                    PayPalAPI-->>GateStrat: 5xx / timeout
                    GateStrat-->>GateDec: GatewayError
                    GateDec-->>Proc: error 502 Bad Gateway
                    Proc-->>Ctrl: error 502 (estado se mantiene CREATED)
                    Ctrl-->>UI: 502 Bad Gateway
                else Captura confirmada por PayPal
                    PayPalAPI-->>GateStrat: captureDetails { captureId, capturedAmount }
                    GateStrat-->>GateDec: captureDetails
                    GateDec->>Audit: log({ userId, action: "WALLET_DEPOSIT_PAYPAL", captureDetails })
                    Audit->>AuditEnt: create(auditData)
                    AuditEnt->>DB: insertAuditLog(auditData)
                    DB-->>AuditEnt: auditRow
                    AuditEnt->>AuditEnt: new(auditRow)
                    AuditEnt-->>Audit: AuditEnt
                    GateDec-->>Proc: captureDetails
                end
            end

            Proc->>Proc: creditUserWallet(userId, capturedAmount)
            Proc->>Wal: deposit(userId, capturedAmount)
            Wal->>UserEnt: depositCredits(userId, capturedAmount)
            UserEnt->>DB: depositUserCredits(userId, capturedAmount)
            DB-->>UserEnt: updatedBalance
            UserEnt-->>Wal: updatedBalance
            Wal->>TxEnt: create({ userId, amount: capturedAmount, type: "deposit" })
            TxEnt->>DB: insertTransaction({ userId, amount: capturedAmount, type: "deposit" })
            DB-->>TxEnt: txRow
            TxEnt->>TxEnt: new(txRow)
            TxEnt-->>Wal: TxEnt
            Wal-->>Proc: depositResult

            opt badgeType asignado
                Proc->>Proc: awardSponsorBadge(userId, badgeType)
                Proc->>Badge: awardBadge(userId, badgeType)
                Badge->>UserEnt: awardBadge(userId, badgeType)
                UserEnt->>DB: insertUserBadge(userId, badgeType)
                DB-->>UserEnt: true
                UserEnt-->>Badge: true
                Badge-->>Proc: true
            end

            Proc->>State: markCaptured(PayEnt, captureId)
            State->>PayEnt: setState(CapturedOrderState)
            Proc->>PayEnt: updateCaptured(orderId, captureId)
            PayEnt->>DB: updatePayPalPaymentCaptured(orderId, captureId)
            DB-->>PayEnt: updatedPaymentRow
            PayEnt->>PayEnt: new(updatedPaymentRow)
            PayEnt-->>Proc: PayEnt

            Proc-->>Ctrl: { success: true, capturedAmount, badgeAwarded: true }
            Ctrl-->>UI: mostrarSaldoRecargado({ success: true, capturedAmount })
        end
    end
    %% [OPT-FASES-TAIL] Fase 0/1 — Limitadores paypal, wake() del outbox y apagado limpio
    rect rgb(250, 245, 255)
        Note over MW,Redis: Fase 0 — prefijo unico "paypal" e identidad distinta por operacion (clave ratelimit:paypal:<identidad>) en RedisCache
        MW->>Redis: incrementWindowAtomic("ratelimit:paypal:create:<userId>", 900) — createOrderLimiter 15 req / 15 min
        MW->>Redis: incrementWindowAtomic("ratelimit:paypal:capture:<userId>", 900) — captureOrderLimiter 20 req / 15 min
        MW->>Redis: incrementWindowAtomic("ratelimit:paypal:webhook:<ip>", 900) — webhookLimiter 120 req / 15 min
        Note over MW,Redis: El webhook de PayPal no lleva JWT (server-to-server) y usa la IP normalizada (::ffff: recortado) como identidad, no consume la cuota del usuario
        alt Cuota excedida
            Redis-->>MW: count > max
            MW-->>UI: 429 Too Many Requests (next(error), statusCode 429)
        else Cuota disponible
            Redis-->>MW: count <= max + X-RateLimit-Limit / X-RateLimit-Remaining
        end
        Note over Proc,Outbox: Fase 0 — tras confirmar la captura: financialOutboxWorker.wake() (tambien en WalletService.settlePayPalDeposit y FinancialEventBus)
        Proc->>Outbox: financialOutboxWorker.wake()
        Outbox->>Outbox: scheduler.wake() -> _schedule(0)
        Note over Outbox,DB: El asiento se proyecta en kpi_monthly_projections de inmediato, en reposo el outbox baja de 5 s a DEFAULT_MAX_POLL_INTERVAL_MS = 30000
        Note over Ctrl,DB: Fase 1 — SIGTERM/SIGINT en index.js: financialOutboxWorker.stop() + keyVaultService.stopAutoRefresh() + Neo4jHelper.closeAllDrivers() + redisCache.disconnect()
    end
```

### 5.1 Niveles de Seguridad Transaccional (ACID y Cerramiento)

| Transacción / Operación | Cerramiento (*Locking*) | Aislamiento (ANSI SQL) | Consistencia | Durabilidad | Atomicidad |
| :--- | :--- | :--- | :--- | :--- | :--- |
| **Rate limiting de pasarela PayPal** (`ipPreLimiter` + `rateLimiter` Redis `prefix: 'paypal'`) | **Sin bloqueo BD** (script Lua atómico `incrementWindowAtomic` en Redis / memoria local) | N/A (Redis / memoria de proceso) | **Eventual (Eventual)** | **En Memoria (No Durability)** | Incremento atómico por ventana fija (`create:<userId>`, `capture:<userId>`, `webhook:<ip>`) sin contención sobre PostgreSQL |
| **Creación y reclamo de orden PayPal** (`POST /api/paypal/create-order` y claim previo a captura) | Nivel de **fila** (`FOR UPDATE` en `paypal_payments` y `UNIQUE(paypal_order_id)`) | **Read Committed** (default PostgreSQL) | **Fuerte (Strong)** | **Síncrona / Estricta (Strict)** | Inserción inicial en `paypal_payments` (`CREATED`) y RPC `atomic_claim_paypal_order` para reclamar exclusivamente la orden ante carrera entre frontend y webhook |
| **Liquidación y acreditación de saldo** (`POST /api/paypal/capture-order` y `POST /api/paypal/webhook`) | Nivel de **fila** (`FOR UPDATE` sobre `paypal_payments` y `users`, más `UNIQUE(capture_id)` y `UNIQUE(reference_id)`) | **Read Committed** (default PostgreSQL) | **Fuerte (Strong)** | **Síncrona / Estricta (Strict)** | RPC `atomic_settle_paypal_order` consolida estado `CAPTURED`, acredita `users.credits` e inserta asiento *append-only* en `transactions` (`UNIQUE(capture_id)` + `UNIQUE(reference_id)` impiden doble acreditación); revierte completo ante fallo |
| **Auditoría de depósito y proyección KPI** (`audit_logs` + `financialOutboxWorker.wake()`) | Nivel de **fila** (`INSERT` *append-only* en `audit_logs` y `FOR UPDATE SKIP LOCKED` en outbox) | **Read Committed** (default PostgreSQL) | **Fuerte (Strong)** en `audit_logs` / **Eventual (Eventual)** en `kpi_monthly_projections` | **Síncrona / Estricta (Strict)** | Registro atómico en `audit_logs` (`WALLET_DEPOSIT_PAYPAL`) + proyección asíncrona incremental vía `FinancialOutboxWorker` |

---

> [!NOTE]
> **Postcondición y Trazabilidad de Estereotipos**:
> - **`<<boundary>>`**: `PaymentGatewayPageUI`, `PayPalAPIv2` y `Database`.
> - **`<<interface>>`**: `IPaymentGateway` e `IPaymentOrderState`.
> - **`<<control>>`**: `control_RecargarSaldoPayPal` (fabricación pura), `Middleware`, `PayPalGatewayStrategy`, `AuditedPaymentGatewayDecorator`, `AbstractPaymentProcessor`, `PayPalPaymentProcessor`, `CreatedOrderState`, `CapturedOrderState`, `WalletService`, `BadgeService` y `AuditLogService`.
> - **`<<entity>>`**: `User`, `PayPalPayment`, `Transaction` y `AuditLog`.

---

## 6. Persistencia, Infraestructura y Recursos

### Objetos de Base de Datos ([DER_01_Identidad_Billetera_PayPal](../D_entidad_Relacion/DER_01_Identidad_Billetera_PayPal.md))

| Tipo | Objeto | Operación en CU20 |
| :--- | :--- | :--- |
| **Tabla** | `public.paypal_payments` | `INSERT` de orden inicial (`status = 'CREATED'`) y `UPDATE` atómico a `'CAPTURED'` con `capture_id` y `captured_at`. |
| **Tabla** | `public.users` | `SELECT` de sesión y `UPDATE` de incremento en `credits` vía `WalletService.deposit()`. |
| **Tabla** | `public.transactions` | `INSERT` de asiento contable (`type = 'deposit'`) con el monto acreditado. |
| **Tabla** | `public.user_badges` | `INSERT` condicional de insignia de patrocinador (`BadgeService.awardBadge`). |
| **Tabla** | `public.audit_logs` | `INSERT` de evento `WALLET_DEPOSIT_PAYPAL` emitido por `AuditedPaymentGatewayDecorator`. |
| **Tabla** | `public.financial_events_outbox` | Registro de evento financiero proyectado inmediatamente mediante `financialOutboxWorker.wake()`. |

### Infraestructura y Recursos

| Componente | Especificación / Recurso | Función en CU20 |
| :--- | :--- | :--- |
| **Frontend Web** | [02_Vercel_Edge_CDN](../Recursos_hardware/02_Vercel_Edge_CDN.md) (Next.js 16) | Renderiza `PaymentGatewayPageUI` y el modal de autorización de PayPal. |
| **Backend API & Workers** | [03_Render_Backend_API_Workers](../Recursos_hardware/03_Render_Backend_API_Workers.md) (Node.js 22) | Ejecuta `control_RecargarSaldoPayPal`, `PayPalPaymentProcessor`, `ipPreLimiter` y `financialOutboxWorker`. |
| **Caché & Rate Limiting** | [05_Upstash_Redis](../Recursos_hardware/05_Upstash_Redis.md) | Mantiene contadores atómicos `ratelimit:paypal:*` (`incrementWindowAtomic`) con ventanas de 15 min. |
| **Base de Datos** | [06_Supabase_Cloud](../Recursos_hardware/06_Supabase_Cloud.md) (PostgreSQL) | Persistencia ACID de órdenes PayPal, saldo de billetera, ledger de transacciones y auditoría. |
| **Pasarela Externa** | [09_Servicios_Externos_APIs](../Recursos_hardware/09_Servicios_Externos_APIs.md) (PayPal REST v2) | Creación de órdenes, autorización en modal, captura y firma de webhooks. |
