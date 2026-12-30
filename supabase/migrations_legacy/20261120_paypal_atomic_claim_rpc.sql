-- =============================================================================
-- Migration: 20261120_paypal_atomic_claim_rpc.sql
-- Idempotencia multi-instancia (Opción A) para pagos/donaciones PayPal.
--
-- Incluye:
--   1. Hardening de `public.paypal_payments` (RLS, permisos service_role, checks, updated_at).
--   2. RPC `public.atomic_claim_paypal_order` con row-level lock (`FOR UPDATE`)
--      y recuperación automática de locks huérfanos (> 2 min en CAPTURING).
--   3. RPC `public.atomic_release_paypal_order` para revertir `CAPTURING` si
--      falla la captura o el depósito.
--
-- Idempotente: puede re-ejecutarse sin error en Supabase SQL Editor.
-- =============================================================================

-- 1. Asegurar esquema, RLS y permisos de public.paypal_payments
DO $$
BEGIN
  IF to_regclass('public.paypal_payments') IS NOT NULL THEN
    ALTER TABLE public.paypal_payments
      ADD COLUMN IF NOT EXISTS updated_at TIMESTAMPTZ NOT NULL DEFAULT now();

    ALTER TABLE public.paypal_payments ENABLE ROW LEVEL SECURITY;
    REVOKE ALL ON TABLE public.paypal_payments FROM PUBLIC, anon, authenticated;
    GRANT ALL ON TABLE public.paypal_payments TO service_role;

    IF NOT EXISTS (
      SELECT 1 FROM pg_constraint WHERE conname = 'paypal_payments_amount_positive_chk'
    ) THEN
      ALTER TABLE public.paypal_payments
        ADD CONSTRAINT paypal_payments_amount_positive_chk CHECK (amount > 0);
    END IF;

    IF NOT EXISTS (
      SELECT 1 FROM pg_constraint WHERE conname = 'paypal_payments_status_valid_chk'
    ) THEN
      ALTER TABLE public.paypal_payments
        ADD CONSTRAINT paypal_payments_status_valid_chk
        CHECK (status IN ('CREATED', 'CAPTURING', 'CAPTURED', 'FAILED'));
    END IF;
  END IF;
END $$;

-- 2. RPC atómica para reclamar el procesamiento exclusivo de una orden PayPal
CREATE OR REPLACE FUNCTION public.atomic_claim_paypal_order(
  p_order_id TEXT,
  p_user_id UUID DEFAULT NULL,
  p_amount NUMERIC DEFAULT NULL,
  p_badge_type TEXT DEFAULT NULL
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_row public.paypal_payments%ROWTYPE;
  v_stale_threshold TIMESTAMPTZ := now() - INTERVAL '2 minutes';
BEGIN
  -- Bloqueo exclusivo a nivel de fila si la orden ya existe
  SELECT *
  INTO v_row
  FROM public.paypal_payments
  WHERE paypal_order_id = p_order_id
  FOR UPDATE;

  IF FOUND THEN
    -- Anti-IDOR a nivel de base de datos
    IF p_user_id IS NOT NULL AND v_row.user_id IS NOT NULL AND v_row.user_id <> p_user_id THEN
      RETURN jsonb_build_object(
        'claimed', false,
        'status', 'FORBIDDEN',
        'owner_id', v_row.user_id,
        'amount', v_row.amount
      );
    END IF;

    -- Ya capturada previamente (idempotencia)
    IF v_row.status = 'CAPTURED' THEN
      RETURN jsonb_build_object(
        'claimed', false,
        'status', 'CAPTURED',
        'owner_id', v_row.user_id,
        'amount', v_row.amount
      );
    END IF;

    -- Otra instancia la está procesando en este instante (lock vigente < 2 min)
    IF v_row.status = 'CAPTURING' AND COALESCE(v_row.updated_at, v_row.created_at, now()) > v_stale_threshold THEN
      RETURN jsonb_build_object(
        'claimed', false,
        'status', 'CAPTURING',
        'owner_id', v_row.user_id,
        'amount', v_row.amount
      );
    END IF;

    -- Reclamar transición atómica: CREATED / FAILED / CAPTURING-huérfano -> CAPTURING
    UPDATE public.paypal_payments
    SET
      status = 'CAPTURING',
      updated_at = now()
    WHERE paypal_order_id = p_order_id;

    RETURN jsonb_build_object(
      'claimed', true,
      'status', 'CAPTURING',
      'owner_id', v_row.user_id,
      'amount', v_row.amount
    );
  END IF;

  -- Si la fila no existía (p. ej. webhook recibido antes del registro local),
  -- intentar insertarla directamente en estado CAPTURING de forma atómica.
  IF p_amount IS NOT NULL AND p_amount > 0 THEN
    INSERT INTO public.paypal_payments (
      paypal_order_id,
      user_id,
      amount,
      badge_type,
      status,
      updated_at
    )
    VALUES (
      p_order_id,
      p_user_id,
      p_amount,
      p_badge_type,
      'CAPTURING',
      now()
    )
    ON CONFLICT (paypal_order_id) DO NOTHING
    RETURNING * INTO v_row;

    IF FOUND THEN
      RETURN jsonb_build_object(
        'claimed', true,
        'status', 'CAPTURING',
        'owner_id', v_row.user_id,
        'amount', v_row.amount
      );
    END IF;

    -- Otra instancia insertó la misma orden en el mismo microsegundo
    RETURN jsonb_build_object(
      'claimed', false,
      'status', 'CAPTURING',
      'owner_id', p_user_id,
      'amount', p_amount
    );
  END IF;

  -- Orden no registrada previamente y sin monto (capture-order sin fila previa):
  -- permitir continuar para que el backend consulte/capture contra PayPal.
  RETURN jsonb_build_object(
    'claimed', true,
    'status', 'UNTRACKED',
    'owner_id', p_user_id,
    'amount', NULL
  );
END;
$$;

REVOKE EXECUTE ON FUNCTION public.atomic_claim_paypal_order(TEXT, UUID, NUMERIC, TEXT) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.atomic_claim_paypal_order(TEXT, UUID, NUMERIC, TEXT) TO service_role;

-- 3. RPC atómica para liberar el lock si falla la captura o el depósito
CREATE OR REPLACE FUNCTION public.atomic_release_paypal_order(
  p_order_id TEXT,
  p_new_status TEXT DEFAULT 'CREATED'
)
RETURNS VOID
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
BEGIN
  IF p_new_status NOT IN ('CREATED', 'FAILED') THEN
    p_new_status := 'CREATED';
  END IF;

  UPDATE public.paypal_payments
  SET
    status = p_new_status,
    updated_at = now()
  WHERE paypal_order_id = p_order_id
    AND status = 'CAPTURING';
END;
$$;

REVOKE EXECUTE ON FUNCTION public.atomic_release_paypal_order(TEXT, TEXT) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.atomic_release_paypal_order(TEXT, TEXT) TO service_role;
