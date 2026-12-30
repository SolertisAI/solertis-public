-- =====================================================================
-- Migration: add_direct_mcp_invocation_support
-- Permite el consumo directo de MCP Nodes desde el API Gateway por consumidores.
-- Elimina NOT NULL en mcp_usage_log.caller_rag_id y agrega atomic_direct_mcp_charge.
-- =====================================================================

-- 1. Permitir caller_rag_id NULL para invocaciones directas de consumidor
ALTER TABLE public.mcp_usage_log ALTER COLUMN caller_rag_id DROP NOT NULL;

-- 2. Función RPC para cobro directo a consumidor
CREATE OR REPLACE FUNCTION public.atomic_direct_mcp_charge(
    p_consumer_user_id UUID,
    p_mcp_node_id UUID,
    p_amount INTEGER,
    p_description TEXT DEFAULT 'Consumo directo de herramienta MCP'
)
RETURNS UUID
LANGUAGE plpgsql
SECURITY DEFINER
AS $$
DECLARE
    v_consumer_credits INTEGER;
    v_usage_log_id UUID;
BEGIN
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

    INSERT INTO public.mcp_usage_log (
        mcp_node_id, caller_rag_id, caller_user_id, status,
        charge_cents, platform_fee_cents, creator_earnings_cents
    )
    VALUES (
        p_mcp_node_id, NULL, p_consumer_user_id, 'success',
        p_amount, ROUND(p_amount * 0.1), p_amount - ROUND(p_amount * 0.1)
    )
    RETURNING id INTO v_usage_log_id;

    IF p_amount > 0 THEN
        UPDATE public.users SET credits = credits - p_amount WHERE id = p_consumer_user_id;

        INSERT INTO public.transactions (
            user_id, type, amount, description, reference_id,
            resource_type, resource_id, platform_fee_cents, creator_earnings_cents
        )
        VALUES (
            p_consumer_user_id, 'mcp_debit', p_amount, p_description, v_usage_log_id,
            'mcp', p_mcp_node_id::TEXT, ROUND(p_amount * 0.1), p_amount - ROUND(p_amount * 0.1)
        );
    END IF;

    RETURN v_usage_log_id;
END;
$$;

GRANT EXECUTE ON FUNCTION public.atomic_direct_mcp_charge TO service_role;
