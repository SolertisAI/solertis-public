relacionado con
- [D_CU](../D_CU.md)
- [CU_Actor_04_Administrador](CU_Actor_04_Administrador.md)
- [DER_06_Finanzas_Admin_Tesoreria_Costos_Matviews](../D_entidad_Relacion/DER_06_Finanzas_Admin_Tesoreria_Costos_Matviews.md)
- [D_Despliegue_Global](../D_Despliegue_Global.md)

# CU19: ETL de Costos Operativos e Importación CSV

Este documento especifica el **Caso de Uso 19 (CU19)**, encargado de la ingesta periódica (vía adaptadores de facturación cloud o cron) y manual (vía importación CSV segura) de los costos operativos de infraestructura (Supabase, Neo4j, Render) para calcular márgenes operativos, refrescar vistas materializadas y emitir eventos financieros en el outbox.

---

## 1. Ficha Funcional

| Campo | Especificación |
| :--- | :--- |
| **Identificador** | `CU19` |
| **Nombre** | Ejecutar ETL de Costos Operativos e Importación CSV |
| **Objetivo** | Ejecutar la ingesta periódica o manual (CSV) de costos operativos de infraestructura (Supabase, Neo4j, Render) para calcular márgenes y refrescar KPIs financieros. |
| **Actores Iniciadores** | - **Administrador** (`SUPER_ADMIN` o `FINANCE` en `admin_roles`, autenticado con JWT + MFA TOTP `aal2`).<br>- **Cron mensual** (`backend/cron/costEtlRunner.js`) en ejecuciones programadas/CLI. |
| **Actores Secundarios** | - **Supabase PG** (tablas `operational_costs`, `financial_events_outbox`, `audit_logs`, `admin_roles`; vistas `mv_monthly_revenue`, `mv_monthly_kpis_by_type`; RPC `refresh_materialized_view`).<br>- **APIs de Billing Cloud** (adaptadores `SupabaseBillingAdapter`, `Neo4jBillingAdapter`, `RenderBillingAdapter` — stubs actuales). |
| **Precondiciones** | 1. Sesión JWT válida verificada por Supabase Auth.<br>2. Rol activo del usuario en `admin_roles` igual a `SUPER_ADMIN` o `FINANCE` (el rol `AUDITOR` queda bloqueado con `403`).<br>3. Segundo factor MFA TOTP verificado en nivel `aal2`.<br>4. Para `POST /api/admin/etl/import-csv`, el archivo CSV debe existir como ruta relativa válida dentro de `backend/scratch/`. |

### Flujo Principal

#### Variante A — Ejecución de ETL (`POST /api/admin/etl/run` o Cron `costEtlRunner.js`)
1. El Administrador envía `POST /api/admin/etl/run` con `{ year, month, providers }` (o el cron `costEtlRunner.js` invoca directamente `CostEtlEngine.runOnce()`).
2. `AdminAuthProxy` valida el JWT, verifica el rol `SUPER_ADMIN` o `FINANCE` en `admin_roles` y comprueba MFA `aal2`.
3. `AuditLoggingDecorator` delega la ejecución a `control_AuditarFinanzasYTesoreria.runCostEtl(authCtx, periodParams)`.
4. `CostEtlEngine.runOnce({ year, month, providers })` itera sobre los adaptadores registrados (`SupabaseBillingAdapter`, `Neo4jBillingAdapter`, `RenderBillingAdapter`), filtrando por `providers` si se especificó, e invoca `adapter.fetchBilling(period)`.
5. Por cada ítem devuelto, realiza un `upsert` en `operational_costs` con clave de conflicto `(provider, service, billing_period)`.
6. Invoca `CostEtlEngine._refreshViews()`, que ejecuta la RPC `refresh_materialized_view` sobre `mv_monthly_revenue` y `mv_monthly_kpis_by_type`.
7. `control_AuditarFinanzasYTesoreria` calcula `totalLoadedCents` de los ítems cargados y publica de forma *best-effort* el evento `COST_ETL_COMPLETED` en `FinancialEventBus` → `financial_events_outbox`.
8. `AuditLoggingDecorator` registra la acción `ADMIN_RUN_ETL` en `audit_logs` y retorna `{ period, results }` con estado HTTP `200`.

