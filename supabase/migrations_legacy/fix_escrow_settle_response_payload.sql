-- =====================================================================
-- Migration: fix_escrow_settle_response_payload
-- Fix CRÍTICO de idempotencia en la liquidación del escrow del chat pagado.
--
-- Contexto del bug:
--   * backend/repositories/EscrowRepository.js settleHold() llama a la RPC
--     atomic_settle_chat_escrow_with_fee con 6 args, incluyendo
--     p_response_payload (cache de respuesta + idempotencia de retries).
--   * La versión final de la RPC (fix_analytics_rpcs_post_polymorphic.sql)
--     redefinió la función con firma de 5 parámetros SIN p_response_payload;
--     PostgREST rechaza la llamada → settleHold cae SIEMPRE al fallback
--     manual no-atómico (sin refund del sobrante, sin transacción de
--     earnings, pisando amount_cents sin condición de estado).
--
-- Fix: UNA nueva versión polimórfica correcta (inserta en
-- transactions.resource_id/resource_type='rag', reference_id = p_escrow_id
-- en ambas filas) PERO con p_response_payload de vuelta (idempotencia de
-- retries: COALESCE sobre escrow_holds.response_payload).
-- =====================================================================

-- ── 1. DROP de TODAS las firmas anteriores ─────────────────────────────
-- (con y sin p_response_payload; p_rag_id TEXT y UUID)
DROP FUNCTION IF EXISTS public.atomic_settle_chat_escrow_with_fee(UUID, INTEGER, UUID, INTEGER);
DROP FUNCTION IF EXISTS public.atomic_settle_chat_escrow_with_fee(UUID, INTEGER, TEXT, INTEGER);
DROP FUNCTION IF EXISTS public.atomic_settle_chat_escrow_with_fee(UUID, INTEGER, TEXT, INTEGER, JSONB);
DROP FUNCTION IF EXISTS public.atomic_settle_chat_escrow_with_fee(UUID, INTEGER, UUID, INTEGER, JSONB);

-- ── 2. Nueva versión polimórfica CON p_response_payload ────────────────
CREATE OR REPLACE FUNCTION public.atomic_settle_chat_escrow_with_fee(
  p_escrow_id UUID,
  p_real_cost_cents INTEGER,
  p_rag_id TEXT,
  p_platform_fee_cents INTEGER DEFAULT 0,
  p_response_payload JSONB DEFAULT NULL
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

  -- Refund consumer (sobrante estimado - real) en centavos
  UPDATE users SET credits = credits + v_refund_cents WHERE id = v_consumer_id;

  -- Credit creator earnings (net of platform fee) en centavos
  UPDATE users SET credits = credits + (p_real_cost_cents - p_platform_fee_cents) WHERE id = v_creator_id;

  -- Mark escrow as settled + cachear response_payload para retries idempotentes
  UPDATE escrow_holds
  SET status = 'settled', settled_at = now(),
      response_payload = COALESCE(p_response_payload, response_payload)
  WHERE id = p_escrow_id;

  -- Record transaction (polimórfico: resource_id/resource_type='rag',
  -- reference_id = p_escrow_id en ambas filas, sin columnas legacy)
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

-- ── 3. GRANT ───────────────────────────────────────────────────────────
GRANT EXECUTE ON FUNCTION public.atomic_settle_chat_escrow_with_fee TO service_role;
