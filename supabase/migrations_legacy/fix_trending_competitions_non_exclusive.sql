-- Migration: Fix competition/trending logic
--
-- Changes:
--   1. Competitions: solo nodos con premio activo (competition_prize NOT NULL)
--   2. Trending: incluye TODOS los nodos públicos (sin excluir competitions)
--      Un nodo puede aparecer en ambas secciones simultáneamente.
--
-- Run in Supabase SQL Editor:
--   https://supabase.com/dashboard/project/YOUR_SUPABASE_PROJECT_REF/sql/new

-- 1. Competitions: only nodes with an actual prize
DROP FUNCTION IF EXISTS public.get_top_competitions(integer);
CREATE OR REPLACE FUNCTION public.get_top_competitions(p_limit INTEGER DEFAULT 4)
RETURNS SETOF public.rag_nodes AS $$
  SELECT * FROM public.rag_nodes
  WHERE is_competition IS TRUE
    AND competition_prize IS NOT NULL
    AND is_public = true
    AND visibility = 'public'
  ORDER BY reward_pool_cents DESC, stars DESC
  LIMIT p_limit;
$$ LANGUAGE sql STABLE SECURITY DEFINER;

-- 2. Trending: all public nodes (competitions can also trend)
DROP FUNCTION IF EXISTS public.get_top_trending(integer);
CREATE OR REPLACE FUNCTION public.get_top_trending(p_limit INTEGER DEFAULT 4)
RETURNS SETOF public.rag_nodes AS $$
  SELECT * FROM public.rag_nodes
  WHERE is_public = true
    AND visibility = 'public'
  ORDER BY stars DESC, forks DESC
  LIMIT p_limit;
$$ LANGUAGE sql STABLE SECURITY DEFINER;