#### Variante B — Importación Manual CSV (`POST /api/admin/etl/import-csv`)
1. El Administrador envía `POST /api/admin/etl/import-csv` con `{ filePath }`.
2. `AdminAuthProxy` valida JWT, rol `SUPER_ADMIN`/`FINANCE` y MFA `aal2`.
3. `AdminController.importCsv` verifica la presencia de `filePath` y delega en `AuditLoggingDecorator.importCsv(authCtx, filePath)`.
4. `control_AuditarFinanzasYTesoreria.importCsv` instancia `CsvImportAdapter` y llama a `importAndPersist(filePath)`.
5. `CsvImportAdapter.importFromFile(filePath)` valida que el path sea relativo, lo resuelve con `fs.realpathSync` dentro de `backend/scratch/`, parsea las filas CSV (`provider,service,billing_period,amount_cents,currency,invoice_url`) y persiste cada registro en `operational_costs` (conflicto `provider, service, billing_period`, `ignoreDuplicates: true`).
6. `AuditLoggingDecorator` registra la acción `ADMIN_IMPORT_CSV` en `audit_logs` y retorna `{ total, loaded, items }` con estado HTTP `200`.

### Flujos Alternativos / Errores

| Código HTTP | Condición | Comportamiento |
| :--- | :--- | :--- |
| **`400 Bad Request`** | Falta `filePath` en `/etl/import-csv`, `filePath` es absoluto, intenta escapar con `..`, apunta a un *symlink* fuera de `backend/scratch/` o el archivo no existe. | `AdminController` / `CsvImportAdapter` rechaza la petición antes de leer el sistema de archivos. |
| **`401 Unauthorized`** | Token JWT ausente, inválido o expirado. | `AdminAuthProxy` interrumpe la llamada y deniega el acceso. |
| **`403 Forbidden`** | Sesión sin nivel MFA `aal2` (`{ code: 'MFA_REQUIRED' }`), usuario sin rol en `admin_roles`, o rol `AUDITOR` (solo lectura, sin permiso de escritura/ETL). | `AdminAuthProxy` (`verifyRbacAndMfa` / `requireAdminRole`) bloquea la operación. |
| **`500 Internal Server Error`** | Fallo inesperado en adaptadores/BD no capturado por ítem o error de lectura/parseo fuera de las validaciones de entrada. | El manejador global de Express retorna error `500` y registra el incidente en `logger`. *(Nota: errores individuales de un adaptador o de `refresh_materialized_view` se registran por ítem/vista sin abortar el resto del lote).* |

### Postcondiciones y Reglas de Negocio
- **Protección anti-LFI y symlinks (`CsvImportAdapter`)**: Toda ruta en `import-csv` debe ser relativa y su resolución real (`fs.realpathSync`) debe permanecer estrictamente dentro de `backend/scratch/`. Se bloquean rutas absolutas, escapes `..` y enlaces simbólicos hacia archivos sensibles (ej. `backend/.env`).
- **Trazabilidad de Auditoría**: Toda ejecución HTTP exitosa queda registrada de forma inmutable en `audit_logs` con acción `ADMIN_RUN_ETL` o `ADMIN_IMPORT_CSV` por `AuditLoggingDecorator`.
- **Evento Financiero Outbox**: `runCostEtl` publica `COST_ETL_COMPLETED` en `financial_events_outbox` (`aggregate_type: 'operational_costs'`) con el delta de costos cargados (`operational_cost_delta_cents`) para mantener sincronizadas las proyecciones incrementales.
- **Refresco de Vistas Materializadas**: Al finalizar `CostEtlEngine.runOnce`, se invoca la RPC `refresh_materialized_view` exclusivamente sobre la lista blanca `['mv_monthly_revenue', 'mv_monthly_kpis_by_type']`.

