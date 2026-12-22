relacionado con
- [D_CU](../D_CU.md)
- [D_Componentes_Global](../D_Componentes_Global.md)
- [D_Despliegue_Global](../D_Despliegue_Global.md)
- [CU17_CU18_Financiero_Tesoreria](CU17_CU18_Financiero_Tesoreria.md)
- [CU19_ETL_Costos_Operativos](CU19_ETL_Costos_Operativos.md)

# Caso de Uso por Actor — 1.4. Actor: Administrador de Plataforma

### 1.4. Actor: Administrador de Plataforma (`AdminAuthProxy`: JWT + `admin_roles` RBAC + MFA TOTP AAL2)

El **Administrador de Plataforma** (autenticado con JWT de Supabase Auth, rol activo `SUPER_ADMIN`, `FINANCE` o `AUDITOR` en la tabla `admin_roles`, y segundo factor **MFA TOTP verificado en nivel `aal2`**) audita el dashboard financiero y los KPIs de negocio (`CU17`), gestiona la tesorería corporativa con bloqueo optimista (`expected_version`), registra gastos manuales, administra activos amortizables y ejecuta depósitos administrativos auditados (`CU18`), además de disparar o importar el pipeline ETL de costos operativos (`CU19`, que también puede ser iniciado periódicamente por el **Cron `CostEtlRunner`**).

```mermaid
flowchart LR

    %% Actores Principales / Iniciadores
    subgraph ActorPrincipal ["Actores Iniciadores"]
        direction TB
        A4["👤<br/>Administrador<br/>(RBAC: SUPER_ADMIN / FINANCE / AUDITOR + MFA AAL2)"]
        A4_CRON["⚙️<br/>CostEtlRunner & FinancialOutboxWorker<br/>(Cron / Worker Asíncrono)"]
    end

    %% Casos de Uso
    subgraph CUAdmin ["Casos de Uso — Administrador (CU17, CU18, CU19)"]
        direction TB
        CU17(["CU17: Auditar Dashboard Financiero & KPIs"])
        CU18(["CU18: Gestionar Tesorería, Gastos, Activos & Depósito Admin"])
        CU19(["CU19: Ejecutar ETL de Costos Operativos & Importación CSV"])
    end

    %% Actores Secundarios y Sistemas Externos
    subgraph SecundariosAdmin ["Actores Secundarios & Sistemas Externos"]
        direction TB
        S_AUTH["🔐<br/>Supabase Auth<br/>(GoTrue JWT + MFA TOTP AAL2)"]
        S_PG[("🗄️<br/>Supabase PG<br/>(65 Tablas RLS + 54 RPCs /<br/>admin_roles / company_treasury / audit_logs)")]
        S_REDIS[("⚡<br/>Upstash Redis<br/>(Rate Limit Administrativo)")]
        S_SUPA_BILL["💳<br/>Supabase Billing API<br/>(Costos Infra BD)"]
        S_NEO_BILL["🕸️<br/>Neo4j Aura API<br/>(Facturación Grafo)"]
        S_REN_BILL["☁️<br/>Render API<br/>(Facturación Compute)"]
    end

    %% Relaciones Actor -> CU
    A4 --- CU17
    A4 --- CU18
    A4 --- CU19

    A4_CRON -. "proyecta deltas KPI (financial_events_outbox)" .-> CU17
    A4_CRON -. "ejecuta ETL programado" .-> CU19

    %% Dependencias entre Casos de Uso
    CU18 -. "<< include >> (emite evento a FinancialEventBus)" .-> CU17
    CU19 -. "<< include >> (actualiza costos operativos en KPIs)" .-> CU17

    %% Conexiones con Actores Secundarios / Sistemas Externos
    CU17 --- S_AUTH
    CU17 --- S_PG
    CU17 --- S_REDIS

    CU18 --- S_AUTH
    CU18 --- S_PG
    CU18 --- S_REDIS

    CU19 --- S_AUTH
    CU19 --- S_PG
    CU19 --- S_REDIS
    CU19 --- S_SUPA_BILL
    CU19 --- S_NEO_BILL
    CU19 --- S_REN_BILL

    %% Estilos
    style A4 fill:none,stroke:none
    style A4_CRON fill:none,stroke:none
    style ActorPrincipal fill:none,stroke:none
    style SecundariosAdmin fill:none,stroke:none
    style CUAdmin fill:none,stroke:#ccc,stroke-width:2px
```

---

### Matriz de Trazabilidad del Actor Administrador

| Caso de Uso | Controlador BCE (`backend/controls/`) | Actores Iniciadores | Sistemas Externos y Persistencia Secundaria |
| :--- | :--- | :--- | :--- |
| **[CU17](CU17_CU18_Financiero_Tesoreria.md)** | `control_AuditarFinanzasYTesoreria` + `AdminAuthProxy` + `AuditLoggingDecorator` | Administrador (`SUPER_ADMIN`, `FINANCE`, `AUDITOR`) + `FinancialOutboxWorker` | Supabase Auth (JWT + MFA TOTP `aal2`), Supabase PG (`admin_roles`, `kpi_monthly_projections`, `mv_monthly_revenue`, `mv_monthly_kpis_by_type`, `audit_logs`, RPC `get_revenue_concentration`), Upstash Redis. |
| **[CU18](CU17_CU18_Financiero_Tesoreria.md)** | `control_AuditarFinanzasYTesoreria` + `AdminAuthProxy` + `AuditLoggingDecorator` | Administrador (`SUPER_ADMIN`, `FINANCE`) | Supabase Auth (JWT + MFA TOTP `aal2`), Supabase PG (`company_treasury`, `company_treasury_movements`, `manual_expenses`, `company_assets`, `transactions`, `financial_events_outbox`, `audit_logs`, RPCs `atomic_update_treasury`, `atomic_deposit`), Upstash Redis. |
| **[CU19](CU19_ETL_Costos_Operativos.md)** | `control_AuditarFinanzasYTesoreria` (`CostEtlEngine`) | Administrador (`SUPER_ADMIN`, `FINANCE`) + Cron (`CostEtlRunner`) | Supabase Auth (JWT + MFA TOTP `aal2`), Supabase PG (`operational_costs`, `financial_events_outbox`, `mv_monthly_kpis_by_type`, `audit_logs`), Supabase Billing API, Neo4j Aura API, Render API, Importador CSV, Upstash Redis. |
