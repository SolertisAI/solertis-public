relacionado con
- [D_CU](../D_CU.md)
- [CU_Actor_04_Administrador](CU_Actor_04_Administrador.md)
- [DER_06_Finanzas_Admin_Tesoreria_Costos_Matviews](../D_entidad_Relacion/DER_06_Finanzas_Admin_Tesoreria_Costos_Matviews.md)
- [DER_01_Identidad_Billetera_PayPal](../D_entidad_Relacion/DER_01_Identidad_Billetera_PayPal.md)

# Arquitectura y Diseño CU17 y CU18: Auditar Dashboard Financiero, KPIs, Tesorería, Gastos y Activos

En este documento se presenta la arquitectura vigente implementada para los **Casos de Uso 17 y 18**, integrando la arquitectura **BCE (Boundary-Control-Entity)**, el patrón GRASP de **Fabricación Pura** y los **Patrones de Diseño GoF (Gamma et al.)**:
- **`<<boundary>>`**: Interfaz administrativa (`AdminUI`) y persistencia/eventos en base de datos (`Database`).
- **`<<control>>`**: Controlador de caso de uso de fabricación pura (`control_AuditarFinanzasYTesoreria`), proxy de seguridad, decorador de auditoría, bus de eventos, estrategias analíticas y repositorios de dominio.
- **`<<interface>>`**: Contratos polimórficos para operaciones administrativas protegidas (`IAdminOperations`), estrategias de agregación (`IMetricAggregationStrategy`), sujeto/observador de proyecciones (`IFinancialEventSubject`, `IKpiProjectionObserver`).
- **`<<entity>>`**: Entidades de dominio financiero y de auditoría (`AdminSession`, `CompanyTreasury`, `ManualExpense`, `CompanyAsset`, `OperationalCost`, `KpiProjection`, `AuditLog`).

---

## 1. Ficha Funcional

| Campo | Especificación |
| :--- | :--- |
| **Identificadores** | `CU17` (Auditar Dashboard Financiero y KPIs) y `CU18` (Gestionar Tesorería, Gastos, Activos y Depósitos/Payouts) |
| **Objetivo** | **CU17**: Proveer al equipo administrativo/auditor un dashboard financiero consolidado (GMV, MRR/ARR, *Unit Economics*, *Burn Rate & Runway*, Costos Operativos y *Escrow Health*) actualizado mediante proyecciones incrementales.<br>**CU18**: Permitir a administradores autorizados gestionar la caja/tesorería de la empresa, registrar/eliminar gastos manuales y activos amortizables, y ejecutar depósitos administrativos en billeteras (`wallet`) con trazabilidad inmutable en `audit_logs`. |
| **Actores Iniciadores** | - **Administrador / Finanzas** (`SUPER_ADMIN`, `FINANCE` en `admin_roles`, JWT + MFA `aal2`) para lectura (**CU17**) y escritura/tesorería/depósitos (**CU18**).<br>- **Auditor** (`AUDITOR` en `admin_roles`, JWT + MFA `aal2`) habilitado exclusivamente para lectura (**CU17**; bloqueado con `403` en mutaciones de **CU18**).<br>- **FinancialOutboxWorker** (worker asíncrono que procesa eventos de `financial_events_outbox`). |
| **Actores Secundarios** | - **Supabase PostgreSQL** (`admin_roles`, `company_treasury`, `company_treasury_movements`, `manual_expenses`, `company_assets`, `operational_costs`, `kpi_monthly_projections`, `financial_events_outbox`, `audit_logs`, `users`, `transactions`, vistas materializadas).<br>- **Upstash Redis** (`prefix: 'admin'`, rate limiting distribuido). |
| **Precondiciones** | 1. Bearer JWT válido emitido por Supabase Auth.<br>2. Rol activo en `admin_roles` (`SUPER_ADMIN`, `FINANCE` o `AUDITOR` para CU17; solo `SUPER_ADMIN` o `FINANCE` para CU18).<br>3. Segundo factor MFA TOTP verificado en nivel `aal2`. |

### Flujo Principal

#### CU17 — Auditar Dashboard Financiero y KPIs
1. El Administrador o Auditor solicita el dashboard (`GET /api/admin/dashboard`) o un KPI específico (`/gmv`, `/mrr`, `/burn-rate`, `/escrow-health`, `/startup-metrics`, `/costs`).
2. `AdminAuthProxy` valida JWT, rol en `admin_roles` (`READ_ROLES`) y MFA `aal2` (`verifyAdminRbacAndMfa`).
3. `AuditLoggingDecorator` delega en `control_AuditarFinanzasYTesoreria.getFinancialDashboard()`, que ejecuta en `AnalyticsContext` las estrategias `IMetricAggregationStrategy` (`GmvMrrStrategy`, `UnitEconomicsStrategy`, `BurnRateRunwayStrategy`, `OperationalCostsStrategy`, `EscrowHealthStrategy`) leyendo `KpiProjection`.
4. `AuditLoggingDecorator` registra la consulta (`VIEW_FINANCIAL_DASHBOARD`) en `audit_logs` y retorna `200 OK` con el dashboard consolidado.

#### CU18 — Gestionar Tesorería, Gastos, Activos y Depósitos/Payouts
1. El Administrador (`SUPER_ADMIN` o `FINANCE`) envía una mutación: actualizar caja (`POST /api/admin/treasury`), registrar/eliminar gasto (`POST/DELETE /api/admin/expenses`), registrar/eliminar activo (`POST/DELETE /api/admin/assets`) o acreditar saldo administrativo (`POST /api/wallet/deposit`).
2. `AdminAuthProxy` valida JWT, rol de escritura (`WRITE_ROLES`) y MFA `aal2` (bloqueando a `AUDITOR` con `403`). En `POST /api/wallet/deposit` (`wallet.routes.js`), se exige específicamente `AdminAuthProxy.requireAdminRole(['SUPER_ADMIN', 'FINANCE'])` y se aplica `createAdminDepositLimiter` (`10 req / 15 min`, clave `u:${req.user?.id || req.ip}`) (`D07-RBAC`).
3. `AuditLoggingDecorator` delega en `control_AuditarFinanzasYTesoreria`, que persiste el cambio en `CompanyTreasury`, `ManualExpense`, `CompanyAsset` o ejecuta `WalletService.deposit()` atómicamente.
4. `control_AuditarFinanzasYTesoreria` publica el evento (`TreasuryUpdated`, `ExpenseRecorded`, `TransactionSettled`) en `FinancialEventBus` → `financial_events_outbox` y dispara `financialOutboxWorker.wake()` (`0 ms` de espera).
5. `FinancialOutboxWorker` reclama el evento con `claim_outbox_event_atomic` (`FOR UPDATE SKIP LOCKED`) y actualiza `KpiProjection` vía `atomic_apply_kpi_delta` sin esperar al cron.
6. `AuditLoggingDecorator` registra la acción inmutable en `audit_logs` y retorna `200`/`201`.

### Flujos Alternativos y Errores