---

## 2. Contrato de Interfaz (API / Trigger)

### `POST /api/admin/etl/run`
- **Headers requeridos**: `Authorization: Bearer <JWT>` (usuario con rol `SUPER_ADMIN` o `FINANCE` y MFA `aal2`).
- **Body (JSON)**:
  ```json
  {
    "year": 2026,
    "month": 6,
    "providers": ["supabase", "neo4j", "render"]
  }
  ```
  *(Todos los campos son opcionales; por defecto usa año/mes UTC actual y todos los adaptadores registrados).*
- **Respuestas HTTP**:
  - `200 OK`: `{ "period": { "year": 2026, "month": 6 }, "results": [ { "provider": "...", "service": "...", "status": "loaded", "amount_cents": 2500 } ] }`
  - `401 Unauthorized`: `{ "error": "..." }` (JWT inválido/ausente).
  - `403 Forbidden`: `{ "error": "...", "code": "MFA_REQUIRED" }` (sesión sin MFA `aal2`, rol `AUDITOR` o usuario sin privilegios de escritura admin).
  - `500 Internal Server Error`: `{ "error": "..." }`.

### `POST /api/admin/etl/import-csv`
- **Headers requeridos**: `Authorization: Bearer <JWT>` (rol `SUPER_ADMIN` o `FINANCE` + MFA `aal2`).
- **Body (JSON)**:
  ```json
  {
    "filePath": "costs_2026_06.csv"
  }
  ```
- **Respuestas HTTP**:
  - `200 OK`: `{ "total": 3, "loaded": 3, "items": [ { "provider": "supabase", "service": "database", "billing_period": "2026-06-01", "amount_cents": 2500, "currency": "USD", "invoice_url": null, "raw_data": {} } ] }`
  - `400 Bad Request`: `{ "error": "filePath is required" }` o error de validación de ruta/LFI (`CsvImportAdapter`).
  - `401 Unauthorized`: `{ "error": "..." }` (JWT inválido/ausente).
  - `403 Forbidden`: `{ "error": "...", "code": "MFA_REQUIRED" }` (MFA != `aal2`, rol `AUDITOR` o sin privilegios).
  - `500 Internal Server Error`: `{ "error": "..." }`.

### Trigger CLI / Cron (`backend/cron/costEtlRunner.js`)
- Ejecución directa en Node.js (`YEAR`, `MONTH`, `PROVIDERS` por variables de entorno) instanciando `CostEtlEngine` y llamando a `runOnce(...)`.

---

## 3. Arquitectura y Patrones GoF

El caso de uso combina **BCE (Boundary-Control-Entity)** con los siguientes patrones GoF:

| Patrón GoF | Categoría | Participantes | Responsabilidad en CU19 |
| :--- | :--- | :--- | :--- |
| **Protection Proxy** | Estructural | `AdminAuthProxy` | Factory estática de middleware (`verifyRbacAndMfa`, `requireAdminRole`) que valida JWT, rol RBAC (`SUPER_ADMIN`/`FINANCE`) en `admin_roles` y nivel MFA `aal2` antes de delegar al controlador. |
| **Decorator** | Estructural | `AuditLoggingDecorator` | Envuelve la operación administrativa para registrar de forma inmutable `ADMIN_RUN_ETL` y `ADMIN_IMPORT_CSV` en `audit_logs` mediante `_recordAudit`. |
| **Adapter** | Estructural | `SupabaseBillingAdapter`, `Neo4jBillingAdapter`, `RenderBillingAdapter`, `CsvImportAdapter` | Unifica por convención (`static get provider()` + `fetchBilling(period)`) la obtención de registros de costos heterogéneos (APIs cloud o archivos CSV locales) bajo un formato normalizado para `operational_costs`. |
| **Facade / Engine** | Estructural | `CostEtlEngine` (+ `control_AuditarFinanzasYTesoreria`) | Orquesta la iteración de adaptadores, el `upsert` idempotente, el refresco de vistas materializadas y la emisión del evento `COST_ETL_COMPLETED` al bus financiero. |

