-- ============================================================================
-- Fase 1b — Expand (100% Aditivo): Extensión pg_trgm, Índices Críticos (§5.2)
--           y Limpieza de Índices Redundantes (§5.3)
-- Referencia: D_Entidad_Relacion_Refactorizado.md §5.2, §5.3 y §7
--
-- Guardas AS-IS de Fase 1 respetadas:
-- - NO se crea UNIQUE(observation_id, item_type, item_id, signal_key) en
--   utility_signals (reservado para Fase 2 tras pasar SignalRepository a
--   ON CONFLICT DO NOTHING).
-- - Verificado previamente en LIVE: 0 grupos duplicados en campaigns,
--   paypal_payments, transactions y utility_decisions.
-- - Se usa CREATE INDEX IF NOT EXISTS (compatible con ejecución batch de
--   Supabase Management API).
-- ============================================================================

-- 1. Habilitar extensión pg_trgm para búsquedas ILIKE '%query%' en users.username
CREATE EXTENSION IF NOT EXISTS pg_trgm;

-- 2. Índices críticos en tablas existentes (§5.2)

-- transactions
CREATE INDEX IF NOT EXISTS idx_transactions_type_created_at
    ON public.transactions (type, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_transactions_user_created_at
    ON public.transactions (user_id, created_at DESC);

CREATE UNIQUE INDEX IF NOT EXISTS idx_transactions_idempotency_key_unique
    ON public.transactions (idempotency_key)
    WHERE idempotency_key IS NOT NULL;

CREATE UNIQUE INDEX IF NOT EXISTS idx_transactions_unique_deposit_ref
    ON public.transactions (reference_id)
    WHERE type = 'deposit' AND reference_id IS NOT NULL;

CREATE UNIQUE INDEX IF NOT EXISTS idx_transactions_unique_campaign_lock_ref
    ON public.transactions (reference_id)
    WHERE type = 'campaign_lock' AND reference_id IS NOT NULL;

-- paypal_payments
CREATE UNIQUE INDEX IF NOT EXISTS idx_paypal_payments_capture_id_unique
    ON public.paypal_payments (capture_id)
    WHERE capture_id IS NOT NULL;

CREATE UNIQUE INDEX IF NOT EXISTS idx_paypal_payments_idempotency_key_unique
    ON public.paypal_payments (idempotency_key)
    WHERE idempotency_key IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_paypal_payments_capturing_updated
    ON public.paypal_payments (status, updated_at)
    WHERE status = 'CAPTURING';

-- escrow_holds
CREATE INDEX IF NOT EXISTS idx_escrow_holds_created_status
    ON public.escrow_holds (created_at DESC, status);

-- manual_expenses
CREATE INDEX IF NOT EXISTS idx_manual_expenses_category_date_active
    ON public.manual_expenses (category, expense_date DESC)
    WHERE deleted_at IS NULL;

-- data_sources
CREATE INDEX IF NOT EXISTS idx_data_sources_rag_status
    ON public.data_sources (rag_id, status);

CREATE INDEX IF NOT EXISTS idx_data_sources_rag_source_id
    ON public.data_sources (rag_id, source_id);

-- tools
CREATE INDEX IF NOT EXISTS idx_tools_rag_promoted
    ON public.tools (rag_id)
    WHERE status = 'PROMOTED';

-- rag_nodes
CREATE INDEX IF NOT EXISTS idx_rag_nodes_visibility_created
    ON public.rag_nodes (visibility, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_rag_nodes_tags_gin
    ON public.rag_nodes USING GIN (tags);

-- job_queue
CREATE INDEX IF NOT EXISTS idx_job_queue_processing_locked_until
    ON public.job_queue (locked_until)
    WHERE status = 'processing';

CREATE INDEX IF NOT EXISTS idx_job_queue_created_retry_order
    ON public.job_queue (next_retry_at, created_at)
    WHERE status = 'created';

-- consumer_api_keys
CREATE INDEX IF NOT EXISTS idx_consumer_api_keys_user_rag_active
    ON public.consumer_api_keys (user_id, rag_id)
    WHERE status = 'active';

-- mcp_usage_log
CREATE INDEX IF NOT EXISTS idx_mcp_usage_log_node_created
    ON public.mcp_usage_log (mcp_node_id, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_mcp_usage_log_caller_created
    ON public.mcp_usage_log (caller_user_id, created_at DESC);

-- campaigns
CREATE UNIQUE INDEX IF NOT EXISTS idx_campaigns_one_open_per_rag
    ON public.campaigns (rag_id)
    WHERE status IN ('scheduled', 'active', 'evaluating', 'settling');

CREATE INDEX IF NOT EXISTS idx_campaigns_status_end_date_open
    ON public.campaigns (status, end_date)
    WHERE status IN ('active', 'scheduled');

CREATE INDEX IF NOT EXISTS idx_campaigns_creator_created
    ON public.campaigns (creator_id, created_at DESC);

-- contributions
CREATE INDEX IF NOT EXISTS idx_contributions_user_campaign_pending
    ON public.contributions (user_id, campaign_id, created_at DESC)
    WHERE status = 'pending';

CREATE INDEX IF NOT EXISTS idx_contributions_campaign_approved
    ON public.contributions (campaign_id, status, created_at)
    WHERE status = 'approved';

CREATE INDEX IF NOT EXISTS idx_contributions_rag_created
    ON public.contributions (rag_id, created_at DESC);

-- rag_evaluation_results
CREATE INDEX IF NOT EXISTS idx_rag_eval_results_resource_evaluated
    ON public.rag_evaluation_results (resource_id, resource_type, evaluated_at DESC);

-- observation_records
CREATE INDEX IF NOT EXISTS idx_observation_records_rag_user_created
    ON public.observation_records (rag_id, user_id, created_at DESC)
    WHERE user_id IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_observation_records_rag_pending_created
    ON public.observation_records (rag_id, created_at ASC)
    WHERE status = 'pending';

-- utility_signals (GUARDA AS-IS: SIN índice UNIQUE aún; solo índices de lectura/retención)
CREATE INDEX IF NOT EXISTS idx_utility_signals_rag_key_created
    ON public.utility_signals (rag_id, signal_key, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_utility_signals_created_at
    ON public.utility_signals (created_at);

-- utility_ledger_entries
CREATE INDEX IF NOT EXISTS idx_utility_ledger_untested_queue
    ON public.utility_ledger_entries (rag_id, updated_at ASC)
    WHERE ux_state = 'untested' AND benchmark_state = 'untested';

-- utility_decisions
CREATE UNIQUE INDEX IF NOT EXISTS idx_utility_decisions_idempotency_unique
    ON public.utility_decisions (idempotency_key)
    WHERE idempotency_key IS NOT NULL;

-- pending_knowledge_items
CREATE INDEX IF NOT EXISTS idx_pending_knowledge_unpaid_confirmed
    ON public.pending_knowledge_items (rag_id)
    WHERE status = 'confirmed' AND user_id IS NOT NULL AND reward_paid_at IS NULL;

-- Comunidad (discussions, discussion_comments, rag_scripts)
CREATE INDEX IF NOT EXISTS idx_discussions_rag_created
    ON public.discussions (rag_id, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_discussion_comments_discussion_created
    ON public.discussion_comments (discussion_id, created_at);

CREATE INDEX IF NOT EXISTS idx_rag_scripts_rag_id
    ON public.rag_scripts (rag_id);

-- users (trigram para ILIKE '%query%' — AUDITORIA-COMPLETA.md D5)
CREATE INDEX IF NOT EXISTS idx_users_username_trgm
    ON public.users USING GIN (username gin_trgm_ops);

-- 3. Índices operativos en las 15 tablas nuevas
CREATE INDEX IF NOT EXISTS idx_audit_logs_user_created
    ON public.audit_logs (user_id, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_audit_logs_action_created
    ON public.audit_logs (action, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_treasury_movements_created
    ON public.company_treasury_movements (treasury_id, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_financial_outbox_poll
    ON public.financial_events_outbox (status, next_retry_at, created_at)
    WHERE status IN ('pending', 'failed');

CREATE INDEX IF NOT EXISTS idx_kpi_monthly_period_key
    ON public.kpi_monthly_projections (period_month DESC, metric_key);

CREATE INDEX IF NOT EXISTS idx_rag_chunk_hashes_source
    ON public.rag_chunk_hashes (data_source_id);

CREATE INDEX IF NOT EXISTS idx_rag_sync_outbox_poll
    ON public.rag_sync_outbox (status, next_retry_at, created_at)
    WHERE status IN ('pending', 'failed');

CREATE INDEX IF NOT EXISTS idx_rag_sync_outbox_rag
    ON public.rag_sync_outbox (rag_id, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_chat_sessions_user_updated
    ON public.chat_sessions (user_id, updated_at DESC);

CREATE INDEX IF NOT EXISTS idx_chat_sessions_rag_updated
    ON public.chat_sessions (rag_id, updated_at DESC);

CREATE INDEX IF NOT EXISTS idx_chat_messages_session_created
    ON public.chat_messages (session_id, created_at ASC);

CREATE INDEX IF NOT EXISTS idx_api_key_usage_logs_key_created
    ON public.api_key_usage_logs (api_key_id, created_at DESC);

CREATE UNIQUE INDEX IF NOT EXISTS idx_api_key_usage_logs_escrow_unique
    ON public.api_key_usage_logs (escrow_hold_id)
    WHERE escrow_hold_id IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_mcp_sessions_rag_status
    ON public.mcp_sessions (rag_id, status);

CREATE INDEX IF NOT EXISTS idx_mcp_security_audit_rag_created
    ON public.mcp_security_audit_log (rag_id, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_graph_pruning_commands_rag_status
    ON public.graph_pruning_commands (rag_id, status);

CREATE INDEX IF NOT EXISTS idx_notifications_user_unread
    ON public.notifications (user_id, created_at DESC)
    WHERE read_at IS NULL;

-- 4. Eliminación de índices redundantes verificados (§5.3)
DROP INDEX IF EXISTS public.idx_consumer_api_keys_api_key_hash;
DROP INDEX IF EXISTS public.idx_rag_stars_rag_user;
DROP INDEX IF EXISTS public.idx_rag_stars_rag_id;
DROP INDEX IF EXISTS public.idx_job_queue_status;
