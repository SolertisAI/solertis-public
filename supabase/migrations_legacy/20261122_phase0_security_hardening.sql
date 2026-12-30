-- ============================================================================
-- Fase 0 — Parche de Seguridad Inmediato (Expand-and-Contract, 0 riesgo de ruptura)
-- Referencia: D_Entidad_Relacion_Refactorizado.md §6 y §7 (Fase 0)
--
-- 1. Cierra las 5 brechas RLS en company_treasury, company_assets,
--    manual_expenses, rag_evaluation_models y rag_evaluation_results.
-- 2. Revoca SELECT público en mv_monthly_revenue y mv_monthly_kpis_by_type.
-- 3. Fija SET search_path = public, pg_temp en las 8 RPCs SECURITY DEFINER
--    faltantes (usando firmas exactas verificadas en pg_proc).
-- 4. Revoca EXECUTE de PUBLIC/anon/authenticated en RPCs financieras/admin
--    manteniendo GRANT EXECUTE TO service_role.
-- ============================================================================

-- 1. Cerrar brechas RLS en Dominio 06 (Tesorería, Activos, Gastos)
DROP POLICY IF EXISTS "company_treasury_auth_policy" ON public.company_treasury;
DROP POLICY IF EXISTS "company_assets_auth_policy" ON public.company_assets;
DROP POLICY IF EXISTS "manual_expenses_auth_policy" ON public.manual_expenses;

-- Asegurar políticas explícitas solo para service_role
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_policies
    WHERE schemaname = 'public' AND tablename = 'company_treasury' AND policyname = 'company_treasury_service_policy'
  ) THEN
    CREATE POLICY "company_treasury_service_policy" ON public.company_treasury
      FOR ALL TO service_role USING (true) WITH CHECK (true);
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_policies
    WHERE schemaname = 'public' AND tablename = 'company_assets' AND policyname = 'company_assets_service_policy'
  ) THEN
    CREATE POLICY "company_assets_service_policy" ON public.company_assets
      FOR ALL TO service_role USING (true) WITH CHECK (true);
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_policies
    WHERE schemaname = 'public' AND tablename = 'manual_expenses' AND policyname = 'manual_expenses_service_policy'
  ) THEN
    CREATE POLICY "manual_expenses_service_policy" ON public.manual_expenses
      FOR ALL TO service_role USING (true) WITH CHECK (true);
  END IF;
END $$;

-- 2. Cerrar brechas RLS en rag_evaluation_models (contiene api_key_enc) y rag_evaluation_results
DROP POLICY IF EXISTS "Allow public read evaluation_models" ON public.rag_evaluation_models;
DROP POLICY IF EXISTS "Allow service_role write evaluation_models" ON public.rag_evaluation_models;
DROP POLICY IF EXISTS "Allow service_role update evaluation_models" ON public.rag_evaluation_models;
DROP POLICY IF EXISTS "Allow service_role delete evaluation_models" ON public.rag_evaluation_models;
DROP POLICY IF EXISTS "rag_evaluation_models_service_policy" ON public.rag_evaluation_models;

CREATE POLICY "rag_evaluation_models_service_policy" ON public.rag_evaluation_models
  FOR ALL TO service_role USING (true) WITH CHECK (true);

DROP POLICY IF EXISTS "Allow public read evaluation_results" ON public.rag_evaluation_results;
DROP POLICY IF EXISTS "Allow service_role write evaluation_results" ON public.rag_evaluation_results;
DROP POLICY IF EXISTS "Allow service_role update evaluation_results" ON public.rag_evaluation_results;
DROP POLICY IF EXISTS "Allow service_role delete evaluation_results" ON public.rag_evaluation_results;
DROP POLICY IF EXISTS "rag_evaluation_results_service_policy" ON public.rag_evaluation_results;

CREATE POLICY "rag_evaluation_results_service_policy" ON public.rag_evaluation_results
  FOR ALL TO service_role USING (true) WITH CHECK (true);

-- 3. Revocar SELECT público en vistas materializadas financieras
REVOKE SELECT ON public.mv_monthly_revenue FROM PUBLIC, anon, authenticated;
GRANT SELECT ON public.mv_monthly_revenue TO service_role;

