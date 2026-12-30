-- Migration: Add reward_pool_cents for numeric competition prize sorting
-- and create RPC functions for dashboard section rankings.

-- 1. Add column
ALTER TABLE public.rag_nodes ADD COLUMN IF NOT EXISTS reward_pool_cents INTEGER DEFAULT 0;

-- 2. Parse existing TEXT prize values to cents
UPDATE public.rag_nodes
SET reward_pool_cents = CASE
    -- Handle "$50k" → 5000000
    WHEN competition_prize ~ '^\$[\d,.]+[kK]' THEN
        CAST(REPLACE(REPLACE(REPLACE(REPLACE(competition_prize, '$', ''), 'k', ''), 'K', ''), ',', '') AS NUMERIC) * 100000
    -- Handle "$5M" → 500000000
    WHEN competition_prize ~ '^\$[\d,.]+[mM]' THEN
        CAST(REPLACE(REPLACE(REPLACE(REPLACE(competition_prize, '$', ''), 'm', ''), 'M', ''), ',', '') AS NUMERIC) * 100000000
    -- Handle "$1500" → 150000
    WHEN competition_prize ~ '^\$[\d,.]+' THEN
        CAST(REPLACE(REPLACE(competition_prize, '$', ''), ',', '') AS NUMERIC) * 100
    ELSE 0
END
WHERE competition_prize IS NOT NULL AND is_competition = true;

-- 3. Index for efficient sorting
CREATE INDEX IF NOT EXISTS idx_rag_nodes_reward_pool ON public.rag_nodes(reward_pool_cents DESC);

-- 4. RPC: Top competitions by reward pool (descending)
CREATE OR REPLACE FUNCTION public.get_top_competitions(p_limit INTEGER DEFAULT 4)
RETURNS SETOF public.rag_nodes AS $$
  SELECT *
  FROM public.rag_nodes
  WHERE is_competition = true
    AND is_public = true
    AND visibility = 'public'
  ORDER BY reward_pool_cents DESC, stars DESC
  LIMIT p_limit;
$$ LANGUAGE sql STABLE SECURITY DEFINER;

-- 5. RPC: Top trending nodes by stars (descending), excluding competitions
CREATE OR REPLACE FUNCTION public.get_top_trending(p_limit INTEGER DEFAULT 4)
RETURNS SETOF public.rag_nodes AS $$
  SELECT *
  FROM public.rag_nodes
  WHERE is_competition = false
    AND is_public = true
    AND visibility = 'public'
  ORDER BY stars DESC, forks DESC
  LIMIT p_limit;
$$ LANGUAGE sql STABLE SECURITY DEFINER;
