-- =====================================================================
-- Migration: add_continuous_learning_rpcs
-- RPCs atómicas del Módulo de Adquisición de Aprendizaje Continuo.
--
-- Fuente de verdad de diseño:
--   docs/continuous-learning-acquisition-technical/01-base-de-datos.md §5
--   docs/continuous-learning-acquisition-technical/05-seguridad.md S1
--
-- Incluye:
--   - accumulate_ledger_evidence  (§5.1)
--   - get_mcp_vote_aggregates     (§5.2) + variante batch (requerida por A8)
--   - atomic_expansion_reward     (§5.3 / S1) + prerrequisitos sobre transactions
-- =====================================================================

-- =====================================================================
-- 0. Prerrequisito de atomic_expansion_reward (S1):
--    el CHECK de `transactions.type` no incluye 'expansion_reward' y el CHECK
--    de `transactions.resource_type` no incluye 'knowledge_item'. Se amplían
--    ambos para que la RPC pueda insertar la transacción de recompensa.
-- =====================================================================
ALTER TABLE IF EXISTS public.transactions
    DROP CONSTRAINT IF EXISTS transactions_type_check;

ALTER TABLE IF EXISTS public.transactions
    ADD CONSTRAINT transactions_type_check
    CHECK (type IN (
        'consumption', 'deposit', 'payout', 'reward',
        'campaign_lock', 'campaign_payout', 'campaign_refund',
        'escrow_refund',
        'mcp_debit', 'mcp_credit', 'mcp_refund',
        'factory_charge', 'creator_earnings',
        'expansion_reward'
    ));

-- El CHECK inline de resource_type fue creado sin nombre explícito en
-- alter_transactions_polymorphic.sql (nombre autogenerado por Postgres). Se
-- localiza y elimina por definición para no depender del nombre autogenerado.
DO $$
DECLARE
    cname TEXT;
BEGIN
    SELECT conname INTO cname
    FROM pg_constraint
    WHERE conrelid = 'public.transactions'::regclass
      AND contype = 'c'
      AND pg_get_constraintdef(oid) LIKE '%resource_type%';
    IF cname IS NOT NULL THEN
        EXECUTE format('ALTER TABLE public.transactions DROP CONSTRAINT %I', cname);
    END IF;
END $$;

ALTER TABLE IF EXISTS public.transactions
    ADD CONSTRAINT transactions_resource_type_check
    CHECK (resource_type IN ('rag', 'mcp', 'factory', 'knowledge_item'));

-- =====================================================================
-- 5.1 accumulate_ledger_evidence — acumulación atómica de pesos (evita lost-update).
-- SOLO acumula pesos (pos_weighted/neg_weighted). Los conteos de usuarios
-- distintos (pos_users/neg_users) y la decisión de quórum K se recalculan de
-- forma idempotente en el lote nocturno desde utility_signals (ver §5.1 nota).
-- =====================================================================
CREATE OR REPLACE FUNCTION public.accumulate_ledger_evidence(
  p_rag_id TEXT, p_item_id TEXT, p_item_type TEXT,
  p_polarity TEXT, p_weight NUMERIC, p_user_id UUID
) RETURNS void LANGUAGE plpgsql SECURITY DEFINER AS $$
BEGIN
  INSERT INTO public.utility_ledger_entries
    (rag_id, item_id, item_type, benchmark_state, ux_state, pos_weighted, neg_weighted)
  VALUES (p_rag_id, p_item_id, p_item_type, 'untested', 'untested',
          CASE WHEN p_polarity='positive' THEN p_weight ELSE 0 END,
          CASE WHEN p_polarity='negative' THEN p_weight ELSE 0 END)
  ON CONFLICT (rag_id, item_type, item_id) DO UPDATE SET
    pos_weighted = utility_ledger_entries.pos_weighted + CASE WHEN EXCLUDED.pos_weighted > 0 THEN EXCLUDED.pos_weighted ELSE 0 END,
    neg_weighted = utility_ledger_entries.neg_weighted + CASE WHEN EXCLUDED.neg_weighted > 0 THEN EXCLUDED.neg_weighted ELSE 0 END,
    last_signal_at = now(),
    updated_at   = now();