| Código HTTP | Condición | Comportamiento |
| :--- | :--- | :--- |
| **`400 Bad Request`** | Montos negativos/inválidos o campos obligatorios faltantes en tesorería, gastos, activos o depósito. | El controlador rechaza la petición sin modificar la base de datos. |
| **`401 Unauthorized`** | Token JWT ausente, inválido o expirado. | `AdminAuthProxy` deniega el acceso antes de invocar el controlador. |
| **`403 Forbidden`** | Sesión sin nivel MFA `aal2` (`{ code: 'MFA_REQUIRED' }`), usuario sin fila activa en `admin_roles`, o usuario con rol `AUDITOR` intentando ejecutar una mutación de **CU18** (`POST`/`DELETE`). | `AdminAuthProxy` (`requireAdminWrite` / verificación `aal2`) bloquea la operación. |
| **`429 Too Many Requests`** | Exceso en `ipPreLimiter` (`300 req/min` local), limitador distribuido en Redis (`prefix: 'admin'`) o `createAdminDepositLimiter` (`10 req / 15 min` por usuario `u:${req.user?.id || req.ip}` en `POST /api/wallet/deposit`, `D07-RBAC`). | Se corta el tráfico antes de consultar Supabase Auth/PG. |
| **`404 Not Found`** | `id` de gasto, activo o usuario destino inexistente. | El repositorio retorna `404` controlado. |

### Postcondiciones y Reglas de Negocio
- **Eliminación de `x-admin-password` (DT8)**: Toda ruta administrativa y `/api/wallet/deposit` exige RBAC + MFA `aal2` vía `AdminAuthProxy`.
- **RBAC y rate limit de depósito administrativo (Fase 1, `D07-RBAC`)**: `POST /api/wallet/deposit` (`wallet.routes.js`) está restringido vía `AdminAuthProxy.requireAdminRole(['SUPER_ADMIN', 'FINANCE'])` (excluyendo explícitamente a `AUDITOR`) y protegido con `createAdminDepositLimiter` (`10 req / 15 min`, clave `u:${req.user?.id || req.ip}`), manteniendo intactas las RPCs financieras con `SELECT FOR UPDATE`.
- **Auditoría inmutable (DT7)**: Toda lectura de dashboard y toda mutación financiera (CU17/CU18) queda registrada en `audit_logs` por `AuditLoggingDecorator`.
- **Proyecciones incrementales en tiempo real (DT5)**: `FinancialEventBus` + `FinancialOutboxWorker` (`wake()` en escritura) actualizan `KpiProjection` de inmediato, eliminando el desfase de 6–24h del cron.
- **Corrección de `analyticsAggregator`, Inviolabilidad Financiera en Retención y Drenado en Apagado (Fase 2, `D11`, `D16`, 2026-12-30)**:
  - **`analyticsAggregator.js` (`D16`):** evalúa dinámicamente `DRY_RUN === 'true'` dentro de `run()` (saliendo del modo `DRY_RUN` permanente), refresca exclusivamente las 2 vistas materializadas reales (`mv_monthly_revenue` y `mv_monthly_kpis_by_type`) mediante `MaintenanceRepository.refreshMaterializedView` (eliminando `.select('count')` y la vista inexistente `mv_active_resources`), y retira la llamada duplicada a `mcpLogCleaner`.
  - **Inviolabilidad financiera en retención (`D16`):** la RPC unificada `purge_expired_operational_data` (`20261230150000_phase2_operational_retention_rpc.sql`, invocada por `storageRetentionCron`) actúa únicamente sobre tablas operativas/efímeras y **jamás** toca tablas financieras ni de auditoría inmutable (`transactions`, `escrow_holds`, `audit_logs`, `paypal_payments`, `campaign_settlement_ledger`).
  - **Drenado ordenado (`D11`):** ante `SIGTERM`/`SIGINT`, `gracefulShutdown` ejecuta `FinancialOutboxWorker.drain(10000)` antes de cerrar Neo4j, ONNX y Redis.
- **MFA Estricto `jwtPayload.aal` y Administración de Colas Fallidas (`SUPER_ADMIN`, Fase 3, `D05`/`D12`, 2026-12-30):**
  - `AdminAuthProxy` exige estrictamente `jwtPayload?.aal === 'aal2'` cuando `mfa_required === true`, eliminando el bypass por `app_metadata.aal` (`D05`).
  - Nuevos endpoints exclusivos de `SUPER_ADMIN`: `GET /api/admin/queues/failed` y `POST /api/admin/queues/:queue/:id/replay`, respaldados por **`QueueAdminRepository`** (subclase de `BaseRepository`, allowlist estricta `['job_queue', 'rag_sync_outbox', 'financial_events_outbox']`, redacción recursiva de secretos, proyecciones explícitas y auditoría `ADMIN_QUEUE_REPLAY` en `audit_logs`, `D12`).
- **Consolidación RPC Analítica, Caché `admin:dashboard:v1:*`, Dedup Read-Audit y Modularización `/admin` (Fase 4 Final, `D17`/`D18`/`D21`, 2026-12-30):**
  - **`GET /api/admin/dashboard` (`35–38` queries → `1` RPC analítica, `D17`):** `AnalyticsRepository` (subclase de `BaseRepository`) invoca `public.get_admin_dashboard_snapshot(p_months, p_startup_months)` — `SECURITY DEFINER`, **exclusiva de `service_role`**, 100% read-only y con filtrado `deleted_at IS NULL` sobre `operational_costs`, `manual_expenses` y `company_assets`.
  - **Caché Redis `60s` + Singleflight + Invalidación Inmediata (`D17`):** `AnalyticsContext` cachea el dashboard bajo `admin:dashboard:v1:*` (TTL `60s`) con *Singleflight* local (`_inFlightDashboards`); `control_AuditarFinanzasYTesoreria` ejecuta `invalidateDashboardCache()` (vía `_invalidateDashboardCacheBestEffort()`) inmediatamente tras `updateTreasury`, `createExpense`, `deleteExpense`, `createAsset`, `deleteAsset`, `runCostEtl` e `importCsv`.
  - **Deduplicación de read audit logs (`D17`):** `AuditLoggingDecorator` mantiene un `BoundedLruMap` por instancia para deduplicar logs de auditoría en lecturas `GET` (`readAuditDedupMs: 300000` en prod, `0` en test, envío *fire-and-forget* con `.catch()`), mientras que todas las mutaciones permanecen **100% síncronas** (`await this._recordAudit(...)`).
  - **Exclusión estricta de `AdminAuthProxy` del micro-caché JWT (`D21`):** `AdminAuthProxy` **no** utiliza `getVerifiedUserWithCache` (`<= 30s`); siempre verifica sesión y MFA `aal2` en vivo contra GoTrue (`supabase.auth.getUser`).
  - **Modularización UI `/admin` (`D18`):** componentes desacoplados bajo `frontend/src/components/admin/` (`AdminKpiCards.tsx`, `AdminCharts.tsx`, `AdminStatCard.tsx`, `adminFormat.ts`, `index.ts`).

---

## 2. Contrato de Interfaz (API / Trigger)

