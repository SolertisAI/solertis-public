-- =====================================================================
-- Migration: add_mcp_nodes
-- Define tablas para Herramientas MCP y su consumo transaccional.
-- Referencia: docs/plan-mcp-nodes.md §3
-- ⚠️ Las alteraciones a `transactions` ya fueron aplicadas en
-- alter_transactions_polymorphic.sql (Paso 1.1). Esta migración NO
-- las repite.
-- =====================================================================

-- 1. Tabla de Catálogo de Herramientas MCP
CREATE TABLE IF NOT EXISTS public.mcp_nodes (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  title TEXT NOT NULL,
  description TEXT NOT NULL,
  tags TEXT[] DEFAULT '{}',
  tool_name TEXT NOT NULL UNIQUE,
  tool_description TEXT NOT NULL,
  input_schema JSONB NOT NULL,
  output_schema JSONB,
  runtime TEXT NOT NULL CHECK (runtime IN ('sandbox-node', 'external-http')),
  source_code TEXT,
  endpoint_url TEXT,
  timeout_ms INTEGER NOT NULL DEFAULT 30000
    CHECK (
      (runtime = 'sandbox-node' AND timeout_ms <= 30000) OR
      (runtime = 'external-http' AND timeout_ms <= 300000)
    ),
  price_per_call_cents INTEGER NOT NULL DEFAULT 0 CHECK (price_per_call_cents >= 0),
  revenue_generated_cents INTEGER DEFAULT 0,
  creator_id UUID NOT NULL REFERENCES public.users(id) ON DELETE CASCADE,
  creator_username TEXT NOT NULL,
  visibility TEXT NOT NULL DEFAULT 'private' CHECK (visibility IN ('public', 'private')),
  is_verified BOOLEAN DEFAULT false,
  total_calls INTEGER DEFAULT 0,
  unique_users INTEGER DEFAULT 0,
  avg_response_ms INTEGER DEFAULT 0,
  created_at TIMESTAMPTZ DEFAULT NOW(),
  updated_at TIMESTAMPTZ DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_mcp_nodes_visibility ON public.mcp_nodes(visibility);
CREATE INDEX IF NOT EXISTS idx_mcp_nodes_creator ON public.mcp_nodes(creator_id);
CREATE INDEX IF NOT EXISTS idx_mcp_nodes_tags ON public.mcp_nodes USING GIN(tags);

ALTER TABLE public.mcp_nodes ENABLE ROW LEVEL SECURITY;

CREATE POLICY "MCP nodes públicos o propios visibles para todos" ON public.mcp_nodes
  FOR SELECT USING (visibility = 'public' OR creator_id = auth.uid());

CREATE POLICY "Creadores pueden insertar mcp_nodes" ON public.mcp_nodes
  FOR INSERT WITH CHECK (creator_id = auth.uid());

CREATE POLICY "Creadores pueden actualizar mcp_nodes propios" ON public.mcp_nodes
  FOR UPDATE USING (creator_id = auth.uid());

CREATE POLICY "Creadores pueden eliminar mcp_nodes propios" ON public.mcp_nodes
  FOR DELETE USING (creator_id = auth.uid());

-- 2. Tabla Pivot: RAG Node <-> MCP Marketplace Nodes
CREATE TABLE IF NOT EXISTS public.rag_mcp_tools (
  rag_id TEXT NOT NULL REFERENCES public.rag_nodes(id) ON DELETE CASCADE,
  mcp_node_id UUID NOT NULL REFERENCES public.mcp_nodes(id) ON DELETE CASCADE,
  added_at TIMESTAMPTZ DEFAULT NOW(),
  is_active BOOLEAN DEFAULT true,
  PRIMARY KEY (rag_id, mcp_node_id)
);

ALTER TABLE public.rag_mcp_tools ENABLE ROW LEVEL SECURITY;

CREATE POLICY "Propietarios de RAG ven sus tools MCP" ON public.rag_mcp_tools
  FOR SELECT USING (
    rag_id IN (SELECT id FROM public.rag_nodes WHERE creator_id = auth.uid())
  );

CREATE POLICY "Propietarios de RAG gestionan sus tools MCP" ON public.rag_mcp_tools
  FOR ALL USING (
    rag_id IN (SELECT id FROM public.rag_nodes WHERE creator_id = auth.uid())
  );

-- 3. Registro de Logs de Consumo de MCP
CREATE TABLE IF NOT EXISTS public.mcp_usage_log (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  mcp_node_id UUID NOT NULL REFERENCES public.mcp_nodes(id) ON DELETE CASCADE,
  caller_rag_id TEXT NOT NULL REFERENCES public.rag_nodes(id) ON DELETE CASCADE,
  caller_user_id UUID NOT NULL REFERENCES public.users(id) ON DELETE CASCADE,
  input_json JSONB,
  output_json JSONB,
  status TEXT NOT NULL CHECK (status IN ('success', 'error', 'timeout', 'rejected', 'refunded')),
  error_message TEXT,
  duration_ms INTEGER,
  charge_cents INTEGER NOT NULL DEFAULT 0,
  platform_fee_cents INTEGER NOT NULL DEFAULT 0,
  creator_earnings_cents INTEGER NOT NULL DEFAULT 0,
  created_at TIMESTAMPTZ DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_mcp_usage_log_node ON public.mcp_usage_log(mcp_node_id);
CREATE INDEX IF NOT EXISTS idx_mcp_usage_log_caller ON public.mcp_usage_log(caller_rag_id);

ALTER TABLE public.mcp_usage_log ENABLE ROW LEVEL SECURITY;

CREATE POLICY "Creadores de MCP ven logs de uso" ON public.mcp_usage_log
  FOR SELECT USING (
    mcp_node_id IN (SELECT id FROM public.mcp_nodes WHERE creator_id = auth.uid())
  );

-- 4. RPCs transaccionales atómicas

-- A. Cobro atómico al usuario (antes de ejecutar sandbox)
CREATE OR REPLACE FUNCTION public.atomic_mcp_charge(
    p_user_id UUID,
    p_rag_id TEXT,
    p_mcp_node_id UUID,
    p_amount INTEGER,
    p_description TEXT
)
RETURNS UUID
LANGUAGE plpgsql
SECURITY DEFINER
AS $$
DECLARE
    v_user_credits INTEGER;
    v_usage_log_id UUID;
BEGIN
    SELECT credits INTO v_user_credits
    FROM public.users
    WHERE id = p_user_id
    FOR UPDATE;

    IF v_user_credits IS NULL THEN
        RAISE EXCEPTION 'Usuario no encontrado';
    END IF;

    IF v_user_credits < p_amount THEN
        RAISE EXCEPTION 'Saldo insuficiente';
    END IF;

    INSERT INTO public.mcp_usage_log (
        mcp_node_id, caller_rag_id, caller_user_id, status,
        charge_cents, platform_fee_cents, creator_earnings_cents
    )
    VALUES (
        p_mcp_node_id, p_rag_id, p_user_id, 'success',
        p_amount, ROUND(p_amount * 0.1), p_amount - ROUND(p_amount * 0.1)
    )
    RETURNING id INTO v_usage_log_id;

    IF p_amount > 0 THEN
        UPDATE public.users SET credits = credits - p_amount WHERE id = p_user_id;

        INSERT INTO public.transactions (
            user_id, type, amount, description, reference_id,
            resource_type, resource_id, platform_fee_cents, creator_earnings_cents
        )
        VALUES (
            p_user_id, 'mcp_debit', p_amount, p_description, v_usage_log_id,
            'mcp', p_mcp_node_id::TEXT, ROUND(p_amount * 0.1), p_amount - ROUND(p_amount * 0.1)
        );
    END IF;

    RETURN v_usage_log_id;
END;
$$;

-- B. Reembolso atómico en caso de fallo
CREATE OR REPLACE FUNCTION public.atomic_mcp_refund(
    p_usage_log_id UUID,
    p_error_message TEXT
)
RETURNS VOID
LANGUAGE plpgsql
SECURITY DEFINER
AS $$
DECLARE
    v_log RECORD;
BEGIN
    SELECT * INTO v_log
    FROM public.mcp_usage_log
    WHERE id = p_usage_log_id
    FOR UPDATE;

    IF v_log IS NULL THEN
        RAISE EXCEPTION 'Log de uso no encontrado';
    END IF;

    IF v_log.status = 'refunded' THEN RETURN; END IF;

    UPDATE public.mcp_usage_log
    SET status = 'refunded', error_message = p_error_message
    WHERE id = p_usage_log_id;

    IF v_log.charge_cents > 0 THEN
        UPDATE public.users
        SET credits = COALESCE(credits, 0) + v_log.charge_cents
        WHERE id = v_log.caller_user_id;

        INSERT INTO public.transactions (
            user_id, type, amount, description, reference_id,
            resource_type, resource_id, platform_fee_cents, creator_earnings_cents
        )
        VALUES (
            v_log.caller_user_id, 'mcp_refund', v_log.charge_cents,
            'Reembolso por fallo en herramienta MCP: ' || p_error_message,
            p_usage_log_id, 'mcp', v_log.mcp_node_id::TEXT, 0, 0
        );
    END IF;
END;
$$;

-- C. Payout atómico e idempotente al creador
CREATE OR REPLACE FUNCTION public.atomic_mcp_payout(
    p_creator_id UUID,
    p_amount INTEGER,
    p_description TEXT,
    p_usage_log_id UUID
)
RETURNS VOID
LANGUAGE plpgsql
SECURITY DEFINER
AS $$
DECLARE
    v_mcp_node_id UUID;
BEGIN
    SELECT mcp_node_id INTO v_mcp_node_id
    FROM public.mcp_usage_log WHERE id = p_usage_log_id;

    UPDATE public.users
    SET credits = COALESCE(credits, 0) + p_amount
    WHERE id = p_creator_id;

    INSERT INTO public.transactions (
        user_id, type, amount, description, reference_id,
        resource_type, resource_id, platform_fee_cents, creator_earnings_cents
    )
    VALUES (
        p_creator_id, 'mcp_credit', p_amount, p_description, p_usage_log_id,
        'mcp', v_mcp_node_id::TEXT, 0, p_amount
    );
EXCEPTION WHEN unique_violation THEN
    RETURN;
END;
$$;

GRANT EXECUTE ON FUNCTION public.atomic_mcp_charge TO service_role;
GRANT EXECUTE ON FUNCTION public.atomic_mcp_refund TO service_role;
GRANT EXECUTE ON FUNCTION public.atomic_mcp_payout TO service_role;
