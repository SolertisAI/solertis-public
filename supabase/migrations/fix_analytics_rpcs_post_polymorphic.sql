-- =====================================================================
-- Migration: fix_analytics_rpcs_post_polymorphic
-- Correcciones post-migración polimórfica (2026-07-23):
--  1. Reemplaza RPCs rotas (refresh_materialized_view, get_revenue_concentration,
--     atomic_settle_chat_escrow_with_fee) por versiones que usan resource_id
--     en vez de la columna legacy rag_id (dropeada).
--  2. Reemplaza mv_platform_kpis (joinea t.rag_id roto) por mv_monthly_kpis_by_type.
--  3. Crea mv_active_resources (RAG-only para Fase 1, se extiende en Fase 3).
--  4. Corrige cost_allocations.rag_node_id de UUID a TEXT.
-- =====================================================================

-- ── 1. Fix cost_allocations.rag_node_id: UUID → TEXT ──────────────────────────
-- El FK previo (UUID) falló al crearse (rag_nodes.id es TEXT); lo dropeamos
-- y cambiamos el tipo de la columna.
ALTER TABLE IF EXISTS public.cost_allocations
    DROP CONSTRAINT IF EXISTS cost_allocations_rag_node_id_fkey;

ALTER TABLE IF EXISTS public.cost_allocations
    ALTER COLUMN rag_node_id TYPE TEXT;

ALTER TABLE IF EXISTS public.cost_allocations
    ADD COLUMN IF NOT EXISTS resource_type TEXT DEFAULT 'rag';

-- ── 2. Reemplazar RPC refresh_materialized_view ──────────────────────────────
-- Bug: CONCURRENTLY dentro de función plpgsql → "cannot be executed inside a
-- transaction block". Recreamos sin CONCURRENTLY (el cron usa pg directo).
DROP FUNCTION IF EXISTS public.refresh_materialized_view(TEXT);

CREATE OR REPLACE FUNCTION refresh_materialized_view(view_name TEXT)
RETURNS VOID
LANGUAGE plpgsql
SECURITY DEFINER
AS $$
BEGIN
  EXECUTE format('REFRESH MATERIALIZED VIEW %I', view_name);
END;
$$;

GRANT EXECUTE ON FUNCTION refresh_materialized_view TO service_role;

-- ── 3. Reemplazar RPC atomic_settle_chat_escrow_with_fee ─────────────────────
-- Bug anterior: p_rag_id UUID (colisiona con rag_nodes.id TEXT), inserta en
-- transactions.rag_id (columna dropeada), reference_id con sufijo '_earn'
-- (UUID inválido). Corregido: p_rag_id TEXT, resource_id/resource_type,
-- reference_id = p_escrow_id en ambas filas.
DROP FUNCTION IF EXISTS public.atomic_settle_chat_escrow_with_fee(UUID, INTEGER, UUID, INTEGER);
DROP FUNCTION IF EXISTS public.atomic_settle_chat_escrow_with_fee(UUID, INTEGER, TEXT, INTEGER);

CREATE OR REPLACE FUNCTION atomic_settle_chat_escrow_with_fee(
  p_escrow_id UUID,
  p_real_cost_cents INTEGER,
  p_rag_id TEXT,
  p_platform_fee_cents INTEGER DEFAULT 0
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
AS $$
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

  UPDATE users SET credits = credits + v_refund_cents WHERE id = v_consumer_id;
  UPDATE users SET credits = credits + (p_real_cost_cents - p_platform_fee_cents) WHERE id = v_creator_id;

  UPDATE escrow_holds SET status = 'settled', settled_at = now() WHERE id = p_escrow_id;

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
$$;

GRANT EXECUTE ON FUNCTION atomic_settle_chat_escrow_with_fee TO service_role;

-- ── 4. Reemplazar mv_platform_kpis → mv_monthly_kpis_by_type ─────────────────
-- La vista anterior (mv_platform_kpis) joinea t.rag_id que ya no existe.
-- La nueva vista usa resource_type y es polimórfica.
DROP MATERIALIZED VIEW IF EXISTS public.mv_platform_kpis CASCADE;

CREATE MATERIALIZED VIEW IF NOT EXISTS mv_monthly_kpis_by_type AS
SELECT
  DATE_TRUNC('month', t.created_at)::DATE AS month,
  COALESCE(t.resource_type, 'rag') AS resource_type,
  COUNT(DISTINCT t.user_id) AS paying_users,
  SUM(ABS(t.amount)) AS gmv_cents,
  SUM(t.platform_fee_cents) AS platform_fee_cents,
  COUNT(*) AS transaction_count,
  CASE WHEN SUM(ABS(t.amount)) > 0
    THEN ROUND(SUM(t.platform_fee_cents)::NUMERIC / SUM(ABS(t.amount)) * 100, 2)
    ELSE NULL
  END AS take_rate_pct
FROM transactions t
WHERE t.status IS DISTINCT FROM 'failed'
GROUP BY 1, 2
ORDER BY 1 DESC, 2;

CREATE UNIQUE INDEX IF NOT EXISTS idx_mv_kpis_type ON mv_monthly_kpis_by_type(month, resource_type);

-- ── 5. Crear mv_active_resources (RAG-only, Fase 1) ──────────────────────────
CREATE MATERIALIZED VIEW IF NOT EXISTS mv_active_resources AS
SELECT
  DATE_TRUNC('month', created_at)::DATE AS month,
  'rag' AS resource_type,
  COUNT(*) FILTER (WHERE visibility = 'public') AS total_public,
  COUNT(*) FILTER (WHERE visibility = 'public' AND updated_at >= NOW() - INTERVAL '30 days') AS active_30d
FROM rag_nodes
GROUP BY 1;

CREATE UNIQUE INDEX IF NOT EXISTS idx_mv_active_res ON mv_active_resources(month, resource_type);

-- ── 6. Reemplazar RPC get_revenue_concentration (versión RAG-only) ────────────
-- Bug anterior: joinea t.rag_id (columna dropeada).
-- Versión RAG-only para Fase 1. En Fase 3 se extiende con MCP.
DROP FUNCTION IF EXISTS public.get_revenue_concentration(INTEGER, INTEGER);

CREATE OR REPLACE FUNCTION get_revenue_concentration(p_months INTEGER DEFAULT 3, p_top_n INTEGER DEFAULT 10)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
AS $$
DECLARE result JSONB;
BEGIN
  WITH creator_revenue AS (
    SELECT
      rn.creator_id,
      SUM(ABS(t.amount)) AS revenue_cents
    FROM transactions t
    JOIN rag_nodes rn ON rn.id = t.resource_id
    WHERE t.resource_type = 'rag'
      AND t.type IN ('consumption')
      AND t.created_at >= NOW() - (p_months || ' months')::INTERVAL
    GROUP BY rn.creator_id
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
