-- Migration: Create materialized views and tables for the Admin Dashboard
--
-- Creates the minimal set needed by AnalyticsService.getFullDashboard():
--   mv_monthly_revenue     → GMV, MRR
--   mv_monthly_kpis_by_type → Platform KPIs
--   user_monthly_revenue   → Retention (table)
--   operational_costs      → Costs (table)
--
-- Run in Supabase SQL Editor:
--   https://supabase.com/dashboard/project/YOUR_SUPABASE_PROJECT_REF/sql/new

-- 1. Monthly revenue materialized view (from transactions)
CREATE MATERIALIZED VIEW IF NOT EXISTS mv_monthly_revenue AS
SELECT
  DATE_TRUNC('month', created_at)::DATE AS month,
  COALESCE(type, 'consumption') AS stream,
  COUNT(*) AS transaction_count,
  SUM(ABS(COALESCE(amount, 0))) AS total_amount_cents,
  SUM(COALESCE(platform_fee_cents, 0)) AS total_platform_fee_cents,
  COUNT(DISTINCT user_id) AS unique_users
FROM transactions
GROUP BY 1, 2
ORDER BY 1 DESC, 2;

CREATE UNIQUE INDEX IF NOT EXISTS idx_mv_monthly_rev ON mv_monthly_revenue(month, stream);

-- 2. Monthly KPIs by resource type (RAG + MCP)
CREATE MATERIALIZED VIEW IF NOT EXISTS mv_monthly_kpis_by_type AS
WITH monthly_tx AS (
  SELECT
    DATE_TRUNC('month', t.created_at)::DATE AS month,
    COALESCE(t.resource_type, 'rag') AS resource_type,
    COUNT(*) AS transaction_count,
    COUNT(DISTINCT t.user_id) AS paying_users,
    SUM(ABS(COALESCE(t.amount, 0))) AS gmv_cents,
    SUM(COALESCE(t.platform_fee_cents, 0)) AS platform_fee_cents
  FROM transactions t
  WHERE t.type IN ('consumption', 'mcp_debit')
  GROUP BY 1, 2
)
SELECT
  month,
  resource_type,
  paying_users,
  transaction_count,
  gmv_cents,
  platform_fee_cents,
  CASE WHEN gmv_cents > 0
    THEN ROUND((platform_fee_cents::NUMERIC / gmv_cents::NUMERIC) * 100, 2)
    ELSE 0
  END AS take_rate_pct
FROM monthly_tx
ORDER BY month DESC, resource_type;

CREATE UNIQUE INDEX IF NOT EXISTS idx_mv_kpis_type ON mv_monthly_kpis_by_type(month, resource_type);

-- 3. User monthly revenue table (for retention/cohort)
CREATE TABLE IF NOT EXISTS user_monthly_revenue (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  year_month DATE NOT NULL,
  revenue_cents INTEGER NOT NULL DEFAULT 0,
  transactions_count INTEGER NOT NULL DEFAULT 0,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_umr_unique ON user_monthly_revenue(user_id, year_month);
CREATE INDEX IF NOT EXISTS idx_umr_month ON user_monthly_revenue(year_month DESC);

-- 4. Operational costs table (for provider cost tracking)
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

CREATE UNIQUE INDEX IF NOT EXISTS idx_opcosts_unique ON operational_costs(provider, service, billing_period);
CREATE INDEX IF NOT EXISTS idx_opcosts_period ON operational_costs(billing_period DESC);

-- 5. Grant SELECT on materialized views to authenticated roles
GRANT SELECT ON mv_monthly_revenue TO anon, authenticated, service_role;
GRANT SELECT ON mv_monthly_kpis_by_type TO anon, authenticated, service_role;
GRANT ALL ON user_monthly_revenue TO service_role;
GRANT ALL ON operational_costs TO service_role;

-- 6. Refresh function for cron
CREATE OR REPLACE FUNCTION public.refresh_materialized_view(view_name TEXT)
RETURNS void AS $$
BEGIN
  EXECUTE format('REFRESH MATERIALIZED VIEW %I', view_name);
END;
$$ LANGUAGE plpgsql SECURITY DEFINER;
