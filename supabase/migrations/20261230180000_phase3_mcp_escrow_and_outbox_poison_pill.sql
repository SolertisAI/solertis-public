-- ============================================================================
-- Fase 3 — Sprint 3.1: Escrow Real MCP (2 fases), Anti-Race en Refund/Payout
-- y Poison-Pill Dead-Letter para Outbox & job_queue
-- Compatible con Expand-and-Contract (100% aditivo / idempotente)
-- ============================================================================

-- 1. Evolución de esquema en public.mcp_usage_log (hold temporal 'pending')
ALTER TABLE public.mcp_usage_log
  ADD COLUMN IF NOT EXISTS expires_at TIMESTAMPTZ;

ALTER TABLE public.mcp_usage_log
  DROP CONSTRAINT IF EXISTS mcp_usage_log_status_check;

ALTER TABLE public.mcp_usage_log
  ADD CONSTRAINT mcp_usage_log_status_check
  CHECK (status = ANY (ARRAY[
    'pending'::text,
    'success'::text,
    'error'::text,
    'timeout'::text,
    'rejected'::text,
    'refunded'::text
  ]));

CREATE INDEX IF NOT EXISTS idx_mcp_usage_log_pending_expires
  ON public.mcp_usage_log (expires_at)
  WHERE status = 'pending';

-- 2. atomic_mcp_charge: cobra en hold 'pending' (expires_at = NOW() + 2 min) cuando p_amount > 0
CREATE OR REPLACE FUNCTION public.atomic_mcp_charge(
  p_rag_owner_id uuid,
  p_rag_id text,
  p_mcp_node_id uuid,
  p_amount integer,
  p_description text DEFAULT 'Consumo de herramienta MCP'::text
)
RETURNS uuid
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_owner_credits NUMERIC;
  v_balance_after NUMERIC;
  v_usage_log_id UUID;
  v_platform_fee INTEGER;
  v_creator_earnings INTEGER;
BEGIN
  IF p_amount IS NULL OR p_amount < 0 THEN
    RAISE EXCEPTION 'INVALID_AMOUNT: El monto de cobro MCP debe ser >= 0';
  END IF;

  SELECT credits INTO v_owner_credits
  FROM public.users
  WHERE id = p_rag_owner_id
  FOR UPDATE;

  IF v_owner_credits IS NULL THEN
    RAISE EXCEPTION 'Propietario del RAG Node no encontrado';
  END IF;

  IF v_owner_credits < p_amount THEN
    RAISE EXCEPTION 'INSUFFICIENT_RAG_OWNER_FUNDS: El propietario del RAG Node no posee saldo suficiente para ejecutar esta herramienta MCP';
  END IF;

  v_platform_fee := ROUND(p_amount * 0.1)::INTEGER;
  v_creator_earnings := p_amount - v_platform_fee;

  INSERT INTO public.mcp_usage_log (
    mcp_node_id,
    caller_rag_id,
    caller_user_id,
    status,
    charge_cents,
    platform_fee_cents,
    creator_earnings_cents,
    expires_at
  )
  VALUES (
    p_mcp_node_id,
    p_rag_id,
    p_rag_owner_id,
    CASE WHEN p_amount > 0 THEN 'pending' ELSE 'success' END,
    p_amount,
    v_platform_fee,
    v_creator_earnings,
    CASE WHEN p_amount > 0 THEN NOW() + INTERVAL '2 minutes' ELSE NULL END
  )
  RETURNING id INTO v_usage_log_id;

  IF p_amount > 0 THEN
    UPDATE public.users
    SET credits = credits - p_amount
    WHERE id = p_rag_owner_id
    RETURNING credits INTO v_balance_after;

    INSERT INTO public.transactions (
      user_id, type, amount, balance_after, description, reference_id,
      resource_type, resource_id, platform_fee_cents, creator_earnings_cents
    )
    VALUES (
      p_rag_owner_id, 'mcp_debit', p_amount, v_balance_after, p_description, v_usage_log_id,
      'mcp', p_mcp_node_id::TEXT, v_platform_fee, v_creator_earnings
    );
  END IF;

  RETURN v_usage_log_id;
