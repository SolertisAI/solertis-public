-- ============================================================================
-- Fase 1a — Expand (100% Aditivo): 15 Tablas Nuevas, RLS, Trigger audit_logs,
--           Columnas Aditivas y CHECK Constraints (NOT VALID)
-- Referencia: D_Entidad_Relacion_Refactorizado.md §3.1, §3.2, §6 y §7
--
-- Guardas AS-IS de Fase 1 respetadas:
-- - Trigger append-only SOLO en audit_logs (NO en transactions).
-- - Todas las columnas nuevas son NULLABLE o tienen DEFAULT seguro.
-- - Todos los CHECK nuevos se añaden como NOT VALID.
-- - Ninguna columna legada es eliminada ni modificada destructivamente.
-- ============================================================================

-- ============================================================================
-- PARTE 1: LAS 15 TABLAS NUEVAS ADITIVAS (§3.1)
-- ============================================================================

-- 1. audit_logs (D01, D06 / CU20, CU17_18 — DT7)
CREATE TABLE IF NOT EXISTS public.audit_logs (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id UUID REFERENCES public.users(id) ON DELETE SET NULL,
    actor_role TEXT,
    action TEXT NOT NULL,
    resource_id TEXT,
    ip_address TEXT,
    metadata JSONB NOT NULL DEFAULT '{}'::jsonb,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- 2. admin_roles (D06 / CU17_18 — DT8)
CREATE TABLE IF NOT EXISTS public.admin_roles (
    user_id UUID PRIMARY KEY REFERENCES public.users(id) ON DELETE CASCADE,
    role TEXT NOT NULL CHECK (role IN ('SUPER_ADMIN', 'FINANCE', 'AUDITOR')),
    mfa_required BOOLEAN NOT NULL DEFAULT true,
    is_active BOOLEAN NOT NULL DEFAULT true,
    granted_by UUID REFERENCES public.users(id) ON DELETE SET NULL,
    revoked_at TIMESTAMPTZ,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- 3. company_treasury_movements (D06 / CU17_18)
CREATE TABLE IF NOT EXISTS public.company_treasury_movements (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    treasury_id INTEGER NOT NULL DEFAULT 1 REFERENCES public.company_treasury(id) ON DELETE RESTRICT,
    actor_id UUID REFERENCES public.users(id) ON DELETE SET NULL,
    previous_balance_cents BIGINT NOT NULL,
    new_balance_cents BIGINT NOT NULL,
    delta_cents BIGINT NOT NULL,
    reason TEXT NOT NULL,
    metadata JSONB NOT NULL DEFAULT '{}'::jsonb,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- 4. financial_events_outbox (D01, D06 / CU20, CU17_18 — DT5)
CREATE TABLE IF NOT EXISTS public.financial_events_outbox (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    event_type TEXT NOT NULL,
    aggregate_type TEXT NOT NULL,
    aggregate_id TEXT NOT NULL,
    payload JSONB NOT NULL DEFAULT '{}'::jsonb,
    idempotency_key TEXT UNIQUE,
    status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'processing', 'completed', 'failed', 'dead_letter')),
    attempts INTEGER NOT NULL DEFAULT 0,
    max_attempts INTEGER NOT NULL DEFAULT 5,
    locked_until TIMESTAMPTZ,
    next_retry_at TIMESTAMPTZ,
    last_error TEXT,
    processed_at TIMESTAMPTZ,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- 5. kpi_monthly_projections (D06 / CU17_18 — DT5)
CREATE TABLE IF NOT EXISTS public.kpi_monthly_projections (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    period_month DATE NOT NULL,
    metric_key TEXT NOT NULL,
    dimension TEXT NOT NULL DEFAULT 'global',
    gmv_cents BIGINT NOT NULL DEFAULT 0,
    platform_fee_cents BIGINT NOT NULL DEFAULT 0,
    creator_earnings_cents BIGINT NOT NULL DEFAULT 0,
    operational_cost_cents BIGINT NOT NULL DEFAULT 0,
    event_count BIGINT NOT NULL DEFAULT 0,
    metadata JSONB NOT NULL DEFAULT '{}'::jsonb,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    CONSTRAINT kpi_monthly_projections_period_key_dim_unique UNIQUE (period_month, metric_key, dimension)
);

-- 6. rag_chunk_hashes (D02 / CU02 — DT4 y DT6)
CREATE TABLE IF NOT EXISTS public.rag_chunk_hashes (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    rag_id TEXT NOT NULL REFERENCES public.rag_nodes(id) ON DELETE CASCADE,
    data_source_id UUID REFERENCES public.data_sources(id) ON DELETE CASCADE,
    content_hash CHAR(64) NOT NULL,
    vector_id TEXT,
    embedding_dimension INTEGER,
    embedding_model_version TEXT,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    CONSTRAINT rag_chunk_hashes_rag_hash_unique UNIQUE (rag_id, content_hash)
);

-- 7. rag_sync_outbox (D02 / CU02, CU05 — DT1)
CREATE TABLE IF NOT EXISTS public.rag_sync_outbox (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    rag_id TEXT NOT NULL REFERENCES public.rag_nodes(id) ON DELETE CASCADE,
    data_source_id UUID REFERENCES public.data_sources(id) ON DELETE SET NULL,
    target_engine TEXT NOT NULL CHECK (target_engine IN ('neo4j', 'pinecone')),
    operation TEXT NOT NULL CHECK (operation IN ('upsert_chunks', 'delete_source', 'prune_nodes', 'restore_nodes', 'consolidate')),
    payload JSONB NOT NULL DEFAULT '{}'::jsonb,
    idempotency_key TEXT UNIQUE,
    status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'processing', 'completed', 'failed', 'dead_letter')),
    attempts INTEGER NOT NULL DEFAULT 0,
    max_attempts INTEGER NOT NULL DEFAULT 5,
    locked_until TIMESTAMPTZ,
    next_retry_at TIMESTAMPTZ,
    last_error TEXT,
    processed_at TIMESTAMPTZ,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- 8. chat_sessions (D02 / CU08 — DT9)
CREATE TABLE IF NOT EXISTS public.chat_sessions (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    rag_id TEXT NOT NULL REFERENCES public.rag_nodes(id) ON DELETE CASCADE,
    user_id UUID REFERENCES public.users(id) ON DELETE SET NULL,
    entry_point TEXT NOT NULL DEFAULT 'web' CHECK (entry_point IN ('web', 'openai_v1', 'mcp', 'api')),
    status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'closed', 'expired')),
    title TEXT,
    metadata JSONB NOT NULL DEFAULT '{}'::jsonb,
    expires_at TIMESTAMPTZ,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- 9. chat_messages (D02 / CU08 — DT9)
