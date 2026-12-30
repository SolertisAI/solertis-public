-- ============================================================================
-- Fase 1d — Expand (100% Aditivo): Reconciliación Comunidad (CU13), Feedback
--           de Documentación (CU16), Prompts Atómicos (CU03) y Claim de Outbox
-- Referencias:
--   - D_Entidad_Relacion_Refactorizado.md (§4–§7)
--   - Refactor CU13.md (§6), Refactor CU16.md (§6), Refactor CU03.md (§6)
--   - Plan_Implementacion_Refactorizacion.md (§0.1.5 y §1.1.5)
--
-- Guardas de Fase 0 respetadas (NO activar aquí):
--   - NO crear trigger append-only en transactions (Fase 7).
--   - NO crear índice UNIQUE global sobre utility_signals(observation_id, ...) (Fase 7).
--   - Todas las tablas nuevas habilitan RLS restringido a service_role.
--   - Todas las RPCs usan SECURITY DEFINER + SET search_path = public, pg_temp
--     y revocan EXECUTE de PUBLIC, anon, authenticated.
-- ============================================================================

-- ============================================================================
-- PARTE 1: RECONCILIACIÓN DE TABLAS FALTANTES EN LIVE (DT7)
-- ============================================================================

-- 1.1 fork_likes (CU13): fork_id TEXT acorde a rag_nodes.id, user_id UUID acorde a users.id
CREATE TABLE IF NOT EXISTS public.fork_likes (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    fork_id TEXT NOT NULL REFERENCES public.rag_nodes(id) ON DELETE CASCADE,
    user_id UUID NOT NULL REFERENCES public.users(id) ON DELETE CASCADE,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    CONSTRAINT fork_likes_fork_user_unique UNIQUE (fork_id, user_id)
);

-- Columna aditiva opcional para lectura O(1) en tarjetas de forks (CU13 §6.2)
ALTER TABLE public.rag_nodes
    ADD COLUMN IF NOT EXISTS fork_likes_count INTEGER NOT NULL DEFAULT 0;

CREATE INDEX IF NOT EXISTS idx_fork_likes_fork_created
    ON public.fork_likes (fork_id, created_at DESC);

ALTER TABLE public.fork_likes ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON TABLE public.fork_likes FROM PUBLIC, anon, authenticated;
GRANT ALL ON TABLE public.fork_likes TO service_role;

DROP POLICY IF EXISTS "service_role_all_fork_likes" ON public.fork_likes;
CREATE POLICY "service_role_all_fork_likes"
    ON public.fork_likes
    FOR ALL
    TO service_role
    USING (true)
    WITH CHECK (true);

