# Diagrama Entidad-Relación (DER) — Solertis (Esquema AS-IS en Producción)

> **Tipo de documento:** Especificación Arquitectónica AS-IS de Base de Datos en Producción (Supabase PostgreSQL 17.6 `<SUPABASE_PROJECT_REF>` — **65 tablas reales en `public`** [100% RLS], **2 vistas materializadas activas en producción** [`mv_monthly_revenue`, `mv_monthly_kpis_by_type`, más la tabla `kpi_monthly_projections`], **58 RPCs invocables** + 4 funciones trigger, actualizado tras **Fase 4 Final** el `2026-12-30`).
> **Documentos relacionados (Obsidian):**
> - Esquema LIVE actual: [D_Entidad_Relacion](D_Entidad_Relacion.md) ([DER_01_Identidad_Billetera_PayPal](DER_01_Identidad_Billetera_PayPal.md), [DER_02_Nodos_RAG_Config_Fuentes_Ingesta](DER_02_Nodos_RAG_Config_Fuentes_Ingesta.md), [DER_03_Campanas_Escrow_RLHF_RAGAS](DER_03_Campanas_Escrow_RLHF_RAGAS.md), [DER_04_Aprendizaje_Continuo_Utility_Ledger](DER_04_Aprendizaje_Continuo_Utility_Ledger.md), [DER_05_Servidores_MCP_Comunidad_Scripts_Discusiones](DER_05_Servidores_MCP_Comunidad_Scripts_Discusiones.md), [DER_06_Finanzas_Admin_Tesoreria_Costos_Matviews](DER_06_Finanzas_Admin_Tesoreria_Costos_Matviews.md), [DER_07_Grafo_Vectores_Neo4j](DER_07_Grafo_Vectores_Neo4j.md))
> - Historial de migración (Fases 0–3 Expand-and-Contract): [Historial_Migracion_BD](Historial_Migracion_BD.md)
> - Despliegue global: [D_Despliegue_Global](../D_Despliegue_Global.md)
> - Casos de uso: [CU01_Crear_Configurar_Nodo_RAG](../casos_de_uso/CU01_Crear_Configurar_Nodo_RAG.md), [CU02_Ingestar_Fuentes](../casos_de_uso/CU02_Ingestar_Fuentes.md), [CU04_Crear_Financiar_Campana_Escrow](../casos_de_uso/CU04_Crear_Financiar_Campana_Escrow.md), [CU05_Evaluar_Ragas_Podar_Grafo](../casos_de_uso/CU05_Evaluar_Ragas_Podar_Grafo.md), [CU06_Gestionar_Aprendizaje_Continuo](../casos_de_uso/CU06_Gestionar_Aprendizaje_Continuo.md), [CU08_Consulta_Chat_RAG_ReAct](../casos_de_uso/CU08_Consulta_Chat_RAG_ReAct.md), [CU11_Gateway_OpenAI_Compatible](../casos_de_uso/CU11_Gateway_OpenAI_Compatible.md), [CU12_Consumir_RAG_Servidor_MCP](../casos_de_uso/CU12_Consumir_RAG_Servidor_MCP.md), [CU14_Contribuir_RLHF_Experiencias](../casos_de_uso/CU14_Contribuir_RLHF_Experiencias.md), [CU17_CU18_Financiero_Tesoreria](../casos_de_uso/CU17_CU18_Financiero_Tesoreria.md), [CU20_Recargar_Saldo_PayPal](../casos_de_uso/CU20_Recargar_Saldo_PayPal.md)
> - Deudas técnicas: [Deudas_Tecnicas](../Deudas_Tecnicas.md)

---

## 1. Resumen Ejecutivo del Esquema AS-IS en Producción

El esquema consolidado en producción de **Solertis** sobre **Supabase PostgreSQL 17.6** (`<SUPABASE_PROJECT_REF>`), auditado directamente vía MCP y actualizado el `2026-12-30` tras **Fase 4 Final** (`20261230210000_phase4_admin_snapshot_and_rls_initplan.sql`), está compuesto por:
- **65 tablas base reales en `public`** (100% con `rowsecurity = true`), incluyendo `public.mcp_usage_log` evolucionada con `expires_at TIMESTAMPTZ`, estado `'pending'` en `mcp_usage_log_status_check` e índice parcial `idx_mcp_usage_log_pending_expires`.
- **2 vistas materializadas activas en producción**: `mv_monthly_revenue` y `mv_monthly_kpis_by_type`, más la tabla de proyección incremental `kpi_monthly_projections` *(nota: `mv_active_resources` y `mv_platform_kpis` no existen en `pg_matviews` de LIVE)*.
- **58 RPCs invocables** (+ 4 funciones trigger), incorporando en Fase 2 `public.purge_expired_operational_data(p_batch_size integer DEFAULT 500)`, en Fase 3 **2 nuevas RPCs** (`atomic_complete_mcp_usage`, `reconcile_expired_job_locks_atomic`) + **5 endurecidas**, y en **Fase 4 Final** **1 nueva RPC** (`public.get_admin_dashboard_snapshot(p_months integer DEFAULT 12, p_startup_months integer DEFAULT 12) RETURNS jsonb`, `SELECT` analítico 100% read-only, `deleted_at IS NULL` en `operational_costs`/`manual_expenses`/`company_assets`) — todas `SECURITY DEFINER`, `search_path = public, pg_temp` y exclusivas `service_role`.
- **Performance Advisor (`get_advisors(performance)`)**: `auth_rls_initplan` reducido **`24 → 0`** (22 políticas envueltas con `(select auth.uid())`) y `multiple_permissive_policies` reducido **`12 → 0`** (2 políticas gemelas `FOR SELECT` redundantes eliminadas: `owner_lee_pending` en `pending_knowledge_items` y `"Propietarios de RAG ven sus tools MCP"` en `rag_mcp_tools`). **`get_advisors(security)`**: `0` warnings nuevos.
- **Triggers activos**: `trg_audit_logs_append_only`, `trg_transactions_append_only`, `update_rag_nodes_timestamp`.
- **Drift menor pendiente de decidir**: en LIVE aún existen las columnas legacy `users.trust_score`, `data_sources.credibility` y `contribution_questions.label`.
- **Capa grafo/vectorial multi-tenant en Neo4j** (`aura_personal`, `render_community`, `byodb`) sincronizada mediante **Transactional Outbox (`rag_sync_outbox`)** y deduplicación SHA-256 (`rag_chunk_hashes`).

> **Nota histórica:** Las brechas de la auditoría inicial (`41 tablas base`) y el plan de migración *Expand-and-Contract* (Fases 0–3) que llevaron al esquema AS-IS actual se documentan en [Historial_Migracion_BD](Historial_Migracion_BD.md).

---

## 2. Diagrama Entidad-Relación Maestro

El siguiente diagrama maestro integra la arquitectura **AS-IS en producción** de **PostgreSQL (Supabase)** (**65 tablas reales en `public`**, **2 vistas materializadas activas** [`mv_monthly_revenue`, `mv_monthly_kpis_by_type`, más `kpi_monthly_projections`], **58 RPCs invocables + 4 funciones trigger**) y la capa grafo/vectorial en **Neo4j** sincronizada vía Outbox.

> Para facilitar la lectura detallada de todos los atributos por caso de uso, cada uno de los documentos de especificación en `casos_de_uso/` incluye su diagrama de clases y entidades específicas, y los sub-diagramas `DER_01`–`DER_07` desglosan las 65 tablas por dominio.

### 2.1 Visión Global por Dominios (Relaciones Core + Tablas Nuevas)