| Endpoint / Trigger | Caso de Uso | Auth / RBAC | Respuestas Esperadas |
| :--- | :--- | :--- | :--- |
| `POST /api/admin/auth/verify` | CU17 / CU18 | `READ_ROLES` + MFA `aal2` | `200 OK { authorized, role }`, `401`, `403` |
| `GET /api/admin/dashboard`, `/startup-metrics`, `/gmv`, `/mrr`, `/take-rate`, `/kpis`, `/liquidity`, `/concentration`, `/escrow-health`, `/burn-rate`, `/default-projection`, `/costs`, `/retention`, `/token-usage`, `/adoption`, `/gmv-by-type`, `/mcp-metrics` | CU17 | `READ_ROLES` (`SUPER_ADMIN`, `FINANCE`, `AUDITOR`) + MFA `aal2` | `200 OK { ... }`, `401`, `403` |
| `GET /api/admin/treasury`, `/expenses`, `/assets` | CU17 / CU18 | `READ_ROLES` + MFA `aal2` | `200 OK { ... }`, `401`, `403` |
| `POST /api/admin/treasury` | CU18 | `WRITE_ROLES` (`SUPER_ADMIN`, `FINANCE`) + MFA `aal2` | `200 OK { cash_balance_cents }`, `400`, `401`, `403` |
| `POST /api/admin/expenses`, `DELETE /api/admin/expenses/:id` | CU18 | `WRITE_ROLES` + MFA `aal2` | `201/200 { expense }`, `400`, `401`, `403`, `404` |
| `POST /api/admin/assets`, `DELETE /api/admin/assets/:id` | CU18 | `WRITE_ROLES` + MFA `aal2` | `201/200 { asset }`, `400`, `401`, `403`, `404` |
| `POST /api/wallet/deposit` | CU18 | `authorize()` + `AdminAuthProxy.requireAdminRole(['SUPER_ADMIN', 'FINANCE'])` (excluye `AUDITOR`) + MFA `aal2` + `createAdminDepositLimiter` (`10 req / 15 min`, `u:${req.user?.id || req.ip}`, `D07-RBAC`) | `200 OK { transaction }`, `400`, `401`, `403`, `429` |
| `POST /api/admin/utility/recompute`, `POST /api/admin/aura-heartbeat`, `GET /api/admin/docs-feedback`, `GET/POST /api/admin/watchdog*` | CU17 / CU18 / CU23 | `READ_ROLES` / `WRITE_ROLES` + MFA `aal2` | `200 OK { ... }`, `401`, `403` |
| `GET /api/admin/queues/failed`, `POST /api/admin/queues/:queue/:id/replay` | CU18 / CU23 | **`SUPER_ADMIN`** + MFA `aal2` estricto (`jwtPayload?.aal === 'aal2'`) | `200 OK` (lista redactada / replay aud. `ADMIN_QUEUE_REPLAY`), `400` (cola fuera de allowlist), `401`, `403`, `404` |
| **Trigger Worker**: `FinancialOutboxWorker` | CU17 / CU18 | `AdaptivePollScheduler` (`5 s → 30 s` + `wake()`) · `drain(10000)` en `gracefulShutdown` (`D11`) | Reclama `financial_events_outbox` y actualiza `kpi_monthly_projections` |

---

## 3. Arquitectura y Patrones GoF

### 3.1 Patrones de Diseño GoF (Gamma) Aplicados

Para resolver las deudas técnicas **DT5** (desfase de vistas materializadas por cron), **DT7** (ausencia/drift de auditoría en prod) y **DT8** (autenticación débil por `x-admin-password` compartido), además de desacoplar el monolito de `AnalyticsService`, se aplican los siguientes patrones GoF:

| Patrón GoF | Categoría | Responsabilidad arquitectónica que resuelve | Aplicación en la arquitectura actual |
| :--- | :--- | :--- | :--- |
| **Protection Proxy** | Estructural | `adminAuthMiddleware` valida únicamente un header estático `x-admin-password` compartido (DT8), sin identidad de usuario, roles RBAC ni segundo factor MFA. | **`AdminAuthProxy`**: Implementa `IAdminOperations` y actúa como frontera de acceso antes de delegar en `control_AuditarFinanzasYTesoreria`. Verifica JWT **en vivo contra GoTrue** (estrictamente **excluido** del micro-caché JWT `<= 30s`, `D21`) + rol `SUPER_ADMIN` / `FINANCE` / `AUDITOR` (RBAC; solo `SUPER_ADMIN` / `FINANCE` en mutaciones; solo `SUPER_ADMIN` en `GET /api/admin/queues/failed` y `POST /api/admin/queues/:queue/:id/replay`) + desafío TOTP/MFA vigente exigiendo estrictamente **`jwtPayload?.aal === 'aal2'`** cuando `mfa_required === true` (sin bypass `app_metadata.aal`, `verifyRbacAndMfa`). |
| **Decorator** | Estructural | Solo `WalletController.deposit` registra en `AuditLogService`; las mutaciones críticas de tesorería, gastos, activos y ETL en `AdminController` no dejan traza inmutable (DT7/DT8). | **`AuditLoggingDecorator`**: Envuelve `IAdminOperations` para interceptar todas las operaciones de escritura financiera (`updateTreasury`, `createExpense`, `deleteExpense`, `createAsset`, `deleteAsset`, `depositAdmin`, `runCostEtl`) garantizando registro **100% síncrono** e inmutable en `AuditLogService` antes de retornar. En lecturas `GET`, deduplica vía `BoundedLruMap` por instancia (`readAuditDedupMs: 300000` en prod, `0` en test, *fire-and-forget* con `.catch()`, `D17`). |
| **Outbox + Event Bus** | Comportamiento | `mv_monthly_revenue` y `mv_monthly_kpis_by_type` dependen del cron `analyticsAggregator` cada 6–24h (DT5), provocando métricas desactualizadas en `/admin`. | **`FinancialEventBus` (`IFinancialEventSubject`)** y **`FinancialOutboxWorker`**: Al ocurrir eventos financieros (`ExpenseRecorded`, `TreasuryUpdated`, `AssetDepreciated`, `TransactionSettled`), se publican en `financial_events_outbox` y el worker (con `AdaptivePollScheduler`: backoff adaptativo `5 s → 30 s` en reposo + `wake()` inmediato al publicar) actualiza `KpiProjection` vía `atomic_apply_kpi_delta` sin depender del cron. |
| **Strategy** | Comportamiento | `AnalyticsService` agrupa 17 cálculos distintos (GMV/MRR, Unit Economics, Burn/Runway, Costos Operativos, Escrow) en un único archivo monolítico de 642 líneas. | **`IMetricAggregationStrategy`** con estrategias concretas (`GmvMrrStrategy`, `UnitEconomicsStrategy`, `BurnRateRunwayStrategy`, `OperationalCostsStrategy`, `EscrowHealthStrategy`) seleccionadas por `AnalyticsContext` según el KPI solicitado. Para el dashboard consolidado (`D17`), `AnalyticsContext` delega en `AnalyticsRepository` → RPC única `public.get_admin_dashboard_snapshot(p_months, p_startup_months)` con caché Redis `admin:dashboard:v1:*` (`60s`) + *Singleflight* local e invalidación inmediata tras mutaciones en `control_AuditarFinanzasYTesoreria`. |

---

## 4. Diagrama de Clases

