-- Migration rollback script: Re-adds the label column to contribution_questions
ALTER TABLE public.contribution_questions ADD COLUMN IF NOT EXISTS label TEXT;
