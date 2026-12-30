-- ============================================================================
-- Migración Fase 9: Arquitectura Multi-Tenant Neo4j (aura_personal / render_community / byodb),
-- Tabla/Vista de Ruteo por Slug, Control de Cuotas y Freno de Mano Global (Waitlist)
-- ============================================================================

-- 1. Extensiones aditivas sobre public.rag_nodes
ALTER TABLE public.rag_nodes
    ADD COLUMN IF NOT EXISTS slug TEXT,
    ADD COLUMN IF NOT EXISTS storage_tier TEXT NOT NULL DEFAULT 'byodb'
        CHECK (storage_tier IN ('byodb', 'aura_personal', 'render_community')),
    ADD COLUMN IF NOT EXISTS license TEXT NOT NULL DEFAULT 'MIT',
    ADD COLUMN IF NOT EXISTS pricing_model TEXT NOT NULL DEFAULT 'free'
        CHECK (pricing_model IN ('free', 'paid')),
    ADD COLUMN IF NOT EXISTS price_per_call NUMERIC(12, 4) NOT NULL DEFAULT 0,
    ADD COLUMN IF NOT EXISTS size_bytes BIGINT NOT NULL DEFAULT 0 CHECK (size_bytes >= 0),
    ADD COLUMN IF NOT EXISTS node_count INTEGER NOT NULL DEFAULT 0 CHECK (node_count >= 0);

-- Backfill seguro de slugs para filas existentes que aún no tengan slug
UPDATE public.rag_nodes
   SET slug = lower(regexp_replace(COALESCE(NULLIF(title, ''), id), '[^a-zA-Z0-9]+', '-', 'g')) || '-' || left(md5(id), 4)
 WHERE slug IS NULL;

CREATE UNIQUE INDEX IF NOT EXISTS uq_rag_nodes_slug
    ON public.rag_nodes (slug)
    WHERE slug IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_rag_nodes_storage_tier
    ON public.rag_nodes (storage_tier, status);

-- 2. Tabla de Waitlist para el Freno de Mano Global (85–90% de capacidad en render_community)
CREATE TABLE IF NOT EXISTS public.community_rag_waitlist (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id UUID REFERENCES public.users(id) ON DELETE SET NULL,
    email TEXT NOT NULL,
    desired_rag_name TEXT,
    use_case TEXT,
    estimated_mb NUMERIC(10, 2),
    status TEXT NOT NULL DEFAULT 'waiting' CHECK (status IN ('waiting', 'invited', 'converted', 'cancelled')),
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    CONSTRAINT uq_community_rag_waitlist_email UNIQUE (email)
);

ALTER TABLE public.community_rag_waitlist ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS waitlist_select_own ON public.community_rag_waitlist;
CREATE POLICY waitlist_select_own
    ON public.community_rag_waitlist
    FOR SELECT
    TO authenticated
    USING (user_id = auth.uid());

REVOKE INSERT, UPDATE, DELETE ON public.community_rag_waitlist FROM anon, authenticated;
GRANT ALL ON public.community_rag_waitlist TO service_role;

-- 3. RPC endurecida: resolve_rag_route_by_slug
-- Retorna el registro exacto de ruteo: slug -> { rag_id, slug, target_db, status, size_bytes, node_count, visibility, creator_id }
CREATE OR REPLACE FUNCTION public.resolve_rag_route_by_slug(p_slug_or_id TEXT)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
    v_key TEXT := lower(btrim(COALESCE(p_slug_or_id, '')));
    v_row RECORD;
BEGIN
    IF v_key = '' THEN
        RETURN NULL;
    END IF;

    SELECT
        r.id AS rag_id,
        r.slug,
        r.storage_tier AS target_db,
        UPPER(COALESCE(r.status, 'ACTIVE')) AS status,
        COALESCE(r.size_bytes, 0) AS size_bytes,
        COALESCE(r.node_count, 0) AS node_count,
        r.visibility,
        r.creator_id,
        r.db_engine
      INTO v_row
      FROM public.rag_nodes r
     WHERE lower(r.slug) = v_key
        OR lower(r.id) = v_key
     LIMIT 1;

    IF NOT FOUND THEN
        RETURN NULL;
    END IF;

    RETURN jsonb_build_object(
        'rag_id', v_row.rag_id,
        'slug', v_row.slug,
        'target_db', v_row.target_db,
        'status', CASE
            WHEN v_row.status IN ('ONLINE', 'ACTIVE') THEN 'ACTIVE'
            WHEN v_row.status IN ('INGESTING', 'SYNCING') THEN 'INGESTING'
            WHEN v_row.status IN ('SUSPENDED', 'PAUSED', 'DISABLED') THEN 'SUSPENDED'
            ELSE v_row.status
        END,
        'size_bytes', v_row.size_bytes,
        'node_count', v_row.node_count,
        'visibility', v_row.visibility,
        'creator_id', v_row.creator_id,
        'db_engine', v_row.db_engine
    );
