-- 1. Extensión del CHECK constraint en public.campaigns (B2)
-- Incluye 'evaluating' (estado de evaluación asíncrona — máquina de estados
-- active -> evaluating -> ended, FASE 3 del plan v9.0)
ALTER TABLE public.campaigns DROP CONSTRAINT IF EXISTS campaigns_status_check;
ALTER TABLE public.campaigns ADD CONSTRAINT campaigns_status_check 
    CHECK (status IN ('inactive', 'active', 'scheduled', 'evaluating', 'settling', 'ended'));

-- 2. DDL de la tabla notifications + RLS + Realtime (B3, D2, D3)
CREATE TABLE IF NOT EXISTS public.notifications (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id UUID NOT NULL REFERENCES public.users(id) ON DELETE CASCADE,
    title TEXT NOT NULL,
    message TEXT,
    type TEXT NOT NULL DEFAULT 'info',
    read BOOLEAN NOT NULL DEFAULT false,
    created_at TIMESTAMPTZ DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_notifications_user ON public.notifications(user_id);
CREATE INDEX IF NOT EXISTS idx_notifications_unread ON public.notifications(user_id) WHERE read = false;

GRANT ALL ON public.notifications TO service_role;
GRANT SELECT, UPDATE ON public.notifications TO authenticated;

ALTER TABLE public.notifications ENABLE ROW LEVEL SECURITY;

DO $$
BEGIN
    IF NOT EXISTS (
        SELECT 1 FROM pg_policies 
        WHERE schemaname = 'public' AND tablename = 'notifications' AND policyname = 'users_see_own_notifications'
    ) THEN
        CREATE POLICY users_see_own_notifications ON public.notifications
            FOR SELECT TO authenticated USING (auth.uid() = user_id);
    END IF;

    IF NOT EXISTS (
        SELECT 1 FROM pg_policies 
        WHERE schemaname = 'public' AND tablename = 'notifications' AND policyname = 'service_role_manage_notifications'
    ) THEN
        CREATE POLICY service_role_manage_notifications ON public.notifications
            FOR ALL TO service_role USING (true) WITH CHECK (true);
    END IF;
END $$;

DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM pg_publication WHERE pubname = 'supabase_realtime') THEN
        IF NOT EXISTS (
            SELECT 1 FROM pg_publication_tables 
            WHERE pubname = 'supabase_realtime' AND schemaname = 'public' AND tablename = 'notifications'
        ) THEN
            ALTER PUBLICATION supabase_realtime ADD TABLE public.notifications;
        END IF;
    END IF;
END $$;

-- 3. Hardening de RPC atomic_lock_campaign_funds (D1, S1)
CREATE OR REPLACE FUNCTION public.atomic_lock_campaign_funds(
    p_creator_id UUID,
    p_amount INTEGER,
    p_campaign_id UUID
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
    v_credits INTEGER;
BEGIN
    IF p_amount <= 0 THEN
        RETURN jsonb_build_object('success', false, 'message', 'El monto debe ser mayor a cero');
    END IF;

    SELECT credits INTO v_credits FROM public.users WHERE id = p_creator_id FOR UPDATE;

    IF v_credits IS NULL THEN
        RETURN jsonb_build_object('success', false, 'message', 'Usuario no encontrado');
    END IF;

    IF v_credits < p_amount THEN
        RETURN jsonb_build_object('success', false, 'message', 'Saldo insuficiente para bloquear el prize pool');
    END IF;

    UPDATE public.users SET credits = credits - p_amount WHERE id = p_creator_id;
    UPDATE public.campaigns SET locked_pool = p_amount, status = 'active', updated_at = now()
    WHERE id = p_campaign_id AND creator_id = p_creator_id;

    IF NOT FOUND THEN
        UPDATE public.users SET credits = credits + p_amount WHERE id = p_creator_id;
        RETURN jsonb_build_object('success', false, 'message', 'Campaña no encontrada o sin ownership');
    END IF;

    INSERT INTO public.transactions (user_id, type, amount, description)
    VALUES (p_creator_id, 'campaign_lock', p_amount, 'Bloqueo de prize pool de campaña');

    RETURN jsonb_build_object('success', true, 'locked_amount', p_amount);
END;
$$;

GRANT EXECUTE ON FUNCTION public.atomic_lock_campaign_funds(UUID, INTEGER, UUID) TO service_role, authenticated;

-- 4. Hardening y Validación de atomic_settle_campaign (S1, S2, M6)
CREATE OR REPLACE FUNCTION public.atomic_settle_campaign(
    p_campaign_id UUID,
    p_distributions JSONB,
    p_creator_id UUID,
    p_refund INTEGER
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
    v_dist RECORD;
BEGIN
    PERFORM 1 FROM public.campaigns
    WHERE id = p_campaign_id AND creator_id = p_creator_id AND status IN ('active', 'evaluating', 'settling')
    FOR UPDATE;

    IF NOT FOUND THEN
        RETURN jsonb_build_object('success', false, 'message', 'Campaña no encontrada, sin ownership o ya finalizada');
    END IF;

    FOR v_dist IN
        SELECT (d->>'user_id')::UUID AS user_id, (d->>'amount')::INTEGER AS amount
        FROM jsonb_array_elements(p_distributions) AS d
    LOOP
        IF v_dist.user_id IS NULL THEN
            RAISE EXCEPTION 'user_id nulo en distribuciones de campaña';
        END IF;
        IF v_dist.amount <= 0 THEN
            RAISE EXCEPTION 'Monto de recompensa inválido (%) para el usuario %', v_dist.amount, v_dist.user_id;
        END IF;

        UPDATE public.users SET credits = COALESCE(credits, 0) + v_dist.amount WHERE id = v_dist.user_id;
        INSERT INTO public.transactions (user_id, type, amount, description)
        VALUES (v_dist.user_id, 'campaign_payout', v_dist.amount, 'Recompensa de campaña RAGAS');
    END LOOP;

    IF p_refund > 0 THEN
        UPDATE public.users SET credits = COALESCE(credits, 0) + p_refund WHERE id = p_creator_id;
        INSERT INTO public.transactions (user_id, type, amount, description)
        VALUES (p_creator_id, 'campaign_refund', p_refund, 'Reembolso de prize pool no utilizado');
    END IF;

    UPDATE public.campaigns SET locked_pool = 0, status = 'ended', updated_at = now() WHERE id = p_campaign_id;
    RETURN jsonb_build_object('success', true, 'campaign_id', p_campaign_id);
END;
$$;

GRANT EXECUTE ON FUNCTION public.atomic_settle_campaign(UUID, JSONB, UUID, INTEGER) TO service_role, authenticated;
