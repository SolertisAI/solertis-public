-- ============================================================================
-- Migration: 20261129_phase7_drop_nullified_secret_columns.sql
-- Phase 7 (DT14 — Cierre Final Expand-and-Contract):
--   Retiro físico definitivo de columnas legadas de secretos en texto plano
--   (`public.consumer_api_keys.api_key` y `public.tools.headers`) tras
--   verificar que existan 0 filas no nulas.
--
-- Referencias:
--   - D_Entidad_Relacion_Refactorizado.md (§3.2, §7 Fase 3 Contract)
--   - 20261122_phase3_contract.sql (Parte 4 & Parte 5)
-- ============================================================================

-- ============================================================================
-- PARTE 1: PRE-FLIGHT SAFETY GUARD (Verifica 0 filas no nulas antes del DROP)
-- ============================================================================
DO $$
DECLARE
    v_non_null_keys BIGINT := 0;
    v_non_null_headers BIGINT := 0;
BEGIN
    -- 1.1 Si la columna public.consumer_api_keys.api_key aún existe, exigir 0 filas no nulas
    IF EXISTS (
        SELECT 1
          FROM information_schema.columns
         WHERE table_schema = 'public'
           AND table_name = 'consumer_api_keys'
           AND column_name = 'api_key'
    ) THEN
        EXECUTE 'SELECT COUNT(*) FROM public.consumer_api_keys WHERE api_key IS NOT NULL'
           INTO v_non_null_keys;

        IF v_non_null_keys > 0 THEN
            RAISE EXCEPTION
                'PHASE 7 CONTRACT DROP ABORTED: public.consumer_api_keys.api_key still has % non-null row(s). Run phase7_backfill_secrets.js --commit and 20261122_phase3_contract.sql first.',
                v_non_null_keys;
        END IF;
    END IF;

    -- 1.2 Si la columna public.tools.headers aún existe, exigir 0 filas no nulas
    IF EXISTS (
        SELECT 1
          FROM information_schema.columns
         WHERE table_schema = 'public'
           AND table_name = 'tools'
           AND column_name = 'headers'
    ) THEN
        EXECUTE 'SELECT COUNT(*) FROM public.tools WHERE headers IS NOT NULL'
           INTO v_non_null_headers;

        IF v_non_null_headers > 0 THEN
            RAISE EXCEPTION
                'PHASE 7 CONTRACT DROP ABORTED: public.tools.headers still has % non-null row(s). Run phase7_backfill_secrets.js --commit and 20261122_phase3_contract.sql first.',
                v_non_null_headers;
        END IF;
    END IF;
END $$;

-- ============================================================================
-- PARTE 2: RETIRO FÍSICO DE COLUMNAS LEGADAS EN TEXTO PLANO
-- ============================================================================
ALTER TABLE public.consumer_api_keys DROP CONSTRAINT IF EXISTS consumer_api_keys_api_key_key;
DROP INDEX IF EXISTS public.consumer_api_keys_api_key_key;
ALTER TABLE public.consumer_api_keys DROP COLUMN IF EXISTS api_key;
ALTER TABLE public.tools DROP COLUMN IF EXISTS headers;

-- ============================================================================
-- PARTE 3: ACTUALIZACIÓN DE atomic_create_rag_aggregate SIN public.tools.headers
-- ============================================================================
CREATE OR REPLACE FUNCTION public.atomic_create_rag_aggregate(
    p_rag_node jsonb,
    p_rag_config jsonb DEFAULT '{}'::jsonb,
    p_tools jsonb DEFAULT '[]'::jsonb,
    p_skills jsonb DEFAULT '[]'::jsonb,
    p_data_sources jsonb DEFAULT '[]'::jsonb,
    p_mcp_tools jsonb DEFAULT '[]'::jsonb,
    p_eval_models jsonb DEFAULT '[]'::jsonb
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
    v_rag_id TEXT;
    v_creator_id UUID;
    v_config_id UUID;
BEGIN
    v_rag_id := COALESCE(NULLIF(p_rag_node->>'id', ''), gen_random_uuid()::TEXT);
    v_creator_id := (p_rag_node->>'creator_id')::UUID;

    IF v_creator_id IS NULL THEN
        RAISE EXCEPTION 'creator_id es obligatorio para atomic_create_rag_aggregate';
    END IF;

    -- 1. rag_nodes
    INSERT INTO public.rag_nodes (
        id, creator_id, title, short_description, long_description,
        category, status, db_engine, embedding_model, inference_model,
        dimensions, top_k, entities, tags, tools, visibility,
        parent_rag_id, limitations, prompts, structured_description
    )
    VALUES (
        v_rag_id,
        v_creator_id,
        COALESCE(p_rag_node->>'title', 'Untitled RAG'),
        p_rag_node->>'short_description',
        p_rag_node->>'long_description',
        p_rag_node->>'category',
        COALESCE(p_rag_node->>'status', 'active'),
        COALESCE(p_rag_node->>'db_engine', 'neo4j'),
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
        benchmarks, advanced, privacy_mode, embedding_dimension, embedding_model_version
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
        p_rag_config->>'embedding_model_version'
    )
    RETURNING id INTO v_config_id;

    -- 3. tools (sin columna legada headers)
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
        'config_id', v_config_id
    );
END;
$$;

REVOKE EXECUTE ON FUNCTION public.atomic_create_rag_aggregate(jsonb, jsonb, jsonb, jsonb, jsonb, jsonb, jsonb) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.atomic_create_rag_aggregate(jsonb, jsonb, jsonb, jsonb, jsonb, jsonb, jsonb) TO service_role;
