DROP FUNCTION IF EXISTS public.atomic_create_escrow_hold(UUID, NUMERIC, TEXT, TEXT, TEXT);
DROP INDEX IF EXISTS idx_escrow_holds_idempotency;
ALTER TABLE public.escrow_holds DROP COLUMN IF EXISTS response_payload;
ALTER TABLE public.escrow_holds DROP COLUMN IF EXISTS idempotency_key;

-- Deuda 1 (auditoría): restaurar la RPC de settle a su firma pre-idempotencia
-- (sin p_response_payload). Si esta migración se revierte DESPUÉS de
-- add_platform_fee_to_chat.sql (que redefine la RPC con response_payload),
-- la columna response_payload ya no existiría y la RPC fallaría en runtime.
-- Re-creamos la RPC sin el payload para que el rollback sea coherente.
CREATE OR REPLACE FUNCTION public.atomic_settle_chat_escrow_with_fee(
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

  -- Refund consumer
  UPDATE users SET credits = credits + v_refund_cents WHERE id = v_consumer_id;

  -- Credit creator earnings (net of platform fee)
  UPDATE users SET credits = credits + (p_real_cost_cents - p_platform_fee_cents) WHERE id = v_creator_id;

  -- Mark escrow as settled
  UPDATE escrow_holds
  SET status = 'settled', settled_at = now()
  WHERE id = p_escrow_id;

  -- Record transaction
  INSERT INTO transactions (user_id, type, amount, platform_fee_cents, creator_earnings_cents, rag_id, reference_id, description)
  VALUES
    (v_consumer_id, 'consumption', -p_real_cost_cents, p_platform_fee_cents, p_real_cost_cents - p_platform_fee_cents, p_rag_id::UUID, p_escrow_id::TEXT, 'Chat consumption'),
    (v_creator_id, 'creator_earnings', p_real_cost_cents - p_platform_fee_cents, 0, 0, p_rag_id::UUID, p_escrow_id::TEXT || '_earn', 'Chat earnings');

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

GRANT EXECUTE ON FUNCTION public.atomic_settle_chat_escrow_with_fee TO service_role;