CREATE TABLE IF NOT EXISTS public.chat_messages (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    session_id UUID NOT NULL REFERENCES public.chat_sessions(id) ON DELETE CASCADE,
    escrow_hold_id UUID REFERENCES public.escrow_holds(id) ON DELETE SET NULL,
    role TEXT NOT NULL CHECK (role IN ('system', 'user', 'assistant', 'tool')),
    content TEXT NOT NULL DEFAULT '',
    tool_calls JSONB,
    retrieved_context JSONB,
    react_iterations SMALLINT NOT NULL DEFAULT 0,
    prompt_tokens INTEGER,
    completion_tokens INTEGER,
    total_tokens INTEGER,
    cost_cents INTEGER,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- 10. api_key_usage_logs (D01, D02 / CU11)
CREATE TABLE IF NOT EXISTS public.api_key_usage_logs (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    api_key_id UUID NOT NULL REFERENCES public.consumer_api_keys(id) ON DELETE CASCADE,
    user_id UUID NOT NULL REFERENCES public.users(id) ON DELETE CASCADE,
    rag_id TEXT NOT NULL REFERENCES public.rag_nodes(id) ON DELETE CASCADE,
    escrow_hold_id UUID REFERENCES public.escrow_holds(id) ON DELETE SET NULL,
    endpoint TEXT NOT NULL DEFAULT '/v1/chat/completions',
    model TEXT,
    status_code INTEGER,
    aborted BOOLEAN NOT NULL DEFAULT false,
    latency_ms INTEGER,
    prompt_tokens INTEGER NOT NULL DEFAULT 0,
    completion_tokens INTEGER NOT NULL DEFAULT 0,
    total_tokens INTEGER NOT NULL DEFAULT 0,
    cost_cents INTEGER NOT NULL DEFAULT 0,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- 11. mcp_sessions (D05 / CU12)
CREATE TABLE IF NOT EXISTS public.mcp_sessions (
    id TEXT PRIMARY KEY,
    rag_id TEXT REFERENCES public.rag_nodes(id) ON DELETE CASCADE,
    user_id UUID REFERENCES public.users(id) ON DELETE SET NULL,
    api_key_id UUID REFERENCES public.consumer_api_keys(id) ON DELETE SET NULL,
    instance_id TEXT,
    transport TEXT NOT NULL DEFAULT 'sse' CHECK (transport IN ('sse', 'streamable_http')),
    status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'closed', 'expired')),
    metadata JSONB NOT NULL DEFAULT '{}'::jsonb,
    last_heartbeat_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    expires_at TIMESTAMPTZ,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- 12. mcp_security_audit_log (D05 / CU12)
CREATE TABLE IF NOT EXISTS public.mcp_security_audit_log (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    rag_id TEXT REFERENCES public.rag_nodes(id) ON DELETE SET NULL,
    user_id UUID REFERENCES public.users(id) ON DELETE SET NULL,
    session_id TEXT REFERENCES public.mcp_sessions(id) ON DELETE SET NULL,
    event_type TEXT NOT NULL CHECK (event_type IN ('ssrf_blocked', 'cypher_write_blocked', 'rate_limit_exceeded', 'auth_failed', 'tool_timeout', 'other')),
    blocked_reason TEXT NOT NULL,
    target_url TEXT,
    ip_address TEXT,
    metadata JSONB NOT NULL DEFAULT '{}'::jsonb,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- 13. campaign_settlement_ledger (D03 / CU04, CU14)
CREATE TABLE IF NOT EXISTS public.campaign_settlement_ledger (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    campaign_id UUID NOT NULL REFERENCES public.campaigns(id) ON DELETE RESTRICT,
    idempotency_key TEXT NOT NULL,
    strategy_used TEXT NOT NULL DEFAULT 'delta_q_proportional_dust_refund',
    locked_pool_before NUMERIC NOT NULL,
    total_distributed NUMERIC NOT NULL DEFAULT 0,
    creator_refund NUMERIC NOT NULL DEFAULT 0,
    distributions_snapshot JSONB NOT NULL DEFAULT '[]'::jsonb,
    settled_by UUID REFERENCES public.users(id) ON DELETE SET NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    CONSTRAINT campaign_settlement_ledger_campaign_unique UNIQUE (campaign_id),
    CONSTRAINT campaign_settlement_ledger_idempotency_unique UNIQUE (idempotency_key),
    CONSTRAINT campaign_settlement_ledger_conservation_chk CHECK (
        total_distributed >= 0 AND creator_refund >= 0 AND (total_distributed + creator_refund) <= locked_pool_before
    )
);

-- 14. graph_pruning_commands (D03 / CU05)
CREATE TABLE IF NOT EXISTS public.graph_pruning_commands (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    rag_id TEXT NOT NULL REFERENCES public.rag_nodes(id) ON DELETE CASCADE,
    evaluation_result_id UUID REFERENCES public.rag_evaluation_results(id) ON DELETE SET NULL,
    strategy_name TEXT NOT NULL DEFAULT 'ragas_low_utility_v1',
    status TEXT NOT NULL DEFAULT 'suggested' CHECK (status IN ('suggested', 'executing', 'executed', 'undone', 'failed')),
    outbox_status TEXT NOT NULL DEFAULT 'pending' CHECK (outbox_status IN ('pending', 'queued', 'synced', 'failed')),
    idempotency_key TEXT UNIQUE,
    state_version INTEGER NOT NULL DEFAULT 1,
    target_nodes JSONB NOT NULL DEFAULT '[]'::jsonb,
    backup_snapshot JSONB NOT NULL DEFAULT '{}'::jsonb,
    executed_by UUID REFERENCES public.users(id) ON DELETE SET NULL,
    executed_at TIMESTAMPTZ,
    undone_by UUID REFERENCES public.users(id) ON DELETE SET NULL,
    undone_at TIMESTAMPTZ,
    undo_reason TEXT,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- 15. notifications (D01, D03 / CU04 — referenciada por CampaignService.js:195)
CREATE TABLE IF NOT EXISTS public.notifications (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id UUID NOT NULL REFERENCES public.users(id) ON DELETE CASCADE,
    type TEXT NOT NULL DEFAULT 'info',
    title TEXT NOT NULL,
    message TEXT NOT NULL DEFAULT '',
    metadata JSONB NOT NULL DEFAULT '{}'::jsonb,
    read_at TIMESTAMPTZ,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- ============================================================================
-- PARTE 2: RLS Y POLÍTICAS EXPLÍCITAS PARA LAS 15 TABLAS NUEVAS (§3.1 y §6)
-- ============================================================================

-- Habilitar RLS en todas las tablas nuevas
ALTER TABLE public.audit_logs ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.admin_roles ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.company_treasury_movements ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.financial_events_outbox ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.kpi_monthly_projections ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.rag_chunk_hashes ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.rag_sync_outbox ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.chat_sessions ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.chat_messages ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.api_key_usage_logs ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.mcp_sessions ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.mcp_security_audit_log ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.campaign_settlement_ledger ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.graph_pruning_commands ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.notifications ENABLE ROW LEVEL SECURITY;

-- Endurecer privilegios base en tablas exclusivamente internas/auditoría
REVOKE ALL ON TABLE public.audit_logs FROM PUBLIC, anon, authenticated;
GRANT INSERT, SELECT ON TABLE public.audit_logs TO service_role;

REVOKE ALL ON TABLE public.admin_roles FROM PUBLIC, anon, authenticated;
GRANT ALL ON TABLE public.admin_roles TO service_role;

REVOKE ALL ON TABLE public.company_treasury_movements FROM PUBLIC, anon, authenticated;
GRANT ALL ON TABLE public.company_treasury_movements TO service_role;

REVOKE ALL ON TABLE public.financial_events_outbox FROM PUBLIC, anon, authenticated;
GRANT ALL ON TABLE public.financial_events_outbox TO service_role;

REVOKE ALL ON TABLE public.kpi_monthly_projections FROM PUBLIC, anon, authenticated;
GRANT ALL ON TABLE public.kpi_monthly_projections TO service_role;

REVOKE ALL ON TABLE public.rag_sync_outbox FROM PUBLIC, anon, authenticated;
GRANT ALL ON TABLE public.rag_sync_outbox TO service_role;

REVOKE ALL ON TABLE public.mcp_sessions FROM PUBLIC, anon, authenticated;
GRANT ALL ON TABLE public.mcp_sessions TO service_role;

-- Políticas explícitas idempotentes
DO $$
BEGIN
    -- 1. audit_logs: service_role (INSERT, SELECT únicamente)
    IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE schemaname = 'public' AND tablename = 'audit_logs' AND policyname = 'audit_logs_service_select') THEN
        CREATE POLICY "audit_logs_service_select" ON public.audit_logs FOR SELECT TO service_role USING (true);
    END IF;
    IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE schemaname = 'public' AND tablename = 'audit_logs' AND policyname = 'audit_logs_service_insert') THEN
        CREATE POLICY "audit_logs_service_insert" ON public.audit_logs FOR INSERT TO service_role WITH CHECK (true);
    END IF;

    -- 2. admin_roles: service_role
    IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE schemaname = 'public' AND tablename = 'admin_roles' AND policyname = 'admin_roles_service_policy') THEN
        CREATE POLICY "admin_roles_service_policy" ON public.admin_roles FOR ALL TO service_role USING (true) WITH CHECK (true);
    END IF;

    -- 3. company_treasury_movements: service_role
    IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE schemaname = 'public' AND tablename = 'company_treasury_movements' AND policyname = 'company_treasury_movements_service_policy') THEN
        CREATE POLICY "company_treasury_movements_service_policy" ON public.company_treasury_movements FOR ALL TO service_role USING (true) WITH CHECK (true);
    END IF;

    -- 4. financial_events_outbox: service_role
    IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE schemaname = 'public' AND tablename = 'financial_events_outbox' AND policyname = 'financial_events_outbox_service_policy') THEN
        CREATE POLICY "financial_events_outbox_service_policy" ON public.financial_events_outbox FOR ALL TO service_role USING (true) WITH CHECK (true);
    END IF;

    -- 5. kpi_monthly_projections: service_role
    IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE schemaname = 'public' AND tablename = 'kpi_monthly_projections' AND policyname = 'kpi_monthly_projections_service_policy') THEN
        CREATE POLICY "kpi_monthly_projections_service_policy" ON public.kpi_monthly_projections FOR ALL TO service_role USING (true) WITH CHECK (true);
    END IF;

    -- 6. rag_chunk_hashes: service_role + SELECT owner
    IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE schemaname = 'public' AND tablename = 'rag_chunk_hashes' AND policyname = 'rag_chunk_hashes_service_policy') THEN
        CREATE POLICY "rag_chunk_hashes_service_policy" ON public.rag_chunk_hashes FOR ALL TO service_role USING (true) WITH CHECK (true);
    END IF;
    IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE schemaname = 'public' AND tablename = 'rag_chunk_hashes' AND policyname = 'owner_lee_rag_chunk_hashes') THEN
        CREATE POLICY "owner_lee_rag_chunk_hashes" ON public.rag_chunk_hashes FOR SELECT TO authenticated
            USING (EXISTS (SELECT 1 FROM public.rag_nodes rn WHERE rn.id = rag_chunk_hashes.rag_id AND rn.creator_id = auth.uid()));
    END IF;

    -- 7. rag_sync_outbox: service_role
    IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE schemaname = 'public' AND tablename = 'rag_sync_outbox' AND policyname = 'rag_sync_outbox_service_policy') THEN
        CREATE POLICY "rag_sync_outbox_service_policy" ON public.rag_sync_outbox FOR ALL TO service_role USING (true) WITH CHECK (true);
    END IF;

    -- 8. chat_sessions: user_id = auth.uid() + service_role
    IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE schemaname = 'public' AND tablename = 'chat_sessions' AND policyname = 'chat_sessions_service_policy') THEN
        CREATE POLICY "chat_sessions_service_policy" ON public.chat_sessions FOR ALL TO service_role USING (true) WITH CHECK (true);
    END IF;
    IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE schemaname = 'public' AND tablename = 'chat_sessions' AND policyname = 'owner_gestiona_chat_sessions') THEN
        CREATE POLICY "owner_gestiona_chat_sessions" ON public.chat_sessions FOR ALL TO authenticated
            USING (user_id = auth.uid()) WITH CHECK (user_id = auth.uid());
    END IF;

    -- 9. chat_messages: vía sesión owner + service_role
    IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE schemaname = 'public' AND tablename = 'chat_messages' AND policyname = 'chat_messages_service_policy') THEN
        CREATE POLICY "chat_messages_service_policy" ON public.chat_messages FOR ALL TO service_role USING (true) WITH CHECK (true);
    END IF;
    IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE schemaname = 'public' AND tablename = 'chat_messages' AND policyname = 'owner_lee_chat_messages') THEN
        CREATE POLICY "owner_lee_chat_messages" ON public.chat_messages FOR SELECT TO authenticated
            USING (EXISTS (SELECT 1 FROM public.chat_sessions cs WHERE cs.id = chat_messages.session_id AND cs.user_id = auth.uid()));
    END IF;

    -- 10. api_key_usage_logs: user_id = auth.uid() (SELECT) + service_role
    IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE schemaname = 'public' AND tablename = 'api_key_usage_logs' AND policyname = 'api_key_usage_logs_service_policy') THEN
        CREATE POLICY "api_key_usage_logs_service_policy" ON public.api_key_usage_logs FOR ALL TO service_role USING (true) WITH CHECK (true);
    END IF;
    IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE schemaname = 'public' AND tablename = 'api_key_usage_logs' AND policyname = 'owner_lee_api_key_usage_logs') THEN
        CREATE POLICY "owner_lee_api_key_usage_logs" ON public.api_key_usage_logs FOR SELECT TO authenticated
            USING (user_id = auth.uid());
    END IF;

    -- 11. mcp_sessions: service_role
    IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE schemaname = 'public' AND tablename = 'mcp_sessions' AND policyname = 'mcp_sessions_service_policy') THEN
        CREATE POLICY "mcp_sessions_service_policy" ON public.mcp_sessions FOR ALL TO service_role USING (true) WITH CHECK (true);
    END IF;

    -- 12. mcp_security_audit_log: service_role + SELECT owner
    IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE schemaname = 'public' AND tablename = 'mcp_security_audit_log' AND policyname = 'mcp_security_audit_log_service_policy') THEN
        CREATE POLICY "mcp_security_audit_log_service_policy" ON public.mcp_security_audit_log FOR ALL TO service_role USING (true) WITH CHECK (true);
    END IF;
    IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE schemaname = 'public' AND tablename = 'mcp_security_audit_log' AND policyname = 'owner_lee_mcp_security_audit_log') THEN
        CREATE POLICY "owner_lee_mcp_security_audit_log" ON public.mcp_security_audit_log FOR SELECT TO authenticated
            USING (EXISTS (SELECT 1 FROM public.rag_nodes rn WHERE rn.id = mcp_security_audit_log.rag_id AND rn.creator_id = auth.uid()));
    END IF;

    -- 13. campaign_settlement_ledger: service_role + SELECT owner
    IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE schemaname = 'public' AND tablename = 'campaign_settlement_ledger' AND policyname = 'campaign_settlement_ledger_service_policy') THEN
        CREATE POLICY "campaign_settlement_ledger_service_policy" ON public.campaign_settlement_ledger FOR ALL TO service_role USING (true) WITH CHECK (true);
    END IF;
    IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE schemaname = 'public' AND tablename = 'campaign_settlement_ledger' AND policyname = 'owner_lee_campaign_settlement_ledger') THEN
        CREATE POLICY "owner_lee_campaign_settlement_ledger" ON public.campaign_settlement_ledger FOR SELECT TO authenticated
            USING (EXISTS (SELECT 1 FROM public.campaigns c WHERE c.id = campaign_settlement_ledger.campaign_id AND c.creator_id = auth.uid()));
    END IF;

    -- 14. graph_pruning_commands: service_role + SELECT owner
    IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE schemaname = 'public' AND tablename = 'graph_pruning_commands' AND policyname = 'graph_pruning_commands_service_policy') THEN
        CREATE POLICY "graph_pruning_commands_service_policy" ON public.graph_pruning_commands FOR ALL TO service_role USING (true) WITH CHECK (true);
    END IF;
    IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE schemaname = 'public' AND tablename = 'graph_pruning_commands' AND policyname = 'owner_lee_graph_pruning_commands') THEN
        CREATE POLICY "owner_lee_graph_pruning_commands" ON public.graph_pruning_commands FOR SELECT TO authenticated
            USING (EXISTS (SELECT 1 FROM public.rag_nodes rn WHERE rn.id = graph_pruning_commands.rag_id AND rn.creator_id = auth.uid()));
    END IF;

    -- 15. notifications: user_id = auth.uid() + service_role
    IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE schemaname = 'public' AND tablename = 'notifications' AND policyname = 'notifications_service_policy') THEN
        CREATE POLICY "notifications_service_policy" ON public.notifications FOR ALL TO service_role USING (true) WITH CHECK (true);
    END IF;
    IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE schemaname = 'public' AND tablename = 'notifications' AND policyname = 'owner_gestiona_notifications') THEN
        CREATE POLICY "owner_gestiona_notifications" ON public.notifications FOR ALL TO authenticated
            USING (user_id = auth.uid()) WITH CHECK (user_id = auth.uid());
    END IF;