-- 1.2 docs_feedback (CU16): sin secuencia inexistente y con RLS estricto para service_role
CREATE TABLE IF NOT EXISTS public.docs_feedback (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    page_path TEXT NOT NULL,
    user_id UUID REFERENCES public.users(id) ON DELETE SET NULL,
    rating BOOLEAN NOT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_docs_feedback_page_created
    ON public.docs_feedback (page_path, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_docs_feedback_user_page
    ON public.docs_feedback (user_id, page_path, created_at DESC)
    WHERE user_id IS NOT NULL;

ALTER TABLE public.docs_feedback ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON TABLE public.docs_feedback FROM PUBLIC, anon, authenticated;
GRANT ALL ON TABLE public.docs_feedback TO service_role;

DROP POLICY IF EXISTS "service_role_all_docs_feedback" ON public.docs_feedback;
CREATE POLICY "service_role_all_docs_feedback"
    ON public.docs_feedback
    FOR ALL
    TO service_role
    USING (true)
    WITH CHECK (true);

-- ============================================================================
-- PARTE 2: ÍNDICE ÚNICO PARCIAL ANTI-SPAM PARA FEEDBACK EXPLÍCITO (CU16)
-- (Complementario al índice de observation_id que se activa en Fase 7)
-- ============================================================================

CREATE UNIQUE INDEX IF NOT EXISTS uq_utility_signals_user_feedback
    ON public.utility_signals (rag_id, user_id, item_id, signal_key)
    WHERE source = 'user_declared'
      AND observation_id IS NULL
      AND user_id IS NOT NULL;

-- ============================================================================
-- PARTE 3: RPCs ATÓMICAS DE FEEDBACK, COMUNIDAD, PROMPTS Y OUTBOX
-- ============================================================================

-- 3.1 get_docs_feedback_stats (CU16: agregación SQL sin truncamiento de 1,000 filas)
CREATE OR REPLACE FUNCTION public.get_docs_feedback_stats(
    p_page_path text DEFAULT NULL
)
RETURNS TABLE(
    page_path text,
    total integer,
    positive integer,
    negative integer
)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
    SELECT
        df.page_path,
        COUNT(*)::INTEGER AS total,
        COUNT(*) FILTER (WHERE df.rating IS TRUE)::INTEGER AS positive,
        COUNT(*) FILTER (WHERE df.rating IS FALSE)::INTEGER AS negative
    FROM public.docs_feedback df
    WHERE (p_page_path IS NULL OR df.page_path = p_page_path)
    GROUP BY df.page_path
    ORDER BY df.page_path;
$$;

-- 3.2 atomic_toggle_star (CU13: toggle atómico sobre rag_stars + rag_nodes.stars)
-- Nota: rag_stars.user_id es TEXT en LIVE (soporta UUID serializado sin cast).
CREATE OR REPLACE FUNCTION public.atomic_toggle_star(
    p_rag_id text,
    p_user_id text
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
    v_starred BOOLEAN;
    v_count INTEGER;
BEGIN
    IF p_rag_id IS NULL OR btrim(p_rag_id) = '' OR p_user_id IS NULL OR btrim(p_user_id) = '' THEN
        RAISE EXCEPTION 'INVALID_PARAMS: p_rag_id y p_user_id son obligatorios';
    END IF;

    -- Bloquear fila del RAG para serializar mutaciones concurrentes del contador
    PERFORM 1
    FROM public.rag_nodes
    WHERE id = p_rag_id
    FOR UPDATE;

    IF NOT FOUND THEN
        RAISE EXCEPTION 'RAG_NOT_FOUND: Nodo RAG no encontrado (%)', p_rag_id;
    END IF;

    DELETE FROM public.rag_stars
    WHERE rag_id = p_rag_id
      AND user_id = p_user_id;

    IF FOUND THEN
        v_starred := false;
        UPDATE public.rag_nodes
        SET stars = GREATEST(COALESCE(stars, 0) - 1, 0)
        WHERE id = p_rag_id
        RETURNING stars INTO v_count;
    ELSE
        INSERT INTO public.rag_stars (rag_id, user_id)
        VALUES (p_rag_id, p_user_id)
        ON CONFLICT (rag_id, user_id) DO NOTHING;

        v_starred := true;
        UPDATE public.rag_nodes
        SET stars = COALESCE(stars, 0) + 1
        WHERE id = p_rag_id
        RETURNING stars INTO v_count;
    END IF;

    RETURN jsonb_build_object(
        'starred', v_starred,
        'active', v_starred,
        'stars', COALESCE(v_count, 0),
        'count', COALESCE(v_count, 0)
    );
END;
$$;

-- 3.3 atomic_toggle_fork_like (CU13: toggle atómico sobre fork_likes + rag_nodes.fork_likes_count)
CREATE OR REPLACE FUNCTION public.atomic_toggle_fork_like(
    p_rag_id text,
    p_user_id uuid
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
    v_liked BOOLEAN;
    v_count INTEGER;
BEGIN
    IF p_rag_id IS NULL OR btrim(p_rag_id) = '' OR p_user_id IS NULL THEN
        RAISE EXCEPTION 'INVALID_PARAMS: p_rag_id y p_user_id son obligatorios';
    END IF;

    PERFORM 1
    FROM public.rag_nodes
    WHERE id = p_rag_id
    FOR UPDATE;

    IF NOT FOUND THEN
        RAISE EXCEPTION 'FORK_NOT_FOUND: Nodo fork no encontrado (%)', p_rag_id;
    END IF;

    DELETE FROM public.fork_likes
    WHERE fork_id = p_rag_id
      AND user_id = p_user_id;

    IF FOUND THEN
        v_liked := false;
    ELSE
        INSERT INTO public.fork_likes (fork_id, user_id)
        VALUES (p_rag_id, p_user_id)
        ON CONFLICT (fork_id, user_id) DO NOTHING;
        v_liked := true;
    END IF;

    SELECT COUNT(*)::INTEGER
    INTO v_count
    FROM public.fork_likes
    WHERE fork_id = p_rag_id;

    UPDATE public.rag_nodes
    SET fork_likes_count = v_count
    WHERE id = p_rag_id;

    RETURN jsonb_build_object(
        'liked', v_liked,
        'active', v_liked,
        'likes', v_count,
        'count', v_count
    );
END;
$$;

-- 3.4 atomic_add_discussion_reply (CU13: inserta comentario e incrementa replies_count atómicamente)
CREATE OR REPLACE FUNCTION public.atomic_add_discussion_reply(
    p_discussion_id uuid,
    p_user_id uuid,
    p_content text
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
    v_reply public.discussion_comments%ROWTYPE;
    v_replies_count INTEGER;
BEGIN
    IF p_discussion_id IS NULL OR p_user_id IS NULL OR p_content IS NULL OR btrim(p_content) = '' THEN
        RAISE EXCEPTION 'INVALID_PARAMS: p_discussion_id, p_user_id y p_content son obligatorios';
    END IF;

    PERFORM 1
    FROM public.discussions
    WHERE id = p_discussion_id
    FOR UPDATE;

    IF NOT FOUND THEN
        RAISE EXCEPTION 'DISCUSSION_NOT_FOUND: Discusión no encontrada (%)', p_discussion_id;
    END IF;

    INSERT INTO public.discussion_comments (discussion_id, user_id, content)
    VALUES (p_discussion_id, p_user_id, p_content)
    RETURNING * INTO v_reply;

    UPDATE public.discussions
    SET replies_count = COALESCE(replies_count, 0) + 1,
        updated_at = NOW()
    WHERE id = p_discussion_id
    RETURNING replies_count INTO v_replies_count;

    RETURN jsonb_build_object(
        'reply', to_jsonb(v_reply),
        'replies_count', COALESCE(v_replies_count, 1)
    );
END;
$$;

-- 3.5 atomic_add_rag_prompt (CU03: append JSONB con FOR UPDATE y UUID automático)
CREATE OR REPLACE FUNCTION public.atomic_add_rag_prompt(
    p_rag_id text,
    p_prompt_obj jsonb
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
    v_current_prompts JSONB;
    v_prompt JSONB;
    v_new_prompts JSONB;
BEGIN
    IF p_rag_id IS NULL OR btrim(p_rag_id) = '' THEN
        RAISE EXCEPTION 'INVALID_PARAMS: p_rag_id es obligatorio';
    END IF;

    IF p_prompt_obj IS NULL OR jsonb_typeof(p_prompt_obj) <> 'object' THEN
        RAISE EXCEPTION 'INVALID_PROMPT: p_prompt_obj debe ser un objeto JSONB';
    END IF;

    SELECT prompts
    INTO v_current_prompts
    FROM public.rag_nodes
    WHERE id = p_rag_id
    FOR UPDATE;

    IF NOT FOUND THEN
        RAISE EXCEPTION 'RAG_NOT_FOUND: Nodo RAG no encontrado (%)', p_rag_id;
    END IF;

    IF NULLIF(btrim(COALESCE(p_prompt_obj->>'id', '')), '') IS NULL THEN
        v_prompt := p_prompt_obj || jsonb_build_object('id', gen_random_uuid()::TEXT);
    ELSE
        v_prompt := p_prompt_obj;
    END IF;

    IF v_current_prompts IS NULL OR jsonb_typeof(v_current_prompts) <> 'array' THEN
        v_current_prompts := '[]'::jsonb;
    END IF;

    v_new_prompts := v_current_prompts || jsonb_build_array(v_prompt);

    UPDATE public.rag_nodes
    SET prompts = v_new_prompts
    WHERE id = p_rag_id;

    RETURN v_new_prompts;
END;
$$;

-- 3.6 atomic_remove_rag_prompt (CU03: eliminación por UUID estable con FOR UPDATE, sin índice volátil)
CREATE OR REPLACE FUNCTION public.atomic_remove_rag_prompt(
    p_rag_id text,
    p_prompt_id text
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
    v_current_prompts JSONB;
    v_new_prompts JSONB;
BEGIN
    IF p_rag_id IS NULL OR btrim(p_rag_id) = '' OR p_prompt_id IS NULL OR btrim(p_prompt_id) = '' THEN
        RAISE EXCEPTION 'INVALID_PARAMS: p_rag_id y p_prompt_id son obligatorios';
    END IF;

    SELECT prompts
    INTO v_current_prompts
    FROM public.rag_nodes
    WHERE id = p_rag_id
    FOR UPDATE;

    IF NOT FOUND THEN
        RAISE EXCEPTION 'RAG_NOT_FOUND: Nodo RAG no encontrado (%)', p_rag_id;
    END IF;

    IF v_current_prompts IS NULL OR jsonb_typeof(v_current_prompts) <> 'array' THEN
        v_new_prompts := '[]'::jsonb;
    ELSE
        SELECT COALESCE(jsonb_agg(elem ORDER BY ord), '[]'::jsonb)
        INTO v_new_prompts
        FROM jsonb_array_elements(v_current_prompts) WITH ORDINALITY AS t(elem, ord)
        WHERE COALESCE(elem->>'id', '') <> p_prompt_id;
    END IF;

    UPDATE public.rag_nodes
    SET prompts = v_new_prompts
    WHERE id = p_rag_id;

    RETURN v_new_prompts;
END;
$$;

-- 3.7 claim_outbox_event_atomic (Fase 1 Workers: FOR UPDATE SKIP LOCKED con allowlist)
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

    RETURN QUERY EXECUTE format(
        $sql$
        WITH picked AS (
            SELECT id
            FROM public.%I
            WHERE attempts < max_attempts
              AND (
                  status = 'pending'
                  OR (status = 'failed' AND (next_retry_at IS NULL OR next_retry_at <= NOW()))
                  OR (status = 'processing' AND locked_until IS NOT NULL AND locked_until < NOW())
              )
            ORDER BY created_at ASC
            LIMIT $1
            FOR UPDATE SKIP LOCKED
        ),
        updated AS (
            UPDATE public.%I t
            SET status = 'processing',
                locked_until = $2,
                attempts = t.attempts + 1,
                updated_at = NOW()
            FROM picked
            WHERE t.id = picked.id
            RETURNING t.*
        )
        SELECT to_jsonb(updated.*) FROM updated
        $sql$,
        p_table_name,
        p_table_name
    )
    USING v_limit, v_lock_until;
END;
$$;

-- ============================================================================
-- PARTE 4: PRIVILEGIOS EXECUTE (EXCLUSIVAMENTE service_role)
-- ============================================================================

REVOKE EXECUTE ON FUNCTION public.get_docs_feedback_stats(text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.get_docs_feedback_stats(text) TO service_role;

REVOKE EXECUTE ON FUNCTION public.atomic_toggle_star(text, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.atomic_toggle_star(text, text) TO service_role;

REVOKE EXECUTE ON FUNCTION public.atomic_toggle_fork_like(text, uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.atomic_toggle_fork_like(text, uuid) TO service_role;

REVOKE EXECUTE ON FUNCTION public.atomic_add_discussion_reply(uuid, uuid, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.atomic_add_discussion_reply(uuid, uuid, text) TO service_role;

REVOKE EXECUTE ON FUNCTION public.atomic_add_rag_prompt(text, jsonb) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.atomic_add_rag_prompt(text, jsonb) TO service_role;

REVOKE EXECUTE ON FUNCTION public.atomic_remove_rag_prompt(text, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.atomic_remove_rag_prompt(text, text) TO service_role;

REVOKE EXECUTE ON FUNCTION public.claim_outbox_event_atomic(text, integer, integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.claim_outbox_event_atomic(text, integer, integer) TO service_role;
