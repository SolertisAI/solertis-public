relacionado con
- [D_Entidad_Relacion](D_Entidad_Relacion.md)
- [Deudas_Tecnicas](../Deudas_Tecnicas.md)

# Historial de Migración de Base de Datos (Plan Expand-and-Contract Fases 0–4)

> **Propósito:** Registro histórico del plan de migración y endurecimiento **Expand-and-Contract** ejecutado sobre la base de datos de Solertis (Supabase PostgreSQL 17.6 + Neo4j) para pasar del esquema inicial auditado (`41 tablas base`) al esquema AS-IS consolidado en producción (**65 tablas reales en `public`**, **2 vistas materializadas activas** [`mv_monthly_revenue`, `mv_monthly_kpis_by_type`, más `kpi_monthly_projections`], **58 RPCs invocables + 4 funciones trigger**).
> Para consultar el esquema vigente en producción, véase [D_Entidad_Relacion](D_Entidad_Relacion.md).

---

## 1. Brechas Históricas Detectadas en la Auditoría Inicial (`pg_catalog` vs. Código)

El análisis del esquema LIVE inicial frente al código de `prototipo/backend` y los rediseños GoF + BCE de los casos de uso motivó una evolución 100% aditiva (*Expand-and-Contract*) para resolver las siguientes brechas:

| Severidad | Hallazgo Histórico en LIVE | Impacto | Solución Aplicada |
| :--- | :--- | :--- | :--- |
| **CRÍTICA (Seguridad)** | `company_treasury`, `company_assets` y `manual_expenses` tenían políticas RLS `{authenticated}` con `ALL (true/true)`. | Cualquier usuario autenticado podía leer/alterar/borrar tesorería, activos y gastos vía PostgREST. | Eliminación de políticas `*_auth_policy`; acceso exclusivo a `service_role` + tabla `admin_roles` (DT8). |
| **CRÍTICA (Seguridad)** | `rag_evaluation_models` (`api_key_enc`) y `rag_evaluation_results` tenían políticas `{public}` con `ALL (true/true)`. | Usuarios `anon` tenían escritura/borrado en modelos de evaluación a nivel RLS. | Políticas restringidas exclusivamente a `TO service_role`. |
| **CRÍTICA (Seguridad)** | `mv_monthly_revenue` y `mv_monthly_kpis_by_type` otorgaban `SELECT` a `anon`/`authenticated`. | Exposición directa de ingresos y KPIs financieros vía PostgREST. | `REVOKE SELECT ... FROM PUBLIC, anon, authenticated; GRANT SELECT TO service_role;`. |
| **CRÍTICA (Seguridad)** | 8 RPCs `SECURITY DEFINER` carecían de `SET search_path` (`proconfig: null`), incluidas `atomic_lock_campaign_funds`, `atomic_settle_campaign`, `atomic_expansion_reward` y `accumulate_ledger_evidence`. | Vulnerabilidad a *search_path hijacking*. | `SET search_path = public, pg_temp` + `REVOKE EXECUTE FROM PUBLIC, anon, authenticated` con firmas exactas. |
| **CRÍTICA (ACID — CU20)** | `atomic_deposit` y `markPayPalPaymentCaptured` corrían en 2 transacciones separadas, con TTL de lock de 2 min y sin índice único para `deposit`. | Riesgo de doble acreditación de saldo si Node caía entre el depósito y el `UPDATE` a `'CAPTURED'`. | RPC `atomic_settle_paypal_order` (1 sola transacción) + índices únicos en `capture_id` y `transactions(reference_id) WHERE type='deposit'`. |
| **CRÍTICA (ACID — CU04)** | `CampaignService.settleCampaign` marcaba `campaigns.status = 'settling'` antes de llamar a `atomic_settle_campaign`, pero la RPC LIVE solo aceptaba `'active'`/`'scheduled'`. | Campañas atascadas permanentemente en `'settling'` con `locked_pool > 0`. | `atomic_settle_campaign` v2 aceptando `'active','evaluating','settling'`, validando conservación de fondos (`sum + refund <= locked_pool`) y escribiendo `campaign_settlement_ledger`. |
| **ALTA (Schema Drift)** | Faltaban columnas/tablas ya usadas por el backend: `audit_logs` (DT7), `notifications`, `campaigns.reference_model_id`, `campaigns.final_evaluation_id`, `contributions.evaluation_model_id`, `rag_configs.mid_mapping`, `data_sources.created_at/updated_at`, `sql_source_configs.last_ingested_vector_ids`. | Errores silenciosos en producción, pérdida de auditoría financiera y pérdida del mapeo MID entre ingestas. | Incorporación aditiva de todas las columnas/tablas faltantes con `DEFAULT` seguros. |
| **ALTA (RPCs Faltantes/Rotas)** | Faltaban 5 RPCs invocadas en backend (`atomic_mcp_charge`, `atomic_direct_mcp_charge`, `atomic_mcp_refund`, `atomic_mcp_payout`, `get_revenue_concentration`); `get_top_competitions` y `get_top_trending` filtraban `is_public = true` (inexistente). | Fallos en cobro MCP, fallback en concentración de ingresos y RPCs de discovery rotas. | Despliegue de las 5 RPCs endurecidas y corrección `is_public = true` $\to$ `visibility = 'public'` + `get_fork_counts(text[])`. |
| **ALTA (ACID — CU08)** | `RagChatController` registraba 2 filas `consumption` en `transactions` por cada chat pago. | Distorsión contable y de KPIs de consumo. | Consolidación del registro único en `atomic_settle_chat_escrow_with_fee` + `idempotency_key`. |
| **ALTA (Escalabilidad)** | `AnalyticsService` descargaba filas crudas a Node.js (truncamiento silencioso a 1,000 filas de PostgREST) y `refresh_materialized_view` corría sin `CONCURRENTLY`. | KPIs inexactos >1,000 filas y bloqueos `ACCESS EXCLUSIVE` en el dashboard. | `financial_events_outbox` + `kpi_monthly_projections` (DT5) + `REFRESH CONCURRENTLY` con allowlist. |