El diagrama mantiene una correspondencia estricta 1 a 1 con los métodos invocados en el diagrama de secuencia, integrando **Protection Proxy + Decorator**, **Observer** y **Strategy** alrededor del controlador de fabricación pura `control_AuditarFinanzasYTesoreria`.

```mermaid
classDiagram
    class AdminUI {
        <<boundary>>
        +verifyAdminSession()
        +renderDashboard(data)
        +submitTreasuryUpdate(cashCents)
        +submitExpense(expenseDto)
        +deleteExpense(expenseId)
        +submitAsset(assetDto)
        +deleteAsset(assetId)
        +submitWalletDeposit(userId, amount)
        +showAuthError(message)
    }

    class Database {
        <<boundary>>
        +verifyAdminRbacAndMfa(jwt, mfaToken)
        +queryProjection(metricKey, period)
        +atomicApplyKpiDelta(projectionData)
        +atomicUpdateTreasury(cashBalanceCents)
        +insertManualExpense(expenseData)
        +deleteManualExpense(expenseId)
        +insertCompanyAsset(assetData)
        +deleteCompanyAsset(assetId)
        +upsertOperationalCosts(items)
        +atomicDeposit(userId, amount)
        +claimOutboxEventAtomic()
        +getRevenueConcentration(period)
        +insertAuditLog(auditEntry)
    }

    class IAdminOperations {
        <<interface>>
        +getFinancialDashboard(authCtx, period)
        +updateTreasury(authCtx, cashBalanceCents)
        +createExpense(authCtx, expenseDto)
        +deleteExpense(authCtx, expenseId)
        +createAsset(authCtx, assetDto)
        +deleteAsset(authCtx, assetId)
        +runCostEtl(authCtx, periodParams)
        +depositAdmin(authCtx, targetUserId, amount)
    }

    class AdminAuthProxy {
        <<control>>
        -IAdminOperations target
        +getFinancialDashboard(authCtx, period)
        +updateTreasury(authCtx, cashBalanceCents)
        +createExpense(authCtx, expenseDto)
        +deleteExpense(authCtx, expenseId)
        +createAsset(authCtx, assetDto)
        +deleteAsset(authCtx, assetId)
        +runCostEtl(authCtx, periodParams)
        +depositAdmin(authCtx, targetUserId, amount)
        +verifyRbacAndMfa(authCtx)
    }

    class AuditLoggingDecorator {
        <<control>>
        -IAdminOperations wrapped
        -AuditLogService auditSvc
        +getFinancialDashboard(authCtx, period)
        +updateTreasury(authCtx, cashBalanceCents)
        +createExpense(authCtx, expenseDto)
        +deleteExpense(authCtx, expenseId)
        +createAsset(authCtx, assetDto)
        +deleteAsset(authCtx, assetId)
        +runCostEtl(authCtx, periodParams)
        +depositAdmin(authCtx, targetUserId, amount)
        -recordAudit(authCtx, action, resourceId, metadata)
    }

    class control_AuditarFinanzasYTesoreria {
        <<control>>
        -AnalyticsContext analyticsCtx
        -IFinancialEventSubject eventBus
        +getFinancialDashboard(authCtx, period)
        +updateTreasury(authCtx, cashBalanceCents)
        +createExpense(authCtx, expenseDto)
        +deleteExpense(authCtx, expenseId)
        +createAsset(authCtx, assetDto)
        +deleteAsset(authCtx, assetId)
        +runCostEtl(authCtx, periodParams)
        +depositAdmin(authCtx, targetUserId, amount)
    }

    class AuditLogService {
        <<control>>
        +log(userId, action, resourceId, ipAddress, metadata)
    }

    %% Patrón Strategy para Agregación Analítica
    class AnalyticsContext {
        <<control>>
        -Map strategies
        +registerStrategy(key, strategy)
        +executeMetric(key, period)
        +executeFullDashboard(period)
    }

    class IMetricAggregationStrategy {
        <<interface>>
        +calculate(period)
    }

    class GmvMrrStrategy {
        <<control>>
        +calculate(period)
    }

    class UnitEconomicsStrategy {
        <<control>>
        +calculate(period)
    }

    class BurnRateRunwayStrategy {
        <<control>>
        +calculate(period)
    }

    class OperationalCostsStrategy {
        <<control>>
        +calculate(period)
    }

    class EscrowHealthStrategy {
        <<control>>
        +calculate(period)
    }

    %% Patrón Observer para Proyecciones Incrementales (DT5)
    class IFinancialEventSubject {
        <<interface>>
        +attach(observer)
        +detach(observer)
        +notify(event)
    }

    class FinancialEventBus {
        <<control>>
        -List observers
        +attach(observer)
        +detach(observer)
        +notify(event)
    }

    class IKpiProjectionObserver {
        <<interface>>
        +onFinancialEvent(event)
    }

    class FinancialOutboxWorker {
        <<control>>
        +onFinancialEvent(event)
        +processBatch()
        +wake()
        -_buildKpiDeltaParams(event)
    }

    class TreasuryRepository {
        <<control>>
        +getTreasury()
        +updateCashBalance(cashBalanceCents)
    }

    class ExpenseRepository {
        <<control>>
        +getExpensesInPeriod(period)
        +createExpense(expenseDto)
        +deleteExpense(expenseId)
    }

    class AssetRepository {
        <<control>>
        +getAllAssets()
        +createAsset(assetDto)
        +deleteAsset(assetId)
    }

    class WalletService {
        <<control>>
        +deposit(userId, amount)
    }

    class CostEtlEngine {
        <<control>>
        +runOnce(periodParams)
    }

    %% Entidades
    class AdminSession {
        <<entity>>
        +UUID admin_id
        +String role
        +Boolean mfa_verified
        +String ip_address
        +new(data)
        +verifyRbacAndMfa(jwt, mfaToken)
    }

    class CompanyTreasury {
        <<entity>>
        +Integer id
        +BigInt cash_balance_cents
        +Timestamp updated_at
        +new(data)
        +getTreasury()
        +updateCashBalance(cashBalanceCents)
        +deposit(userId, amount)
    }

    class ManualExpense {
        <<entity>>
        +UUID id
        +BigInt amount_cents
        +String category
        +String provider
        +Date expense_date
        +new(data)
        +getExpensesInPeriod(period)
        +create(expenseData)
        +deleteById(expenseId)
    }

    class CompanyAsset {
        <<entity>>
        +UUID id
        +String name
        +BigInt initial_cost_cents
        +Numeric annual_depreciation_rate_pct
        +Date purchase_date
        +new(data)
        +getAllAssets()
        +create(assetData)
        +deleteById(assetId)
    }

    class OperationalCost {
        <<entity>>
        +UUID id
        +String provider
        +String service
        +Date billing_period
        +BigInt amount_cents
        +new(data)
        +upsertBatch(items)
    }

    class KpiProjection {
        <<entity>>
        +String metric_key
        +Date period_month
        +BigInt gmv_cents
        +BigInt mrr_cents
        +BigInt net_burn_cents
        +Timestamp updated_at
        +new(data)
        +findByMetricAndPeriod(metricKey, period)
        +upsertProjection(projectionData)
    }

    class AuditLog {
        <<entity>>
        +UUID id
        +UUID user_id
        +String action
        +String resource_id
        +String ip_address
        +JSONB metadata
        +Timestamp created_at
        +new(data)
        +create(auditEntry)
    }

    %% Relaciones Proxy + Decorator
    AdminUI ..> AdminAuthProxy : envia_peticion_rbac_mfa
    IAdminOperations <|.. AdminAuthProxy
    IAdminOperations <|.. AuditLoggingDecorator
    IAdminOperations <|.. control_AuditarFinanzasYTesoreria
    AdminAuthProxy --> IAdminOperations : delega_si_autorizado
    AdminAuthProxy ..> AdminSession : valida_sesion
    AuditLoggingDecorator --> IAdminOperations : envuelve
    AuditLoggingDecorator ..> AuditLogService : registra_auditoria
    AuditLogService ..> AuditLog : instancia_y_persiste

    %% Relaciones Strategy
    control_AuditarFinanzasYTesoreria ..> AnalyticsContext : consulta_metricas
    AnalyticsContext o-- IMetricAggregationStrategy : estrategias
    IMetricAggregationStrategy <|.. GmvMrrStrategy
    IMetricAggregationStrategy <|.. UnitEconomicsStrategy
    IMetricAggregationStrategy <|.. BurnRateRunwayStrategy
    IMetricAggregationStrategy <|.. OperationalCostsStrategy
    IMetricAggregationStrategy <|.. EscrowHealthStrategy
    GmvMrrStrategy ..> KpiProjection : lee_proyecciones
    UnitEconomicsStrategy ..> KpiProjection : lee_metricas
    BurnRateRunwayStrategy ..> KpiProjection : lee_proyeccion_burn
    BurnRateRunwayStrategy ..> CompanyTreasury : lee_caja
    OperationalCostsStrategy ..> OperationalCost : lee_costos_etl
    OperationalCostsStrategy ..> ManualExpense : lee_gastos
    OperationalCostsStrategy ..> CompanyAsset : lee_activos
    EscrowHealthStrategy ..> KpiProjection : lee_escrow

    %% Relaciones Observer
    control_AuditarFinanzasYTesoreria ..> IFinancialEventSubject : publica_eventos
    IFinancialEventSubject <|.. FinancialEventBus
    FinancialEventBus o-- IKpiProjectionObserver : suscriptores
    IKpiProjectionObserver <|.. FinancialOutboxWorker
    FinancialOutboxWorker ..> KpiProjection : actualiza

    %% Relaciones Repositorios y Entidades
    control_AuditarFinanzasYTesoreria ..> TreasuryRepository : actualiza_caja
    control_AuditarFinanzasYTesoreria ..> ExpenseRepository : registra_gasto
    control_AuditarFinanzasYTesoreria ..> AssetRepository : registra_activo
    control_AuditarFinanzasYTesoreria ..> WalletService : acredita_admin
    control_AuditarFinanzasYTesoreria ..> CostEtlEngine : ejecuta_etl
    TreasuryRepository ..> CompanyTreasury : persiste
    ExpenseRepository ..> ManualExpense : persiste
    AssetRepository ..> CompanyAsset : persiste
    CostEtlEngine ..> OperationalCost : persiste
    WalletService ..> CompanyTreasury : ejecuta_deposito_admin

    %% Relaciones Entidades -> Database
    AdminSession ..> Database : verifica_rbac_mfa
    CompanyTreasury ..> Database : persiste_tesoreria_y_deposito
    ManualExpense ..> Database : persiste_gastos
    CompanyAsset ..> Database : persiste_activos
    OperationalCost ..> Database : persiste_costos_operativos
    KpiProjection ..> Database : consulta_y_actualiza_proyecciones
    AuditLog ..> Database : persiste_audit_log
```