REVOKE SELECT ON public.mv_monthly_kpis_by_type FROM PUBLIC, anon, authenticated;
GRANT SELECT ON public.mv_monthly_kpis_by_type TO service_role;

-- 4. Fijar SET search_path = public, pg_temp en las 8 RPCs SECURITY DEFINER faltantes
ALTER FUNCTION public.accumulate_ledger_evidence(text, text, text, text, numeric, uuid)
  SET search_path = public, pg_temp;

ALTER FUNCTION public.atomic_expansion_reward(uuid, integer, uuid, text)
  SET search_path = public, pg_temp;

ALTER FUNCTION public.atomic_lock_campaign_funds(uuid, numeric, uuid)
  SET search_path = public, pg_temp;

ALTER FUNCTION public.atomic_settle_campaign(uuid, jsonb, uuid, numeric)
  SET search_path = public, pg_temp;

ALTER FUNCTION public.decrement_script_votes(uuid)
  SET search_path = public, pg_temp;

ALTER FUNCTION public.increment_script_votes(uuid)
  SET search_path = public, pg_temp;

ALTER FUNCTION public.get_mcp_vote_aggregates(uuid)
  SET search_path = public, pg_temp;

ALTER FUNCTION public.get_mcp_vote_aggregates_batch(uuid[])
  SET search_path = public, pg_temp;

-- 5. Revocar EXECUTE público en RPCs financieras / operativas / admin (solo service_role)
REVOKE EXECUTE ON FUNCTION public.accumulate_ledger_evidence(text, text, text, text, numeric, uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.accumulate_ledger_evidence(text, text, text, text, numeric, uuid) TO service_role;

REVOKE EXECUTE ON FUNCTION public.atomic_claim_paypal_order(text, uuid, numeric, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.atomic_claim_paypal_order(text, uuid, numeric, text) TO service_role;

REVOKE EXECUTE ON FUNCTION public.atomic_create_escrow_hold(uuid, numeric, text, text, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.atomic_create_escrow_hold(uuid, numeric, text, text, text) TO service_role;

REVOKE EXECUTE ON FUNCTION public.atomic_deduct_credits(uuid, numeric) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.atomic_deduct_credits(uuid, numeric) TO service_role;

REVOKE EXECUTE ON FUNCTION public.atomic_deposit(uuid, integer, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.atomic_deposit(uuid, integer, text) TO service_role;

REVOKE EXECUTE ON FUNCTION public.atomic_expansion_reward(uuid, integer, uuid, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.atomic_expansion_reward(uuid, integer, uuid, text) TO service_role;

REVOKE EXECUTE ON FUNCTION public.atomic_lock_campaign_funds(uuid, numeric, uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.atomic_lock_campaign_funds(uuid, numeric, uuid) TO service_role;

REVOKE EXECUTE ON FUNCTION public.atomic_refund_credits(uuid, numeric) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.atomic_refund_credits(uuid, numeric) TO service_role;

REVOKE EXECUTE ON FUNCTION public.atomic_refund_escrow_hold(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.atomic_refund_escrow_hold(uuid) TO service_role;

REVOKE EXECUTE ON FUNCTION public.atomic_release_paypal_order(text, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.atomic_release_paypal_order(text, text) TO service_role;

REVOKE EXECUTE ON FUNCTION public.atomic_settle_campaign(uuid, jsonb, uuid, numeric) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.atomic_settle_campaign(uuid, jsonb, uuid, numeric) TO service_role;

REVOKE EXECUTE ON FUNCTION public.atomic_settle_chat_escrow_with_fee(uuid, integer, text, integer, jsonb) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.atomic_settle_chat_escrow_with_fee(uuid, integer, text, integer, jsonb) TO service_role;

REVOKE EXECUTE ON FUNCTION public.claim_job_atomic(text, timestamp with time zone, timestamp with time zone) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.claim_job_atomic(text, timestamp with time zone, timestamp with time zone) TO service_role;

REVOKE EXECUTE ON FUNCTION public.refresh_materialized_view(text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.refresh_materialized_view(text) TO service_role;
