-- =============================================================================
-- Migration DOWN (manual): 20260825_security_hardening_down.sql  — v2 (robusta)
--
-- ADVERTENCIA: artefacto manual — la CLI de Supabase no ejecuta `_down` solo.
-- v2: revierte solo los objetos que existen (guard to_regclass/to_regprocedure),
-- espejo del UP. Restauración de grants es best-effort: se re-grant a
-- anon/authenticated solo en las tablas que históricamente lo tenían.
-- =============================================================================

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
BEGIN
  FOREACH t IN ARRAY tables LOOP
    IF to_regclass('public.' || t) IS NOT NULL THEN
      EXECUTE format('ALTER TABLE public.%I DISABLE ROW LEVEL SECURITY', t);
    END IF;
  END LOOP;
END $$;

-- Restauración best-effort de grants anon/authenticated en tablas que los tenían.
DO $$
BEGIN
  IF to_regclass('public.sql_source_configs') IS NOT NULL THEN
    GRANT ALL ON TABLE public.sql_source_configs TO postgres, service_role, authenticated, anon;
  END IF;
  IF to_regclass('public.script_votes') IS NOT NULL THEN
    GRANT ALL ON TABLE public.script_votes TO postgres, service_role, anon, authenticated;
  END IF;
  IF to_regclass('public.rag_notebooks') IS NOT NULL THEN
    GRANT ALL ON TABLE public.rag_notebooks TO postgres, service_role, anon, authenticated;
  END IF;
  IF to_regclass('public.fork_likes') IS NOT NULL THEN
    GRANT ALL ON TABLE public.fork_likes TO postgres, service_role, anon, authenticated;
  END IF;
  IF to_regclass('public.audit_logs') IS NOT NULL THEN
    GRANT ALL PRIVILEGES ON TABLE public.audit_logs TO postgres, service_role, anon, authenticated;
  END IF;
  IF to_regclass('public.docs_feedback') IS NOT NULL THEN
    GRANT SELECT, INSERT ON TABLE public.docs_feedback TO anon, authenticated;
  END IF;
  IF to_regclass('public.notifications') IS NOT NULL THEN
    GRANT SELECT, UPDATE ON TABLE public.notifications TO authenticated;
  END IF;
  IF to_regclass('public.mv_monthly_revenue') IS NOT NULL THEN
    GRANT SELECT ON TABLE public.mv_monthly_revenue TO anon, authenticated;
  END IF;
  IF to_regclass('public.mv_monthly_kpis_by_type') IS NOT NULL THEN
    GRANT SELECT ON TABLE public.mv_monthly_kpis_by_type TO anon, authenticated;
  END IF;
END $$;

-- Revertir funciones SECURITY DEFINER (solo las que existen).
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
BEGIN
  FOREACH f IN ARRAY funcs LOOP
    IF to_regprocedure('public.' || f) IS NOT NULL THEN
      EXECUTE format('ALTER FUNCTION public.%s SET search_path = public', f);
      EXECUTE format('GRANT EXECUTE ON FUNCTION public.%s TO service_role', f);
    END IF;
  END LOOP;
END $$;