```mermaid
erDiagram
    %% ===== DOMINIO 01: IDENTIDAD, BILLETERA Y PAYPAL =====
    users {
        uuid id PK
        text username
        text email UK
        numeric credits
        timestamptz created_at
    }
    paypal_payments {
        uuid id PK
        text paypal_order_id UK
        text capture_id UK
        uuid user_id FK
        text provider
        text currency
        bigint amount_cents
        text status
        text idempotency_key UK
        integer version
    }
    transactions {
        uuid id PK
        uuid user_id FK
        numeric amount
        numeric balance_after
        text type
        uuid reference_id
        text resource_id
        text idempotency_key UK
        timestamptz created_at
    }
    escrow_holds {
        uuid id PK
        uuid user_id FK
        integer amount_cents
        text status
        text idempotency_key UK
        timestamptz expires_at
    }
    consumer_api_keys {
        uuid id PK
        uuid user_id FK
        text rag_id FK
        text api_key_hash UK
        text status
        text_array scopes
        integer rate_limit_rpm
    }
    api_key_usage_logs {
        uuid id PK
        uuid api_key_id FK
        uuid user_id FK
        text rag_id FK
        uuid escrow_hold_id FK
        integer total_tokens
        integer cost_cents
        timestamptz created_at
    }
    notifications {
        uuid id PK
        uuid user_id FK
        text type
        text title
        timestamptz read_at
    }

    %% ===== DOMINIO 02: NODOS RAG, INGESTA, CHAT Y OUTBOX =====
    rag_nodes {
        text id PK
        uuid creator_id FK
        text parent_rag_id FK
        text title
        text visibility
        text db_engine
        text status
    }
    rag_configs {
        uuid id PK
        text rag_id UK
        uuid reference_model_id FK
        integer embedding_dimension
        text embedding_model_version
        timestamptz embedding_locked_at
        smallint encryption_key_version
        jsonb mid_mapping
    }
    data_sources {
        uuid id PK
        text rag_id FK
        text type
        text status
        char_64 content_sha256
        integer chunk_count
    }
    rag_chunk_hashes {
        uuid id PK
        text rag_id FK
        uuid data_source_id FK
        char_64 content_hash UK
        text vector_id
        integer embedding_dimension
    }
    rag_sync_outbox {
        uuid id PK
        text rag_id FK
        uuid data_source_id FK
        text target_engine
        text operation
        text idempotency_key UK
        text status
    }
    chat_sessions {
        uuid id PK
        text rag_id FK
        uuid user_id FK
        text entry_point
        text status
    }
    chat_messages {
        uuid id PK
        uuid session_id FK
        uuid escrow_hold_id FK
        text role
        smallint react_iterations
        timestamptz created_at
    }

    %% ===== DOMINIO 03: CAMPANAS, ESCROW, RLHF Y RAGAS =====
    campaigns {
        uuid id PK
        text rag_id FK
        uuid creator_id FK
        uuid reference_model_id FK
        uuid final_evaluation_id FK
        numeric prize_pool
        numeric locked_pool
        text status
        text settlement_strategy
        integer state_version
    }
    campaign_settlement_ledger {
        uuid id PK
        uuid campaign_id UK
        text idempotency_key UK
        numeric total_distributed
        numeric creator_refund
    }
    contributions {
        uuid id PK
        text rag_id FK
        uuid user_id FK
        uuid campaign_id FK
        uuid evaluation_model_id FK
        uuid settlement_id FK
        text content_hash
        text status
        integer state_version
        numeric delta_q
    }
    rag_evaluation_results {
        uuid id PK
        text resource_id
        uuid evaluation_model_id FK
        uuid job_id FK
        uuid campaign_id FK
        text strategy_profile
        numeric delta_q
    }
    graph_pruning_commands {
        uuid id PK
        text rag_id FK
        uuid evaluation_result_id FK
        text strategy_name
        text status
        jsonb backup_snapshot
        text outbox_status
        text idempotency_key UK
        integer state_version
    }

    %% ===== DOMINIO 04: APRENDIZAJE CONTINUO Y UTILITY LEDGER =====
    observation_records {
        uuid id PK
        text rag_id FK
        uuid user_id FK
        text status
        timestamptz created_at
    }
    utility_signals {
        uuid id PK
        uuid observation_id FK
        text rag_id FK
        text signal_key
        text polarity
    }
    utility_ledger_entries {
        uuid id PK
        text rag_id FK
        text item_id UK
        text item_type UK
        text ux_state
        numeric utility_score
        integer state_version
    }
    utility_decisions {
        uuid id PK
        text rag_id FK
        uuid ledger_entry_id FK
        text action
        text status
        text idempotency_key UK
        integer state_version
        timestamptz undone_at
    }
    pending_knowledge_items {
        uuid id PK
        text rag_id FK
        uuid user_id FK
        uuid validated_by FK
        text dedup_hash UK
        text status
        integer state_version
        timestamptz reward_paid_at
    }

    %% ===== DOMINIO 05: SERVIDORES MCP Y AUDITORIA =====
    mcp_nodes {
        uuid id PK
        uuid creator_id FK
        text tool_name UK
        integer price_per_call_cents
        boolean is_active
    }
    mcp_sessions {
        text id PK
        text rag_id FK
        uuid user_id FK
        uuid api_key_id FK
        text instance_id
        text status
    }
    mcp_usage_log {
        uuid id PK
        uuid mcp_node_id FK
        text caller_rag_id FK
        uuid caller_user_id FK
        text session_id FK
        text status
        integer charge_cents
        timestamptz expires_at
    }
    mcp_security_audit_log {
        uuid id PK
        text rag_id FK
        uuid user_id FK
        text session_id FK
        text event_type
        text blocked_reason
    }

    %% ===== DOMINIO 06: FINANZAS ADMIN, RBAC Y PROYECCIONES =====
    admin_roles {
        uuid user_id PK
        text role
        boolean mfa_required
        boolean is_active
    }
    company_treasury {
        integer id PK
        bigint cash_balance_cents
        integer version
        uuid updated_by FK
    }
    company_treasury_movements {
        uuid id PK
        integer treasury_id FK
        uuid actor_id FK
        bigint delta_cents
        timestamptz created_at
    }
    kpi_monthly_projections {
        uuid id PK
        date period_month
        text metric_key
        text dimension
        bigint gmv_cents
        bigint platform_fee_cents
        bigint operational_cost_cents
    }
    financial_events_outbox {
        uuid id PK
        text event_type
        text aggregate_type
        text aggregate_id
        text status
    }
    audit_logs {
        uuid id PK
        uuid user_id FK
        text actor_role
        text action
        text resource_id
        timestamptz created_at
    }

    %% ===== RELACIONES MAESTRAS =====
    users ||--o{ paypal_payments : "ordenes"
    users ||--o{ transactions : "asientos"
    users ||--o{ escrow_holds : "retenciones"
    users ||--o{ consumer_api_keys : "claves_api"
    users ||--o{ rag_nodes : "crea_rags"
    users ||--o{ campaigns : "financia"
    users ||--o{ contributions : "contribuye"
    users ||--o{ notifications : "recibe"
    users ||--o| admin_roles : "rol_admin"
    users ||--o{ audit_logs : "auditoria"

    consumer_api_keys ||--o{ api_key_usage_logs : "metering"
    escrow_holds ||--o| api_key_usage_logs : "cobro_v1"
    paypal_payments ||--o| transactions : "liquida"
    paypal_payments ||--o{ financial_events_outbox : "emite"

    rag_nodes ||--|| rag_configs : "config"
    rag_nodes ||--o{ data_sources : "fuentes"
    data_sources ||--o{ rag_chunk_hashes : "dedup_sha256"
    data_sources ||--o{ rag_sync_outbox : "outbox_neo4j"
    rag_nodes ||--o{ chat_sessions : "sesiones_chat"
    chat_sessions ||--o{ chat_messages : "mensajes"
    escrow_holds ||--o{ chat_messages : "escrow_chat"

    rag_nodes ||--o{ campaigns : "campanas"
    campaigns ||--o| campaign_settlement_ledger : "liquidacion"
    campaigns ||--o{ contributions : "participaciones"
    campaign_settlement_ledger ||--o{ contributions : "asigna_pago"
    rag_nodes ||--o{ graph_pruning_commands : "comandos_poda"
    rag_evaluation_results ||--o{ graph_pruning_commands : "dispara_poda"

    rag_nodes ||--o{ observation_records : "observaciones"
    observation_records ||--o{ utility_signals : "senales_s1_s8"
    rag_nodes ||--o{ utility_ledger_entries : "ledger_utilidad"
    utility_ledger_entries ||--o{ utility_decisions : "decisiones_undo"
    rag_nodes ||--o{ pending_knowledge_items : "cola_pendientes"

    rag_nodes ||--o{ mcp_sessions : "sesiones_mcp"
    mcp_nodes ||--o{ mcp_usage_log : "invocaciones"
    mcp_sessions ||--o{ mcp_usage_log : "uso_sesion"
    mcp_sessions ||--o{ mcp_security_audit_log : "seguridad_mcp"

    company_treasury ||--o{ company_treasury_movements : "movimientos"
    financial_events_outbox }o--|| kpi_monthly_projections : "delta_kpi"
```

### 2.2 Evolución del Modelo Grafo/Vectorial (Neo4j — [DER_07_Grafo_Vectores_Neo4j](DER_07_Grafo_Vectores_Neo4j.md))

