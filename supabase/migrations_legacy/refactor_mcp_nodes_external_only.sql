-- =====================================================================
-- Migration: refactor_mcp_nodes_external_only
-- MCP Nodes v4.1: Pure Indexation and External HTTP/SSE Servers
-- Removes server-side source code hosting and V8 Sandbox execution.
-- Charges MCP tool calls to RAG Node owner (rag_nodes.creator_id).
-- =====================================================================

-- 1. Alter mcp_nodes table structure
ALTER TABLE public.mcp_nodes DROP CONSTRAINT IF EXISTS mcp_nodes_runtime_check;
ALTER TABLE public.mcp_nodes DROP CONSTRAINT IF EXISTS mcp_nodes_timeout_ms_check;

-- Remove obsolete V8 isolate columns if present
ALTER TABLE public.mcp_nodes DROP COLUMN IF EXISTS source_code;
ALTER TABLE public.mcp_nodes DROP COLUMN IF EXISTS entrypoint;

-- Ensure external endpoint_url is mandatory
ALTER TABLE public.mcp_nodes ALTER COLUMN endpoint_url SET NOT NULL;

-- Restrict runtime to 'external-http' and timeout_ms <= 30000 (30 seconds)
ALTER TABLE public.mcp_nodes ADD CONSTRAINT mcp_nodes_runtime_check CHECK (runtime = 'external-http');
ALTER TABLE public.mcp_nodes ADD CONSTRAINT mcp_nodes_timeout_ms_check CHECK (timeout_ms > 0 AND timeout_ms <= 30000);

-- 2. Update atomic_mcp_charge to debit the RAG Node Owner (rag_nodes.creator_id)
CREATE OR REPLACE FUNCTION public.atomic_mcp_charge(
    p_rag_owner_id UUID,
    p_rag_id TEXT,
    p_mcp_node_id UUID,
    p_amount INTEGER,
    p_description TEXT DEFAULT 'Consumo de herramienta MCP'
)
RETURNS UUID
LANGUAGE plpgsql
SECURITY DEFINER
AS $$
DECLARE
    v_owner_credits INTEGER;
    v_usage_log_id UUID;
BEGIN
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

    INSERT INTO public.mcp_usage_log (
        mcp_node_id, caller_rag_id, caller_user_id, status,
        charge_cents, platform_fee_cents, creator_earnings_cents
    )
    VALUES (
        p_mcp_node_id, p_rag_id, p_rag_owner_id, 'success',
        p_amount, ROUND(p_amount * 0.1), p_amount - ROUND(p_amount * 0.1)
    )
    RETURNING id INTO v_usage_log_id;

    IF p_amount > 0 THEN
        UPDATE public.users SET credits = credits - p_amount WHERE id = p_rag_owner_id;

        INSERT INTO public.transactions (
            user_id, type, amount, description, reference_id,
            resource_type, resource_id, platform_fee_cents, creator_earnings_cents
        )
        VALUES (
            p_rag_owner_id, 'mcp_debit', p_amount, p_description, v_usage_log_id,
            'mcp', p_mcp_node_id::TEXT, ROUND(p_amount * 0.1), p_amount - ROUND(p_amount * 0.1)
        );
    END IF;

    RETURN v_usage_log_id;
END;
$$;

GRANT EXECUTE ON FUNCTION public.atomic_mcp_charge TO service_role;
