-- =============================================================================
-- Migration: add_claim_job_atomic_rpc
--
-- Crea la RPC `public.claim_job_atomic` que `JobQueueService.claimNextJob()`
-- (backend/services/JobQueueService.js L74-78) invoca vía `supabase.rpc`.
--
-- IMPORTANTE: esta RPC NO existía versionada en ninguna migración. Se había
-- creado "a mano" en la base de datos real, por lo que una BD recreada desde
-- cero no la tendría y el JobQueue caía al fallback no-atómico
-- `claimNextJobFallback` (L96-131), que hace SELECT + UPDATE en dos pasos SIN
-- `FOR UPDATE SKIP LOCKED` → riesgo de doble claim entre workers concurrentes
-- (mitigado parcialmente por la idempotencia de mcp-payout, pero NO para otros
-- jobs como ingest-file).
--
-- Esta RPC implementa el patrón SKIP LOCKED real (UPDATE ... RETURNING sobre
-- un subquery con FOR UPDATE SKIP LOCKED) y respeta `next_retry_at` (backoff
-- exponencial de la migración M1). La firma y los nombres de parámetros
-- (p_instance_id, p_lock_until, p_now) coinciden EXACTAMENTE con lo que espera
-- `claimNextJob()`. El RETURNING * entrega la fila completa del job claimado,
-- que `claimNextJob()` retorna como `data || null` (si no hay job disponible,
-- la UPDATE no afecta filas y la RPC retorna cero filas → `data` es null).
--
-- SECURITY DEFINER: la RPC se ejecuta con los privilegios del owner (postgres)
-- porque el backend usa la clave service_role que NO tiene permisos de DML
-- sobre job_queue bajo RLS (ver lección job_queue_rls_permissions).
-- =============================================================================

CREATE OR REPLACE FUNCTION public.claim_job_atomic(
    p_instance_id TEXT,
    p_lock_until TIMESTAMPTZ,
    p_now TIMESTAMPTZ
)
RETURNS SETOF public.job_queue
LANGUAGE plpgsql
SECURITY DEFINER
AS $$
BEGIN
    RETURN QUERY
    UPDATE public.job_queue
    SET status       = 'processing',
        locked_by    = p_instance_id,
        locked_until = p_lock_until,
        started_at   = p_now
    WHERE id = (
        SELECT id
        FROM public.job_queue
        WHERE status = 'created'
          AND (locked_until IS NULL OR locked_until < p_now)
          AND (next_retry_at IS NULL OR next_retry_at <= p_now)
        ORDER BY created_at ASC
        LIMIT 1
        FOR UPDATE SKIP LOCKED
    )
    RETURNING *;
END;
$$;

-- El backend ejecuta la RPC con la clave service_role (lib/supabase.js).
GRANT EXECUTE ON FUNCTION public.claim_job_atomic(TEXT, TIMESTAMPTZ, TIMESTAMPTZ) TO service_role;

-- ─── Nota operacional ─────────────────────────────────────────────────────────
-- Sin esta RPC (p. ej. en una BD recreada desde cero), `claimNextJob()` detecta
-- el error `function "claim_job_atomic" does not exist` y usa el fallback
-- `claimNextJobFallback`, que NO es atómico: dos workers pueden seleccionar el
-- mismo job y reclamarlo en el UPDATE condicional. Esta migración versiona la
-- RPC para que el claim sea atómico (SKIP LOCKED) y respete el backoff.
-- Aplicar también el `GRANT` en entornos donde la función ya existía creada a
-- mano (CREATE OR REPLACE conserva los grants previos solo si el rol coincide).