---

## 5. Diagrama de Secuencia

El diagrama de secuencia refleja la cadena de seguridad **Protection Proxy + Decorator** (`AdminAuthProxy` $\to$ `AuditLoggingDecorator` $\to$ `control_AuditarFinanzasYTesoreria`), la agregación desacoplada vía **Strategy** (`AnalyticsContext` + `IMetricAggregationStrategy`) y la actualización incremental de KPIs en tiempo real mediante **Transactional Outbox** (`FinancialEventBus` $\to$ `FinancialOutboxWorker`).

```mermaid
sequenceDiagram
    autonumber
    actor Adm as Administrador
    participant UI as "«boundary»<br/>AdminUI"
    participant Proxy as "«control»<br/>AdminAuthProxy"
    participant Dec as "«control»<br/>AuditLoggingDecorator"
    participant Aud as "«control»<br/>AuditLogService"
    participant Ctrl as "«control»<br/>control_AuditarFinanzasYTesoreria"
    participant ACtx as "«control»<br/>AnalyticsContext"
    participant Strat as "«interface»<br/>IMetricAggregationStrategy"
    participant TRep as "«control»<br/>TreasuryRepository"
    participant ERep as "«control»<br/>ExpenseRepository"
    participant ARep as "«control»<br/>AssetRepository"
    participant WSvc as "«control»<br/>WalletService"
    participant Bus as "«control»<br/>FinancialEventBus"
    participant Obs as "«control»<br/>FinancialOutboxWorker"
    participant SessEnt as "«entity»<br/>AdminSession"
    participant KpiEnt as "«entity»<br/>KpiProjection"
    participant TreasEnt as "«entity»<br/>CompanyTreasury"
    participant ExpEnt as "«entity»<br/>ManualExpense"
    participant AudEnt as "«entity»<br/>AuditLog"
    participant DB as "«boundary»<br/>Database"

    %% Fase 1: Protection Proxy (RBAC + MFA, reemplazo de DT8)
    rect rgb(240, 248, 255)
        Note over Adm,DB: Patrón Protection Proxy: Autenticación RBAC + MFA (mitiga DT8) y POST /api/admin/auth/verify
        Adm->>UI: Verifica sesión (/api/admin/auth/verify) o solicita Dashboard Financiero (/admin)
        UI->>Proxy: getFinancialDashboard(authCtx, period) / POST /api/admin/auth/verify
        %% [OPT-FASE0-INGRESS]
        Note over Proxy,Ctrl: Fase 0 — ipPreLimiter() (300 req/min por IP, memoria local, 0 comandos Upstash) + rateLimiter Redis (prefix "admin") cortan la avalancha antes de gastar verifyAdminRbacAndMfa() contra Supabase
        alt Cuota de tráfico excedida (ipPreLimiter / Redis prefix "admin")
            Proxy-->>UI: 429 Too Many Requests
            UI-->>Adm: showAuthError("Demasiadas solicitudes")
        else Dentro de cuota
            Proxy->>Proxy: verifyRbacAndMfa(authCtx)
            Proxy->>SessEnt: verifyRbacAndMfa(jwt, mfaToken)
            SessEnt->>DB: verifyAdminRbacAndMfa(jwt, mfaToken)
            DB-->>SessEnt: sessionRow { admin_id, role, mfa_verified }
            SessEnt->>SessEnt: new(sessionRow)
            SessEnt-->>Proxy: AdminSession (role, mfa_verified)
            alt JWT ausente o inválido
                Proxy-->>UI: 401 Unauthorized
                UI-->>Adm: showAuthError("Sesión inválida o expirada")
            else Sin MFA aal2 o rol insuficiente (p. ej. AUDITOR en escritura)
                Proxy-->>UI: 403 Forbidden { code: "MFA_REQUIRED" / "FORBIDDEN" }
                UI-->>Adm: showAuthError("MFA aal2 requerido o rol insuficiente")
            else Autorizado (SUPER_ADMIN / FINANCE / AUDITOR + MFA aal2 verificado)
                opt POST /api/admin/auth/verify
                    Proxy-->>UI: 200 OK { authorized: true, role }
                end
                Proxy->>Dec: getFinancialDashboard(authCtx, period)
                Dec->>Ctrl: getFinancialDashboard(authCtx, period)

                %% Fase 2: Strategy (Agregación desacoplada)
                rect rgb(245, 255, 245)
                    Note over Ctrl,DB: Patrón Strategy: Agregación Polimórfica de KPIs
                    Ctrl->>ACtx: executeFullDashboard(period)
                    loop Por cada estrategia registrada (GMV/MRR, UnitEconomics, Burn, Costs, Escrow)
                        ACtx->>Strat: calculate(period)
                        Strat->>KpiEnt: findByMetricAndPeriod(metricKey, period)
                        KpiEnt->>DB: queryProjection(metricKey, period)
                        DB-->>KpiEnt: projectionRow
                        KpiEnt->>KpiEnt: new(projectionRow)
                        KpiEnt-->>Strat: datos de KpiProjection
                        Strat-->>ACtx: resultado parcial
                    end
                    ACtx-->>Ctrl: dashboardConsolidado
                end

                Ctrl-->>Dec: dashboardConsolidado
                Dec->>Aud: log(adminId, "VIEW_FINANCIAL_DASHBOARD", "dashboard", ip, metadata)
                Aud->>AudEnt: create(auditEntry)
                AudEnt->>AudEnt: new(auditEntry)
                AudEnt->>DB: insertAuditLog(auditEntry)
                DB-->>AudEnt: persistedAuditLog
                AudEnt-->>Aud: persistedAuditLog
                Dec-->>Proxy: dashboardConsolidado
                Proxy-->>UI: 200 OK dashboardConsolidado
                UI-->>Adm: renderDashboard(dashboardConsolidado)
            end
        end
    end

    %% Fase 2: Mutación Financiera + Decorator + Outbox (mitiga DT5 y DT7)
    rect rgb(255, 250, 240)
        Note over Adm,DB: Patrón Decorator + Transactional Outbox: Mutaciones Auditadas (SUPER_ADMIN / FINANCE) y Proyección Incremental (DT5)
        Adm->>UI: Registra/elimina gasto o activo, actualiza tesorería o ejecuta depósito
        UI->>Proxy: createExpense(authCtx, expenseDto)
        Proxy->>Proxy: verifyRbacAndMfa(authCtx) [WRITE_ROLES: SUPER_ADMIN, FINANCE]
        Proxy->>Dec: createExpense(authCtx, expenseDto)
        Dec->>Ctrl: createExpense(authCtx, expenseDto)

        Ctrl->>ERep: createExpense(expenseDto)
        ERep->>ExpEnt: create(expenseData)
        ExpEnt->>ExpEnt: new(expenseData)
        ExpEnt->>DB: insertManualExpense(expenseData)
        DB-->>ExpEnt: ManualExpense
        ExpEnt-->>ERep: ManualExpense
        ERep-->>Ctrl: expense

        %% Publicación en Outbox + wake() inmediato en FinancialOutboxWorker
        Ctrl->>Bus: notify({ type: "ExpenseRecorded", payload: expense })
        Bus->>DB: INSERT financial_events_outbox
        Bus->>Obs: wake()
        Obs->>DB: claim_outbox_event_atomic (FOR UPDATE SKIP LOCKED)
        DB-->>Obs: evento reclamado
        Obs->>KpiEnt: upsertProjection(projectionData)
        KpiEnt->>DB: atomic_apply_kpi_delta(projectionData)
        DB-->>KpiEnt: kpi_monthly_projections actualizada
        KpiEnt-->>Obs: KpiProjection actualizada

        Ctrl-->>Dec: expense
        Dec->>Aud: log(adminId, "CREATE_MANUAL_EXPENSE", expense.id, ip, metadata)
        Aud->>AudEnt: create(auditEntry)
        AudEnt->>AudEnt: new(auditEntry)
        AudEnt->>DB: insertAuditLog(auditEntry)
        DB-->>AudEnt: persistedAuditLog
        AudEnt-->>Aud: persistedAuditLog
        Dec-->>Proxy: expense
        Proxy-->>UI: 201 Created expense

        opt Subflujos de Tesorería, Activos y Eliminación (POST /treasury, POST/DELETE /assets, DELETE /expenses/:id)
            Note over UI,DB: Misma cadena Proxy (SUPER_ADMIN/FINANCE + MFA aal2) -> AuditLoggingDecorator -> Ctrl -> Outbox/wake() -> AuditLog
            Ctrl->>TRep: updateCashBalance(cashBalanceCents) [POST /api/admin/treasury]
            TRep->>DB: RPC atomic_update_treasury + INSERT company_treasury_movements
            Ctrl->>ARep: createAsset(assetDto) / deleteAsset(assetId) [POST/DELETE /api/admin/assets]
            ARep->>DB: insertCompanyAsset / deleteCompanyAsset
            Ctrl->>ERep: deleteExpense(expenseId) [DELETE /api/admin/expenses/:id]
            ERep->>DB: deleteManualExpense(expenseId)
        end

        opt Depósito administrativo en billetera (CU18 — POST /api/wallet/deposit)
            Note over UI,Proxy: Fase 1 (D07-RBAC): wallet.routes.js exige AdminAuthProxy.requireAdminRole(['SUPER_ADMIN', 'FINANCE']) (excluye AUDITOR) y createAdminDepositLimiter (10 req / 15 min, clave u:${req.user?.id || req.ip})
            UI->>Proxy: depositAdmin(authCtx, targetUserId, amount)
            Proxy->>Dec: depositAdmin(authCtx, targetUserId, amount)
            Dec->>Ctrl: depositAdmin(authCtx, targetUserId, amount)
            Ctrl->>WSvc: deposit(targetUserId, amount)
            WSvc->>TreasEnt: deposit(targetUserId, amount)
            TreasEnt->>DB: RPC atomic_deposit(targetUserId, amount)
            DB-->>TreasEnt: transaction
            TreasEnt->>TreasEnt: new(transaction)
            TreasEnt-->>WSvc: transaction
            WSvc-->>Ctrl: result
            Ctrl->>Bus: notify({ type: "TransactionSettled", payload: result })
            Bus->>DB: INSERT financial_events_outbox
            Bus->>Obs: wake()
            Obs->>DB: claim_outbox_event_atomic
            Obs->>KpiEnt: upsertProjection(projectionData)
            KpiEnt->>DB: atomic_apply_kpi_delta(projectionData)
            DB-->>KpiEnt: kpi_monthly_projections actualizada
            KpiEnt-->>Obs: KpiProjection actualizada
            Ctrl-->>Dec: result
            Dec->>Aud: log(adminId, "ADMIN_WALLET_DEPOSIT", targetUserId, ip, { amount })
            Aud->>AudEnt: create(auditEntry)
            AudEnt->>AudEnt: new(auditEntry)
            AudEnt->>DB: insertAuditLog(auditEntry)
            DB-->>AudEnt: persistedAuditLog
            AudEnt-->>Aud: persistedAuditLog
            Dec-->>Proxy: result
            Proxy-->>UI: 200 OK Depósito auditado
        end
    end
    %% [OPT-FASES-TAIL] Fase 0/1 — Outbox financiero adaptativo, wake() y apagado limpio
    rect rgb(250, 245, 255)
        Note over WSvc,Obs: Fase 0 — FinancialOutboxWorker.wake() cableado en el camino de escritura (0 ms de espera)
        WSvc->>Bus: evento financiero (settlePayPalDeposit / settleCampaignRewards)
        Bus->>Obs: financialOutboxWorker.wake() (no-op si el worker no esta iniciado)
        Obs->>Obs: scheduler.wake() -> _schedule(0) -> processBatch()
        Note over Obs,DB: Wake tambien en PayPalPaymentProcessor (captura) y CampaignRepository.rpcAtomicSettleCampaign (liquidacion atomica)
        Obs->>DB: claim_outbox_event_atomic (FOR UPDATE SKIP LOCKED)
        DB-->>Obs: eventos reclamados (claimed > 0 -> hadWork = true)
        Obs->>Obs: drenaje inmediato hasta vaciar la cola, la proyeccion en kpi_monthly_projections no espera al tick
        loop En reposo (claimed = 0)
            Obs->>DB: claim_outbox_event_atomic -> 0 filas
            Obs->>Obs: _currentIntervalMs = min(_currentIntervalMs * 2, DEFAULT_MAX_POLL_INTERVAL_MS = 30000) (5 s -> 30 s)
        end
        Note over TRep,DB: Fase 0 — CampaignReconciliationService y EscrowReconciliationService: 60 s -> 300 s (DEFAULT_RECONCILIATION_INTERVAL_MS = RECONCILIATION_INTERVAL_MS = 300000)
        Note over Proxy,DB: Fase 1 — SIGTERM/SIGINT en index.js: financialOutboxWorker.stop() + CampaignReconciliationService.stop() + EscrowReconciliationService.stop() + keyVaultService.stopAutoRefresh() + closeAllDrivers() + redisCache.disconnect()
    end
```

