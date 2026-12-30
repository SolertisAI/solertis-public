-- ============================================================================
-- Solertis — Sanitized Public Schema Baseline (PostgreSQL 17.6 / Supabase)
-- ============================================================================
-- Scope: EXCLUSIVELY the `public` schema (DDL only, zero data rows, zero
-- internal `auth`/`storage` schemas, zero project refs or credentials).
-- Objects: 60 base tables, 2 materialized views, 60 functions,
--          3 triggers, 127 explicit indexes, 49 RLS policies.
-- Generated: 2026-12-30 (Sprint 4.3 — D19/D20)
-- ============================================================================

-- Required extensions (managed by Supabase in `extensions` / `vault` schemas)
CREATE EXTENSION IF NOT EXISTS pg_trgm WITH SCHEMA public;
CREATE EXTENSION IF NOT EXISTS pgcrypto WITH SCHEMA extensions;
CREATE EXTENSION IF NOT EXISTS "uuid-ossp" WITH SCHEMA extensions;

-- ============================================================================
-- 1. TABLES (with PK, UNIQUE and CHECK constraints)
-- ============================================================================

CREATE TABLE IF NOT EXISTS public.admin_roles (
    user_id uuid NOT NULL,
    role text NOT NULL,
    mfa_required boolean DEFAULT true NOT NULL,
    is_active boolean DEFAULT true NOT NULL,
    granted_by uuid,
    revoked_at timestamp with time zone,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT admin_roles_pkey PRIMARY KEY (user_id),
    CONSTRAINT admin_roles_role_check CHECK (role = ANY (ARRAY['SUPER_ADMIN'::text, 'FINANCE'::text, 'AUDITOR'::text]))
);

CREATE TABLE IF NOT EXISTS public.api_key_usage_logs (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    api_key_id uuid NOT NULL,
    user_id uuid NOT NULL,
    rag_id text NOT NULL,
    escrow_hold_id uuid,
    endpoint text DEFAULT '/v1/chat/completions'::text NOT NULL,
    model text,
    status_code integer,
    aborted boolean DEFAULT false NOT NULL,
    latency_ms integer,
    prompt_tokens integer DEFAULT 0 NOT NULL,
    completion_tokens integer DEFAULT 0 NOT NULL,
    total_tokens integer DEFAULT 0 NOT NULL,
    cost_cents integer DEFAULT 0 NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT api_key_usage_logs_pkey PRIMARY KEY (id)
);

CREATE TABLE IF NOT EXISTS public.audit_logs (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    user_id uuid,
    actor_role text,
    action text NOT NULL,
    resource_id text,
    ip_address text,
    metadata jsonb DEFAULT '{}'::jsonb NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT audit_logs_pkey PRIMARY KEY (id)
);

CREATE TABLE IF NOT EXISTS public.campaign_settlement_ledger (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    campaign_id uuid NOT NULL,
    idempotency_key text NOT NULL,
    strategy_used text DEFAULT 'delta_q_proportional_dust_refund'::text NOT NULL,
    locked_pool_before numeric NOT NULL,
    total_distributed numeric DEFAULT 0 NOT NULL,
    creator_refund numeric DEFAULT 0 NOT NULL,
    distributions_snapshot jsonb DEFAULT '[]'::jsonb NOT NULL,
    settled_by uuid,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT campaign_settlement_ledger_pkey PRIMARY KEY (id),
    CONSTRAINT campaign_settlement_ledger_campaign_unique UNIQUE (campaign_id),
    CONSTRAINT campaign_settlement_ledger_idempotency_unique UNIQUE (idempotency_key),
    CONSTRAINT campaign_settlement_ledger_conservation_chk CHECK (total_distributed >= 0::numeric AND creator_refund >= 0::numeric AND (total_distributed + creator_refund) <= locked_pool_before)
);

CREATE TABLE IF NOT EXISTS public.campaigns (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    rag_id text NOT NULL,
    creator_id uuid NOT NULL,
    start_date timestamp with time zone NOT NULL,
    end_date timestamp with time zone NOT NULL,
    prize_pool numeric NOT NULL,
    locked_pool numeric NOT NULL,
    status text DEFAULT 'inactive'::text NOT NULL,
    created_at timestamp with time zone DEFAULT now(),
    updated_at timestamp with time zone DEFAULT now(),
    reference_model_id uuid,
    final_evaluation_id uuid,
    settlement_strategy text DEFAULT 'delta_q_proportional_dust_refund'::text NOT NULL,
    state_version integer DEFAULT 1 NOT NULL,
    settled_at timestamp with time zone,
    reeval_retry_count integer DEFAULT 0 NOT NULL,
    CONSTRAINT campaigns_pkey PRIMARY KEY (id),
    CONSTRAINT campaigns_locked_pool_check CHECK (locked_pool >= 0::numeric),
    CONSTRAINT campaigns_pool_bounds_chk CHECK (prize_pool >= 0::numeric AND locked_pool >= 0::numeric AND locked_pool <= prize_pool AND end_date > start_date) NOT VALID,
    CONSTRAINT campaigns_prize_pool_check CHECK (prize_pool >= 0::numeric),
    CONSTRAINT campaigns_status_check CHECK (status = ANY (ARRAY['inactive'::text, 'scheduled'::text, 'active'::text, 'evaluating'::text, 'settling'::text, 'ended'::text, 'cancelled'::text])) NOT VALID,
    CONSTRAINT valid_dates CHECK (start_date < end_date)
);

CREATE TABLE IF NOT EXISTS public.chat_messages (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    session_id uuid NOT NULL,
    escrow_hold_id uuid,
    role text NOT NULL,
    content text DEFAULT ''::text NOT NULL,
    tool_calls jsonb,
    retrieved_context jsonb,
    react_iterations smallint DEFAULT 0 NOT NULL,
    prompt_tokens integer,
    completion_tokens integer,
    total_tokens integer,
    cost_cents integer,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT chat_messages_pkey PRIMARY KEY (id),
    CONSTRAINT chat_messages_role_check CHECK (role = ANY (ARRAY['system'::text, 'user'::text, 'assistant'::text, 'tool'::text]))
);

CREATE TABLE IF NOT EXISTS public.chat_sessions (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    rag_id text NOT NULL,
    user_id uuid,
    entry_point text DEFAULT 'web'::text NOT NULL,
    status text DEFAULT 'active'::text NOT NULL,
    title text,
    metadata jsonb DEFAULT '{}'::jsonb NOT NULL,
    expires_at timestamp with time zone,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT chat_sessions_pkey PRIMARY KEY (id),
    CONSTRAINT chat_sessions_entry_point_check CHECK (entry_point = ANY (ARRAY['web'::text, 'openai_v1'::text, 'mcp'::text, 'api'::text])),
    CONSTRAINT chat_sessions_status_check CHECK (status = ANY (ARRAY['active'::text, 'closed'::text, 'expired'::text]))
);

CREATE TABLE IF NOT EXISTS public.community_rag_waitlist (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    user_id uuid,
    email text NOT NULL,
    desired_rag_name text,
    use_case text,
    estimated_mb numeric(10,2),
    status text DEFAULT 'waiting'::text NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT community_rag_waitlist_pkey PRIMARY KEY (id),
    CONSTRAINT uq_community_rag_waitlist_email UNIQUE (email),
    CONSTRAINT community_rag_waitlist_status_check CHECK (status = ANY (ARRAY['waiting'::text, 'invited'::text, 'converted'::text, 'cancelled'::text]))
);

CREATE TABLE IF NOT EXISTS public.company_assets (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    name character varying(150) NOT NULL,
    initial_cost_cents bigint NOT NULL,
    annual_depreciation_rate_pct numeric(5,2) NOT NULL,
    purchase_date date NOT NULL,
    description text,
    created_at timestamp with time zone DEFAULT now(),
    created_by uuid,
    deleted_at timestamp with time zone,
    CONSTRAINT company_assets_pkey PRIMARY KEY (id),
    CONSTRAINT company_assets_annual_depreciation_rate_pct_check CHECK (annual_depreciation_rate_pct >= 0::numeric AND annual_depreciation_rate_pct <= 100::numeric),
    CONSTRAINT company_assets_initial_cost_cents_check CHECK (initial_cost_cents > 0)
);

CREATE TABLE IF NOT EXISTS public.company_treasury (
    id integer DEFAULT 1 NOT NULL,
    cash_balance_cents bigint DEFAULT 0 NOT NULL,
    updated_at timestamp with time zone DEFAULT now(),
    version integer DEFAULT 1 NOT NULL,
    updated_by uuid,
    CONSTRAINT company_treasury_pkey PRIMARY KEY (id),
    CONSTRAINT single_row CHECK (id = 1)
);

CREATE TABLE IF NOT EXISTS public.company_treasury_movements (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    treasury_id integer DEFAULT 1 NOT NULL,
    actor_id uuid,
    previous_balance_cents bigint NOT NULL,
    new_balance_cents bigint NOT NULL,
    delta_cents bigint NOT NULL,
    reason text NOT NULL,
    metadata jsonb DEFAULT '{}'::jsonb NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT company_treasury_movements_pkey PRIMARY KEY (id)
);

CREATE TABLE IF NOT EXISTS public.consumer_api_keys (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    user_id uuid,
    rag_id text,
    created_at timestamp with time zone DEFAULT timezone('utc'::text, now()) NOT NULL,
    provider_name character varying(50) DEFAULT 'openai'::character varying NOT NULL,
    provider_api_key_encrypted text DEFAULT ''::text NOT NULL,
    api_key_hash text,
    api_key_prefix text,
    name text,
    status text DEFAULT 'active'::text NOT NULL,
    scopes text[] DEFAULT ARRAY['chat'::text, 'openai'::text, 'mcp'::text] NOT NULL,
    rate_limit_rpm integer DEFAULT 60 NOT NULL,
    last_used_at timestamp with time zone,
    expires_at timestamp with time zone,
    revoked_at timestamp with time zone,
    CONSTRAINT consumer_api_keys_pkey PRIMARY KEY (id),
    CONSTRAINT check_consumer_api_keys_provider_name CHECK (provider_name::text = ANY (ARRAY['openai'::character varying, 'anthropic'::character varying, 'deepseek'::character varying, 'google'::character varying, 'custom'::character varying, 'mcp'::character varying, 'agnostic'::character varying]::text[])),
    CONSTRAINT consumer_api_keys_status_chk CHECK (status = ANY (ARRAY['active'::text, 'revoked'::text, 'expired'::text])) NOT VALID
);

CREATE TABLE IF NOT EXISTS public.contribution_questions (
    id text NOT NULL,
    task_id text,
    label text,
    text text,
    placeholder text,
    CONSTRAINT contribution_questions_pkey PRIMARY KEY (id)
);

CREATE TABLE IF NOT EXISTS public.contribution_tasks (
    id text NOT NULL,
    category text,
    title text,
    description text,
    rag_id text,
    CONSTRAINT contribution_tasks_pkey PRIMARY KEY (id)
);

CREATE TABLE IF NOT EXISTS public.contributions (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    rag_id text,
    user_id uuid,
    task_id text,
    correction jsonb,
    status text DEFAULT 'pending'::text,
    created_at timestamp without time zone DEFAULT now(),
    campaign_id uuid,
    delta_q numeric DEFAULT 0.0,
    evaluation_model_id uuid,
    state_version integer DEFAULT 1 NOT NULL,
    content_hash text,
    evaluated_at timestamp with time zone,
    reward_points_awarded numeric(12,4),
    reward_settled_at timestamp with time zone,
    settlement_id uuid,
    CONSTRAINT contributions_pkey PRIMARY KEY (id),
    CONSTRAINT contributions_status_chk CHECK (status = ANY (ARRAY['pending'::text, 'ingesting'::text, 'approved'::text, 'rejected'::text])) NOT VALID
);

CREATE TABLE IF NOT EXISTS public.data_sources (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    rag_id text,
    "type" text,
    source_id text,
    name text,
    description text,
    concepts text,
    credibility numeric,
    url text,
    refresh_rate text,
    jinja_template text,
    status text DEFAULT 'pending'::text,
    error text,
    content_sha256 character(64),
    chunk_count integer DEFAULT 0 NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    bytes_synced bigint DEFAULT 0 NOT NULL,
    nodes_synced integer DEFAULT 0 NOT NULL,
    CONSTRAINT data_sources_pkey PRIMARY KEY (id),
    CONSTRAINT data_sources_status_check CHECK (status = ANY (ARRAY['pending'::text, 'uploading'::text, 'ingesting'::text, 'syncing'::text, 'completed'::text, 'failed'::text])) NOT VALID
);

CREATE TABLE IF NOT EXISTS public.discussion_comments (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    discussion_id uuid,
    user_id uuid,
    content text NOT NULL,
    created_at timestamp with time zone DEFAULT timezone('utc'::text, now()) NOT NULL,
    CONSTRAINT discussion_comments_pkey PRIMARY KEY (id)
);

CREATE TABLE IF NOT EXISTS public.discussion_votes (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    discussion_id uuid,
    user_id uuid,
    created_at timestamp with time zone DEFAULT timezone('utc'::text, now()) NOT NULL,
    CONSTRAINT discussion_votes_pkey PRIMARY KEY (id),
    CONSTRAINT discussion_votes_user_id_discussion_id_key UNIQUE (user_id, discussion_id)
);

CREATE TABLE IF NOT EXISTS public.discussions (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    rag_id text,
    user_id uuid,
    title text NOT NULL,
    description text,
    status text DEFAULT 'active'::text,
    tags text[],
    votes integer DEFAULT 0,
    replies_count integer DEFAULT 0,
    created_at timestamp with time zone DEFAULT timezone('utc'::text, now()) NOT NULL,
    updated_at timestamp with time zone DEFAULT timezone('utc'::text, now()) NOT NULL,
    CONSTRAINT discussions_pkey PRIMARY KEY (id)
);

CREATE TABLE IF NOT EXISTS public.docs_feedback (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    page_path text NOT NULL,
    user_id uuid,
    rating boolean NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT docs_feedback_pkey PRIMARY KEY (id)
);

CREATE TABLE IF NOT EXISTS public.encryption_key_registry (
    key_version text NOT NULL,
    version_num smallint NOT NULL,
    vault_secret_id uuid NOT NULL,
    status text NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    rotated_at timestamp with time zone,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT encryption_key_registry_pkey PRIMARY KEY (key_version),
    CONSTRAINT encryption_key_registry_version_num_key UNIQUE (version_num),
    CONSTRAINT encryption_key_registry_key_version_check CHECK (key_version ~ '^v[0-9]+$'::text),
    CONSTRAINT encryption_key_registry_status_check CHECK (status = ANY (ARRAY['active'::text, 'decrypt_only'::text, 'retired'::text])),
    CONSTRAINT encryption_key_registry_version_num_check CHECK (version_num >= 1)
);

CREATE TABLE IF NOT EXISTS public.escrow_holds (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    user_id uuid,
    amount numeric DEFAULT 0 NOT NULL,
    status text DEFAULT 'held'::text NOT NULL,
    expires_at timestamp with time zone NOT NULL,
    settled_at timestamp with time zone,
    real_cost numeric,
    description text,
    created_at timestamp with time zone DEFAULT now(),
    amount_cents integer DEFAULT 0,
    idempotency_key text,
    response_payload jsonb,
    CONSTRAINT escrow_holds_pkey PRIMARY KEY (id),
    CONSTRAINT escrow_holds_status_check CHECK (status = ANY (ARRAY['held'::text, 'settled'::text, 'expired_refunded'::text]))
);

CREATE TABLE IF NOT EXISTS public.financial_events_outbox (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    event_type text NOT NULL,
    aggregate_type text NOT NULL,
    aggregate_id text NOT NULL,
    payload jsonb DEFAULT '{}'::jsonb NOT NULL,
    idempotency_key text,
    status text DEFAULT 'pending'::text NOT NULL,
    attempts integer DEFAULT 0 NOT NULL,
    max_attempts integer DEFAULT 5 NOT NULL,
    locked_until timestamp with time zone,
    next_retry_at timestamp with time zone,
    last_error text,
    processed_at timestamp with time zone,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT financial_events_outbox_pkey PRIMARY KEY (id),
    CONSTRAINT financial_events_outbox_idempotency_key_key UNIQUE (idempotency_key),
    CONSTRAINT financial_events_outbox_status_check CHECK (status = ANY (ARRAY['pending'::text, 'processing'::text, 'completed'::text, 'failed'::text, 'dead_letter'::text]))
);

CREATE TABLE IF NOT EXISTS public.fork_likes (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    fork_id text NOT NULL,
    user_id uuid NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT fork_likes_pkey PRIMARY KEY (id),
    CONSTRAINT fork_likes_fork_user_unique UNIQUE (fork_id, user_id)
);

CREATE TABLE IF NOT EXISTS public.graph_pruning_commands (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    rag_id text NOT NULL,
    evaluation_result_id uuid,
    strategy_name text DEFAULT 'ragas_low_utility_v1'::text NOT NULL,
    status text DEFAULT 'suggested'::text NOT NULL,
    outbox_status text DEFAULT 'pending'::text NOT NULL,
    idempotency_key text,
    state_version integer DEFAULT 1 NOT NULL,
    target_nodes jsonb DEFAULT '[]'::jsonb NOT NULL,
    backup_snapshot jsonb DEFAULT '{}'::jsonb NOT NULL,
    executed_by uuid,
    executed_at timestamp with time zone,
    undone_by uuid,
    undone_at timestamp with time zone,
    undo_reason text,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT graph_pruning_commands_pkey PRIMARY KEY (id),
    CONSTRAINT graph_pruning_commands_idempotency_key_key UNIQUE (idempotency_key),
    CONSTRAINT graph_pruning_commands_outbox_status_check CHECK (outbox_status = ANY (ARRAY['pending'::text, 'queued'::text, 'synced'::text, 'failed'::text])),
    CONSTRAINT graph_pruning_commands_status_check CHECK (status = ANY (ARRAY['suggested'::text, 'executing'::text, 'executed'::text, 'undone'::text, 'failed'::text]))
);

CREATE TABLE IF NOT EXISTS public.job_queue (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    "type" text NOT NULL,
    payload jsonb DEFAULT '{}'::jsonb NOT NULL,
    status text DEFAULT 'created'::text NOT NULL,
    progress real DEFAULT 0,
    output jsonb,
    error text,
    created_at timestamp with time zone DEFAULT now(),
    started_at timestamp with time zone,
    completed_at timestamp with time zone,
    rag_id text,
    locked_by text,
    locked_until timestamp with time zone,
    retry_count integer DEFAULT 0 NOT NULL,
    next_retry_at timestamp with time zone,
    CONSTRAINT job_queue_pkey PRIMARY KEY (id),
    CONSTRAINT job_queue_status_check CHECK (status = ANY (ARRAY['created'::text, 'processing'::text, 'completed'::text, 'failed'::text, 'cancelled'::text]))
);

CREATE TABLE IF NOT EXISTS public.kpi_monthly_projections (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    period_month date NOT NULL,
    metric_key text NOT NULL,
    dimension text DEFAULT 'global'::text NOT NULL,
    gmv_cents bigint DEFAULT 0 NOT NULL,
    platform_fee_cents bigint DEFAULT 0 NOT NULL,
    creator_earnings_cents bigint DEFAULT 0 NOT NULL,
    operational_cost_cents bigint DEFAULT 0 NOT NULL,
    event_count bigint DEFAULT 0 NOT NULL,
    metadata jsonb DEFAULT '{}'::jsonb NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT kpi_monthly_projections_pkey PRIMARY KEY (id),
    CONSTRAINT kpi_monthly_projections_period_key_dim_unique UNIQUE (period_month, metric_key, dimension)
);

CREATE TABLE IF NOT EXISTS public.manual_expenses (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    amount_cents bigint NOT NULL,
    category character varying(50) NOT NULL,
    provider character varying(100),
    description text,
    expense_date date DEFAULT CURRENT_DATE NOT NULL,
    created_at timestamp with time zone DEFAULT now(),
    created_by uuid,
    deleted_at timestamp with time zone,
    CONSTRAINT manual_expenses_pkey PRIMARY KEY (id),
    CONSTRAINT manual_expenses_amount_cents_check CHECK (amount_cents > 0),
    CONSTRAINT manual_expenses_category_check CHECK (category::text = ANY (ARRAY['hosting'::character varying, 'hardware'::character varying, 'software'::character varying, 'marketing'::character varying, 'salaries'::character varying, 'ai_cogs'::character varying, 'other'::character varying]::text[]))
);

CREATE TABLE IF NOT EXISTS public.mcp_nodes (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    title text NOT NULL,
    description text NOT NULL,
    tags text[] DEFAULT '{}'::text[],
    tool_name text NOT NULL,
    tool_description text NOT NULL,
    input_schema jsonb NOT NULL,
    output_schema jsonb,
    runtime text NOT NULL,
    source_code text,
    endpoint_url text,
    timeout_ms integer DEFAULT 30000 NOT NULL,
    price_per_call_cents integer DEFAULT 0 NOT NULL,
    revenue_generated_cents integer DEFAULT 0,
    creator_id uuid NOT NULL,
    creator_username text NOT NULL,
    visibility text DEFAULT 'private'::text NOT NULL,
    is_verified boolean DEFAULT false,
    is_active boolean DEFAULT true,
    total_calls integer DEFAULT 0,
    unique_users integer DEFAULT 0,
    avg_response_ms integer DEFAULT 0,
    created_at timestamp with time zone DEFAULT now(),
    updated_at timestamp with time zone DEFAULT now(),
    CONSTRAINT mcp_nodes_pkey PRIMARY KEY (id),
    CONSTRAINT mcp_nodes_tool_name_key UNIQUE (tool_name),
    CONSTRAINT mcp_nodes_check CHECK (runtime = 'sandbox-node'::text AND timeout_ms <= 30000 OR runtime = 'external-http'::text AND timeout_ms <= 300000),
    CONSTRAINT mcp_nodes_price_per_call_cents_check CHECK (price_per_call_cents >= 0),
    CONSTRAINT mcp_nodes_runtime_check CHECK (runtime = ANY (ARRAY['sandbox-node'::text, 'external-http'::text])),
    CONSTRAINT mcp_nodes_visibility_check CHECK (visibility = ANY (ARRAY['public'::text, 'private'::text]))
);

CREATE TABLE IF NOT EXISTS public.mcp_security_audit_log (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    rag_id text,
    user_id uuid,
    session_id text,
    event_type text NOT NULL,
    blocked_reason text NOT NULL,
    target_url text,
    ip_address text,
    metadata jsonb DEFAULT '{}'::jsonb NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT mcp_security_audit_log_pkey PRIMARY KEY (id),
    CONSTRAINT mcp_security_audit_log_event_type_check CHECK (event_type = ANY (ARRAY['ssrf_blocked'::text, 'cypher_write_blocked'::text, 'rate_limit_exceeded'::text, 'auth_failed'::text, 'tool_timeout'::text, 'other'::text]))
);

CREATE TABLE IF NOT EXISTS public.mcp_sessions (
    id text NOT NULL,
    rag_id text,
    user_id uuid,
    api_key_id uuid,
    instance_id text,
    transport text DEFAULT 'sse'::text NOT NULL,
    status text DEFAULT 'active'::text NOT NULL,
    metadata jsonb DEFAULT '{}'::jsonb NOT NULL,
    last_heartbeat_at timestamp with time zone DEFAULT now() NOT NULL,
    expires_at timestamp with time zone,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT mcp_sessions_pkey PRIMARY KEY (id),
    CONSTRAINT mcp_sessions_status_check CHECK (status = ANY (ARRAY['active'::text, 'closed'::text, 'expired'::text])),
    CONSTRAINT mcp_sessions_transport_check CHECK (transport = ANY (ARRAY['sse'::text, 'streamable_http'::text]))
);

CREATE TABLE IF NOT EXISTS public.mcp_usage_log (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    mcp_node_id uuid NOT NULL,
    caller_rag_id text,
    caller_user_id uuid NOT NULL,
    input_json jsonb,
    output_json jsonb,
    status text NOT NULL,
    error_message text,
    duration_ms integer,
    charge_cents integer DEFAULT 0 NOT NULL,
    platform_fee_cents integer DEFAULT 0 NOT NULL,
    creator_earnings_cents integer DEFAULT 0 NOT NULL,
    created_at timestamp with time zone DEFAULT now(),
    session_id text,
    expires_at timestamp with time zone,
    CONSTRAINT mcp_usage_log_pkey PRIMARY KEY (id),
    CONSTRAINT mcp_usage_log_status_check CHECK (status = ANY (ARRAY['pending'::text, 'success'::text, 'error'::text, 'timeout'::text, 'rejected'::text, 'refunded'::text]))
);

CREATE TABLE IF NOT EXISTS public.mcp_votes (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    user_id uuid NOT NULL,
    mcp_node_id uuid NOT NULL,
    verdict text NOT NULL,
    confidence numeric(5,4) DEFAULT 0.0 NOT NULL,
    windows jsonb DEFAULT '{}'::jsonb NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT mcp_votes_pkey PRIMARY KEY (id),
    CONSTRAINT mcp_votes_user_id_mcp_node_id_key UNIQUE (user_id, mcp_node_id),
    CONSTRAINT mcp_votes_verdict_check CHECK (verdict = ANY (ARRAY['like'::text, 'dislike'::text]))
);

CREATE TABLE IF NOT EXISTS public.notifications (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    user_id uuid NOT NULL,
    "type" text DEFAULT 'info'::text NOT NULL,
    title text NOT NULL,
    message text DEFAULT ''::text NOT NULL,
    metadata jsonb DEFAULT '{}'::jsonb NOT NULL,
    read_at timestamp with time zone,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT notifications_pkey PRIMARY KEY (id)
);

CREATE TABLE IF NOT EXISTS public.observation_records (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    session_id text NOT NULL,
    rag_id text NOT NULL,
    entry_point text NOT NULL,
    user_id uuid,
    status text DEFAULT 'pending'::text NOT NULL,
    payload jsonb,
    verdicts jsonb,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT observation_records_pkey PRIMARY KEY (id),
    CONSTRAINT observation_records_entry_point_check CHECK (entry_point = ANY (ARRAY['chat_web'::text, 'openai_compat'::text, 'mcp_native'::text])),
    CONSTRAINT observation_records_status_check CHECK (status = ANY (ARRAY['pending'::text, 'processed'::text, 'discarded'::text]))
);

CREATE TABLE IF NOT EXISTS public.operational_costs (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    provider text NOT NULL,
    service text NOT NULL,
    billing_period date NOT NULL,
    amount_cents integer NOT NULL,
    currency text DEFAULT 'USD'::text,
    invoice_url text,
    notes text,
    raw_data jsonb DEFAULT '{}'::jsonb,
    ingested_at timestamp with time zone DEFAULT now() NOT NULL,
    created_by uuid,
    deleted_at timestamp with time zone,
    CONSTRAINT operational_costs_pkey PRIMARY KEY (id),
    CONSTRAINT operational_costs_amount_cents_positive_chk CHECK (amount_cents > 0) NOT VALID
);

CREATE TABLE IF NOT EXISTS public.paypal_payments (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    paypal_order_id text NOT NULL,
    capture_id text,
    user_id uuid,
    amount numeric NOT NULL,
    badge_type text,
    status text DEFAULT 'CREATED'::text NOT NULL,
    created_at timestamp without time zone DEFAULT now(),
    captured_at timestamp without time zone,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    provider text DEFAULT 'paypal'::text,
    currency text DEFAULT 'USD'::text,
    amount_cents bigint,
    idempotency_key text,
    version integer DEFAULT 1 NOT NULL,
    gateway_payload jsonb DEFAULT '{}'::jsonb NOT NULL,
    CONSTRAINT paypal_payments_pkey PRIMARY KEY (id),
    CONSTRAINT paypal_payments_paypal_order_id_key UNIQUE (paypal_order_id),
    CONSTRAINT paypal_payments_amount_positive_chk CHECK (amount > 0::numeric),
    CONSTRAINT paypal_payments_status_valid_chk CHECK (status = ANY (ARRAY['CREATED'::text, 'CAPTURING'::text, 'CAPTURED'::text, 'FAILED'::text, 'REFUNDED'::text])) NOT VALID
);