Para garantizar la idempotencia del **Transactional Outbox (`rag_sync_outbox`)** y la deduplicación **DT4** y el bloqueo dimensional **DT6** en Neo4j:
- **Constraint compuesto obligatorio en `:Dato`**: `CREATE CONSTRAINT dato_rag_hash_unique IF NOT EXISTS FOR (d:Dato) REQUIRE (d.rag_id, d.content_hash) IS UNIQUE`.
- **Propiedades aditivas en `:Dato`**: `content_hash` (`SHA-256` sincronizado con `rag_chunk_hashes`), `embedding_dimension` (`integer`), `embedding_model_version` (`text`), `outbox_event_id` (`uuid`, trazabilidad de sincronización).
- **Operación de escritura idempotente**: El worker relé reemplaza `CREATE (d:Dato ...)` por `MERGE (d:Dato {rag_id: $ragId, content_hash: $hash}) ON CREATE SET ... ON MATCH SET ...`, garantizando que cualquier reintento del Outbox sea 100% seguro.

---

## 3. Catálogo de Evolución del Esquema (Delta LIVE → Objetivo)

### 3.1 Las 15 Tablas Nuevas Aditivas

| # | Tabla Nueva | Dominio / CU | Patrón GoF Soportado | Propósito Principal | RLS Objetivo |
| :--- | :--- | :--- | :--- | :--- | :--- |
| 1 | `audit_logs` | D01, D06 / CU20, CU17_18 | Decorator (`AuditLoggingDecorator`) | Bitácora financiera inmutable (*append-only* vía trigger `BEFORE UPDATE OR DELETE`). Resuelve **DT7**. | `service_role` (`INSERT, SELECT`) |
| 2 | `admin_roles` | D06 / CU17_18 | Protection Proxy (`AdminAuthProxy`) | RBAC (`SUPER_ADMIN`, `FINANCE`, `AUDITOR`) + `mfa_required` + revocación. Resuelve **DT8**. | `service_role` |
| 3 | `company_treasury_movements` | D06 / CU17_18 | Command / Audit | Historial inmutable de cada ajuste de caja (`previous`, `new`, `delta`, `reason`, `actor_id`). | `service_role` |
| 4 | `financial_events_outbox` | D01, D06 / CU20, CU17_18 | Observer (`FinancialEventBus`) | Outbox transaccional durable para eventos financieros que alimentan proyecciones KPI. Resuelve **DT5**. | `service_role` |
| 5 | `kpi_monthly_projections` | D06 / CU17_18 | Observer + Strategy | Tabla de proyección incremental por `(period_month, metric_key, dimension)` actualizada por delta. Resuelve **DT5**. | `service_role` |
| 6 | `rag_chunk_hashes` | D02 / CU02 | Chain of Responsibility | Deduplicación SHA-256 `UNIQUE(rag_id, content_hash)` y verificación de `embedding_dimension`. Resuelve **DT4 y DT6**. | `service_role` + `SELECT` owner |
| 7 | `rag_sync_outbox` | D02 / CU02, CU05 | Abstract Factory + Outbox | Transactional Outbox PostgreSQL $\leftrightarrow$ Neo4j/Pinecone con backoff y `dead_letter`. Resuelve **DT1**. | `service_role` |
| 8 | `chat_sessions` | D02 / CU08 | Template Method / Observer | Sesiones conversacionales multi-turno con `entry_point` y TTL. Resuelve **DT9**. | `user_id = auth.uid()` + `service_role` |
| 9 | `chat_messages` | D02 / CU08 | Template Method / Observer | Mensajes ReAct, `tool_calls`, `retrieved_context`, tokens y vínculo a `escrow_holds`. Resuelve **DT9**. | Vía sesión owner + `service_role` |
| 10 | `api_key_usage_logs` | D01, D02 / CU11 | Protection Proxy + Strategy | Metering real por `consumer_api_keys` (tokens reales, latencia, abortos, `cost_cents`). | `user_id = auth.uid()` (`SELECT`) + `service_role` |
| 11 | `mcp_sessions` | D05 / CU12 | Facade + Adapter | Sesiones SSE/Streamable HTTP distribuidas (reemplaza `Map` en memoria para escalado horizontal). | `service_role` |
| 12 | `mcp_security_audit_log` | D05 / CU12 | Protection Proxy (SSRF / Cypher) | Registro persistente de bloqueos SSRF, intentos de escritura Cypher y rate-limits excedidos. | `service_role` + `SELECT` owner |
| 13 | `campaign_settlement_ledger` | D03 / CU04, CU14 | State + Strategy + Command | Libro mayor inmutable e idempotente (`UNIQUE(campaign_id)`, `UNIQUE(idempotency_key)`) de liquidaciones de campañas. | `service_role` + `SELECT` owner |
| 14 | `graph_pruning_commands` | D03 / CU05 | Command (`execute`/`undo`) + Strategy | Comandos auditables de poda con `backup_snapshot`, `state_version` y `outbox_status` hacia Neo4j. | `service_role` + `SELECT` owner |
| 15 | `notifications` | D01, D03 / CU04 | Observer (`ICampaignLifecycleObserver`) | Tabla desplegada en producción para notificaciones de ciclo de vida de campañas y eventos. | `user_id = auth.uid()` + `service_role` |

### 3.2 Columnas y `CHECK` Constraints Consolidados en Producción

Todas las columnas aditivas y `CHECK` constraints de las fases *Expand-and-Contract* ya están aplicadas y validadas en el esquema LIVE de **65 tablas reales**:

- **`users`**: `credits DEFAULT 0` + `CHECK (credits >= 0)` *(columna legacy `trust_score` eliminada por `remove_trust_score_and_credibility.sql`)*.
- **`paypal_payments`**: `+ provider DEFAULT 'paypal'`, `+ currency DEFAULT 'USD'`, `+ amount_cents BIGINT`, `+ idempotency_key TEXT`, `+ version INTEGER DEFAULT 1`, `+ gateway_payload JSONB DEFAULT '{}'`, `CHECK (amount > 0)`, `CHECK (status IN ('CREATED','CAPTURING','CAPTURED','FAILED','REFUNDED'))`, `UNIQUE(capture_id) WHERE capture_id IS NOT NULL`.
- **`transactions`**: `+ idempotency_key TEXT`, `+ balance_after NUMERIC`, `UNIQUE(idempotency_key) WHERE idempotency_key IS NOT NULL`, `UNIQUE(reference_id) WHERE type = 'deposit' AND reference_id IS NOT NULL`, `UNIQUE(reference_id) WHERE type = 'campaign_lock' AND reference_id IS NOT NULL`, + trigger *append-only* (`BEFORE UPDATE OR DELETE`, activo tras retirar el `UPDATE transactions` legado de CU08).
- **`rag_configs`**: `reference_model_id UUID` *(incluido en `RAG_CONFIG_CREDENTIALS` en M5; `top_k` vive únicamente en `rag_nodes`)*, `+ mid_mapping JSONB DEFAULT '{}'`, `+ embedding_dimension INTEGER`, `+ embedding_model_version TEXT`, `+ embedding_locked_at TIMESTAMPTZ`, `+ encryption_key_version SMALLINT DEFAULT 1`, `+ updated_at TIMESTAMPTZ DEFAULT now()`.
- **`data_sources`**: `+ content_sha256 CHAR(64)`, `+ chunk_count INTEGER DEFAULT 0`, `+ created_at TIMESTAMPTZ DEFAULT now()`, `+ updated_at TIMESTAMPTZ DEFAULT now()`.
- **`sql_source_configs`**: `+ last_ingested_vector_ids JSONB DEFAULT '[]'`.
- **`tools`**: `headers_enc TEXT` (cifrado AES-256-GCM; columna plana `headers` **eliminada en Fase 7** mediante `20261129_phase7_drop_nullified_secret_columns.sql`).
- **`consumer_api_keys`**: `api_key_hash TEXT` (SHA-256; columna plana `api_key` **eliminada en Fase 7** mediante `20261129_phase7_drop_nullified_secret_columns.sql`), `+ name TEXT`, `+ status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active','revoked','expired'))`, `+ scopes TEXT[] DEFAULT ARRAY['chat','openai','mcp']`, `+ rate_limit_rpm INTEGER DEFAULT 60`, `+ last_used_at TIMESTAMPTZ`, `+ expires_at TIMESTAMPTZ`, `+ revoked_at TIMESTAMPTZ`.
- **`campaigns`**: `+ reference_model_id UUID`, `+ final_evaluation_id UUID`, `+ settlement_strategy TEXT DEFAULT 'delta_q_proportional_dust_refund'`, `+ state_version INTEGER DEFAULT 1`, `+ settled_at TIMESTAMPTZ`, `CHECK (status IN ('inactive','scheduled','active','evaluating','settling','ended','cancelled'))`, `CHECK (prize_pool >= 0 AND locked_pool >= 0 AND locked_pool <= prize_pool AND end_date > start_date)`.
- **`contributions`**: `+ evaluation_model_id UUID`, `+ state_version INTEGER DEFAULT 1`, `+ content_hash TEXT`, `+ evaluated_at TIMESTAMPTZ`, `+ reward_points_awarded NUMERIC(12,4)`, `+ reward_settled_at TIMESTAMPTZ`, `+ settlement_id UUID`, `ALTER status SET DEFAULT 'pending'`, `CHECK (status IN ('pending','ingesting','approved','rejected'))`.
- **`rag_evaluation_results`**: `+ strategy_profile TEXT DEFAULT 'standard_ragas_v1'`, `+ job_id UUID`, `+ campaign_id UUID`.
- **`utility_ledger_entries`**: `+ state_version INTEGER DEFAULT 1`, `+ utility_score NUMERIC(6,4) GENERATED ALWAYS AS (...) STORED`.
- **`utility_decisions`**: `+ ledger_entry_id UUID`, `+ state_version INTEGER DEFAULT 1`, `+ idempotency_key TEXT`, `+ undone_at TIMESTAMPTZ`, `+ undone_by UUID`, `+ undo_reason TEXT`.
- **`pending_knowledge_items`**: `+ state_version INTEGER DEFAULT 1`, `+ validated_by UUID`, `+ validated_at TIMESTAMPTZ`, `+ reward_paid_at TIMESTAMPTZ`, `CHECK (reward_paid_at IS NULL OR validated_by IS NULL OR validated_by <> user_id)` *(permite auto-promoción del dueño en UI igual que AS-IS, pero bloquea el pago de recompensa E3 sin validación independiente)*.
- **`company_treasury`**: `+ version INTEGER DEFAULT 1`, `+ updated_by UUID`, `CHECK (id = 1)`.
- **`manual_expenses` / `company_assets` / `operational_costs`**: `+ created_by UUID`, `+ deleted_at TIMESTAMPTZ` (soft-delete contable), `CHECK (amount_cents > 0)` / `CHECK (initial_cost_cents > 0)` / `CHECK (annual_depreciation_rate_pct BETWEEN 0 AND 100)`.