END $$;

-- ============================================================================
-- PARTE 3: TRIGGER APPEND-ONLY SOLO EN audit_logs (NO en transactions)
-- ============================================================================

CREATE OR REPLACE FUNCTION public.prevent_audit_log_mutation()
RETURNS TRIGGER
LANGUAGE plpgsql
SET search_path = public, pg_temp
AS $$
BEGIN
    RAISE EXCEPTION 'audit_logs is append-only: % operations are forbidden', TG_OP
        USING ERRCODE = '42501';
END;
$$;

DROP TRIGGER IF EXISTS trg_audit_logs_append_only ON public.audit_logs;
CREATE TRIGGER trg_audit_logs_append_only
    BEFORE UPDATE OR DELETE ON public.audit_logs
    FOR EACH ROW
    EXECUTE FUNCTION public.prevent_audit_log_mutation();

-- ============================================================================
-- PARTE 4: COLUMNAS ADITIVAS Y CHECK CONSTRAINTS (NOT VALID) EN TABLAS EXISTENTES (§3.2)
-- ============================================================================

-- 4.1 users
ALTER TABLE public.users
    ALTER COLUMN credits SET DEFAULT 0;

DO $$
BEGIN
    IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'users_credits_non_negative_chk' AND conrelid = 'public.users'::regclass) THEN
        ALTER TABLE public.users ADD CONSTRAINT users_credits_non_negative_chk CHECK (credits >= 0) NOT VALID;
    END IF;
