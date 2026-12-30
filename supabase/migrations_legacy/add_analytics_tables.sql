-- ============================================================
-- FASE 1: ANALYTICS & COST TRACKING
-- ============================================================

-- 1. EVENTOS DE USUARIO (para MAU, DAU, funnels, stickiness)
CREATE TABLE IF NOT EXISTS user_events (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  session_id UUID,
  event_type TEXT NOT NULL,
  event_data JSONB DEFAULT '{}',
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX idx_user_events_user_time ON user_events(user_id, created_at DESC);
CREATE INDEX idx_user_events_type_time ON user_events(event_type, created_at DESC);
CREATE INDEX idx_user_events_date ON user_events(DATE(created_at));

COMMENT ON TABLE user_events IS 'Product analytics events for funnels, retention, and engagement';

-- 2. SESIONES DE USUARIO (para DAU/MAU, duración de sesión)
CREATE TABLE IF NOT EXISTS user_sessions (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  started_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  ended_at TIMESTAMPTZ,
  ip_address TEXT,
  user_agent TEXT,
  page_views INTEGER DEFAULT 0
);

CREATE INDEX idx_user_sessions_user ON user_sessions(user_id, started_at DESC);
CREATE INDEX idx_user_sessions_date ON user_sessions(DATE(started_at));

COMMENT ON TABLE user_sessions IS 'User session tracking for engagement metrics';

-- 3. COSTOS OPERATIVOS (Grupo B — datos de proveedores)
CREATE TABLE IF NOT EXISTS operational_costs (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  provider TEXT NOT NULL,
  service TEXT NOT NULL,
  billing_period DATE NOT NULL,
  amount_cents INTEGER NOT NULL,
  currency TEXT DEFAULT 'USD',
  invoice_url TEXT,
  notes TEXT,
  raw_data JSONB DEFAULT '{}',
  ingested_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE UNIQUE INDEX idx_opcosts_unique ON operational_costs(provider, service, billing_period);
CREATE INDEX idx_opcosts_period ON operational_costs(billing_period DESC);

COMMENT ON TABLE operational_costs IS 'Centralized operational costs from all providers (Supabase, Neo4j, Render, etc.)';

-- 4. ASIGNACIÓN DE COSTOS A TRANSACCIONES (para Gross Margin)
CREATE TABLE IF NOT EXISTS cost_allocations (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  cost_id UUID NOT NULL REFERENCES operational_costs(id) ON DELETE CASCADE,
  transaction_id UUID REFERENCES transactions(id) ON DELETE SET NULL,
  rag_node_id UUID REFERENCES rag_nodes(id) ON DELETE SET NULL,
  allocated_cents INTEGER NOT NULL,
  allocation_method TEXT NOT NULL DEFAULT 'proportional',
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX idx_costalloc_cost ON cost_allocations(cost_id);
CREATE INDEX idx_costalloc_tx ON cost_allocations(transaction_id);

COMMENT ON TABLE cost_allocations IS 'Maps infrastructure costs to specific transactions for gross margin calculation';

-- 5. INGRESO DE USUARIO POR MES (para NRR, cohortes, LTV)
CREATE TABLE IF NOT EXISTS user_monthly_revenue (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  year_month DATE NOT NULL,
  revenue_cents INTEGER NOT NULL DEFAULT 0,
  transactions_count INTEGER NOT NULL DEFAULT 0,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE UNIQUE INDEX idx_umr_unique ON user_monthly_revenue(user_id, year_month);
CREATE INDEX idx_umr_month ON user_monthly_revenue(year_month DESC);

COMMENT ON TABLE user_monthly_revenue IS 'Per-user monthly revenue for cohort retention and NRR calculations';

-- 6. ADQUISICIÓN DE USUARIO (UTM, referrer, source)
ALTER TABLE users ADD COLUMN IF NOT EXISTS acquisition_source TEXT;
ALTER TABLE users ADD COLUMN IF NOT EXISTS acquisition_medium TEXT;
ALTER TABLE users ADD COLUMN IF NOT EXISTS acquisition_campaign TEXT;
ALTER TABLE users ADD COLUMN IF NOT EXISTS acquisition_referrer TEXT;
ALTER TABLE users ADD COLUMN IF NOT EXISTS acquired_at TIMESTAMPTZ;

COMMENT ON COLUMN users.acquisition_source IS 'utm_source or direct/organic/paid/referral';
COMMENT ON COLUMN users.acquisition_medium IS 'utm_medium';
COMMENT ON COLUMN users.acquisition_campaign IS 'utm_campaign';

-- 7. PLATFORM FEE en transactions (para Take Rate real)
ALTER TABLE transactions ADD COLUMN IF NOT EXISTS platform_fee_cents INTEGER DEFAULT 0;
ALTER TABLE transactions ADD COLUMN IF NOT EXISTS creator_earnings_cents INTEGER DEFAULT 0;

COMMENT ON COLUMN transactions.platform_fee_cents IS 'What Solertis keeps from this transaction';
COMMENT ON COLUMN transactions.creator_earnings_cents IS 'What the creator receives (gross - platform_fee)';

-- 8. MATERIALIZED VIEWS — Revenue mensual por stream
CREATE MATERIALIZED VIEW IF NOT EXISTS mv_monthly_revenue AS
SELECT
  DATE_TRUNC('month', created_at)::DATE AS month,
  type AS stream,
  COUNT(*) AS transaction_count,
  SUM(ABS(amount)) AS total_amount_cents,
  SUM(platform_fee_cents) AS total_platform_fee_cents,
  COUNT(DISTINCT user_id) AS unique_users
FROM transactions
WHERE status = 'completed' OR status IS NULL
GROUP BY 1, 2
ORDER BY 1 DESC, 2;

CREATE UNIQUE INDEX IF NOT EXISTS idx_mv_monthly_rev ON mv_monthly_revenue(month, stream);

COMMENT ON MATERIALIZED VIEW mv_monthly_revenue IS 'Monthly revenue aggregation by transaction type';

-- 9. MV — KPIs de plataforma por mes
CREATE MATERIALIZED VIEW IF NOT EXISTS mv_platform_kpis AS
WITH monthly_stats AS (
  SELECT
    DATE_TRUNC('month', t.created_at)::DATE AS month,
    COUNT(DISTINCT t.user_id) AS paying_users,
    COUNT(DISTINCT rn.id) FILTER (WHERE rn.creator_id = t.user_id) AS active_creators,
    COUNT(DISTINCT t.user_id) FILTER (WHERE rn.creator_id IS DISTINCT FROM t.user_id) AS active_consumers,
    SUM(ABS(t.amount)) FILTER (WHERE t.type = 'consumption') AS chat_gmv_cents,
    SUM(ABS(t.amount)) FILTER (WHERE t.type = 'deposit') AS deposits_cents,
    COUNT(DISTINCT t.id) FILTER (WHERE t.type = 'consumption') AS chat_transactions,
    SUM(t.platform_fee_cents) AS total_platform_fee_cents
  FROM transactions t
  LEFT JOIN rag_nodes rn ON rn.id = t.rag_id
  WHERE t.status IS DISTINCT FROM 'failed'
  GROUP BY 1
)
SELECT
  month,
  paying_users,
  active_creators,
  active_consumers,
  CASE WHEN active_consumers > 0
    THEN ROUND(active_creators::NUMERIC / active_consumers, 2)
    ELSE NULL END AS liquidity_ratio,
  chat_gmv_cents,
  deposits_cents,
  chat_transactions,
  total_platform_fee_cents,
  CASE WHEN chat_gmv_cents > 0
    THEN ROUND(total_platform_fee_cents::NUMERIC / chat_gmv_cents * 100, 2)
    ELSE NULL END AS take_rate_pct
FROM monthly_stats
ORDER BY month DESC;

CREATE UNIQUE INDEX IF NOT EXISTS idx_mv_kpis_month ON mv_platform_kpis(month);

COMMENT ON MATERIALIZED VIEW mv_platform_kpis IS 'Monthly platform health KPIs: liquidity, GMV, take rate';

-- Permisos
GRANT ALL ON user_events TO service_role;
GRANT ALL ON user_sessions TO service_role;
GRANT ALL ON operational_costs TO service_role;
GRANT ALL ON cost_allocations TO service_role;
GRANT ALL ON user_monthly_revenue TO service_role;
GRANT SELECT ON mv_monthly_revenue TO service_role;
GRANT SELECT ON mv_platform_kpis TO service_role;