### 3.3 Convenciones Transversales de Ingeniería de BD

1. **Estandarización Monetaria en Enteros (`*_cents BIGINT/INTEGER`)**:
   - Toda nueva columna o RPC financiera (`paypal_payments.amount_cents`, `escrow_holds.amount_cents`, `kpi_monthly_projections.*_cents`, `company_treasury.cash_balance_cents`) opera en **centavos enteros** para eliminar errores de redondeo/conversión frente a los campos `numeric` legados (`users.credits`, `transactions.amount`, `campaigns.prize_pool`). Durante la transición, las RPCs v2 mantienen ambos valores sincronizados de forma determinística.
2. **Contrato de Transactional Outbox & Dead-Letter Queue (`rag_sync_outbox` y `financial_events_outbox`)**:
   - Ciclo de vida estándar: `pending` $\to$ `processing` (lock `FOR UPDATE SKIP LOCKED` + `locked_until`) $\to$ `completed` | `failed` (backoff exponencial `next_retry_at`) $\to$ `dead_letter` (cuando `attempts >= max_attempts`, disparando alerta operativa).
   - Retención: los eventos `completed` se purgan en lotes >30 días; los `dead_letter` se preservan para reprocesamiento manual tras diagnóstico.
3. **Compatibilidad con Supavisor / PgBouncer (*Transaction Pooling*)**:
   - Dado el despliegue en Supabase + Render/Railway (`GUIA_DESPLIEGUE_PAAS.md`), **ningún servicio Node.js mantiene transacciones abiertas ni bloqueos `FOR UPDATE` entre múltiples llamadas HTTP**. Toda operación multi-tabla crítica se ejecuta en una sola RPC `SECURITY DEFINER` de corta duración.

---

## 4. Garantías ACID Consolidadas en Producción (Resumen por Caso de Uso)

> **Nota histórica:** Las brechas ACID pre-migración que existían en el esquema inicial de 41 tablas se archivan en [Historial_Migracion_BD](Historial_Migracion_BD.md). La tabla siguiente resume las garantías ACID **vigentes en producción**.

| Caso de Uso / Flujo | Brecha Histórica Resuelta (Pre-Migración) | Garantía ACID Vigente en Producción |
| :--- | :--- | :--- |
| **CU01 — Creación Nodo RAG** | Hasta 8 inserts HTTP secuenciales con `DELETE` manual compensatorio. | **Atomicidad total**: RPC `atomic_create_rag_aggregate(...)` persiste `rag_nodes`, `rag_configs`, `tools`, `skills`, `data_sources`, `rag_mcp_tools` y `rag_evaluation_models` en 1 sola transacción. |
| **CU02 — Ingesta Dual (PG ↔ Neo4j)** | Errores de Neo4j/Pinecone silenciados; sin deduplicación SHA-256 (DT4) ni bloqueo dimensional (DT6). | **Consistencia Eventual Garantizada**: `atomic_enqueue_ingestion_outbox` inserta `rag_chunk_hashes` (`ON CONFLICT DO NOTHING`) + `rag_sync_outbox` + estado `syncing` en 1 transacción; worker relé con `FOR UPDATE SKIP LOCKED` y `MERGE` idempotente en Neo4j. |
| **CU04 — Campañas & Escrow** | `atomic_settle_campaign` v1 rechazaba `'settling'`, no validaba conservación de fondos ni ordenaba `FOR UPDATE`. | **ACID Estricto**: `atomic_lock_campaign_funds` v2 + `atomic_settle_campaign` v2 con `FOR UPDATE` en `campaigns` y `users ORDER BY id`, `state_version`, invariante de conservación de fondos, índice único de 1 campaña abierta por RAG y `campaign_settlement_ledger` con `idempotency_key`. |
| **CU05 — RAGAS y Poda de Grafo** | `rag_configs.advanced.pruning_suggestions` se sobreescribía en read-modify-write concurrente sin snapshot. | **Command Transaccional**: `graph_pruning_commands` bloquea transición `suggested -> executing` (`state_version`), persiste `backup_snapshot` (proyectando `backup_snapshot->total_dato_nodes` como escalar JSON sin egress de vectores, M6) y el enlace `evaluation_result_id` propagado desde `prune-after-eval` (M4) antes de tocar Neo4j, coordinando ejecución/undo vía `outbox_status`. |
| **CU06 — Aprendizaje Continuo & Utility Ledger** | `approve`/`prune`/`undo` en queries separadas; re-procesar `observation_records` duplicaba señales. | **Atomicidad + Idempotencia**: RPCs `atomic_execute_utility_decision`, `atomic_undo_utility_decision` (usando `restore_payload->>'ux_state_before'`), `atomic_transition_pending_item` con `state_version` y RPC batch `public.atomic_upsert_utility_signals(p_signals jsonb)` (M2) apoyada en el índice único parcial `utility_signals(observation_id, item_type, item_id, signal_key) WHERE observation_id IS NOT NULL` (preservando `23505` en `uq_utility_signals_user_feedback` para CU16). |
| **CU08 — Chat RAG + Escrow** | El `RagChatController` monolítico pre-Fase 4 dejaba 2 filas `consumption` en `transactions`. | **Asiento Único**: `control_ConsultarChatRAG` liquida vía `atomic_settle_chat_escrow_with_fee` como única fuente de verdad del asiento `consumption` + `creator_earnings`; `chat_messages.escrow_hold_id` traza el cobro exacto. |
| **CU11 — Gateway OpenAI `/v1`** | `V1ProxyController` no propagaba `idempotency_key` a `createHold`. | **Idempotencia E2E**: propagación obligatoria de `Idempotency-Key` hacia `escrow_holds.idempotency_key` + `api_key_usage_logs` con `escrow_hold_id` único. |
| **CU12 — Servidor MCP** | RPCs `atomic_mcp_*` ausentes y sesiones SSE solo en memoria. | **Escrow MCP 2 Fases + Durabilidad (Fase 3)**: `mcp_usage_log` añade `expires_at TIMESTAMPTZ`, `'pending'` en `mcp_usage_log_status_check` e índice parcial `idx_mcp_usage_log_pending_expires`; desplegadas `atomic_complete_mcp_usage`, `reconcile_expired_job_locks_atomic` y endurecidas `atomic_mcp_charge`, `atomic_direct_mcp_charge`, `atomic_mcp_refund`, `atomic_mcp_payout`, `claim_outbox_event_atomic` (poison-pill → `dead_letter`, guard `data_sources.status = 'uploading'`) con `FOR UPDATE` e idempotencia (`reference_id`), más `mcp_sessions`. |
| **CU14 — Contribuciones RLHF** | Sin `state_version`, sin `reward_settled_at`/`settlement_id` y `created_at` sin zona horaria. | **Transición Atómica y Exclusión Mutua con CU04**: `atomic_approve_and_record_contribution` + liquidación vía `atomic_settle_campaign` (recompensa proporcional de campaña) o `atomic_expansion_reward` (expansión de conocimiento), con `reward_settled_at`/`settlement_id`. **Regla anti-doble-pago**: `atomic_settle_campaign` v2 solo liquida contribuciones aprobadas con `reward_settled_at IS NULL`. |
| **CU17_CU18 — Finanzas & Tesorería** | `company_treasury` usaba `upsert` ciego y `manual_expenses`/`company_assets` hacían `DELETE` físico. | **Optimistic Locking + Inmutabilidad**: `atomic_update_treasury(expected_version)` + `company_treasury_movements` + soft-delete (`deleted_at`) + `audit_logs` *append-only* + `financial_events_outbox`. |
| **CU20 — Recarga PayPal** | `atomic_deposit` y `UPDATE paypal_payments` corrían en 2 transacciones separadas. | **Transacción Única**: `atomic_settle_paypal_order` ejecuta captura + abono + asiento + badge + `audit_logs` + `financial_events_outbox` atómicamente, respaldado por `UNIQUE(capture_id)` y `UNIQUE(reference_id) WHERE type='deposit'`. |

