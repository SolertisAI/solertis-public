-- Migración UP: Columnas de llaves de proveedor con restricciones públicas e idempotentes
ALTER TABLE public.consumer_api_keys 
  ADD COLUMN IF NOT EXISTS provider_name VARCHAR(50) NOT NULL DEFAULT 'openai',
  ADD COLUMN IF NOT EXISTS provider_api_key_encrypted TEXT NOT NULL DEFAULT '';

ALTER TABLE public.escrow_holds 
  ADD COLUMN IF NOT EXISTS amount_cents INTEGER DEFAULT 0;

-- Restricción CHECK alineada con los slugs públicos del PROVIDER_ALIAS_MAP
DO $$ 
BEGIN 
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'check_consumer_api_keys_provider_name'
  ) THEN
    ALTER TABLE public.consumer_api_keys 
      ADD CONSTRAINT check_consumer_api_keys_provider_name 
      CHECK (provider_name IN ('openai', 'deepseek', 'anthropic', 'google', 'custom'));
  END IF;
END $$;

-- RPC atómica para deducción de créditos
CREATE OR REPLACE FUNCTION atomic_deduct_credits(p_user_id UUID, p_amount NUMERIC)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
AS $$
DECLARE
  v_current_credits NUMERIC;
BEGIN
  SELECT credits INTO v_current_credits
  FROM public.users
  WHERE id = p_user_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RETURN jsonb_build_object('success', false, 'error', 'Usuario no encontrado');
  END IF;

  IF v_current_credits < p_amount THEN
    RAISE EXCEPTION 'CRÉDITOS_INSUFICIENTES: Saldo disponible % < requerido %', v_current_credits, p_amount;
  END IF;

  UPDATE public.users
  SET credits = credits - p_amount
  WHERE id = p_user_id;

  RETURN jsonb_build_object('success', true, 'deducted', p_amount);
END;
$$;

-- RPC atómica para reembolso de créditos
CREATE OR REPLACE FUNCTION atomic_refund_credits(p_user_id UUID, p_amount NUMERIC)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
AS $$
BEGIN
  UPDATE public.users
  SET credits = credits + p_amount
  WHERE id = p_user_id;

  RETURN jsonb_build_object('success', true, 'refunded', p_amount);
END;
$$;

GRANT EXECUTE ON FUNCTION atomic_deduct_credits TO service_role;
GRANT EXECUTE ON FUNCTION atomic_refund_credits TO service_role;
