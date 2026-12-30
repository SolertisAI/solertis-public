-- RPC para refrescar materialized views
CREATE OR REPLACE FUNCTION refresh_materialized_view(view_name TEXT)
RETURNS VOID
LANGUAGE plpgsql
SECURITY DEFINER
AS $$
BEGIN
  EXECUTE format('REFRESH MATERIALIZED VIEW CONCURRENTLY %I', view_name);
END;
$$;

GRANT EXECUTE ON FUNCTION refresh_materialized_view TO service_role;

-- RPC para obtener concentración de ingresos
CREATE OR REPLACE FUNCTION get_revenue_concentration(p_months INTEGER DEFAULT 3, p_top_n INTEGER DEFAULT 10)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
AS $$
DECLARE
  result JSONB;
BEGIN
  WITH creator_revenue AS (
    SELECT
      rn.creator_id,
      SUM(ABS(t.amount)) AS revenue_cents
    FROM transactions t
    JOIN rag_nodes rn ON rn.id = t.rag_id
    WHERE t.type IN ('consumption', 'mcp_debit')
      AND t.created_at >= NOW() - (p_months || ' months')::INTERVAL
    GROUP BY rn.creator_id
    ORDER BY revenue_cents DESC
  ),
  totals AS (
    SELECT SUM(revenue_cents) AS total FROM creator_revenue
  ),
  top_creators AS (
    SELECT jsonb_agg(
      jsonb_build_object(
        'creator_id', creator_id,
        'revenue_cents', revenue_cents
      )
      ORDER BY revenue_cents DESC
    ) AS top
    FROM creator_revenue
    LIMIT p_top_n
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