---

## 4. Diagrama de Clases (BCE + GoF)

```mermaid
classDiagram
    class AdminPanelUI {
        <<boundary>>
        +triggerRunEtl(year, month, providers)
        +triggerImportCsv(filePath)
        +showEtlResult(result)
        +showError(status, message)
    }

    class AdminAuthProxy {
        <<control>>
        +verifyRbacAndMfa(req, res, next)$
        +requireAdminRole(allowedRoles)$
    }

    class AuditLoggingDecorator {
        <<control>>
        -control_AuditarFinanzasYTesoreria wrapped
        -AuditLogService auditSvc
        +runCostEtl(authCtx, periodParams)
        +importCsv(authCtx, filePath)
        -_recordAudit(authCtx, action, resourceId, metadata)
    }

    class control_AuditarFinanzasYTesoreria {
        <<control>>
        -CostEtlEngine etlEngine
        -Function csvAdapterFactory
        -FinancialEventBus eventBus
        +runCostEtl(authCtx, periodParams)
        +importCsv(authCtx, filePath)
        -_publishFinancialEventBestEffort(event)
    }

    class CostEtlEngine {
        <<control>>
        -Map~string, Object~ adapters
        +registerAdapter(adapter)
        +runOnce(periodParams)
        -_refreshViews()
    }

    class SupabaseBillingAdapter {
        <<control>>
        +static get provider() string
        +fetchBilling(period) Promise~CostItem[]~
    }

    class Neo4jBillingAdapter {
        <<control>>
        +static get provider() string
        +fetchBilling(period) Promise~CostItem[]~
    }

    class RenderBillingAdapter {
        <<control>>
        +static get provider() string
        +fetchBilling(period) Promise~CostItem[]~
    }

    class CsvImportAdapter {
        <<control>>
        +static get provider() string
        +fetchBilling(period) Promise~CostItem[]~
        +importFromFile(filePath) Promise~CostItem[]~
        +importAndPersist(filePath) Promise~ImportSummary~
    }

    class FinancialEventBus {
        <<control>>
        +publish(event)
    }

    class Database {
        <<boundary>>
        +verifyAdminRole(userId)
        +upsertOperationalCosts(items)
        +refreshMaterializedView(viewName)
        +insertFinancialOutbox(event)
        +insertAuditLog(entry)
    }

    AdminPanelUI --> AdminAuthProxy : HTTP POST
    AdminAuthProxy --> AuditLoggingDecorator : middleware next() si RBAC+MFA OK
    AuditLoggingDecorator --> control_AuditarFinanzasYTesoreria : delega y audita
    control_AuditarFinanzasYTesoreria --> CostEtlEngine : runOnce()
    control_AuditarFinanzasYTesoreria --> CsvImportAdapter : importAndPersist()
    control_AuditarFinanzasYTesoreria --> FinancialEventBus : COST_ETL_COMPLETED
    CostEtlEngine o-- SupabaseBillingAdapter : adapter
    CostEtlEngine o-- Neo4jBillingAdapter : adapter
    CostEtlEngine o-- RenderBillingAdapter : adapter
    CostEtlEngine o-- CsvImportAdapter : adapter
    CostEtlEngine --> Database : upsert + RPC refresh
    CsvImportAdapter --> Database : upsert operational_costs
    FinancialEventBus --> Database : outbox insert
    AuditLoggingDecorator --> Database : audit_logs insert
```

---

## 5. Diagrama de Secuencia

