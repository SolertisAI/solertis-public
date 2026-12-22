-- Migration: Fix trending/competition ranking + reward_pool_cents
-- Combined: adds missing column, normalizes NULLs, fixes RPC ordering.
--
-- Run this in Supabase SQL Editor:
--   https://supabase.com/dashboard/project/YOUR_SUPABASE_PROJECT_REF/sql/new
--
-- Problems fixed:
--   1. reward_pool_cents column never created → ORDER BY had no effect
--   2. is_competition = NULL in some rows → excluded from both sections
--   3. RPCs used = true / = false instead of IS TRUE / IS NOT TRUE
--   4. Frontend used parseFloat("$500") → NaN on prize strings

-- 1. Add reward_pool_cents column (safe if already exists)
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_name = 'rag_nodes' AND column_name = 'reward_pool_cents'
  ) THEN
    ALTER TABLE public.rag_nodes ADD COLUMN reward_pool_cents INTEGER DEFAULT 0;
  END IF;
END $$;

-- 2. Set default for is_competition
ALTER TABLE public.rag_nodes ALTER COLUMN is_competition SET DEFAULT false;

-- 3. Backfill NULL is_competition
UPDATE public.rag_nodes SET is_competition = false WHERE is_competition IS NULL;

-- 4. Parse competition_prize (TEXT) into reward_pool_cents (INTEGER)
UPDATE public.rag_nodes
SET reward_pool_cents = CASE
    WHEN competition_prize ~ '^\$[\d,.]+[kK]' THEN
        CAST(REGEXP_REPLACE(REPLACE(competition_prize, '$', ''), '[kK]', '') AS NUMERIC) * 100000
    WHEN competition_prize ~ '^\$[\d,.]+[mM]' THEN
        CAST(REGEXP_REPLACE(REPLACE(competition_prize, '$', ''), '[mM]', '') AS NUMERIC) * 100000000
    WHEN competition_prize ~ '^\$[\d,.]+' THEN
        CAST(REPLACE(REPLACE(competition_prize, '$', ''), ',', '') AS NUMERIC) * 100
    ELSE COALESCE(reward_pool_cents, 0)
END
WHERE competition_prize IS NOT NULL AND is_competition = true;

-- 5. Index for efficient sorting
CREATE INDEX IF NOT EXISTS idx_rag_nodes_reward_pool ON public.rag_nodes(reward_pool_cents DESC);

-- 6. Replace RPCs with NULL-safe ordering
DROP FUNCTION IF EXISTS public.get_top_competitions(integer);
CREATE OR REPLACE FUNCTION public.get_top_competitions(p_limit INTEGER DEFAULT 4)
RETURNS SETOF public.rag_nodes AS $$
  SELECT * FROM public.rag_nodes
  WHERE is_competition IS TRUE
    AND is_public = true
    AND visibility = 'public'
  ORDER BY reward_pool_cents DESC, stars DESC
  LIMIT p_limit;
$$ LANGUAGE sql STABLE SECURITY DEFINER;

DROP FUNCTION IF EXISTS public.get_top_trending(integer);
CREATE OR REPLACE FUNCTION public.get_top_trending(p_limit INTEGER DEFAULT 4)
RETURNS SETOF public.rag_nodes AS $$
  SELECT * FROM public.rag_nodes
  WHERE is_competition IS NOT TRUE
    AND is_public = true
    AND visibility = 'public'
  ORDER BY stars DESC, forks DESC
  LIMIT p_limit;
$$ LANGUAGE sql STABLE SECURITY DEFINER;