---

## 5. Auditoría de Escalabilidad (Guardar y Recuperar Datos)

### 5.1 Cuellos de Botella Actuales y Soluciones

1. **Truncamiento Silencioso de PostgREST (1,000 filas) en Analítica y Agregadores**:
   - *Problema*: `AnalyticsService` (`getTakeRate`, `getLiquidity`, `getTokenUsage`, `getStartupMetrics`, `getEscrowHealth`, `getMcpMetrics`) y `analyticsAggregator.js` traen filas crudas a memoria de Node.js. Al superar 1,000 registros en el período, los KPIs se calculan sobre datos incompletos.
   - *Solución*: Leer directamente desde **`kpi_monthly_projections`** (actualizada por delta vía `atomic_apply_kpi_delta` desde `financial_events_outbox`) y desplegar la RPC `get_revenue_concentration` en SQL.
2. **Bloqueo `ACCESS EXCLUSIVE` en Refresco de Vistas Materializadas (DT5)**:
   - *Problema*: `refresh_materialized_view` ejecuta `REFRESH MATERIALIZED VIEW %I` sin `CONCURRENTLY`, bloqueando lecturas del panel admin.
   - *Solución*: Usar siempre `REFRESH MATERIALIZED VIEW CONCURRENTLY` con *allowlist* estricta (`mv_monthly_revenue`, `mv_monthly_kpis_by_type`) durante la transición hacia `kpi_monthly_projections`.
3. **Consultas Sin Paginación y N+1**:
   - *Problema*: `getPublicRags`, `ContributionService.getContributions`, `UtilityLedgerRepository.listByRag`, `UtilityDecisionRepository.listByRag`, `PendingItemRepository.listByRag` y `WalletService.getTransactions` ejecutan lecturas sin paginación por cursor; `openRagKeyAuth` + `RagInferenceService` consultan `rag_nodes`/`rag_configs` dos veces por request; `SqlIngestionService` genera embeddings en bucle secuencial.
   - *Solución*: Migrar todos los listados a **keyset pagination** `(created_at DESC, id DESC)` con `LIMIT` acotado (default 50, máx 200), pasar contexto RAG resuelto desde middleware, y paralelizar embeddings con `limitConcurrency`.
4. **Crecimiento Sin Límite (Particionamiento y Retención)**:
   - Las tablas de alta escritura (`transactions`, `audit_logs`, `observation_records`, `utility_signals`, `mcp_usage_log`, `api_key_usage_logs`, `chat_messages`, `mcp_security_audit_log`) deben diseñarse para **particionamiento declarativo mensual (`PARTITION BY RANGE (created_at)`)** al superar los 10M de filas, permitiendo `DROP PARTITION` en O(1) sin bloat de `VACUUM`.
   - Políticas de retención unificadas activas en LIVE (`D16`, `20261230150000_phase2_operational_retention_rpc.sql`): RPC `public.purge_expired_operational_data(p_batch_size integer DEFAULT 500)` acotada por `ctid` (orquestada por `storageRetentionCron` vía `MaintenanceRepository`, cada 6h, hasta 5 lotes × 500): `job_queue` (`completed >7d`, `failed/cancelled >30d`), `mcp_sessions` (`closed/expired >7d`), `notifications` (`read_at >30d`), `api_key_usage_logs` (`>30d`), `pending_knowledge_items` (`discarded >30d`), `mcp_security_audit_log` (`>90d`), `mcp_usage_log` (truncado `>7d`, purga `>60d` preservando `pending`) y `observation_records` (`payload = NULL >7d`, purga `>90d`); nunca toca tablas financieras (`transactions`, `escrow_holds`, `audit_logs`, `paypal_payments`, `campaign_settlement_ledger`).

### 5.2 Índices Críticos Activos en Producción (Desplegados en Fase 1B+)

Los siguientes índices críticos ya fueron desplegados en producción mediante `20261122_phase1b_expand_indexes_and_cleanup.sql` y migraciones posteriores:

| Tabla | Índices Activos en Producción | Caso de Uso / Query Acelerada |
| :--- | :--- | :--- |
| `transactions` | `(type, created_at DESC)`, `(user_id, created_at DESC)`, `UNIQUE (idempotency_key) WHERE idempotency_key IS NOT NULL`, `UNIQUE (reference_id) WHERE type='deposit' AND reference_id IS NOT NULL`, `UNIQUE (reference_id) WHERE type='campaign_lock' AND reference_id IS NOT NULL` | KPIs, billetera paginada, anti-doble depósito y anti-doble lock. |
| `paypal_payments` | `UNIQUE (capture_id) WHERE capture_id IS NOT NULL`, `UNIQUE (idempotency_key) WHERE idempotency_key IS NOT NULL`, `(status, updated_at) WHERE status = 'CAPTURING'` | Anti-doble captura y detección rápida de locks huérfanos. |
| `escrow_holds` | `(created_at DESC, status)`, `UNIQUE (idempotency_key) WHERE idempotency_key IS NOT NULL` | `EscrowHealthStrategy` e idempotencia de holds. |
| `manual_expenses` | `(category, expense_date DESC) WHERE deleted_at IS NULL` | Cálculo de CAC (`category = 'marketing'`). |
| `data_sources` | `(rag_id, status)`, `UNIQUE (rag_id, source_id) WHERE source_id IS NOT NULL AND source_id <> ''` | Carga de RAG e ingesta idempotente por fuente. |
| `tools` | `(rag_id) WHERE status = 'PROMOTED'` | Hot path de `RagInferenceService.chat`. |
| `rag_nodes` | `(visibility, created_at DESC)`, `GIN (tags)`, `UNIQUE (slug) WHERE slug IS NOT NULL`, `(storage_tier, status)`, `(creator_id)`, `(parent_rag_id)` | `getPublicRags`, discovery, ruteo multi-tenant y forks. |
| `job_queue` | `(locked_until) WHERE status = 'processing'`, `(next_retry_at, created_at) WHERE status = 'created'` | Poller y reconciliador de locks expirados (`claim_job_atomic`). |
| `consumer_api_keys` | `UNIQUE (api_key_hash) WHERE api_key_hash IS NOT NULL`, `(user_id, rag_id) WHERE status = 'active'` | `findByUserAndRag` y validación de Gateway `/v1`. |
| `mcp_usage_log` | `(mcp_node_id, created_at DESC)`, `(caller_user_id, created_at DESC)`, `idx_mcp_usage_log_pending_expires (expires_at) WHERE status = 'pending'` | Analítica MCP, auditoría por usuario y reconciliación de holds MCP 2 fases (`EscrowReconciliationService`). |
| `campaigns` | `UNIQUE (rag_id) WHERE status IN ('scheduled','active','evaluating','settling')`, `(status, end_date) WHERE status IN ('active','scheduled')`, `(creator_id, created_at DESC)`, `(rag_id, status)` | Prevención de doble campaña activa y reconciliador. |
| `contributions` | `(user_id, campaign_id, created_at DESC) WHERE status = 'pending'`, `(campaign_id, status, created_at) WHERE status = 'approved'`, `(rag_id, created_at DESC)` | `AntiGamingRateFilter` (CU14) y liquidación proporcional (CU04). |
| `rag_evaluation_results` | `(resource_id, resource_type, evaluated_at DESC)` | Obtención de última evaluación RAGAS por recurso. |
| `observation_records` | `(rag_id, user_id, created_at DESC) WHERE user_id IS NOT NULL`, `(rag_id, created_at ASC) WHERE status = 'pending'` | Señal S6 y extracción de señales pendientes. |
| `utility_signals` | `UNIQUE (observation_id, item_type, item_id, signal_key) WHERE observation_id IS NOT NULL`, `(rag_id, signal_key, created_at DESC)`, `(created_at)` | Deduplicación de señales, juez S5 y purga por retención. |
| `utility_ledger_entries` | `(rag_id, updated_at ASC) WHERE ux_state = 'untested' AND benchmark_state = 'untested'` | Cola E2 de evaluación. |
| `pending_knowledge_items` | `(rag_id) WHERE status = 'confirmed' AND user_id IS NOT NULL AND reward_paid_at IS NULL` | Pago E3 sin re-escanear ítems ya pagados. |
| `discussions` / `rag_scripts` | `discussions(rag_id, created_at DESC)`, `discussion_comments(discussion_id, created_at)`, `rag_scripts(rag_id)` | Comunidad y artefactos por RAG. |
| `rag_sync_outbox` | `(status, next_retry_at, created_at) WHERE status IN ('pending', 'failed')`, `(rag_id, created_at DESC)` | Polling con `FOR UPDATE SKIP LOCKED` de `RagSyncOutboxWorker` (CU02). |
| `graph_pruning_commands` | `(rag_id, status)` *(ver `DT23` para añadir `created_at DESC`)* | Consulta de sugerencias/comandos de poda por RAG (CU05). |
| `chat_messages` / `chat_sessions` | `chat_messages(session_id, created_at ASC)`, `chat_sessions(user_id, updated_at DESC)`, `chat_sessions(rag_id, updated_at DESC)` | Historial conversacional multi-turno (CU08). |
| `mcp_sessions` / `mcp_security_audit_log` | `idx_mcp_sessions_rag_status (rag_id, status)`, `idx_mcp_security_audit_rag_created (rag_id, created_at DESC)` | Sesiones SSE MCP y auditoría de seguridad por RAG (CU12). |
| `kpi_monthly_projections` | `UNIQUE (period_month, metric_key, dimension)`, `(period_month DESC, metric_key)` | Upsert incremental idempotente en `atomic_apply_kpi_delta` (CU17/CU18). |
| `users` | `GIN (username gin_trgm_ops)` *(con `pg_trgm`)*, `idx_users_username (username)` | `searchUsers()` con `ILIKE '%query%'` (`AUDITORIA-COMPLETA.md` D5). |

