relacionado con
- [D_Entidad_Relacion](D_Entidad_Relacion.md)
- [Deudas_Tecnicas](../Deudas_Tecnicas.md)

# Historial de Migración de Base de Datos (Plan Expand-and-Contract Fases 0–3)

> **Propósito:** Registro histórico del plan de migración y endurecimiento **Expand-and-Contract** ejecutado sobre la base de datos de Solertis (Supabase PostgreSQL 17.6 + Neo4j) para pasar del esquema inicial auditado (`41 tablas base`) al esquema AS-IS consolidado en producción (**65 tablas reales en `public`**, **4 vistas materializadas**, **54 RPCs invocables + 4 funciones trigger**).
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
