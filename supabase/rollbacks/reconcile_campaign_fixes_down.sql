-- =====================================================================
-- DOWN Migration (Rollback Completo) (E6, B11, D6)
-- Restaura el estado DDL original pre-migración.
-- =====================================================================

DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM pg_publication WHERE pubname = 'supabase_realtime') THEN
        IF EXISTS (
            SELECT 1 FROM pg_publication_tables 
            WHERE pubname = 'supabase_realtime' AND schemaname = 'public' AND tablename = 'notifications'
        ) THEN
            ALTER PUBLICATION supabase_realtime DROP TABLE public.notifications;
        END IF;
    END IF;
END $$;

DROP TABLE IF EXISTS public.notifications CASCADE;

ALTER TABLE public.campaigns DROP CONSTRAINT IF EXISTS campaigns_status_check;
ALTER TABLE public.campaigns ADD CONSTRAINT campaigns_status_check 
    CHECK (status IN ('inactive', 'active', 'scheduled', 'settling', 'ended'));

-- Restauración DDL original sin SET search_path = public ni validaciones extendidas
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
    SELECT credits INTO v_credits FROM public.users WHERE id = p_creator_id FOR UPDATE;
    IF v_credits IS NULL THEN RETURN jsonb_build_object('success', false, 'message', 'Usuario no encontrado'); END IF;
    IF v_credits < p_amount THEN RETURN jsonb_build_object('success', false, 'message', 'Saldo insuficiente para bloquear el prize pool'); END IF;
    UPDATE public.users SET credits = credits - p_amount WHERE id = p_creator_id;
    UPDATE public.campaigns SET locked_pool = p_amount, status = 'active', updated_at = now() WHERE id = p_campaign_id AND creator_id = p_creator_id;
    IF NOT FOUND THEN UPDATE public.users SET credits = credits + p_amount WHERE id = p_creator_id; RETURN jsonb_build_object('success', false, 'message', 'Campaña no encontrada o sin ownership'); END IF;
    INSERT INTO public.transactions (user_id, type, amount, description) VALUES (p_creator_id, 'campaign_lock', p_amount, 'Bloqueo de prize pool de campaña');
    RETURN jsonb_build_object('success', true, 'locked_amount', p_amount);
END;
$$;

CREATE OR REPLACE FUNCTION public.atomic_settle_campaign(
    p_campaign_id UUID,
    p_distributions JSONB,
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
    PERFORM 1 FROM public.campaigns WHERE id = p_campaign_id AND creator_id = p_creator_id FOR UPDATE;
    IF NOT FOUND THEN RETURN jsonb_build_object('success', false, 'message', 'Campaña no encontrada o sin ownership'); END IF;
    FOR v_dist IN SELECT (d->>'user_id')::UUID AS user_id, (d->>'amount')::INTEGER AS amount FROM jsonb_array_elements(p_distributions) AS d LOOP
        UPDATE public.users SET credits = COALESCE(credits, 0) + v_dist.amount WHERE id = v_dist.user_id;
        INSERT INTO public.transactions (user_id, type, amount, description) VALUES (v_dist.user_id, 'campaign_payout', v_dist.amount, 'Recompensa de campaña RAGAS');
    END LOOP;
    IF p_refund > 0 THEN
        UPDATE public.users SET credits = COALESCE(credits, 0) + p_refund WHERE id = p_creator_id;
        INSERT INTO public.transactions (user_id, type, amount, description) VALUES (p_creator_id, 'campaign_refund', p_refund, 'Reembolso de prize pool no utilizado');
    END IF;
    UPDATE public.campaigns SET locked_pool = 0, status = 'ended', updated_at = now() WHERE id = p_campaign_id;
    RETURN jsonb_build_object('success', true, 'campaign_id', p_campaign_id);
END;
$$;