### 5.1 Niveles de Seguridad Transaccional (ACID y Cerramiento)

| Transacción / Operación | Cerramiento (*Locking*) | Aislamiento (ANSI SQL) | Consistencia | Durabilidad | Atomicidad |
| :--- | :--- | :--- | :--- | :--- | :--- |
| **Control de tráfico administrativo** (`ipPreLimiter` + `rateLimiter` Redis `prefix: 'admin'`) | **Sin bloqueo BD** (script Lua atómico en Redis y contadores en memoria local) | N/A (Redis / memoria de proceso) | **Eventual (Eventual)** | **En Memoria (No Durability)** | Operación atómica por ventana fija en Redis (`incrementWindowAtomic`) y conteo en memoria local sin transacción SQL |
| **Actualización de tesorería** (`POST /api/admin/treasury`) | Nivel de **fila** (bloqueo optimista por `version` en `company_treasury`) | **Read Committed** (default PostgreSQL) | **Fuerte (Strong)** | **Síncrona / Estricta (Strict)** | RPC `atomic_update_treasury(expected_version)` actualiza `company_treasury` e inserta asiento en `company_treasury_movements` en una sola transacción; rechaza conflicto de versión si cambió concurrentemente |
| **Depósito administrativo en billetera** (`POST /api/wallet/deposit`) | Nivel de **fila** (`FOR UPDATE` sobre fila destino en `users`) | **Read Committed** (default PostgreSQL) | **Fuerte (Strong)** | **Síncrona / Estricta (Strict)** | RPC `atomic_deposit` (con `SELECT FOR UPDATE`, intacta en `D07-RBAC`) acredita `users.credits` e inserta asiento *append-only* en `transactions` de forma indivisible; restringida a `SUPER_ADMIN`/`FINANCE` + `createAdminDepositLimiter` (`10 req / 15 min`). Si falla un paso se revierte todo |
| **Gestión de gastos y activos + auditoría** (`POST/DELETE /api/admin/expenses`, `/assets`, lecturas CU17) | Nivel de **fila** (PK / FK en `manual_expenses`, `company_assets` y `audit_logs`) | **Read Committed** (default PostgreSQL) | **Fuerte (Strong)** | **Síncrona / Estricta (Strict)** | Mutación DML en PostgreSQL + inserción *append-only* inmutable en `audit_logs` por `AuditLoggingDecorator` y encolado en `financial_events_outbox` |
| **Proyección incremental de KPIs** (`FinancialOutboxWorker` → `kpi_monthly_projections`) | Nivel de **fila** (`FOR UPDATE SKIP LOCKED` en `claim_outbox_event_atomic` y `UNIQUE` en `uq_kpi_monthly_projections_key`) | **Read Committed** (default PostgreSQL) | **Eventual (Eventual)** | **Síncrona / Estricta (Strict)** | Reclamo exclusivo sin contención (`claim_outbox_event_atomic`) + RPC `atomic_apply_kpi_delta` que aplica el delta y marca procesado el evento en PostgreSQL |

