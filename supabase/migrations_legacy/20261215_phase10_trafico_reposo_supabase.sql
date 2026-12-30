-- ============================================================================
-- Fase 0 — Reducción de tráfico en reposo a Supabase (plan-reduccion-trafico-reposo-supabase)
-- Idempotente. Aplica:
--   1. `campaigns.reeval_retry_count` (rompe el bucle infinito de la Rama 2 de reconciliación).
--   2. RPC `get_reconcilable_campaigns()` (1 llamada en vez de 3 SELECTs).
--   3. RPC `get_queue_health_counts()` (1 llamada en vez de 6 HEAD counts).
-- ============================================================================

-- ---------------------------------------------------------------------------
-- 1. Contador de reintentos de re-evaluación (CU04 — Rama 2)
-- ---------------------------------------------------------------------------
ALTER TABLE public.campaigns
    ADD COLUMN IF NOT EXISTS reeval_retry_count INTEGER NOT NULL DEFAULT 0;

-- ---------------------------------------------------------------------------
-- 2. RPC get_reconcilable_campaigns()
--    Devuelve las campañas reconciliables en UNA llamada. El filtrado de fechas
--    en rangos disjuntos (Rama 1/2/3) se realiza en JS para no depender de `.or()`.
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.get_reconcilable_campaigns()
RETURNS SETOF public.campaigns
LANGUAGE sql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
    SELECT c.*
    FROM public.campaigns c
    WHERE (c.status IN ('active', 'scheduled') AND c.end_date <= NOW())
       OR (c.status = 'evaluating' AND c.updated_at <= NOW() - interval '15 minutes');
$$;

-- ---------------------------------------------------------------------------
-- 3. RPC get_queue_health_counts()
--    Consolida los 6 conteos de colas (job_queue / rag_sync_outbox /
--    financial_events_outbox × pending/dead_letter) en 1 sola llamada.
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.get_queue_health_counts()
RETURNS TABLE (
    job_queue_pending bigint,
    job_queue_dead_letter bigint,
    rag_sync_outbox_pending bigint,
    rag_sync_outbox_dead_letter bigint,
    financial_events_outbox_pending bigint,
    financial_events_outbox_dead_letter bigint
)
LANGUAGE sql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
    SELECT
        (SELECT count(*) FROM public.job_queue WHERE status IN ('created', 'pending')),
        (SELECT count(*) FROM public.job_queue WHERE status IN ('failed', 'dead_letter')),
        (SELECT count(*) FROM public.rag_sync_outbox WHERE status = 'pending'),
        (SELECT count(*) FROM public.rag_sync_outbox WHERE status = 'dead_letter'),
        (SELECT count(*) FROM public.financial_events_outbox WHERE status = 'pending'),
        (SELECT count(*) FROM public.financial_events_outbox WHERE status = 'dead_letter');
$$;

-- ---------------------------------------------------------------------------
-- 4. Privilegios EXECUTE (exclusivamente service_role)
-- ---------------------------------------------------------------------------
REVOKE EXECUTE ON FUNCTION public.get_reconcilable_campaigns() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.get_reconcilable_campaigns() TO service_role;

REVOKE EXECUTE ON FUNCTION public.get_queue_health_counts() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.get_queue_health_counts() TO service_role;