CREATE TABLE IF NOT EXISTS public.pending_badges (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    email text NOT NULL,
    badge_type text NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT pending_badges_pkey PRIMARY KEY (id),
    CONSTRAINT pending_badges_email_badge_unique UNIQUE (email, badge_type)
);

CREATE TABLE IF NOT EXISTS public.pending_knowledge_items (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    rag_id text NOT NULL,
    user_id uuid,
    content text NOT NULL,
    provenance jsonb DEFAULT '{}'::jsonb NOT NULL,
    domain_score numeric(6,4) DEFAULT 0.0 NOT NULL,
    dedup_hash text NOT NULL,
    status text DEFAULT 'untested'::text NOT NULL,
    last_used_at timestamp with time zone,
    expires_at timestamp with time zone,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    state_version integer DEFAULT 1 NOT NULL,
    validated_by uuid,
    validated_at timestamp with time zone,
    reward_paid_at timestamp with time zone,
    CONSTRAINT pending_knowledge_items_pkey PRIMARY KEY (id),
    CONSTRAINT pending_knowledge_items_rag_id_dedup_hash_key UNIQUE (rag_id, dedup_hash),
    CONSTRAINT pending_knowledge_items_anti_self_reward_chk CHECK (reward_paid_at IS NULL OR validated_by IS NULL OR validated_by <> user_id) NOT VALID,
    CONSTRAINT pending_knowledge_items_status_check CHECK (status = ANY (ARRAY['untested'::text, 'flagged'::text, 'confirmed'::text, 'discarded'::text]))
);

CREATE TABLE IF NOT EXISTS public.rag_chunk_hashes (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    rag_id text NOT NULL,
    data_source_id uuid,
    content_hash character(64) NOT NULL,
    vector_id text,
    embedding_dimension integer,
    embedding_model_version text,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT rag_chunk_hashes_pkey PRIMARY KEY (id),
    CONSTRAINT rag_chunk_hashes_rag_hash_unique UNIQUE (rag_id, content_hash)
);

CREATE TABLE IF NOT EXISTS public.rag_configs (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    rag_id text,
    inference_model text,
    embedding_model text,
    neo4j_uri text,
    neo4j_user text,
    benchmarks jsonb,
    advanced jsonb,
    privacy_mode text,
    pinecone_api_key_enc text,
    pinecone_index_host text,
    neo4j_password_enc text,
    neo4j_database text,
    reference_model_id uuid,
    mid_mapping jsonb DEFAULT '{}'::jsonb NOT NULL,
    embedding_dimension integer,
    embedding_model_version text,
    embedding_locked_at timestamp with time zone,
    encryption_key_version smallint DEFAULT 1 NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT rag_configs_pkey PRIMARY KEY (id)
);

CREATE TABLE IF NOT EXISTS public.rag_evaluation_models (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    resource_id text NOT NULL,
    provider text NOT NULL,
    model_name text NOT NULL,
    api_key_enc text NOT NULL,
    created_at timestamp with time zone DEFAULT now(),
    updated_at timestamp with time zone DEFAULT now(),
    resource_type text DEFAULT 'rag'::text,
    CONSTRAINT rag_evaluation_models_pkey PRIMARY KEY (id),
    CONSTRAINT rag_evaluation_models_provider_check CHECK (provider = ANY (ARRAY['deepseek'::text, 'chatgpt'::text, 'claude'::text, 'gemini'::text])),
    CONSTRAINT rag_evaluation_models_resource_type_check CHECK (resource_type = ANY (ARRAY['rag'::text, 'factory'::text]))
);

CREATE TABLE IF NOT EXISTS public.rag_evaluation_results (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    resource_id text NOT NULL,
    evaluation_model_id uuid NOT NULL,
    provider text NOT NULL,
    model_name text NOT NULL,
    faithfulness numeric(5,3),
    answer_relevance numeric(5,3),
    context_precision numeric(5,3),
    context_recall numeric(5,3),
    delta_q numeric(6,3),
    total_test_cases integer DEFAULT 0,
    previous_faithfulness numeric(5,3),
    previous_answer_relevance numeric(5,3),
    previous_context_precision numeric(5,3),
    previous_context_recall numeric(5,3),
    details jsonb,
    evaluated_at timestamp with time zone DEFAULT now(),
    resource_type text DEFAULT 'rag'::text,
    strategy_profile text DEFAULT 'standard_ragas_v1'::text NOT NULL,
    job_id uuid,
    campaign_id uuid,
    CONSTRAINT rag_evaluation_results_pkey PRIMARY KEY (id),
    CONSTRAINT rag_evaluation_results_resource_type_check CHECK (resource_type = ANY (ARRAY['rag'::text, 'factory'::text]))
);

CREATE TABLE IF NOT EXISTS public.rag_mcp_tools (
    rag_id text NOT NULL,
    mcp_node_id uuid NOT NULL,
    added_at timestamp with time zone DEFAULT now(),
    is_active boolean DEFAULT true,
    CONSTRAINT rag_mcp_tools_pkey PRIMARY KEY (rag_id, mcp_node_id)
);

CREATE TABLE IF NOT EXISTS public.rag_metrics (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    rag_id text,
    label text,
    value numeric,
    unit text,
    trend text,
    CONSTRAINT rag_metrics_pkey PRIMARY KEY (id)
);

CREATE TABLE IF NOT EXISTS public.rag_nodes (
    id text DEFAULT (gen_random_uuid())::text NOT NULL,
    creator_id uuid,
    title text NOT NULL,
    short_description text,
    long_description text,
    category text,
    stars integer DEFAULT 0,
    forks integer DEFAULT 0,
    status text,
    db_engine text,
    embedding_model text,
    inference_model text,
    dimensions integer,
    top_k integer,
    entities text,
    tags text[],
    tools text[],
    featured boolean DEFAULT false,
    is_competition boolean DEFAULT false,
    competition_prize text,
    limitations jsonb,
    prompts jsonb,
    created_at timestamp with time zone DEFAULT timezone('utc'::text, now()) NOT NULL,
    accuracy numeric DEFAULT 0.0,
    recall numeric DEFAULT 0.0,
    parent_rag_id text,
    updated_at timestamp with time zone DEFAULT timezone('utc'::text, now()) NOT NULL,
    visibility text DEFAULT 'public'::text NOT NULL,
    structured_description jsonb,
    reward_pool_cents integer DEFAULT 0,
    fork_likes_count integer DEFAULT 0 NOT NULL,
    slug text,
    storage_tier text DEFAULT 'byodb'::text NOT NULL,
    license text DEFAULT 'MIT'::text NOT NULL,
    pricing_model text DEFAULT 'free'::text NOT NULL,
    price_per_call numeric(12,4) DEFAULT 0 NOT NULL,
    size_bytes bigint DEFAULT 0 NOT NULL,
    node_count integer DEFAULT 0 NOT NULL,
    CONSTRAINT rag_nodes_pkey PRIMARY KEY (id),
    CONSTRAINT rag_nodes_node_count_check CHECK (node_count >= 0),
    CONSTRAINT rag_nodes_pricing_model_check CHECK (pricing_model = ANY (ARRAY['free'::text, 'paid'::text])),
    CONSTRAINT rag_nodes_size_bytes_check CHECK (size_bytes >= 0),
    CONSTRAINT rag_nodes_storage_tier_check CHECK (storage_tier = ANY (ARRAY['byodb'::text, 'aura_personal'::text, 'render_community'::text])),
    CONSTRAINT rag_nodes_visibility_check CHECK (visibility = ANY (ARRAY['public'::text, 'private'::text]))
);

CREATE TABLE IF NOT EXISTS public.rag_scripts (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    rag_id text,
    user_id uuid,
    title text NOT NULL,
    content text NOT NULL,
    votes integer DEFAULT 0,
    created_at timestamp with time zone DEFAULT timezone('utc'::text, now()) NOT NULL,
    updated_at timestamp with time zone DEFAULT timezone('utc'::text, now()) NOT NULL,
    CONSTRAINT rag_scripts_pkey PRIMARY KEY (id)
);

CREATE TABLE IF NOT EXISTS public.rag_stars (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    rag_id text NOT NULL,
    user_id text NOT NULL,
    created_at timestamp with time zone DEFAULT now(),
    CONSTRAINT rag_stars_pkey PRIMARY KEY (id),
    CONSTRAINT rag_stars_rag_user_unique UNIQUE (rag_id, user_id)
);

CREATE TABLE IF NOT EXISTS public.rag_sync_outbox (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    rag_id text NOT NULL,
    data_source_id uuid,
    target_engine text NOT NULL,
    operation text NOT NULL,
    payload jsonb DEFAULT '{}'::jsonb NOT NULL,
    idempotency_key text,
    status text DEFAULT 'pending'::text NOT NULL,
    attempts integer DEFAULT 0 NOT NULL,
    max_attempts integer DEFAULT 5 NOT NULL,
    locked_until timestamp with time zone,
    next_retry_at timestamp with time zone,
    last_error text,
    processed_at timestamp with time zone,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT rag_sync_outbox_pkey PRIMARY KEY (id),
    CONSTRAINT rag_sync_outbox_idempotency_key_key UNIQUE (idempotency_key),
    CONSTRAINT rag_sync_outbox_operation_check CHECK (operation = ANY (ARRAY['upsert_chunks'::text, 'delete_source'::text, 'prune_nodes'::text, 'restore_nodes'::text, 'consolidate'::text])),
    CONSTRAINT rag_sync_outbox_status_check CHECK (status = ANY (ARRAY['pending'::text, 'processing'::text, 'completed'::text, 'failed'::text, 'dead_letter'::text])),
    CONSTRAINT rag_sync_outbox_target_engine_check CHECK (target_engine = ANY (ARRAY['neo4j'::text, 'pinecone'::text]))
);

CREATE TABLE IF NOT EXISTS public.script_votes (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    script_id uuid NOT NULL,
    user_id uuid NOT NULL,
    created_at timestamp with time zone DEFAULT now(),
    CONSTRAINT script_votes_pkey PRIMARY KEY (id),
    CONSTRAINT script_votes_script_id_user_id_key UNIQUE (script_id, user_id)
);

CREATE TABLE IF NOT EXISTS public.skills (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    rag_id text,
    name text NOT NULL,
    description text,
    content text NOT NULL,
    created_at timestamp with time zone DEFAULT timezone('utc'::text, now()) NOT NULL,
    CONSTRAINT skills_pkey PRIMARY KEY (id)
);

CREATE TABLE IF NOT EXISTS public.sql_source_configs (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    data_source_id uuid NOT NULL,
    db_type text DEFAULT 'postgresql'::text NOT NULL,
    connection_string_enc text NOT NULL,
    tables_to_ingest text[] DEFAULT '{}'::text[] NOT NULL,
    column_mapping jsonb,
    ingestion_status text DEFAULT 'pending'::text,
    last_ingested_at timestamp with time zone,
    last_error text,
    created_at timestamp with time zone DEFAULT timezone('utc'::text, now()) NOT NULL,
    updated_at timestamp with time zone DEFAULT timezone('utc'::text, now()) NOT NULL,
    last_ingested_vector_ids jsonb DEFAULT '[]'::jsonb NOT NULL,
    CONSTRAINT sql_source_configs_pkey PRIMARY KEY (id),
    CONSTRAINT sql_source_configs_db_type_check CHECK (db_type = 'postgresql'::text),
    CONSTRAINT sql_source_configs_ingestion_status_check CHECK (ingestion_status = ANY (ARRAY['pending'::text, 'ingesting'::text, 'ingested'::text, 'failed'::text, 'consolidating'::text, 'consolidated'::text, 'rejected'::text]))
);

CREATE TABLE IF NOT EXISTS public.tools (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    rag_id text,
    name text,
    description text,
    status text,
    mcp_url text NOT NULL,
    headers_enc text,
    CONSTRAINT tools_pkey PRIMARY KEY (id)
);

CREATE TABLE IF NOT EXISTS public.transactions (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    user_id uuid,
    amount numeric,
    "type" text,
    description text,
    created_at timestamp without time zone DEFAULT now(),
    reference_id uuid,
    resource_id text,
    resource_type text DEFAULT 'rag'::text,
    platform_fee_cents integer DEFAULT 0,
    creator_earnings_cents integer DEFAULT 0,
    idempotency_key text,
    balance_after numeric,
    CONSTRAINT transactions_pkey PRIMARY KEY (id),
    CONSTRAINT transactions_resource_type_check CHECK (resource_type = ANY (ARRAY['rag'::text, 'mcp'::text, 'factory'::text, 'knowledge_item'::text])),
    CONSTRAINT transactions_type_check CHECK (type = ANY (ARRAY['consumption'::text, 'deposit'::text, 'payout'::text, 'reward'::text, 'campaign_lock'::text, 'campaign_payout'::text, 'campaign_refund'::text, 'escrow_refund'::text, 'mcp_debit'::text, 'mcp_credit'::text, 'mcp_refund'::text, 'factory_charge'::text, 'creator_earnings'::text, 'expansion_reward'::text]))
);

CREATE TABLE IF NOT EXISTS public.user_badges (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    user_id uuid,
    badge_type text NOT NULL,
    earned_at timestamp with time zone DEFAULT timezone('utc'::text, now()) NOT NULL,
    CONSTRAINT user_badges_pkey PRIMARY KEY (id),
    CONSTRAINT user_badges_user_id_badge_type_key UNIQUE (user_id, badge_type)
);

CREATE TABLE IF NOT EXISTS public.user_monthly_revenue (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    user_id uuid NOT NULL,
    year_month date NOT NULL,
    revenue_cents integer DEFAULT 0 NOT NULL,
    transactions_count integer DEFAULT 0 NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT user_monthly_revenue_pkey PRIMARY KEY (id)
);

CREATE TABLE IF NOT EXISTS public.users (
    id uuid NOT NULL,
    username text NOT NULL,
    headline text,
    bio text,
    email text NOT NULL,
    location text,
    website text,
    avatar_style text,
    avatar_seed text,
    preferred_role text,
    pronouns text,
    skills text[],
    github text,
    twitter text,
    linkedin text,
    rags_created integer DEFAULT 0,
    contributions integer DEFAULT 0,
    trust_score numeric DEFAULT 0,
    credits numeric DEFAULT 0,
    created_at timestamp with time zone DEFAULT timezone('utc'::text, now()) NOT NULL,
    avatar_url text,
    contributor_mode boolean DEFAULT false NOT NULL,
    CONSTRAINT users_pkey PRIMARY KEY (id),
    CONSTRAINT users_email_key UNIQUE (email),
    CONSTRAINT users_credits_non_negative_chk CHECK (credits >= 0::numeric) NOT VALID
);

CREATE TABLE IF NOT EXISTS public.utility_decisions (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    rag_id text NOT NULL,
    item_id text NOT NULL,
    item_type text NOT NULL,
    action text NOT NULL,
    status text DEFAULT 'suggested'::text NOT NULL,
    evidence jsonb DEFAULT '[]'::jsonb NOT NULL,
    restore_payload jsonb,
    actor_user_id uuid,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    executed_at timestamp with time zone,
    expires_at timestamp with time zone,
    ledger_entry_id uuid,
    state_version integer DEFAULT 1 NOT NULL,
    idempotency_key text,
    undone_at timestamp with time zone,
    undone_by uuid,
    undo_reason text,
    CONSTRAINT utility_decisions_pkey PRIMARY KEY (id),
    CONSTRAINT utility_decisions_action_check CHECK (action = ANY (ARRAY['consolidate'::text, 'prune'::text, 'vote'::text, 'promote'::text, 'discard'::text])),
    CONSTRAINT utility_decisions_status_check CHECK (status = ANY (ARRAY['suggested'::text, 'executed'::text, 'undone'::text, 'expired'::text]))
);

CREATE TABLE IF NOT EXISTS public.utility_ledger_entries (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    rag_id text NOT NULL,
    item_id text NOT NULL,
    item_type text NOT NULL,
    benchmark_state text DEFAULT 'untested'::text NOT NULL,
    ux_state text DEFAULT 'untested'::text NOT NULL,
    pos_weighted numeric(12,4) DEFAULT 0 NOT NULL,
    neg_weighted numeric(12,4) DEFAULT 0 NOT NULL,
    pos_users integer DEFAULT 0 NOT NULL,
    neg_users integer DEFAULT 0 NOT NULL,
    last_signal_at timestamp with time zone,
    confidence numeric(5,4) DEFAULT 0.0 NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    pos_effective numeric(12,4) DEFAULT 0 NOT NULL,
    neg_effective numeric(12,4) DEFAULT 0 NOT NULL,
    state_version integer DEFAULT 1 NOT NULL,
    utility_score numeric(6,4) GENERATED ALWAYS AS (
CASE
    WHEN ((pos_effective + neg_effective) > (0)::numeric) THEN round((pos_effective / (pos_effective + neg_effective)), 4)
    ELSE 0.0000
END) STORED,
    CONSTRAINT utility_ledger_entries_pkey PRIMARY KEY (id),
    CONSTRAINT utility_ledger_entries_rag_id_item_type_item_id_key UNIQUE (rag_id, item_type, item_id),
    CONSTRAINT utility_ledger_entries_benchmark_state_check CHECK (benchmark_state = ANY (ARRAY['benchmark-useful'::text, 'benchmark-rejected'::text, 'untested'::text])),
    CONSTRAINT utility_ledger_entries_item_type_check CHECK (item_type = ANY (ARRAY['chunk'::text, 'vector'::text, 'concept'::text, 'skill'::text, 'skillset'::text])),
    CONSTRAINT utility_ledger_entries_ux_state_check CHECK (ux_state = ANY (ARRAY['untested'::text, 'flagged'::text, 'confirmed'::text, 'pruned'::text]))
);

CREATE TABLE IF NOT EXISTS public.utility_signals (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    observation_id uuid,
    rag_id text NOT NULL,
    user_id uuid,
    item_id text NOT NULL,
    item_type text NOT NULL,
    signal_key text NOT NULL,
    polarity text NOT NULL,
    weight numeric(4,3) DEFAULT 0.0 NOT NULL,
    source text NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT utility_signals_pkey PRIMARY KEY (id),
    CONSTRAINT utility_signals_item_type_check CHECK (item_type = ANY (ARRAY['chunk'::text, 'vector'::text, 'concept'::text, 'skill'::text, 'skillset'::text, 'mcp'::text, 'tool'::text])),
    CONSTRAINT utility_signals_polarity_check CHECK (polarity = ANY (ARRAY['positive'::text, 'negative'::text, 'neutral'::text])),
    CONSTRAINT utility_signals_signal_key_check CHECK (signal_key = ANY (ARRAY['S1'::text, 'S2'::text, 'S3'::text, 'S4'::text, 'S5'::text, 'S6'::text, 'S7'::text, 'S8'::text, 'S9'::text, 'S10'::text, 'S11'::text])),
    CONSTRAINT utility_signals_source_check CHECK (source = ANY (ARRAY['implicit'::text, 'judge'::text, 'user_declared'::text, 'benchmark'::text]))
);

-- ============================================================================
-- 2. FOREIGN KEY CONSTRAINTS
-- ============================================================================

ALTER TABLE ONLY public.admin_roles
    ADD CONSTRAINT admin_roles_granted_by_fkey FOREIGN KEY (granted_by) REFERENCES users(id) ON DELETE SET NULL;
ALTER TABLE ONLY public.admin_roles
    ADD CONSTRAINT admin_roles_user_id_fkey FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE;
ALTER TABLE ONLY public.api_key_usage_logs
    ADD CONSTRAINT api_key_usage_logs_api_key_id_fkey FOREIGN KEY (api_key_id) REFERENCES consumer_api_keys(id) ON DELETE CASCADE;
ALTER TABLE ONLY public.api_key_usage_logs
    ADD CONSTRAINT api_key_usage_logs_escrow_hold_id_fkey FOREIGN KEY (escrow_hold_id) REFERENCES escrow_holds(id) ON DELETE SET NULL;
ALTER TABLE ONLY public.api_key_usage_logs
    ADD CONSTRAINT api_key_usage_logs_rag_id_fkey FOREIGN KEY (rag_id) REFERENCES rag_nodes(id) ON DELETE CASCADE;
ALTER TABLE ONLY public.api_key_usage_logs
    ADD CONSTRAINT api_key_usage_logs_user_id_fkey FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE;
ALTER TABLE ONLY public.audit_logs
    ADD CONSTRAINT audit_logs_user_id_fkey FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE SET NULL;
ALTER TABLE ONLY public.campaign_settlement_ledger
    ADD CONSTRAINT campaign_settlement_ledger_campaign_id_fkey FOREIGN KEY (campaign_id) REFERENCES campaigns(id) ON DELETE RESTRICT;
ALTER TABLE ONLY public.campaign_settlement_ledger
    ADD CONSTRAINT campaign_settlement_ledger_settled_by_fkey FOREIGN KEY (settled_by) REFERENCES users(id) ON DELETE SET NULL;
ALTER TABLE ONLY public.campaigns
    ADD CONSTRAINT campaigns_creator_id_fkey FOREIGN KEY (creator_id) REFERENCES users(id) ON DELETE RESTRICT;
ALTER TABLE ONLY public.campaigns
    ADD CONSTRAINT campaigns_final_evaluation_id_fkey FOREIGN KEY (final_evaluation_id) REFERENCES rag_evaluation_results(id) ON DELETE SET NULL;
ALTER TABLE ONLY public.campaigns
    ADD CONSTRAINT campaigns_rag_id_fkey FOREIGN KEY (rag_id) REFERENCES rag_nodes(id) ON DELETE CASCADE;
ALTER TABLE ONLY public.campaigns
    ADD CONSTRAINT campaigns_reference_model_id_fkey FOREIGN KEY (reference_model_id) REFERENCES rag_evaluation_models(id) ON DELETE SET NULL;
ALTER TABLE ONLY public.chat_messages
    ADD CONSTRAINT chat_messages_escrow_hold_id_fkey FOREIGN KEY (escrow_hold_id) REFERENCES escrow_holds(id) ON DELETE SET NULL;
ALTER TABLE ONLY public.chat_messages
    ADD CONSTRAINT chat_messages_session_id_fkey FOREIGN KEY (session_id) REFERENCES chat_sessions(id) ON DELETE CASCADE;
ALTER TABLE ONLY public.chat_sessions
    ADD CONSTRAINT chat_sessions_rag_id_fkey FOREIGN KEY (rag_id) REFERENCES rag_nodes(id) ON DELETE CASCADE;
ALTER TABLE ONLY public.chat_sessions
    ADD CONSTRAINT chat_sessions_user_id_fkey FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE SET NULL;
ALTER TABLE ONLY public.community_rag_waitlist
    ADD CONSTRAINT community_rag_waitlist_user_id_fkey FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE SET NULL;
ALTER TABLE ONLY public.company_assets
    ADD CONSTRAINT company_assets_created_by_fkey FOREIGN KEY (created_by) REFERENCES users(id) ON DELETE SET NULL;
ALTER TABLE ONLY public.company_treasury
    ADD CONSTRAINT company_treasury_updated_by_fkey FOREIGN KEY (updated_by) REFERENCES users(id) ON DELETE SET NULL;
ALTER TABLE ONLY public.company_treasury_movements
    ADD CONSTRAINT company_treasury_movements_actor_id_fkey FOREIGN KEY (actor_id) REFERENCES users(id) ON DELETE SET NULL;
ALTER TABLE ONLY public.company_treasury_movements
    ADD CONSTRAINT company_treasury_movements_treasury_id_fkey FOREIGN KEY (treasury_id) REFERENCES company_treasury(id) ON DELETE RESTRICT;
ALTER TABLE ONLY public.consumer_api_keys
    ADD CONSTRAINT consumer_api_keys_rag_id_fkey FOREIGN KEY (rag_id) REFERENCES rag_nodes(id) ON DELETE CASCADE;
ALTER TABLE ONLY public.consumer_api_keys
    ADD CONSTRAINT consumer_api_keys_user_id_fkey FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE;
ALTER TABLE ONLY public.contribution_questions
    ADD CONSTRAINT contribution_questions_task_id_fkey FOREIGN KEY (task_id) REFERENCES contribution_tasks(id) ON DELETE CASCADE;
ALTER TABLE ONLY public.contribution_tasks
    ADD CONSTRAINT contribution_tasks_rag_id_fkey FOREIGN KEY (rag_id) REFERENCES rag_nodes(id) ON DELETE CASCADE;
ALTER TABLE ONLY public.contributions
    ADD CONSTRAINT contributions_campaign_id_fkey FOREIGN KEY (campaign_id) REFERENCES campaigns(id) ON DELETE SET NULL;
ALTER TABLE ONLY public.contributions
    ADD CONSTRAINT contributions_evaluation_model_id_fkey FOREIGN KEY (evaluation_model_id) REFERENCES rag_evaluation_models(id) ON DELETE SET NULL;
ALTER TABLE ONLY public.contributions
    ADD CONSTRAINT contributions_rag_id_fkey FOREIGN KEY (rag_id) REFERENCES rag_nodes(id) ON DELETE CASCADE;
ALTER TABLE ONLY public.contributions
    ADD CONSTRAINT contributions_settlement_id_fkey FOREIGN KEY (settlement_id) REFERENCES campaign_settlement_ledger(id) ON DELETE SET NULL;
ALTER TABLE ONLY public.contributions
    ADD CONSTRAINT contributions_task_id_fkey FOREIGN KEY (task_id) REFERENCES contribution_tasks(id);
ALTER TABLE ONLY public.contributions
    ADD CONSTRAINT contributions_user_id_fkey FOREIGN KEY (user_id) REFERENCES users(id);
ALTER TABLE ONLY public.data_sources
    ADD CONSTRAINT data_sources_rag_id_fkey FOREIGN KEY (rag_id) REFERENCES rag_nodes(id) ON DELETE CASCADE;
ALTER TABLE ONLY public.discussion_comments
    ADD CONSTRAINT discussion_comments_discussion_id_fkey FOREIGN KEY (discussion_id) REFERENCES discussions(id) ON DELETE CASCADE;
ALTER TABLE ONLY public.discussion_comments
    ADD CONSTRAINT discussion_comments_user_id_fkey FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE SET NULL;
ALTER TABLE ONLY public.discussion_votes
    ADD CONSTRAINT discussion_votes_discussion_id_fkey FOREIGN KEY (discussion_id) REFERENCES discussions(id) ON DELETE CASCADE;
ALTER TABLE ONLY public.discussion_votes
    ADD CONSTRAINT discussion_votes_user_id_fkey FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE;
ALTER TABLE ONLY public.discussions
    ADD CONSTRAINT discussions_user_id_fkey FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE SET NULL;
ALTER TABLE ONLY public.docs_feedback
    ADD CONSTRAINT docs_feedback_user_id_fkey FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE SET NULL;
ALTER TABLE ONLY public.escrow_holds
    ADD CONSTRAINT escrow_holds_user_id_fkey FOREIGN KEY (user_id) REFERENCES users(id);
ALTER TABLE ONLY public.fork_likes
    ADD CONSTRAINT fork_likes_fork_id_fkey FOREIGN KEY (fork_id) REFERENCES rag_nodes(id) ON DELETE CASCADE;
ALTER TABLE ONLY public.fork_likes
    ADD CONSTRAINT fork_likes_user_id_fkey FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE;
ALTER TABLE ONLY public.graph_pruning_commands
    ADD CONSTRAINT graph_pruning_commands_evaluation_result_id_fkey FOREIGN KEY (evaluation_result_id) REFERENCES rag_evaluation_results(id) ON DELETE SET NULL;
ALTER TABLE ONLY public.graph_pruning_commands
    ADD CONSTRAINT graph_pruning_commands_executed_by_fkey FOREIGN KEY (executed_by) REFERENCES users(id) ON DELETE SET NULL;
ALTER TABLE ONLY public.graph_pruning_commands
    ADD CONSTRAINT graph_pruning_commands_rag_id_fkey FOREIGN KEY (rag_id) REFERENCES rag_nodes(id) ON DELETE CASCADE;
ALTER TABLE ONLY public.graph_pruning_commands
    ADD CONSTRAINT graph_pruning_commands_undone_by_fkey FOREIGN KEY (undone_by) REFERENCES users(id) ON DELETE SET NULL;