### 5.3 Índices DT23 Aplicados en LIVE (`20261221180554_dt23_create_missing_indexes.sql`) y Benchmark Local PG 17.6

Auditoría real contra Supabase LIVE (`<SUPABASE_PROJECT_REF>`, `stats_reset = null`) y benchmark local PostgreSQL 17.6 (seed de 25k–50k filas en `prototipo/perf/pg-bench/`):

| Prioridad | Tabla | Índice | Estado en LIVE | Benchmark Local PG 17.6 (Antes → Después / Delta) |
| :---: | :--- | :--- | :---: | :--- |
| **CRÍTICA** | `escrow_holds` | `idx_escrow_holds_held_expires (status, expires_at) WHERE status = 'held'` | **Aplicado** (`indisvalid=true`) | `Seq Scan` `0.649 ms` → `Bitmap Index Scan` `0.180 ms` (**-72.3%**) |
| **ALTA** | `rag_mcp_tools` | *(PK `(rag_id, mcp_node_id)` ya cubre hoy, `idx_scan = 817`)* | Omitido (PK cubre) | Local sin PK: `Seq Scan` `2.167 ms` → `0.062 ms` (**-97.1%**) |
| **ALTA** | `rag_sync_outbox` | `idx_rag_sync_outbox_source_status (data_source_id, status)` | **Aplicado** (`indisvalid=true`) | `Bitmap Heap Scan` `1.210 ms` → `Index Scan` `0.100 ms` (**-91.7%**) |
| **ALTA** | `discussion_votes` | `idx_discussion_votes_discussion_id (discussion_id)` *(LIVE ya tenía `UNIQUE (user_id, discussion_id)`)* | **Aplicado** (`indisvalid=true`) | `Seq Scan` `2.968 ms` → `Index Scan` `0.071 ms` (**-97.6%**) |
| **MEDIA** | `data_sources` | `idx_data_sources_uploading_updated (status, updated_at) WHERE status = 'uploading'` | **Aplicado** (`indisvalid=true`) | `Bitmap Index Scan` `0.373 ms` → `Index Scan` `0.127 ms` (**-66.0%**) |
| **MEDIA** | `job_queue` | `idx_job_queue_rag_type_active (rag_id, type, status) WHERE status IN ('created', 'processing')` *(8,867 filas en LIVE)* | **Aplicado** (`indisvalid=true`) | Peor caso: `Seq Scan` `8.613 ms` → `Index Scan` `0.023 ms` (**-99.7% / 374×**) |
| **MEDIA** | `skills` | `idx_skills_rag_id (rag_id)` | **Ya existía** (`idx_scan = 187`) | `Seq Scan` `2.537 ms` → `Bitmap Index Scan` `0.308 ms` (**-87.9%**) |
| **BAJA** | `graph_pruning_commands` | `idx_graph_pruning_commands_rag_created_active (rag_id, created_at DESC) WHERE status IN ('suggested', 'executed')` | **Aplicado** (`indisvalid=true`; se conserva `idx_graph_pruning_commands_rag_status` con `idx_scan = 38`) | `Bitmap Heap + Sort` `0.348 ms` → `Index Scan` **sin `Sort`** `0.056 ms` (**-83.9%**) |

> **Verificado en LIVE (`notifications` y `users`):** `public.notifications` únicamente tiene columna `read_at` (`TIMESTAMPTZ`) e índice `idx_notifications_user_unread` (`idx_scan = 678`; no existe `read` ni `idx_notifications_unread`). La tabla `users` no utiliza caché Redis.

### 5.4 Índices Redundantes / Muertos (Auditoría Real LIVE — [DT23](../Deudas_Tecnicas.md))

- **Ya depurados previamente en LIVE (no existen hoy):**
  - `consumer_api_keys`: `idx_consumer_api_keys_api_key_hash` · `rag_stars`: `idx_rag_stars_rag_user`, `idx_rag_stars_rag_id` · `job_queue`: `idx_job_queue_status`
  - `campaigns`: `idx_campaigns_creator`, `idx_campaigns_rag` · `rag_nodes`: `idx_rag_nodes_public_visibility`
- **Eliminados y verificados en LIVE (`pg_indexes` = 0 filas, vía SQL Editor desde `perf/pg-bench/06_dt23_drop_redundant_live.sql`):**
  - `idx_escrow_holds_status_expires` (reemplazado por parcial `idx_escrow_holds_held_expires`)
  - `idx_transactions_user_id` (cubierto por `idx_transactions_user_created_at`)
  - `idx_transactions_unique_factory_charge` (`factory_nodes` retirado)
  - `idx_evaluation_results_polymorphic` (cubierto por `idx_rag_eval_results_resource_evaluated`)
  - `idx_script_votes_script_id` (cubierto por `script_votes_script_id_user_id_key`)
- **Conservados intencionalmente (en uso real en LIVE):**
  - `idx_data_sources_rag_source_id` (`idx_scan = 565`; `uq_data_sources_rag_source` es parcial y tiene `idx_scan = 0`)
  - `idx_graph_pruning_commands_rag_status` (`idx_scan = 38`; usado por `GraphPruningRepository` para otros estados)

---

## 6. Matriz de Endurecimiento de Seguridad Vigente en Producción (65 Tablas, 100% RLS)

> **Hallazgo arquitectónico clave**: El frontend (`prototipo/frontend/src`) realiza **0 llamadas directas `.from()` o `.rpc()`** (solo usa `supabase.auth.*`), y todo el backend opera con `SUPABASE_SERVICE_ROLE_KEY`. Todas las medidas de la matriz ya están **desplegadas en el esquema LIVE de 65 tablas** (el historial de brechas pre-migración está en [Historial_Migracion_BD](Historial_Migracion_BD.md)).