END $$;

-- 4.2 paypal_payments
ALTER TABLE public.paypal_payments
    ADD COLUMN IF NOT EXISTS provider TEXT DEFAULT 'paypal',
    ADD COLUMN IF NOT EXISTS currency TEXT DEFAULT 'USD',
    ADD COLUMN IF NOT EXISTS amount_cents BIGINT,
    ADD COLUMN IF NOT EXISTS idempotency_key TEXT,
    ADD COLUMN IF NOT EXISTS version INTEGER NOT NULL DEFAULT 1,
    ADD COLUMN IF NOT EXISTS gateway_payload JSONB NOT NULL DEFAULT '{}'::jsonb;

-- Ampliar status check para incluir 'REFUNDED' (superconjunto estricto del check actual)
ALTER TABLE public.paypal_payments DROP CONSTRAINT IF EXISTS paypal_payments_status_valid_chk;
ALTER TABLE public.paypal_payments
    ADD CONSTRAINT paypal_payments_status_valid_chk
    CHECK (status IN ('CREATED', 'CAPTURING', 'CAPTURED', 'FAILED', 'REFUNDED')) NOT VALID;

-- 4.3 transactions (sin trigger append-only en Fase 1)
ALTER TABLE public.transactions
    ADD COLUMN IF NOT EXISTS idempotency_key TEXT,
    ADD COLUMN IF NOT EXISTS balance_after NUMERIC;

