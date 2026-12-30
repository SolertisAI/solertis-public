-- Añadir estado 'evaluating' al constraint
ALTER TABLE public.campaigns DROP CONSTRAINT IF EXISTS campaigns_status_check;
ALTER TABLE public.campaigns ADD CONSTRAINT campaigns_status_check
  CHECK (status IN ('inactive', 'active', 'scheduled', 'evaluating', 'settling', 'ended'));

-- ID del resultado de evaluación final (para trazabilidad y distribución)
ALTER TABLE public.campaigns
  ADD COLUMN IF NOT EXISTS final_evaluation_id UUID REFERENCES public.rag_evaluation_results(id) ON DELETE SET NULL;
