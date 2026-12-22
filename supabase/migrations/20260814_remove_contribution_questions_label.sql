-- Migration: Remove label column from public.contribution_questions
-- Reason: Expert question tags/categories are consolidated under rag_nodes.tags from Step 01 (Setup).

ALTER TABLE public.contribution_questions DROP COLUMN IF EXISTS label;