-- 4.4 rag_configs
ALTER TABLE public.rag_configs
    ADD COLUMN IF NOT EXISTS reference_model_id UUID REFERENCES public.rag_evaluation_models(id) ON DELETE SET NULL,
    ADD COLUMN IF NOT EXISTS mid_mapping JSONB NOT NULL DEFAULT '{}'::jsonb,
    ADD COLUMN IF NOT EXISTS embedding_dimension INTEGER,
    ADD COLUMN IF NOT EXISTS embedding_model_version TEXT,
    ADD COLUMN IF NOT EXISTS embedding_locked_at TIMESTAMPTZ,
    ADD COLUMN IF NOT EXISTS encryption_key_version SMALLINT NOT NULL DEFAULT 1,
    ADD COLUMN IF NOT EXISTS updated_at TIMESTAMPTZ NOT NULL DEFAULT now();

-- 4.5 data_sources
ALTER TABLE public.data_sources
    ADD COLUMN IF NOT EXISTS content_sha256 CHAR(64),
    ADD COLUMN IF NOT EXISTS chunk_count INTEGER NOT NULL DEFAULT 0,
    ADD COLUMN IF NOT EXISTS created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    ADD COLUMN IF NOT EXISTS updated_at TIMESTAMPTZ NOT NULL DEFAULT now();