ALTER TABLE ONLY public.manual_expenses
    ADD CONSTRAINT manual_expenses_created_by_fkey FOREIGN KEY (created_by) REFERENCES users(id) ON DELETE SET NULL;
ALTER TABLE ONLY public.mcp_nodes
    ADD CONSTRAINT mcp_nodes_creator_id_fkey FOREIGN KEY (creator_id) REFERENCES users(id) ON DELETE CASCADE;
ALTER TABLE ONLY public.mcp_security_audit_log
    ADD CONSTRAINT mcp_security_audit_log_rag_id_fkey FOREIGN KEY (rag_id) REFERENCES rag_nodes(id) ON DELETE SET NULL;
ALTER TABLE ONLY public.mcp_security_audit_log
    ADD CONSTRAINT mcp_security_audit_log_session_id_fkey FOREIGN KEY (session_id) REFERENCES mcp_sessions(id) ON DELETE SET NULL;
ALTER TABLE ONLY public.mcp_security_audit_log
    ADD CONSTRAINT mcp_security_audit_log_user_id_fkey FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE SET NULL;
ALTER TABLE ONLY public.mcp_sessions
    ADD CONSTRAINT mcp_sessions_api_key_id_fkey FOREIGN KEY (api_key_id) REFERENCES consumer_api_keys(id) ON DELETE SET NULL;
ALTER TABLE ONLY public.mcp_sessions
    ADD CONSTRAINT mcp_sessions_rag_id_fkey FOREIGN KEY (rag_id) REFERENCES rag_nodes(id) ON DELETE CASCADE;
ALTER TABLE ONLY public.mcp_sessions
    ADD CONSTRAINT mcp_sessions_user_id_fkey FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE SET NULL;
ALTER TABLE ONLY public.mcp_usage_log
    ADD CONSTRAINT mcp_usage_log_caller_rag_id_fkey FOREIGN KEY (caller_rag_id) REFERENCES rag_nodes(id) ON DELETE CASCADE;
ALTER TABLE ONLY public.mcp_usage_log
    ADD CONSTRAINT mcp_usage_log_caller_user_id_fkey FOREIGN KEY (caller_user_id) REFERENCES users(id) ON DELETE CASCADE;
ALTER TABLE ONLY public.mcp_usage_log
    ADD CONSTRAINT mcp_usage_log_mcp_node_id_fkey FOREIGN KEY (mcp_node_id) REFERENCES mcp_nodes(id) ON DELETE CASCADE;
ALTER TABLE ONLY public.mcp_usage_log
    ADD CONSTRAINT mcp_usage_log_session_id_fkey FOREIGN KEY (session_id) REFERENCES mcp_sessions(id) ON DELETE SET NULL;
ALTER TABLE ONLY public.mcp_votes
    ADD CONSTRAINT mcp_votes_mcp_node_id_fkey FOREIGN KEY (mcp_node_id) REFERENCES mcp_nodes(id) ON DELETE CASCADE;
ALTER TABLE ONLY public.mcp_votes
    ADD CONSTRAINT mcp_votes_user_id_fkey FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE;
ALTER TABLE ONLY public.notifications
    ADD CONSTRAINT notifications_user_id_fkey FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE;
ALTER TABLE ONLY public.observation_records
    ADD CONSTRAINT observation_records_rag_id_fkey FOREIGN KEY (rag_id) REFERENCES rag_nodes(id) ON DELETE CASCADE;
ALTER TABLE ONLY public.observation_records
    ADD CONSTRAINT observation_records_user_id_fkey FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE SET NULL;
ALTER TABLE ONLY public.operational_costs
    ADD CONSTRAINT operational_costs_created_by_fkey FOREIGN KEY (created_by) REFERENCES users(id) ON DELETE SET NULL;
ALTER TABLE ONLY public.paypal_payments
    ADD CONSTRAINT paypal_payments_user_id_fkey FOREIGN KEY (user_id) REFERENCES users(id);
ALTER TABLE ONLY public.pending_knowledge_items
    ADD CONSTRAINT pending_knowledge_items_rag_id_fkey FOREIGN KEY (rag_id) REFERENCES rag_nodes(id) ON DELETE CASCADE;
ALTER TABLE ONLY public.pending_knowledge_items
    ADD CONSTRAINT pending_knowledge_items_user_id_fkey FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE SET NULL;
ALTER TABLE ONLY public.pending_knowledge_items
    ADD CONSTRAINT pending_knowledge_items_validated_by_fkey FOREIGN KEY (validated_by) REFERENCES users(id) ON DELETE SET NULL;
ALTER TABLE ONLY public.rag_chunk_hashes
    ADD CONSTRAINT rag_chunk_hashes_data_source_id_fkey FOREIGN KEY (data_source_id) REFERENCES data_sources(id) ON DELETE CASCADE;
ALTER TABLE ONLY public.rag_chunk_hashes
    ADD CONSTRAINT rag_chunk_hashes_rag_id_fkey FOREIGN KEY (rag_id) REFERENCES rag_nodes(id) ON DELETE CASCADE;
ALTER TABLE ONLY public.rag_configs
    ADD CONSTRAINT rag_configs_rag_id_fkey FOREIGN KEY (rag_id) REFERENCES rag_nodes(id) ON DELETE CASCADE;
ALTER TABLE ONLY public.rag_configs
    ADD CONSTRAINT rag_configs_reference_model_id_fkey FOREIGN KEY (reference_model_id) REFERENCES rag_evaluation_models(id) ON DELETE SET NULL;
ALTER TABLE ONLY public.rag_evaluation_results
    ADD CONSTRAINT rag_evaluation_results_campaign_id_fkey FOREIGN KEY (campaign_id) REFERENCES campaigns(id) ON DELETE SET NULL;
ALTER TABLE ONLY public.rag_evaluation_results
    ADD CONSTRAINT rag_evaluation_results_evaluation_model_id_fkey FOREIGN KEY (evaluation_model_id) REFERENCES rag_evaluation_models(id) ON DELETE CASCADE;
ALTER TABLE ONLY public.rag_evaluation_results
    ADD CONSTRAINT rag_evaluation_results_job_id_fkey FOREIGN KEY (job_id) REFERENCES job_queue(id) ON DELETE SET NULL;
ALTER TABLE ONLY public.rag_mcp_tools
    ADD CONSTRAINT rag_mcp_tools_mcp_node_id_fkey FOREIGN KEY (mcp_node_id) REFERENCES mcp_nodes(id) ON DELETE CASCADE;
ALTER TABLE ONLY public.rag_mcp_tools
    ADD CONSTRAINT rag_mcp_tools_rag_id_fkey FOREIGN KEY (rag_id) REFERENCES rag_nodes(id) ON DELETE CASCADE;
ALTER TABLE ONLY public.rag_metrics
    ADD CONSTRAINT rag_metrics_rag_id_fkey FOREIGN KEY (rag_id) REFERENCES rag_nodes(id) ON DELETE CASCADE;
ALTER TABLE ONLY public.rag_nodes
    ADD CONSTRAINT rag_nodes_creator_id_fkey FOREIGN KEY (creator_id) REFERENCES users(id);
ALTER TABLE ONLY public.rag_nodes
    ADD CONSTRAINT rag_nodes_parent_rag_id_fkey FOREIGN KEY (parent_rag_id) REFERENCES rag_nodes(id);
ALTER TABLE ONLY public.rag_scripts
    ADD CONSTRAINT rag_scripts_user_id_fkey FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE SET NULL;
ALTER TABLE ONLY public.rag_stars
    ADD CONSTRAINT rag_stars_rag_id_fkey FOREIGN KEY (rag_id) REFERENCES rag_nodes(id) ON DELETE CASCADE;
ALTER TABLE ONLY public.rag_sync_outbox
    ADD CONSTRAINT rag_sync_outbox_data_source_id_fkey FOREIGN KEY (data_source_id) REFERENCES data_sources(id) ON DELETE SET NULL;
ALTER TABLE ONLY public.rag_sync_outbox
    ADD CONSTRAINT rag_sync_outbox_rag_id_fkey FOREIGN KEY (rag_id) REFERENCES rag_nodes(id) ON DELETE CASCADE;
ALTER TABLE ONLY public.script_votes
    ADD CONSTRAINT script_votes_user_id_fkey FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE;
ALTER TABLE ONLY public.skills
    ADD CONSTRAINT skills_rag_id_fkey FOREIGN KEY (rag_id) REFERENCES rag_nodes(id) ON DELETE CASCADE;
ALTER TABLE ONLY public.sql_source_configs
    ADD CONSTRAINT sql_source_configs_data_source_id_fkey FOREIGN KEY (data_source_id) REFERENCES data_sources(id) ON DELETE CASCADE;
ALTER TABLE ONLY public.tools
    ADD CONSTRAINT tools_rag_id_fkey FOREIGN KEY (rag_id) REFERENCES rag_nodes(id) ON DELETE CASCADE;
ALTER TABLE ONLY public.transactions
    ADD CONSTRAINT transactions_user_id_fkey FOREIGN KEY (user_id) REFERENCES users(id);
ALTER TABLE ONLY public.user_badges
    ADD CONSTRAINT user_badges_user_id_fkey FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE;
ALTER TABLE ONLY public.user_monthly_revenue
    ADD CONSTRAINT user_monthly_revenue_user_id_fkey FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE;
ALTER TABLE ONLY public.utility_decisions
    ADD CONSTRAINT utility_decisions_actor_user_id_fkey FOREIGN KEY (actor_user_id) REFERENCES users(id) ON DELETE SET NULL;
ALTER TABLE ONLY public.utility_decisions
    ADD CONSTRAINT utility_decisions_ledger_entry_id_fkey FOREIGN KEY (ledger_entry_id) REFERENCES utility_ledger_entries(id) ON DELETE SET NULL;
ALTER TABLE ONLY public.utility_decisions
    ADD CONSTRAINT utility_decisions_rag_id_fkey FOREIGN KEY (rag_id) REFERENCES rag_nodes(id) ON DELETE CASCADE;
ALTER TABLE ONLY public.utility_decisions
    ADD CONSTRAINT utility_decisions_undone_by_fkey FOREIGN KEY (undone_by) REFERENCES users(id) ON DELETE SET NULL;
ALTER TABLE ONLY public.utility_ledger_entries
    ADD CONSTRAINT utility_ledger_entries_rag_id_fkey FOREIGN KEY (rag_id) REFERENCES rag_nodes(id) ON DELETE CASCADE;
ALTER TABLE ONLY public.utility_signals
    ADD CONSTRAINT utility_signals_observation_id_fkey FOREIGN KEY (observation_id) REFERENCES observation_records(id) ON DELETE CASCADE;
ALTER TABLE ONLY public.utility_signals
    ADD CONSTRAINT utility_signals_rag_id_fkey FOREIGN KEY (rag_id) REFERENCES rag_nodes(id) ON DELETE CASCADE;
ALTER TABLE ONLY public.utility_signals
    ADD CONSTRAINT utility_signals_user_id_fkey FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE SET NULL;

-- ============================================================================
-- 3. EXPLICIT INDEXES
-- ============================================================================

