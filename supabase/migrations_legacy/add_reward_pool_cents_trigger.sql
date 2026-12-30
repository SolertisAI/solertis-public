-- Migration: Add trigger to auto-compute reward_pool_cents on INSERT/UPDATE
--
-- Whenever competition_prize is set or changed on a competition node,
-- reward_pool_cents is automatically computed from the TEXT prize value.
--
-- Run in Supabase SQL Editor:
--   https://supabase.com/dashboard/project/YOUR_SUPABASE_PROJECT_REF/sql/new

CREATE OR REPLACE FUNCTION public.compute_reward_pool_cents()
RETURNS TRIGGER AS $$
BEGIN
    IF NEW.is_competition = true AND NEW.competition_prize IS NOT NULL THEN
        NEW.reward_pool_cents := CASE
            WHEN NEW.competition_prize ~ '^\$[\d,.]+[kK]' THEN
                CAST(REGEXP_REPLACE(REPLACE(NEW.competition_prize, '$', ''), '[kK]', '') AS NUMERIC) * 100000
            WHEN NEW.competition_prize ~ '^\$[\d,.]+[mM]' THEN
                CAST(REGEXP_REPLACE(REPLACE(NEW.competition_prize, '$', ''), '[mM]', '') AS NUMERIC) * 100000000
            WHEN NEW.competition_prize ~ '^\$[\d,.]+' THEN
                CAST(REPLACE(REPLACE(NEW.competition_prize, '$', ''), ',', '') AS NUMERIC) * 100
            ELSE 0
        END;
    ELSE
        NEW.reward_pool_cents := 0;
    END IF;
    RETURN NEW;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS trg_compute_reward_pool_cents ON public.rag_nodes;
CREATE TRIGGER trg_compute_reward_pool_cents
    BEFORE INSERT OR UPDATE OF competition_prize, is_competition
    ON public.rag_nodes
    FOR EACH ROW
    EXECUTE FUNCTION public.compute_reward_pool_cents();
