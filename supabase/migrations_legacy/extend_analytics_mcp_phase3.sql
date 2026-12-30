-- =====================================================================
-- Migration: extend_analytics_mcp_phase3
-- Extiende las materialized views y RPCs para incluir MCP Nodes
-- (Fase 3.5 del integration plan).
-- =====================================================================

-- ── 1. Recrear mv_active_resources (RAG + MCP) ──────────────────────────────
DROP MATERIALIZED VIEW IF EXISTS public.mv_active_resources CASCADE;

CREATE MATERIALIZED VIEW IF NOT EXISTS mv_active_resources AS
SELECT
  DATE_TRUNC('month', created_at)::DATE AS month,
  'rag' AS resource_type,
  COUNT(*) FILTER (WHERE visibility = 'public') AS total_public,
  COUNT(*) FILTER (WHERE visibility = 'public' AND updated_at >= NOW() - INTERVAL '30 days') AS active_30d
FROM rag_nodes
GROUP BY 1
UNION ALL
SELECT
  DATE_TRUNC('month', created_at)::DATE AS month,
  'mcp' AS resource_type,
  COUNT(*) FILTER (WHERE visibility = 'public'),
  COUNT(*) FILTER (WHERE visibility = 'public' AND updated_at >= NOW() - INTERVAL '30 days')
FROM mcp_nodes
GROUP BY 1;

CREATE UNIQUE INDEX IF NOT EXISTS idx_mv_active_res ON mv_active_resources(month, resource_type);

-- ── 2. Recrear get_revenue_concentration (RAG + MCP) ───────────────────────
DROP FUNCTION IF EXISTS public.get_revenue_concentration(INTEGER, INTEGER);

CREATE OR REPLACE FUNCTION get_revenue_concentration(p_months INTEGER DEFAULT 3, p_top_n INTEGER DEFAULT 10)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
AS $$
DECLARE result JSONB;
BEGIN
  WITH all_creators AS (
    SELECT id AS resource_id, creator_id FROM rag_nodes
    UNION ALL
    SELECT id::TEXT AS resource_id, creator_id FROM mcp_nodes
  ),
  creator_revenue AS (
    SELECT
      ac.creator_id,
      SUM(ABS(t.amount)) AS revenue_cents
    FROM transactions t
    JOIN all_creators ac ON ac.resource_id = t.resource_id
    WHERE t.type IN ('consumption', 'mcp_debit')
      AND t.created_at >= NOW() - (p_months || ' months')::INTERVAL
    GROUP BY ac.creator_id
    ORDER BY revenue_cents DESC
  ),
  totals AS (
    SELECT SUM(revenue_cents) AS total FROM creator_revenue
  ),
  top_creators AS (
    SELECT jsonb_agg(
      jsonb_build_object('creator_id', creator_id, 'revenue_cents', revenue_cents)
      ORDER BY revenue_cents DESC
    ) AS top
    FROM creator_revenue LIMIT p_top_n
  )
  SELECT jsonb_build_object(
    'top_creators', COALESCE((SELECT top FROM top_creators), '[]'::jsonb),
    'top_n_percent_of_total', CASE
      WHEN (SELECT total FROM totals) > 0 THEN
        ROUND(
          (SELECT SUM(revenue_cents) FROM (SELECT revenue_cents FROM creator_revenue LIMIT p_top_n) sub)::NUMERIC
          / (SELECT total FROM totals) * 100, 1)
      ELSE 0 END,
    'total_revenue_cents', COALESCE((SELECT total FROM totals), 0)
  ) INTO result;
  RETURN result;
END;
$$;

GRANT EXECUTE ON FUNCTION get_revenue_concentration TO service_role;
