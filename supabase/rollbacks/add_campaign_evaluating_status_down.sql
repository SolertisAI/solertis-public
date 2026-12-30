ALTER TABLE public.campaigns DROP COLUMN IF EXISTS final_evaluation_id;
ALTER TABLE public.campaigns DROP CONSTRAINT IF EXISTS campaigns_status_check;
ALTER TABLE public.campaigns ADD CONSTRAINT campaigns_status_check
  CHECK (status IN ('inactive', 'active', 'scheduled', 'settling', 'ended'));
