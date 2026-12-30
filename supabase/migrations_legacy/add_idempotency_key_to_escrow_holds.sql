ALTER TABLE public.escrow_holds
  ADD COLUMN IF NOT EXISTS idempotency_key TEXT,
  ADD COLUMN IF NOT EXISTS response_payload JSONB;

CREATE UNIQUE INDEX IF NOT EXISTS idx_escrow_holds_idempotency
  ON public.escrow_holds(idempotency_key)
  WHERE idempotency_key IS NOT NULL;

CREATE OR REPLACE FUNCTION public.atomic_create_escrow_hold(
  p_user_id       UUID,
  p_amount        NUMERIC,
  p_rag_id        TEXT,
  p_description   TEXT,
  p_idempotency_key TEXT
) RETURNS JSONB
LANGUAGE plpgsql SECURITY DEFINER AS $$
DECLARE
  v_hold   escrow_holds%ROWTYPE;
  v_credits NUMERIC;
BEGIN
  -- Paso 1: Comprobar idempotencia (lectura rápida sin bloqueo)
  IF p_idempotency_key IS NOT NULL THEN
    SELECT * INTO v_hold
      FROM escrow_holds
     WHERE idempotency_key = p_idempotency_key;

    IF FOUND THEN
      IF v_hold.status = 'settled' THEN
        RETURN jsonb_build_object('success', true, 'already_processed', true,
                                  'status', 'settled', 'hold', row_to_json(v_hold));
      ELSE
        RETURN jsonb_build_object('success', true, 'in_progress', true,
                                  'status', 'held', 'hold', row_to_json(v_hold));
      END IF;
    END IF;
  END IF;

  -- Paso 2: Bloquear la fila del usuario para débito seguro
  SELECT credits INTO v_credits FROM users WHERE id = p_user_id FOR UPDATE;
  IF v_credits < p_amount THEN
    RETURN jsonb_build_object('success', false, 'error', 'CRÉDITOS_INSUFICIENTES');
  END IF;
  UPDATE users SET credits = credits - p_amount WHERE id = p_user_id;

  -- Paso 3: Insertar el hold — ON CONFLICT protege la race condition entre dos requests simultáneos
  INSERT INTO escrow_holds (user_id, amount, amount_cents, status, expires_at, description, idempotency_key)
    VALUES (p_user_id, p_amount, ROUND(p_amount * 100)::INTEGER,
            'held', NOW() + INTERVAL '5 minutes', p_description, p_idempotency_key)
  ON CONFLICT (idempotency_key) WHERE idempotency_key IS NOT NULL
    DO NOTHING
  RETURNING * INTO v_hold;

  -- Paso 4: Si DO NOTHING activó (carrera perdida), revertir débito y retornar hold existente
  IF v_hold IS NULL THEN
    UPDATE users SET credits = credits + p_amount WHERE id = p_user_id;
    SELECT * INTO v_hold FROM escrow_holds WHERE idempotency_key = p_idempotency_key;
    IF v_hold.status = 'settled' THEN
      RETURN jsonb_build_object('success', true, 'already_processed', true,
                                'status', 'settled', 'hold', row_to_json(v_hold));
    ELSE
      RETURN jsonb_build_object('success', true, 'in_progress', true,
                                'status', 'held', 'hold', row_to_json(v_hold));
    END IF;
  END IF;

  RETURN jsonb_build_object('success', true, 'already_processed', false, 'hold', row_to_json(v_hold));
END;
$$;

GRANT EXECUTE ON FUNCTION public.atomic_create_escrow_hold TO service_role;
