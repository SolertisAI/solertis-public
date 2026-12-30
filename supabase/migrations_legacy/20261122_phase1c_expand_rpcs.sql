-- ============================================================================
-- Fase 1c — Expand (100% Aditivo): Reparación de RPCs rotas, despliegue de las
--           5 RPCs faltantes en LIVE y despliegue de las RPCs v2 aditivas
-- Referencia: D_Entidad_Relacion_Refactorizado.md §4, §5, §6 y §7
--
-- Reglas de seguridad:
-- - Todas las RPCs usan SECURITY DEFINER y SET search_path = public, pg_temp.
-- - Todas las RPCs financieras/admin/operativas revocan EXECUTE de
--   PUBLIC, anon y authenticated, y otorgan EXECUTE solo a service_role.
-- ============================================================================

-- ============================================================================
-- PARTE 1: REPARACIÓN DE RPCs EXISTENTES EN LIVE
-- ============================================================================

-- 1.1 get_top_competitions: reemplaza is_public = true (inexistente) por visibility = 'public'
CREATE OR REPLACE FUNCTION public.get_top_competitions(p_limit integer DEFAULT 4)
RETURNS SETOF public.rag_nodes
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
    SELECT *
    FROM public.rag_nodes
    WHERE is_competition IS TRUE
      AND competition_prize IS NOT NULL
      AND visibility = 'public'
    ORDER BY reward_pool_cents DESC NULLS LAST, stars DESC NULLS LAST
    LIMIT GREATEST(1, LEAST(COALESCE(p_limit, 4), 100));
$$;

-- 1.2 get_top_trending: reemplaza is_public = true (inexistente) por visibility = 'public'
CREATE OR REPLACE FUNCTION public.get_top_trending(p_limit integer DEFAULT 4)
RETURNS SETOF public.rag_nodes
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
    SELECT *
    FROM public.rag_nodes
    WHERE visibility = 'public'
    ORDER BY stars DESC NULLS LAST, forks DESC NULLS LAST
    LIMIT GREATEST(1, LEAST(COALESCE(p_limit, 4), 100));
$$;

-- 1.3 get_fork_counts(text[]): rag_nodes.id y parent_rag_id son TEXT (no siempre UUID)
DROP FUNCTION IF EXISTS public.get_fork_counts(uuid[]);

CREATE OR REPLACE FUNCTION public.get_fork_counts(p_rag_ids text[])
RETURNS TABLE(rag_id text, fork_count bigint)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
    SELECT parent_rag_id AS rag_id, COUNT(*)::bigint AS fork_count
    FROM public.rag_nodes
    WHERE parent_rag_id = ANY(p_rag_ids)
    GROUP BY parent_rag_id;
$$;

-- 1.4 refresh_materialized_view: allowlist estricta + CONCURRENTLY (índices únicos verificados)
CREATE OR REPLACE FUNCTION public.refresh_materialized_view(view_name text)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
BEGIN
    IF view_name NOT IN ('mv_monthly_revenue', 'mv_monthly_kpis_by_type') THEN
        RAISE EXCEPTION 'View not allowed for refresh: %', COALESCE(view_name, '<null>')
            USING ERRCODE = '42501';
    END IF;

    EXECUTE format('REFRESH MATERIALIZED VIEW CONCURRENTLY public.%I', view_name);
END;
$$;

-- ============================================================================
-- PARTE 2: DESPLIEGUE DE LAS 5 RPCs FALTANTES EN LIVE
-- ============================================================================

-- Requisito de atomic_direct_mcp_charge: permitir caller_rag_id NULL en mcp_usage_log
ALTER TABLE public.mcp_usage_log ALTER COLUMN caller_rag_id DROP NOT NULL;