---

## 2. Plan de Despliegue Expand-and-Contract (Fases 0–3 sin Downtime)

1. **Fase 0 — Parche de Seguridad Inmediato (0 riesgo de ruptura — verificado contra los diagramas de secuencia AS-IS de la arquitectura v1)**:
   - Cerrar las 5 brechas RLS (`company_treasury`, `company_assets`, `manual_expenses`, `rag_evaluation_models`, `rag_evaluation_results`) con `TO service_role`, revocar `SELECT` público en `mv_monthly_*` (manteniendo `GRANT SELECT TO service_role`), fijar `SET search_path = public, pg_temp` en las 8 RPCs faltantes y revocar `EXECUTE` público en RPCs financieras/admin (manteniendo `GRANT EXECUTE TO service_role`).

2. **Fase 1 — Expand (100% Aditivo y compatible con los flujos AS-IS en `casos_de_uso/` y `diagramas_de_secuencia/`)**:
   - Crear las tablas nuevas (con RLS activo; trigger *append-only* solo en `audit_logs`), columnas aditivas `NULLABLE` o con `DEFAULT` (incluyendo `paypal_payments.amount_cents NULLABLE` y `escrow_holds.idempotency_key NULLABLE`), índices con `CREATE INDEX CONCURRENTLY IF NOT EXISTS`, `CHECK` constraints con `NOT VALID`, nuevas RPCs v2 (con parámetros opcionales `DEFAULT`), las 5 RPCs faltantes en LIVE y reparar `get_top_competitions`/`get_top_trending`/`get_fork_counts`.
   - Ejecutar backfill de `kpi_monthly_projections`, `rag_configs.embedding_dimension`, `consumer_api_keys.api_key_hash`, `tools.headers_enc` y validar constraints (`VALIDATE CONSTRAINT`).
   - **Guardas AS-IS obligatorias en Fase 1**: **NO** activar aún el trigger *append-only* en `transactions` (rompería el `UPDATE transactions` legado de [CU08_Consulta_Chat_RAG_ReAct](../casos_de_uso/CU08_Consulta_Chat_RAG_ReAct.md) antes del switch), **NO** activar `UNIQUE(observation_id, item_type, item_id, signal_key)` en `utility_signals` (hasta pasar `SignalRepository.createBatch` a `ON CONFLICT DO NOTHING` en Fase 2), **NO** imponer `NOT NULL` en `content_hash` de Neo4j (ingesta legada de [CU02_Ingestar_Fuentes](../casos_de_uso/CU02_Ingestar_Fuentes.md) / [DS_Ingesta_Edge_AI](../diagramas_de_secuencia/DS_Ingesta_Edge_AI.md)), y verificar pre-existencia de duplicados antes de índices `UNIQUE` en `campaigns`/`paypal_payments`/`transactions`.