-- Ampliar status check para incluir 'syncing' (usado por atomic_enqueue_ingestion_outbox)
ALTER TABLE public.data_sources DROP CONSTRAINT IF EXISTS data_sources_status_check;
ALTER TABLE public.data_sources
    ADD CONSTRAINT data_sources_status_check
    CHECK (status IN ('pending', 'ingesting', 'syncing', 'completed', 'failed')) NOT VALID;

-- 4.6 sql_source_configs
ALTER TABLE public.sql_source_configs
    ADD COLUMN IF NOT EXISTS last_ingested_vector_ids JSONB NOT NULL DEFAULT '[]'::jsonb;

-- 4.7 tools
ALTER TABLE public.tools
    ADD COLUMN IF NOT EXISTS headers_enc TEXT;

-- 4.8 consumer_api_keys
ALTER TABLE public.consumer_api_keys
    ADD COLUMN IF NOT EXISTS name TEXT,
    ADD COLUMN IF NOT EXISTS status TEXT NOT NULL DEFAULT 'active',
    ADD COLUMN IF NOT EXISTS scopes TEXT[] NOT NULL DEFAULT ARRAY['chat', 'openai', 'mcp']::text[],
    ADD COLUMN IF NOT EXISTS rate_limit_rpm INTEGER NOT NULL DEFAULT 60,
    ADD COLUMN IF NOT EXISTS last_used_at TIMESTAMPTZ,
    ADD COLUMN IF NOT EXISTS expires_at TIMESTAMPTZ,
    ADD COLUMN IF NOT EXISTS revoked_at TIMESTAMPTZ;

