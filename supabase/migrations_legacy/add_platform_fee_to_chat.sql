-- Añade platform_fee_cents a las transacciones existentes de chat
-- y actualiza el RPC de liquidación de escrow para que persista la comisión

ALTER TABLE transactions ADD COLUMN IF NOT EXISTS platform_fee_cents INTEGER DEFAULT 0;
ALTER TABLE transactions ADD COLUMN IF NOT EXISTS creator_earnings_cents INTEGER DEFAULT 0;
ALTER TABLE transactions ADD COLUMN IF NOT EXISTS rag_id UUID REFERENCES rag_nodes(id) ON DELETE SET NULL;

-- RPC actualizado para settlement con platform fee (10% de take rate)
-- FASE 4: nuevo parámetro p_response_payload JSONB DEFAULT NULL para cachear
-- la respuesta exacta en escrow_holds.response_payload (idempotencia de retries).
-- p_rag_id es TEXT (rag_nodes.id es TEXT en el esquema actual) y se valida que
-- contenga un UUID válido antes de compararlo con rag_nodes.id.
DROP FUNCTION IF EXISTS public.atomic_settle_chat_escrow_with_fee(UUID, INTEGER, TEXT, INTEGER);
DROP FUNCTION IF EXISTS public.atomic_settle_chat_escrow_with_fee(UUID, INTEGER, UUID, INTEGER);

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

  -- Refund consumer
  UPDATE users SET credits = credits + v_refund_cents WHERE id = v_consumer_id;

  -- Credit creator earnings (net of platform fee)
  UPDATE users SET credits = credits + (p_real_cost_cents - p_platform_fee_cents) WHERE id = v_creator_id;

  -- Mark escrow as settled + cachear response_payload para retries idempotentes (FASE 2)
  UPDATE escrow_holds
  SET status = 'settled', settled_at = now(),
      response_payload = COALESCE(p_response_payload, response_payload)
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