END;
$$;

-- 3. atomic_direct_mcp_charge: cobra en hold 'pending' (expires_at = NOW() + 2 min) cuando p_amount > 0
CREATE OR REPLACE FUNCTION public.atomic_direct_mcp_charge(
  p_consumer_user_id uuid,
  p_mcp_node_id uuid,
  p_amount integer,
  p_description text DEFAULT 'Consumo directo de herramienta MCP'::text
)
RETURNS uuid
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_consumer_credits NUMERIC;
  v_balance_after NUMERIC;
  v_usage_log_id UUID;
  v_platform_fee INTEGER;
  v_creator_earnings INTEGER;
BEGIN
  IF p_amount IS NULL OR p_amount < 0 THEN
    RAISE EXCEPTION 'INVALID_AMOUNT: El monto de cobro MCP debe ser >= 0';
  END IF;

  SELECT credits INTO v_consumer_credits
  FROM public.users
  WHERE id = p_consumer_user_id
  FOR UPDATE;

  IF v_consumer_credits IS NULL THEN
    RAISE EXCEPTION 'Usuario consumidor no encontrado';
  END IF;

  IF v_consumer_credits < p_amount THEN
    RAISE EXCEPTION 'INSUFFICIENT_CONSUMER_FUNDS: Saldo insuficiente para ejecutar esta herramienta MCP';
  END IF;

  v_platform_fee := ROUND(p_amount * 0.1)::INTEGER;
  v_creator_earnings := p_amount - v_platform_fee;

  INSERT INTO public.mcp_usage_log (
    mcp_node_id,
    caller_rag_id,
    caller_user_id,
    status,
    charge_cents,
    platform_fee_cents,
    creator_earnings_cents,
    expires_at
  )
  VALUES (
    p_mcp_node_id,
    NULL,
    p_consumer_user_id,
    CASE WHEN p_amount > 0 THEN 'pending' ELSE 'success' END,
    p_amount,
    v_platform_fee,
    v_creator_earnings,
    CASE WHEN p_amount > 0 THEN NOW() + INTERVAL '2 minutes' ELSE NULL END
  )
  RETURNING id INTO v_usage_log_id;

  IF p_amount > 0 THEN
    UPDATE public.users
    SET credits = credits - p_amount
    WHERE id = p_consumer_user_id
    RETURNING credits INTO v_balance_after;

    INSERT INTO public.transactions (
      user_id, type, amount, balance_after, description, reference_id,
      resource_type, resource_id, platform_fee_cents, creator_earnings_cents
    )
    VALUES (
      p_consumer_user_id, 'mcp_debit', p_amount, v_balance_after, p_description, v_usage_log_id,
      'mcp', p_mcp_node_id::TEXT, v_platform_fee, v_creator_earnings
    );
  END IF;

  RETURN v_usage_log_id;
END;
$$;