DO $$
BEGIN
    IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'consumer_api_keys_status_chk' AND conrelid = 'public.consumer_api_keys'::regclass) THEN
        ALTER TABLE public.consumer_api_keys
            ADD CONSTRAINT consumer_api_keys_status_chk
            CHECK (status IN ('active', 'revoked', 'expired')) NOT VALID;
    END IF;
END $$;

-- 4.9 campaigns
ALTER TABLE public.campaigns
    ADD COLUMN IF NOT EXISTS reference_model_id UUID REFERENCES public.rag_evaluation_models(id) ON DELETE SET NULL,
    ADD COLUMN IF NOT EXISTS final_evaluation_id UUID REFERENCES public.rag_evaluation_results(id) ON DELETE SET NULL,
    ADD COLUMN IF NOT EXISTS settlement_strategy TEXT NOT NULL DEFAULT 'delta_q_proportional_dust_refund',
    ADD COLUMN IF NOT EXISTS state_version INTEGER NOT NULL DEFAULT 1,
    ADD COLUMN IF NOT EXISTS settled_at TIMESTAMPTZ;

-- Ampliar status check para incluir 'evaluating', 'settling', 'cancelled' (superconjunto estricto)
ALTER TABLE public.campaigns DROP CONSTRAINT IF EXISTS campaigns_status_check;
ALTER TABLE public.campaigns
    ADD CONSTRAINT campaigns_status_check
    CHECK (status IN ('inactive', 'scheduled', 'active', 'evaluating', 'settling', 'ended', 'cancelled')) NOT VALID;

DO $$
BEGIN
    IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'campaigns_pool_bounds_chk' AND conrelid = 'public.campaigns'::regclass) THEN
        ALTER TABLE public.campaigns
            ADD CONSTRAINT campaigns_pool_bounds_chk
            CHECK (prize_pool >= 0 AND locked_pool >= 0 AND locked_pool <= prize_pool AND end_date > start_date) NOT VALID;
    END IF;
END $$;

-- 4.10 contributions
ALTER TABLE public.contributions
    ADD COLUMN IF NOT EXISTS evaluation_model_id UUID REFERENCES public.rag_evaluation_models(id) ON DELETE SET NULL,
    ADD COLUMN IF NOT EXISTS state_version INTEGER NOT NULL DEFAULT 1,
    ADD COLUMN IF NOT EXISTS content_hash TEXT,
    ADD COLUMN IF NOT EXISTS evaluated_at TIMESTAMPTZ,
    ADD COLUMN IF NOT EXISTS reward_points_awarded NUMERIC(12,4),
    ADD COLUMN IF NOT EXISTS reward_settled_at TIMESTAMPTZ,
    ADD COLUMN IF NOT EXISTS settlement_id UUID REFERENCES public.campaign_settlement_ledger(id) ON DELETE SET NULL;

ALTER TABLE public.contributions
    ALTER COLUMN status SET DEFAULT 'pending';

DO $$
BEGIN
    IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'contributions_status_chk' AND conrelid = 'public.contributions'::regclass) THEN
        ALTER TABLE public.contributions
            ADD CONSTRAINT contributions_status_chk
            CHECK (status IN ('pending', 'ingesting', 'approved', 'rejected')) NOT VALID;
    END IF;
END $$;

