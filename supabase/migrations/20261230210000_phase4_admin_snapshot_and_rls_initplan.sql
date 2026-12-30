-- =============================================================================
-- Migration: 20261230210000_phase4_admin_snapshot_and_rls_initplan.sql
-- Phase 4 — Sprint 4.1 (D17 + 2A.2):
--   1. Read-only analytical RPC `public.get_admin_dashboard_snapshot`
--      (restricted strictly to `service_role`).
--   2. RLS `auth_rls_initplan` (24 -> 0) and `multiple_permissive_policies`
--      (12 -> 0) cleanup using exact `(select auth.uid())` wrappers and
--      dropping the 2 redundant `FOR SELECT` twin policies.
-- =============================================================================

-- -----------------------------------------------------------------------------
-- 1. Analytical Admin Dashboard Snapshot RPC (100% read-only SELECT)
-- -----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.get_admin_dashboard_snapshot(
  p_months integer DEFAULT 12,
  p_startup_months integer DEFAULT 12
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_months integer := GREATEST(1, LEAST(COALESCE(p_months, 12), 120));
  v_startup_months integer := GREATEST(1, LEAST(COALESCE(p_startup_months, 12), 120));
  v_since timestamptz := NOW() - make_interval(days => v_months * 30);
  v_start_date_str text := to_char((NOW() - make_interval(days => v_months * 30))::date, 'YYYY-MM-DD');
  v_since_3m timestamptz := NOW() - interval '90 days';
  v_start_date_3m_str text := to_char((NOW() - interval '90 days')::date, 'YYYY-MM-DD');
  v_startup_since timestamptz := NOW() - make_interval(days => v_startup_months * 30);
  v_startup_start_date_str text := to_char((NOW() - make_interval(days => v_startup_months * 30))::date, 'YYYY-MM-DD');

  -- GMV / MRR / KPIs
  v_gmv_monthly jsonb := '[]'::jsonb;
  v_gmv_total_cents numeric := 0;
  v_mrr_cents numeric := 0;
  v_arr_cents numeric := 0;
  v_kpis jsonb := '[]'::jsonb;
  v_gmv_by_type jsonb := '{}'::jsonb;

  -- Take Rate (period & 3m for gross margin)
  v_take_fee_cents numeric := 0;
  v_take_gross_raw numeric := 0;
  v_take_gmv_cents numeric := 0;
  v_take_rate_pct numeric := 0;
  v_take_fee_3m_cents numeric := 0;

  -- Liquidity
  v_active_consumers integer := 0;
  v_active_creators integer := 0;
  v_liquidity_ratio numeric := NULL;
  v_liquidity_kpis jsonb := '[]'::jsonb;

  -- Escrow Health
  v_escrow_total integer := 0;
  v_escrow_settled integer := 0;
  v_escrow_expired integer := 0;
  v_escrow_success_pct numeric := 0;

  -- Operational Costs (period)
  v_etl_total_cents numeric := 0;
  v_manual_total_cents numeric := 0;
  v_asset_amort_cents numeric := 0;
  v_costs_total_cents numeric := 0;
  v_costs_by_provider jsonb := '{}'::jsonb;
  v_costs_items jsonb := '[]'::jsonb;
  v_asset_items jsonb := '[]'::jsonb;

  -- Operational Costs (3m for burn_rate / startup_metrics parity)
  v_etl_3m_cents numeric := 0;
  v_manual_3m_cents numeric := 0;
  v_asset_amort_3m_cents numeric := 0;
  v_costs_3m_total_cents numeric := 0;

  -- Burn Rate & Default Projection
  v_avg_monthly_cost_cents numeric := 0;
  v_net_burn_cents numeric := 0;
  v_avg_monthly_cost_3m_cents numeric := 0;
  v_net_burn_3m_cents numeric := 0;
  v_projection jsonb := '{}'::jsonb;
  v_gmv_len integer := 0;
  v_recent_gmv numeric := 0;
  v_older_gmv numeric := 0;
  v_growth_rate numeric := 0;
  v_current_burn numeric := 0;
  v_months_to_zero integer := 0;
  v_i integer;

  -- Adoption
  v_rag_count integer := 0;
  v_mcp_count integer := 0;

  -- Startup Metrics
  v_marketing_cents numeric := 0;
  v_new_paying_users integer := 0;
  v_cac_cents numeric := 0;
  v_arpu_cents numeric := 0;
  v_churn_rate numeric := 0.05;
  v_retention_r1 numeric := NULL;
  v_lifespan_months numeric := 20;
  v_ltv_cents numeric := 0;
  v_ltv_cac_ratio numeric := 0;
  v_ltv_health text := 'yellow';
  v_direct_ai_costs_cents numeric := 0;
  v_gross_margin_pct numeric := 0;
  v_cash_balance_cents numeric := 0;
  v_runway_json jsonb := '"profitable"'::jsonb;
  v_runway_val numeric := NULL;
  v_runway_health text := 'green';
BEGIN
  -- 1. GMV (prefer kpi_monthly_projections where dimension='global'; fallback mv_monthly_revenue)
  SELECT
    COALESCE(jsonb_agg(row_obj), '[]'::jsonb),
    COALESCE(SUM((row_obj->>'total_amount_cents')::numeric), 0)
  INTO v_gmv_monthly, v_gmv_total_cents
  FROM (
    SELECT jsonb_build_object(
      'month', period_month,
      'total_amount_cents', COALESCE(gmv_cents, 0),
      'total_platform_fee_cents', COALESCE(platform_fee_cents, 0),
      'total_creator_earnings_cents', COALESCE(creator_earnings_cents, 0),
      'transaction_count', COALESCE(event_count, 0),
      'source', 'kpi_monthly_projections'
    ) AS row_obj
    FROM public.kpi_monthly_projections
    WHERE dimension = 'global'
    ORDER BY period_month DESC
    LIMIT v_months
  ) sub_proj;

  IF jsonb_array_length(v_gmv_monthly) = 0 THEN
    SELECT
      COALESCE(jsonb_agg(to_jsonb(sub_rev)), '[]'::jsonb),
      COALESCE(SUM(COALESCE(sub_rev.total_amount_cents, 0)), 0)
    INTO v_gmv_monthly, v_gmv_total_cents
    FROM (
      SELECT
        month,
        stream,
        transaction_count,
        total_amount_cents,
        total_platform_fee_cents,
        unique_users
      FROM public.mv_monthly_revenue
      ORDER BY month DESC
      LIMIT v_months
    ) sub_rev;
  END IF;

  -- 2. MRR / ARR (average of latest 3 rows of mv_monthly_revenue)
  SELECT COALESCE(ROUND(AVG(COALESCE(sub_mrr.total_platform_fee_cents, 0))), 0)
  INTO v_mrr_cents
  FROM (
    SELECT total_platform_fee_cents
    FROM public.mv_monthly_revenue
    ORDER BY month DESC
    LIMIT 3
  ) sub_mrr;
  v_arr_cents := v_mrr_cents * 12;

  -- 3. Platform KPIs (mv_monthly_kpis_by_type)
  SELECT COALESCE(jsonb_agg(to_jsonb(sub_kpi)), '[]'::jsonb)
  INTO v_kpis
  FROM (
    SELECT
      month,
      resource_type,
      paying_users,
      transaction_count,
      gmv_cents,
      platform_fee_cents,
      take_rate_pct
    FROM public.mv_monthly_kpis_by_type
    ORDER BY month DESC
    LIMIT v_months
  ) sub_kpi;

  -- 4. GMV by resource_type
  SELECT COALESCE(
    jsonb_object_agg(
      grp.resource_type,
      jsonb_build_object(
        'total_gmv_cents', grp.total_gmv_cents,
        'total_fee_cents', grp.total_fee_cents,
        'months', grp.months
      )
    ),
    '{}'::jsonb
  )
  INTO v_gmv_by_type
  FROM (
    SELECT
      resource_type,
      COALESCE(SUM(COALESCE(gmv_cents, 0)), 0) AS total_gmv_cents,
      COALESCE(SUM(COALESCE(platform_fee_cents, 0)), 0) AS total_fee_cents,
      jsonb_agg(
        jsonb_build_object(
          'month', month,
          'resource_type', resource_type,
          'paying_users', paying_users,
          'transaction_count', transaction_count,
          'gmv_cents', gmv_cents,
          'platform_fee_cents', platform_fee_cents,
          'take_rate_pct', take_rate_pct
        )
        ORDER BY month DESC
      ) AS months
    FROM (
      SELECT
        month,
        resource_type,
        paying_users,
        transaction_count,
        gmv_cents,
        platform_fee_cents,
        take_rate_pct
      FROM public.mv_monthly_kpis_by_type
      ORDER BY month DESC
      LIMIT (v_months * 3)
    ) limited_kpis
    WHERE resource_type IS NOT NULL
    GROUP BY resource_type
  ) grp;

  -- 5. Take Rate (period & 3m)
  SELECT
    COALESCE(SUM(COALESCE(platform_fee_cents, 0)), 0),
    COALESCE(SUM(COALESCE(amount, 0)), 0)
  INTO v_take_fee_cents, v_take_gross_raw
  FROM public.transactions
  WHERE type IN ('consumption', 'mcp_debit')
    AND created_at >= v_since;

  v_take_gmv_cents := ABS(v_take_gross_raw);
  v_take_rate_pct := CASE
    WHEN v_take_gross_raw <> 0 THEN ROUND((v_take_fee_cents / ABS(v_take_gross_raw)) * 100.0, 2)
    ELSE 0
  END;

  SELECT COALESCE(SUM(COALESCE(platform_fee_cents, 0)), 0)
  INTO v_take_fee_3m_cents
  FROM public.transactions
  WHERE type IN ('consumption', 'mcp_debit')
    AND created_at >= v_since_3m;

  -- 6. Liquidity
  SELECT COUNT(DISTINCT user_id)::integer
  INTO v_active_consumers
  FROM public.transactions
  WHERE created_at >= v_since
    AND type <> 'deposit';

  SELECT COUNT(DISTINCT creator_id)::integer
  INTO v_active_creators
  FROM public.rag_nodes
  WHERE visibility = 'public'
    AND updated_at >= v_since;

  v_liquidity_ratio := CASE
    WHEN v_active_consumers > 0 THEN ROUND(v_active_creators::numeric / v_active_consumers::numeric, 2)
    ELSE NULL
  END;

  SELECT COALESCE(jsonb_agg(to_jsonb(sub_liq)), '[]'::jsonb)
  INTO v_liquidity_kpis
  FROM (
    SELECT month, take_rate_pct, paying_users, gmv_cents
    FROM public.mv_monthly_kpis_by_type
    ORDER BY month DESC
    LIMIT v_months
  ) sub_liq;

  -- 7. Escrow Health
  SELECT
    COUNT(*)::integer,
    COUNT(*) FILTER (WHERE status = 'settled')::integer,
    COUNT(*) FILTER (WHERE status = 'expired_refunded')::integer
  INTO v_escrow_total, v_escrow_settled, v_escrow_expired
  FROM public.escrow_holds
  WHERE created_at >= v_since;

  v_escrow_success_pct := CASE
    WHEN v_escrow_total > 0 THEN ROUND((v_escrow_settled::numeric / v_escrow_total::numeric) * 100.0, 1)
    ELSE 0
  END;

  -- 8. Operational Costs (soft-delete aware: deleted_at IS NULL)
  SELECT COALESCE(SUM(COALESCE(amount_cents, 0)), 0)
  INTO v_etl_total_cents
  FROM public.operational_costs
  WHERE deleted_at IS NULL
    AND left(billing_period::text, 10) >= v_start_date_str;

  SELECT COALESCE(SUM(COALESCE(amount_cents, 0)), 0)
  INTO v_manual_total_cents
  FROM public.manual_expenses
  WHERE deleted_at IS NULL
    AND left(expense_date::text, 10) >= v_start_date_str;

  SELECT
    COALESCE(SUM(ROUND((COALESCE(initial_cost_cents, 0)::numeric * (COALESCE(annual_depreciation_rate_pct, 0)::numeric / 100.0)) / 12.0) * v_months), 0),
    COALESCE(jsonb_agg(
      jsonb_build_object(
        'name', name,
        'monthly_depreciation_cents', ROUND((COALESCE(initial_cost_cents, 0)::numeric * (COALESCE(annual_depreciation_rate_pct, 0)::numeric / 100.0)) / 12.0),
        'total_depreciation_cents', ROUND((COALESCE(initial_cost_cents, 0)::numeric * (COALESCE(annual_depreciation_rate_pct, 0)::numeric / 100.0)) / 12.0) * v_months
      )
    ), '[]'::jsonb)
  INTO v_asset_amort_cents, v_asset_items
  FROM public.company_assets
  WHERE deleted_at IS NULL;

  v_costs_total_cents := v_etl_total_cents + v_manual_total_cents + v_asset_amort_cents;

  WITH combined_cost_items AS (
    SELECT
      COALESCE(NULLIF(provider::text, ''), 'unknown') AS prov_key,
      COALESCE(amount_cents, 0)::numeric AS amount_cents,
      jsonb_build_object(
        'provider', provider,
        'service', service,
        'billing_period', billing_period,
        'amount_cents', amount_cents,
        'currency', currency,
        'deleted_at', deleted_at
      ) AS item_json
    FROM public.operational_costs
    WHERE deleted_at IS NULL
      AND left(billing_period::text, 10) >= v_start_date_str
    UNION ALL
    SELECT
      COALESCE(NULLIF(provider::text, ''), NULLIF(category::text, ''), 'manual_expense') AS prov_key,
      COALESCE(amount_cents, 0)::numeric AS amount_cents,
      jsonb_build_object(
        'amount_cents', amount_cents,
        'category', category,
        'provider', provider,
        'expense_date', expense_date,
        'deleted_at', deleted_at
      ) AS item_json
    FROM public.manual_expenses
    WHERE deleted_at IS NULL
      AND left(expense_date::text, 10) >= v_start_date_str
  ),
  grouped_providers AS (
    SELECT
      prov_key,
      SUM(amount_cents) AS total_cents,
      jsonb_agg(item_json) AS items
    FROM combined_cost_items
    GROUP BY prov_key
  )
  SELECT
    COALESCE((SELECT jsonb_object_agg(prov_key, jsonb_build_object('total_cents', total_cents, 'items', items)) FROM grouped_providers), '{}'::jsonb),
    COALESCE((SELECT jsonb_agg(item_json) FROM combined_cost_items), '[]'::jsonb)
  INTO v_costs_by_provider, v_costs_items;

  IF v_asset_amort_cents > 0 THEN
    v_costs_by_provider := v_costs_by_provider || jsonb_build_object(
      'Amortización de Activos',
      jsonb_build_object(
        'total_cents', v_asset_amort_cents,
        'items', v_asset_items
      )
    );
  END IF;

  -- 3-month operational costs for burn rate / runway parity with BurnRateRunwayStrategy(months: 3)
  SELECT COALESCE(SUM(COALESCE(amount_cents, 0)), 0)
  INTO v_etl_3m_cents
  FROM public.operational_costs
  WHERE deleted_at IS NULL
    AND left(billing_period::text, 10) >= v_start_date_3m_str;

  SELECT COALESCE(SUM(COALESCE(amount_cents, 0)), 0)
  INTO v_manual_3m_cents
  FROM public.manual_expenses
  WHERE deleted_at IS NULL
    AND left(expense_date::text, 10) >= v_start_date_3m_str;

  SELECT COALESCE(SUM(ROUND((COALESCE(initial_cost_cents, 0)::numeric * (COALESCE(annual_depreciation_rate_pct, 0)::numeric / 100.0)) / 12.0) * 3), 0)
  INTO v_asset_amort_3m_cents
  FROM public.company_assets
  WHERE deleted_at IS NULL;

  v_costs_3m_total_cents := v_etl_3m_cents + v_manual_3m_cents + v_asset_amort_3m_cents;

  -- 9. Burn Rate & Default Projection
  v_avg_monthly_cost_cents := ROUND(v_costs_total_cents / v_months::numeric);
  v_net_burn_cents := v_avg_monthly_cost_cents - v_mrr_cents;

  v_avg_monthly_cost_3m_cents := ROUND(v_costs_3m_total_cents / 3.0);
  v_net_burn_3m_cents := v_avg_monthly_cost_3m_cents - v_mrr_cents;

  IF v_net_burn_3m_cents <= 0 THEN
    v_projection := jsonb_build_object(
      'verdict', 'DEFAULT_ALIVE',
      'note', 'Profitable or break-even (Ingresos >= Gastos)'
    );
  ELSE
    v_gmv_len := jsonb_array_length(v_gmv_monthly);
    IF v_gmv_len >= 3 THEN
      v_recent_gmv := COALESCE((v_gmv_monthly->0->>'total_amount_cents')::numeric, 0);
      v_older_gmv := COALESCE((v_gmv_monthly->(v_gmv_len - 1)->>'total_amount_cents')::numeric, 1);
      IF v_older_gmv > 0 THEN
        v_growth_rate := GREATEST(0, (v_recent_gmv - v_older_gmv) / v_older_gmv / v_gmv_len::numeric);
      ELSE
        v_growth_rate := 0;
      END IF;
    END IF;

    v_current_burn := ABS(v_net_burn_3m_cents);
    v_months_to_zero := 0;
    FOR v_i IN 1..24 LOOP
      v_current_burn := v_current_burn * (1 - v_growth_rate);
      IF v_current_burn <= 0 THEN
        v_months_to_zero := v_i;
        EXIT;
      END IF;
    END LOOP;

    v_projection := jsonb_build_object(
      'verdict', CASE WHEN v_growth_rate > 0.05 THEN 'DEFAULT_ALIVE' ELSE 'DEFAULT_DEAD' END,
      'monthly_net_burn_cents', ABS(v_net_burn_3m_cents),
      'estimated_monthly_growth_rate_pct', ROUND(v_growth_rate * 100.0, 2),
      'months_to_profitability_at_current_growth', CASE WHEN v_months_to_zero > 0 THEN to_jsonb(v_months_to_zero) ELSE to_jsonb('>24'::text) END,
      'note', CASE
        WHEN v_growth_rate > 0.05 THEN 'Revenue growing faster than burn — likely Default Alive if trend holds'
        ELSE 'Burn outpaces growth — raise funds or cut costs to reach Default Alive'
      END
    );
  END IF;

  -- 10. Adoption by type
  SELECT COUNT(*)::integer INTO v_rag_count FROM public.rag_nodes WHERE visibility = 'public';
  SELECT COUNT(*)::integer INTO v_mcp_count FROM public.mcp_nodes WHERE visibility = 'public';

  -- 11. Startup Metrics (CAC, LTV, Churn, Gross Margin, Treasury, Runway)
  SELECT COALESCE(SUM(COALESCE(amount_cents, 0)), 0)
  INTO v_marketing_cents
  FROM public.manual_expenses
  WHERE deleted_at IS NULL
    AND category = 'marketing'
    AND left(expense_date::text, 10) >= v_startup_start_date_str;

  SELECT COUNT(DISTINCT user_id)::integer
  INTO v_new_paying_users
  FROM public.transactions
  WHERE type IN ('consumption', 'mcp_debit')
    AND created_at >= v_startup_since;

  v_cac_cents := ROUND(v_marketing_cents / GREATEST(v_new_paying_users, 1)::numeric);
  v_arpu_cents := ROUND(v_mrr_cents / GREATEST(v_new_paying_users, 1)::numeric);

  -- Latest cohort month-1 retention from user_monthly_revenue
  WITH user_months AS (
    SELECT
      user_id,
      left(year_month::text, 7) AS ym
    FROM public.user_monthly_revenue
    WHERE left(year_month::text, 10) >= v_start_date_3m_str
  ),
  user_first AS (
    SELECT user_id, MIN(ym) AS cohort_month
    FROM user_months
    GROUP BY user_id
  ),
  latest_cohort AS (
    SELECT cohort_month
    FROM user_first
    GROUP BY cohort_month
    ORDER BY cohort_month DESC
    LIMIT 1
  ),
  cohort_stats AS (
    SELECT
      COUNT(DISTINCT uf.user_id)::numeric AS cohort_size,
      COUNT(DISTINCT CASE
        WHEN ((substring(um.ym, 1, 4)::integer - substring(uf.cohort_month, 1, 4)::integer) * 12
            + (substring(um.ym, 6, 2)::integer - substring(uf.cohort_month, 6, 2)::integer)) = 1
        THEN uf.user_id
      END)::numeric AS month1_users
    FROM user_first uf
    JOIN latest_cohort lc ON lc.cohort_month = uf.cohort_month
    LEFT JOIN user_months um ON um.user_id = uf.user_id
  )
  SELECT CASE
    WHEN cohort_size > 0 AND month1_users > 0 THEN ROUND((month1_users / cohort_size) * 100.0, 1)
    ELSE NULL
  END
  INTO v_retention_r1
  FROM cohort_stats;

  IF v_retention_r1 IS NOT NULL THEN
    v_churn_rate := GREATEST(0, (100.0 - v_retention_r1) / 100.0);
  ELSE
    v_churn_rate := 0.05;
  END IF;

  v_lifespan_months := CASE
    WHEN v_churn_rate > 0 THEN LEAST(1.0 / v_churn_rate, 60.0)
    ELSE 60.0
  END;
  v_ltv_cents := ROUND(v_arpu_cents * v_lifespan_months);
  v_ltv_cac_ratio := CASE
    WHEN v_cac_cents > 0 THEN ROUND(v_ltv_cents / v_cac_cents, 2)
    ELSE ROUND(v_ltv_cents / 100.0, 2)
  END;
  v_ltv_health := CASE
    WHEN v_ltv_cac_ratio >= 3.0 THEN 'green'
    WHEN v_ltv_cac_ratio >= 1.0 THEN 'yellow'
    ELSE 'red'
  END;

  SELECT COALESCE(SUM(COALESCE(amount_cents, 0)), 0)
  INTO v_direct_ai_costs_cents
  FROM public.operational_costs
  WHERE deleted_at IS NULL
    AND left(billing_period::text, 10) >= v_startup_start_date_str;

  v_gross_margin_pct := CASE
    WHEN v_take_fee_3m_cents > 0 THEN ROUND(((v_take_fee_3m_cents - v_direct_ai_costs_cents) / v_take_fee_3m_cents) * 100.0, 1)
    ELSE 0
  END;

  SELECT COALESCE(cash_balance_cents, 0)
  INTO v_cash_balance_cents
  FROM public.company_treasury
  WHERE id = 1
  LIMIT 1;
  v_cash_balance_cents := COALESCE(v_cash_balance_cents, 0);

  IF v_net_burn_3m_cents > 0 THEN
    v_runway_val := ROUND(v_cash_balance_cents / v_net_burn_3m_cents, 1);
    v_runway_json := to_jsonb(v_runway_val);
    v_runway_health := CASE
      WHEN v_runway_val >= 12 THEN 'green'
      WHEN v_runway_val >= 6 THEN 'yellow'
      ELSE 'red'
    END;
  ELSE
    v_runway_json := '"profitable"'::jsonb;
    v_runway_health := 'green';
  END IF;

  RETURN jsonb_build_object(
    'snapshot', jsonb_build_object(
      'date', to_char(NOW() AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
      'gmv_cents', v_gmv_total_cents,
      'mrr_cents', v_mrr_cents,
      'arr_cents', v_arr_cents,
      'take_rate_pct', v_take_rate_pct,
      'net_burn_cents', v_net_burn_cents,
      'escrow_success_rate_pct', v_escrow_success_pct,
      'verdict', v_projection->>'verdict',
      'operational_costs_cents', v_costs_total_cents
    ),
    'gmv', v_gmv_monthly,
    'kpis', v_kpis,
    'take_rate', jsonb_build_object(
      'period_months', v_months,
      'total_gmv_cents', v_take_gmv_cents,
      'total_platform_fee_cents', v_take_fee_cents,
      'take_rate_pct', v_take_rate_pct
    ),
    'liquidity', jsonb_build_object(
      'months', v_months,
      'active_creators', v_active_creators,
      'active_consumers', v_active_consumers,
      'liquidity_ratio', v_liquidity_ratio,
      'monthly_kpis', v_liquidity_kpis
    ),
    'escrow_health', jsonb_build_object(
      'total', v_escrow_total,
      'settled', v_escrow_settled,
      'expired', v_escrow_expired,
      'success_rate_pct', v_escrow_success_pct,
      'period_months', v_months
    ),
    'burn_rate', jsonb_build_object(
      'avg_monthly_cost_cents', v_avg_monthly_cost_cents,
      'avg_monthly_revenue_cents', v_mrr_cents,
      'net_burn_cents', v_net_burn_cents,
      'months_of_data', v_months
    ),
    'default_projection', v_projection,
    'costs', jsonb_build_object(
      'total_cents', v_costs_total_cents,
      'etl_total_cents', v_etl_total_cents,
      'manual_total_cents', v_manual_total_cents,
      'asset_amortization_cents', v_asset_amort_cents,
      'by_provider', v_costs_by_provider,
      'items', v_costs_items
    ),
    'gmv_by_type', v_gmv_by_type,
    'adoption', jsonb_build_object(
      'rag_nodes', v_rag_count,
      'mcp_nodes', v_mcp_count,
      'total', v_rag_count + v_mcp_count
    ),
    'startup_metrics', jsonb_build_object(
      'cac_cents', v_cac_cents,
      'ltv_cents', v_ltv_cents,
      'ltv_cac_ratio', v_ltv_cac_ratio,
      'ltv_health', v_ltv_health,
      'churn_rate_pct', ROUND(v_churn_rate * 100.0, 1),
      'gross_margin_pct', v_gross_margin_pct,
      'cash_balance_cents', v_cash_balance_cents,
      'monthly_net_burn_cents', v_net_burn_3m_cents,
      'runway_months', v_runway_json,
      'runway_health', v_runway_health
    )
  );
END;
$$;

REVOKE ALL ON FUNCTION public.get_admin_dashboard_snapshot(integer, integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.get_admin_dashboard_snapshot(integer, integer) TO service_role;

-- -----------------------------------------------------------------------------
-- 2. RLS Cleanup: Drop 2 redundant FOR SELECT twin policies
--    (their FOR ALL twins carry identical predicates)
-- -----------------------------------------------------------------------------
DROP POLICY IF EXISTS owner_lee_pending ON public.pending_knowledge_items;
DROP POLICY IF EXISTS "Propietarios de RAG ven sus tools MCP" ON public.rag_mcp_tools;

-- -----------------------------------------------------------------------------
-- 3. RLS InitPlan Fix: Wrap every auth.uid() as (select auth.uid())
--    Exact 1:1 preservation of policy names, roles, cmd, USING, WITH CHECK
-- -----------------------------------------------------------------------------

-- 1. public.api_key_usage_logs
DROP POLICY IF EXISTS owner_lee_api_key_usage_logs ON public.api_key_usage_logs;
CREATE POLICY owner_lee_api_key_usage_logs
  ON public.api_key_usage_logs
  FOR SELECT
  TO authenticated
  USING (user_id = (select auth.uid()));

-- 2. public.campaign_settlement_ledger
DROP POLICY IF EXISTS owner_lee_campaign_settlement_ledger ON public.campaign_settlement_ledger;
CREATE POLICY owner_lee_campaign_settlement_ledger
  ON public.campaign_settlement_ledger
  FOR SELECT
  TO authenticated
  USING (
    EXISTS (
      SELECT 1
      FROM public.campaigns c
      WHERE c.id = campaign_settlement_ledger.campaign_id
        AND c.creator_id = (select auth.uid())
    )
  );

-- 3. public.chat_messages
DROP POLICY IF EXISTS owner_lee_chat_messages ON public.chat_messages;
CREATE POLICY owner_lee_chat_messages
  ON public.chat_messages
  FOR SELECT
  TO authenticated
  USING (
    EXISTS (
      SELECT 1
      FROM public.chat_sessions cs
      WHERE cs.id = chat_messages.session_id
        AND cs.user_id = (select auth.uid())
    )
  );

-- 4. public.chat_sessions
DROP POLICY IF EXISTS owner_gestiona_chat_sessions ON public.chat_sessions;
CREATE POLICY owner_gestiona_chat_sessions
  ON public.chat_sessions
  FOR ALL
  TO authenticated
  USING (user_id = (select auth.uid()))
  WITH CHECK (user_id = (select auth.uid()));

-- 5. public.community_rag_waitlist
DROP POLICY IF EXISTS waitlist_select_own ON public.community_rag_waitlist;
CREATE POLICY waitlist_select_own
  ON public.community_rag_waitlist
  FOR SELECT
  TO authenticated
  USING (user_id = (select auth.uid()));

-- 6. public.graph_pruning_commands
DROP POLICY IF EXISTS owner_lee_graph_pruning_commands ON public.graph_pruning_commands;
CREATE POLICY owner_lee_graph_pruning_commands
  ON public.graph_pruning_commands
  FOR SELECT
  TO authenticated
  USING (
    EXISTS (
      SELECT 1
      FROM public.rag_nodes rn
      WHERE rn.id = graph_pruning_commands.rag_id
        AND rn.creator_id = (select auth.uid())
    )
  );

-- 7. public.mcp_nodes (UPDATE)
DROP POLICY IF EXISTS "Creadores pueden actualizar mcp_nodes propios" ON public.mcp_nodes;
CREATE POLICY "Creadores pueden actualizar mcp_nodes propios"
  ON public.mcp_nodes
  FOR UPDATE
  TO public
  USING (creator_id = (select auth.uid()));

-- 8. public.mcp_nodes (DELETE)
DROP POLICY IF EXISTS "Creadores pueden eliminar mcp_nodes propios" ON public.mcp_nodes;
CREATE POLICY "Creadores pueden eliminar mcp_nodes propios"
  ON public.mcp_nodes
  FOR DELETE
  TO public
  USING (creator_id = (select auth.uid()));

-- 9. public.mcp_nodes (INSERT)
DROP POLICY IF EXISTS "Creadores pueden insertar mcp_nodes" ON public.mcp_nodes;
CREATE POLICY "Creadores pueden insertar mcp_nodes"
  ON public.mcp_nodes
  FOR INSERT
  TO public
  WITH CHECK (creator_id = (select auth.uid()));

-- 10. public.mcp_nodes (SELECT)
DROP POLICY IF EXISTS "MCP nodes públicos o propios visibles para todos" ON public.mcp_nodes;
CREATE POLICY "MCP nodes públicos o propios visibles para todos"
  ON public.mcp_nodes
  FOR SELECT
  TO public
  USING (visibility = 'public'::text OR creator_id = (select auth.uid()));

-- 11. public.mcp_security_audit_log
DROP POLICY IF EXISTS owner_lee_mcp_security_audit_log ON public.mcp_security_audit_log;
CREATE POLICY owner_lee_mcp_security_audit_log
  ON public.mcp_security_audit_log
  FOR SELECT
  TO authenticated
  USING (
    EXISTS (
      SELECT 1
      FROM public.rag_nodes rn
      WHERE rn.id = mcp_security_audit_log.rag_id
        AND rn.creator_id = (select auth.uid())
    )
  );

-- 12. public.mcp_usage_log
DROP POLICY IF EXISTS "Creadores de MCP ven logs de uso" ON public.mcp_usage_log;
CREATE POLICY "Creadores de MCP ven logs de uso"
  ON public.mcp_usage_log
  FOR SELECT
  TO public
  USING (
    mcp_node_id IN (
      SELECT mcp_nodes.id
      FROM public.mcp_nodes
      WHERE mcp_nodes.creator_id = (select auth.uid())
    )
  );

-- 13. public.mcp_votes (UPDATE)
DROP POLICY IF EXISTS usuario_actualiza_su_voto ON public.mcp_votes;
CREATE POLICY usuario_actualiza_su_voto
  ON public.mcp_votes
  FOR UPDATE
  TO public
  USING (user_id = (select auth.uid()))
  WITH CHECK (user_id = (select auth.uid()));

-- 14. public.mcp_votes (INSERT)
DROP POLICY IF EXISTS usuario_inserta_su_voto ON public.mcp_votes;
CREATE POLICY usuario_inserta_su_voto
  ON public.mcp_votes
  FOR INSERT
  TO public
  WITH CHECK (user_id = (select auth.uid()));

-- 15. public.mcp_votes (SELECT)
DROP POLICY IF EXISTS usuario_ve_su_voto ON public.mcp_votes;
CREATE POLICY usuario_ve_su_voto
  ON public.mcp_votes
  FOR SELECT
  TO public
  USING (user_id = (select auth.uid()));

-- 16. public.notifications
DROP POLICY IF EXISTS owner_gestiona_notifications ON public.notifications;
CREATE POLICY owner_gestiona_notifications
  ON public.notifications
  FOR ALL
  TO authenticated
  USING (user_id = (select auth.uid()))
  WITH CHECK (user_id = (select auth.uid()));

-- 17. public.pending_knowledge_items
DROP POLICY IF EXISTS owner_gestiona_pending ON public.pending_knowledge_items;
CREATE POLICY owner_gestiona_pending
  ON public.pending_knowledge_items
  FOR ALL
  TO public
  USING (
    rag_id IN (
      SELECT rag_nodes.id
      FROM public.rag_nodes
      WHERE rag_nodes.creator_id = (select auth.uid())
    )
  )
  WITH CHECK (
    rag_id IN (
      SELECT rag_nodes.id
      FROM public.rag_nodes
      WHERE rag_nodes.creator_id = (select auth.uid())
    )
  );

-- 18. public.rag_chunk_hashes
DROP POLICY IF EXISTS owner_lee_rag_chunk_hashes ON public.rag_chunk_hashes;
CREATE POLICY owner_lee_rag_chunk_hashes
  ON public.rag_chunk_hashes
  FOR SELECT
  TO authenticated
  USING (
    EXISTS (
      SELECT 1
      FROM public.rag_nodes rn
      WHERE rn.id = rag_chunk_hashes.rag_id
        AND rn.creator_id = (select auth.uid())
    )
  );

-- 19. public.rag_mcp_tools
DROP POLICY IF EXISTS "Propietarios de RAG gestionan sus tools MCP" ON public.rag_mcp_tools;
CREATE POLICY "Propietarios de RAG gestionan sus tools MCP"
  ON public.rag_mcp_tools
  FOR ALL
  TO public
  USING (
    rag_id IN (
      SELECT rag_nodes.id
      FROM public.rag_nodes
      WHERE rag_nodes.creator_id = (select auth.uid())
    )
  );

-- 20. public.utility_decisions
DROP POLICY IF EXISTS owner_lee_decisions ON public.utility_decisions;
CREATE POLICY owner_lee_decisions
  ON public.utility_decisions
  FOR SELECT
  TO public
  USING (
    rag_id IN (
      SELECT rag_nodes.id
      FROM public.rag_nodes
      WHERE rag_nodes.creator_id = (select auth.uid())
    )
  );

-- 21. public.utility_ledger_entries
DROP POLICY IF EXISTS owner_lee_ledger ON public.utility_ledger_entries;
CREATE POLICY owner_lee_ledger
  ON public.utility_ledger_entries
  FOR SELECT
  TO public
  USING (
    rag_id IN (
      SELECT rag_nodes.id
      FROM public.rag_nodes
      WHERE rag_nodes.creator_id = (select auth.uid())
    )
  );

-- 22. public.utility_signals
DROP POLICY IF EXISTS owner_lee_signals ON public.utility_signals;
CREATE POLICY owner_lee_signals
  ON public.utility_signals
  FOR SELECT
  TO public
  USING (
    rag_id IN (
      SELECT rag_nodes.id
      FROM public.rag_nodes
      WHERE rag_nodes.creator_id = (select auth.uid())
    )
  );