```mermaid
sequenceDiagram
    autonumber
    actor Admin as Administrador (SUPER_ADMIN / FINANCE)
    participant UI as AdminPanelUI
    participant Proxy as AdminAuthProxy
    participant Audit as AuditLoggingDecorator
    participant Ctrl as control_AuditarFinanzasYTesoreria
    participant Engine as CostEtlEngine
    participant Adapters as BillingAdapters (Supa/Neo4j/Render)
    participant Csv as CsvImportAdapter
    participant Bus as FinancialEventBus
    participant DB as Database (Supabase PG)

    alt Variante A: POST /api/admin/etl/run
        Admin->>UI: Ejecutar ETL (year, month, providers)
        UI->>Proxy: POST /api/admin/etl/run
        Proxy->>DB: verifyRbacAndMfa + requireAdminRole (JWT + admin_roles + MFA AAL2)
        alt Sin JWT (401) / MFA != aal2 (403 MFA_REQUIRED) / Rol AUDITOR (403)
            Proxy-->>UI: 401 Unauthorized / 403 Forbidden (MFA_REQUIRED)
        else Autorizado
            Proxy->>Audit: next() -> runCostEtl(authCtx, periodParams)
            Audit->>Ctrl: runCostEtl(authCtx, periodParams)
            Ctrl->>Engine: runOnce({ year, month, providers })
            loop Por cada adaptador habilitado
                Engine->>Adapters: fetchBilling(period)
                Adapters-->>Engine: items[]
                Engine->>DB: upsert operational_costs (onConflict: provider, service, billing_period)
            end
            Engine->>DB: RPC refresh_materialized_view('mv_monthly_revenue')
            Engine->>DB: RPC refresh_materialized_view('mv_monthly_kpis_by_type')
            Engine-->>Ctrl: { period, results }
            Ctrl->>Bus: publish(COST_ETL_COMPLETED)
            Bus->>DB: INSERT financial_events_outbox
            Ctrl-->>Audit: { period, results }
            Audit->>DB: _recordAudit -> INSERT audit_logs (ADMIN_RUN_ETL)
            Audit-->>UI: 200 OK { period, results }
        end
    else Variante B: POST /api/admin/etl/import-csv
        Admin->>UI: Importar CSV ({ filePath })
        UI->>Proxy: POST /api/admin/etl/import-csv
        Proxy->>DB: verifyRbacAndMfa + requireAdminRole (JWT + admin_roles + MFA AAL2)
        alt Sin JWT (401) / MFA != aal2 (403 MFA_REQUIRED) / Rol AUDITOR (403)
            Proxy-->>UI: 401 Unauthorized / 403 Forbidden (MFA_REQUIRED)
        else Autorizado
            Proxy->>Audit: next() -> importCsv(authCtx, filePath)
            Audit->>Ctrl: importCsv(authCtx, filePath)
            Ctrl->>Csv: importAndPersist(filePath)
            Csv->>Csv: Validar path relativo + realpathSync dentro de backend/scratch/
            alt Path inválido / LFI / symlink fuera de scratch
                Csv-->>Ctrl: ValidationError (path inválido / LFI)
                Ctrl-->>Audit: error 400 Bad Request
                Audit-->>UI: 400 Bad Request
            else Archivo CSV válido
                Csv->>DB: upsert operational_costs (ignoreDuplicates: true)
                Csv-->>Ctrl: { total, loaded, items }
                Ctrl-->>Audit: { total, loaded, items }
                Audit->>DB: _recordAudit -> INSERT audit_logs (ADMIN_IMPORT_CSV)
                Audit-->>UI: 200 OK { total, loaded, items }
            end
        end
    end
```

### 5.1 Niveles de Seguridad Transaccional (ACID y Cerramiento)

