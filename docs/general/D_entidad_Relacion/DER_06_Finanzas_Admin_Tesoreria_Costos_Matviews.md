relacionado con
- [D_Entidad_Relacion](D_Entidad_Relacion.md)
- [CU17_CU18_Financiero_Tesoreria](../casos_de_uso/CU17_CU18_Financiero_Tesoreria.md)
- [CU19_ETL_Costos_Operativos](../casos_de_uso/CU19_ETL_Costos_Operativos.md)

# DER 06 — Dominio de Finanzas Administrativas, Tesorería, Costos y Vistas Materializadas

Modela la tesorería corporativa (`company_treasury`, `company_treasury_movements`), activos (`company_assets`), gastos manuales (`manual_expenses`), costos operacionales ETL (`operational_costs`), proyecciones KPI incrementales (`kpi_monthly_projections`), las **2 vistas materializadas activas en producción** (`mv_monthly_revenue`, `mv_monthly_kpis_by_type`) y el mantenimiento operativo delegado vía `MaintenanceRepository` (`analyticsAggregator` y `storageRetentionCron` con la RPC `purge_expired_operational_data`).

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
```

---

## 2. Tablas, Proyecciones y Vistas Materializadas Incluidas en este Dominio

### Tablas Base y Proyecciones
- `public.company_treasury` (`CHECK (id = 1)`, bloqueo optimista `version`) y `public.company_treasury_movements` (auditoría de deltas).
- `public.company_assets` (`CHECK (initial_cost_cents > 0)`, `CHECK (annual_depreciation_rate_pct BETWEEN 0 AND 100)`, soft-delete `deleted_at`).
- `public.manual_expenses` (`CHECK (amount_cents > 0)`, soft-delete `deleted_at`).
- `public.operational_costs` (`CHECK (amount_cents >= 0)`, origen ETL de [CU19_ETL_Costos_Operativos](../casos_de_uso/CU19_ETL_Costos_Operativos.md)).
- `public.kpi_monthly_projections` (índice único `uq_kpi_monthly_projections_key (period_month, metric_key, dimension)` actualizado vía `atomic_apply_kpi_delta`).

### 2 Vistas Materializadas Activas en Producción (SSOT — solo `service_role`, refresco `CONCURRENTLY`)
- `public.mv_monthly_revenue`
- `public.mv_monthly_kpis_by_type`
- *(Más la tabla de proyección incremental `public.kpi_monthly_projections`. Nota: `mv_active_resources` y `mv_platform_kpis` no existen en `pg_matviews` de producción.)*

### Operaciones de Mantenimiento y Retención Delegadas vía `MaintenanceRepository` (Fase 2 — `D16`)
- **`analyticsAggregator` → `MaintenanceRepository.refreshMaterializedView(viewName)`**: evalúa `DRY_RUN === 'true'` dinámicamente en cada ejecución y refresca exclusivamente las **2 vistas materializadas activas** (`mv_monthly_revenue`, `mv_monthly_kpis_by_type`) mediante allowlist estricta y `REFRESH MATERIALIZED VIEW CONCURRENTLY`.
- **`storageRetentionCron` → `MaintenanceRepository.purgeExpiredOperationalData(batchSize)`**: invoca la RPC `public.purge_expired_operational_data(p_batch_size integer DEFAULT 500)` (`20261230150000_phase2_operational_retention_rpc.sql`, `SECURITY DEFINER`, `search_path = public, pg_temp`, exclusiva `service_role`, acotada por `ctid`, hasta `5` lotes × `500` con pausa de `200 ms`, diferida por `SystemHealthGovernor.shouldDeferNonUrgentCrons()`). Drena/trunca únicamente tablas operativas (`job_queue`, `mcp_sessions`, `notifications`, `api_key_usage_logs`, `pending_knowledge_items`, `mcp_security_audit_log`, `mcp_usage_log`, `observation_records`) y **excluye estrictamente todas las tablas financieras y de auditoría inmutable** (`transactions`, `escrow_holds`, `audit_logs`, `paypal_payments`, `campaign_settlement_ledger`).

### Snapshot Consolidado del Dashboard Admin — Fase 4 Final (`D17` — 2026-12-30)
- **`AnalyticsRepository` (31.º módulo) → `public.get_admin_dashboard_snapshot(p_months integer DEFAULT 12, p_startup_months integer DEFAULT 12) RETURNS jsonb`**: desplegada en **`20261230210000_phase4_admin_snapshot_and_rls_initplan.sql`** (`SELECT` analítico 100% read-only, `SECURITY DEFINER`, `SET search_path = public, pg_temp`, exclusiva `service_role`, `deleted_at IS NULL` en `operational_costs`, `manual_expenses` y `company_assets`).
- **Consolidación `GET /api/admin/dashboard`**: pasa de **`35–38` queries → `1` RPC** + caché Redis `60s` (`admin:dashboard:v1:*`) + `Singleflight` + invalidación inmediata desde `control_AuditarFinanzasYTesoreria` (`updateTreasury`, `createExpense`, `deleteExpense`, `createAsset`, `deleteAsset`, `runCostEtl`, `importCsv`).
- **`AuditLoggingDecorator`**: usa `BoundedLruMap` por instancia deduplicando lecturas GET (`300s` en producción) mientras las mutaciones siguen siendo síncronas.
