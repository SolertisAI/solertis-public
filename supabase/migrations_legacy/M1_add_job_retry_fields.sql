-- Migración M1 (REFACTORING_PLAN.md)
-- Agrega columnas de reintentos a job_queue para soporte de backoff exponencial (D8).
-- Estas columnas son opcionales: el código funciona sin ellas (falla silenciosa en UPDATE).

-- retry_count: número de reintentos ejecutados hasta ahora
ALTER TABLE job_queue
    ADD COLUMN IF NOT EXISTS retry_count INTEGER NOT NULL DEFAULT 0;

-- next_retry_at: timestamp hasta el que el job NO debe ser claimado (backoff)
ALTER TABLE job_queue
    ADD COLUMN IF NOT EXISTS next_retry_at TIMESTAMPTZ NULL;

-- Actualizar la RPC claim_job_atomic para respetar next_retry_at si existe.
-- Si la RPC no existe aún, la migración del fallback (claimNextJobFallback) la
-- añade con OR next_retry_at.is.null,next_retry_at.lt.now en el filtro.

-- Índice parcial para acelerar la búsqueda de jobs listos para reclamar
CREATE INDEX IF NOT EXISTS idx_job_queue_retry_ready
    ON job_queue (created_at ASC)
    WHERE status = 'created'
      AND (next_retry_at IS NULL OR next_retry_at <= NOW());

COMMENT ON COLUMN job_queue.retry_count IS 'Número de reintentos ejecutados. Máximo configurable en JobQueueService.MAX_RETRIES.';
COMMENT ON COLUMN job_queue.next_retry_at IS 'Timestamp antes del cual este job no debe ser reclamado (backoff exponencial).';