-- 2.1 atomic_mcp_charge
CREATE OR REPLACE FUNCTION public.atomic_mcp_charge(
    p_rag_owner_id uuid,
    p_rag_id text,
    p_mcp_node_id uuid,
    p_amount integer,
    p_description text DEFAULT 'Consumo de herramienta MCP'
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
        mcp_node_id, caller_rag_id, caller_user_id, status,
        charge_cents, platform_fee_cents, creator_earnings_cents
    )
    VALUES (
        p_mcp_node_id, p_rag_id, p_rag_owner_id, 'success',
        p_amount, v_platform_fee, v_creator_earnings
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

-- 2.2 atomic_direct_mcp_charge
CREATE OR REPLACE FUNCTION public.atomic_direct_mcp_charge(
    p_consumer_user_id uuid,
    p_mcp_node_id uuid,
    p_amount integer,
    p_description text DEFAULT 'Consumo directo de herramienta MCP'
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
        mcp_node_id, caller_rag_id, caller_user_id, status,
        charge_cents, platform_fee_cents, creator_earnings_cents
    )
    VALUES (
        p_mcp_node_id, NULL, p_consumer_user_id, 'success',
        p_amount, v_platform_fee, v_creator_earnings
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

-- 2.3 atomic_mcp_refund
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

    IF v_log.status = 'refunded' THEN
        RETURN;
    END IF;

    UPDATE public.mcp_usage_log
    SET status = 'refunded', error_message = p_error_message
    WHERE id = p_usage_log_id;

    IF COALESCE(v_log.charge_cents, 0) > 0 THEN
        UPDATE public.users
        SET credits = COALESCE(credits, 0) + v_log.charge_cents
        WHERE id = v_log.caller_user_id
        RETURNING credits INTO v_balance_after;

        INSERT INTO public.transactions (
            user_id, type, amount, balance_after, description, reference_id,
            resource_type, resource_id, platform_fee_cents, creator_earnings_cents
        )
        VALUES (
            v_log.caller_user_id, 'mcp_refund', v_log.charge_cents, v_balance_after,
            'Reembolso por fallo en herramienta MCP: ' || COALESCE(p_error_message, ''),
            p_usage_log_id, 'mcp', v_log.mcp_node_id::TEXT, 0, 0
        );
    END IF;
EXCEPTION WHEN unique_violation THEN
    RETURN;
END;
$$;

-- 2.4 atomic_mcp_payout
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
    v_balance_after NUMERIC;
BEGIN
    IF p_amount IS NULL OR p_amount <= 0 THEN
        RETURN;
    END IF;

    SELECT mcp_node_id INTO v_mcp_node_id
    FROM public.mcp_usage_log
    WHERE id = p_usage_log_id;

    -- Insertar primero la transacción (protegida por índice único idx_transactions_unique_mcp_credit)
    -- para evitar acreditar dos veces en caso de reintento concurrente.
    UPDATE public.users
    SET credits = COALESCE(credits, 0) + p_amount
    WHERE id = p_creator_id
    RETURNING credits INTO v_balance_after;

    INSERT INTO public.transactions (
        user_id, type, amount, balance_after, description, reference_id,
        resource_type, resource_id, platform_fee_cents, creator_earnings_cents
    )
    VALUES (
        p_creator_id, 'mcp_credit', p_amount, v_balance_after, p_description, p_usage_log_id,
        'mcp', v_mcp_node_id::TEXT, 0, p_amount
    );
EXCEPTION WHEN unique_violation THEN
    -- Rollback implícito del sub-bloque al lanzar unique_violation no ocurre si no es subtransacción,
    -- así que el bloque completo de la función con EXCEPTION SÍ crea un SAVEPOINT y revierte el UPDATE!
    RETURN;
END;
$$;

-- 2.5 get_revenue_concentration (corregida para resource_id polimórfico y LIMIT correcto)
CREATE OR REPLACE FUNCTION public.get_revenue_concentration(
    p_months integer DEFAULT 3,
    p_top_n integer DEFAULT 10
)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
    v_months INTEGER := GREATEST(1, LEAST(COALESCE(p_months, 3), 60));
    v_top_n INTEGER := GREATEST(1, LEAST(COALESCE(p_top_n, 10), 100));
    v_result JSONB;
BEGIN
    WITH creator_revenue AS (
        SELECT
            COALESCE(rn.creator_id, mn.creator_id) AS creator_id,
            SUM(ABS(t.amount))::NUMERIC AS revenue_cents
        FROM public.transactions t
        LEFT JOIN public.rag_nodes rn ON rn.id = t.resource_id
        LEFT JOIN public.mcp_nodes mn ON mn.id::TEXT = t.resource_id
        WHERE t.type IN ('consumption', 'mcp_debit')
          AND t.created_at >= (NOW() - make_interval(months => v_months))
          AND COALESCE(rn.creator_id, mn.creator_id) IS NOT NULL
        GROUP BY COALESCE(rn.creator_id, mn.creator_id)
    ),
    ranked AS (
        SELECT creator_id, revenue_cents
        FROM creator_revenue
        ORDER BY revenue_cents DESC
        LIMIT v_top_n
    ),
    totals AS (
        SELECT COALESCE(SUM(revenue_cents), 0) AS total_rev FROM creator_revenue
    ),
    top_totals AS (
        SELECT COALESCE(SUM(revenue_cents), 0) AS top_rev FROM ranked
    )
    SELECT jsonb_build_object(
        'top_creators', COALESCE(
            (SELECT jsonb_agg(
                jsonb_build_object(
                    'creator_id', r.creator_id,
                    'revenue_cents', r.revenue_cents
                )
                ORDER BY r.revenue_cents DESC
            ) FROM ranked r),
            '[]'::jsonb
        ),
        'top_n_percent_of_total', CASE
            WHEN (SELECT total_rev FROM totals) > 0
            THEN ROUND(((SELECT top_rev FROM top_totals) / (SELECT total_rev FROM totals)) * 100, 1)
            ELSE 0
        END,
        'total_revenue_cents', (SELECT total_rev FROM totals)
    ) INTO v_result;

    RETURN v_result;
END;
$$;

-- ============================================================================
-- PARTE 3: RPCs v2 ADITIVAS Y MEJORADAS (§4 y §7)
-- ============================================================================

-- 3.1 atomic_lock_campaign_funds v2 (misma firma de 3 parámetros, previene doble bloqueo)
CREATE OR REPLACE FUNCTION public.atomic_lock_campaign_funds(
    p_creator_id uuid,
    p_amount numeric,
    p_campaign_id uuid
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
    v_campaign RECORD;
    v_current_credits NUMERIC;
    v_balance_after NUMERIC;
    v_tx_id UUID;
BEGIN
    IF p_amount IS NULL OR p_amount <= 0 THEN
        RETURN jsonb_build_object('success', false, 'message', 'El monto a bloquear debe ser mayor a 0.');
    END IF;

    -- 1. Bloquear fila de campaña primero para evitar doble bloqueo concurrente
    SELECT id, rag_id, creator_id, status, locked_pool, prize_pool, start_date, end_date
    INTO v_campaign
    FROM public.campaigns
    WHERE id = p_campaign_id
    FOR UPDATE;

    IF NOT FOUND THEN
        RETURN jsonb_build_object('success', false, 'message', 'La campaña no existe.');
    END IF;

    IF COALESCE(v_campaign.locked_pool, 0) > 0 THEN
        RETURN jsonb_build_object('success', false, 'message', 'Los fondos de esta campaña ya fueron bloqueados.');
    END IF;

    -- 2. Bloquear fila de usuario creador
    SELECT credits INTO v_current_credits
    FROM public.users
    WHERE id = p_creator_id
    FOR UPDATE;

    IF NOT FOUND THEN
        RETURN jsonb_build_object('success', false, 'message', 'Usuario no encontrado.');
    END IF;

    IF COALESCE(v_current_credits, 0) < p_amount THEN
        RETURN jsonb_build_object('success', false, 'message', 'Créditos insuficientes.');
    END IF;

    -- 3. Descontar créditos al creador
    UPDATE public.users
    SET credits = credits - p_amount
    WHERE id = p_creator_id
    RETURNING credits INTO v_balance_after;

    -- 4. Registrar asiento de bloqueo con reference_id único
    INSERT INTO public.transactions (
        user_id, amount, balance_after, type, description,
        reference_id, resource_type, resource_id
    )
    VALUES (
        p_creator_id, -p_amount, v_balance_after, 'campaign_lock',
        'Bloqueo de fondos para campaña ID: ' || p_campaign_id,
        p_campaign_id, 'rag', v_campaign.rag_id
    )
    RETURNING id INTO v_tx_id;

    -- 5. Actualizar pool bloqueado, estado y state_version
    UPDATE public.campaigns
    SET locked_pool = p_amount,
        status = CASE
            WHEN NOW() >= start_date AND NOW() <= end_date THEN 'active'
            WHEN NOW() < start_date THEN 'scheduled'
            ELSE 'ended'
        END,
        state_version = state_version + 1,
        updated_at = NOW()
    WHERE id = p_campaign_id;

    RETURN jsonb_build_object('success', true, 'transaction_id', v_tx_id, 'balance_after', v_balance_after);
EXCEPTION WHEN unique_violation THEN
    RETURN jsonb_build_object('success', false, 'message', 'Bloqueo duplicado detectado para esta campaña.');
END;
$$;

-- 3.2 atomic_settle_campaign v2 (retrocompatible con 4 params + 3 opcionales con DEFAULT)
DROP FUNCTION IF EXISTS public.atomic_settle_campaign(uuid, jsonb, uuid, numeric);

CREATE OR REPLACE FUNCTION public.atomic_settle_campaign(
    p_campaign_id uuid,
    p_distributions jsonb,
    p_creator_id uuid,
    p_refund numeric,
    p_idempotency_key text DEFAULT NULL,
    p_strategy text DEFAULT 'delta_q_proportional_dust_refund',
    p_settled_by uuid DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
    v_campaign RECORD;
    v_existing_ledger RECORD;
    v_dist_item JSONB;
    v_user_id UUID;
    v_amount NUMERIC;
    v_balance_after NUMERIC;
    v_planned_distributed NUMERIC := 0;
    v_sum_distributed NUMERIC := 0;
    v_refund NUMERIC := GREATEST(0, COALESCE(p_refund, 0));
    v_idempotency_key TEXT := COALESCE(NULLIF(p_idempotency_key, ''), 'campaign-settle-' || p_campaign_id::TEXT);
    v_settlement_id UUID;
    v_lock_user_ids UUID[];
    v_lock_uid UUID;
BEGIN
    -- 0. Idempotencia rápida vía campaign_settlement_ledger
    SELECT id, total_distributed, creator_refund
    INTO v_existing_ledger
    FROM public.campaign_settlement_ledger
    WHERE campaign_id = p_campaign_id OR idempotency_key = v_idempotency_key
    LIMIT 1;

    IF FOUND THEN
        RETURN jsonb_build_object(
            'success', true,
            'idempotent', true,
            'settlement_id', v_existing_ledger.id,
            'total_distributed', v_existing_ledger.total_distributed,
            'creator_refund', v_existing_ledger.creator_refund
        );
    END IF;

    -- 1. Bloquear campaña y aceptar active, scheduled, evaluating, settling
    SELECT id, rag_id, creator_id, locked_pool, status
    INTO v_campaign
    FROM public.campaigns
    WHERE id = p_campaign_id
      AND status IN ('active', 'scheduled', 'evaluating', 'settling')
    FOR UPDATE;

    IF NOT FOUND THEN
        RETURN jsonb_build_object('success', false, 'message', 'La campaña no está en estado liquidable o ya fue liquidada.');
    END IF;

    -- 2. Validar conservación de fondos (sum + refund <= locked_pool) antes de mutar saldos
    IF p_distributions IS NOT NULL AND jsonb_typeof(p_distributions) = 'array' THEN
        SELECT COALESCE(SUM(GREATEST(0, COALESCE((elem->>'amount')::NUMERIC, 0))), 0)
        INTO v_planned_distributed
        FROM jsonb_array_elements(p_distributions) elem;
    END IF;

    IF (v_planned_distributed + v_refund) > COALESCE(v_campaign.locked_pool, 0) THEN
        RETURN jsonb_build_object(
            'success', false,
            'message', format(
                'Violación de conservación de fondos: distribuido (%s) + reembolso (%s) excede locked_pool (%s).',
                v_planned_distributed, v_refund, v_campaign.locked_pool
            )
        );
    END IF;

    -- 3. Adquirir locks FOR UPDATE en public.users en orden determinístico (id ASC) para prevenir deadlocks
    SELECT ARRAY(
        SELECT DISTINCT uid
        FROM (
            SELECT p_creator_id AS uid
            UNION ALL
            SELECT (elem->>'user_id')::UUID AS uid
            FROM jsonb_array_elements(COALESCE(p_distributions, '[]'::jsonb)) elem
            WHERE (elem->>'user_id') IS NOT NULL
        ) u
        WHERE uid IS NOT NULL
        ORDER BY uid ASC
    ) INTO v_lock_user_ids;

    FOREACH v_lock_uid IN ARRAY v_lock_user_ids LOOP
        PERFORM 1 FROM public.users WHERE id = v_lock_uid FOR UPDATE;
    END LOOP;

    -- 4. Insertar registro inmutable en campaign_settlement_ledger
    INSERT INTO public.campaign_settlement_ledger (
        campaign_id, idempotency_key, strategy_used, locked_pool_before,
        total_distributed, creator_refund, distributions_snapshot, settled_by
    )
    VALUES (
        p_campaign_id, v_idempotency_key, COALESCE(p_strategy, 'delta_q_proportional_dust_refund'),
        v_campaign.locked_pool, v_planned_distributed, v_refund,
        COALESCE(p_distributions, '[]'::jsonb), p_settled_by
    )
    RETURNING id INTO v_settlement_id;

    -- 5. Acreditar recompensas a contribuidores
    IF p_distributions IS NOT NULL AND jsonb_typeof(p_distributions) = 'array' THEN
        FOR v_dist_item IN SELECT * FROM jsonb_array_elements(p_distributions) LOOP
            v_user_id := (v_dist_item->>'user_id')::UUID;
            v_amount := COALESCE((v_dist_item->>'amount')::NUMERIC, 0);

            IF v_user_id IS NOT NULL AND v_amount > 0 THEN
                UPDATE public.users
                SET credits = COALESCE(credits, 0) + v_amount
                WHERE id = v_user_id
                RETURNING credits INTO v_balance_after;

                INSERT INTO public.transactions (
                    user_id, type, amount, balance_after, description,
                    reference_id, resource_type, resource_id
                )
                VALUES (
                    v_user_id, 'campaign_payout', v_amount, v_balance_after,
                    'Recompensa por contribución a campaña ID: ' || p_campaign_id,
                    v_settlement_id, 'rag', v_campaign.rag_id
                );

                v_sum_distributed := v_sum_distributed + v_amount;
            END IF;
        END LOOP;
    END IF;

    -- 6. Reembolsar remanente al creador
    IF v_refund > 0 AND p_creator_id IS NOT NULL THEN
        UPDATE public.users
        SET credits = COALESCE(credits, 0) + v_refund
        WHERE id = p_creator_id
        RETURNING credits INTO v_balance_after;

        INSERT INTO public.transactions (
            user_id, type, amount, balance_after, description,
            reference_id, resource_type, resource_id
        )
        VALUES (
            p_creator_id, 'campaign_refund', v_refund, v_balance_after,
            'Reembolso de excedente de campaña ID: ' || p_campaign_id,
            v_settlement_id, 'rag', v_campaign.rag_id
        );
    END IF;

    -- 7. Marcar contribuciones aprobadas aún no liquidadas (regla anti-doble-pago CU04/CU14)
    UPDATE public.contributions
    SET reward_settled_at = NOW(),
        settlement_id = v_settlement_id,
        state_version = state_version + 1
    WHERE campaign_id = p_campaign_id
      AND status = 'approved'
      AND reward_settled_at IS NULL;

    -- 8. Cerrar campaña definitivamente
    UPDATE public.campaigns
    SET locked_pool = 0,
        status = 'ended',
        settled_at = NOW(),
        state_version = state_version + 1,
        updated_at = NOW()
    WHERE id = p_campaign_id;

    -- 9. Emitir evento financiero al outbox
    INSERT INTO public.financial_events_outbox (
        event_type, aggregate_type, aggregate_id, idempotency_key, payload
    )
    VALUES (
        'CAMPAIGN_SETTLED', 'campaign', p_campaign_id::TEXT,
        'evt-campaign-settle-' || v_settlement_id::TEXT,
        jsonb_build_object(
            'campaign_id', p_campaign_id,
            'settlement_id', v_settlement_id,
            'rag_id', v_campaign.rag_id,
            'total_distributed', v_sum_distributed,
            'creator_refund', v_refund
        )
    )
    ON CONFLICT (idempotency_key) DO NOTHING;

    RETURN jsonb_build_object(
        'success', true,
        'settlement_id', v_settlement_id,
        'total_distributed', v_sum_distributed,
        'creator_refund', v_refund
    );
END;
$$;

-- 3.3 atomic_settle_paypal_order (CU20: 1 sola transacción atómica)
CREATE OR REPLACE FUNCTION public.atomic_settle_paypal_order(
    p_order_id text,
    p_capture_id text,
    p_user_id uuid,
    p_amount numeric,
    p_badge_type text DEFAULT NULL,
    p_idempotency_key text DEFAULT NULL,
    p_gateway_payload jsonb DEFAULT '{}'::jsonb
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
    v_payment RECORD;
    v_amount_cents BIGINT;
    v_balance_after NUMERIC;
    v_tx_id UUID;
    v_idemp TEXT := COALESCE(NULLIF(p_idempotency_key, ''), 'paypal-settle-' || p_order_id);
BEGIN
    IF p_order_id IS NULL OR p_user_id IS NULL OR p_amount IS NULL OR p_amount <= 0 THEN
        RETURN jsonb_build_object('success', false, 'message', 'Parámetros inválidos para liquidación PayPal.');
    END IF;

    v_amount_cents := ROUND(p_amount * 100)::BIGINT;

    -- 1. Bloquear orden PayPal si existe
    SELECT * INTO v_payment
    FROM public.paypal_payments
    WHERE paypal_order_id = p_order_id
    FOR UPDATE;

    IF FOUND THEN
        IF v_payment.status = 'CAPTURED' THEN
            RETURN jsonb_build_object(
                'success', true,
                'idempotent', true,
                'payment_id', v_payment.id,
                'capture_id', v_payment.capture_id
            );
        END IF;

        UPDATE public.paypal_payments
        SET status = 'CAPTURED',
            capture_id = COALESCE(p_capture_id, capture_id),
            amount = COALESCE(p_amount, amount),
            amount_cents = v_amount_cents,
            badge_type = COALESCE(p_badge_type, badge_type),
            idempotency_key = COALESCE(idempotency_key, v_idemp),
            gateway_payload = COALESCE(p_gateway_payload, '{}'::jsonb),
            captured_at = NOW(),
            updated_at = NOW(),
            version = version + 1
        WHERE id = v_payment.id
        RETURNING * INTO v_payment;
    ELSE
        INSERT INTO public.paypal_payments (
            paypal_order_id, capture_id, user_id, amount, amount_cents,
            badge_type, status, idempotency_key, gateway_payload,
            captured_at, updated_at
        )
        VALUES (
            p_order_id, p_capture_id, p_user_id, p_amount, v_amount_cents,
            p_badge_type, 'CAPTURED', v_idemp, COALESCE(p_gateway_payload, '{}'::jsonb),
            NOW(), NOW()
        )
        RETURNING * INTO v_payment;
    END IF;

    -- 2. Bloquear usuario y acreditar saldo (p_amount en la misma unidad que users.credits)
    UPDATE public.users
    SET credits = COALESCE(credits, 0) + p_amount
    WHERE id = p_user_id
    RETURNING credits INTO v_balance_after;

    IF NOT FOUND THEN
        RAISE EXCEPTION 'Usuario no encontrado: %', p_user_id;
    END IF;

    -- 3. Asiento único de depósito (protegido por idx_transactions_unique_deposit_ref)
    INSERT INTO public.transactions (
        user_id, type, amount, balance_after, description,
        reference_id, idempotency_key
    )
    VALUES (
        p_user_id, 'deposit', p_amount, v_balance_after,
        'Depósito PayPal orden ' || p_order_id,
        v_payment.id, v_idemp
    )
    RETURNING id INTO v_tx_id;

    -- 4. Otorgar insignia si corresponde
    IF p_badge_type IS NOT NULL AND p_badge_type <> '' THEN
        INSERT INTO public.user_badges (user_id, badge_type)
        VALUES (p_user_id, p_badge_type)
        ON CONFLICT (user_id, badge_type) DO NOTHING;
    END IF;

    -- 5. Auditoría inmutable
    INSERT INTO public.audit_logs (user_id, actor_role, action, resource_id, metadata)
    VALUES (
        p_user_id, 'user', 'PAYPAL_ORDER_SETTLED', v_payment.id::TEXT,
        jsonb_build_object(
            'paypal_order_id', p_order_id,
            'capture_id', p_capture_id,
            'amount', p_amount,
            'transaction_id', v_tx_id
        )
    );

    -- 6. Outbox financiero
    INSERT INTO public.financial_events_outbox (
        event_type, aggregate_type, aggregate_id, idempotency_key, payload
    )
    VALUES (
        'PAYPAL_DEPOSIT_SETTLED', 'paypal_payment', v_payment.id::TEXT,
        'evt-' || v_idemp,
        jsonb_build_object(
            'payment_id', v_payment.id,
            'user_id', p_user_id,
            'amount_cents', v_amount_cents,
            'transaction_id', v_tx_id
        )
    )
    ON CONFLICT (idempotency_key) DO NOTHING;

    RETURN jsonb_build_object(
        'success', true,
        'payment_id', v_payment.id,
        'transaction_id', v_tx_id,
        'balance_after', v_balance_after
    );
END;
$$;

-- 3.4 atomic_update_treasury (CU17_CU18: optimistic locking + movimientos inmutables)
CREATE OR REPLACE FUNCTION public.atomic_update_treasury(
    p_new_balance_cents bigint,
    p_expected_version integer,
    p_reason text,
    p_actor_id uuid DEFAULT NULL,
    p_metadata jsonb DEFAULT '{}'::jsonb
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
    v_treasury RECORD;
    v_delta BIGINT;
    v_movement_id UUID;
BEGIN
    IF p_new_balance_cents IS NULL OR p_reason IS NULL OR btrim(p_reason) = '' THEN
        RETURN jsonb_build_object('success', false, 'message', 'Balance y motivo son obligatorios.');
    END IF;

    SELECT id, cash_balance_cents, version
    INTO v_treasury
    FROM public.company_treasury
    WHERE id = 1
    FOR UPDATE;

    IF NOT FOUND THEN
        INSERT INTO public.company_treasury (id, cash_balance_cents, version, updated_by, updated_at)
        VALUES (1, 0, 1, p_actor_id, NOW())
        RETURNING id, cash_balance_cents, version INTO v_treasury;
    END IF;

    IF p_expected_version IS NOT NULL AND v_treasury.version <> p_expected_version THEN
        RETURN jsonb_build_object(
            'success', false,
            'code', 'VERSION_CONFLICT',
            'message', 'Conflicto de versión en company_treasury.',
            'current_version', v_treasury.version
        );
    END IF;

    v_delta := p_new_balance_cents - v_treasury.cash_balance_cents;

    UPDATE public.company_treasury
    SET cash_balance_cents = p_new_balance_cents,
        version = version + 1,
        updated_by = p_actor_id,
        updated_at = NOW()
    WHERE id = 1;

    INSERT INTO public.company_treasury_movements (
        treasury_id, actor_id, previous_balance_cents, new_balance_cents,
        delta_cents, reason, metadata
    )
    VALUES (
        1, p_actor_id, v_treasury.cash_balance_cents, p_new_balance_cents,
        v_delta, p_reason, COALESCE(p_metadata, '{}'::jsonb)
    )
    RETURNING id INTO v_movement_id;

    INSERT INTO public.audit_logs (user_id, actor_role, action, resource_id, metadata)
    VALUES (
        p_actor_id, 'admin', 'TREASURY_UPDATED', v_movement_id::TEXT,
        jsonb_build_object(
            'previous_balance_cents', v_treasury.cash_balance_cents,
            'new_balance_cents', p_new_balance_cents,
            'delta_cents', v_delta,
            'reason', p_reason,
            'new_version', v_treasury.version + 1
        )
    );

    RETURN jsonb_build_object(
        'success', true,
        'movement_id', v_movement_id,
        'previous_balance_cents', v_treasury.cash_balance_cents,
        'new_balance_cents', p_new_balance_cents,
        'delta_cents', v_delta,
        'version', v_treasury.version + 1
    );
END;
$$;

-- 3.5 atomic_apply_kpi_delta (DT5: proyecciones incrementales KPI)
CREATE OR REPLACE FUNCTION public.atomic_apply_kpi_delta(
    p_period_month date,
    p_metric_key text,
    p_dimension text DEFAULT 'global',
    p_gmv_delta_cents bigint DEFAULT 0,
    p_platform_fee_delta_cents bigint DEFAULT 0,
    p_creator_earnings_delta_cents bigint DEFAULT 0,
    p_operational_cost_delta_cents bigint DEFAULT 0,
    p_event_count_delta bigint DEFAULT 1,
    p_outbox_event_id uuid DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
    v_month DATE := date_trunc('month', p_period_month)::DATE;
    v_row public.kpi_monthly_projections%ROWTYPE;
BEGIN
    INSERT INTO public.kpi_monthly_projections (
        period_month, metric_key, dimension,
        gmv_cents, platform_fee_cents, creator_earnings_cents,
        operational_cost_cents, event_count, updated_at
    )
    VALUES (
        v_month, p_metric_key, COALESCE(NULLIF(p_dimension, ''), 'global'),
        COALESCE(p_gmv_delta_cents, 0), COALESCE(p_platform_fee_delta_cents, 0),
        COALESCE(p_creator_earnings_delta_cents, 0), COALESCE(p_operational_cost_delta_cents, 0),
        COALESCE(p_event_count_delta, 1), NOW()
    )
    ON CONFLICT (period_month, metric_key, dimension) DO UPDATE
    SET gmv_cents = public.kpi_monthly_projections.gmv_cents + EXCLUDED.gmv_cents,
        platform_fee_cents = public.kpi_monthly_projections.platform_fee_cents + EXCLUDED.platform_fee_cents,
        creator_earnings_cents = public.kpi_monthly_projections.creator_earnings_cents + EXCLUDED.creator_earnings_cents,
        operational_cost_cents = public.kpi_monthly_projections.operational_cost_cents + EXCLUDED.operational_cost_cents,
        event_count = public.kpi_monthly_projections.event_count + EXCLUDED.event_count,
        updated_at = NOW()
    RETURNING * INTO v_row;

    IF p_outbox_event_id IS NOT NULL THEN
        UPDATE public.financial_events_outbox
        SET status = 'completed',
            processed_at = NOW(),
            updated_at = NOW()
        WHERE id = p_outbox_event_id;
    END IF;

    RETURN jsonb_build_object(
        'success', true,
        'projection_id', v_row.id,
        'period_month', v_row.period_month,
        'metric_key', v_row.metric_key,
        'dimension', v_row.dimension,
        'gmv_cents', v_row.gmv_cents,
        'platform_fee_cents', v_row.platform_fee_cents,
        'event_count', v_row.event_count
    );
END;
$$;

-- 3.6 atomic_execute_utility_decision (CU06: Command execute atómico con snapshot)
CREATE OR REPLACE FUNCTION public.atomic_execute_utility_decision(
    p_decision_id uuid,
    p_actor_user_id uuid DEFAULT NULL,
    p_expected_version integer DEFAULT NULL,
    p_idempotency_key text DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
    v_decision RECORD;
    v_ledger RECORD;
    v_target_ux_state TEXT;
    v_restore_payload JSONB;
BEGIN
    SELECT * INTO v_decision
    FROM public.utility_decisions
    WHERE id = p_decision_id
    FOR UPDATE;

    IF NOT FOUND THEN
        RETURN jsonb_build_object('success', false, 'message', 'Decisión de utilidad no encontrada.');
    END IF;

    IF v_decision.status = 'executed' THEN
        RETURN jsonb_build_object('success', true, 'idempotent', true, 'decision_id', v_decision.id);
    END IF;

    IF v_decision.status <> 'suggested' THEN
        RETURN jsonb_build_object('success', false, 'message', 'La decisión no está en estado suggested.');
    END IF;

    IF p_expected_version IS NOT NULL AND v_decision.state_version <> p_expected_version THEN
        RETURN jsonb_build_object('success', false, 'code', 'VERSION_CONFLICT', 'current_version', v_decision.state_version);
    END IF;

    v_target_ux_state := CASE v_decision.action
        WHEN 'consolidate' THEN 'confirmed'
        WHEN 'promote' THEN 'confirmed'
        WHEN 'prune' THEN 'pruned'
        WHEN 'discard' THEN 'pruned'
        ELSE 'flagged'
    END;

    -- Bloquear entrada del ledger si existe
    SELECT * INTO v_ledger
    FROM public.utility_ledger_entries
    WHERE (v_decision.ledger_entry_id IS NOT NULL AND id = v_decision.ledger_entry_id)
       OR (rag_id = v_decision.rag_id AND item_type = v_decision.item_type AND item_id = v_decision.item_id)
    LIMIT 1
    FOR UPDATE;

    v_restore_payload := COALESCE(v_decision.restore_payload, '{}'::jsonb) ||
        jsonb_build_object('ux_state_before', COALESCE(v_ledger.ux_state, 'untested'));

    IF FOUND THEN
        UPDATE public.utility_ledger_entries
        SET ux_state = v_target_ux_state,
            state_version = state_version + 1,
            updated_at = NOW()
        WHERE id = v_ledger.id;
    END IF;

    UPDATE public.utility_decisions
    SET status = 'executed',
        ledger_entry_id = COALESCE(ledger_entry_id, v_ledger.id),
        actor_user_id = COALESCE(p_actor_user_id, actor_user_id),
        idempotency_key = COALESCE(idempotency_key, p_idempotency_key),
        restore_payload = v_restore_payload,
        executed_at = NOW(),
        state_version = state_version + 1
    WHERE id = p_decision_id;

    RETURN jsonb_build_object(
        'success', true,
        'decision_id', p_decision_id,
        'ledger_entry_id', v_ledger.id,
        'new_ux_state', v_target_ux_state,
        'state_version', v_decision.state_version + 1
    );
END;
$$;

-- 3.7 atomic_undo_utility_decision (CU06: Command undo usando restore_payload->>'ux_state_before')
CREATE OR REPLACE FUNCTION public.atomic_undo_utility_decision(
    p_decision_id uuid,
    p_actor_user_id uuid DEFAULT NULL,
    p_reason text DEFAULT NULL,
    p_expected_version integer DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
    v_decision RECORD;
    v_prev_ux_state TEXT;
BEGIN
    SELECT * INTO v_decision
    FROM public.utility_decisions
    WHERE id = p_decision_id
    FOR UPDATE;

    IF NOT FOUND THEN
        RETURN jsonb_build_object('success', false, 'message', 'Decisión de utilidad no encontrada.');
    END IF;

    IF v_decision.status = 'undone' THEN
        RETURN jsonb_build_object('success', true, 'idempotent', true, 'decision_id', v_decision.id);
    END IF;

    IF v_decision.status <> 'executed' THEN
        RETURN jsonb_build_object('success', false, 'message', 'Solo se pueden revertir decisiones ejecutadas.');
    END IF;

    IF p_expected_version IS NOT NULL AND v_decision.state_version <> p_expected_version THEN
        RETURN jsonb_build_object('success', false, 'code', 'VERSION_CONFLICT', 'current_version', v_decision.state_version);
    END IF;

    v_prev_ux_state := COALESCE(NULLIF(v_decision.restore_payload->>'ux_state_before', ''), 'untested');
    IF v_prev_ux_state NOT IN ('untested', 'flagged', 'confirmed', 'pruned') THEN
        v_prev_ux_state := 'untested';
    END IF;

    UPDATE public.utility_ledger_entries
    SET ux_state = v_prev_ux_state,
        state_version = state_version + 1,
        updated_at = NOW()
    WHERE (v_decision.ledger_entry_id IS NOT NULL AND id = v_decision.ledger_entry_id)
       OR (rag_id = v_decision.rag_id AND item_type = v_decision.item_type AND item_id = v_decision.item_id);

    UPDATE public.utility_decisions
    SET status = 'undone',
        undone_at = NOW(),
        undone_by = p_actor_user_id,
        undo_reason = p_reason,
        state_version = state_version + 1
    WHERE id = p_decision_id;

    RETURN jsonb_build_object(
        'success', true,
        'decision_id', p_decision_id,
        'restored_ux_state', v_prev_ux_state,
        'state_version', v_decision.state_version + 1
    );
END;
$$;

-- 3.8 atomic_transition_pending_item (CU06: transición atómica con state_version)
CREATE OR REPLACE FUNCTION public.atomic_transition_pending_item(
    p_item_id uuid,
    p_new_status text,
    p_expected_version integer DEFAULT NULL,
    p_validated_by uuid DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
    v_item RECORD;
BEGIN
    IF p_new_status NOT IN ('untested', 'flagged', 'confirmed', 'discarded') THEN
        RETURN jsonb_build_object('success', false, 'message', 'Estado inválido para pending_knowledge_items.');
    END IF;

    SELECT * INTO v_item
    FROM public.pending_knowledge_items
    WHERE id = p_item_id
    FOR UPDATE;

    IF NOT FOUND THEN
        RETURN jsonb_build_object('success', false, 'message', 'Item de conocimiento pendiente no encontrado.');
    END IF;

    IF p_expected_version IS NOT NULL AND v_item.state_version <> p_expected_version THEN
        RETURN jsonb_build_object('success', false, 'code', 'VERSION_CONFLICT', 'current_version', v_item.state_version);
    END IF;

    UPDATE public.pending_knowledge_items
    SET status = p_new_status,
        validated_by = COALESCE(p_validated_by, validated_by),
        validated_at = CASE WHEN p_validated_by IS NOT NULL THEN NOW() ELSE validated_at END,
        last_used_at = NOW(),
        state_version = state_version + 1
    WHERE id = p_item_id;

    RETURN jsonb_build_object(
        'success', true,
        'item_id', p_item_id,
        'status', p_new_status,
        'state_version', v_item.state_version + 1
    );
END;
$$;

-- 3.9 atomic_approve_and_record_contribution (CU14: transición atómica RLHF)
CREATE OR REPLACE FUNCTION public.atomic_approve_and_record_contribution(
    p_contribution_id uuid,
    p_delta_q numeric,
    p_evaluation_model_id uuid DEFAULT NULL,
    p_expected_version integer DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
    v_contrib RECORD;
BEGIN
    SELECT * INTO v_contrib
    FROM public.contributions
    WHERE id = p_contribution_id
    FOR UPDATE;

    IF NOT FOUND THEN
        RETURN jsonb_build_object('success', false, 'message', 'Contribución no encontrada.');
    END IF;

    IF v_contrib.status = 'approved' THEN
        RETURN jsonb_build_object('success', true, 'idempotent', true, 'contribution_id', v_contrib.id);
    END IF;

    IF p_expected_version IS NOT NULL AND v_contrib.state_version <> p_expected_version THEN
        RETURN jsonb_build_object('success', false, 'code', 'VERSION_CONFLICT', 'current_version', v_contrib.state_version);
    END IF;

    UPDATE public.contributions
    SET status = 'approved',
        delta_q = COALESCE(p_delta_q, delta_q),
        evaluation_model_id = COALESCE(p_evaluation_model_id, evaluation_model_id),
        evaluated_at = NOW(),
        state_version = state_version + 1
    WHERE id = p_contribution_id;

    -- Incrementar contador de contribuciones del usuario si aplica
    IF v_contrib.user_id IS NOT NULL THEN
        UPDATE public.users
        SET contributions = COALESCE(contributions, 0) + 1
        WHERE id = v_contrib.user_id;
    END IF;

    RETURN jsonb_build_object(
        'success', true,
        'contribution_id', p_contribution_id,
        'delta_q', p_delta_q,
        'state_version', v_contrib.state_version + 1
    );
END;
$$;

-- 3.10 atomic_enqueue_ingestion_outbox (CU02: dedup SHA-256 + outbox + estado syncing)
CREATE OR REPLACE FUNCTION public.atomic_enqueue_ingestion_outbox(
    p_rag_id text,
    p_data_source_id uuid,
    p_target_engine text,
    p_operation text,
    p_chunks jsonb DEFAULT '[]'::jsonb,
    p_payload jsonb DEFAULT '{}'::jsonb,
    p_idempotency_key text DEFAULT NULL,
    p_embedding_dimension integer DEFAULT NULL,
    p_embedding_model_version text DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
    v_inserted_chunks INTEGER := 0;
    v_outbox_id UUID;
    v_idemp TEXT := COALESCE(NULLIF(p_idempotency_key, ''), 'rag-sync-' || p_rag_id || '-' || COALESCE(p_data_source_id::TEXT, gen_random_uuid()::TEXT));
BEGIN
    IF p_target_engine NOT IN ('neo4j', 'pinecone') THEN
        RETURN jsonb_build_object('success', false, 'message', 'target_engine inválido.');
    END IF;

    -- 1. Registrar hashes SHA-256 deduplicados
    IF p_chunks IS NOT NULL AND jsonb_typeof(p_chunks) = 'array' AND jsonb_array_length(p_chunks) > 0 THEN
        WITH ins AS (
            INSERT INTO public.rag_chunk_hashes (
                rag_id, data_source_id, content_hash, vector_id,
                embedding_dimension, embedding_model_version
            )
            SELECT
                p_rag_id,
                p_data_source_id,
                (elem->>'content_hash')::CHAR(64),
                elem->>'vector_id',
                COALESCE((elem->>'embedding_dimension')::INTEGER, p_embedding_dimension),
                COALESCE(elem->>'embedding_model_version', p_embedding_model_version)
            FROM jsonb_array_elements(p_chunks) elem
            WHERE elem->>'content_hash' IS NOT NULL
              AND length(elem->>'content_hash') = 64
            ON CONFLICT (rag_id, content_hash) DO NOTHING
            RETURNING 1
        )
        SELECT COUNT(*) INTO v_inserted_chunks FROM ins;
    END IF;

    -- 2. Encolar evento en rag_sync_outbox
    INSERT INTO public.rag_sync_outbox (
        rag_id, data_source_id, target_engine, operation,
        payload, idempotency_key, status
    )
    VALUES (
        p_rag_id, p_data_source_id, p_target_engine, p_operation,
        COALESCE(p_payload, '{}'::jsonb), v_idemp, 'pending'
    )
    ON CONFLICT (idempotency_key) DO UPDATE
    SET updated_at = NOW()
    RETURNING id INTO v_outbox_id;

    -- 3. Actualizar estado de la fuente de datos a 'syncing'
    IF p_data_source_id IS NOT NULL THEN
        UPDATE public.data_sources
        SET status = 'syncing',
            chunk_count = COALESCE(chunk_count, 0) + v_inserted_chunks,
            updated_at = NOW()
        WHERE id = p_data_source_id;
    END IF;

    -- 4. Bloquear dimensión de embeddings en rag_configs si aún no estaba fijada
    IF p_embedding_dimension IS NOT NULL THEN
        UPDATE public.rag_configs
        SET embedding_dimension = COALESCE(embedding_dimension, p_embedding_dimension),
            embedding_model_version = COALESCE(embedding_model_version, p_embedding_model_version),
            embedding_locked_at = COALESCE(embedding_locked_at, NOW()),
            updated_at = NOW()
        WHERE rag_id = p_rag_id;
    END IF;

    RETURN jsonb_build_object(
        'success', true,
        'outbox_id', v_outbox_id,
        'inserted_chunks', v_inserted_chunks
    );
END;
$$;

-- 3.11 atomic_create_rag_aggregate (CU01: creación atómica del agregado RAG completo)
CREATE OR REPLACE FUNCTION public.atomic_create_rag_aggregate(
    p_rag_node jsonb,
    p_rag_config jsonb DEFAULT '{}'::jsonb,
    p_tools jsonb DEFAULT '[]'::jsonb,
    p_skills jsonb DEFAULT '[]'::jsonb,
    p_data_sources jsonb DEFAULT '[]'::jsonb,
    p_mcp_tools jsonb DEFAULT '[]'::jsonb,
    p_eval_models jsonb DEFAULT '[]'::jsonb
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
    v_rag_id TEXT;
    v_creator_id UUID;
    v_config_id UUID;
BEGIN
    v_rag_id := COALESCE(NULLIF(p_rag_node->>'id', ''), gen_random_uuid()::TEXT);
    v_creator_id := (p_rag_node->>'creator_id')::UUID;

    IF v_creator_id IS NULL THEN
        RAISE EXCEPTION 'creator_id es obligatorio para atomic_create_rag_aggregate';
    END IF;

    -- 1. rag_nodes
    INSERT INTO public.rag_nodes (
        id, creator_id, title, short_description, long_description,
        category, status, db_engine, embedding_model, inference_model,
        dimensions, top_k, entities, tags, tools, visibility,
        parent_rag_id, limitations, prompts, structured_description
    )
    VALUES (
        v_rag_id,
        v_creator_id,
        COALESCE(p_rag_node->>'title', 'Untitled RAG'),
        p_rag_node->>'short_description',
        p_rag_node->>'long_description',
        p_rag_node->>'category',
        COALESCE(p_rag_node->>'status', 'active'),
        COALESCE(p_rag_node->>'db_engine', 'neo4j'),
        p_rag_node->>'embedding_model',
        p_rag_node->>'inference_model',
        (p_rag_node->>'dimensions')::INTEGER,
        (p_rag_node->>'top_k')::INTEGER,
        p_rag_node->>'entities',
        CASE WHEN p_rag_node ? 'tags' AND jsonb_typeof(p_rag_node->'tags') = 'array'
             THEN ARRAY(SELECT jsonb_array_elements_text(p_rag_node->'tags'))
             ELSE NULL END,
        CASE WHEN p_rag_node ? 'tools' AND jsonb_typeof(p_rag_node->'tools') = 'array'
             THEN ARRAY(SELECT jsonb_array_elements_text(p_rag_node->'tools'))
             ELSE NULL END,
        COALESCE(p_rag_node->>'visibility', 'public'),
        p_rag_node->>'parent_rag_id',
        p_rag_node->'limitations',
        p_rag_node->'prompts',
        p_rag_node->'structured_description'
    );

    -- 2. rag_configs
    INSERT INTO public.rag_configs (
        rag_id, inference_model, embedding_model, neo4j_uri, neo4j_user,
        neo4j_password_enc, neo4j_database, pinecone_api_key_enc, pinecone_index_host,
        benchmarks, advanced, privacy_mode, embedding_dimension, embedding_model_version
    )
    VALUES (
        v_rag_id,
        p_rag_config->>'inference_model',
        p_rag_config->>'embedding_model',
        p_rag_config->>'neo4j_uri',
        p_rag_config->>'neo4j_user',
        p_rag_config->>'neo4j_password_enc',
        p_rag_config->>'neo4j_database',
        p_rag_config->>'pinecone_api_key_enc',
        p_rag_config->>'pinecone_index_host',
        p_rag_config->'benchmarks',
        p_rag_config->'advanced',
        p_rag_config->>'privacy_mode',
        (p_rag_config->>'embedding_dimension')::INTEGER,
        p_rag_config->>'embedding_model_version'
    )
    RETURNING id INTO v_config_id;

    -- 3. tools
    IF p_tools IS NOT NULL AND jsonb_typeof(p_tools) = 'array' AND jsonb_array_length(p_tools) > 0 THEN
        INSERT INTO public.tools (rag_id, name, description, status, mcp_url, headers, headers_enc)
        SELECT
            v_rag_id,
            elem->>'name',
            elem->>'description',
            COALESCE(elem->>'status', 'ACTIVE'),
            elem->>'mcp_url',
            elem->'headers',
            elem->>'headers_enc'
        FROM jsonb_array_elements(p_tools) elem;
    END IF;

    -- 4. skills
    IF p_skills IS NOT NULL AND jsonb_typeof(p_skills) = 'array' AND jsonb_array_length(p_skills) > 0 THEN
        INSERT INTO public.skills (rag_id, name, description, content)
        SELECT
            v_rag_id,
            elem->>'name',
            elem->>'description',
            elem->>'content'
        FROM jsonb_array_elements(p_skills) elem;
    END IF;

    -- 5. data_sources
    IF p_data_sources IS NOT NULL AND jsonb_typeof(p_data_sources) = 'array' AND jsonb_array_length(p_data_sources) > 0 THEN
        INSERT INTO public.data_sources (
            rag_id, type, source_id, name, description, concepts,
            credibility, url, refresh_rate, jinja_template, status
        )
        SELECT
            v_rag_id,
            elem->>'type',
            elem->>'source_id',
            elem->>'name',
            elem->>'description',
            elem->>'concepts',
            (elem->>'credibility')::NUMERIC,
            elem->>'url',
            elem->>'refresh_rate',
            elem->>'jinja_template',
            COALESCE(elem->>'status', 'pending')
        FROM jsonb_array_elements(p_data_sources) elem;
    END IF;

    -- 6. rag_mcp_tools
    IF p_mcp_tools IS NOT NULL AND jsonb_typeof(p_mcp_tools) = 'array' AND jsonb_array_length(p_mcp_tools) > 0 THEN
        INSERT INTO public.rag_mcp_tools (rag_id, mcp_node_id, is_active)
        SELECT
            v_rag_id,
            (elem->>'mcp_node_id')::UUID,
            COALESCE((elem->>'is_active')::BOOLEAN, true)
        FROM jsonb_array_elements(p_mcp_tools) elem
        WHERE elem->>'mcp_node_id' IS NOT NULL
        ON CONFLICT DO NOTHING;
    END IF;

    -- 7. rag_evaluation_models
    IF p_eval_models IS NOT NULL AND jsonb_typeof(p_eval_models) = 'array' AND jsonb_array_length(p_eval_models) > 0 THEN
        INSERT INTO public.rag_evaluation_models (
            resource_id, resource_type, provider, model_name, api_key_enc
        )
        SELECT
            v_rag_id,
            COALESCE(elem->>'resource_type', 'rag'),
            elem->>'provider',
            elem->>'model_name',
            elem->>'api_key_enc'
        FROM jsonb_array_elements(p_eval_models) elem;
    END IF;

    -- 8. Incrementar contador rags_created del creador
    UPDATE public.users
    SET rags_created = COALESCE(rags_created, 0) + 1
    WHERE id = v_creator_id;

    RETURN jsonb_build_object(
        'success', true,
        'rag_id', v_rag_id,
        'config_id', v_config_id
    );
END;
$$;

-- ============================================================================
-- PARTE 4: PRIVILEGIOS EXECUTE (HARDENING ESTRICTO)
-- ============================================================================

-- Discovery público (lectura de visibility = 'public')
REVOKE EXECUTE ON FUNCTION public.get_top_competitions(integer) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.get_top_competitions(integer) TO service_role, anon, authenticated;

REVOKE EXECUTE ON FUNCTION public.get_top_trending(integer) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.get_top_trending(integer) TO service_role, anon, authenticated;

REVOKE EXECUTE ON FUNCTION public.get_fork_counts(text[]) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.get_fork_counts(text[]) TO service_role, anon, authenticated;

-- RPCs operativas / financieras / admin: EXCLUSIVAMENTE service_role
REVOKE EXECUTE ON FUNCTION public.refresh_materialized_view(text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.refresh_materialized_view(text) TO service_role;

REVOKE EXECUTE ON FUNCTION public.atomic_mcp_charge(uuid, text, uuid, integer, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.atomic_mcp_charge(uuid, text, uuid, integer, text) TO service_role;

REVOKE EXECUTE ON FUNCTION public.atomic_direct_mcp_charge(uuid, uuid, integer, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.atomic_direct_mcp_charge(uuid, uuid, integer, text) TO service_role;

REVOKE EXECUTE ON FUNCTION public.atomic_mcp_refund(uuid, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.atomic_mcp_refund(uuid, text) TO service_role;

REVOKE EXECUTE ON FUNCTION public.atomic_mcp_payout(uuid, integer, text, uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.atomic_mcp_payout(uuid, integer, text, uuid) TO service_role;

REVOKE EXECUTE ON FUNCTION public.get_revenue_concentration(integer, integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.get_revenue_concentration(integer, integer) TO service_role;

REVOKE EXECUTE ON FUNCTION public.atomic_lock_campaign_funds(uuid, numeric, uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.atomic_lock_campaign_funds(uuid, numeric, uuid) TO service_role;

REVOKE EXECUTE ON FUNCTION public.atomic_settle_campaign(uuid, jsonb, uuid, numeric, text, text, uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.atomic_settle_campaign(uuid, jsonb, uuid, numeric, text, text, uuid) TO service_role;

REVOKE EXECUTE ON FUNCTION public.atomic_settle_paypal_order(text, text, uuid, numeric, text, text, jsonb) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.atomic_settle_paypal_order(text, text, uuid, numeric, text, text, jsonb) TO service_role;

REVOKE EXECUTE ON FUNCTION public.atomic_update_treasury(bigint, integer, text, uuid, jsonb) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.atomic_update_treasury(bigint, integer, text, uuid, jsonb) TO service_role;

REVOKE EXECUTE ON FUNCTION public.atomic_apply_kpi_delta(date, text, text, bigint, bigint, bigint, bigint, bigint, uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.atomic_apply_kpi_delta(date, text, text, bigint, bigint, bigint, bigint, bigint, uuid) TO service_role;

REVOKE EXECUTE ON FUNCTION public.atomic_execute_utility_decision(uuid, uuid, integer, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.atomic_execute_utility_decision(uuid, uuid, integer, text) TO service_role;

REVOKE EXECUTE ON FUNCTION public.atomic_undo_utility_decision(uuid, uuid, text, integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.atomic_undo_utility_decision(uuid, uuid, text, integer) TO service_role;

REVOKE EXECUTE ON FUNCTION public.atomic_transition_pending_item(uuid, text, integer, uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.atomic_transition_pending_item(uuid, text, integer, uuid) TO service_role;

REVOKE EXECUTE ON FUNCTION public.atomic_approve_and_record_contribution(uuid, numeric, uuid, integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.atomic_approve_and_record_contribution(uuid, numeric, uuid, integer) TO service_role;

REVOKE EXECUTE ON FUNCTION public.atomic_enqueue_ingestion_outbox(text, uuid, text, text, jsonb, jsonb, text, integer, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.atomic_enqueue_ingestion_outbox(text, uuid, text, text, jsonb, jsonb, text, integer, text) TO service_role;

REVOKE EXECUTE ON FUNCTION public.atomic_create_rag_aggregate(jsonb, jsonb, jsonb, jsonb, jsonb, jsonb, jsonb) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.atomic_create_rag_aggregate(jsonb, jsonb, jsonb, jsonb, jsonb, jsonb, jsonb) TO service_role;