-- 4.11 rag_evaluation_results
ALTER TABLE public.rag_evaluation_results
    ADD COLUMN IF NOT EXISTS strategy_profile TEXT NOT NULL DEFAULT 'standard_ragas_v1',
    ADD COLUMN IF NOT EXISTS job_id UUID REFERENCES public.job_queue(id) ON DELETE SET NULL,
    ADD COLUMN IF NOT EXISTS campaign_id UUID REFERENCES public.campaigns(id) ON DELETE SET NULL;

-- 4.12 utility_ledger_entries
ALTER TABLE public.utility_ledger_entries
    ADD COLUMN IF NOT EXISTS state_version INTEGER NOT NULL DEFAULT 1;

DO $$
BEGIN
    IF NOT EXISTS (
        SELECT 1 FROM information_schema.columns
        WHERE table_schema = 'public' AND table_name = 'utility_ledger_entries' AND column_name = 'utility_score'
    ) THEN
        ALTER TABLE public.utility_ledger_entries
            ADD COLUMN utility_score NUMERIC(6,4) GENERATED ALWAYS AS (
                CASE
                    WHEN (pos_effective + neg_effective) > 0
                    THEN ROUND((pos_effective / (pos_effective + neg_effective))::numeric, 4)
                    ELSE 0.0000
                END
            ) STORED;
    END IF;
END $$;

-- 4.13 utility_decisions
ALTER TABLE public.utility_decisions
    ADD COLUMN IF NOT EXISTS ledger_entry_id UUID REFERENCES public.utility_ledger_entries(id) ON DELETE SET NULL,
    ADD COLUMN IF NOT EXISTS state_version INTEGER NOT NULL DEFAULT 1,
    ADD COLUMN IF NOT EXISTS idempotency_key TEXT,
    ADD COLUMN IF NOT EXISTS undone_at TIMESTAMPTZ,
    ADD COLUMN IF NOT EXISTS undone_by UUID REFERENCES public.users(id) ON DELETE SET NULL,
    ADD COLUMN IF NOT EXISTS undo_reason TEXT;

-- 4.14 pending_knowledge_items
ALTER TABLE public.pending_knowledge_items
    ADD COLUMN IF NOT EXISTS state_version INTEGER NOT NULL DEFAULT 1,
    ADD COLUMN IF NOT EXISTS validated_by UUID REFERENCES public.users(id) ON DELETE SET NULL,
    ADD COLUMN IF NOT EXISTS validated_at TIMESTAMPTZ,
    ADD COLUMN IF NOT EXISTS reward_paid_at TIMESTAMPTZ;

DO $$
BEGIN
    IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'pending_knowledge_items_anti_self_reward_chk' AND conrelid = 'public.pending_knowledge_items'::regclass) THEN
        ALTER TABLE public.pending_knowledge_items
            ADD CONSTRAINT pending_knowledge_items_anti_self_reward_chk
            CHECK (reward_paid_at IS NULL OR validated_by IS NULL OR validated_by <> user_id) NOT VALID;
    END IF;
END $$;

-- 4.15 mcp_usage_log (FK opcional a mcp_sessions según §2.1)
ALTER TABLE public.mcp_usage_log
    ADD COLUMN IF NOT EXISTS session_id TEXT REFERENCES public.mcp_sessions(id) ON DELETE SET NULL;

-- 4.16 company_treasury
ALTER TABLE public.company_treasury
    ADD COLUMN IF NOT EXISTS version INTEGER NOT NULL DEFAULT 1,
    ADD COLUMN IF NOT EXISTS updated_by UUID REFERENCES public.users(id) ON DELETE SET NULL;

-- 4.17 manual_expenses, company_assets, operational_costs
ALTER TABLE public.manual_expenses
    ADD COLUMN IF NOT EXISTS created_by UUID REFERENCES public.users(id) ON DELETE SET NULL,
    ADD COLUMN IF NOT EXISTS deleted_at TIMESTAMPTZ;

ALTER TABLE public.company_assets
    ADD COLUMN IF NOT EXISTS created_by UUID REFERENCES public.users(id) ON DELETE SET NULL,
    ADD COLUMN IF NOT EXISTS deleted_at TIMESTAMPTZ;

ALTER TABLE public.operational_costs
    ADD COLUMN IF NOT EXISTS created_by UUID REFERENCES public.users(id) ON DELETE SET NULL,
    ADD COLUMN IF NOT EXISTS deleted_at TIMESTAMPTZ;

DO $$
BEGIN
    IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'operational_costs_amount_cents_positive_chk' AND conrelid = 'public.operational_costs'::regclass) THEN
        ALTER TABLE public.operational_costs
            ADD CONSTRAINT operational_costs_amount_cents_positive_chk
            CHECK (amount_cents > 0) NOT VALID;
    END IF;
END $$;