CREATE UNIQUE INDEX IF NOT EXISTS idx_api_key_usage_logs_escrow_unique ON public.api_key_usage_logs USING btree (escrow_hold_id) WHERE (escrow_hold_id IS NOT NULL);
CREATE INDEX IF NOT EXISTS idx_api_key_usage_logs_key_created ON public.api_key_usage_logs USING btree (api_key_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_audit_logs_action_created ON public.audit_logs USING btree (action, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_audit_logs_user_created ON public.audit_logs USING btree (user_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_campaigns_creator_created ON public.campaigns USING btree (creator_id, created_at DESC);
CREATE UNIQUE INDEX IF NOT EXISTS idx_campaigns_one_open_per_rag ON public.campaigns USING btree (rag_id) WHERE (status = ANY (ARRAY['scheduled'::text, 'active'::text, 'evaluating'::text, 'settling'::text]));
CREATE INDEX IF NOT EXISTS idx_campaigns_rag_status ON public.campaigns USING btree (rag_id, status);
CREATE INDEX IF NOT EXISTS idx_campaigns_status_end_date_open ON public.campaigns USING btree (status, end_date) WHERE (status = ANY (ARRAY['active'::text, 'scheduled'::text]));
CREATE INDEX IF NOT EXISTS idx_chat_messages_session_created ON public.chat_messages USING btree (session_id, created_at);
CREATE INDEX IF NOT EXISTS idx_chat_sessions_rag_updated ON public.chat_sessions USING btree (rag_id, updated_at DESC);
CREATE INDEX IF NOT EXISTS idx_chat_sessions_user_updated ON public.chat_sessions USING btree (user_id, updated_at DESC);
CREATE INDEX IF NOT EXISTS idx_treasury_movements_created ON public.company_treasury_movements USING btree (treasury_id, created_at DESC);
CREATE UNIQUE INDEX IF NOT EXISTS consumer_api_keys_api_key_hash_key ON public.consumer_api_keys USING btree (api_key_hash) WHERE (api_key_hash IS NOT NULL);
CREATE INDEX IF NOT EXISTS idx_consumer_api_keys_user_rag_active ON public.consumer_api_keys USING btree (user_id, rag_id) WHERE (status = 'active'::text);
CREATE INDEX IF NOT EXISTS idx_contribution_tasks_rag ON public.contribution_tasks USING btree (category, rag_id);
CREATE INDEX IF NOT EXISTS idx_contributions_campaign_approved ON public.contributions USING btree (campaign_id, status, created_at) WHERE (status = 'approved'::text);
CREATE INDEX IF NOT EXISTS idx_contributions_rag_created ON public.contributions USING btree (rag_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_contributions_user_campaign_pending ON public.contributions USING btree (user_id, campaign_id, created_at DESC) WHERE (status = 'pending'::text);
CREATE INDEX IF NOT EXISTS idx_contributions_user_id ON public.contributions USING btree (user_id);
CREATE INDEX IF NOT EXISTS idx_data_sources_rag_source_id ON public.data_sources USING btree (rag_id, source_id);
CREATE INDEX IF NOT EXISTS idx_data_sources_rag_status ON public.data_sources USING btree (rag_id, status);
CREATE INDEX IF NOT EXISTS idx_data_sources_uploading_updated ON public.data_sources USING btree (status, updated_at) WHERE (status = 'uploading'::text);
CREATE UNIQUE INDEX IF NOT EXISTS uq_data_sources_rag_source ON public.data_sources USING btree (rag_id, source_id) WHERE ((source_id IS NOT NULL) AND (source_id <> ''::text));
CREATE INDEX IF NOT EXISTS idx_discussion_comments_discussion_created ON public.discussion_comments USING btree (discussion_id, created_at);
CREATE INDEX IF NOT EXISTS idx_discussion_votes_discussion_id ON public.discussion_votes USING btree (discussion_id);
CREATE INDEX IF NOT EXISTS idx_discussions_rag_created ON public.discussions USING btree (rag_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_docs_feedback_page_created ON public.docs_feedback USING btree (page_path, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_docs_feedback_user_page ON public.docs_feedback USING btree (user_id, page_path, created_at DESC) WHERE (user_id IS NOT NULL);
CREATE UNIQUE INDEX IF NOT EXISTS uq_encryption_key_registry_single_active ON public.encryption_key_registry USING btree (status) WHERE (status = 'active'::text);
CREATE INDEX IF NOT EXISTS idx_escrow_holds_created_status ON public.escrow_holds USING btree (created_at DESC, status);
CREATE INDEX IF NOT EXISTS idx_escrow_holds_held_expires ON public.escrow_holds USING btree (status, expires_at) WHERE (status = 'held'::text);
CREATE UNIQUE INDEX IF NOT EXISTS idx_escrow_holds_idempotency ON public.escrow_holds USING btree (idempotency_key) WHERE (idempotency_key IS NOT NULL);
CREATE INDEX IF NOT EXISTS idx_escrow_holds_user_id ON public.escrow_holds USING btree (user_id);
CREATE INDEX IF NOT EXISTS idx_financial_outbox_poll ON public.financial_events_outbox USING btree (status, next_retry_at, created_at) WHERE (status = ANY (ARRAY['pending'::text, 'failed'::text]));
CREATE INDEX IF NOT EXISTS idx_fork_likes_fork_created ON public.fork_likes USING btree (fork_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_graph_pruning_commands_rag_created_active ON public.graph_pruning_commands USING btree (rag_id, created_at DESC) WHERE (status = ANY (ARRAY['suggested'::text, 'executed'::text]));
CREATE INDEX IF NOT EXISTS idx_graph_pruning_commands_rag_status ON public.graph_pruning_commands USING btree (rag_id, status);
CREATE INDEX IF NOT EXISTS idx_job_queue_created_retry_order ON public.job_queue USING btree (next_retry_at, created_at) WHERE (status = 'created'::text);
CREATE INDEX IF NOT EXISTS idx_job_queue_processing_locked_until ON public.job_queue USING btree (locked_until) WHERE (status = 'processing'::text);
CREATE INDEX IF NOT EXISTS idx_job_queue_rag_id ON public.job_queue USING btree (rag_id);
CREATE INDEX IF NOT EXISTS idx_job_queue_rag_type_active ON public.job_queue USING btree (rag_id, type, status) WHERE (status = ANY (ARRAY['created'::text, 'processing'::text]));
CREATE INDEX IF NOT EXISTS idx_job_queue_retry_ready ON public.job_queue USING btree (created_at) WHERE (status = 'created'::text);
CREATE INDEX IF NOT EXISTS idx_job_queue_status_created ON public.job_queue USING btree (status, created_at);
CREATE INDEX IF NOT EXISTS idx_kpi_monthly_period_key ON public.kpi_monthly_projections USING btree (period_month DESC, metric_key);
CREATE INDEX IF NOT EXISTS idx_manual_expenses_category ON public.manual_expenses USING btree (category);
CREATE INDEX IF NOT EXISTS idx_manual_expenses_category_date_active ON public.manual_expenses USING btree (category, expense_date DESC) WHERE (deleted_at IS NULL);
CREATE INDEX IF NOT EXISTS idx_manual_expenses_date ON public.manual_expenses USING btree (expense_date);
CREATE INDEX IF NOT EXISTS idx_mcp_nodes_creator ON public.mcp_nodes USING btree (creator_id);
CREATE INDEX IF NOT EXISTS idx_mcp_nodes_tags ON public.mcp_nodes USING gin (tags);
CREATE INDEX IF NOT EXISTS idx_mcp_nodes_visibility ON public.mcp_nodes USING btree (visibility);
CREATE INDEX IF NOT EXISTS idx_mcp_security_audit_rag_created ON public.mcp_security_audit_log USING btree (rag_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_mcp_sessions_rag_status ON public.mcp_sessions USING btree (rag_id, status);
CREATE INDEX IF NOT EXISTS idx_mcp_usage_log_caller ON public.mcp_usage_log USING btree (caller_rag_id);
CREATE INDEX IF NOT EXISTS idx_mcp_usage_log_caller_created ON public.mcp_usage_log USING btree (caller_user_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_mcp_usage_log_node ON public.mcp_usage_log USING btree (mcp_node_id);
CREATE INDEX IF NOT EXISTS idx_mcp_usage_log_node_created ON public.mcp_usage_log USING btree (mcp_node_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_mcp_usage_log_pending_expires ON public.mcp_usage_log USING btree (expires_at) WHERE (status = 'pending'::text);
CREATE INDEX IF NOT EXISTS idx_votes_node ON public.mcp_votes USING btree (mcp_node_id, verdict);
CREATE UNIQUE INDEX IF NOT EXISTS idx_mv_kpis_type ON public.mv_monthly_kpis_by_type USING btree (month, resource_type);
CREATE UNIQUE INDEX IF NOT EXISTS idx_mv_monthly_rev ON public.mv_monthly_revenue USING btree (month, stream);
CREATE INDEX IF NOT EXISTS idx_notifications_user_unread ON public.notifications USING btree (user_id, created_at DESC) WHERE (read_at IS NULL);
CREATE INDEX IF NOT EXISTS idx_obs_rag_created ON public.observation_records USING btree (rag_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_obs_session ON public.observation_records USING btree (session_id);
CREATE INDEX IF NOT EXISTS idx_obs_status_created ON public.observation_records USING btree (status, created_at);
CREATE INDEX IF NOT EXISTS idx_observation_records_rag_pending_created ON public.observation_records USING btree (rag_id, created_at) WHERE (status = 'pending'::text);
CREATE INDEX IF NOT EXISTS idx_observation_records_rag_user_created ON public.observation_records USING btree (rag_id, user_id, created_at DESC) WHERE (user_id IS NOT NULL);
CREATE INDEX IF NOT EXISTS idx_opcosts_period ON public.operational_costs USING btree (billing_period DESC);
CREATE UNIQUE INDEX IF NOT EXISTS idx_opcosts_unique ON public.operational_costs USING btree (provider, service, billing_period);
CREATE INDEX IF NOT EXISTS idx_paypal_payments_capture_id ON public.paypal_payments USING btree (capture_id);
CREATE UNIQUE INDEX IF NOT EXISTS idx_paypal_payments_capture_id_unique ON public.paypal_payments USING btree (capture_id) WHERE (capture_id IS NOT NULL);
CREATE INDEX IF NOT EXISTS idx_paypal_payments_capturing_updated ON public.paypal_payments USING btree (status, updated_at) WHERE (status = 'CAPTURING'::text);
CREATE UNIQUE INDEX IF NOT EXISTS idx_paypal_payments_idempotency_key_unique ON public.paypal_payments USING btree (idempotency_key) WHERE (idempotency_key IS NOT NULL);
CREATE INDEX IF NOT EXISTS idx_paypal_payments_user_id ON public.paypal_payments USING btree (user_id);
CREATE INDEX IF NOT EXISTS idx_pending_badges_email ON public.pending_badges USING btree (email);
CREATE INDEX IF NOT EXISTS idx_pending_expires ON public.pending_knowledge_items USING btree (expires_at);
CREATE INDEX IF NOT EXISTS idx_pending_knowledge_unpaid_confirmed ON public.pending_knowledge_items USING btree (rag_id) WHERE ((status = 'confirmed'::text) AND (user_id IS NOT NULL) AND (reward_paid_at IS NULL));
CREATE INDEX IF NOT EXISTS idx_pending_rag_status ON public.pending_knowledge_items USING btree (rag_id, status);
CREATE INDEX IF NOT EXISTS idx_rag_chunk_hashes_source ON public.rag_chunk_hashes USING btree (data_source_id);
CREATE UNIQUE INDEX IF NOT EXISTS idx_rag_configs_unique_rag_id ON public.rag_configs USING btree (rag_id);
CREATE INDEX IF NOT EXISTS idx_evaluation_models_polymorphic ON public.rag_evaluation_models USING btree (resource_id, resource_type);
CREATE INDEX IF NOT EXISTS idx_rag_eval_results_model_id ON public.rag_evaluation_results USING btree (evaluation_model_id);
CREATE INDEX IF NOT EXISTS idx_rag_eval_results_rag_model ON public.rag_evaluation_results USING btree (resource_id, evaluation_model_id);
CREATE INDEX IF NOT EXISTS idx_rag_eval_results_resource_evaluated ON public.rag_evaluation_results USING btree (resource_id, resource_type, evaluated_at DESC);
CREATE INDEX IF NOT EXISTS idx_rag_nodes_creator_id ON public.rag_nodes USING btree (creator_id);
CREATE INDEX IF NOT EXISTS idx_rag_nodes_parent_rag_id ON public.rag_nodes USING btree (parent_rag_id);
CREATE INDEX IF NOT EXISTS idx_rag_nodes_reward_pool ON public.rag_nodes USING btree (reward_pool_cents DESC);
CREATE INDEX IF NOT EXISTS idx_rag_nodes_storage_tier ON public.rag_nodes USING btree (storage_tier, status);
CREATE INDEX IF NOT EXISTS idx_rag_nodes_tags_gin ON public.rag_nodes USING gin (tags);
CREATE INDEX IF NOT EXISTS idx_rag_nodes_visibility_created ON public.rag_nodes USING btree (visibility, created_at DESC);
CREATE UNIQUE INDEX IF NOT EXISTS uq_rag_nodes_slug ON public.rag_nodes USING btree (slug) WHERE (slug IS NOT NULL);
CREATE INDEX IF NOT EXISTS idx_rag_scripts_rag_id ON public.rag_scripts USING btree (rag_id);
CREATE INDEX IF NOT EXISTS idx_rag_stars_user_id ON public.rag_stars USING btree (user_id);
CREATE INDEX IF NOT EXISTS idx_rag_sync_outbox_poll ON public.rag_sync_outbox USING btree (status, next_retry_at, created_at) WHERE (status = ANY (ARRAY['pending'::text, 'failed'::text]));
CREATE INDEX IF NOT EXISTS idx_rag_sync_outbox_rag ON public.rag_sync_outbox USING btree (rag_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_rag_sync_outbox_source_status ON public.rag_sync_outbox USING btree (data_source_id, status);
CREATE INDEX IF NOT EXISTS idx_script_votes_user_id ON public.script_votes USING btree (user_id);
CREATE INDEX IF NOT EXISTS idx_skills_rag_id ON public.skills USING btree (rag_id);
CREATE INDEX IF NOT EXISTS idx_sql_source_configs_data_source_id ON public.sql_source_configs USING btree (data_source_id);
CREATE INDEX IF NOT EXISTS idx_tools_rag_promoted ON public.tools USING btree (rag_id) WHERE (status = 'PROMOTED'::text);
CREATE INDEX IF NOT EXISTS idx_transactions_analytics_month ON public.transactions USING btree (date_trunc('month'::text, created_at), type, resource_type) WHERE (type = ANY (ARRAY['consumption'::text, 'mcp_debit'::text, 'factory_charge'::text, 'creator_earnings'::text]));
CREATE INDEX IF NOT EXISTS idx_transactions_created_at ON public.transactions USING btree (created_at DESC);
CREATE UNIQUE INDEX IF NOT EXISTS idx_transactions_idempotency_key_unique ON public.transactions USING btree (idempotency_key) WHERE (idempotency_key IS NOT NULL);
CREATE INDEX IF NOT EXISTS idx_transactions_resource_type_id ON public.transactions USING btree (resource_type, resource_id) WHERE ((resource_type IS NOT NULL) AND (resource_id IS NOT NULL));
CREATE INDEX IF NOT EXISTS idx_transactions_type_created_at ON public.transactions USING btree (type, created_at DESC);
CREATE UNIQUE INDEX IF NOT EXISTS idx_transactions_unique_campaign_lock_ref ON public.transactions USING btree (reference_id) WHERE ((type = 'campaign_lock'::text) AND (reference_id IS NOT NULL));
CREATE UNIQUE INDEX IF NOT EXISTS idx_transactions_unique_deposit_ref ON public.transactions USING btree (reference_id) WHERE ((type = 'deposit'::text) AND (reference_id IS NOT NULL));
CREATE UNIQUE INDEX IF NOT EXISTS idx_transactions_unique_expansion_reward ON public.transactions USING btree (reference_id) WHERE ((type = 'expansion_reward'::text) AND (reference_id IS NOT NULL));
CREATE UNIQUE INDEX IF NOT EXISTS idx_transactions_unique_mcp_credit ON public.transactions USING btree (reference_id) WHERE ((type = 'mcp_credit'::text) AND (reference_id IS NOT NULL));
CREATE UNIQUE INDEX IF NOT EXISTS idx_transactions_unique_mcp_refund ON public.transactions USING btree (reference_id) WHERE ((type = 'mcp_refund'::text) AND (reference_id IS NOT NULL));
CREATE INDEX IF NOT EXISTS idx_transactions_user_created_at ON public.transactions USING btree (user_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_user_badges_user_id ON public.user_badges USING btree (user_id);
CREATE INDEX IF NOT EXISTS idx_umr_month ON public.user_monthly_revenue USING btree (year_month DESC);
CREATE UNIQUE INDEX IF NOT EXISTS idx_umr_unique ON public.user_monthly_revenue USING btree (user_id, year_month);
CREATE INDEX IF NOT EXISTS idx_users_username ON public.users USING btree (username);
CREATE INDEX IF NOT EXISTS idx_users_username_trgm ON public.users USING gin (username gin_trgm_ops);
CREATE INDEX IF NOT EXISTS idx_decisions_expires ON public.utility_decisions USING btree (expires_at) WHERE (status = 'executed'::text);
CREATE INDEX IF NOT EXISTS idx_decisions_rag ON public.utility_decisions USING btree (rag_id, status);
CREATE UNIQUE INDEX IF NOT EXISTS idx_utility_decisions_idempotency_unique ON public.utility_decisions USING btree (idempotency_key) WHERE (idempotency_key IS NOT NULL);
CREATE INDEX IF NOT EXISTS idx_ledger_benchmark ON public.utility_ledger_entries USING btree (rag_id, benchmark_state);
CREATE INDEX IF NOT EXISTS idx_ledger_rag_state ON public.utility_ledger_entries USING btree (rag_id, ux_state);
CREATE INDEX IF NOT EXISTS idx_utility_ledger_untested_queue ON public.utility_ledger_entries USING btree (rag_id, updated_at) WHERE ((ux_state = 'untested'::text) AND (benchmark_state = 'untested'::text));
CREATE INDEX IF NOT EXISTS idx_signals_item ON public.utility_signals USING btree (rag_id, item_type, item_id);
CREATE INDEX IF NOT EXISTS idx_signals_obs ON public.utility_signals USING btree (observation_id);
CREATE INDEX IF NOT EXISTS idx_utility_signals_created_at ON public.utility_signals USING btree (created_at);
CREATE INDEX IF NOT EXISTS idx_utility_signals_rag_key_created ON public.utility_signals USING btree (rag_id, signal_key, created_at DESC);
CREATE UNIQUE INDEX IF NOT EXISTS uq_utility_signals_obs_item_key ON public.utility_signals USING btree (observation_id, item_type, item_id, signal_key) WHERE (observation_id IS NOT NULL);
CREATE UNIQUE INDEX IF NOT EXISTS uq_utility_signals_user_feedback ON public.utility_signals USING btree (rag_id, user_id, item_id, signal_key) WHERE ((source = 'user_declared'::text) AND (observation_id IS NULL) AND (user_id IS NOT NULL));

-- ============================================================================
-- 4. MATERIALIZED VIEWS
-- ============================================================================

CREATE MATERIALIZED VIEW IF NOT EXISTS public.mv_monthly_kpis_by_type AS
WITH monthly_tx AS (
         SELECT date_trunc('month'::text, t.created_at)::date AS month,
            COALESCE(t.resource_type, 'rag'::text) AS resource_type,
            count(*) AS transaction_count,
            count(DISTINCT t.user_id) AS paying_users,
            sum(abs(COALESCE(t.amount, 0::numeric))) AS gmv_cents,
            sum(COALESCE(t.platform_fee_cents, 0)) AS platform_fee_cents
           FROM transactions t
          WHERE t.type = ANY (ARRAY['consumption'::text, 'mcp_debit'::text])
          GROUP BY (date_trunc('month'::text, t.created_at)::date), (COALESCE(t.resource_type, 'rag'::text))
        )
 SELECT month,
    resource_type,
    paying_users,
    transaction_count,
    gmv_cents,
    platform_fee_cents,
        CASE
            WHEN gmv_cents > 0::numeric THEN round(platform_fee_cents::numeric / gmv_cents * 100::numeric, 2)
            ELSE 0::numeric
        END AS take_rate_pct
   FROM monthly_tx
  ORDER BY month DESC, resource_type;

CREATE MATERIALIZED VIEW IF NOT EXISTS public.mv_monthly_revenue AS
SELECT date_trunc('month'::text, created_at)::date AS month,
    COALESCE(type, 'consumption'::text) AS stream,
    count(*) AS transaction_count,
    sum(abs(COALESCE(amount, 0::numeric))) AS total_amount_cents,
    sum(COALESCE(platform_fee_cents, 0)) AS total_platform_fee_cents,
    count(DISTINCT user_id) AS unique_users
   FROM transactions
  GROUP BY (date_trunc('month'::text, created_at)::date), (COALESCE(type, 'consumption'::text))
  ORDER BY (date_trunc('month'::text, created_at)::date) DESC, (COALESCE(type, 'consumption'::text));

-- ============================================================================
-- 5. FUNCTIONS / RPCs
-- ============================================================================

CREATE OR REPLACE FUNCTION public.accumulate_ledger_evidence(p_rag_id text, p_item_id text, p_item_type text, p_polarity text, p_weight numeric, p_user_id uuid)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
BEGIN
  INSERT INTO public.utility_ledger_entries
    (rag_id, item_id, item_type, benchmark_state, ux_state, pos_weighted, neg_weighted)
  VALUES (p_rag_id, p_item_id, p_item_type, 'untested', 'untested',
          CASE WHEN p_polarity='positive' THEN p_weight ELSE 0 END,
          CASE WHEN p_polarity='negative' THEN p_weight ELSE 0 END)
  ON CONFLICT (rag_id, item_type, item_id) DO UPDATE SET
    pos_weighted = utility_ledger_entries.pos_weighted + CASE WHEN EXCLUDED.pos_weighted > 0 THEN EXCLUDED.pos_weighted ELSE 0 END,
    neg_weighted = utility_ledger_entries.neg_weighted + CASE WHEN EXCLUDED.neg_weighted > 0 THEN EXCLUDED.neg_weighted ELSE 0 END,
    last_signal_at = now(),
    updated_at   = now();
END; $function$;

CREATE OR REPLACE FUNCTION public.atomic_add_discussion_reply(p_discussion_id uuid, p_user_id uuid, p_content text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
    v_reply public.discussion_comments%ROWTYPE;
    v_replies_count INTEGER;
BEGIN
    IF p_discussion_id IS NULL OR p_user_id IS NULL OR p_content IS NULL OR btrim(p_content) = '' THEN
        RAISE EXCEPTION 'INVALID_PARAMS: p_discussion_id, p_user_id y p_content son obligatorios';
    END IF;

    PERFORM 1
    FROM public.discussions
    WHERE id = p_discussion_id
    FOR UPDATE;

    IF NOT FOUND THEN
        RAISE EXCEPTION 'DISCUSSION_NOT_FOUND: Discusión no encontrada (%)', p_discussion_id;
    END IF;

    INSERT INTO public.discussion_comments (discussion_id, user_id, content)
    VALUES (p_discussion_id, p_user_id, p_content)
    RETURNING * INTO v_reply;

    UPDATE public.discussions
    SET replies_count = COALESCE(replies_count, 0) + 1,
        updated_at = NOW()
    WHERE id = p_discussion_id
    RETURNING replies_count INTO v_replies_count;

    RETURN jsonb_build_object(
        'reply', to_jsonb(v_reply),
        'replies_count', COALESCE(v_replies_count, 1)
    );
END;
$function$;

CREATE OR REPLACE FUNCTION public.atomic_add_rag_prompt(p_rag_id text, p_prompt_obj jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
    v_current_prompts JSONB;
    v_prompt JSONB;
    v_new_prompts JSONB;
BEGIN
    IF p_rag_id IS NULL OR btrim(p_rag_id) = '' THEN
        RAISE EXCEPTION 'INVALID_PARAMS: p_rag_id es obligatorio';
    END IF;

    IF p_prompt_obj IS NULL OR jsonb_typeof(p_prompt_obj) <> 'object' THEN
        RAISE EXCEPTION 'INVALID_PROMPT: p_prompt_obj debe ser un objeto JSONB';
    END IF;

    SELECT prompts
    INTO v_current_prompts
    FROM public.rag_nodes
    WHERE id = p_rag_id
    FOR UPDATE;

    IF NOT FOUND THEN
        RAISE EXCEPTION 'RAG_NOT_FOUND: Nodo RAG no encontrado (%)', p_rag_id;
    END IF;

    IF NULLIF(btrim(COALESCE(p_prompt_obj->>'id', '')), '') IS NULL THEN
        v_prompt := p_prompt_obj || jsonb_build_object('id', gen_random_uuid()::TEXT);
    ELSE
        v_prompt := p_prompt_obj;
    END IF;

    IF v_current_prompts IS NULL OR jsonb_typeof(v_current_prompts) <> 'array' THEN
        v_current_prompts := '[]'::jsonb;
    END IF;

    v_new_prompts := v_current_prompts || jsonb_build_array(v_prompt);

    UPDATE public.rag_nodes
    SET prompts = v_new_prompts
    WHERE id = p_rag_id;

    RETURN v_new_prompts;
END;
$function$;

CREATE OR REPLACE FUNCTION public.atomic_apply_kpi_delta(p_period_month date, p_metric_key text, p_dimension text DEFAULT 'global'::text, p_gmv_delta_cents bigint DEFAULT 0, p_platform_fee_delta_cents bigint DEFAULT 0, p_creator_earnings_delta_cents bigint DEFAULT 0, p_operational_cost_delta_cents bigint DEFAULT 0, p_event_count_delta bigint DEFAULT 1, p_outbox_event_id uuid DEFAULT NULL::uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
    v_month DATE := date_trunc('month', p_period_month)::DATE;
    v_row public.kpi_monthly_projections%ROWTYPE;
BEGIN
    INSERT INTO public.kpi_monthly_projections (
        period_month, metric_key, dimension,
        gmv_cents, platform_fee_cents, creator_earnings_cents,
        operational_cost_cents, event_count, updated_at
    )
    VALUES (
        v_month, p_metric_key, COALESCE(NULLIF(p_dimension, ''), 'global'),
        COALESCE(p_gmv_delta_cents, 0), COALESCE(p_platform_fee_delta_cents, 0),
        COALESCE(p_creator_earnings_delta_cents, 0), COALESCE(p_operational_cost_delta_cents, 0),
        COALESCE(p_event_count_delta, 1), NOW()
    )
    ON CONFLICT (period_month, metric_key, dimension) DO UPDATE
    SET gmv_cents = public.kpi_monthly_projections.gmv_cents + EXCLUDED.gmv_cents,
        platform_fee_cents = public.kpi_monthly_projections.platform_fee_cents + EXCLUDED.platform_fee_cents,
        creator_earnings_cents = public.kpi_monthly_projections.creator_earnings_cents + EXCLUDED.creator_earnings_cents,
        operational_cost_cents = public.kpi_monthly_projections.operational_cost_cents + EXCLUDED.operational_cost_cents,
        event_count = public.kpi_monthly_projections.event_count + EXCLUDED.event_count,
        updated_at = NOW()
    RETURNING * INTO v_row;

    IF p_outbox_event_id IS NOT NULL THEN
        UPDATE public.financial_events_outbox
        SET status = 'completed',
            processed_at = NOW(),
            updated_at = NOW()
        WHERE id = p_outbox_event_id;
    END IF;

    RETURN jsonb_build_object(
        'success', true,
        'projection_id', v_row.id,
        'period_month', v_row.period_month,
        'metric_key', v_row.metric_key,
        'dimension', v_row.dimension,
        'gmv_cents', v_row.gmv_cents,
        'platform_fee_cents', v_row.platform_fee_cents,
        'event_count', v_row.event_count
    );
END;
$function$;

CREATE OR REPLACE FUNCTION public.atomic_approve_and_record_contribution(p_contribution_id uuid, p_delta_q numeric, p_evaluation_model_id uuid DEFAULT NULL::uuid, p_expected_version integer DEFAULT NULL::integer)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
    v_contrib RECORD;
BEGIN
    SELECT * INTO v_contrib
    FROM public.contributions
    WHERE id = p_contribution_id
    FOR UPDATE;

    IF NOT FOUND THEN
        RETURN jsonb_build_object('success', false, 'message', 'Contribución no encontrada.');
    END IF;

    IF v_contrib.status = 'approved' THEN
        RETURN jsonb_build_object('success', true, 'idempotent', true, 'contribution_id', v_contrib.id);
    END IF;

    IF p_expected_version IS NOT NULL AND v_contrib.state_version <> p_expected_version THEN
        RETURN jsonb_build_object('success', false, 'code', 'VERSION_CONFLICT', 'current_version', v_contrib.state_version);
    END IF;

    UPDATE public.contributions
    SET status = 'approved',
        delta_q = COALESCE(p_delta_q, delta_q),
        evaluation_model_id = COALESCE(p_evaluation_model_id, evaluation_model_id),
        evaluated_at = NOW(),
        state_version = state_version + 1
    WHERE id = p_contribution_id;

    -- Incrementar contador de contribuciones del usuario si aplica
    IF v_contrib.user_id IS NOT NULL THEN
        UPDATE public.users
        SET contributions = COALESCE(contributions, 0) + 1
        WHERE id = v_contrib.user_id;
    END IF;

    RETURN jsonb_build_object(
        'success', true,
        'contribution_id', p_contribution_id,
        'delta_q', p_delta_q,
        'state_version', v_contrib.state_version + 1
    );
END;
$function$;

CREATE OR REPLACE FUNCTION public.atomic_claim_paypal_order(p_order_id text, p_user_id uuid DEFAULT NULL::uuid, p_amount numeric DEFAULT NULL::numeric, p_badge_type text DEFAULT NULL::text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_row public.paypal_payments%ROWTYPE;
  v_stale_threshold TIMESTAMPTZ := now() - INTERVAL '2 minutes';
BEGIN
  -- Bloqueo exclusivo a nivel de fila si la orden ya existe
  SELECT *
  INTO v_row
  FROM public.paypal_payments
  WHERE paypal_order_id = p_order_id
  FOR UPDATE;

  IF FOUND THEN
    -- Anti-IDOR a nivel de base de datos
    IF p_user_id IS NOT NULL AND v_row.user_id IS NOT NULL AND v_row.user_id <> p_user_id THEN
      RETURN jsonb_build_object(
        'claimed', false,
        'status', 'FORBIDDEN',
        'owner_id', v_row.user_id,
        'amount', v_row.amount
      );
    END IF;

    -- Ya capturada previamente (idempotencia)
    IF v_row.status = 'CAPTURED' THEN
      RETURN jsonb_build_object(
        'claimed', false,
        'status', 'CAPTURED',
        'owner_id', v_row.user_id,
        'amount', v_row.amount
      );
    END IF;

    -- Otra instancia la está procesando en este instante (lock vigente < 2 min)
    IF v_row.status = 'CAPTURING' AND COALESCE(v_row.updated_at, v_row.created_at, now()) > v_stale_threshold THEN
      RETURN jsonb_build_object(
        'claimed', false,
        'status', 'CAPTURING',
        'owner_id', v_row.user_id,
        'amount', v_row.amount
      );
    END IF;

    -- Reclamar transición atómica: CREATED / FAILED / CAPTURING-huérfano -> CAPTURING
    UPDATE public.paypal_payments
    SET
      status = 'CAPTURING',
      updated_at = now()
    WHERE paypal_order_id = p_order_id;

    RETURN jsonb_build_object(
      'claimed', true,
      'status', 'CAPTURING',
      'owner_id', v_row.user_id,
      'amount', v_row.amount
    );
  END IF;

  -- Si la fila no existía (p. ej. webhook recibido antes del registro local),
  -- intentar insertarla directamente en estado CAPTURING de forma atómica.
  IF p_amount IS NOT NULL AND p_amount > 0 THEN
    INSERT INTO public.paypal_payments (
      paypal_order_id,
      user_id,
      amount,
      badge_type,
      status,
      updated_at
    )
    VALUES (
      p_order_id,
      p_user_id,
      p_amount,
      p_badge_type,
      'CAPTURING',
      now()
    )
    ON CONFLICT (paypal_order_id) DO NOTHING
    RETURNING * INTO v_row;

    IF FOUND THEN
      RETURN jsonb_build_object(
        'claimed', true,
        'status', 'CAPTURING',
        'owner_id', v_row.user_id,
        'amount', v_row.amount
      );
    END IF;

    -- Otra instancia insertó la misma orden en el mismo microsegundo
    RETURN jsonb_build_object(
      'claimed', false,
      'status', 'CAPTURING',
      'owner_id', p_user_id,
      'amount', p_amount
    );
  END IF;

  -- Orden no registrada previamente y sin monto (capture-order sin fila previa):
  -- permitir continuar para que el backend consulte/capture contra PayPal.
  RETURN jsonb_build_object(
    'claimed', true,
    'status', 'UNTRACKED',
    'owner_id', p_user_id,
    'amount', NULL
  );
END;
$function$;

CREATE OR REPLACE FUNCTION public.atomic_complete_mcp_usage(p_usage_log_id uuid, p_output_json jsonb, p_duration_ms integer, p_input_json jsonb DEFAULT NULL::jsonb, p_platform_fee_cents integer DEFAULT NULL::integer, p_creator_earnings_cents integer DEFAULT NULL::integer)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_status TEXT;
  v_charge INTEGER;
BEGIN
  SELECT status, charge_cents
  INTO v_status, v_charge
  FROM public.mcp_usage_log
  WHERE id = p_usage_log_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RETURN jsonb_build_object('settled', false, 'current_status', 'not_found');
  END IF;

  IF v_status = 'pending' OR (v_status = 'success' AND COALESCE(v_charge, 0) = 0) THEN
    UPDATE public.mcp_usage_log
    SET status = 'success',
        output_json = p_output_json,
        duration_ms = p_duration_ms,
        input_json = COALESCE(p_input_json, input_json),
        platform_fee_cents = COALESCE(p_platform_fee_cents, platform_fee_cents),
        creator_earnings_cents = COALESCE(p_creator_earnings_cents, creator_earnings_cents),
        expires_at = NULL
    WHERE id = p_usage_log_id;

    RETURN jsonb_build_object('settled', true, 'current_status', 'success');
  END IF;

  RETURN jsonb_build_object('settled', false, 'current_status', v_status);
END;
$function$;

CREATE OR REPLACE FUNCTION public.atomic_create_escrow_hold(p_user_id uuid, p_amount numeric, p_rag_id text, p_description text, p_idempotency_key text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_hold    escrow_holds%ROWTYPE;
  v_credits NUMERIC;
BEGIN
  -- Paso 1: Comprobar idempotencia (lectura rápida sin bloqueo)
  IF p_idempotency_key IS NOT NULL THEN
    SELECT * INTO v_hold
      FROM escrow_holds
     WHERE idempotency_key = p_idempotency_key;

    IF FOUND THEN
      IF v_hold.status = 'settled' THEN
        RETURN jsonb_build_object('success', true, 'already_processed', true,
                                  'status', 'settled', 'hold', row_to_json(v_hold));
      ELSE
        RETURN jsonb_build_object('success', true, 'in_progress', true,
                                  'status', 'held', 'hold', row_to_json(v_hold));
      END IF;
    END IF;
  END IF;

  -- Paso 2: Bloquear la fila del usuario para débito seguro
  -- p_amount es CENTAVOS (entero) → se debita igual cantidad de credits.
  SELECT credits INTO v_credits FROM users WHERE id = p_user_id FOR UPDATE;
  IF v_credits < p_amount THEN
    RETURN jsonb_build_object('success', false, 'error', 'CRÉDITOS_INSUFICIENTES');
  END IF;
  UPDATE users SET credits = credits - p_amount WHERE id = p_user_id;

  -- Paso 3: Insertar el hold — ON CONFLICT protege la race condition entre dos requests simultáneos.
  -- amount y amount_cents quedan IGUALES (ambos en centavos).
  INSERT INTO escrow_holds (user_id, amount, amount_cents, status, expires_at, description, idempotency_key)
    VALUES (p_user_id, p_amount, p_amount::INTEGER,
            'held', NOW() + INTERVAL '5 minutes', p_description, p_idempotency_key)
  ON CONFLICT (idempotency_key) WHERE idempotency_key IS NOT NULL
    DO NOTHING
  RETURNING * INTO v_hold;

  -- Paso 4: Si DO NOTHING activó (carrera perdida), revertir débito y retornar hold existente
  IF v_hold IS NULL THEN
    UPDATE users SET credits = credits + p_amount WHERE id = p_user_id;
    SELECT * INTO v_hold FROM escrow_holds WHERE idempotency_key = p_idempotency_key;
    IF v_hold.status = 'settled' THEN
      RETURN jsonb_build_object('success', true, 'already_processed', true,
                                'status', 'settled', 'hold', row_to_json(v_hold));
    ELSE
      RETURN jsonb_build_object('success', true, 'in_progress', true,
                                'status', 'held', 'hold', row_to_json(v_hold));
    END IF;
  END IF;

  RETURN jsonb_build_object('success', true, 'already_processed', false, 'hold', row_to_json(v_hold));
END;
$function$;

CREATE OR REPLACE FUNCTION public.atomic_create_rag_aggregate(p_rag_node jsonb, p_rag_config jsonb DEFAULT '{}'::jsonb, p_tools jsonb DEFAULT '[]'::jsonb, p_skills jsonb DEFAULT '[]'::jsonb, p_data_sources jsonb DEFAULT '[]'::jsonb, p_mcp_tools jsonb DEFAULT '[]'::jsonb, p_eval_models jsonb DEFAULT '[]'::jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
    v_rag_id TEXT;
    v_creator_id UUID;
    v_config_id UUID;
    v_raw_slug TEXT;
    v_final_slug TEXT;
BEGIN
    v_rag_id := COALESCE(NULLIF(p_rag_node->>'id', ''), gen_random_uuid()::TEXT);
    v_creator_id := (p_rag_node->>'creator_id')::UUID;

    IF v_creator_id IS NULL THEN
        RAISE EXCEPTION 'creator_id es obligatorio para atomic_create_rag_aggregate';
    END IF;

    v_raw_slug := lower(regexp_replace(
        COALESCE(NULLIF(p_rag_node->>'slug', ''), NULLIF(p_rag_node->>'title', ''), v_rag_id),
        '[^a-zA-Z0-9]+',
        '-',
        'g'
    ));
    v_raw_slug := regexp_replace(v_raw_slug, '(^-+|-+$)', '', 'g');
    IF v_raw_slug = '' THEN
        v_raw_slug := 'rag-' || left(md5(v_rag_id), 6);
    END IF;

    IF EXISTS (SELECT 1 FROM public.rag_nodes WHERE slug = v_raw_slug AND id <> v_rag_id) THEN
        v_final_slug := v_raw_slug || '-' || substr(md5(random()::TEXT || v_rag_id), 1, 5);
    ELSE
        v_final_slug := v_raw_slug;
    END IF;

    -- 1. rag_nodes
    INSERT INTO public.rag_nodes (
        id, slug, creator_id, title, short_description, long_description,
        category, status, db_engine, storage_tier, license, pricing_model, price_per_call,
        size_bytes, node_count, embedding_model, inference_model,
        dimensions, top_k, entities, tags, tools, visibility,
        parent_rag_id, limitations, prompts, structured_description
    )
    VALUES (
        v_rag_id,
        v_final_slug,
        v_creator_id,
        COALESCE(p_rag_node->>'title', 'Untitled RAG'),
        p_rag_node->>'short_description',
        p_rag_node->>'long_description',
        p_rag_node->>'category',
        COALESCE(p_rag_node->>'status', 'online'),
        COALESCE(p_rag_node->>'db_engine', 'Neo4j'),
        COALESCE(NULLIF(p_rag_node->>'storage_tier', ''), 'byodb'),
        COALESCE(NULLIF(p_rag_node->>'license', ''), 'MIT'),
        COALESCE(NULLIF(p_rag_node->>'pricing_model', ''), 'free'),
        COALESCE((p_rag_node->>'price_per_call')::NUMERIC, 0),
        COALESCE((p_rag_node->>'size_bytes')::BIGINT, 0),
        COALESCE((p_rag_node->>'node_count')::INTEGER, 0),
        p_rag_node->>'embedding_model',
        p_rag_node->>'inference_model',
        (p_rag_node->>'dimensions')::INTEGER,
        (p_rag_node->>'top_k')::INTEGER,
        p_rag_node->>'entities',
        CASE WHEN p_rag_node ? 'tags' AND jsonb_typeof(p_rag_node->'tags') = 'array'
             THEN ARRAY(SELECT jsonb_array_elements_text(p_rag_node->'tags'))
             ELSE NULL END,
        CASE WHEN p_rag_node ? 'tools' AND jsonb_typeof(p_rag_node->'tools') = 'array'
             THEN ARRAY(SELECT jsonb_array_elements_text(p_rag_node->'tools'))
             ELSE NULL END,
        COALESCE(p_rag_node->>'visibility', 'public'),
        p_rag_node->>'parent_rag_id',
        p_rag_node->'limitations',
        p_rag_node->'prompts',
        p_rag_node->'structured_description'
    );

    -- 2. rag_configs
    INSERT INTO public.rag_configs (
        rag_id, inference_model, embedding_model, neo4j_uri, neo4j_user,
        neo4j_password_enc, neo4j_database, pinecone_api_key_enc, pinecone_index_host,
        benchmarks, advanced, privacy_mode, embedding_dimension, embedding_model_version,
        encryption_key_version
    )
    VALUES (
        v_rag_id,
        p_rag_config->>'inference_model',
        p_rag_config->>'embedding_model',
        p_rag_config->>'neo4j_uri',
        p_rag_config->>'neo4j_user',
        p_rag_config->>'neo4j_password_enc',
        p_rag_config->>'neo4j_database',
        p_rag_config->>'pinecone_api_key_enc',
        p_rag_config->>'pinecone_index_host',
        p_rag_config->'benchmarks',
        p_rag_config->'advanced',
        p_rag_config->>'privacy_mode',
        (p_rag_config->>'embedding_dimension')::INTEGER,
        p_rag_config->>'embedding_model_version',
        COALESCE((p_rag_config->>'encryption_key_version')::SMALLINT, 1)
    )
    RETURNING id INTO v_config_id;

    -- 3. tools
    IF p_tools IS NOT NULL AND jsonb_typeof(p_tools) = 'array' AND jsonb_array_length(p_tools) > 0 THEN
        INSERT INTO public.tools (rag_id, name, description, status, mcp_url, headers_enc)
        SELECT
            v_rag_id,
            elem->>'name',
            elem->>'description',
            COALESCE(elem->>'status', 'ACTIVE'),
            elem->>'mcp_url',
            elem->>'headers_enc'
        FROM jsonb_array_elements(p_tools) elem;
    END IF;

    -- 4. skills
    IF p_skills IS NOT NULL AND jsonb_typeof(p_skills) = 'array' AND jsonb_array_length(p_skills) > 0 THEN
        INSERT INTO public.skills (rag_id, name, description, content)
        SELECT
            v_rag_id,
            elem->>'name',
            elem->>'description',
            elem->>'content'
        FROM jsonb_array_elements(p_skills) elem;
    END IF;

    -- 5. data_sources
    IF p_data_sources IS NOT NULL AND jsonb_typeof(p_data_sources) = 'array' AND jsonb_array_length(p_data_sources) > 0 THEN
        INSERT INTO public.data_sources (
            rag_id, type, source_id, name, description, concepts,
            credibility, url, refresh_rate, jinja_template, status
        )
        SELECT
            v_rag_id,
            elem->>'type',
            elem->>'source_id',
            elem->>'name',
            elem->>'description',
            elem->>'concepts',
            (elem->>'credibility')::NUMERIC,
            elem->>'url',
            elem->>'refresh_rate',
            elem->>'jinja_template',
            COALESCE(elem->>'status', 'pending')
        FROM jsonb_array_elements(p_data_sources) elem;
    END IF;

    -- 6. rag_mcp_tools
    IF p_mcp_tools IS NOT NULL AND jsonb_typeof(p_mcp_tools) = 'array' AND jsonb_array_length(p_mcp_tools) > 0 THEN
        INSERT INTO public.rag_mcp_tools (rag_id, mcp_node_id, is_active)
        SELECT
            v_rag_id,
            (elem->>'mcp_node_id')::UUID,
            COALESCE((elem->>'is_active')::BOOLEAN, true)
        FROM jsonb_array_elements(p_mcp_tools) elem
        WHERE elem->>'mcp_node_id' IS NOT NULL
        ON CONFLICT DO NOTHING;
    END IF;

    -- 7. rag_evaluation_models
    IF p_eval_models IS NOT NULL AND jsonb_typeof(p_eval_models) = 'array' AND jsonb_array_length(p_eval_models) > 0 THEN
        INSERT INTO public.rag_evaluation_models (
            resource_id, resource_type, provider, model_name, api_key_enc
        )
        SELECT
            v_rag_id,
            COALESCE(elem->>'resource_type', 'rag'),
            elem->>'provider',
            elem->>'model_name',
            elem->>'api_key_enc'
        FROM jsonb_array_elements(p_eval_models) elem;
    END IF;

    -- 8. Incrementar contador rags_created del creador
    UPDATE public.users
    SET rags_created = COALESCE(rags_created, 0) + 1
    WHERE id = v_creator_id;

    RETURN jsonb_build_object(
        'success', true,
        'rag_id', v_rag_id,
        'slug', v_final_slug,
        'config_id', v_config_id
    );
END;
$function$;

CREATE OR REPLACE FUNCTION public.atomic_deduct_credits(p_user_id uuid, p_amount numeric)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_current_credits NUMERIC;
BEGIN
  SELECT credits INTO v_current_credits
  FROM public.users
  WHERE id = p_user_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RETURN jsonb_build_object('success', false, 'error', 'Usuario no encontrado');
  END IF;

  IF v_current_credits < p_amount THEN
    RAISE EXCEPTION 'CRÉDITOS_INSUFICIENTES: Saldo disponible % < requerido %', v_current_credits, p_amount;
  END IF;

  UPDATE public.users
  SET credits = credits - p_amount
  WHERE id = p_user_id;

  RETURN jsonb_build_object('success', true, 'deducted', p_amount);
END;
$function$;

CREATE OR REPLACE FUNCTION public.atomic_deposit(p_user_id uuid, p_amount integer, p_description text DEFAULT NULL::text)
 RETURNS SETOF transactions
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
    v_tx public.transactions;
BEGIN
    PERFORM id FROM public.users WHERE id = p_user_id FOR UPDATE;
    UPDATE public.users
    SET credits = COALESCE(credits, 0) + p_amount
    WHERE id = p_user_id;
    INSERT INTO public.transactions (user_id, type, amount, description)
    VALUES (p_user_id, 'deposit', p_amount, COALESCE(p_description, 'Depósito de ' || p_amount || ' créditos'))
    RETURNING * INTO v_tx;
    RETURN NEXT v_tx;
END;
$function$;

CREATE OR REPLACE FUNCTION public.atomic_direct_mcp_charge(p_consumer_user_id uuid, p_mcp_node_id uuid, p_amount integer, p_description text DEFAULT 'Consumo directo de herramienta MCP'::text)
 RETURNS uuid
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_consumer_credits NUMERIC;
  v_balance_after NUMERIC;
  v_usage_log_id UUID;
  v_platform_fee INTEGER;
  v_creator_earnings INTEGER;
BEGIN
  IF p_amount IS NULL OR p_amount < 0 THEN
    RAISE EXCEPTION 'INVALID_AMOUNT: El monto de cobro MCP debe ser >= 0';
  END IF;

  SELECT credits INTO v_consumer_credits
  FROM public.users
  WHERE id = p_consumer_user_id
  FOR UPDATE;

  IF v_consumer_credits IS NULL THEN
    RAISE EXCEPTION 'Usuario consumidor no encontrado';
  END IF;

  IF v_consumer_credits < p_amount THEN
    RAISE EXCEPTION 'INSUFFICIENT_CONSUMER_FUNDS: Saldo insuficiente para ejecutar esta herramienta MCP';
  END IF;

  v_platform_fee := ROUND(p_amount * 0.1)::INTEGER;
  v_creator_earnings := p_amount - v_platform_fee;

  INSERT INTO public.mcp_usage_log (
    mcp_node_id,
    caller_rag_id,
    caller_user_id,
    status,
    charge_cents,
    platform_fee_cents,
    creator_earnings_cents,
    expires_at
  )
  VALUES (
    p_mcp_node_id,
    NULL,
    p_consumer_user_id,
    CASE WHEN p_amount > 0 THEN 'pending' ELSE 'success' END,
    p_amount,
    v_platform_fee,
    v_creator_earnings,
    CASE WHEN p_amount > 0 THEN NOW() + INTERVAL '2 minutes' ELSE NULL END
  )
  RETURNING id INTO v_usage_log_id;

  IF p_amount > 0 THEN
    UPDATE public.users
    SET credits = credits - p_amount
    WHERE id = p_consumer_user_id
    RETURNING credits INTO v_balance_after;

    INSERT INTO public.transactions (
      user_id, type, amount, balance_after, description, reference_id,
      resource_type, resource_id, platform_fee_cents, creator_earnings_cents
    )
    VALUES (
      p_consumer_user_id, 'mcp_debit', p_amount, v_balance_after, p_description, v_usage_log_id,
      'mcp', p_mcp_node_id::TEXT, v_platform_fee, v_creator_earnings
    );
  END IF;

  RETURN v_usage_log_id;
END;
$function$;

CREATE OR REPLACE FUNCTION public.atomic_enqueue_ingestion_outbox(p_rag_id text, p_data_source_id uuid, p_target_engine text, p_operation text, p_chunks jsonb DEFAULT '[]'::jsonb, p_payload jsonb DEFAULT '{}'::jsonb, p_idempotency_key text DEFAULT NULL::text, p_embedding_dimension integer DEFAULT NULL::integer, p_embedding_model_version text DEFAULT NULL::text, p_is_final_batch boolean DEFAULT true)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
    v_inserted_chunks INTEGER := 0;
    v_outbox_id UUID;
    v_idemp TEXT := COALESCE(NULLIF(p_idempotency_key, ''), 'rag-sync-' || p_rag_id || '-' || COALESCE(p_data_source_id::TEXT, gen_random_uuid()::TEXT));
BEGIN
    IF p_target_engine NOT IN ('neo4j', 'pinecone') THEN
        RETURN jsonb_build_object('success', false, 'message', 'target_engine inválido.');
    END IF;

    -- 1. Registrar hashes SHA-256 deduplicados
    IF p_chunks IS NOT NULL AND jsonb_typeof(p_chunks) = 'array' AND jsonb_array_length(p_chunks) > 0 THEN
        WITH ins AS (
            INSERT INTO public.rag_chunk_hashes (
                rag_id, data_source_id, content_hash, vector_id,
                embedding_dimension, embedding_model_version
            )
            SELECT
                p_rag_id,
                p_data_source_id,
                (elem->>'content_hash')::CHAR(64),
                elem->>'vector_id',
                COALESCE((elem->>'embedding_dimension')::INTEGER, p_embedding_dimension),
                COALESCE(elem->>'embedding_model_version', p_embedding_model_version)
            FROM jsonb_array_elements(p_chunks) elem
            WHERE elem->>'content_hash' IS NOT NULL
              AND length(elem->>'content_hash') = 64
            ON CONFLICT (rag_id, content_hash) DO NOTHING
            RETURNING 1
        )
        SELECT COUNT(*) INTO v_inserted_chunks FROM ins;
    END IF;

    -- 2. Encolar evento en rag_sync_outbox
    INSERT INTO public.rag_sync_outbox (
        rag_id, data_source_id, target_engine, operation,
        payload, idempotency_key, status
    )
    VALUES (
        p_rag_id, p_data_source_id, p_target_engine, p_operation,
        COALESCE(p_payload, '{}'::jsonb), v_idemp, 'pending'
    )
    ON CONFLICT (idempotency_key) DO UPDATE
    SET updated_at = NOW()
    RETURNING id INTO v_outbox_id;

    -- 3. Estado de la fuente: 'uploading' (heartbeat) mientras no sea el lote final,
    --    'syncing' solo cuando p_is_final_batch = true (commit).
    IF p_data_source_id IS NOT NULL THEN
        IF p_is_final_batch THEN
            UPDATE public.data_sources
            SET status = 'syncing',
                chunk_count = COALESCE(chunk_count, 0) + v_inserted_chunks,
                updated_at = NOW()
            WHERE id = p_data_source_id;
        ELSE
            UPDATE public.data_sources
            SET status = 'uploading',
                chunk_count = COALESCE(chunk_count, 0) + v_inserted_chunks,
                updated_at = NOW()
            WHERE id = p_data_source_id;
        END IF;
    END IF;

    -- 4. Bloquear dimensión de embeddings en rag_configs si aún no estaba fijada
    IF p_embedding_dimension IS NOT NULL THEN
        UPDATE public.rag_configs
        SET embedding_dimension = COALESCE(embedding_dimension, p_embedding_dimension),
            embedding_model_version = COALESCE(embedding_model_version, p_embedding_model_version),
            embedding_locked_at = COALESCE(embedding_locked_at, NOW()),
            updated_at = NOW()
        WHERE rag_id = p_rag_id;
    END IF;

    RETURN jsonb_build_object(
        'success', true,
        'outbox_id', v_outbox_id,
        'inserted_chunks', v_inserted_chunks
    );
END;
$function$;

CREATE OR REPLACE FUNCTION public.atomic_execute_utility_decision(p_decision_id uuid, p_actor_user_id uuid DEFAULT NULL::uuid, p_expected_version integer DEFAULT NULL::integer, p_idempotency_key text DEFAULT NULL::text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
    v_decision RECORD;
    v_ledger RECORD;
    v_target_ux_state TEXT;
    v_restore_payload JSONB;
BEGIN
    SELECT * INTO v_decision
    FROM public.utility_decisions
    WHERE id = p_decision_id
    FOR UPDATE;

    IF NOT FOUND THEN
        RETURN jsonb_build_object('success', false, 'message', 'Decisión de utilidad no encontrada.');
    END IF;

    IF v_decision.status = 'executed' THEN
        RETURN jsonb_build_object('success', true, 'idempotent', true, 'decision_id', v_decision.id);
    END IF;

    IF v_decision.status <> 'suggested' THEN
        RETURN jsonb_build_object('success', false, 'message', 'La decisión no está en estado suggested.');
    END IF;

    IF p_expected_version IS NOT NULL AND v_decision.state_version <> p_expected_version THEN
        RETURN jsonb_build_object('success', false, 'code', 'VERSION_CONFLICT', 'current_version', v_decision.state_version);
    END IF;

    v_target_ux_state := CASE v_decision.action
        WHEN 'consolidate' THEN 'confirmed'
        WHEN 'promote' THEN 'confirmed'
        WHEN 'prune' THEN 'pruned'
        WHEN 'discard' THEN 'pruned'
        ELSE 'flagged'
    END;

    -- Bloquear entrada del ledger si existe
    SELECT * INTO v_ledger
    FROM public.utility_ledger_entries
    WHERE (v_decision.ledger_entry_id IS NOT NULL AND id = v_decision.ledger_entry_id)
       OR (rag_id = v_decision.rag_id AND item_type = v_decision.item_type AND item_id = v_decision.item_id)
    LIMIT 1
    FOR UPDATE;

    v_restore_payload := COALESCE(v_decision.restore_payload, '{}'::jsonb) ||
        jsonb_build_object('ux_state_before', COALESCE(v_ledger.ux_state, 'untested'));

    IF FOUND THEN
        UPDATE public.utility_ledger_entries
        SET ux_state = v_target_ux_state,
            state_version = state_version + 1,
            updated_at = NOW()
        WHERE id = v_ledger.id;
    END IF;

    UPDATE public.utility_decisions
    SET status = 'executed',
        ledger_entry_id = COALESCE(ledger_entry_id, v_ledger.id),
        actor_user_id = COALESCE(p_actor_user_id, actor_user_id),
        idempotency_key = COALESCE(idempotency_key, p_idempotency_key),
        restore_payload = v_restore_payload,
        executed_at = NOW(),
        state_version = state_version + 1
    WHERE id = p_decision_id;

    RETURN jsonb_build_object(
        'success', true,
        'decision_id', p_decision_id,
        'ledger_entry_id', v_ledger.id,
        'new_ux_state', v_target_ux_state,
        'state_version', v_decision.state_version + 1
    );
END;
$function$;

CREATE OR REPLACE FUNCTION public.atomic_expansion_reward(p_user_id uuid, p_amount integer, p_confirmation_id uuid, p_description text DEFAULT NULL::text)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_user_id UUID;
BEGIN
  SELECT id INTO v_user_id FROM public.users WHERE id = p_user_id FOR UPDATE;

  IF v_user_id IS NULL THEN
    RAISE EXCEPTION 'Usuario no encontrado';
  END IF;

  UPDATE public.users SET credits = COALESCE(credits, 0) + p_amount WHERE id = p_user_id;

  INSERT INTO public.transactions (user_id, type, amount, description, reference_id, resource_type)
  VALUES (p_user_id, 'expansion_reward', p_amount,
          COALESCE(p_description, 'Recompensa por dato confirmado'),
          p_confirmation_id, 'knowledge_item');
EXCEPTION WHEN unique_violation THEN
  RETURN;  -- idempotencia: ya se pagó esta confirmación
END; $function$;

CREATE OR REPLACE FUNCTION public.atomic_increment_rag_storage_usage(p_rag_id text, p_bytes_delta bigint DEFAULT 0, p_nodes_delta integer DEFAULT 0)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
    v_new_bytes BIGINT;
    v_new_nodes INTEGER;
BEGIN
    UPDATE public.rag_nodes
       SET size_bytes = GREATEST(0, COALESCE(size_bytes, 0) + COALESCE(p_bytes_delta, 0)),
           node_count = GREATEST(0, COALESCE(node_count, 0) + COALESCE(p_nodes_delta, 0)),
           updated_at = NOW()
     WHERE id = p_rag_id
     RETURNING size_bytes, node_count INTO v_new_bytes, v_new_nodes;

    IF NOT FOUND THEN
        RETURN jsonb_build_object('updated', false, 'rag_id', p_rag_id);
    END IF;

    RETURN jsonb_build_object(
        'updated', true,
        'rag_id', p_rag_id,
        'size_bytes', v_new_bytes,
        'node_count', v_new_nodes
    );
END;
$function$;

CREATE OR REPLACE FUNCTION public.atomic_lock_campaign_funds(p_creator_id uuid, p_amount numeric, p_campaign_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
    v_campaign RECORD;
    v_current_credits NUMERIC;
    v_balance_after NUMERIC;
    v_tx_id UUID;
BEGIN
    IF p_amount IS NULL OR p_amount <= 0 THEN
        RETURN jsonb_build_object('success', false, 'message', 'El monto a bloquear debe ser mayor a 0.');
    END IF;

    -- 1. Bloquear fila de campaña primero para evitar doble bloqueo concurrente
    SELECT id, rag_id, creator_id, status, locked_pool, prize_pool, start_date, end_date
    INTO v_campaign
    FROM public.campaigns
    WHERE id = p_campaign_id
    FOR UPDATE;

    IF NOT FOUND THEN
        RETURN jsonb_build_object('success', false, 'message', 'La campaña no existe.');
    END IF;

    IF COALESCE(v_campaign.locked_pool, 0) > 0 THEN
        RETURN jsonb_build_object('success', false, 'message', 'Los fondos de esta campaña ya fueron bloqueados.');
    END IF;

    -- 2. Bloquear fila de usuario creador
    SELECT credits INTO v_current_credits
    FROM public.users
    WHERE id = p_creator_id
    FOR UPDATE;

    IF NOT FOUND THEN
        RETURN jsonb_build_object('success', false, 'message', 'Usuario no encontrado.');
    END IF;

    IF COALESCE(v_current_credits, 0) < p_amount THEN
        RETURN jsonb_build_object('success', false, 'message', 'Créditos insuficientes.');
    END IF;

    -- 3. Descontar créditos al creador
    UPDATE public.users
    SET credits = credits - p_amount
    WHERE id = p_creator_id
    RETURNING credits INTO v_balance_after;

    -- 4. Registrar asiento de bloqueo con reference_id único
    INSERT INTO public.transactions (
        user_id, amount, balance_after, type, description,
        reference_id, resource_type, resource_id
    )
    VALUES (
        p_creator_id, -p_amount, v_balance_after, 'campaign_lock',
        'Bloqueo de fondos para campaña ID: ' || p_campaign_id,
        p_campaign_id, 'rag', v_campaign.rag_id
    )
    RETURNING id INTO v_tx_id;

    -- 5. Actualizar pool bloqueado, estado y state_version
    UPDATE public.campaigns
    SET locked_pool = p_amount,
        status = CASE
            WHEN NOW() >= start_date AND NOW() <= end_date THEN 'active'
            WHEN NOW() < start_date THEN 'scheduled'
            ELSE 'ended'
        END,
        state_version = state_version + 1,
        updated_at = NOW()
    WHERE id = p_campaign_id;

    RETURN jsonb_build_object('success', true, 'transaction_id', v_tx_id, 'balance_after', v_balance_after);
EXCEPTION WHEN unique_violation THEN
    RETURN jsonb_build_object('success', false, 'message', 'Bloqueo duplicado detectado para esta campaña.');
END;
$function$;

CREATE OR REPLACE FUNCTION public.atomic_mcp_charge(p_rag_owner_id uuid, p_rag_id text, p_mcp_node_id uuid, p_amount integer, p_description text DEFAULT 'Consumo de herramienta MCP'::text)
 RETURNS uuid
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_owner_credits NUMERIC;
  v_balance_after NUMERIC;
  v_usage_log_id UUID;
  v_platform_fee INTEGER;
  v_creator_earnings INTEGER;
BEGIN
  IF p_amount IS NULL OR p_amount < 0 THEN
    RAISE EXCEPTION 'INVALID_AMOUNT: El monto de cobro MCP debe ser >= 0';
  END IF;

  SELECT credits INTO v_owner_credits
  FROM public.users
  WHERE id = p_rag_owner_id
  FOR UPDATE;

  IF v_owner_credits IS NULL THEN
    RAISE EXCEPTION 'Propietario del RAG Node no encontrado';
  END IF;

  IF v_owner_credits < p_amount THEN
    RAISE EXCEPTION 'INSUFFICIENT_RAG_OWNER_FUNDS: El propietario del RAG Node no posee saldo suficiente para ejecutar esta herramienta MCP';
  END IF;

  v_platform_fee := ROUND(p_amount * 0.1)::INTEGER;
  v_creator_earnings := p_amount - v_platform_fee;

  INSERT INTO public.mcp_usage_log (
    mcp_node_id,
    caller_rag_id,
    caller_user_id,
    status,
    charge_cents,
    platform_fee_cents,
    creator_earnings_cents,
    expires_at
  )
  VALUES (
    p_mcp_node_id,
    p_rag_id,
    p_rag_owner_id,
    CASE WHEN p_amount > 0 THEN 'pending' ELSE 'success' END,
    p_amount,
    v_platform_fee,
    v_creator_earnings,
    CASE WHEN p_amount > 0 THEN NOW() + INTERVAL '2 minutes' ELSE NULL END
  )
  RETURNING id INTO v_usage_log_id;

  IF p_amount > 0 THEN
    UPDATE public.users
    SET credits = credits - p_amount
    WHERE id = p_rag_owner_id
    RETURNING credits INTO v_balance_after;

    INSERT INTO public.transactions (
      user_id, type, amount, balance_after, description, reference_id,
      resource_type, resource_id, platform_fee_cents, creator_earnings_cents
    )
    VALUES (
      p_rag_owner_id, 'mcp_debit', p_amount, v_balance_after, p_description, v_usage_log_id,
      'mcp', p_mcp_node_id::TEXT, v_platform_fee, v_creator_earnings
    );
  END IF;

  RETURN v_usage_log_id;
END;
$function$;

CREATE OR REPLACE FUNCTION public.atomic_mcp_payout(p_creator_id uuid, p_amount integer, p_description text, p_usage_log_id uuid)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_mcp_node_id UUID;
  v_status TEXT;
  v_balance_after NUMERIC;
BEGIN
  IF p_amount IS NULL OR p_amount <= 0 THEN
    RETURN;
  END IF;

  SELECT mcp_node_id, status
  INTO v_mcp_node_id, v_status
  FROM public.mcp_usage_log
  WHERE id = p_usage_log_id
  FOR UPDATE;

  IF v_status IS DISTINCT FROM 'success' THEN
    RETURN;
  END IF;

  PERFORM 1
  FROM public.users
  WHERE id = p_creator_id
  FOR UPDATE;

  UPDATE public.users
  SET credits = COALESCE(credits, 0) + p_amount
  WHERE id = p_creator_id
  RETURNING credits INTO v_balance_after;

  INSERT INTO public.transactions (
    user_id, type, amount, balance_after, description, reference_id,
    resource_type, resource_id, platform_fee_cents, creator_earnings_cents
  )
  VALUES (
    p_creator_id,
    'mcp_credit',
    p_amount,
    v_balance_after,
    p_description,
    p_usage_log_id,
    'mcp',
    v_mcp_node_id::TEXT,
    0,
    p_amount
  );
EXCEPTION WHEN unique_violation THEN
  RETURN;
END;
$function$;

CREATE OR REPLACE FUNCTION public.atomic_mcp_refund(p_usage_log_id uuid, p_error_message text)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_log RECORD;
  v_balance_after NUMERIC;
BEGIN
  SELECT * INTO v_log
  FROM public.mcp_usage_log
  WHERE id = p_usage_log_id
  FOR UPDATE;

  IF v_log IS NULL THEN
    RAISE EXCEPTION 'Log de uso no encontrado';
  END IF;

  IF v_log.status NOT IN ('pending', 'error', 'timeout') THEN
    RETURN;
  END IF;

  UPDATE public.mcp_usage_log
  SET status = 'refunded',
      error_message = p_error_message,
      expires_at = NULL
  WHERE id = p_usage_log_id;

  IF COALESCE(v_log.charge_cents, 0) > 0 THEN
    PERFORM 1
    FROM public.users
    WHERE id = v_log.caller_user_id
    FOR UPDATE;

    UPDATE public.users
    SET credits = COALESCE(credits, 0) + v_log.charge_cents
    WHERE id = v_log.caller_user_id
    RETURNING credits INTO v_balance_after;

    INSERT INTO public.transactions (
      user_id, type, amount, balance_after, description, reference_id,
      resource_type, resource_id, platform_fee_cents, creator_earnings_cents
    )
    VALUES (
      v_log.caller_user_id,
      'mcp_refund',
      v_log.charge_cents,
      v_balance_after,
      'Reembolso por fallo en herramienta MCP: ' || COALESCE(p_error_message, ''),
      p_usage_log_id,
      'mcp',
      v_log.mcp_node_id::TEXT,
      0,
      0
    );
  END IF;
EXCEPTION WHEN unique_violation THEN
  RETURN;
END;
$function$;

CREATE OR REPLACE FUNCTION public.atomic_refund_credits(p_user_id uuid, p_amount numeric)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
BEGIN
  UPDATE public.users
  SET credits = credits + p_amount
  WHERE id = p_user_id;

  RETURN jsonb_build_object('success', true, 'refunded', p_amount);
END;
$function$;

CREATE OR REPLACE FUNCTION public.atomic_refund_escrow_hold(p_hold_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
    v_hold    public.escrow_holds%ROWTYPE;
    v_amount  NUMERIC;
BEGIN
    SELECT * INTO v_hold
    FROM public.escrow_holds
    WHERE id = p_hold_id AND status = 'held'
    FOR UPDATE;

    IF NOT FOUND THEN
        RETURN jsonb_build_object('success', false, 'message', 'Hold no encontrado o ya no está en estado held');
    END IF;

    v_amount := v_hold.amount;

    UPDATE public.users SET credits = credits + v_amount WHERE id = v_hold.user_id;

    UPDATE public.escrow_holds
    SET status = 'expired_refunded',
        settled_at = NOW(),
        description = COALESCE(description, 'Escrow') || ' — expirado y reembolsado automáticamente'
    WHERE id = p_hold_id;

    INSERT INTO public.transactions (user_id, type, amount, description)
    VALUES (v_hold.user_id, 'refund', v_amount,
            'Reembolso automático de escrow expirado (ID: ' || p_hold_id::TEXT || ')');

    RETURN jsonb_build_object('success', true, 'refunded', v_amount, 'user_id', v_hold.user_id);
END;
$function$;

CREATE OR REPLACE FUNCTION public.atomic_release_paypal_order(p_order_id text, p_new_status text DEFAULT 'CREATED'::text)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
BEGIN
  IF p_new_status NOT IN ('CREATED', 'FAILED') THEN
    p_new_status := 'CREATED';
  END IF;

  UPDATE public.paypal_payments
  SET
    status = p_new_status,
    updated_at = now()
  WHERE paypal_order_id = p_order_id
    AND status = 'CAPTURING';
END;
$function$;

CREATE OR REPLACE FUNCTION public.atomic_remove_rag_prompt(p_rag_id text, p_prompt_id text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
    v_current_prompts JSONB;
    v_new_prompts JSONB;
BEGIN
    IF p_rag_id IS NULL OR btrim(p_rag_id) = '' OR p_prompt_id IS NULL OR btrim(p_prompt_id) = '' THEN
        RAISE EXCEPTION 'INVALID_PARAMS: p_rag_id y p_prompt_id son obligatorios';
    END IF;

    SELECT prompts
    INTO v_current_prompts
    FROM public.rag_nodes
    WHERE id = p_rag_id
    FOR UPDATE;

    IF NOT FOUND THEN
        RAISE EXCEPTION 'RAG_NOT_FOUND: Nodo RAG no encontrado (%)', p_rag_id;
    END IF;

    IF v_current_prompts IS NULL OR jsonb_typeof(v_current_prompts) <> 'array' THEN
        v_new_prompts := '[]'::jsonb;
    ELSE
        SELECT COALESCE(jsonb_agg(elem ORDER BY ord), '[]'::jsonb)
        INTO v_new_prompts
        FROM jsonb_array_elements(v_current_prompts) WITH ORDINALITY AS t(elem, ord)
        WHERE COALESCE(elem->>'id', '') <> p_prompt_id;
    END IF;

    UPDATE public.rag_nodes
    SET prompts = v_new_prompts
    WHERE id = p_rag_id;

    RETURN v_new_prompts;
END;
$function$;

CREATE OR REPLACE FUNCTION public.atomic_settle_campaign(p_campaign_id uuid, p_distributions jsonb, p_creator_id uuid, p_refund numeric, p_idempotency_key text DEFAULT NULL::text, p_strategy text DEFAULT 'delta_q_proportional_dust_refund'::text, p_settled_by uuid DEFAULT NULL::uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
    v_campaign RECORD;
    v_existing_ledger RECORD;
    v_dist_item JSONB;
    v_user_id UUID;
    v_amount NUMERIC;
    v_balance_after NUMERIC;
    v_planned_distributed NUMERIC := 0;
    v_sum_distributed NUMERIC := 0;
    v_refund NUMERIC := GREATEST(0, COALESCE(p_refund, 0));
    v_idempotency_key TEXT := COALESCE(NULLIF(p_idempotency_key, ''), 'campaign-settle-' || p_campaign_id::TEXT);
    v_settlement_id UUID;
    v_lock_user_ids UUID[];
    v_lock_uid UUID;
BEGIN
    -- 0. Idempotencia rápida vía campaign_settlement_ledger
    SELECT id, total_distributed, creator_refund
    INTO v_existing_ledger
    FROM public.campaign_settlement_ledger
    WHERE campaign_id = p_campaign_id OR idempotency_key = v_idempotency_key
    LIMIT 1;

    IF FOUND THEN
        RETURN jsonb_build_object(
            'success', true,
            'idempotent', true,
            'settlement_id', v_existing_ledger.id,
            'total_distributed', v_existing_ledger.total_distributed,
            'creator_refund', v_existing_ledger.creator_refund
        );
    END IF;

    -- 1. Bloquear campaña y aceptar active, scheduled, evaluating, settling
    SELECT id, rag_id, creator_id, locked_pool, status
    INTO v_campaign
    FROM public.campaigns
    WHERE id = p_campaign_id
      AND status IN ('active', 'scheduled', 'evaluating', 'settling')
    FOR UPDATE;

    IF NOT FOUND THEN
        RETURN jsonb_build_object('success', false, 'message', 'La campaña no está en estado liquidable o ya fue liquidada.');
    END IF;

    -- 2. Validar conservación de fondos (sum + refund <= locked_pool) antes de mutar saldos
    IF p_distributions IS NOT NULL AND jsonb_typeof(p_distributions) = 'array' THEN
        SELECT COALESCE(SUM(GREATEST(0, COALESCE((elem->>'amount')::NUMERIC, 0))), 0)
        INTO v_planned_distributed
        FROM jsonb_array_elements(p_distributions) elem;
    END IF;

    IF (v_planned_distributed + v_refund) > COALESCE(v_campaign.locked_pool, 0) THEN
        RETURN jsonb_build_object(
            'success', false,
            'message', format(
                'Violación de conservación de fondos: distribuido (%s) + reembolso (%s) excede locked_pool (%s).',
                v_planned_distributed, v_refund, v_campaign.locked_pool
            )
        );
    END IF;

    -- 3. Adquirir locks FOR UPDATE en public.users en orden determinístico (id ASC) para prevenir deadlocks
    SELECT ARRAY(
        SELECT DISTINCT uid
        FROM (
            SELECT p_creator_id AS uid
            UNION ALL
            SELECT (elem->>'user_id')::UUID AS uid
            FROM jsonb_array_elements(COALESCE(p_distributions, '[]'::jsonb)) elem
            WHERE (elem->>'user_id') IS NOT NULL
        ) u
        WHERE uid IS NOT NULL
        ORDER BY uid ASC
    ) INTO v_lock_user_ids;

    FOREACH v_lock_uid IN ARRAY v_lock_user_ids LOOP
        PERFORM 1 FROM public.users WHERE id = v_lock_uid FOR UPDATE;
    END LOOP;

    -- 4. Insertar registro inmutable en campaign_settlement_ledger
    INSERT INTO public.campaign_settlement_ledger (
        campaign_id, idempotency_key, strategy_used, locked_pool_before,
        total_distributed, creator_refund, distributions_snapshot, settled_by
    )
    VALUES (
        p_campaign_id, v_idempotency_key, COALESCE(p_strategy, 'delta_q_proportional_dust_refund'),
        v_campaign.locked_pool, v_planned_distributed, v_refund,
        COALESCE(p_distributions, '[]'::jsonb), p_settled_by
    )
    RETURNING id INTO v_settlement_id;

    -- 5. Acreditar recompensas a contribuidores
    IF p_distributions IS NOT NULL AND jsonb_typeof(p_distributions) = 'array' THEN
        FOR v_dist_item IN SELECT * FROM jsonb_array_elements(p_distributions) LOOP
            v_user_id := (v_dist_item->>'user_id')::UUID;
            v_amount := COALESCE((v_dist_item->>'amount')::NUMERIC, 0);

            IF v_user_id IS NOT NULL AND v_amount > 0 THEN
                UPDATE public.users
                SET credits = COALESCE(credits, 0) + v_amount
                WHERE id = v_user_id
                RETURNING credits INTO v_balance_after;

                INSERT INTO public.transactions (
                    user_id, type, amount, balance_after, description,
                    reference_id, resource_type, resource_id
                )
                VALUES (
                    v_user_id, 'campaign_payout', v_amount, v_balance_after,
                    'Recompensa por contribución a campaña ID: ' || p_campaign_id,
                    v_settlement_id, 'rag', v_campaign.rag_id
                );

                v_sum_distributed := v_sum_distributed + v_amount;
            END IF;
        END LOOP;
    END IF;

    -- 6. Reembolsar remanente al creador
    IF v_refund > 0 AND p_creator_id IS NOT NULL THEN
        UPDATE public.users
        SET credits = COALESCE(credits, 0) + v_refund
        WHERE id = p_creator_id
        RETURNING credits INTO v_balance_after;

        INSERT INTO public.transactions (
            user_id, type, amount, balance_after, description,
            reference_id, resource_type, resource_id
        )
        VALUES (
            p_creator_id, 'campaign_refund', v_refund, v_balance_after,
            'Reembolso de excedente de campaña ID: ' || p_campaign_id,
            v_settlement_id, 'rag', v_campaign.rag_id
        );
    END IF;

    -- 7. Marcar contribuciones aprobadas aún no liquidadas (regla anti-doble-pago CU04/CU14)
    UPDATE public.contributions
    SET reward_settled_at = NOW(),
        settlement_id = v_settlement_id,
        state_version = state_version + 1
    WHERE campaign_id = p_campaign_id
      AND status = 'approved'
      AND reward_settled_at IS NULL;

    -- 8. Cerrar campaña definitivamente
    UPDATE public.campaigns
    SET locked_pool = 0,
        status = 'ended',
        settled_at = NOW(),
        state_version = state_version + 1,
        updated_at = NOW()
    WHERE id = p_campaign_id;

    -- 9. Emitir evento financiero al outbox
    INSERT INTO public.financial_events_outbox (
        event_type, aggregate_type, aggregate_id, idempotency_key, payload
    )
    VALUES (
        'CAMPAIGN_SETTLED', 'campaign', p_campaign_id::TEXT,
        'evt-campaign-settle-' || v_settlement_id::TEXT,
        jsonb_build_object(
            'campaign_id', p_campaign_id,
            'settlement_id', v_settlement_id,
            'rag_id', v_campaign.rag_id,
            'total_distributed', v_sum_distributed,
            'creator_refund', v_refund
        )
    )
    ON CONFLICT (idempotency_key) DO NOTHING;

    RETURN jsonb_build_object(
        'success', true,
        'settlement_id', v_settlement_id,
        'total_distributed', v_sum_distributed,
        'creator_refund', v_refund
    );
END;
$function$;

CREATE OR REPLACE FUNCTION public.atomic_settle_chat_escrow_with_fee(p_escrow_id uuid, p_real_cost_cents integer, p_rag_id text, p_platform_fee_cents integer DEFAULT 0, p_response_payload jsonb DEFAULT NULL::jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_consumer_id UUID;
  v_estimated_cents INTEGER;
  v_refund_cents INTEGER;
  v_creator_id UUID;
BEGIN
  SELECT user_id, amount_cents, (SELECT creator_id FROM rag_nodes WHERE id = p_rag_id)
  INTO v_consumer_id, v_estimated_cents, v_creator_id
  FROM escrow_holds
  WHERE id = p_escrow_id AND status = 'held'
  FOR UPDATE;

  IF NOT FOUND THEN
    RETURN jsonb_build_object('success', false, 'error', 'Escrow not found or already settled');
  END IF;

  v_refund_cents := v_estimated_cents - p_real_cost_cents;

  -- Refund consumer (sobrante estimado - real) en centavos
  UPDATE users SET credits = credits + v_refund_cents WHERE id = v_consumer_id;

  -- Credit creator earnings (net of platform fee) en centavos
  UPDATE users SET credits = credits + (p_real_cost_cents - p_platform_fee_cents) WHERE id = v_creator_id;

  -- Mark escrow as settled + cachear response_payload para retries idempotentes
  UPDATE escrow_holds
  SET status = 'settled', settled_at = now(),
      response_payload = COALESCE(p_response_payload, response_payload)
  WHERE id = p_escrow_id;

  -- Record transaction (polimórfico: resource_id/resource_type='rag',
  -- reference_id = p_escrow_id en ambas filas, sin columnas legacy)
  INSERT INTO transactions (user_id, type, amount, platform_fee_cents, creator_earnings_cents, resource_id, resource_type, reference_id, description)
  VALUES
    (v_consumer_id, 'consumption', -p_real_cost_cents, p_platform_fee_cents, p_real_cost_cents - p_platform_fee_cents, p_rag_id, 'rag', p_escrow_id, 'Chat consumption'),
    (v_creator_id, 'creator_earnings', p_real_cost_cents - p_platform_fee_cents, 0, 0, p_rag_id, 'rag', p_escrow_id, 'Chat earnings');

  RETURN jsonb_build_object(
    'success', true,
    'consumer_id', v_consumer_id,
    'real_cost_cents', p_real_cost_cents,
    'refund_cents', v_refund_cents,
    'platform_fee_cents', p_platform_fee_cents,
    'creator_earnings_cents', p_real_cost_cents - p_platform_fee_cents
  );
END;
$function$;

CREATE OR REPLACE FUNCTION public.atomic_settle_paypal_order(p_order_id text, p_capture_id text, p_user_id uuid, p_amount numeric, p_badge_type text DEFAULT NULL::text, p_idempotency_key text DEFAULT NULL::text, p_gateway_payload jsonb DEFAULT '{}'::jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
    v_payment RECORD;
    v_amount_cents BIGINT;
    v_balance_after NUMERIC;
    v_tx_id UUID;
    v_idemp TEXT := COALESCE(NULLIF(p_idempotency_key, ''), 'paypal-settle-' || p_order_id);
BEGIN
    IF p_order_id IS NULL OR p_user_id IS NULL OR p_amount IS NULL OR p_amount <= 0 THEN
        RETURN jsonb_build_object('success', false, 'message', 'Parámetros inválidos para liquidación PayPal.');
    END IF;

    v_amount_cents := ROUND(p_amount * 100)::BIGINT;

    -- 1. Bloquear orden PayPal si existe
    SELECT * INTO v_payment
    FROM public.paypal_payments
    WHERE paypal_order_id = p_order_id
    FOR UPDATE;

    IF FOUND THEN
        IF v_payment.status = 'CAPTURED' THEN
            RETURN jsonb_build_object(
                'success', true,
                'idempotent', true,
                'payment_id', v_payment.id,
                'capture_id', v_payment.capture_id
            );
        END IF;

        UPDATE public.paypal_payments
        SET status = 'CAPTURED',
            capture_id = COALESCE(p_capture_id, capture_id),
            amount = COALESCE(p_amount, amount),
            amount_cents = v_amount_cents,
            badge_type = COALESCE(p_badge_type, badge_type),
            idempotency_key = COALESCE(idempotency_key, v_idemp),
            gateway_payload = COALESCE(p_gateway_payload, '{}'::jsonb),
            captured_at = NOW(),
            updated_at = NOW(),
            version = version + 1
        WHERE id = v_payment.id
        RETURNING * INTO v_payment;
    ELSE
        INSERT INTO public.paypal_payments (
            paypal_order_id, capture_id, user_id, amount, amount_cents,
            badge_type, status, idempotency_key, gateway_payload,
            captured_at, updated_at
        )
        VALUES (
            p_order_id, p_capture_id, p_user_id, p_amount, v_amount_cents,
            p_badge_type, 'CAPTURED', v_idemp, COALESCE(p_gateway_payload, '{}'::jsonb),
            NOW(), NOW()
        )
        RETURNING * INTO v_payment;
    END IF;

    -- 2. Bloquear usuario y acreditar saldo (p_amount en la misma unidad que users.credits)
    UPDATE public.users
    SET credits = COALESCE(credits, 0) + p_amount
    WHERE id = p_user_id
    RETURNING credits INTO v_balance_after;

    IF NOT FOUND THEN
        RAISE EXCEPTION 'Usuario no encontrado: %', p_user_id;
    END IF;

    -- 3. Asiento único de depósito (protegido por idx_transactions_unique_deposit_ref)
    INSERT INTO public.transactions (
        user_id, type, amount, balance_after, description,
        reference_id, idempotency_key
    )
    VALUES (
        p_user_id, 'deposit', p_amount, v_balance_after,
        'Depósito PayPal orden ' || p_order_id,
        v_payment.id, v_idemp
    )
    RETURNING id INTO v_tx_id;

    -- 4. Otorgar insignia si corresponde
    IF p_badge_type IS NOT NULL AND p_badge_type <> '' THEN
        INSERT INTO public.user_badges (user_id, badge_type)
        VALUES (p_user_id, p_badge_type)
        ON CONFLICT (user_id, badge_type) DO NOTHING;
    END IF;

    -- 5. Auditoría inmutable
    INSERT INTO public.audit_logs (user_id, actor_role, action, resource_id, metadata)
    VALUES (
        p_user_id, 'user', 'PAYPAL_ORDER_SETTLED', v_payment.id::TEXT,
        jsonb_build_object(
            'paypal_order_id', p_order_id,
            'capture_id', p_capture_id,
            'amount', p_amount,
            'transaction_id', v_tx_id
        )
    );

    -- 6. Outbox financiero
    INSERT INTO public.financial_events_outbox (
        event_type, aggregate_type, aggregate_id, idempotency_key, payload
    )
    VALUES (
        'PAYPAL_DEPOSIT_SETTLED', 'paypal_payment', v_payment.id::TEXT,
        'evt-' || v_idemp,
        jsonb_build_object(
            'payment_id', v_payment.id,
            'user_id', p_user_id,
            'amount_cents', v_amount_cents,
            'transaction_id', v_tx_id
        )
    )
    ON CONFLICT (idempotency_key) DO NOTHING;

    RETURN jsonb_build_object(
        'success', true,
        'payment_id', v_payment.id,
        'transaction_id', v_tx_id,
        'balance_after', v_balance_after
    );
END;
$function$;

CREATE OR REPLACE FUNCTION public.atomic_toggle_fork_like(p_rag_id text, p_user_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
    v_liked BOOLEAN;
    v_count INTEGER;
BEGIN
    IF p_rag_id IS NULL OR btrim(p_rag_id) = '' OR p_user_id IS NULL THEN
        RAISE EXCEPTION 'INVALID_PARAMS: p_rag_id y p_user_id son obligatorios';
    END IF;

    PERFORM 1
    FROM public.rag_nodes
    WHERE id = p_rag_id
    FOR UPDATE;

    IF NOT FOUND THEN
        RAISE EXCEPTION 'FORK_NOT_FOUND: Nodo fork no encontrado (%)', p_rag_id;
    END IF;

    DELETE FROM public.fork_likes
    WHERE fork_id = p_rag_id
      AND user_id = p_user_id;

    IF FOUND THEN
        v_liked := false;
    ELSE
        INSERT INTO public.fork_likes (fork_id, user_id)
        VALUES (p_rag_id, p_user_id)
        ON CONFLICT (fork_id, user_id) DO NOTHING;
        v_liked := true;
    END IF;

    SELECT COUNT(*)::INTEGER
    INTO v_count
    FROM public.fork_likes
    WHERE fork_id = p_rag_id;

    UPDATE public.rag_nodes
    SET fork_likes_count = v_count
    WHERE id = p_rag_id;

    RETURN jsonb_build_object(
        'liked', v_liked,
        'active', v_liked,
        'likes', v_count,
        'count', v_count
    );
END;
$function$;

CREATE OR REPLACE FUNCTION public.atomic_toggle_star(p_rag_id text, p_user_id text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
    v_starred BOOLEAN;
    v_count INTEGER;
BEGIN
    IF p_rag_id IS NULL OR btrim(p_rag_id) = '' OR p_user_id IS NULL OR btrim(p_user_id) = '' THEN
        RAISE EXCEPTION 'INVALID_PARAMS: p_rag_id y p_user_id son obligatorios';
    END IF;

    -- Bloquear fila del RAG para serializar mutaciones concurrentes del contador
    PERFORM 1
    FROM public.rag_nodes
    WHERE id = p_rag_id
    FOR UPDATE;

    IF NOT FOUND THEN
        RAISE EXCEPTION 'RAG_NOT_FOUND: Nodo RAG no encontrado (%)', p_rag_id;
    END IF;

    DELETE FROM public.rag_stars
    WHERE rag_id = p_rag_id
      AND user_id = p_user_id;

    IF FOUND THEN
        v_starred := false;
        UPDATE public.rag_nodes
        SET stars = GREATEST(COALESCE(stars, 0) - 1, 0)
        WHERE id = p_rag_id
        RETURNING stars INTO v_count;
    ELSE
        INSERT INTO public.rag_stars (rag_id, user_id)
        VALUES (p_rag_id, p_user_id)
        ON CONFLICT (rag_id, user_id) DO NOTHING;

        v_starred := true;
        UPDATE public.rag_nodes
        SET stars = COALESCE(stars, 0) + 1
        WHERE id = p_rag_id
        RETURNING stars INTO v_count;
    END IF;

    RETURN jsonb_build_object(
        'starred', v_starred,
        'active', v_starred,
        'stars', COALESCE(v_count, 0),
        'count', COALESCE(v_count, 0)
    );
END;
$function$;

CREATE OR REPLACE FUNCTION public.atomic_transition_pending_item(p_item_id uuid, p_new_status text, p_expected_version integer DEFAULT NULL::integer, p_validated_by uuid DEFAULT NULL::uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
    v_item RECORD;
BEGIN
    IF p_new_status NOT IN ('untested', 'flagged', 'confirmed', 'discarded') THEN
        RETURN jsonb_build_object('success', false, 'message', 'Estado inválido para pending_knowledge_items.');
    END IF;

    SELECT * INTO v_item
    FROM public.pending_knowledge_items
    WHERE id = p_item_id
    FOR UPDATE;

    IF NOT FOUND THEN
        RETURN jsonb_build_object('success', false, 'message', 'Item de conocimiento pendiente no encontrado.');
    END IF;

    IF p_expected_version IS NOT NULL AND v_item.state_version <> p_expected_version THEN
        RETURN jsonb_build_object('success', false, 'code', 'VERSION_CONFLICT', 'current_version', v_item.state_version);
    END IF;

    UPDATE public.pending_knowledge_items
    SET status = p_new_status,
        validated_by = COALESCE(p_validated_by, validated_by),
        validated_at = CASE WHEN p_validated_by IS NOT NULL THEN NOW() ELSE validated_at END,
        last_used_at = NOW(),
        state_version = state_version + 1
    WHERE id = p_item_id;

    RETURN jsonb_build_object(
        'success', true,
        'item_id', p_item_id,
        'status', p_new_status,
        'state_version', v_item.state_version + 1
    );
END;
$function$;

CREATE OR REPLACE FUNCTION public.atomic_undo_utility_decision(p_decision_id uuid, p_actor_user_id uuid DEFAULT NULL::uuid, p_reason text DEFAULT NULL::text, p_expected_version integer DEFAULT NULL::integer)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
    v_decision RECORD;
    v_prev_ux_state TEXT;
BEGIN
    SELECT * INTO v_decision
    FROM public.utility_decisions
    WHERE id = p_decision_id
    FOR UPDATE;

    IF NOT FOUND THEN
        RETURN jsonb_build_object('success', false, 'message', 'Decisión de utilidad no encontrada.');
    END IF;

    IF v_decision.status = 'undone' THEN
        RETURN jsonb_build_object('success', true, 'idempotent', true, 'decision_id', v_decision.id);
    END IF;

    IF v_decision.status <> 'executed' THEN
        RETURN jsonb_build_object('success', false, 'message', 'Solo se pueden revertir decisiones ejecutadas.');
    END IF;

    IF p_expected_version IS NOT NULL AND v_decision.state_version <> p_expected_version THEN
        RETURN jsonb_build_object('success', false, 'code', 'VERSION_CONFLICT', 'current_version', v_decision.state_version);
    END IF;

    v_prev_ux_state := COALESCE(NULLIF(v_decision.restore_payload->>'ux_state_before', ''), 'untested');
    IF v_prev_ux_state NOT IN ('untested', 'flagged', 'confirmed', 'pruned') THEN
        v_prev_ux_state := 'untested';
    END IF;

    UPDATE public.utility_ledger_entries
    SET ux_state = v_prev_ux_state,
        state_version = state_version + 1,
        updated_at = NOW()
    WHERE (v_decision.ledger_entry_id IS NOT NULL AND id = v_decision.ledger_entry_id)
       OR (rag_id = v_decision.rag_id AND item_type = v_decision.item_type AND item_id = v_decision.item_id);

    UPDATE public.utility_decisions
    SET status = 'undone',
        undone_at = NOW(),
        undone_by = p_actor_user_id,
        undo_reason = p_reason,
        state_version = state_version + 1
    WHERE id = p_decision_id;

    RETURN jsonb_build_object(
        'success', true,
        'decision_id', p_decision_id,
        'restored_ux_state', v_prev_ux_state,
        'state_version', v_decision.state_version + 1
    );
END;
$function$;

CREATE OR REPLACE FUNCTION public.atomic_update_treasury(p_new_balance_cents bigint, p_expected_version integer, p_reason text, p_actor_id uuid DEFAULT NULL::uuid, p_metadata jsonb DEFAULT '{}'::jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
    v_treasury RECORD;
    v_delta BIGINT;
    v_movement_id UUID;
BEGIN
    IF p_new_balance_cents IS NULL OR p_reason IS NULL OR btrim(p_reason) = '' THEN
        RETURN jsonb_build_object('success', false, 'message', 'Balance y motivo son obligatorios.');
    END IF;

    SELECT id, cash_balance_cents, version
    INTO v_treasury
    FROM public.company_treasury
    WHERE id = 1
    FOR UPDATE;

    IF NOT FOUND THEN
        INSERT INTO public.company_treasury (id, cash_balance_cents, version, updated_by, updated_at)
        VALUES (1, 0, 1, p_actor_id, NOW())
        RETURNING id, cash_balance_cents, version INTO v_treasury;
    END IF;

    IF p_expected_version IS NOT NULL AND v_treasury.version <> p_expected_version THEN
        RETURN jsonb_build_object(
            'success', false,
            'code', 'VERSION_CONFLICT',
            'message', 'Conflicto de versión en company_treasury.',
            'current_version', v_treasury.version
        );
    END IF;

    v_delta := p_new_balance_cents - v_treasury.cash_balance_cents;

    UPDATE public.company_treasury
    SET cash_balance_cents = p_new_balance_cents,
        version = version + 1,
        updated_by = p_actor_id,
        updated_at = NOW()
    WHERE id = 1;

    INSERT INTO public.company_treasury_movements (
        treasury_id, actor_id, previous_balance_cents, new_balance_cents,
        delta_cents, reason, metadata
    )
    VALUES (
        1, p_actor_id, v_treasury.cash_balance_cents, p_new_balance_cents,
        v_delta, p_reason, COALESCE(p_metadata, '{}'::jsonb)
    )
    RETURNING id INTO v_movement_id;

    INSERT INTO public.audit_logs (user_id, actor_role, action, resource_id, metadata)
    VALUES (
        p_actor_id, 'admin', 'TREASURY_UPDATED', v_movement_id::TEXT,
        jsonb_build_object(
            'previous_balance_cents', v_treasury.cash_balance_cents,
            'new_balance_cents', p_new_balance_cents,
            'delta_cents', v_delta,
            'reason', p_reason,
            'new_version', v_treasury.version + 1
        )
    );

    RETURN jsonb_build_object(
        'success', true,
        'movement_id', v_movement_id,
        'previous_balance_cents', v_treasury.cash_balance_cents,
        'new_balance_cents', p_new_balance_cents,
        'delta_cents', v_delta,
        'version', v_treasury.version + 1
    );
END;
$function$;

CREATE OR REPLACE FUNCTION public.atomic_upsert_utility_signals(p_signals jsonb)
 RETURNS SETOF utility_signals
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
BEGIN
  IF p_signals IS NULL
     OR jsonb_typeof(p_signals) <> 'array'
     OR jsonb_array_length(p_signals) = 0 THEN
    RETURN;
  END IF;

  RETURN QUERY
  INSERT INTO public.utility_signals (
    id,
    observation_id,
    rag_id,
    user_id,
    item_id,
    item_type,
    signal_key,
    polarity,
    weight,
    source,
    created_at
  )
  SELECT
    COALESCE(r.id, gen_random_uuid()),
    r.observation_id,
    r.rag_id,
    r.user_id,
    r.item_id,
    r.item_type,
    r.signal_key,
    r.polarity,
    COALESCE(r.weight, 0.0),
    r.source,
    COALESCE(r.created_at, now())
  FROM jsonb_to_recordset(p_signals) AS r(
    id uuid,
    observation_id uuid,
    rag_id text,
    user_id uuid,
    item_id text,
    item_type text,
    signal_key text,
    polarity text,
    weight numeric(4,3),
    source text,
    created_at timestamptz
  )
  ON CONFLICT (observation_id, item_type, item_id, signal_key)
    WHERE observation_id IS NOT NULL
  DO NOTHING
  RETURNING *;
END;
$function$;

CREATE OR REPLACE FUNCTION public.claim_job_atomic(p_instance_id text, p_lock_until timestamp with time zone, p_now timestamp with time zone)
 RETURNS SETOF job_queue
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
BEGIN
    RETURN QUERY
    UPDATE public.job_queue
    SET status       = 'processing',
        locked_by    = p_instance_id,
        locked_until = p_lock_until,
        started_at   = p_now
    WHERE id = (
        SELECT id
        FROM public.job_queue
        WHERE status = 'created'
          AND (locked_until IS NULL OR locked_until < p_now)
          AND (next_retry_at IS NULL OR next_retry_at <= p_now)
        ORDER BY created_at ASC
        LIMIT 1
        FOR UPDATE SKIP LOCKED
    )
    RETURNING *;
END;
$function$;

CREATE OR REPLACE FUNCTION public.claim_outbox_event_atomic(p_table_name text, p_lock_seconds integer DEFAULT 120, p_batch_size integer DEFAULT 10)
 RETURNS SETOF jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_limit INTEGER := GREATEST(1, LEAST(COALESCE(p_batch_size, 10), 100));
  v_lock_until TIMESTAMPTZ := NOW() + make_interval(secs => GREATEST(10, LEAST(COALESCE(p_lock_seconds, 120), 3600)));
BEGIN
  IF p_table_name NOT IN ('rag_sync_outbox', 'financial_events_outbox') THEN
    RAISE EXCEPTION 'Outbox table not allowed: %', COALESCE(p_table_name, '<null>')
      USING ERRCODE = '42501';
  END IF;

  IF p_table_name = 'rag_sync_outbox' THEN
    UPDATE public.rag_sync_outbox
    SET status = 'dead_letter',
        locked_until = NULL,
        last_error = COALESCE(last_error, '') || ' [Crash/timeout en último intento]',
        updated_at = NOW()
    WHERE status = 'processing'
      AND locked_until IS NOT NULL
      AND locked_until < NOW()
      AND attempts >= max_attempts;

    RETURN QUERY
    WITH picked AS (
      SELECT id
      FROM public.rag_sync_outbox
      WHERE attempts < max_attempts
        AND (
          status = 'pending'
          OR (status = 'failed' AND (next_retry_at IS NULL OR next_retry_at <= NOW()))
          OR (status = 'processing' AND locked_until IS NOT NULL AND locked_until < NOW())
        )
        AND (
          data_source_id IS NULL
          OR NOT EXISTS (
            SELECT 1 FROM public.data_sources ds
            WHERE ds.id = public.rag_sync_outbox.data_source_id
              AND ds.status = 'uploading'
          )
        )
      ORDER BY created_at ASC
      LIMIT v_limit
      FOR UPDATE SKIP LOCKED
    ),
    updated AS (
      UPDATE public.rag_sync_outbox t
      SET status = 'processing',
          locked_until = v_lock_until,
          attempts = t.attempts + 1,
          updated_at = NOW()
      FROM picked
      WHERE t.id = picked.id
      RETURNING t.*
    )
    SELECT to_jsonb(updated.*) FROM updated;
  ELSE
    UPDATE public.financial_events_outbox
    SET status = 'dead_letter',
        locked_until = NULL,
        last_error = COALESCE(last_error, '') || ' [Crash/timeout en último intento]',
        updated_at = NOW()
    WHERE status = 'processing'
      AND locked_until IS NOT NULL
      AND locked_until < NOW()
      AND attempts >= max_attempts;

    RETURN QUERY
    WITH picked AS (
      SELECT id
      FROM public.financial_events_outbox
      WHERE attempts < max_attempts
        AND (
          status = 'pending'
          OR (status = 'failed' AND (next_retry_at IS NULL OR next_retry_at <= NOW()))
          OR (status = 'processing' AND locked_until IS NOT NULL AND locked_until < NOW())
        )
      ORDER BY created_at ASC
      LIMIT v_limit
      FOR UPDATE SKIP LOCKED
    ),
    updated AS (
      UPDATE public.financial_events_outbox t
      SET status = 'processing',
          locked_until = v_lock_until,
          attempts = t.attempts + 1,
          updated_at = NOW()
      FROM picked
      WHERE t.id = picked.id
      RETURNING t.*
    )
    SELECT to_jsonb(updated.*) FROM updated;
  END IF;
END;
$function$;

CREATE OR REPLACE FUNCTION public.cleanup_uploading_source(p_data_source_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
    v_status TEXT;
    v_deleted_outbox INTEGER;
    v_deleted_source INTEGER;
BEGIN
    SELECT status INTO v_status
    FROM public.data_sources
    WHERE id = p_data_source_id
    FOR UPDATE;

    IF v_status IS DISTINCT FROM 'uploading' THEN
        RETURN jsonb_build_object(
            'success', false,
            'skipped', true,
            'status', COALESCE(v_status, 'not_found'),
            'deleted_outbox', 0,
            'deleted_source', 0
        );
    END IF;

    DELETE FROM public.rag_sync_outbox WHERE data_source_id = p_data_source_id;
    GET DIAGNOSTICS v_deleted_outbox = ROW_COUNT;

    DELETE FROM public.data_sources WHERE id = p_data_source_id AND status = 'uploading';
    GET DIAGNOSTICS v_deleted_source = ROW_COUNT;

    RETURN jsonb_build_object(
        'success', true,
        'deleted_outbox', v_deleted_outbox,
        'deleted_source', v_deleted_source
    );
END;
$function$;

CREATE OR REPLACE FUNCTION public.decrement_script_votes(p_script_id uuid)
 RETURNS integer
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  new_votes integer;
BEGIN
  UPDATE public.rag_scripts
  SET votes = GREATEST(COALESCE(votes, 0) - 1, 0)
  WHERE id = p_script_id
  RETURNING votes INTO new_votes;
  RETURN new_votes;
END;
$function$;

CREATE OR REPLACE FUNCTION public.decrement_stars(p_rag_id text)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
BEGIN
  UPDATE public.rag_nodes
  SET stars = GREATEST(COALESCE(stars, 0) - 1, 0)
  WHERE id = p_rag_id;
END;
$function$;

CREATE OR REPLACE FUNCTION public.get_community_tier_usage(p_user_id uuid DEFAULT NULL::uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
    v_total_bytes BIGINT := 0;
    v_total_nodes BIGINT := 0;
    v_total_rags BIGINT := 0;
    v_user_bytes BIGINT := 0;
    v_user_nodes BIGINT := 0;
    v_user_rags BIGINT := 0;
    v_waitlist_count BIGINT := 0;
BEGIN
    SELECT
        COALESCE(SUM(size_bytes), 0),
        COALESCE(SUM(node_count), 0),
        COUNT(*)
      INTO v_total_bytes, v_total_nodes, v_total_rags
      FROM public.rag_nodes
     WHERE storage_tier = 'render_community'
       AND COALESCE(status, 'online') <> 'deleted';

    IF p_user_id IS NOT NULL THEN
        SELECT
            COALESCE(SUM(size_bytes), 0),
            COALESCE(SUM(node_count), 0),
            COUNT(*)
          INTO v_user_bytes, v_user_nodes, v_user_rags
          FROM public.rag_nodes
         WHERE storage_tier = 'render_community'
           AND creator_id = p_user_id
           AND COALESCE(status, 'online') <> 'deleted';
    END IF;

    SELECT COUNT(*) INTO v_waitlist_count
      FROM public.community_rag_waitlist
     WHERE status = 'waiting';

    RETURN jsonb_build_object(
        'global_bytes', v_total_bytes,
        'global_nodes', v_total_nodes,
        'global_rags', v_total_rags,
        'user_bytes', v_user_bytes,
        'user_nodes', v_user_nodes,
        'user_rags', v_user_rags,
        'waitlist_count', v_waitlist_count
    );
END;
$function$;

CREATE OR REPLACE FUNCTION public.get_docs_feedback_stats(p_page_path text DEFAULT NULL::text)
 RETURNS TABLE(page_path text, total integer, positive integer, negative integer)
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
    SELECT
        df.page_path,
        COUNT(*)::INTEGER AS total,
        COUNT(*) FILTER (WHERE df.rating IS TRUE)::INTEGER AS positive,
        COUNT(*) FILTER (WHERE df.rating IS FALSE)::INTEGER AS negative
    FROM public.docs_feedback df
    WHERE (p_page_path IS NULL OR df.page_path = p_page_path)
    GROUP BY df.page_path
    ORDER BY df.page_path;
$function$;

CREATE OR REPLACE FUNCTION public.get_fork_counts(p_rag_ids text[])
 RETURNS TABLE(rag_id text, fork_count bigint)
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
    SELECT parent_rag_id AS rag_id, COUNT(*)::bigint AS fork_count
    FROM public.rag_nodes
    WHERE parent_rag_id = ANY(p_rag_ids)
    GROUP BY parent_rag_id;
$function$;

CREATE OR REPLACE FUNCTION public.get_mcp_vote_aggregates(p_mcp_node_id uuid)
 RETURNS TABLE(mcp_node_id uuid, likes bigint, dislikes bigint, total bigint)
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
  SELECT v.mcp_node_id,
         count(*) FILTER (WHERE v.verdict = 'like')::BIGINT,
         count(*) FILTER (WHERE v.verdict = 'dislike')::BIGINT,
         count(*)::BIGINT
  FROM public.mcp_votes v
  WHERE v.mcp_node_id = p_mcp_node_id
  GROUP BY v.mcp_node_id;
$function$;

CREATE OR REPLACE FUNCTION public.get_mcp_vote_aggregates_batch(p_mcp_node_ids uuid[])
 RETURNS TABLE(mcp_node_id uuid, likes bigint, dislikes bigint, total bigint)
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
  SELECT v.mcp_node_id,
         count(*) FILTER (WHERE v.verdict = 'like')::BIGINT,
         count(*) FILTER (WHERE v.verdict = 'dislike')::BIGINT,
         count(*)::BIGINT
  FROM public.mcp_votes v
  WHERE v.mcp_node_id = ANY(p_mcp_node_ids)
  GROUP BY v.mcp_node_id;
$function$;

CREATE OR REPLACE FUNCTION public.get_queue_health_counts()
 RETURNS TABLE(job_queue_pending bigint, job_queue_dead_letter bigint, rag_sync_outbox_pending bigint, rag_sync_outbox_dead_letter bigint, financial_events_outbox_pending bigint, financial_events_outbox_dead_letter bigint)
 LANGUAGE sql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
    SELECT
        (SELECT count(*) FROM public.job_queue WHERE status IN ('created', 'pending')),
        (SELECT count(*) FROM public.job_queue WHERE status IN ('failed', 'dead_letter')),
        (SELECT count(*) FROM public.rag_sync_outbox WHERE status = 'pending'),
        (SELECT count(*) FROM public.rag_sync_outbox WHERE status = 'dead_letter'),
        (SELECT count(*) FROM public.financial_events_outbox WHERE status = 'pending'),
        (SELECT count(*) FROM public.financial_events_outbox WHERE status = 'dead_letter');
$function$;

CREATE OR REPLACE FUNCTION public.get_reconcilable_campaigns()
 RETURNS SETOF campaigns
 LANGUAGE sql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
    SELECT c.*
    FROM public.campaigns c
    WHERE (c.status IN ('active', 'scheduled') AND c.end_date <= NOW())
       OR (c.status = 'evaluating' AND c.updated_at <= NOW() - interval '15 minutes');
$function$;

CREATE OR REPLACE FUNCTION public.get_revenue_concentration(p_months integer DEFAULT 3, p_top_n integer DEFAULT 10)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
    v_months INTEGER := GREATEST(1, LEAST(COALESCE(p_months, 3), 60));
    v_top_n INTEGER := GREATEST(1, LEAST(COALESCE(p_top_n, 10), 100));
    v_result JSONB;
BEGIN
    WITH creator_revenue AS (
        SELECT
            COALESCE(rn.creator_id, mn.creator_id) AS creator_id,
            SUM(ABS(t.amount))::NUMERIC AS revenue_cents
        FROM public.transactions t
        LEFT JOIN public.rag_nodes rn ON rn.id = t.resource_id
        LEFT JOIN public.mcp_nodes mn ON mn.id::TEXT = t.resource_id
        WHERE t.type IN ('consumption', 'mcp_debit')
          AND t.created_at >= (NOW() - make_interval(months => v_months))
          AND COALESCE(rn.creator_id, mn.creator_id) IS NOT NULL
        GROUP BY COALESCE(rn.creator_id, mn.creator_id)
    ),
    ranked AS (
        SELECT creator_id, revenue_cents
        FROM creator_revenue
        ORDER BY revenue_cents DESC
        LIMIT v_top_n
    ),
    totals AS (
        SELECT COALESCE(SUM(revenue_cents), 0) AS total_rev FROM creator_revenue
    ),
    top_totals AS (
        SELECT COALESCE(SUM(revenue_cents), 0) AS top_rev FROM ranked
    )
    SELECT jsonb_build_object(
        'top_creators', COALESCE(
            (SELECT jsonb_agg(
                jsonb_build_object(
                    'creator_id', r.creator_id,
                    'revenue_cents', r.revenue_cents
                )
                ORDER BY r.revenue_cents DESC
            ) FROM ranked r),
            '[]'::jsonb
        ),
        'top_n_percent_of_total', CASE
            WHEN (SELECT total_rev FROM totals) > 0
            THEN ROUND(((SELECT top_rev FROM top_totals) / (SELECT total_rev FROM totals)) * 100, 1)
            ELSE 0
        END,
        'total_revenue_cents', (SELECT total_rev FROM totals)
    ) INTO v_result;

    RETURN v_result;
END;
$function$;

CREATE OR REPLACE FUNCTION public.get_top_competitions(p_limit integer DEFAULT 4)
 RETURNS SETOF rag_nodes
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
    SELECT *
    FROM public.rag_nodes
    WHERE is_competition IS TRUE
      AND competition_prize IS NOT NULL
      AND visibility = 'public'
    ORDER BY reward_pool_cents DESC NULLS LAST, stars DESC NULLS LAST
    LIMIT GREATEST(1, LEAST(COALESCE(p_limit, 4), 100));
$function$;

CREATE OR REPLACE FUNCTION public.get_top_trending(p_limit integer DEFAULT 4)
 RETURNS SETOF rag_nodes
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
    SELECT *
    FROM public.rag_nodes
    WHERE visibility = 'public'
    ORDER BY stars DESC NULLS LAST, forks DESC NULLS LAST
    LIMIT GREATEST(1, LEAST(COALESCE(p_limit, 4), 100));
$function$;

CREATE OR REPLACE FUNCTION public.increment_script_votes(p_script_id uuid)
 RETURNS integer
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  new_votes integer;
BEGIN
  UPDATE public.rag_scripts
  SET votes = COALESCE(votes, 0) + 1
  WHERE id = p_script_id
  RETURNING votes INTO new_votes;
  RETURN new_votes;
END;
$function$;

CREATE OR REPLACE FUNCTION public.increment_stars(p_rag_id text)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
BEGIN
  UPDATE public.rag_nodes
  SET stars = COALESCE(stars, 0) + 1
  WHERE id = p_rag_id;
END;
$function$;

CREATE OR REPLACE FUNCTION public.prevent_audit_log_mutation()
 RETURNS trigger
 LANGUAGE plpgsql
 SET search_path TO 'public', 'pg_temp'
AS $function$
BEGIN
    RAISE EXCEPTION 'audit_logs is append-only: % operations are forbidden', TG_OP
        USING ERRCODE = '42501';
END;
$function$;

CREATE OR REPLACE FUNCTION public.prevent_transactions_mutation()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
BEGIN
    RAISE EXCEPTION 'transactions is append-only: % operations are forbidden', TG_OP
        USING ERRCODE = '42501';
END;
$function$;

CREATE OR REPLACE FUNCTION public.purge_expired_operational_data(p_batch_size integer DEFAULT 500)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_limit integer;
  v_job_queue_completed_deleted integer := 0;
  v_job_queue_failed_deleted integer := 0;
  v_mcp_sessions_deleted integer := 0;
  v_notifications_deleted integer := 0;
  v_api_key_usage_logs_deleted integer := 0;
  v_pending_knowledge_items_deleted integer := 0;
  v_mcp_security_audit_log_deleted integer := 0;
  v_mcp_usage_log_truncated integer := 0;
  v_mcp_usage_log_deleted integer := 0;
  v_observation_records_truncated integer := 0;
  v_observation_records_deleted integer := 0;
  v_total_affected integer := 0;
BEGIN
  v_limit := LEAST(GREATEST(COALESCE(p_batch_size, 500), 1), 5000);

  -- 1a. job_queue: completados > 7 días
  DELETE FROM public.job_queue
  WHERE ctid IN (
    SELECT ctid
    FROM public.job_queue
    WHERE status = 'completed'
      AND COALESCE(completed_at, created_at) < NOW() - INTERVAL '7 days'
    LIMIT v_limit
  );
  GET DIAGNOSTICS v_job_queue_completed_deleted = ROW_COUNT;

  -- 1b. job_queue: failed / cancelled > 30 días
  DELETE FROM public.job_queue
  WHERE ctid IN (
    SELECT ctid
    FROM public.job_queue
    WHERE status IN ('failed', 'cancelled')
      AND COALESCE(completed_at, created_at) < NOW() - INTERVAL '30 days'
    LIMIT v_limit
  );
  GET DIAGNOSTICS v_job_queue_failed_deleted = ROW_COUNT;

  -- 2. mcp_sessions: cerradas / expiradas > 7 días
  DELETE FROM public.mcp_sessions
  WHERE ctid IN (
    SELECT ctid
    FROM public.mcp_sessions
    WHERE status IN ('closed', 'expired')
      AND COALESCE(expires_at, created_at) < NOW() - INTERVAL '7 days'
    LIMIT v_limit
  );
  GET DIAGNOSTICS v_mcp_sessions_deleted = ROW_COUNT;

  -- 3. notifications: leídas > 30 días
  DELETE FROM public.notifications
  WHERE ctid IN (
    SELECT ctid
    FROM public.notifications
    WHERE read_at IS NOT NULL
      AND read_at < NOW() - INTERVAL '30 days'
    LIMIT v_limit
  );
  GET DIAGNOSTICS v_notifications_deleted = ROW_COUNT;

  -- 4. api_key_usage_logs: > 30 días
  DELETE FROM public.api_key_usage_logs
  WHERE ctid IN (
    SELECT ctid
    FROM public.api_key_usage_logs
    WHERE created_at < NOW() - INTERVAL '30 days'
    LIMIT v_limit
  );
  GET DIAGNOSTICS v_api_key_usage_logs_deleted = ROW_COUNT;

  -- 5. pending_knowledge_items: discarded > 30 días
  DELETE FROM public.pending_knowledge_items
  WHERE ctid IN (
    SELECT ctid
    FROM public.pending_knowledge_items
    WHERE status = 'discarded'
      AND created_at < NOW() - INTERVAL '30 days'
    LIMIT v_limit
  );
  GET DIAGNOSTICS v_pending_knowledge_items_deleted = ROW_COUNT;

  -- 6. mcp_security_audit_log: > 90 días
  DELETE FROM public.mcp_security_audit_log
  WHERE ctid IN (
    SELECT ctid
    FROM public.mcp_security_audit_log
    WHERE created_at < NOW() - INTERVAL '90 days'
    LIMIT v_limit
  );
  GET DIAGNOSTICS v_mcp_security_audit_log_deleted = ROW_COUNT;

  -- 7a. mcp_usage_log: truncar payloads pesados > 7 días
  UPDATE public.mcp_usage_log
  SET input_json = NULL,
      output_json = NULL
  WHERE ctid IN (
    SELECT ctid
    FROM public.mcp_usage_log
    WHERE created_at < NOW() - INTERVAL '7 days'
      AND (input_json IS NOT NULL OR output_json IS NOT NULL)
    LIMIT v_limit
  );
  GET DIAGNOSTICS v_mcp_usage_log_truncated = ROW_COUNT;

  -- 7b. mcp_usage_log: purga física TTL unificado 60 días (preserva pending)
  DELETE FROM public.mcp_usage_log
  WHERE ctid IN (
    SELECT ctid
    FROM public.mcp_usage_log
    WHERE created_at < NOW() - INTERVAL '60 days'
      AND status <> 'pending'
    LIMIT v_limit
  );
  GET DIAGNOSTICS v_mcp_usage_log_deleted = ROW_COUNT;

  -- 8a. observation_records: truncar payload a NULL > 7 días (NUNCA '{}'::jsonb)
  UPDATE public.observation_records
  SET payload = NULL
  WHERE ctid IN (
    SELECT ctid
    FROM public.observation_records
    WHERE created_at < NOW() - INTERVAL '7 days'
      AND payload IS NOT NULL
    LIMIT v_limit
  );
  GET DIAGNOSTICS v_observation_records_truncated = ROW_COUNT;

  -- 8b. observation_records: purga física > 90 días
  DELETE FROM public.observation_records
  WHERE ctid IN (
    SELECT ctid
    FROM public.observation_records
    WHERE created_at < NOW() - INTERVAL '90 days'
    LIMIT v_limit
  );
  GET DIAGNOSTICS v_observation_records_deleted = ROW_COUNT;

  v_total_affected :=
    v_job_queue_completed_deleted
    + v_job_queue_failed_deleted
    + v_mcp_sessions_deleted
    + v_notifications_deleted
    + v_api_key_usage_logs_deleted
    + v_pending_knowledge_items_deleted
    + v_mcp_security_audit_log_deleted
    + v_mcp_usage_log_truncated
    + v_mcp_usage_log_deleted
    + v_observation_records_truncated
    + v_observation_records_deleted;

  RETURN jsonb_build_object(
    'job_queue_completed_deleted', v_job_queue_completed_deleted,
    'job_queue_failed_deleted', v_job_queue_failed_deleted,
    'mcp_sessions_deleted', v_mcp_sessions_deleted,
    'notifications_deleted', v_notifications_deleted,
    'api_key_usage_logs_deleted', v_api_key_usage_logs_deleted,
    'pending_knowledge_items_deleted', v_pending_knowledge_items_deleted,
    'mcp_security_audit_log_deleted', v_mcp_security_audit_log_deleted,
    'mcp_usage_log_truncated', v_mcp_usage_log_truncated,
    'mcp_usage_log_deleted', v_mcp_usage_log_deleted,
    'observation_records_truncated', v_observation_records_truncated,
    'observation_records_deleted', v_observation_records_deleted,
    'total_affected', v_total_affected,
    'batch_size', v_limit
  );
END;
$function$;

CREATE OR REPLACE FUNCTION public.reconcile_expired_job_locks_atomic(p_max_retries integer DEFAULT 3)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_max_retries INTEGER := GREATEST(1, COALESCE(p_max_retries, 3));
  v_requeued INTEGER := 0;
  v_failed INTEGER := 0;
BEGIN
  WITH expired AS (
    SELECT id, COALESCE(retry_count, 0) + 1 AS next_retry
    FROM public.job_queue
    WHERE status = 'processing'
      AND locked_until IS NOT NULL
      AND locked_until < NOW()
    FOR UPDATE SKIP LOCKED
  ),
  updated AS (
    UPDATE public.job_queue jq
    SET retry_count = e.next_retry,
        status = CASE WHEN e.next_retry >= v_max_retries THEN 'failed' ELSE 'created' END,
        completed_at = CASE WHEN e.next_retry >= v_max_retries THEN NOW() ELSE jq.completed_at END,
        locked_by = NULL,
        locked_until = NULL,
        error = CASE
          WHEN e.next_retry >= v_max_retries
          THEN COALESCE(jq.error, '') || ' [Lock expirado / max retries alcanzado]'
          ELSE jq.error
        END
    FROM expired e
    WHERE jq.id = e.id
    RETURNING jq.status
  )
  SELECT
    COUNT(*) FILTER (WHERE status = 'created'),
    COUNT(*) FILTER (WHERE status = 'failed')
  INTO v_requeued, v_failed
  FROM updated;

  RETURN jsonb_build_object(
    'requeued', COALESCE(v_requeued, 0),
    'failed', COALESCE(v_failed, 0),
    'total', COALESCE(v_requeued, 0) + COALESCE(v_failed, 0)
  );
END;
$function$;

CREATE OR REPLACE FUNCTION public.refresh_materialized_view(view_name text)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
BEGIN
    IF view_name NOT IN ('mv_monthly_revenue', 'mv_monthly_kpis_by_type') THEN
        RAISE EXCEPTION 'View not allowed for refresh: %', COALESCE(view_name, '<null>')
            USING ERRCODE = '42501';
    END IF;

    EXECUTE format('REFRESH MATERIALIZED VIEW CONCURRENTLY public.%I', view_name);
END;
$function$;

CREATE OR REPLACE FUNCTION public.resolve_rag_route_by_slug(p_slug_or_id text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
    v_key TEXT := lower(btrim(COALESCE(p_slug_or_id, '')));
    v_row RECORD;
BEGIN
    IF v_key = '' THEN
        RETURN NULL;
    END IF;

    SELECT
        r.id AS rag_id,
        r.slug,
        r.storage_tier AS target_db,
        UPPER(COALESCE(r.status, 'ACTIVE')) AS status,
        COALESCE(r.size_bytes, 0) AS size_bytes,
        COALESCE(r.node_count, 0) AS node_count,
        r.visibility,
        r.creator_id,
        r.db_engine
      INTO v_row
      FROM public.rag_nodes r
     WHERE lower(r.slug) = v_key
        OR lower(r.id) = v_key
     LIMIT 1;

    IF NOT FOUND THEN
        RETURN NULL;
    END IF;

    RETURN jsonb_build_object(
        'rag_id', v_row.rag_id,
        'slug', v_row.slug,
        'target_db', v_row.target_db,
        'status', CASE
            WHEN v_row.status IN ('ONLINE', 'ACTIVE') THEN 'ACTIVE'
            WHEN v_row.status IN ('INGESTING', 'SYNCING') THEN 'INGESTING'
            WHEN v_row.status IN ('SUSPENDED', 'PAUSED', 'DISABLED') THEN 'SUSPENDED'
            ELSE v_row.status
        END,
        'size_bytes', v_row.size_bytes,
        'node_count', v_row.node_count,
        'visibility', v_row.visibility,
        'creator_id', v_row.creator_id,
        'db_engine', v_row.db_engine
    );
END;
$function$;

CREATE OR REPLACE FUNCTION public.search_community_benchmarks(p_query text, p_resource_type text DEFAULT 'rag'::text, p_limit integer DEFAULT 20, p_exclude_resource_id text DEFAULT NULL::text)
 RETURNS TABLE(resource_id text, resource_name text, resource_type text, creator_id uuid, owner_username text, owner_avatar_style text, test_count integer)
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
BEGIN
    -- Guard de resiliencia: las tablas factory_* no existen mientras
    -- Factory Nodes esté diferido -> degradar graceful (0 filas, sin error)
    IF p_resource_type = 'factory' AND to_regclass('public.factory_nodes') IS NULL THEN
        RETURN;
    END IF;

    IF p_resource_type = 'factory' THEN
        RETURN QUERY
        SELECT
            fn.id::TEXT,
            fn.title,
            'factory'::TEXT,
            fn.creator_id,
            u.username,
            u.avatar_style,
            COALESCE(jsonb_array_length(fc.benchmarks->'test_cases'), 0)::INT
        FROM public.factory_nodes fn
        JOIN public.factory_configs fc ON fc.factory_id = fn.id
        LEFT JOIN public.users u ON u.id = fn.creator_id
        WHERE fn.visibility = 'public'
          AND (p_exclude_resource_id IS NULL OR fn.id::TEXT <> p_exclude_resource_id)
          AND fn.title ILIKE '%' || p_query || '%'
          AND fc.benchmarks->'test_cases' IS NOT NULL
          AND jsonb_array_length(fc.benchmarks->'test_cases') > 0
        ORDER BY fn.title ASC
        LIMIT p_limit;
    ELSE
        RETURN QUERY
        SELECT
            rn.id,
            rn.title,
            'rag'::TEXT,
            rn.creator_id,
            u.username,
            u.avatar_style,
            COALESCE(jsonb_array_length(rc.benchmarks->'test_cases'), 0)::INT
        FROM public.rag_nodes rn
        JOIN public.rag_configs rc ON rc.rag_id = rn.id
        LEFT JOIN public.users u ON u.id = rn.creator_id
        WHERE rn.visibility = 'public'
          AND (p_exclude_resource_id IS NULL OR rn.id <> p_exclude_resource_id)
          AND rn.title ILIKE '%' || p_query || '%'
          AND rc.benchmarks->'test_cases' IS NOT NULL
          AND jsonb_array_length(rc.benchmarks->'test_cases') > 0
        ORDER BY rn.title ASC
        LIMIT p_limit;
    END IF;
END;
$function$;

CREATE OR REPLACE FUNCTION public.update_modified_column()
 RETURNS trigger
 LANGUAGE plpgsql
 SET search_path TO 'public', 'pg_temp'
AS $function$
BEGIN
    NEW.updated_at = timezone('utc'::text, now());
    RETURN NEW;
END;
$function$;

CREATE OR REPLACE FUNCTION public.vault_load_keyring()
 RETURNS TABLE(key_version text, version_num smallint, hex_key text, status text)
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
BEGIN
    RETURN QUERY
    SELECT
        r.key_version,
        r.version_num,
        ds.decrypted_secret AS hex_key,
        r.status
      FROM public.encryption_key_registry r
      JOIN vault.decrypted_secrets ds
        ON ds.id = r.vault_secret_id
     WHERE r.status IN ('active', 'decrypt_only')
     ORDER BY r.version_num ASC;
END;
$function$;

CREATE OR REPLACE FUNCTION public.vault_register_dek(p_key_version text, p_hex_key text, p_make_active boolean DEFAULT true)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
    v_version TEXT := lower(btrim(COALESCE(p_key_version, '')));
    v_hex TEXT := btrim(COALESCE(p_hex_key, ''));
    v_version_num SMALLINT;
    v_secret_name TEXT;
    v_existing_secret_id UUID;
    v_vault_id UUID;
    v_target_status TEXT;
BEGIN
    IF v_version !~ '^v[0-9]+$' THEN
        RAISE EXCEPTION 'INVALID_KEY_VERSION: expected format v1, v2, ... (got %)', v_version;
    END IF;

    IF v_hex !~ '^[0-9a-fA-F]{64,}$' THEN
        RAISE EXCEPTION 'INVALID_HEX_KEY: expected at least 64 hex characters (32 bytes)';
    END IF;

    v_version_num := substring(v_version FROM 2)::SMALLINT;
    v_secret_name := 'solertis_dek_' || v_version;

    -- Buscar si ya existe el secreto en vault.secrets o en el registro
    SELECT r.vault_secret_id
      INTO v_existing_secret_id
      FROM public.encryption_key_registry r
     WHERE r.key_version = v_version;

    IF v_existing_secret_id IS NULL THEN
        SELECT s.id
          INTO v_existing_secret_id
          FROM vault.secrets s
         WHERE s.name = v_secret_name
         LIMIT 1;
    END IF;

    IF v_existing_secret_id IS NOT NULL THEN
        PERFORM vault.update_secret(
            v_existing_secret_id,
            v_hex,
            v_secret_name,
            'Solertis AES-256-GCM DEK (' || v_version || ') managed via Envelope Encryption'
        );
        v_vault_id := v_existing_secret_id;
    ELSE
        v_vault_id := vault.create_secret(
            v_hex,
            v_secret_name,
            'Solertis AES-256-GCM DEK (' || v_version || ') managed via Envelope Encryption'
        );
    END IF;

    IF p_make_active THEN
        UPDATE public.encryption_key_registry
           SET status = 'decrypt_only',
               rotated_at = COALESCE(rotated_at, NOW()),
               updated_at = NOW()
         WHERE status = 'active'
           AND key_version <> v_version;
        v_target_status := 'active';
    ELSE
        v_target_status := 'decrypt_only';
    END IF;

    INSERT INTO public.encryption_key_registry (
        key_version,
        version_num,
        vault_secret_id,
        status,
        updated_at
    )
    VALUES (
        v_version,
        v_version_num,
        v_vault_id,
        v_target_status,
        NOW()
    )
    ON CONFLICT (key_version) DO UPDATE
       SET vault_secret_id = EXCLUDED.vault_secret_id,
           status = EXCLUDED.status,
           updated_at = NOW();

    RETURN jsonb_build_object(
        'key_version', v_version,
        'version_num', v_version_num,
        'vault_secret_id', v_vault_id,
        'status', v_target_status
    );
END;
$function$;

-- ============================================================================
-- 6. TRIGGERS
-- ============================================================================

DROP TRIGGER IF EXISTS trg_audit_logs_append_only ON public.audit_logs;
CREATE TRIGGER trg_audit_logs_append_only BEFORE DELETE OR UPDATE ON public.audit_logs FOR EACH ROW EXECUTE FUNCTION public.prevent_audit_log_mutation();
DROP TRIGGER IF EXISTS update_rag_nodes_timestamp ON public.rag_nodes;
CREATE TRIGGER update_rag_nodes_timestamp BEFORE UPDATE ON public.rag_nodes FOR EACH ROW EXECUTE FUNCTION public.update_modified_column();
DROP TRIGGER IF EXISTS trg_transactions_append_only ON public.transactions;
CREATE TRIGGER trg_transactions_append_only BEFORE DELETE OR UPDATE ON public.transactions FOR EACH ROW EXECUTE FUNCTION public.prevent_transactions_mutation();

-- ============================================================================
-- 7. ROW LEVEL SECURITY & POLICIES
-- ============================================================================

ALTER TABLE public.admin_roles ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.api_key_usage_logs ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.audit_logs ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.campaign_settlement_ledger ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.campaigns ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.chat_messages ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.chat_sessions ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.community_rag_waitlist ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.company_assets ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.company_treasury ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.company_treasury_movements ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.consumer_api_keys ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.contribution_questions ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.contribution_tasks ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.contributions ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.data_sources ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.discussion_comments ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.discussion_votes ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.discussions ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.docs_feedback ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.encryption_key_registry ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.escrow_holds ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.financial_events_outbox ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.fork_likes ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.graph_pruning_commands ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.job_queue ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.kpi_monthly_projections ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.manual_expenses ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.mcp_nodes ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.mcp_security_audit_log ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.mcp_sessions ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.mcp_usage_log ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.mcp_votes ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.notifications ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.observation_records ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.operational_costs ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.paypal_payments ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.pending_badges ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.pending_knowledge_items ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.rag_chunk_hashes ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.rag_configs ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.rag_evaluation_models ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.rag_evaluation_results ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.rag_mcp_tools ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.rag_metrics ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.rag_nodes ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.rag_scripts ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.rag_stars ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.rag_sync_outbox ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.script_votes ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.skills ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.sql_source_configs ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.tools ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.transactions ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.user_badges ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.user_monthly_revenue ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.users ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.utility_decisions ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.utility_ledger_entries ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.utility_signals ENABLE ROW LEVEL SECURITY;

CREATE POLICY "admin_roles_service_policy" ON public.admin_roles AS PERMISSIVE FOR ALL TO service_role
    USING (true)
    WITH CHECK (true);
CREATE POLICY "api_key_usage_logs_service_policy" ON public.api_key_usage_logs AS PERMISSIVE FOR ALL TO service_role
    USING (true)
    WITH CHECK (true);
CREATE POLICY "owner_lee_api_key_usage_logs" ON public.api_key_usage_logs AS PERMISSIVE FOR SELECT TO authenticated
    USING ((user_id = auth.uid()));
CREATE POLICY "audit_logs_service_insert" ON public.audit_logs AS PERMISSIVE FOR INSERT TO service_role
    WITH CHECK (true);
CREATE POLICY "audit_logs_service_select" ON public.audit_logs AS PERMISSIVE FOR SELECT TO service_role
    USING (true);
CREATE POLICY "campaign_settlement_ledger_service_policy" ON public.campaign_settlement_ledger AS PERMISSIVE FOR ALL TO service_role
    USING (true)
    WITH CHECK (true);
CREATE POLICY "owner_lee_campaign_settlement_ledger" ON public.campaign_settlement_ledger AS PERMISSIVE FOR SELECT TO authenticated
    USING ((EXISTS ( SELECT 1
   FROM campaigns c
  WHERE ((c.id = campaign_settlement_ledger.campaign_id) AND (c.creator_id = auth.uid())))));
CREATE POLICY "chat_messages_service_policy" ON public.chat_messages AS PERMISSIVE FOR ALL TO service_role
    USING (true)
    WITH CHECK (true);
CREATE POLICY "owner_lee_chat_messages" ON public.chat_messages AS PERMISSIVE FOR SELECT TO authenticated
    USING ((EXISTS ( SELECT 1
   FROM chat_sessions cs
  WHERE ((cs.id = chat_messages.session_id) AND (cs.user_id = auth.uid())))));
CREATE POLICY "chat_sessions_service_policy" ON public.chat_sessions AS PERMISSIVE FOR ALL TO service_role
    USING (true)
    WITH CHECK (true);
CREATE POLICY "owner_gestiona_chat_sessions" ON public.chat_sessions AS PERMISSIVE FOR ALL TO authenticated
    USING ((user_id = auth.uid()))
    WITH CHECK ((user_id = auth.uid()));
CREATE POLICY "waitlist_select_own" ON public.community_rag_waitlist AS PERMISSIVE FOR SELECT TO authenticated
    USING ((user_id = auth.uid()));
CREATE POLICY "company_assets_service_policy" ON public.company_assets AS PERMISSIVE FOR ALL TO service_role
    USING (true)
    WITH CHECK (true);
CREATE POLICY "company_treasury_service_policy" ON public.company_treasury AS PERMISSIVE FOR ALL TO service_role
    USING (true)
    WITH CHECK (true);
CREATE POLICY "company_treasury_movements_service_policy" ON public.company_treasury_movements AS PERMISSIVE FOR ALL TO service_role
    USING (true)
    WITH CHECK (true);
CREATE POLICY "service_role_all_docs_feedback" ON public.docs_feedback AS PERMISSIVE FOR ALL TO service_role
    USING (true)
    WITH CHECK (true);
CREATE POLICY "financial_events_outbox_service_policy" ON public.financial_events_outbox AS PERMISSIVE FOR ALL TO service_role
    USING (true)
    WITH CHECK (true);
CREATE POLICY "service_role_all_fork_likes" ON public.fork_likes AS PERMISSIVE FOR ALL TO service_role
    USING (true)
    WITH CHECK (true);
CREATE POLICY "graph_pruning_commands_service_policy" ON public.graph_pruning_commands AS PERMISSIVE FOR ALL TO service_role
    USING (true)
    WITH CHECK (true);
CREATE POLICY "owner_lee_graph_pruning_commands" ON public.graph_pruning_commands AS PERMISSIVE FOR SELECT TO authenticated
    USING ((EXISTS ( SELECT 1
   FROM rag_nodes rn
  WHERE ((rn.id = graph_pruning_commands.rag_id) AND (rn.creator_id = auth.uid())))));
CREATE POLICY "service_role_full_access" ON public.job_queue AS PERMISSIVE FOR ALL TO service_role
    USING (true)
    WITH CHECK (true);
CREATE POLICY "kpi_monthly_projections_service_policy" ON public.kpi_monthly_projections AS PERMISSIVE FOR ALL TO service_role
    USING (true)
    WITH CHECK (true);
CREATE POLICY "manual_expenses_service_policy" ON public.manual_expenses AS PERMISSIVE FOR ALL TO service_role
    USING (true)
    WITH CHECK (true);
CREATE POLICY "Creadores pueden actualizar mcp_nodes propios" ON public.mcp_nodes AS PERMISSIVE FOR UPDATE TO public
    USING ((creator_id = auth.uid()));
CREATE POLICY "Creadores pueden eliminar mcp_nodes propios" ON public.mcp_nodes AS PERMISSIVE FOR DELETE TO public
    USING ((creator_id = auth.uid()));
CREATE POLICY "Creadores pueden insertar mcp_nodes" ON public.mcp_nodes AS PERMISSIVE FOR INSERT TO public
    WITH CHECK ((creator_id = auth.uid()));
CREATE POLICY "MCP nodes públicos o propios visibles para todos" ON public.mcp_nodes AS PERMISSIVE FOR SELECT TO public
    USING (((visibility = 'public'::text) OR (creator_id = auth.uid())));
CREATE POLICY "mcp_security_audit_log_service_policy" ON public.mcp_security_audit_log AS PERMISSIVE FOR ALL TO service_role
    USING (true)
    WITH CHECK (true);
CREATE POLICY "owner_lee_mcp_security_audit_log" ON public.mcp_security_audit_log AS PERMISSIVE FOR SELECT TO authenticated
    USING ((EXISTS ( SELECT 1
   FROM rag_nodes rn
  WHERE ((rn.id = mcp_security_audit_log.rag_id) AND (rn.creator_id = auth.uid())))));
CREATE POLICY "mcp_sessions_service_policy" ON public.mcp_sessions AS PERMISSIVE FOR ALL TO service_role
    USING (true)
    WITH CHECK (true);
CREATE POLICY "Creadores de MCP ven logs de uso" ON public.mcp_usage_log AS PERMISSIVE FOR SELECT TO public
    USING ((mcp_node_id IN ( SELECT mcp_nodes.id
   FROM mcp_nodes
  WHERE (mcp_nodes.creator_id = auth.uid()))));
CREATE POLICY "usuario_actualiza_su_voto" ON public.mcp_votes AS PERMISSIVE FOR UPDATE TO public
    USING ((user_id = auth.uid()))
    WITH CHECK ((user_id = auth.uid()));
CREATE POLICY "usuario_inserta_su_voto" ON public.mcp_votes AS PERMISSIVE FOR INSERT TO public
    WITH CHECK ((user_id = auth.uid()));
CREATE POLICY "usuario_ve_su_voto" ON public.mcp_votes AS PERMISSIVE FOR SELECT TO public
    USING ((user_id = auth.uid()));
CREATE POLICY "notifications_service_policy" ON public.notifications AS PERMISSIVE FOR ALL TO service_role
    USING (true)
    WITH CHECK (true);
CREATE POLICY "owner_gestiona_notifications" ON public.notifications AS PERMISSIVE FOR ALL TO authenticated
    USING ((user_id = auth.uid()))
    WITH CHECK ((user_id = auth.uid()));
CREATE POLICY "owner_gestiona_pending" ON public.pending_knowledge_items AS PERMISSIVE FOR ALL TO public
    USING ((rag_id IN ( SELECT rag_nodes.id
   FROM rag_nodes
  WHERE (rag_nodes.creator_id = auth.uid()))))
    WITH CHECK ((rag_id IN ( SELECT rag_nodes.id
   FROM rag_nodes
  WHERE (rag_nodes.creator_id = auth.uid()))));
CREATE POLICY "owner_lee_pending" ON public.pending_knowledge_items AS PERMISSIVE FOR SELECT TO public
    USING ((rag_id IN ( SELECT rag_nodes.id
   FROM rag_nodes
  WHERE (rag_nodes.creator_id = auth.uid()))));
CREATE POLICY "owner_lee_rag_chunk_hashes" ON public.rag_chunk_hashes AS PERMISSIVE FOR SELECT TO authenticated
    USING ((EXISTS ( SELECT 1
   FROM rag_nodes rn
  WHERE ((rn.id = rag_chunk_hashes.rag_id) AND (rn.creator_id = auth.uid())))));
CREATE POLICY "rag_chunk_hashes_service_policy" ON public.rag_chunk_hashes AS PERMISSIVE FOR ALL TO service_role
    USING (true)
    WITH CHECK (true);
CREATE POLICY "rag_evaluation_models_service_policy" ON public.rag_evaluation_models AS PERMISSIVE FOR ALL TO service_role
    USING (true)
    WITH CHECK (true);
CREATE POLICY "rag_evaluation_results_service_policy" ON public.rag_evaluation_results AS PERMISSIVE FOR ALL TO service_role
    USING (true)
    WITH CHECK (true);
CREATE POLICY "Propietarios de RAG gestionan sus tools MCP" ON public.rag_mcp_tools AS PERMISSIVE FOR ALL TO public
    USING ((rag_id IN ( SELECT rag_nodes.id
   FROM rag_nodes
  WHERE (rag_nodes.creator_id = auth.uid()))));
CREATE POLICY "Propietarios de RAG ven sus tools MCP" ON public.rag_mcp_tools AS PERMISSIVE FOR SELECT TO public
    USING ((rag_id IN ( SELECT rag_nodes.id
   FROM rag_nodes
  WHERE (rag_nodes.creator_id = auth.uid()))));
CREATE POLICY "rag_sync_outbox_service_policy" ON public.rag_sync_outbox AS PERMISSIVE FOR ALL TO service_role
    USING (true)
    WITH CHECK (true);
CREATE POLICY "sql_source_configs_service_role_full_access" ON public.sql_source_configs AS PERMISSIVE FOR ALL TO service_role
    USING (true)
    WITH CHECK (true);
CREATE POLICY "owner_lee_decisions" ON public.utility_decisions AS PERMISSIVE FOR SELECT TO public
    USING ((rag_id IN ( SELECT rag_nodes.id
   FROM rag_nodes
  WHERE (rag_nodes.creator_id = auth.uid()))));
CREATE POLICY "owner_lee_ledger" ON public.utility_ledger_entries AS PERMISSIVE FOR SELECT TO public
    USING ((rag_id IN ( SELECT rag_nodes.id
   FROM rag_nodes
  WHERE (rag_nodes.creator_id = auth.uid()))));
CREATE POLICY "owner_lee_signals" ON public.utility_signals AS PERMISSIVE FOR SELECT TO public
    USING ((rag_id IN ( SELECT rag_nodes.id
   FROM rag_nodes
  WHERE (rag_nodes.creator_id = auth.uid()))));

-- ============================================================================
-- 8. FUNCTION EXECUTE GRANTS (least privilege)
-- ============================================================================

REVOKE EXECUTE ON FUNCTION public.accumulate_ledger_evidence(p_rag_id text, p_item_id text, p_item_type text, p_polarity text, p_weight numeric, p_user_id uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.accumulate_ledger_evidence(p_rag_id text, p_item_id text, p_item_type text, p_polarity text, p_weight numeric, p_user_id uuid) TO service_role;
REVOKE EXECUTE ON FUNCTION public.atomic_add_discussion_reply(p_discussion_id uuid, p_user_id uuid, p_content text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.atomic_add_discussion_reply(p_discussion_id uuid, p_user_id uuid, p_content text) TO service_role;
REVOKE EXECUTE ON FUNCTION public.atomic_add_rag_prompt(p_rag_id text, p_prompt_obj jsonb) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.atomic_add_rag_prompt(p_rag_id text, p_prompt_obj jsonb) TO service_role;
REVOKE EXECUTE ON FUNCTION public.atomic_apply_kpi_delta(p_period_month date, p_metric_key text, p_dimension text, p_gmv_delta_cents bigint, p_platform_fee_delta_cents bigint, p_creator_earnings_delta_cents bigint, p_operational_cost_delta_cents bigint, p_event_count_delta bigint, p_outbox_event_id uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.atomic_apply_kpi_delta(p_period_month date, p_metric_key text, p_dimension text, p_gmv_delta_cents bigint, p_platform_fee_delta_cents bigint, p_creator_earnings_delta_cents bigint, p_operational_cost_delta_cents bigint, p_event_count_delta bigint, p_outbox_event_id uuid) TO service_role;
REVOKE EXECUTE ON FUNCTION public.atomic_approve_and_record_contribution(p_contribution_id uuid, p_delta_q numeric, p_evaluation_model_id uuid, p_expected_version integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.atomic_approve_and_record_contribution(p_contribution_id uuid, p_delta_q numeric, p_evaluation_model_id uuid, p_expected_version integer) TO service_role;
REVOKE EXECUTE ON FUNCTION public.atomic_claim_paypal_order(p_order_id text, p_user_id uuid, p_amount numeric, p_badge_type text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.atomic_claim_paypal_order(p_order_id text, p_user_id uuid, p_amount numeric, p_badge_type text) TO service_role;
REVOKE EXECUTE ON FUNCTION public.atomic_complete_mcp_usage(p_usage_log_id uuid, p_output_json jsonb, p_duration_ms integer, p_input_json jsonb, p_platform_fee_cents integer, p_creator_earnings_cents integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.atomic_complete_mcp_usage(p_usage_log_id uuid, p_output_json jsonb, p_duration_ms integer, p_input_json jsonb, p_platform_fee_cents integer, p_creator_earnings_cents integer) TO service_role;
REVOKE EXECUTE ON FUNCTION public.atomic_create_escrow_hold(p_user_id uuid, p_amount numeric, p_rag_id text, p_description text, p_idempotency_key text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.atomic_create_escrow_hold(p_user_id uuid, p_amount numeric, p_rag_id text, p_description text, p_idempotency_key text) TO service_role;
REVOKE EXECUTE ON FUNCTION public.atomic_create_rag_aggregate(p_rag_node jsonb, p_rag_config jsonb, p_tools jsonb, p_skills jsonb, p_data_sources jsonb, p_mcp_tools jsonb, p_eval_models jsonb) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.atomic_create_rag_aggregate(p_rag_node jsonb, p_rag_config jsonb, p_tools jsonb, p_skills jsonb, p_data_sources jsonb, p_mcp_tools jsonb, p_eval_models jsonb) TO service_role;
REVOKE EXECUTE ON FUNCTION public.atomic_deduct_credits(p_user_id uuid, p_amount numeric) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.atomic_deduct_credits(p_user_id uuid, p_amount numeric) TO service_role;
REVOKE EXECUTE ON FUNCTION public.atomic_deposit(p_user_id uuid, p_amount integer, p_description text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.atomic_deposit(p_user_id uuid, p_amount integer, p_description text) TO service_role;
REVOKE EXECUTE ON FUNCTION public.atomic_direct_mcp_charge(p_consumer_user_id uuid, p_mcp_node_id uuid, p_amount integer, p_description text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.atomic_direct_mcp_charge(p_consumer_user_id uuid, p_mcp_node_id uuid, p_amount integer, p_description text) TO service_role;
REVOKE EXECUTE ON FUNCTION public.atomic_enqueue_ingestion_outbox(p_rag_id text, p_data_source_id uuid, p_target_engine text, p_operation text, p_chunks jsonb, p_payload jsonb, p_idempotency_key text, p_embedding_dimension integer, p_embedding_model_version text, p_is_final_batch boolean) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.atomic_enqueue_ingestion_outbox(p_rag_id text, p_data_source_id uuid, p_target_engine text, p_operation text, p_chunks jsonb, p_payload jsonb, p_idempotency_key text, p_embedding_dimension integer, p_embedding_model_version text, p_is_final_batch boolean) TO service_role;
REVOKE EXECUTE ON FUNCTION public.atomic_execute_utility_decision(p_decision_id uuid, p_actor_user_id uuid, p_expected_version integer, p_idempotency_key text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.atomic_execute_utility_decision(p_decision_id uuid, p_actor_user_id uuid, p_expected_version integer, p_idempotency_key text) TO service_role;
REVOKE EXECUTE ON FUNCTION public.atomic_expansion_reward(p_user_id uuid, p_amount integer, p_confirmation_id uuid, p_description text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.atomic_expansion_reward(p_user_id uuid, p_amount integer, p_confirmation_id uuid, p_description text) TO service_role;
REVOKE EXECUTE ON FUNCTION public.atomic_increment_rag_storage_usage(p_rag_id text, p_bytes_delta bigint, p_nodes_delta integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.atomic_increment_rag_storage_usage(p_rag_id text, p_bytes_delta bigint, p_nodes_delta integer) TO service_role;
REVOKE EXECUTE ON FUNCTION public.atomic_lock_campaign_funds(p_creator_id uuid, p_amount numeric, p_campaign_id uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.atomic_lock_campaign_funds(p_creator_id uuid, p_amount numeric, p_campaign_id uuid) TO service_role;
REVOKE EXECUTE ON FUNCTION public.atomic_mcp_charge(p_rag_owner_id uuid, p_rag_id text, p_mcp_node_id uuid, p_amount integer, p_description text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.atomic_mcp_charge(p_rag_owner_id uuid, p_rag_id text, p_mcp_node_id uuid, p_amount integer, p_description text) TO service_role;
REVOKE EXECUTE ON FUNCTION public.atomic_mcp_payout(p_creator_id uuid, p_amount integer, p_description text, p_usage_log_id uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.atomic_mcp_payout(p_creator_id uuid, p_amount integer, p_description text, p_usage_log_id uuid) TO service_role;
REVOKE EXECUTE ON FUNCTION public.atomic_mcp_refund(p_usage_log_id uuid, p_error_message text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.atomic_mcp_refund(p_usage_log_id uuid, p_error_message text) TO service_role;
REVOKE EXECUTE ON FUNCTION public.atomic_refund_credits(p_user_id uuid, p_amount numeric) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.atomic_refund_credits(p_user_id uuid, p_amount numeric) TO service_role;
REVOKE EXECUTE ON FUNCTION public.atomic_refund_escrow_hold(p_hold_id uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.atomic_refund_escrow_hold(p_hold_id uuid) TO service_role;
REVOKE EXECUTE ON FUNCTION public.atomic_release_paypal_order(p_order_id text, p_new_status text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.atomic_release_paypal_order(p_order_id text, p_new_status text) TO service_role;
REVOKE EXECUTE ON FUNCTION public.atomic_remove_rag_prompt(p_rag_id text, p_prompt_id text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.atomic_remove_rag_prompt(p_rag_id text, p_prompt_id text) TO service_role;
REVOKE EXECUTE ON FUNCTION public.atomic_settle_campaign(p_campaign_id uuid, p_distributions jsonb, p_creator_id uuid, p_refund numeric, p_idempotency_key text, p_strategy text, p_settled_by uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.atomic_settle_campaign(p_campaign_id uuid, p_distributions jsonb, p_creator_id uuid, p_refund numeric, p_idempotency_key text, p_strategy text, p_settled_by uuid) TO service_role;
REVOKE EXECUTE ON FUNCTION public.atomic_settle_chat_escrow_with_fee(p_escrow_id uuid, p_real_cost_cents integer, p_rag_id text, p_platform_fee_cents integer, p_response_payload jsonb) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.atomic_settle_chat_escrow_with_fee(p_escrow_id uuid, p_real_cost_cents integer, p_rag_id text, p_platform_fee_cents integer, p_response_payload jsonb) TO service_role;
REVOKE EXECUTE ON FUNCTION public.atomic_settle_paypal_order(p_order_id text, p_capture_id text, p_user_id uuid, p_amount numeric, p_badge_type text, p_idempotency_key text, p_gateway_payload jsonb) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.atomic_settle_paypal_order(p_order_id text, p_capture_id text, p_user_id uuid, p_amount numeric, p_badge_type text, p_idempotency_key text, p_gateway_payload jsonb) TO service_role;
REVOKE EXECUTE ON FUNCTION public.atomic_toggle_fork_like(p_rag_id text, p_user_id uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.atomic_toggle_fork_like(p_rag_id text, p_user_id uuid) TO service_role;
REVOKE EXECUTE ON FUNCTION public.atomic_toggle_star(p_rag_id text, p_user_id text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.atomic_toggle_star(p_rag_id text, p_user_id text) TO service_role;
REVOKE EXECUTE ON FUNCTION public.atomic_transition_pending_item(p_item_id uuid, p_new_status text, p_expected_version integer, p_validated_by uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.atomic_transition_pending_item(p_item_id uuid, p_new_status text, p_expected_version integer, p_validated_by uuid) TO service_role;
REVOKE EXECUTE ON FUNCTION public.atomic_undo_utility_decision(p_decision_id uuid, p_actor_user_id uuid, p_reason text, p_expected_version integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.atomic_undo_utility_decision(p_decision_id uuid, p_actor_user_id uuid, p_reason text, p_expected_version integer) TO service_role;
REVOKE EXECUTE ON FUNCTION public.atomic_update_treasury(p_new_balance_cents bigint, p_expected_version integer, p_reason text, p_actor_id uuid, p_metadata jsonb) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.atomic_update_treasury(p_new_balance_cents bigint, p_expected_version integer, p_reason text, p_actor_id uuid, p_metadata jsonb) TO service_role;
REVOKE EXECUTE ON FUNCTION public.atomic_upsert_utility_signals(p_signals jsonb) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.atomic_upsert_utility_signals(p_signals jsonb) TO service_role;
REVOKE EXECUTE ON FUNCTION public.claim_job_atomic(p_instance_id text, p_lock_until timestamp with time zone, p_now timestamp with time zone) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.claim_job_atomic(p_instance_id text, p_lock_until timestamp with time zone, p_now timestamp with time zone) TO service_role;
REVOKE EXECUTE ON FUNCTION public.claim_outbox_event_atomic(p_table_name text, p_lock_seconds integer, p_batch_size integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.claim_outbox_event_atomic(p_table_name text, p_lock_seconds integer, p_batch_size integer) TO service_role;
REVOKE EXECUTE ON FUNCTION public.cleanup_uploading_source(p_data_source_id uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.cleanup_uploading_source(p_data_source_id uuid) TO service_role;
REVOKE EXECUTE ON FUNCTION public.decrement_script_votes(p_script_id uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.decrement_script_votes(p_script_id uuid) TO service_role;
REVOKE EXECUTE ON FUNCTION public.decrement_stars(p_rag_id text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.decrement_stars(p_rag_id text) TO service_role;
REVOKE EXECUTE ON FUNCTION public.get_community_tier_usage(p_user_id uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.get_community_tier_usage(p_user_id uuid) TO service_role;
REVOKE EXECUTE ON FUNCTION public.get_docs_feedback_stats(p_page_path text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.get_docs_feedback_stats(p_page_path text) TO service_role;
REVOKE EXECUTE ON FUNCTION public.get_fork_counts(p_rag_ids text[]) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.get_fork_counts(p_rag_ids text[]) TO service_role;
REVOKE EXECUTE ON FUNCTION public.get_mcp_vote_aggregates(p_mcp_node_id uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.get_mcp_vote_aggregates(p_mcp_node_id uuid) TO service_role;
REVOKE EXECUTE ON FUNCTION public.get_mcp_vote_aggregates_batch(p_mcp_node_ids uuid[]) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.get_mcp_vote_aggregates_batch(p_mcp_node_ids uuid[]) TO service_role;
REVOKE EXECUTE ON FUNCTION public.get_queue_health_counts() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.get_queue_health_counts() TO service_role;
REVOKE EXECUTE ON FUNCTION public.get_reconcilable_campaigns() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.get_reconcilable_campaigns() TO service_role;
REVOKE EXECUTE ON FUNCTION public.get_revenue_concentration(p_months integer, p_top_n integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.get_revenue_concentration(p_months integer, p_top_n integer) TO service_role;
REVOKE EXECUTE ON FUNCTION public.get_top_competitions(p_limit integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.get_top_competitions(p_limit integer) TO service_role;
REVOKE EXECUTE ON FUNCTION public.get_top_trending(p_limit integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.get_top_trending(p_limit integer) TO service_role;
REVOKE EXECUTE ON FUNCTION public.increment_script_votes(p_script_id uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.increment_script_votes(p_script_id uuid) TO service_role;
REVOKE EXECUTE ON FUNCTION public.increment_stars(p_rag_id text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.increment_stars(p_rag_id text) TO service_role;
GRANT EXECUTE ON FUNCTION public.prevent_audit_log_mutation() TO anon, authenticated, service_role;
REVOKE EXECUTE ON FUNCTION public.prevent_transactions_mutation() FROM PUBLIC, anon, authenticated, service_role;
REVOKE EXECUTE ON FUNCTION public.purge_expired_operational_data(p_batch_size integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.purge_expired_operational_data(p_batch_size integer) TO service_role;
REVOKE EXECUTE ON FUNCTION public.reconcile_expired_job_locks_atomic(p_max_retries integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.reconcile_expired_job_locks_atomic(p_max_retries integer) TO service_role;
REVOKE EXECUTE ON FUNCTION public.refresh_materialized_view(view_name text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.refresh_materialized_view(view_name text) TO service_role;
REVOKE EXECUTE ON FUNCTION public.resolve_rag_route_by_slug(p_slug_or_id text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.resolve_rag_route_by_slug(p_slug_or_id text) TO service_role;
REVOKE EXECUTE ON FUNCTION public.search_community_benchmarks(p_query text, p_resource_type text, p_limit integer, p_exclude_resource_id text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.search_community_benchmarks(p_query text, p_resource_type text, p_limit integer, p_exclude_resource_id text) TO service_role;
GRANT EXECUTE ON FUNCTION public.update_modified_column() TO anon, authenticated, service_role;
REVOKE EXECUTE ON FUNCTION public.vault_load_keyring() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.vault_load_keyring() TO service_role;
REVOKE EXECUTE ON FUNCTION public.vault_register_dek(p_key_version text, p_hex_key text, p_make_active boolean) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.vault_register_dek(p_key_version text, p_hex_key text, p_make_active boolean) TO service_role;