| Transacción / Operación | Cerramiento (*Locking*) | Aislamiento (ANSI SQL) | Consistencia | Durabilidad | Atomicidad |
| :--- | :--- | :--- | :--- | :--- | :--- |
| **Ingesta de costos ETL / CSV** (`POST /api/admin/etl/run`, `/import-csv`, `costEtlRunner.js`) | Nivel de **fila** (índice `UNIQUE(provider, service, billing_period)` en `operational_costs`) | **Read Committed** (default PostgreSQL) | **Fuerte (Strong)** | **Síncrona / Estricta (Strict)** | `upsert` idempotente en `operational_costs` (en CSV con `ignoreDuplicates: true`); cada ítem o lote se confirma o rechaza atómicamente sin duplicar registros |
| **Refresco de vistas materializadas** (`mv_monthly_revenue`, `mv_monthly_kpis_by_type`) | Sin bloqueo exclusivo de lectura (`REFRESH MATERIALIZED VIEW CONCURRENTLY`) | **Read Committed** (default PostgreSQL) | **Eventual (Eventual)** | **Síncrona / Estricta (Strict)** | RPC `refresh_materialized_view` con `CONCURRENTLY` sobre lista blanca; las lecturas concurrentes del dashboard no se bloquean y la vista cambia atómicamente al finalizar |
| **Emisión al outbox financiero** (`COST_ETL_COMPLETED` → `FinancialOutboxWorker`) | Nivel de **fila** (`INSERT` en `financial_events_outbox` y `FOR UPDATE SKIP LOCKED` al drenar) | **Read Committed** (default PostgreSQL) | **Eventual (Eventual)** | **Síncrona / Estricta (Strict)** | Inserción *best-effort* en `financial_events_outbox` que desacopla la actualización incremental de `kpi_monthly_projections` del cierre del ETL |
| **Registro de auditoría administrativa** (`ADMIN_RUN_ETL`, `ADMIN_IMPORT_CSV`) | Nivel de **fila** (`INSERT` *append-only* en `audit_logs`) | **Read Committed** (default PostgreSQL) | **Fuerte (Strong)** | **Síncrona / Estricta (Strict)** | Inserción atómica e inmutable en `audit_logs` ejecutada por `AuditLoggingDecorator` al concluir cada operación HTTP |

---

## 6. Persistencia, Infraestructura y Recursos

### Objetos de Base de Datos (Supabase PostgreSQL)

| Tipo | Objeto | Rol en CU19 |
| :--- | :--- | :--- |
| **Tabla** | `operational_costs` | Almacena los costos operativos normalizados por `(provider, service, billing_period)` con `amount_cents`, `currency`, `invoice_url` y `raw_data`. |
| **Tabla** | `financial_events_outbox` | Registra el evento `COST_ETL_COMPLETED` para actualización incremental de proyecciones financieras. |
| **Tabla** | `audit_logs` | Auditoría inmutable de ejecuciones `ADMIN_RUN_ETL` y `ADMIN_IMPORT_CSV`. |
| **Tabla** | `admin_roles` | Control RBAC (`SUPER_ADMIN`, `FINANCE`, `AUDITOR`) verificado por `AdminAuthProxy`. |
| **Vista Materializada** | `mv_monthly_revenue` | Agregado mensual de ingresos refrescado al cierre del ETL. |
| **Vista Materializada** | `mv_monthly_kpis_by_type` | Agregado mensual de KPIs por tipo refrescado al cierre del ETL. |
| **RPC** | `refresh_materialized_view(view_name)` | Función invocada por `CostEtlEngine._refreshViews()` para refrescar las vistas permitidas. |

### Infraestructura y Recursos

| Componente | Tecnología / Servicio | Función en CU19 |
| :--- | :--- | :--- |
| **Render Backend** | Node.js 22 / Express (`AdminController`, `CostEtlEngine`, `CsvImportAdapter`, `costEtlRunner.js`) | Ejecuta la API administrativa (`/api/admin/etl/*`), validación anti-LFI sobre `backend/scratch/` y el cron mensual. |
| **Supabase PG** | PostgreSQL gestionado + RLS + RPC | Persistencia de costos, outbox, auditoría, RBAC y refresco de vistas materializadas. |
| **APIs Externas** | Supabase Billing API, Neo4j Aura API, Render API *(stubs actuales)* | Proveedores de facturación cloud consumidos mediante adaptadores (`SupabaseBillingAdapter`, `Neo4jBillingAdapter`, `RenderBillingAdapter` con `static get provider()`; suplidos por `CsvImportAdapter` cuando no hay API activa). |
