ALTER TABLE public.campaigns DROP COLUMN IF EXISTS reference_model_id;
ALTER TABLE public.contributions DROP COLUMN IF EXISTS evaluation_model_id;
ALTER TABLE public.rag_configs DROP COLUMN IF EXISTS reference_model_id;
