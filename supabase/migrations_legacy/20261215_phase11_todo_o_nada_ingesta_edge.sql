-- ============================================================================
-- Fase 2 — Esquema Atómico "Todo o Nada por Archivo" (Decisión 1A)
--   Retención de `data_sources.status = 'uploading'` hasta el commit (`isLastBatch`).
--   Idempotente. Aplica:
--     1. `data_sources`: 'uploading' en el CHECK, bytes_synced/nodes_synced y UNIQUE(rag_id, source_id).
--     2. `atomic_enqueue_ingestion_outbox`: parámetro `p_is_final_batch`.
--     3. `claim_outbox_event_atomic`: no reclamar eventos de fuentes en 'uploading'.
-- ============================================================================

-- ---------------------------------------------------------------------------
-- 1. data_sources: ampliar status + contabilidad de sincronización + UNIQUE
-- ---------------------------------------------------------------------------
ALTER TABLE public.data_sources DROP CONSTRAINT IF EXISTS data_sources_status_check;
ALTER TABLE public.data_sources
    ADD CONSTRAINT data_sources_status_check
    CHECK (status IN ('pending', 'uploading', 'ingesting', 'syncing', 'completed', 'failed')) NOT VALID;

ALTER TABLE public.data_sources
    ADD COLUMN IF NOT EXISTS bytes_synced BIGINT NOT NULL DEFAULT 0,
    ADD COLUMN IF NOT EXISTS nodes_synced INTEGER NOT NULL DEFAULT 0;

-- Evita duplicados / PGRST116 al re-upsertar la misma fuente (source_id no vacío) en el mismo RAG.
-- Índice único parcial: permite múltiples filas legacy con source_id = '' o NULL.
CREATE UNIQUE INDEX IF NOT EXISTS uq_data_sources_rag_source
    ON public.data_sources (rag_id, source_id)
    WHERE source_id IS NOT NULL AND source_id <> '';

-- ---------------------------------------------------------------------------
-- 2. atomic_enqueue_ingestion_outbox + p_is_final_batch
--    Eliminar primero la sobrecarga previa de 9 parámetros para evitar
--    ambigüedad PGRST203/42725 y asegurar permisos exclusivos de service_role.
-- ---------------------------------------------------------------------------
DROP FUNCTION IF EXISTS public.atomic_enqueue_ingestion_outbox(
    text, uuid, text, text, jsonb, jsonb, text, integer, text
);