END;
$$;

REVOKE ALL ON FUNCTION public.resolve_rag_route_by_slug(TEXT) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.resolve_rag_route_by_slug(TEXT) TO service_role;

-- 4. RPC endurecida: get_community_tier_usage
-- Calcula sin truncamiento PostgREST el consumo global de render_community y la cuota del usuario solicitante.
CREATE OR REPLACE FUNCTION public.get_community_tier_usage(p_user_id UUID DEFAULT NULL)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
    v_total_bytes BIGINT := 0;
    v_total_nodes BIGINT := 0;
    v_total_rags BIGINT := 0;
    v_user_bytes BIGINT := 0;
    v_user_nodes BIGINT := 0;
    v_user_rags BIGINT := 0;
    v_waitlist_count BIGINT := 0;
BEGIN
    SELECT
        COALESCE(SUM(size_bytes), 0),
        COALESCE(SUM(node_count), 0),
        COUNT(*)
      INTO v_total_bytes, v_total_nodes, v_total_rags
      FROM public.rag_nodes
     WHERE storage_tier = 'render_community'
       AND COALESCE(status, 'online') <> 'deleted';

    IF p_user_id IS NOT NULL THEN
        SELECT
            COALESCE(SUM(size_bytes), 0),
            COALESCE(SUM(node_count), 0),
            COUNT(*)
          INTO v_user_bytes, v_user_nodes, v_user_rags
          FROM public.rag_nodes
         WHERE storage_tier = 'render_community'
           AND creator_id = p_user_id
           AND COALESCE(status, 'online') <> 'deleted';
    END IF;

    SELECT COUNT(*) INTO v_waitlist_count
      FROM public.community_rag_waitlist
     WHERE status = 'waiting';

    RETURN jsonb_build_object(
        'global_bytes', v_total_bytes,
        'global_nodes', v_total_nodes,
        'global_rags', v_total_rags,
        'user_bytes', v_user_bytes,
        'user_nodes', v_user_nodes,
        'user_rags', v_user_rags,
        'waitlist_count', v_waitlist_count
    );
END;
$$;

REVOKE ALL ON FUNCTION public.get_community_tier_usage(UUID) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.get_community_tier_usage(UUID) TO service_role;

