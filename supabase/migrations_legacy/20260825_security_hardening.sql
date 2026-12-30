-- =============================================================================
-- Migration: 20260825_security_hardening.sql (UP)  — v2 (robusta)
-- T1 — Endurecimiento de base de datos (Plan de Remediación de Seguridad §2 P0)
--
-- Cambio v2: en lugar de ALTER TABLE/ALTER FUNCTION directos (que fallan con
-- 42P01 si la tabla/función no existe en la BD real), TODAS las tablas y
-- funciones se procesan en un DO block con guard `to_regclass` /
-- `to_regprocedure`. Si un objeto no existe, se omite con RAISE NOTICE y el
-- script continúa. Idempotente: puede re-ejecutarse sin error.
--
-- Estrategia: revoke-por-inventario.
--   1. ENABLE ROW LEVEL SECURITY + GRANT service_role + REVOKE anon/authenticated
--      en las tablas core (guarded).
--   2. Matviews mv_monthly_revenue / mv_monthly_kpis_by_type: revocar anon/authenticated.
--   3. Funciones SECURITY DEFINER: REVOKE EXECUTE (firma exacta) de PUBLIC/anon/
--      authenticated + GRANT EXECUTE TO service_role + SET search_path = public, pg_temp.
-- =============================================================================

-- -----------------------------------------------------------------------------
-- 1. RLS + grants por tabla (guarded). Incluye tablas presentes y las que pueden
--    faltar en prod (se omiten si no existen).
-- -----------------------------------------------------------------------------
DO $$
DECLARE
  t text;
  tables text[] := ARRAY[
    'users','rag_nodes','rag_configs','consumer_api_keys','contributions',
    'transactions','campaigns','mcp_nodes','mcp_usage_log','rag_evaluation_models',
    'rag_evaluation_results','data_sources','sql_source_configs','script_votes',
    'rag_notebooks','fork_likes','audit_logs','operational_costs','cost_allocations',
    'user_events','user_sessions','user_monthly_revenue','docs_feedback',
    'manual_expenses','company_assets','company_treasury','notifications',
    'skills','tools','escrow_holds','discussions','discussion_comments',
    'discussion_votes','job_queue','contribution_questions','contribution_tasks',
    'rag_metrics','rag_scripts','rag_stars','user_badges'
  ];
  applied text := '';
  skipped text := '';
BEGIN
  FOREACH t IN ARRAY tables LOOP
    IF to_regclass('public.' || t) IS NOT NULL THEN
      EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY', t);
      EXECUTE format('GRANT ALL ON TABLE public.%I TO service_role', t);
      EXECUTE format('REVOKE ALL ON TABLE public.%I FROM anon, authenticated', t);
      applied := applied || t || ', ';
    ELSE
      skipped := skipped || t || ', ';
    END IF;
  END LOOP;
  RAISE NOTICE 'RLS aplicada a: %', applied;
  RAISE NOTICE 'tablas omitidas (no existen): %', skipped;
END $$;

-- -----------------------------------------------------------------------------
-- 2. Matviews: retirar GRANT SELECT TO anon, authenticated — solo service_role.
--    (las matviews NO llevan RLS).
-- -----------------------------------------------------------------------------
DO $$
BEGIN
  IF to_regclass('public.mv_monthly_revenue') IS NOT NULL THEN
    REVOKE ALL ON TABLE public.mv_monthly_revenue FROM anon, authenticated;
    GRANT SELECT ON TABLE public.mv_monthly_revenue TO service_role;
  END IF;
END $$;

DO $$
BEGIN
  IF to_regclass('public.mv_monthly_kpis_by_type') IS NOT NULL THEN
    REVOKE ALL ON TABLE public.mv_monthly_kpis_by_type FROM anon, authenticated;
    GRANT SELECT ON TABLE public.mv_monthly_kpis_by_type TO service_role;
  END IF;
END $$;

-- -----------------------------------------------------------------------------
-- 3. Funciones SECURITY DEFINER: REVOKE EXECUTE + GRANT service_role +
--    SET search_path (guarded por to_regprocedure; firma exacta).
-- -----------------------------------------------------------------------------
DO $$
DECLARE
  f text;
  funcs text[] := ARRAY[
    'atomic_deposit(uuid, integer, text)',
    'atomic_direct_mcp_charge(uuid, uuid, integer, text)',
    'atomic_mcp_charge(uuid, text, uuid, integer, text)',
    'atomic_mcp_refund(uuid, text)',
    'atomic_mcp_payout(uuid, integer, text, uuid)',
    'atomic_create_escrow_hold(uuid, numeric, text, text, text)',
    'atomic_settle_chat_escrow_with_fee(uuid, integer, text, integer, jsonb)',
    'atomic_refund_escrow_hold(uuid)',
    'atomic_lock_campaign_funds(uuid, integer, uuid)',
    'atomic_settle_campaign(uuid, jsonb, uuid, integer)',
    'atomic_deduct_credits(uuid, numeric)',
    'atomic_refund_credits(uuid, numeric)',
    'claim_job_atomic(text, timestamptz, timestamptz)',
    'refresh_materialized_view(text)',
    'get_revenue_concentration(integer, integer)',
    'get_fork_counts(uuid[])',
    'increment_script_votes(text)',
    'decrement_script_votes(text)',
    'search_community_benchmarks(text, text, integer, text)',
    'get_top_competitions(integer)',
    'get_top_trending(integer)',
    'increment_stars(text)',
    'decrement_stars(text)'
  ];
  skipped text := '';
  n int := 0;
BEGIN
  FOREACH f IN ARRAY funcs LOOP
    IF to_regprocedure('public.' || f) IS NOT NULL THEN
      EXECUTE format('ALTER FUNCTION public.%s SET search_path = public, pg_temp', f);
      EXECUTE format('REVOKE EXECUTE ON FUNCTION public.%s FROM PUBLIC, anon, authenticated', f);
      EXECUTE format('GRANT EXECUTE ON FUNCTION public.%s TO service_role', f);
      n := n + 1;
    ELSE
      skipped := skipped || f || '; ';
    END IF;
  END LOOP;
  RAISE NOTICE 'funciones endurecidas: %', n;
  RAISE NOTICE 'funciones omitidas (no existen/firma distinta): %', skipped;
END $$;

-- =============================================================================
-- Fin de 20260825_security_hardening.sql (UP v2)
-- Rollback: 20260825_security_hardening_down.sql (artefacto manual).
-- =============================================================================