3. **Fase 2 — Switch de Backend (Refactors GoF)**:
   - Desplegar progresivamente los controladores/servicios refactorizados de los 11 casos de uso apuntando a las nuevas RPCs atómicas (`atomic_create_rag_aggregate`, `atomic_enqueue_ingestion_outbox`, `atomic_settle_paypal_order`, `atomic_settle_campaign` v2, `atomic_execute/undo_utility_decision`, `atomic_update_treasury`), outboxes (`rag_sync_outbox`, `financial_events_outbox`) y tablas de auditoría (`audit_logs`, `admin_roles`).
   - Activar en conjunto con el switch: `UNIQUE` parcial en `utility_signals` (`WHERE observation_id IS NOT NULL`) junto a la RPC `public.atomic_upsert_utility_signals(p_signals jsonb)` (`ON CONFLICT DO NOTHING`), constraint Neo4j `dato_rag_hash_unique` (con `MERGE` + SHA-256) y allowlist estricto en `refresh_materialized_view`.

4. **Fase 3 — Contract (Limpieza controlada)**:
   - Cuando el tráfico legacy sea 0: **activar el trigger *append-only* en `transactions`** (ya sin `UPDATE` de CU08), nulificar `consumer_api_keys.api_key` plano, retirar `tools.headers` en claro, retirar `x-admin-password` y deprecar el cron pesado de `mv_monthly_*`.

---

## 3. Endurecimiento de Seguridad Fase 1 P0 (`D03`, 2026-12-30)

Migración aplicada y verificada en Supabase LIVE: **`20261230120000_phase1_security_rpc_hardening.sql`**:

- **Revocación `EXECUTE` + `search_path = public, pg_temp` en 8 RPCs `SECURITY DEFINER`** (acceso exclusivo `service_role`, revocado a `PUBLIC, anon, authenticated`):
  1. `increment_script_votes`
  2. `decrement_script_votes`
  3. `get_fork_counts`
  4. `get_mcp_vote_aggregates`
  5. `get_mcp_vote_aggregates_batch`
  6. `get_top_competitions`
  7. `get_top_trending`
  8. `search_community_benchmarks`
- **Función trigger endurecida (9.ª rutina en total)**: `update_modified_column()` con `SET search_path = public, pg_temp`.
- **Tablas y vistas materializadas**: `REVOKE SELECT` sobre `community_rag_waitlist` a `PUBLIC, anon` y guard condicional sobre `mv_active_resources`.
- **Verificación en LIVE (`get_advisors(security)`)**: **`0`** RPCs `SECURITY DEFINER` ejecutables por `anon`/`authenticated` y **`0`** `function_search_path_mutable`. *(Aviso `WARN` `auth_leaked_password_protection` / HaveIBeenPwned.org confirmado bloqueado por el plan Supabase Free y registrado formalmente como [DT29](../Deudas_Tecnicas.md); mitigado en cliente con HIBP k-anonymity SHA-1 + fortaleza `>= 8` hasta migrar a Supabase Pro en `DT21`).*

---

## 4. Retención Operativa Anti-500 MB — Fase 2 (`D16`, 2026-12-30)

Migración aplicada y verificada en Supabase LIVE: **`20261230150000_phase2_operational_retention_rpc.sql`**:

- **Nueva RPC (n.º 55)**: `public.purge_expired_operational_data(p_batch_size integer DEFAULT 500)` con `SECURITY DEFINER`, `SET search_path = public, pg_temp`, `REVOKE ALL FROM PUBLIC, anon, authenticated` y `GRANT EXECUTE TO service_role`.
- **Ejecución segura por lotes acotados (`ctid IN (SELECT ctid ... LIMIT v_limit)`)**:
  - `job_queue`: `completed > 7d`, `failed`/`cancelled > 30d`.
  - `mcp_sessions`: `closed`/`expired > 7d`.
  - `notifications`: `read_at > 30d`.
  - `api_key_usage_logs`: `> 30d`.
  - `pending_knowledge_items`: `discarded > 30d`.
  - `mcp_security_audit_log`: `> 90d`.
  - `mcp_usage_log`: truncado `> 7d`, purga unificada `> 60d` preservando `status = 'pending'`.
  - `observation_records`: `payload = NULL > 7d` (sin `'{}'::jsonb`), purga `> 90d`.
- **Exclusión financiera estricta**: jamás toca `transactions`, `escrow_holds`, `audit_logs`, `paypal_payments` ni `campaign_settlement_ledger`.
- **Verificación en LIVE**: `0` warnings nuevos en `get_advisors(security)`. Primera corrida controlada en LIVE con lote de `500` drenó/truncó **`583` registros** (`500` `job_queue` completed, `73` failed, `1` `mcp_sessions`, `9` `observation_records` truncados a `NULL`), manteniendo `transactions` intacta en **`27` filas**.

---

## 5. Escrow Real MCP (2 fases), Anti-Race en Refund/Payout y Poison-Pill Dead-Letter — Fase 3 (2026-12-30)