-- 5. RPC atómica: atomic_increment_rag_storage_usage
-- Incrementa sin race conditions (lost-update) size_bytes y node_count en public.rag_nodes.
CREATE OR REPLACE FUNCTION public.atomic_increment_rag_storage_usage(
    p_rag_id TEXT,
    p_bytes_delta BIGINT DEFAULT 0,
    p_nodes_delta INTEGER DEFAULT 0
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
    v_new_bytes BIGINT;
    v_new_nodes INTEGER;
BEGIN
    UPDATE public.rag_nodes
       SET size_bytes = GREATEST(0, COALESCE(size_bytes, 0) + COALESCE(p_bytes_delta, 0)),
           node_count = GREATEST(0, COALESCE(node_count, 0) + COALESCE(p_nodes_delta, 0)),
           updated_at = NOW()
     WHERE id = p_rag_id
     RETURNING size_bytes, node_count INTO v_new_bytes, v_new_nodes;

    IF NOT FOUND THEN
        RETURN jsonb_build_object('updated', false, 'rag_id', p_rag_id);
    END IF;

    RETURN jsonb_build_object(
        'updated', true,
        'rag_id', p_rag_id,
        'size_bytes', v_new_bytes,
        'node_count', v_new_nodes
    );
END;
$$;

REVOKE ALL ON FUNCTION public.atomic_increment_rag_storage_usage(TEXT, BIGINT, INTEGER) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.atomic_increment_rag_storage_usage(TEXT, BIGINT, INTEGER) TO service_role;

-- 6. Actualizar atomic_create_rag_aggregate para soportar slug, storage_tier, license, pricing_model, price_per_call, size_bytes, node_count
CREATE OR REPLACE FUNCTION public.atomic_create_rag_aggregate(
    p_rag_node JSONB,
    p_rag_config JSONB DEFAULT '{}'::JSONB,
    p_tools JSONB DEFAULT '[]'::JSONB,
    p_skills JSONB DEFAULT '[]'::JSONB,
    p_data_sources JSONB DEFAULT '[]'::JSONB,
    p_mcp_tools JSONB DEFAULT '[]'::JSONB,
    p_eval_models JSONB DEFAULT '[]'::JSONB
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $function$
DECLARE
    v_rag_id TEXT;
    v_creator_id UUID;
    v_config_id UUID;
    v_raw_slug TEXT;
    v_final_slug TEXT;
BEGIN
    v_rag_id := COALESCE(NULLIF(p_rag_node->>'id', ''), gen_random_uuid()::TEXT);
    v_creator_id := (p_rag_node->>'creator_id')::UUID;

    IF v_creator_id IS NULL THEN
        RAISE EXCEPTION 'creator_id es obligatorio para atomic_create_rag_aggregate';
    END IF;

    v_raw_slug := lower(regexp_replace(
        COALESCE(NULLIF(p_rag_node->>'slug', ''), NULLIF(p_rag_node->>'title', ''), v_rag_id),
        '[^a-zA-Z0-9]+',
        '-',
        'g'
    ));
    v_raw_slug := regexp_replace(v_raw_slug, '(^-+|-+$)', '', 'g');
    IF v_raw_slug = '' THEN
        v_raw_slug := 'rag-' || left(md5(v_rag_id), 6);
    END IF;

    IF EXISTS (SELECT 1 FROM public.rag_nodes WHERE slug = v_raw_slug AND id <> v_rag_id) THEN
        v_final_slug := v_raw_slug || '-' || substr(md5(random()::TEXT || v_rag_id), 1, 5);
    ELSE
        v_final_slug := v_raw_slug;
    END IF;

    -- 1. rag_nodes
    INSERT INTO public.rag_nodes (
        id, slug, creator_id, title, short_description, long_description,
        category, status, db_engine, storage_tier, license, pricing_model, price_per_call,
        size_bytes, node_count, embedding_model, inference_model,
        dimensions, top_k, entities, tags, tools, visibility,
        parent_rag_id, limitations, prompts, structured_description
    )
    VALUES (
        v_rag_id,
        v_final_slug,
        v_creator_id,
        COALESCE(p_rag_node->>'title', 'Untitled RAG'),
        p_rag_node->>'short_description',
        p_rag_node->>'long_description',
        p_rag_node->>'category',
        COALESCE(p_rag_node->>'status', 'online'),
        COALESCE(p_rag_node->>'db_engine', 'Neo4j'),
        COALESCE(NULLIF(p_rag_node->>'storage_tier', ''), 'byodb'),
        COALESCE(NULLIF(p_rag_node->>'license', ''), 'MIT'),
        COALESCE(NULLIF(p_rag_node->>'pricing_model', ''), 'free'),
        COALESCE((p_rag_node->>'price_per_call')::NUMERIC, 0),
        COALESCE((p_rag_node->>'size_bytes')::BIGINT, 0),
        COALESCE((p_rag_node->>'node_count')::INTEGER, 0),
        p_rag_node->>'embedding_model',
        p_rag_node->>'inference_model',
        (p_rag_node->>'dimensions')::INTEGER,
        (p_rag_node->>'top_k')::INTEGER,
        p_rag_node->>'entities',
        CASE WHEN p_rag_node ? 'tags' AND jsonb_typeof(p_rag_node->'tags') = 'array'
             THEN ARRAY(SELECT jsonb_array_elements_text(p_rag_node->'tags'))
             ELSE NULL END,
        CASE WHEN p_rag_node ? 'tools' AND jsonb_typeof(p_rag_node->'tools') = 'array'
             THEN ARRAY(SELECT jsonb_array_elements_text(p_rag_node->'tools'))
             ELSE NULL END,
        COALESCE(p_rag_node->>'visibility', 'public'),
        p_rag_node->>'parent_rag_id',
        p_rag_node->'limitations',
        p_rag_node->'prompts',
        p_rag_node->'structured_description'
    );

    -- 2. rag_configs
    INSERT INTO public.rag_configs (
        rag_id, inference_model, embedding_model, neo4j_uri, neo4j_user,
        neo4j_password_enc, neo4j_database, pinecone_api_key_enc, pinecone_index_host,
        benchmarks, advanced, privacy_mode, embedding_dimension, embedding_model_version,
        encryption_key_version
    )
    VALUES (
        v_rag_id,
        p_rag_config->>'inference_model',
        p_rag_config->>'embedding_model',
        p_rag_config->>'neo4j_uri',
        p_rag_config->>'neo4j_user',
        p_rag_config->>'neo4j_password_enc',
        p_rag_config->>'neo4j_database',
        p_rag_config->>'pinecone_api_key_enc',
        p_rag_config->>'pinecone_index_host',
        p_rag_config->'benchmarks',
        p_rag_config->'advanced',
        p_rag_config->>'privacy_mode',
        (p_rag_config->>'embedding_dimension')::INTEGER,
        p_rag_config->>'embedding_model_version',
        COALESCE((p_rag_config->>'encryption_key_version')::SMALLINT, 1)
    )
    RETURNING id INTO v_config_id;

    -- 3. tools
    IF p_tools IS NOT NULL AND jsonb_typeof(p_tools) = 'array' AND jsonb_array_length(p_tools) > 0 THEN
        INSERT INTO public.tools (rag_id, name, description, status, mcp_url, headers_enc)
        SELECT
            v_rag_id,
            elem->>'name',
            elem->>'description',
            COALESCE(elem->>'status', 'ACTIVE'),
            elem->>'mcp_url',
            elem->>'headers_enc'
        FROM jsonb_array_elements(p_tools) elem;
    END IF;

    -- 4. skills
    IF p_skills IS NOT NULL AND jsonb_typeof(p_skills) = 'array' AND jsonb_array_length(p_skills) > 0 THEN
        INSERT INTO public.skills (rag_id, name, description, content)
        SELECT
            v_rag_id,
            elem->>'name',
            elem->>'description',
            elem->>'content'
        FROM jsonb_array_elements(p_skills) elem;
    END IF;

    -- 5. data_sources
    IF p_data_sources IS NOT NULL AND jsonb_typeof(p_data_sources) = 'array' AND jsonb_array_length(p_data_sources) > 0 THEN
        INSERT INTO public.data_sources (
            rag_id, type, source_id, name, description, concepts,
            credibility, url, refresh_rate, jinja_template, status
        )
        SELECT
            v_rag_id,
            elem->>'type',
            elem->>'source_id',
            elem->>'name',
            elem->>'description',
            elem->>'concepts',
            (elem->>'credibility')::NUMERIC,
            elem->>'url',
            elem->>'refresh_rate',
            elem->>'jinja_template',
            COALESCE(elem->>'status', 'pending')
        FROM jsonb_array_elements(p_data_sources) elem;
    END IF;

    -- 6. rag_mcp_tools
    IF p_mcp_tools IS NOT NULL AND jsonb_typeof(p_mcp_tools) = 'array' AND jsonb_array_length(p_mcp_tools) > 0 THEN
        INSERT INTO public.rag_mcp_tools (rag_id, mcp_node_id, is_active)
        SELECT
            v_rag_id,
            (elem->>'mcp_node_id')::UUID,
            COALESCE((elem->>'is_active')::BOOLEAN, true)
        FROM jsonb_array_elements(p_mcp_tools) elem
        WHERE elem->>'mcp_node_id' IS NOT NULL
        ON CONFLICT DO NOTHING;
    END IF;

    -- 7. rag_evaluation_models
    IF p_eval_models IS NOT NULL AND jsonb_typeof(p_eval_models) = 'array' AND jsonb_array_length(p_eval_models) > 0 THEN
        INSERT INTO public.rag_evaluation_models (
            resource_id, resource_type, provider, model_name, api_key_enc
        )
        SELECT
            v_rag_id,
            COALESCE(elem->>'resource_type', 'rag'),
            elem->>'provider',
            elem->>'model_name',
            elem->>'api_key_enc'
        FROM jsonb_array_elements(p_eval_models) elem;
    END IF;

    -- 8. Incrementar contador rags_created del creador
    UPDATE public.users
    SET rags_created = COALESCE(rags_created, 0) + 1
    WHERE id = v_creator_id;

    RETURN jsonb_build_object(
        'success', true,
        'rag_id', v_rag_id,
        'slug', v_final_slug,
        'config_id', v_config_id
    );
END;
$function$;

REVOKE ALL ON FUNCTION public.atomic_create_rag_aggregate(JSONB, JSONB, JSONB, JSONB, JSONB, JSONB, JSONB) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.atomic_create_rag_aggregate(JSONB, JSONB, JSONB, JSONB, JSONB, JSONB, JSONB) TO service_role;
