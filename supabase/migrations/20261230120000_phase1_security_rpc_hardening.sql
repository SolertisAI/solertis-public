-- ============================================================================
-- Fase 1 (D03): Blindaje de RPCs SECURITY DEFINER, Trigger search_path y Waitlist
-- Compatible con Expand-and-Contract (100% aditivo / idempotente)
-- ============================================================================

-- 1. Bloque dinámico sobre pg_proc para las 8 RPCs SECURITY DEFINER en public:
--    fija search_path = public, pg_temp y restringe EXECUTE exclusivamente a service_role.
DO $$
DECLARE
  r RECORD;
BEGIN
  FOR r IN
    SELECT p.oid::regprocedure AS fn_sig
    FROM pg_proc p
    JOIN pg_namespace n ON n.oid = p.pronamespace
    WHERE n.nspname = 'public'
      AND p.proname IN (
        'increment_script_votes',
        'decrement_script_votes',
        'get_fork_counts',
        'get_mcp_vote_aggregates',
        'get_mcp_vote_aggregates_batch',
        'get_top_competitions',
        'get_top_trending',
        'search_community_benchmarks'
      )
  LOOP
    EXECUTE format('ALTER FUNCTION %s SET search_path = public, pg_temp', r.fn_sig);
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC, anon, authenticated', r.fn_sig);
    EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO service_role', r.fn_sig);
  END LOOP;
END $$;

-- 2. Fijar search_path en la función trigger update_modified_column() (9ª rutina)
ALTER FUNCTION public.update_modified_column()
  SET search_path = public, pg_temp;

-- 3. Revocar SELECT sobre community_rag_waitlist a PUBLIC y anon
--    (conserva authenticated bajo RLS waitlist_select_own y service_role)
REVOKE SELECT ON TABLE public.community_rag_waitlist FROM PUBLIC, anon;

-- 4. Bloque condicional sobre vista materializada mv_active_resources (si existe)
DO $$
BEGIN
  IF to_regclass('public.mv_active_resources') IS NOT NULL THEN
    REVOKE ALL ON TABLE public.mv_active_resources FROM PUBLIC, anon, authenticated;
    GRANT SELECT ON TABLE public.mv_active_resources TO service_role;
  END IF;
END $$;