---

> [!NOTE]
> **Postcondición y Trazabilidad de Estereotipos y Deudas Técnicas**:
> - **`<<boundary>>`**: `AdminUI` (interfaz administrativa) y `Database` (persistencia y verificación en Supabase PostgreSQL).
> - **`<<interface>>`**: `IAdminOperations` (contrato común para Proxy, Decorator y Controlador), `IMetricAggregationStrategy` (estrategia de cálculo de KPIs), `IFinancialEventSubject` e `IKpiProjectionObserver` (bus y observadores de proyecciones).
> - **`<<control>>`**: `control_AuditarFinanzasYTesoreria` (fabricación pura), `AdminAuthProxy` (Protection Proxy RBAC+MFA), `AuditLoggingDecorator` (Decorator de auditoría), `AuditLogService`, `AnalyticsContext`, estrategias concretas (`GmvMrrStrategy`, `UnitEconomicsStrategy`, `BurnRateRunwayStrategy`, `OperationalCostsStrategy`, `EscrowHealthStrategy`), `FinancialEventBus`, `FinancialOutboxWorker` (`AdaptivePollScheduler` `5 s → 30 s` + `wake()`), repositorios (`TreasuryRepository`, `ExpenseRepository`, `AssetRepository`), `WalletService` y `CostEtlEngine`.
> - **`<<entity>>`**: `AdminSession`, `CompanyTreasury`, `ManualExpense`, `CompanyAsset`, `OperationalCost`, `KpiProjection` y `AuditLog`.
> - **Mitigación de Deudas Técnicas**: Elimina la dependencia de `x-admin-password` compartido (**DT8**) mediante `AdminAuthProxy` (RBAC + MFA); elimina el desfase de 6–24h del cron `analyticsAggregator` (**DT5**) mediante `FinancialEventBus` + `FinancialOutboxWorker`; y garantiza auditoría inmutable uniforme en todas las operaciones financieras sobre `audit_logs` (**DT7**).

