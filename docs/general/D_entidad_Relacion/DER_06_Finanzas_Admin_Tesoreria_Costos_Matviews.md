relacionado con
- [D_Entidad_Relacion](D_Entidad_Relacion.md)
- [CU17_CU18_Financiero_Tesoreria](../casos_de_uso/CU17_CU18_Financiero_Tesoreria.md)
- [CU19_ETL_Costos_Operativos](../casos_de_uso/CU19_ETL_Costos_Operativos.md)

# DER 06 — Dominio de Finanzas Administrativas, Tesorería, Costos y Vistas Materializadas

Modela la tesorería corporativa (`company_treasury`, `company_treasury_movements`), activos (`company_assets`), gastos manuales (`manual_expenses`), costos operacionales ETL (`operational_costs`), proyecciones KPI incrementales (`kpi_monthly_projections`) y las **4 vistas materializadas de analítica** (`mv_monthly_revenue`, `mv_monthly_kpis_by_type`, `mv_active_resources`, `mv_platform_kpis`).

## 1. Diagrama Entidad-Relación del Dominio

```mermaid
erDiagram
    company_treasury {
        integer id PK
        bigint cash_balance_cents
        integer version
        uuid updated_by
        timestamptz updated_at
    }
    company_assets {
        uuid id PK
        varchar name
        bigint initial_cost_cents
        numeric_5_2_ annual_depreciation_rate_pct
        date purchase_date
        text description
        timestamptz deleted_at
        timestamptz created_at
    }
    manual_expenses {
        uuid id PK
        bigint amount_cents
        varchar category
        varchar provider
        text description
        date expense_date
        timestamptz deleted_at
        timestamptz created_at
    }
    operational_costs {
        uuid id PK
        text provider
        text service
        date billing_period
        integer amount_cents
        text currency
        text invoice_url
        text notes
        jsonb raw_data
        timestamptz ingested_at
    }
    kpi_monthly_projections {
        uuid id PK
        date period_month
        text metric_key
        text dimension
        bigint gmv_cents
        bigint platform_fee_cents
        bigint operational_cost_cents
        bigint event_count
        timestamptz updated_at
    }
    mv_monthly_revenue {
        date month
        text stream
        bigint transaction_count
        numeric total_amount_cents
        bigint total_platform_fee_cents
        bigint unique_users
    }
    mv_monthly_kpis_by_type {
        date month
        text resource_type
        bigint paying_users
        bigint transaction_count
        numeric gmv_cents
        bigint platform_fee_cents
        numeric take_rate_pct
    }
    mv_active_resources {
        text resource_type
        bigint active_count
        bigint public_count
        timestamptz refreshed_at
    }
    mv_platform_kpis {
        date month
        bigint active_users
        bigint new_users
        numeric gmv_cents
        bigint total_queries
    }
```

---

## 2. Tablas, Proyecciones y Vistas Materializadas Incluidas en este Dominio

### Tablas Base y Proyecciones
- `public.company_treasury` (`CHECK (id = 1)`, bloqueo optimista `version`) y `public.company_treasury_movements` (auditoría de deltas).
- `public.company_assets` (`CHECK (initial_cost_cents > 0)`, `CHECK (annual_depreciation_rate_pct BETWEEN 0 AND 100)`, soft-delete `deleted_at`).
- `public.manual_expenses` (`CHECK (amount_cents > 0)`, soft-delete `deleted_at`).
- `public.operational_costs` (`CHECK (amount_cents >= 0)`, origen ETL de [CU19_ETL_Costos_Operativos](../casos_de_uso/CU19_ETL_Costos_Operativos.md)).
- `public.kpi_monthly_projections` (índice único `uq_kpi_monthly_projections_key (period_month, metric_key, dimension)` actualizado vía `atomic_apply_kpi_delta`).

### 4 Vistas Materializadas (SSOT — solo `service_role`, refresco `CONCURRENTLY`)
- `public.mv_monthly_revenue`
- `public.mv_monthly_kpis_by_type`
- `public.mv_active_resources`
- `public.mv_platform_kpis`
