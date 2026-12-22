-- Migration: Add rag_notebooks and fork_likes tables
-- Date: 2026-07-04

-- ==============================================================
-- 1. RAG Notebooks table (read-only viewer, download, no execution)
-- ==============================================================
CREATE TABLE IF NOT EXISTS public.rag_notebooks (
    id          UUID DEFAULT gen_random_uuid() PRIMARY KEY,
    rag_id      UUID NOT NULL REFERENCES public.rag_nodes(id) ON DELETE CASCADE,
    uploader_id UUID NOT NULL REFERENCES public.users(id) ON DELETE CASCADE,
    name        TEXT NOT NULL,
    kernel_name TEXT NOT NULL DEFAULT 'python3',
    cell_count  INTEGER NOT NULL DEFAULT 0,
    last_run_at TIMESTAMPTZ,
    file_path   TEXT NOT NULL,      -- Path in Supabase Storage bucket 'notebooks'
    file_size   BIGINT DEFAULT 0,   -- bytes
    created_at  TIMESTAMPTZ DEFAULT NOW()
);

-- Index for fast lookup by rag
CREATE INDEX IF NOT EXISTS idx_rag_notebooks_rag_id ON public.rag_notebooks(rag_id);

-- RLS + Grants
ALTER TABLE public.rag_notebooks DISABLE ROW LEVEL SECURITY;
GRANT ALL ON public.rag_notebooks TO postgres, service_role, anon, authenticated;


-- ==============================================================
-- 2. Fork Likes table (like/unlike a fork RAG node)
-- ==============================================================
CREATE TABLE IF NOT EXISTS public.fork_likes (
    id         UUID DEFAULT gen_random_uuid() PRIMARY KEY,
    fork_id    UUID NOT NULL REFERENCES public.rag_nodes(id) ON DELETE CASCADE,
    user_id    UUID NOT NULL REFERENCES public.users(id)    ON DELETE CASCADE,
    created_at TIMESTAMPTZ DEFAULT NOW(),
    UNIQUE (fork_id, user_id)      -- Each user can like a fork only once
);

-- Index for fast aggregate count
CREATE INDEX IF NOT EXISTS idx_fork_likes_fork_id ON public.fork_likes(fork_id);

-- RLS + Grants
ALTER TABLE public.fork_likes DISABLE ROW LEVEL SECURITY;
GRANT ALL ON public.fork_likes TO postgres, service_role, anon, authenticated;