---

## 6. Persistencia, Infraestructura y Recursos

### Objetos de Base de Datos (Supabase PostgreSQL)
Esquemas de referencia: [DER_06_Finanzas_Admin_Tesoreria_Costos_Matviews](../D_entidad_Relacion/DER_06_Finanzas_Admin_Tesoreria_Costos_Matviews.md), [DER_01_Identidad_Billetera_PayPal](../D_entidad_Relacion/DER_01_Identidad_Billetera_PayPal.md) y [D_Entidad_Relacion](../D_entidad_Relacion/D_Entidad_Relacion.md).

| Tipo | Objeto | Rol en CU17 / CU18 |
| :--- | :--- | :--- |
| **Tabla** | `admin_roles` | Control RBAC (`SUPER_ADMIN`, `FINANCE`, `AUDITOR`) validado junto a MFA `aal2` por `AdminAuthProxy`. |
| **Tabla** | `company_treasury` / `company_treasury_movements` | Saldo de caja corporativa (`cash_balance_cents`) e historial inmutable de movimientos gestionados en CU18 y leídos para *Runway* en CU17. |
| **Tabla** | `manual_expenses` / `company_assets` | Gastos operativos manuales y activos amortizables (`company_assets` con `CHECK (initial_cost_cents > 0)` y `CHECK (annual_depreciation_rate_pct BETWEEN 0 AND 100)`). |
| **Tabla** | `operational_costs` | Costos de infraestructura cloud consumidos por `OperationalCostsStrategy` (`CHECK (amount_cents >= 0)`). |
| **Tabla / Índice** | `kpi_monthly_projections` (`uq_kpi_monthly_projections_key`) | Proyecciones incrementales mensuales de KPIs (`gmv_cents`, `mrr_cents`, `net_burn_cents`) actualizadas en tiempo real (DT5), con unicidad por clave/período vía `uq_kpi_monthly_projections_key`. |
| **Tabla** | `financial_events_outbox` | Cola transaccional de eventos financieros (`ExpenseRecorded`, `TreasuryUpdated`, `TransactionSettled`). |
| **Tabla** | `audit_logs` | Registro inmutable de lecturas de dashboard y mutaciones financieras (`AuditLoggingDecorator`). |
| **Tabla** | `users` (`credits`) / `transactions` | Saldo de billetera de usuarios (`users.credits`) y asientos contables acreditados por `POST /api/wallet/deposit` (CU18). |
| **Vistas / RPCs** | `mv_monthly_revenue`, `mv_monthly_kpis_by_type`, `get_admin_dashboard_snapshot(p_months, p_startup_months)`, `claim_outbox_event_atomic`, `atomic_deposit`, `atomic_update_treasury`, `atomic_apply_kpi_delta`, `get_revenue_concentration` | Vistas materializadas reales refrescadas exclusivamente por `analyticsAggregator.js` vía `MaintenanceRepository.refreshMaterializedView` (evaluación dinámica de `DRY_RUN === 'true'` en `run()`, sin `.select('count')`, sin `mv_active_resources` y sin llamada duplicada a `mcpLogCleaner`, `D16`); snapshot read-only `public.get_admin_dashboard_snapshot` (`AnalyticsRepository` sobre `BaseRepository`, `SECURITY DEFINER`, `service_role`-only, `deleted_at IS NULL` en `operational_costs`/`manual_expenses`/`company_assets`, `D17`); y RPCs atómicas (`FOR UPDATE SKIP LOCKED` en outbox, depósito atómico, actualización de tesorería, delta incremental de KPIs y concentración de ingresos). La RPC operativa `purge_expired_operational_data` jamás toca `transactions`, `escrow_holds`, `audit_logs`, `paypal_payments` ni `campaign_settlement_ledger`. |

### Infraestructura y Recursos

| Nodo (`Recursos_hardware/`) | Función en CU17 / CU18 | Parámetro / Restricción Clave |
| :--- | :--- | :--- |
| **[01_Cliente_Navegador_Edge](../Recursos_hardware/01_Cliente_Navegador_Edge.md)** | Renderiza `AdminUI` (`/admin`, modularizado en `frontend/src/components/admin/`: `AdminKpiCards`, `AdminCharts`, `AdminStatCard`, `D18`) para auditoría de KPIs y gestión de tesorería. | Sesión autenticada con JWT + MFA TOTP (`aal2`, verificado siempre en vivo por `AdminAuthProxy`, `D21`). |
| **[02_Vercel_Edge_CDN](../Recursos_hardware/02_Vercel_Edge_CDN.md)** | Sirve la aplicación Next.js y enruta `/api/admin/*` y `/api/wallet/*`. | Distribución Edge sin estado. |
| **[03_Render_Backend_API_Workers](../Recursos_hardware/03_Render_Backend_API_Workers.md)** | Ejecuta Express API (`AdminAuthProxy`, `AuditLoggingDecorator` con dedup `readAuditDedupMs: 300000` en GET y mutaciones síncronas, `control_AuditarFinanzasYTesoreria`, `AnalyticsContext`), `ipPreLimiter` (`300 req/min` local), `analyticsAggregator.js` y `FinancialOutboxWorker`. | `AdaptivePollScheduler` (`5 s → 30 s` + `wake()` en `0 ms`); `FinancialOutboxWorker.drain(10000)` en `gracefulShutdown` (`D11`); `analyticsAggregator.js` sale de `DRY_RUN` permanente y refresca solo `mv_monthly_revenue` y `mv_monthly_kpis_by_type` vía `MaintenanceRepository.refreshMaterializedView` (`D16`); reconciliadores de campaña/escrow cada `300 s`. |
| **[05_Upstash_Redis](../Recursos_hardware/05_Upstash_Redis.md)** | Rate limiting distribuido de rutas administrativas (`prefix: 'admin'`) y caché del dashboard consolidado (`admin:dashboard:v1:*`, TTL `60s`, invalidación inmediata en mutaciones de tesorería/gastos/activos/ETL/CSV, `D17`). | Aislado del resto de planos de tráfico; fallback local acotado en memoria. |
| **[06_Supabase_Cloud](../Recursos_hardware/06_Supabase_Cloud.md)** | Persistencia relacional, verificación RBAC+MFA **en vivo** (excluida del micro-caché JWT `<= 30s`, `D21`), RPC `public.get_admin_dashboard_snapshot` (`35–38` queries → `1`, `D17`), outbox transaccional (`FOR UPDATE SKIP LOCKED`), auditoría y depósitos atómicos. | Cierre limpio en `SIGTERM/SIGINT` drenando `FinancialOutboxWorker.drain(10000)` antes de desconectar drivers/Redis (`D11`); `purge_expired_operational_data` excluye explícitamente `transactions`, `escrow_holds`, `audit_logs`, `paypal_payments` y `campaign_settlement_ledger` (`D16`). |