END; $$;

GRANT EXECUTE ON FUNCTION public.accumulate_ledger_evidence TO service_role;

-- =====================================================================
-- 5.2 get_mcp_vote_aggregates — conteos 👍/👎 sin desglose por usuario.
-- Devuelve SOLO conteos (jamás user_id). El intervalo de confianza Wilson 95%
-- exacto se calcula en la capa de servicio/frontend.
-- =====================================================================
CREATE OR REPLACE FUNCTION public.get_mcp_vote_aggregates(p_mcp_node_id UUID)
RETURNS TABLE (mcp_node_id UUID, likes BIGINT, dislikes BIGINT, total BIGINT)
LANGUAGE sql SECURITY DEFINER STABLE AS $$
  SELECT v.mcp_node_id,
         count(*) FILTER (WHERE v.verdict = 'like')::BIGINT,
         count(*) FILTER (WHERE v.verdict = 'dislike')::BIGINT,
         count(*)::BIGINT
  FROM public.mcp_votes v
  WHERE v.mcp_node_id = p_mcp_node_id
  GROUP BY v.mcp_node_id;
$$;

-- Variante batch: requerida para enriquecer GET /api/mcp (A8) sin N+1 RPCs.
CREATE OR REPLACE FUNCTION public.get_mcp_vote_aggregates_batch(p_mcp_node_ids UUID[])
RETURNS TABLE (mcp_node_id UUID, likes BIGINT, dislikes BIGINT, total BIGINT)
LANGUAGE sql SECURITY DEFINER STABLE AS $$
  SELECT v.mcp_node_id,
         count(*) FILTER (WHERE v.verdict = 'like')::BIGINT,
         count(*) FILTER (WHERE v.verdict = 'dislike')::BIGINT,
         count(*)::BIGINT
  FROM public.mcp_votes v
  WHERE v.mcp_node_id = ANY(p_mcp_node_ids)
  GROUP BY v.mcp_node_id;
$$;

GRANT EXECUTE ON FUNCTION public.get_mcp_vote_aggregates TO authenticated, anon, service_role;
GRANT EXECUTE ON FUNCTION public.get_mcp_vote_aggregates_batch TO authenticated, anon, service_role;

-- =====================================================================
-- 5.3 atomic_expansion_reward — recompensa E3 atómica e idempotente (S1).
-- SELECT FOR UPDATE + índice único parcial `WHERE type='expansion_reward'`.
-- =====================================================================
CREATE OR REPLACE FUNCTION public.atomic_expansion_reward(
  p_user_id UUID, p_amount INTEGER, p_confirmation_id UUID, p_description TEXT DEFAULT NULL
) RETURNS void LANGUAGE plpgsql SECURITY DEFINER AS $$
DECLARE
  v_user_id UUID;
BEGIN
  SELECT id INTO v_user_id FROM public.users WHERE id = p_user_id FOR UPDATE;

  IF v_user_id IS NULL THEN
    RAISE EXCEPTION 'Usuario no encontrado';
  END IF;

  UPDATE public.users SET credits = COALESCE(credits, 0) + p_amount WHERE id = p_user_id;

  INSERT INTO public.transactions (user_id, type, amount, description, reference_id, resource_type)
  VALUES (p_user_id, 'expansion_reward', p_amount,
          COALESCE(p_description, 'Recompensa por dato confirmado'),
          p_confirmation_id, 'knowledge_item');
EXCEPTION WHEN unique_violation THEN
  RETURN;  -- idempotencia: ya se pagó esta confirmación
END; $$;

CREATE UNIQUE INDEX IF NOT EXISTS idx_transactions_unique_expansion_reward
  ON public.transactions(reference_id)
  WHERE type = 'expansion_reward' AND reference_id IS NOT NULL;

GRANT EXECUTE ON FUNCTION public.atomic_expansion_reward TO service_role;