-- 4. atomic_complete_mcp_usage: liquidación atómica de un hold MCP tras ejecución exitosa
CREATE OR REPLACE FUNCTION public.atomic_complete_mcp_usage(
  p_usage_log_id uuid,
  p_output_json jsonb,
  p_duration_ms integer,
  p_input_json jsonb DEFAULT NULL,
  p_platform_fee_cents integer DEFAULT NULL,
  p_creator_earnings_cents integer DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_status TEXT;
  v_charge INTEGER;
BEGIN
  SELECT status, charge_cents
  INTO v_status, v_charge
  FROM public.mcp_usage_log
  WHERE id = p_usage_log_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RETURN jsonb_build_object('settled', false, 'current_status', 'not_found');
  END IF;

  IF v_status = 'pending' OR (v_status = 'success' AND COALESCE(v_charge, 0) = 0) THEN
    UPDATE public.mcp_usage_log
    SET status = 'success',
        output_json = p_output_json,
        duration_ms = p_duration_ms,
        input_json = COALESCE(p_input_json, input_json),
        platform_fee_cents = COALESCE(p_platform_fee_cents, platform_fee_cents),
        creator_earnings_cents = COALESCE(p_creator_earnings_cents, creator_earnings_cents),
        expires_at = NULL
    WHERE id = p_usage_log_id;

    RETURN jsonb_build_object('settled', true, 'current_status', 'success');
  END IF;

  RETURN jsonb_build_object('settled', false, 'current_status', v_status);
END;
$$;

-- 5. atomic_mcp_refund: guard estricto anti-carrera (solo 'pending', 'error', 'timeout')
CREATE OR REPLACE FUNCTION public.atomic_mcp_refund(
  p_usage_log_id uuid,
  p_error_message text
)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_log RECORD;
  v_balance_after NUMERIC;
BEGIN
  SELECT * INTO v_log
  FROM public.mcp_usage_log
  WHERE id = p_usage_log_id
  FOR UPDATE;

  IF v_log IS NULL THEN
    RAISE EXCEPTION 'Log de uso no encontrado';
  END IF;

  IF v_log.status NOT IN ('pending', 'error', 'timeout') THEN
    RETURN;
  END IF;

  UPDATE public.mcp_usage_log
  SET status = 'refunded',
      error_message = p_error_message,
      expires_at = NULL
  WHERE id = p_usage_log_id;

  IF COALESCE(v_log.charge_cents, 0) > 0 THEN
    PERFORM 1
    FROM public.users
    WHERE id = v_log.caller_user_id
    FOR UPDATE;

    UPDATE public.users
    SET credits = COALESCE(credits, 0) + v_log.charge_cents
    WHERE id = v_log.caller_user_id
    RETURNING credits INTO v_balance_after;

    INSERT INTO public.transactions (
      user_id, type, amount, balance_after, description, reference_id,
      resource_type, resource_id, platform_fee_cents, creator_earnings_cents
    )
    VALUES (
      v_log.caller_user_id,
      'mcp_refund',
      v_log.charge_cents,
      v_balance_after,
      'Reembolso por fallo en herramienta MCP: ' || COALESCE(p_error_message, ''),
      p_usage_log_id,
      'mcp',
      v_log.mcp_node_id::TEXT,
      0,
      0
    );
  END IF;
EXCEPTION WHEN unique_violation THEN
  RETURN;
END;
$$;

-- 6. atomic_mcp_payout: guard estricto anti-doble-pago (solo status = 'success')
CREATE OR REPLACE FUNCTION public.atomic_mcp_payout(
  p_creator_id uuid,
  p_amount integer,
  p_description text,
  p_usage_log_id uuid
)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_mcp_node_id UUID;
  v_status TEXT;
  v_balance_after NUMERIC;
BEGIN
  IF p_amount IS NULL OR p_amount <= 0 THEN
    RETURN;
  END IF;

  SELECT mcp_node_id, status
  INTO v_mcp_node_id, v_status
  FROM public.mcp_usage_log
  WHERE id = p_usage_log_id
  FOR UPDATE;

  IF v_status IS DISTINCT FROM 'success' THEN
    RETURN;
  END IF;

  PERFORM 1
  FROM public.users
  WHERE id = p_creator_id
  FOR UPDATE;

  UPDATE public.users
  SET credits = COALESCE(credits, 0) + p_amount
  WHERE id = p_creator_id
  RETURNING credits INTO v_balance_after;

  INSERT INTO public.transactions (
    user_id, type, amount, balance_after, description, reference_id,
    resource_type, resource_id, platform_fee_cents, creator_earnings_cents
  )
  VALUES (
    p_creator_id,
    'mcp_credit',
    p_amount,
    v_balance_after,
    p_description,
    p_usage_log_id,
    'mcp',
    v_mcp_node_id::TEXT,
    0,
    p_amount
  );
EXCEPTION WHEN unique_violation THEN
  RETURN;
END;
$$;

-- 7. claim_outbox_event_atomic: dead-letter de poison pills + guard data_source_id='uploading'
CREATE OR REPLACE FUNCTION public.claim_outbox_event_atomic(
  p_table_name text,
  p_lock_seconds integer DEFAULT 120,
  p_batch_size integer DEFAULT 10
)
RETURNS SETOF jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_limit INTEGER := GREATEST(1, LEAST(COALESCE(p_batch_size, 10), 100));
  v_lock_until TIMESTAMPTZ := NOW() + make_interval(secs => GREATEST(10, LEAST(COALESCE(p_lock_seconds, 120), 3600)));
BEGIN
  IF p_table_name NOT IN ('rag_sync_outbox', 'financial_events_outbox') THEN
    RAISE EXCEPTION 'Outbox table not allowed: %', COALESCE(p_table_name, '<null>')
      USING ERRCODE = '42501';
  END IF;

  IF p_table_name = 'rag_sync_outbox' THEN
    -- Mover poison pills con lock expirado en su último intento a dead_letter
    UPDATE public.rag_sync_outbox
    SET status = 'dead_letter',
        locked_until = NULL,
        last_error = COALESCE(last_error, '') || ' [Crash/timeout en último intento]',
        updated_at = NOW()
    WHERE status = 'processing'
      AND locked_until IS NOT NULL
      AND locked_until < NOW()
      AND attempts >= max_attempts;

    RETURN QUERY
    WITH picked AS (
      SELECT id
      FROM public.rag_sync_outbox
      WHERE attempts < max_attempts
        AND (
          status = 'pending'
          OR (status = 'failed' AND (next_retry_at IS NULL OR next_retry_at <= NOW()))
          OR (status = 'processing' AND locked_until IS NOT NULL AND locked_until < NOW())
        )
        -- Decisión 1A: no reclamar eventos cuya fuente aún está 'uploading'.
        AND (
          data_source_id IS NULL
          OR NOT EXISTS (
            SELECT 1 FROM public.data_sources ds
            WHERE ds.id = public.rag_sync_outbox.data_source_id
              AND ds.status = 'uploading'
          )
        )
      ORDER BY created_at ASC
      LIMIT v_limit
      FOR UPDATE SKIP LOCKED
    ),
    updated AS (
      UPDATE public.rag_sync_outbox t
      SET status = 'processing',
          locked_until = v_lock_until,
          attempts = t.attempts + 1,
          updated_at = NOW()
      FROM picked
      WHERE t.id = picked.id
      RETURNING t.*
    )
    SELECT to_jsonb(updated.*) FROM updated;
  ELSE
    -- Mover poison pills con lock expirado en su último intento a dead_letter
    UPDATE public.financial_events_outbox
    SET status = 'dead_letter',
        locked_until = NULL,
        last_error = COALESCE(last_error, '') || ' [Crash/timeout en último intento]',
        updated_at = NOW()
    WHERE status = 'processing'
      AND locked_until IS NOT NULL
      AND locked_until < NOW()
      AND attempts >= max_attempts;

    RETURN QUERY
    WITH picked AS (
      SELECT id
      FROM public.financial_events_outbox
      WHERE attempts < max_attempts
        AND (
          status = 'pending'
          OR (status = 'failed' AND (next_retry_at IS NULL OR next_retry_at <= NOW()))
          OR (status = 'processing' AND locked_until IS NOT NULL AND locked_until < NOW())
        )
      ORDER BY created_at ASC
      LIMIT v_limit
      FOR UPDATE SKIP LOCKED
    ),
    updated AS (
      UPDATE public.financial_events_outbox t
      SET status = 'processing',
          locked_until = v_lock_until,
          attempts = t.attempts + 1,
          updated_at = NOW()
      FROM picked
      WHERE t.id = picked.id
      RETURNING t.*
    )
    SELECT to_jsonb(updated.*) FROM updated;
  END IF;
END;
$$;

-- 8. reconcile_expired_job_locks_atomic: reconciliación atómica de locks expirados en job_queue
CREATE OR REPLACE FUNCTION public.reconcile_expired_job_locks_atomic(
  p_max_retries integer DEFAULT 3
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_max_retries INTEGER := GREATEST(1, COALESCE(p_max_retries, 3));
  v_requeued INTEGER := 0;
  v_failed INTEGER := 0;
BEGIN
  WITH expired AS (
    SELECT id, COALESCE(retry_count, 0) + 1 AS next_retry
    FROM public.job_queue
    WHERE status = 'processing'
      AND locked_until IS NOT NULL
      AND locked_until < NOW()
    FOR UPDATE SKIP LOCKED
  ),
  updated AS (
    UPDATE public.job_queue jq
    SET retry_count = e.next_retry,
        status = CASE WHEN e.next_retry >= v_max_retries THEN 'failed' ELSE 'created' END,
        completed_at = CASE WHEN e.next_retry >= v_max_retries THEN NOW() ELSE jq.completed_at END,
        locked_by = NULL,
        locked_until = NULL,
        error = CASE
          WHEN e.next_retry >= v_max_retries
          THEN COALESCE(jq.error, '') || ' [Lock expirado / max retries alcanzado]'
          ELSE jq.error
        END
    FROM expired e
    WHERE jq.id = e.id
    RETURNING jq.status
  )
  SELECT
    COUNT(*) FILTER (WHERE status = 'created'),
    COUNT(*) FILTER (WHERE status = 'failed')
  INTO v_requeued, v_failed
  FROM updated;

  RETURN jsonb_build_object(
    'requeued', COALESCE(v_requeued, 0),
    'failed', COALESCE(v_failed, 0),
    'total', COALESCE(v_requeued, 0) + COALESCE(v_failed, 0)
  );
END;
$$;

-- 9. Blindaje de permisos EXECUTE (solo service_role)
REVOKE ALL ON FUNCTION public.atomic_mcp_charge(uuid, text, uuid, integer, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.atomic_mcp_charge(uuid, text, uuid, integer, text) TO service_role;

REVOKE ALL ON FUNCTION public.atomic_direct_mcp_charge(uuid, uuid, integer, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.atomic_direct_mcp_charge(uuid, uuid, integer, text) TO service_role;

REVOKE ALL ON FUNCTION public.atomic_complete_mcp_usage(uuid, jsonb, integer, jsonb, integer, integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.atomic_complete_mcp_usage(uuid, jsonb, integer, jsonb, integer, integer) TO service_role;

REVOKE ALL ON FUNCTION public.atomic_mcp_refund(uuid, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.atomic_mcp_refund(uuid, text) TO service_role;

REVOKE ALL ON FUNCTION public.atomic_mcp_payout(uuid, integer, text, uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.atomic_mcp_payout(uuid, integer, text, uuid) TO service_role;

REVOKE ALL ON FUNCTION public.claim_outbox_event_atomic(text, integer, integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.claim_outbox_event_atomic(text, integer, integer) TO service_role;

REVOKE ALL ON FUNCTION public.reconcile_expired_job_locks_atomic(integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.reconcile_expired_job_locks_atomic(integer) TO service_role;

-- ROLLBACK RAPIDO (solo si se revierte el código JS manteniendo migración):
-- UPDATE public.mcp_usage_log SET status = 'success', expires_at = NULL WHERE status = 'pending';
-- DROP INDEX IF EXISTS public.idx_mcp_usage_log_pending_expires;
-- DROP FUNCTION IF EXISTS public.atomic_complete_mcp_usage(uuid, jsonb, integer, jsonb, integer, integer);
-- DROP FUNCTION IF EXISTS public.reconcile_expired_job_locks_atomic(integer);
-- -- Restaurar atomic_mcp_charge, atomic_direct_mcp_charge, atomic_mcp_refund, atomic_mcp_payout
-- -- desde supabase/migrations/20261122_phase1c_expand_rpcs.sql y claim_outbox_event_atomic desde
-- -- supabase/migrations/20261215_phase11_todo_o_nada_ingesta_edge.sql.
