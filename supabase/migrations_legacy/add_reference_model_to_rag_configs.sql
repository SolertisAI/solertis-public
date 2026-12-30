-- Modelo de referencia en rag_configs (fuente de verdad)
ALTER TABLE public.rag_configs
  ADD COLUMN IF NOT EXISTS reference_model_id UUID REFERENCES public.rag_evaluation_models(id) ON DELETE SET NULL;

-- Trazabilidad del modelo evaluador en contributions
ALTER TABLE public.contributions
  ADD COLUMN IF NOT EXISTS evaluation_model_id UUID REFERENCES public.rag_evaluation_models(id) ON DELETE SET NULL;

-- Denormalización de reference_model_id en campaigns (Problema #2 — Opción A)
-- Se copia desde rag_configs al crear la campaña para preservar el modelo fijado en el momento
-- de creación aunque el creador lo cambie después.
ALTER TABLE public.campaigns
  ADD COLUMN IF NOT EXISTS reference_model_id UUID REFERENCES public.rag_evaluation_models(id) ON DELETE SET NULL;
