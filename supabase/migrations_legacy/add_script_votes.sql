-- Migration: Add script_votes table for per-user script/notebook voting
-- Date: 2026-07-04
--
-- Each user can cast at most one vote per script (or notebook, since
-- both are stored in the `rag_scripts` table).

CREATE TABLE IF NOT EXISTS public.script_votes (
    id         UUID DEFAULT gen_random_uuid() PRIMARY KEY,
    script_id  TEXT NOT NULL,
    user_id    UUID NOT NULL REFERENCES public.users(id)       ON DELETE CASCADE,
    created_at TIMESTAMPTZ DEFAULT NOW(),
    UNIQUE (script_id, user_id)
);

CREATE INDEX IF NOT EXISTS idx_script_votes_script_id ON public.script_votes(script_id);
CREATE INDEX IF NOT EXISTS idx_script_votes_user_id   ON public.script_votes(user_id);

ALTER TABLE public.script_votes DISABLE ROW LEVEL SECURITY;
GRANT ALL ON public.script_votes TO postgres, service_role, anon, authenticated;

-- Atomic increment/decrement functions (return new vote count, avoid race conditions)
CREATE OR REPLACE FUNCTION public.increment_script_votes(p_script_id TEXT)
RETURNS integer AS $$
DECLARE
  new_votes integer;
BEGIN
  UPDATE public.rag_scripts
  SET votes = COALESCE(votes, 0) + 1
  WHERE id = p_script_id
  RETURNING votes INTO new_votes;
  RETURN new_votes;
END;
$$ LANGUAGE plpgsql SECURITY DEFINER;

CREATE OR REPLACE FUNCTION public.decrement_script_votes(p_script_id TEXT)
RETURNS integer AS $$
DECLARE
  new_votes integer;
BEGIN
  UPDATE public.rag_scripts
  SET votes = GREATEST(COALESCE(votes, 0) - 1, 0)
  WHERE id = p_script_id
  RETURNING votes INTO new_votes;
  RETURN new_votes;
END;
$$ LANGUAGE plpgsql SECURITY DEFINER;
