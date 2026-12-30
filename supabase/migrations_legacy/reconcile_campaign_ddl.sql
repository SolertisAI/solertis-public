-- =====================================================================
-- Migration: reconcile_campaign_ddl
-- RECONCILIACIÓN: el DDL del sistema de campañas de recompensas se
-- aplicó directamente en producción (2026-07-02) sin archivo de
-- migración. Este script documenta el estado real en vivo de forma
-- idempotente (seguro ejecutarlo sobre la BD que ya lo posee).
-- Fuente de verdad inferida: backend/services/WalletService.js,
-- backend/services/CampaignService.js, backend/tests/campaign.test.js
-- =====================================================================

-- 1. Tabla campaigns
CREATE TABLE IF NOT EXISTS public.campaigns (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    rag_id TEXT NOT NULL REFERENCES public.rag_nodes(id) ON DELETE CASCADE,
    creator_id UUID NOT NULL REFERENCES public.users(id) ON DELETE CASCADE,
    start_date TIMESTAMPTZ NOT NULL,
    end_date TIMESTAMPTZ NOT NULL,
    prize_pool INTEGER NOT NULL DEFAULT 0 CHECK (prize_pool >= 0),
    locked_pool INTEGER NOT NULL DEFAULT 0 CHECK (locked_pool >= 0),
    status TEXT NOT NULL DEFAULT 'inactive' CHECK (status IN ('inactive', 'active', 'ended')),
    created_at TIMESTAMPTZ DEFAULT now(),
    updated_at TIMESTAMPTZ DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_campaigns_rag ON public.campaigns(rag_id);
CREATE INDEX IF NOT EXISTS idx_campaigns_creator ON public.campaigns(creator_id);
CREATE INDEX IF NOT EXISTS idx_campaigns_status ON public.campaigns(status);

-- 2. Columnas de campaña en contributions
ALTER TABLE public.contributions ADD COLUMN IF NOT EXISTS delta_q NUMERIC;
ALTER TABLE public.contributions ADD COLUMN IF NOT EXISTS campaign_id UUID REFERENCES public.campaigns(id) ON DELETE SET NULL;

-- 3. Permisos (backend usa service_role; ver lección job_queue_rls_permissions)
GRANT ALL ON public.campaigns TO service_role;
GRANT ALL ON public.campaigns TO authenticated;

ALTER TABLE public.campaigns ENABLE ROW LEVEL SECURITY;

DO $$
BEGIN
    IF NOT EXISTS (
        SELECT 1 FROM pg_policies
        WHERE schemaname = 'public' AND tablename = 'campaigns'
          AND policyname = 'service_role_full_access'
    ) THEN
        CREATE POLICY service_role_full_access ON public.campaigns
            TO service_role USING (true) WITH CHECK (true);
    END IF;
END $$;

-- 4. RPC: bloqueo atómico de fondos de campaña
-- Debita al creador y deja el pool retenido en campaigns.locked_pool.
CREATE OR REPLACE FUNCTION public.atomic_lock_campaign_funds(
    p_creator_id UUID,
    p_amount INTEGER,
    p_campaign_id UUID
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
AS $$
DECLARE
    v_credits INTEGER;
BEGIN
    -- Bloquear fila del creador (anti doble gasto concurrente)
    SELECT credits INTO v_credits
    FROM public.users
    WHERE id = p_creator_id
    FOR UPDATE;

    IF v_credits IS NULL THEN
        RETURN jsonb_build_object('success', false, 'message', 'Usuario no encontrado');
    END IF;

    IF v_credits < p_amount THEN
        RETURN jsonb_build_object('success', false, 'message', 'Saldo insuficiente para bloquear el prize pool');
    END IF;

    -- Debitar y bloquear pool
    UPDATE public.users SET credits = credits - p_amount WHERE id = p_creator_id;

    UPDATE public.campaigns
    SET locked_pool = p_amount,
        status = 'active',
        updated_at = now()
    WHERE id = p_campaign_id AND creator_id = p_creator_id;

    IF NOT FOUND THEN
        -- Revertir débito si la campaña no existe o no pertenece al creador
        UPDATE public.users SET credits = credits + p_amount WHERE id = p_creator_id;
        RETURN jsonb_build_object('success', false, 'message', 'Campaña no encontrada o sin ownership');
    END IF;

    INSERT INTO public.transactions (user_id, type, amount, description)
    VALUES (p_creator_id, 'campaign_lock', p_amount, 'Bloqueo de prize pool de campaña');

    RETURN jsonb_build_object('success', true, 'locked_amount', p_amount);
END;
$$;

GRANT EXECUTE ON FUNCTION public.atomic_lock_campaign_funds(UUID, INTEGER, UUID) TO service_role;
GRANT EXECUTE ON FUNCTION public.atomic_lock_campaign_funds(UUID, INTEGER, UUID) TO authenticated;

-- 5. RPC: liquidación atómica de campaña
-- Distribuye recompensas proporcionales y reembolsa el remanente al creador.
CREATE OR REPLACE FUNCTION public.atomic_settle_campaign(
    p_campaign_id UUID,
    p_distributions JSONB,          -- [{user_id, amount}]
    p_creator_id UUID,
    p_refund INTEGER
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
AS $$
DECLARE
    v_dist RECORD;
BEGIN
    -- Validar campaña del creador
    PERFORM 1 FROM public.campaigns
    WHERE id = p_campaign_id AND creator_id = p_creator_id
    FOR UPDATE;

    IF NOT FOUND THEN
        RETURN jsonb_build_object('success', false, 'message', 'Campaña no encontrada o sin ownership');
    END IF;

    -- Distribuir recompensas a contribuidores
    FOR v_dist IN
        SELECT (d->>'user_id')::UUID AS user_id, (d->>'amount')::INTEGER AS amount
        FROM jsonb_array_elements(p_distributions) AS d
    LOOP
        UPDATE public.users
        SET credits = COALESCE(credits, 0) + v_dist.amount
        WHERE id = v_dist.user_id;

        INSERT INTO public.transactions (user_id, type, amount, description)
        VALUES (v_dist.user_id, 'campaign_payout', v_dist.amount, 'Recompensa de campaña RAGAS');
    END LOOP;

    -- Reembolso del remanente no distribuido al creador
    IF p_refund > 0 THEN
        UPDATE public.users
        SET credits = COALESCE(credits, 0) + p_refund
        WHERE id = p_creator_id;

        INSERT INTO public.transactions (user_id, type, amount, description)
        VALUES (p_creator_id, 'campaign_refund', p_refund, 'Reembolso de prize pool no utilizado');
    END IF;

    -- Cerrar campaña
    UPDATE public.campaigns
    SET locked_pool = 0,
        status = 'ended',
        updated_at = now()
    WHERE id = p_campaign_id;

    RETURN jsonb_build_object('success', true, 'campaign_id', p_campaign_id);
END;
$$;

GRANT EXECUTE ON FUNCTION public.atomic_settle_campaign(UUID, JSONB, UUID, INTEGER) TO service_role;
GRANT EXECUTE ON FUNCTION public.atomic_settle_campaign(UUID, JSONB, UUID, INTEGER) TO authenticated;