Migración aplicada y verificada en Supabase LIVE: **`20261230180000_phase3_mcp_escrow_and_outbox_poison_pill.sql`** (100% aditiva / idempotente):

- **Evolución de esquema en `public.mcp_usage_log`**:
  - Nueva columna `expires_at TIMESTAMPTZ`.
  - Actualización de `mcp_usage_log_status_check` añadiendo `'pending'` (`'pending', 'success', 'error', 'timeout', 'rejected', 'refunded'`).
  - Nuevo índice parcial: `idx_mcp_usage_log_pending_expires ON public.mcp_usage_log (expires_at) WHERE status = 'pending'`.
- **2 nuevas RPCs invocables (total: `57` RPCs)**:
  1. `public.atomic_complete_mcp_usage(p_usage_log_id, p_output_json, p_duration_ms, p_input_json, p_platform_fee_cents, p_creator_earnings_cents)` — liquida de forma atómica un hold `'pending'` (`FOR UPDATE`) a `'success'`, limpiando `expires_at = NULL`.
  2. `public.reconcile_expired_job_locks_atomic(p_max_retries DEFAULT 3)` — reconcilia locks expirados en `job_queue` (`FOR UPDATE SKIP LOCKED`), reencolando o marcando `'failed'` al alcanzar `p_max_retries`.
- **5 RPCs endurecidas**:
  1. `public.atomic_mcp_charge` — cobra en hold `'pending'` (`expires_at = NOW() + 2 min`) cuando `p_amount > 0` (`FOR UPDATE` en `users`).
  2. `public.atomic_direct_mcp_charge` — hold `'pending'` (`expires_at = NOW() + 2 min`) cuando `p_amount > 0` (`FOR UPDATE` en `users`).
  3. `public.atomic_mcp_refund` — `FOR UPDATE` sobre `mcp_usage_log` y `users`; guard anti-carrera estricto (solo `'pending'`, `'error'`, `'timeout'`).
  4. `public.atomic_mcp_payout` — `FOR UPDATE` sobre `mcp_usage_log` y `users`; guard anti-doble-pago estricto (solo `status = 'success'`).
  5. `public.claim_outbox_event_atomic` — promueve *poison pills* con lock expirado y `attempts >= max_attempts` a `'dead_letter'` (en `rag_sync_outbox` y `financial_events_outbox`) y omite eventos de `rag_sync_outbox` cuya fuente sigue en `data_sources.status = 'uploading'`.
- **Permisos y verificación en LIVE (`get_advisors(security)`)**: Las **7 RPCs** anteriores quedaron `SECURITY DEFINER`, `SET search_path = public, pg_temp` y exclusivas `service_role` (`anon_exec=false, auth_exec=false, srv_exec=true`), con **`0` warnings nuevos**.

---

## 6. Snapshot Administrativo, Performance RLS y Saneamiento de Migraciones — Fase 4 Final (`D17`–`D22`, 2026-12-30)

Migración aplicada y verificada en Supabase LIVE: **`20261230210000_phase4_admin_snapshot_and_rls_initplan.sql`**:

- **Nueva RPC (n.º 58):** `public.get_admin_dashboard_snapshot(p_months integer DEFAULT 12, p_startup_months integer DEFAULT 12) RETURNS jsonb` — `SELECT` analítico 100% read-only, `SECURITY DEFINER`, `SET search_path = public, pg_temp`, exclusiva `service_role`, con filtro `deleted_at IS NULL` en `operational_costs`, `manual_expenses` y `company_assets`. Reduce `GET /api/admin/dashboard` de `35–38` queries a `1` RPC (+ caché Redis `60s` `admin:dashboard:v1:*` + `Singleflight`).
- **Supabase Performance Advisor (`get_advisors(performance)`):**
  - `auth_rls_initplan` reducido **`24 → 0`** (22 políticas envueltas con `(select auth.uid())`).
  - `multiple_permissive_policies` reducido **`12 → 0`** (eliminadas 2 políticas gemelas `FOR SELECT` redundantes: `owner_lee_pending` en `pending_knowledge_items` y `"Propietarios de RAG ven sus tools MCP"` en `rag_mcp_tools`).
- **Supabase Security Advisor (`get_advisors(security)`):** **`0` warnings nuevos**.
- **Higiene de migraciones y baseline (`D19`/`D20`):**
  - `supabase/migrations_legacy/`: **`79` archivos** archivados.
  - `supabase/rollbacks/`: **`14` archivos** de rollback.
  - `supabase/schema/baseline.sql`: DDL `public`-only sanitizado.
  - Guardrail CI **R11**: `/^\d{14}_[a-z0-9_]+\.sql$/` en `architectureGuardrails.test.js`.