| Medida de Seguridad | Estado LIVE Actual (Producción) | Cobertura / Invariante |
| :--- | :--- | :--- |
| **RLS 100% habilitado en tablas base** | **65/65 tablas** en `public` con `rowsecurity = true`. | Default-deny para `anon`/`authenticated` en tablas internas; acceso controlado vía `service_role`. |
| **Aislamiento Dominio 06 y Evaluación** | `company_treasury`, `company_assets`, `manual_expenses`, `rag_evaluation_models` y `rag_evaluation_results` restringidas exclusivamente a `TO service_role`. | Políticas `*_auth_policy` y `{public}` eliminadas en Fase 0. |
| **Protección de 2 Vistas Materializadas Activas + `community_rag_waitlist` (`D03`)** | `REVOKE SELECT FROM PUBLIC, anon, authenticated; GRANT SELECT TO service_role;` en las **2 vistas materializadas activas en producción** (`mv_monthly_revenue` y `mv_monthly_kpis_by_type`, más `kpi_monthly_projections`; guard condicional sobre `mv_active_resources` en `20261230120000_phase1_security_rpc_hardening.sql` dado que `mv_active_resources` y `mv_platform_kpis` no existen en LIVE). **`community_rag_waitlist`**: `REVOKE SELECT` a `PUBLIC, anon` (exclusivo `service_role`). | Refresco seguro mediante `MaintenanceRepository.refreshMaterializedView` (`refresh_materialized_view` con `CONCURRENTLY` y allowlist estricta de 2 MVs). |
| **Aislamiento `observation_records` y `sql_source_configs` (`D02`)** | Default-deny / solo `service_role`, payloads cifrados AES-256-GCM. En backend, `DataSourceRepository.findByIdAndRagId` y `findSqlConfigForRagSource` eliminan `SELECT *` sobre `sql_source_configs` proyectando `SQL_SOURCE_CONFIG_INGEST_FIELDS` (`queryHelpers.js`) y verificando pertenencia `(id, rag_id)` en `SqlIngestionService.ingestSource` e `ingestSourceViaOutbox`. | Preservado intacto y sin sobre-exposición ni acceso cruzado entre RAGs. |
| **Políticas `owner_lee_*` (Dominio 04, MCP y trazabilidad)** | `mcp_nodes`, `mcp_votes`, `utility_*`, `pending_knowledge_items`, `graph_pruning_commands`, `campaign_settlement_ledger`, `rag_chunk_hashes`, `chat_sessions`, `api_key_usage_logs` y `notifications` filtran por `auth.uid()`. | Aislamiento estricto por propietario. |
| **`SECURITY DEFINER` + `SET search_path` (`D03` + `D16` + Fases 3–4, 2026-12-30)** | **58/58 RPCs invocables** endurecidas con `SET search_path = public, pg_temp` y `REVOKE EXECUTE FROM PUBLIC, anon, authenticated` en RPCs financieras/admin/mantenimiento. La migración **`20261230120000_phase1_security_rpc_hardening.sql`** endureció 8 RPCs + `update_modified_column()`; **`20261230150000_phase2_operational_retention_rpc.sql`** incorporó **`purge_expired_operational_data`**; **`20261230180000_phase3_mcp_escrow_and_outbox_poison_pill.sql`** añadió **`atomic_complete_mcp_usage`** y **`reconcile_expired_job_locks_atomic`** + 5 endurecidas; y **`20261230210000_phase4_admin_snapshot_and_rls_initplan.sql`** añadió **`get_admin_dashboard_snapshot`** (`service_role`-only, read-only), redujo `auth_rls_initplan` **`24 → 0`** (22 políticas con `(select auth.uid())`) y `multiple_permissive_policies` **`12 → 0`** (eliminadas `owner_lee_pending` y `"Propietarios de RAG ven sus tools MCP"`). Verificado en LIVE con `get_advisors(security)`: `0` warnings nuevos. | Inmune a *search_path hijacking*, ejecución no autorizada y reevaluaciones RLS por fila. |
| **Auditoría Inmutable (DT7)** | `audit_logs` y `transactions` desplegadas con triggers *append-only* (`BEFORE UPDATE OR DELETE`). | Sin `GRANT` a `anon`/`authenticated`. |
| **RBAC + MFA Admin (DT8)** | `admin_roles` (`SUPER_ADMIN`, `FINANCE`, `AUDITOR`, `mfa_required`) respaldando `AdminAuthProxy` + cookie `HttpOnly` `solertis_session`. | `ADMIN_PANEL_PASSWORD` y `x-admin-password` completamente eliminados. |
| **Cifrado de Credenciales y Fase 7 Contract** | `neo4j_password_enc`, `pinecone_api_key_enc`, `connection_string_enc`, `provider_api_key_encrypted`, `tools.headers_enc` cifrados con Envelope Encryption (`supabase_vault` / `encryption_key_version`); `consumer_api_keys.api_key_hash` (SHA-256). | Columnas planas `tools.headers` y `consumer_api_keys.api_key` **eliminadas (`DROP COLUMN`)** en Fase 7 (`20261129_phase7_drop_nullified_secret_columns.sql`). |
| **SSRF y Cypher Read-Only (CU08, CU12, `D02`)** | `SsrfValidator` (`ipaddr.js@2.2.0`, conversión IPv4-mapped IPv6, NAT64 `64:ff9b::/96` no-unicast, `addr.range() === 'unicast'`, `allowVpcInternal` deshabilitado en `production`, `parseAndValidateSqlConnectionString` / `validateSqlConnectionAsync`) en SQL, BYODB 2 capas Sync+Async (`validateByodbNeo4jUriSync`, `validatePineconeHostSync`, `verifyByodbEndpointAsync` caché `60s`/máx. `200`), MCPNode y `SsrfProtectionProxy` (DNS pinning nativo `node:http`/`node:https` cero `undici`, tope duro `2 MB` `502 MCP_RESPONSE_TOO_LARGE`); `Neo4jHelper.runReadOnlyQuery` + `mcp_security_audit_log`. | Defensa en profundidad contra SSRF, DNS rebinding, bypass `libpq` y escritura Cypher. |
| **Anti-Fraude RLHF / E3** | `CHECK (reward_paid_at IS NULL OR validated_by IS NULL OR validated_by <> user_id)` y verificación en `atomic_expansion_reward`. | Bloqueo de auto-recompensa a nivel BD y aplicación. |

---

## 7. Revisión Final de Compatibilidad de Features de la Web (14/14 Verificadas)

La tabla siguiente verifica que el esquema optimizado da soporte total al **100% de las funcionalidades de la web** sin romper ninguna ruta, servicio, cron ni pantalla existente:

| #   | Feature de la Web                                                                                           | Tablas / Vistas / RPCs Actuales Usadas                                                                                                                                      |       Compatibilidad del Rediseño       | Estrategia Cero-Ruptura                                                                                                                                       |
| :-- | :---------------------------------------------------------------------------------------------------------- | :-------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | :-------------------------------------: | :------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| 1   | **Autenticación, Perfil y GDPR** (`/api/auth/*`, `/api/users/*`)                                            | `supabase.auth`, `users`, `rag_nodes`, `contributions`, `transactions`, `user_badges`                                                                                       |           **100% Compatible**           | Solo `CHECK (credits >= 0) NOT VALID` tras backfill de `NULL -> 0`.                                                                                           |
| 2   | **Billetera y Recargas PayPal** (`/api/wallet/*`, `/api/paypal/*`)                                          | `users`, `transactions`, `paypal_payments`, `user_badges`, `pending_badges`, `atomic_deposit`, `atomic_claim/release_paypal_order`                                          |    **100% Compatible + Mejora ACID**    | Columnas aditivas con `DEFAULT`; `atomic_settle_paypal_order` coexiste con `atomic_deposit` durante transición.                                               |
| 3   | **Creación y Config de Nodos RAG** (`/api/rags/*`, `/api/discover`)                                         | `rag_nodes`, `rag_configs`, `skills`, `tools`, `rag_stars`, `consumer_api_keys`, `rag_mcp_tools`, `get_fork_counts`, `get_top_*`                                            |    **100% Compatible + Repara Bugs**    | Corrige `get_top_competitions`/`get_top_trending` (`visibility='public'`) y `get_fork_counts(text[])`; `tools.headers` coexiste con `headers_enc`.            |
| 4   | **Ingesta de Fuentes (PDF/SQL/Edge/Jobs)** (`/api/rags/:id/sources*`, `/ingest/edge-chunks`, `/api/jobs/*`) | `data_sources`, `sql_source_configs`, `rag_configs`, `job_queue`, `claim_job_atomic`                                                                                        |   **100% Compatible + Repara Drift**    | Agrega columnas faltantes (`mid_mapping`, `updated_at`, `last_ingested_vector_ids`) + `rag_chunk_hashes` y `rag_sync_outbox`.                                 |
| 5   | **Chat RAG / ReAct y Escrow** (`/api/rags/:id/chat`)                                                        | `rag_nodes`, `rag_configs`, `escrow_holds`, `transactions`, `mcp_*`, `observation_records`, `atomic_*_escrow_*`                                                             |    **100% Compatible + Multi-turno**    | `chat_sessions`/`chat_messages` opcionales (`session_id` nullable para clientes stateless); elimina doble fila `consumption`.                                 |
| 6   | **Gateway OpenAI (`/v1`)** (`/v1/models`, `/v1/chat/completions`)                                           | `consumer_api_keys`, `rag_nodes`, `rag_configs`, `escrow_holds`, `transactions`                                                                                             |     **100% Compatible + Metering**      | `consumer_api_keys.status DEFAULT 'active'` y `scopes DEFAULT` mantienen todas las keys vigentes operativas.                                                  |
| 7   | **Servidores MCP** (`/api/mcp/*`, `/mcp/rags/:ragId`)                                                       | `mcp_nodes`, `rag_mcp_tools`, `mcp_usage_log`, `mcp_votes`, `get_mcp_vote_aggregates*`, `atomic_mcp_*`                                                                      | **100% Compatible + Desbloquea Cobros** | Despliega las 4 RPCs `atomic_mcp_*` faltantes en LIVE + `mcp_sessions` y `mcp_security_audit_log`.                                                            |
| 8   | **Campañas y Escrow de Recompensas** (`/api/campaigns/*`)                                                   | `campaigns`, `contributions`, `rag_nodes`, `transactions`, `atomic_lock/settle_campaign`                                                                                    |  **100% Compatible + Repara Bloqueo**   | Agrega `reference_model_id`, `final_evaluation_id`, `notifications`; firma v2 de `atomic_settle_campaign` usa parámetros opcionales con `DEFAULT`.            |
| 9   | **Evaluación RAGAS, Benchmarks y Poda** (`/evaluate`, `/benchmarks`, `/prune/apply`)                        | `rag_evaluation_models`, `rag_evaluation_results`, `rag_configs`, `job_queue`, `search_community_benchmarks`                                                                |     **100% Compatible + Rollback**      | `graph_pruning_commands` como fuente de verdad con espejo temporal en `rag_configs.advanced.pruning_suggestions`.                                             |
| 10  | **Aprendizaje Continuo y Utility Ledger** (`/utility*`, `/pending*`, crons)                                 | `observation_records`, `utility_signals`, `utility_ledger_entries`, `utility_decisions`, `pending_knowledge_items`, `accumulate_ledger_evidence`, `atomic_expansion_reward` |   **100% Compatible + Undo Atómico**    | Columnas aditivas + nuevas RPCs atómicas de ejecución/undo manteniendo intactas las firmas existentes.                                                        |
| 11  | **Contribuciones / RLHF** (`/tasks`, `/questions`, `/contributions`)                                        | `contribution_tasks`, `contribution_questions`, `contributions`, `campaigns`                                                                                                |   **100% Compatible + Repara Drift**    | Agrega `evaluation_model_id` faltante en LIVE + `state_version` + `content_hash` + trazabilidad de payout.                                                    |
| 12  | **Comunidad (Discusiones, Scripts, Forks)** (`/api/discussions/*`, `/scripts*`, `/forks*`)                  | `discussions`, `discussion_comments`, `discussion_votes`, `rag_scripts`, `script_votes`, `rag_nodes`                                                                        |      **100% Compatible + Índices**      | Mantiene todas las tablas intactas; agrega índices faltantes en FKs y endurece `search_path` en RPCs de votos.                                                |
| 13  | **Badges y Gamificación** (`/api/paypal/*`, `/api/users/:username`, `/api/auth/me`)                         | `user_badges`, `pending_badges`, `users`                                                                                                                                    |           **100% Compatible**           | Intactas; `atomic_settle_paypal_order` preserva la asignación atómica de insignias.                                                                           |
| 14  | **Panel Admin, Finanzas, Tesorería y ETL** (`/api/admin/*`, `analyticsAggregator`)                          | `company_treasury`, `company_assets`, `manual_expenses`, `operational_costs`, `user_monthly_revenue`, `mv_monthly_*`, `refresh_materialized_view`                           |    **100% Compatible + Tiempo Real**    | `mv_monthly_*` se mantienen operativas (con `CONCURRENTLY`) mientras se migra el backend a `kpi_monthly_projections` + despliega `get_revenue_concentration`. |

> El historial completo del plan de despliegue *Expand-and-Contract* (Fases 0–3) se encuentra archivado en [Historial_Migracion_BD](Historial_Migracion_BD.md).

---

## 8. Verificación Cruzada con Documentación Oficial (`documentacion/docs/`)

Se auditó el esquema AS-IS frente a los 4 documentos de referencia del repositorio para garantizar coherencia total con el historial de seguridad, la arquitectura técnica y el entorno PaaS:

| Documento de Referencia | Hallazgos / Requisitos Relevantes para BD | Estado AS-IS y Cobertura en Producción |
| :--- | :--- | :--- |
| **`AUDITORIA-COMPLETA.md`** (2025-07-05) | **S2/D1** (RLS deshabilitado), **S3** (`GRANT ALL TO anon`), **S4/S12** (`neo4j_password` plano), **S9** (rate limit en memoria), **D2** (índices faltantes), **D3** (fork counting N+1), **D4** (`deposit()` no atómico), **D5** (`ILIKE '%query%'` en `searchUsers`), **D6/P6/D8** (`SELECT *` exponiendo `tools.headers` y `head: true`). | - **Resuelto en AS-IS**: RLS 100% en las 65 tablas reales, `neo4j_password` plano eliminado (solo existe `neo4j_password_enc`), `idx_users_username`, `idx_contribution_tasks_rag(category, rag_id)`, `atomic_deposit`, `get_fork_counts`.<br>- **Reforzado**: Cierre de las brechas RLS residuales y prohibición estricta de `GRANT ALL TO anon`; reparación de `get_fork_counts(text[])`; **índice `GIN (username gin_trgm_ops)`** para **D5**; `tools.headers_enc` + proyecciones explícitas (sin `SELECT *` ni `select('*', {head:true})`) para **D6/P6/D8**; `atomic_settle_paypal_order` cerrando **D4**. |
| **`ARQUITECTURA_TECNICA.md`** | **Repository Pattern** (`BaseRepository` en `/backend/repositories`), **Neo4j AuraDB** con `:Fuente`, `:Dato` (`embedding` **384d** con `Xenova/multilingual-e5-small`, **`frequency_level` `0=Staging, 1=Consolidado`**), `:Concepto` y relaciones `:MENCIONA`, `:REFIERE_A`, `:PERTENECE_A`. | - **100% Compatible**: Las tablas de negocio se integran como repositorios especializados derivados de `BaseRepository` sin acoplar controladores a Supabase.<br>- **Neo4j alineado**: El constraint `dato_rag_hash_unique(rag_id, content_hash)` y `rag_sync_outbox` operan sobre `:Dato` preservando `frequency_level` (`0`/`1`), `embedding_dimension` (`384d` por defecto e índices dinámicos `dato_embeddings_<dim>`), `:Fuente`, `:Concepto` y la consulta Cypher híbrida (`vector.similarity.cosine >= 0.70`). |
| **`GUIA_DESPLIEGUE_PAAS.md`** | Topología PaaS: **Vercel** (Next.js 16), **Render/Railway** (Express stateless), **Supabase** (PostgreSQL + Supavisor/PgBouncer), **Neo4j AuraDB** + **Render Neo4j Community** (índices vectoriales dinámicos `dato_embeddings_384` / `dato_embeddings_<dim>`), **Upstash Redis** (`REDIS_URL` para rate limiting distribuido y locks), `ALLOW_LOCAL_DB=false`. | - **Alineación PaaS crítica**: Debido a los reinicios efímeros de Render/Railway, el estado volátil se persiste en PostgreSQL (`mcp_sessions`, `financial_events_outbox`, `rag_sync_outbox`) y rate limiting / locks efímeros en **Upstash Redis**.<br>- **DT6 alineado con Neo4j**: `rag_configs.embedding_dimension` bloquea y alinea la dimensión contra el índice dinámico correspondiente (`dato_embeddings_384` para el modelo activo `Xenova/multilingual-e5-small`, o `dato_embeddings_<dim>` en BYODB).<br>- **Seguridad PaaS**: `ALLOW_LOCAL_DB=false` se complementa con `SsrfProtectionProxy` + `mcp_security_audit_log`.<br>- **Connection Pooling**: Todas las RPCs atómicas encapsulan `FOR UPDATE` en transacciones cortas compatibles con Supavisor en modo *transaction pooling*. |
| **`REPORT-Database.md`** | Esquema histórico **v1 (13 tablas)** donde existían `rag_nodes.is_public` y `rag_configs.neo4j_password`. | - **Trazabilidad histórica resuelta**: Confirma el origen de la migración de `is_public = true` a `visibility = 'public'`. Las 13 tablas originales y todas sus cardinalidades/cascadas (`ON DELETE CASCADE`, `UNIQUE(user_id, badge_type)`, `UNIQUE(user_id, rag_id)`) se preservan intactas dentro de las **65 tablas reales** actuales. |