CREATE OR REPLACE FUNCTION public.atomic_enqueue_ingestion_outbox(
    p_rag_id text,
    p_data_source_id uuid,
    p_target_engine text,
    p_operation text,
    p_chunks jsonb DEFAULT '[]'::jsonb,
    p_payload jsonb DEFAULT '{}'::jsonb,
    p_idempotency_key text DEFAULT NULL,
    p_embedding_dimension integer DEFAULT NULL,
    p_embedding_model_version text DEFAULT NULL,
    p_is_final_batch boolean DEFAULT true
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
    v_inserted_chunks INTEGER := 0;
    v_outbox_id UUID;
    v_idemp TEXT := COALESCE(NULLIF(p_idempotency_key, ''), 'rag-sync-' || p_rag_id || '-' || COALESCE(p_data_source_id::TEXT, gen_random_uuid()::TEXT));
BEGIN
    IF p_target_engine NOT IN ('neo4j', 'pinecone') THEN
        RETURN jsonb_build_object('success', false, 'message', 'target_engine inválido.');
    END IF;

    -- 1. Registrar hashes SHA-256 deduplicados
    IF p_chunks IS NOT NULL AND jsonb_typeof(p_chunks) = 'array' AND jsonb_array_length(p_chunks) > 0 THEN
        WITH ins AS (
            INSERT INTO public.rag_chunk_hashes (
                rag_id, data_source_id, content_hash, vector_id,
                embedding_dimension, embedding_model_version
            )
            SELECT
                p_rag_id,
                p_data_source_id,
                (elem->>'content_hash')::CHAR(64),
                elem->>'vector_id',
                COALESCE((elem->>'embedding_dimension')::INTEGER, p_embedding_dimension),
                COALESCE(elem->>'embedding_model_version', p_embedding_model_version)
            FROM jsonb_array_elements(p_chunks) elem
            WHERE elem->>'content_hash' IS NOT NULL
              AND length(elem->>'content_hash') = 64
            ON CONFLICT (rag_id, content_hash) DO NOTHING
            RETURNING 1
        )
        SELECT COUNT(*) INTO v_inserted_chunks FROM ins;
    END IF;

    -- 2. Encolar evento en rag_sync_outbox
    INSERT INTO public.rag_sync_outbox (
        rag_id, data_source_id, target_engine, operation,
        payload, idempotency_key, status
    )
    VALUES (
        p_rag_id, p_data_source_id, p_target_engine, p_operation,
        COALESCE(p_payload, '{}'::jsonb), v_idemp, 'pending'
    )
    ON CONFLICT (idempotency_key) DO UPDATE
    SET updated_at = NOW()
    RETURNING id INTO v_outbox_id;

    -- 3. Estado de la fuente: 'uploading' (heartbeat) mientras no sea el lote final,
    --    'syncing' solo cuando p_is_final_batch = true (commit).
    IF p_data_source_id IS NOT NULL THEN
        IF p_is_final_batch THEN
            UPDATE public.data_sources
            SET status = 'syncing',
                chunk_count = COALESCE(chunk_count, 0) + v_inserted_chunks,
                updated_at = NOW()
            WHERE id = p_data_source_id;
        ELSE
            UPDATE public.data_sources
            SET status = 'uploading',
                chunk_count = COALESCE(chunk_count, 0) + v_inserted_chunks,
                updated_at = NOW()
            WHERE id = p_data_source_id;
        END IF;
    END IF;

    -- 4. Bloquear dimensión de embeddings en rag_configs si aún no estaba fijada
    IF p_embedding_dimension IS NOT NULL THEN
        UPDATE public.rag_configs
        SET embedding_dimension = COALESCE(embedding_dimension, p_embedding_dimension),
            embedding_model_version = COALESCE(embedding_model_version, p_embedding_model_version),
            embedding_locked_at = COALESCE(embedding_locked_at, NOW()),
            updated_at = NOW()
        WHERE rag_id = p_rag_id;
    END IF;

    RETURN jsonb_build_object(
        'success', true,
        'outbox_id', v_outbox_id,
        'inserted_chunks', v_inserted_chunks
    );
END;
$$;

REVOKE EXECUTE ON FUNCTION public.atomic_enqueue_ingestion_outbox(
    text, uuid, text, text, jsonb, jsonb, text, integer, text, boolean
) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.atomic_enqueue_ingestion_outbox(
    text, uuid, text, text, jsonb, jsonb, text, integer, text, boolean
) TO service_role;

-- ---------------------------------------------------------------------------
-- 2b. cleanup_uploading_source: rollback ACID local para fuentes 'uploading' huérfanas
--     (con guarda FOR UPDATE WHERE status = 'uploading' para no borrar fuentes ya commiteadas).
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.cleanup_uploading_source(
    p_data_source_id uuid
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
    v_status TEXT;
    v_deleted_outbox INTEGER;
    v_deleted_source INTEGER;
BEGIN
    SELECT status INTO v_status
    FROM public.data_sources
    WHERE id = p_data_source_id
    FOR UPDATE;

    IF v_status IS DISTINCT FROM 'uploading' THEN
        RETURN jsonb_build_object(
            'success', false,
            'skipped', true,
            'status', COALESCE(v_status, 'not_found'),
            'deleted_outbox', 0,
            'deleted_source', 0
        );
    END IF;

    DELETE FROM public.rag_sync_outbox WHERE data_source_id = p_data_source_id;
    GET DIAGNOSTICS v_deleted_outbox = ROW_COUNT;

    DELETE FROM public.data_sources WHERE id = p_data_source_id AND status = 'uploading';
    GET DIAGNOSTICS v_deleted_source = ROW_COUNT;

    RETURN jsonb_build_object(
        'success', true,
        'deleted_outbox', v_deleted_outbox,
        'deleted_source', v_deleted_source
    );
END;
$$;

REVOKE EXECUTE ON FUNCTION public.cleanup_uploading_source(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.cleanup_uploading_source(uuid) TO service_role;

-- ---------------------------------------------------------------------------
-- 3. claim_outbox_event_atomic: retener filas de fuentes 'uploading' hasta commit
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.claim_outbox_event_atomic(
    p_table_name text,
    p_lock_seconds integer DEFAULT 120,
    p_batch_size integer DEFAULT 10
)
RETURNS SETOF jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
    v_limit INTEGER := GREATEST(1, LEAST(COALESCE(p_batch_size, 10), 100));
    v_lock_until TIMESTAMPTZ := NOW() + make_interval(secs => GREATEST(10, LEAST(COALESCE(p_lock_seconds, 120), 3600)));
BEGIN
    IF p_table_name NOT IN ('rag_sync_outbox', 'financial_events_outbox') THEN
        RAISE EXCEPTION 'Outbox table not allowed: %', COALESCE(p_table_name, '<null>')
            USING ERRCODE = '42501';
    END IF;

    IF p_table_name = 'rag_sync_outbox' THEN
        RETURN QUERY
        WITH picked AS (
            SELECT id
            FROM public.rag_sync_outbox
            WHERE attempts < max_attempts
              AND (
                  status = 'pending'
                  OR (status = 'failed' AND (next_retry_at IS NULL OR next_retry_at <= NOW()))
                  OR (status = 'processing' AND locked_until IS NOT NULL AND locked_until < NOW())
              )
              -- Decisión 1A: no reclamar eventos cuya fuente aún está 'uploading'.
              AND (
                  data_source_id IS NULL
                  OR NOT EXISTS (
                      SELECT 1 FROM public.data_sources ds
                      WHERE ds.id = public.rag_sync_outbox.data_source_id
                        AND ds.status = 'uploading'
                  )
              )
            ORDER BY created_at ASC
            LIMIT v_limit
            FOR UPDATE SKIP LOCKED
        ),
        updated AS (
            UPDATE public.rag_sync_outbox t
            SET status = 'processing',
                locked_until = v_lock_until,
                attempts = t.attempts + 1,
                updated_at = NOW()
            FROM picked
            WHERE t.id = picked.id
            RETURNING t.*
        )
        SELECT to_jsonb(updated.*) FROM updated;
    ELSE
        RETURN QUERY
        WITH picked AS (
            SELECT id
            FROM public.financial_events_outbox
            WHERE attempts < max_attempts
              AND (
                  status = 'pending'
                  OR (status = 'failed' AND (next_retry_at IS NULL OR next_retry_at <= NOW()))
                  OR (status = 'processing' AND locked_until IS NOT NULL AND locked_until < NOW())
              )
            ORDER BY created_at ASC
            LIMIT v_limit
            FOR UPDATE SKIP LOCKED
        ),
        updated AS (
            UPDATE public.financial_events_outbox t
            SET status = 'processing',
                locked_until = v_lock_until,
                attempts = t.attempts + 1,
                updated_at = NOW()
            FROM picked
            WHERE t.id = picked.id
            RETURNING t.*
        )
        SELECT to_jsonb(updated.*) FROM updated;
    END IF;
END;
$$;

REVOKE EXECUTE ON FUNCTION public.claim_outbox_event_atomic(text, integer, integer)
    FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.claim_outbox_event_atomic(text, integer, integer)
    TO service_role;
