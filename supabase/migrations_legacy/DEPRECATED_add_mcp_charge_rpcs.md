# Decisión: estándar autónomo para votos MCP — RPCs de cobro NO desplegadas

**Fecha:** 2026-10-09
**Estado:** Deprecado — el SQL de abajo **no** se aplicó en producción.

## Decisión

Para validar los votos MCP (like/dislike autónomos, §3.3 del plan de pruebas) se adoptó el
**estándar de siembra autónoma**: los votos se derivan sembrando `mcp_usage_log` directamente
y forzando el recompute (`POST /api/admin/utility/recompute`). **No** se despliega el camino
E2E (chat → RAG invoca el MCP), que requería las 4 RPCs atómicas de facturación MCP listadas abajo.

## Motivos

1. El camino E2E requiere 4 RPCs (`atomic_mcp_charge`, `atomic_mcp_refund`, `atomic_mcp_payout`,
   `atomic_direct_mcp_charge`) que **faltaban en producción**, y desplegarlas implicaba DDL manual
   + cobros reales al dueño del RAG por cada invocación.
2. El plan de pruebas marcaba el camino autónomo como el **recomendado**.
3. El voto se deriva de `mcp_usage_log` por `(caller_user_id, mcp_node_id)`, independiente de cómo
   se pobló el log — por lo que sembrar es equivalente para validar la señal de calidad.
4. Menor superficie de cambio: no se toca wallet/escrow para cerrar §3.3.

## Cómo re-implementar el camino E2E en el futuro

1. Ejecutar el SQL de abajo en **Supabase Studio → SQL Editor**. Es idempotente
   (`CREATE OR REPLACE` + `ALTER ... DROP NOT NULL` + `GRANT`/`REVOKE`).
2. El backend ya está desplegado con el código que invoca estas RPCs
   (`McpNodeService.execute` → `atomic_mcp_charge`, `JobQueueService.mcp-payout` →
   `atomic_mcp_payout`, `McpController.invokeMcpNode` → `atomic_direct_mcp_charge`), así que
   **no** requiere cambios de código ni redeploy.

Nota de adaptación al esquema real: `users.credits` es `NUMERIC` (centavos; la cuenta de sistema
conserva valores fraccionarios), por lo que las variables locales de crédito usan `NUMERIC`
(no `INTEGER` como en las migraciones originales). `p_amount` sigue siendo `INTEGER` (centavos).

---

## SQL preservado (migración original `add_mcp_charge_rpcs.sql`)

```sql
-- =====================================================================
-- Migration: add_mcp_charge_rpcs
-- Despliega las RPCs atómicas de facturación MCP que faltan en producción.
-- =====================================================================

-- 1. Cobro atómico al dueño del RAG Node por usar un tool MCP (v4.1).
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
SET search_path = public, pg_temp
AS $$
DECLARE
    v_owner_credits NUMERIC;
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

-- 2. Reembolso atómico en caso de fallo del tool.
CREATE OR REPLACE FUNCTION public.atomic_mcp_refund(
    p_usage_log_id UUID,
    p_error_message TEXT
)
RETURNS VOID
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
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

-- 3. Payout atómico e idempotente al creador del MCP.
CREATE OR REPLACE FUNCTION public.atomic_mcp_payout(
    p_creator_id UUID,
    p_amount INTEGER,
    p_description TEXT,
    p_usage_log_id UUID
)
RETURNS VOID
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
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

-- 4. Cobro directo a consumidor (API Gateway) — requiere caller_rag_id NULLable.
ALTER TABLE public.mcp_usage_log ALTER COLUMN caller_rag_id DROP NOT NULL;

CREATE OR REPLACE FUNCTION public.atomic_direct_mcp_charge(
    p_consumer_user_id UUID,
    p_mcp_node_id UUID,
    p_amount INTEGER,
    p_description TEXT DEFAULT 'Consumo directo de herramienta MCP'
)
RETURNS UUID
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
    v_consumer_credits NUMERIC;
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

-- Grants: solo service_role ejecuta estas funciones (SECURITY DEFINER).
GRANT EXECUTE ON FUNCTION public.atomic_mcp_charge(uuid, text, uuid, integer, text) TO service_role;
GRANT EXECUTE ON FUNCTION public.atomic_mcp_refund(uuid, text) TO service_role;
GRANT EXECUTE ON FUNCTION public.atomic_mcp_payout(uuid, integer, text, uuid) TO service_role;
GRANT EXECUTE ON FUNCTION public.atomic_direct_mcp_charge(uuid, uuid, integer, text) TO service_role;
REVOKE EXECUTE ON FUNCTION public.atomic_mcp_charge(uuid, text, uuid, integer, text) FROM PUBLIC, anon, authenticated;
REVOKE EXECUTE ON FUNCTION public.atomic_mcp_refund(uuid, text) FROM PUBLIC, anon, authenticated;
REVOKE EXECUTE ON FUNCTION public.atomic_mcp_payout(uuid, integer, text, uuid) FROM PUBLIC, anon, authenticated;
REVOKE EXECUTE ON FUNCTION public.atomic_direct_mcp_charge(uuid, uuid, integer, text) FROM PUBLIC, anon, authenticated;
```

## Fuentes originales en el repo

- `supabase/migrations/refactor_mcp_nodes_external_only.sql` → `atomic_mcp_charge` (v4.1)
- `supabase/migrations/add_mcp_nodes.sql` → `atomic_mcp_refund`, `atomic_mcp_payout`
- `supabase/migrations/add_direct_mcp_invocation_support.sql` → `atomic_direct_mcp_charge`
