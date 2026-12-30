-- =====================================================================
-- Migration: fix_escrow_unit_consistency
-- Unifica el flujo de chat pagado (escrow) en CENTAVOS (entero).
--
-- Contexto del bug:
--   * users.credits es NUMERIC (dólares) y escrow_holds tiene amount
--     NUMERIC + amount_cents INTEGER.
--   * atomic_create_escrow_hold recibía p_amount en DÓLARES: debitaba
--     `credits = credits - p_amount` (dólares) pero guardaba
--     `amount_cents = ROUND(p_amount * 100)`.
--   * atomic_settle_chat_escrow_with_fee liquidaba en CENTAVOS
--     (v_refund_cents, p_real_cost_cents) → el usuario perdía ~$0.04995
--     por query de $0.05 y el creador cobraba centavos en vez de dólares.
--
-- Decisión de diseño (alineada con MCP y campañas): TODO el flujo de
-- escrow queda en CENTAVOS.
--   * atomic_create_escrow_hold ahora recibe p_amount en CENTAVOS:
--       - debita `credits = credits - p_amount` (centavos),
--       - persiste escrow_holds.amount = p_amount y amount_cents = p_amount
--         (ambos centavos, coherentes entre sí).
--   * atomic_settle_chat_escrow_with_fee NO cambia (ya operaba en centavos
--     y lee escrow_holds.amount_cents).
--   * atomic_refund_escrow_hold NO cambia: usa v_hold.amount que ahora es
--     centavos → `credits = credits + v_amount` suma centavos (coherente).
--
-- Nota de compatibilidad: la firma de la función se mantiene
-- (UUID, NUMERIC, TEXT, TEXT, TEXT); solo cambia la UNIDAD del parámetro.
-- =====================================================================

CREATE OR REPLACE FUNCTION public.atomic_create_escrow_hold(
  p_user_id         UUID,
  p_amount          NUMERIC,   -- ahora en CENTAVOS (entero)
  p_rag_id          TEXT,
  p_description     TEXT,
  p_idempotency_key TEXT
) RETURNS JSONB
LANGUAGE plpgsql SECURITY DEFINER AS $$
DECLARE
  v_hold    escrow_holds%ROWTYPE;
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
  -- p_amount es CENTAVOS (entero) → se debita igual cantidad de credits.
  SELECT credits INTO v_credits FROM users WHERE id = p_user_id FOR UPDATE;
  IF v_credits < p_amount THEN
    RETURN jsonb_build_object('success', false, 'error', 'CRÉDITOS_INSUFICIENTES');
  END IF;
  UPDATE users SET credits = credits - p_amount WHERE id = p_user_id;

  -- Paso 3: Insertar el hold — ON CONFLICT protege la race condition entre dos requests simultáneos.
  -- amount y amount_cents quedan IGUALES (ambos en centavos).
  INSERT INTO escrow_holds (user_id, amount, amount_cents, status, expires_at, description, idempotency_key)
    VALUES (p_user_id, p_amount, p_amount::INTEGER,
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

-- =====================================================================
-- Nota: atomic_settle_chat_escrow_with_fee (definida en
-- add_platform_fee_to_chat.sql / fix_analytics_rpcs_post_polymorphic.sql)
-- y atomic_refund_escrow_hold (definida en M2_atomic_refund_escrow.sql)
-- ya operan en centavos y NO requieren cambios.
-- =====================================================================
