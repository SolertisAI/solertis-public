-- ============================================================
-- Migration: add_search_community_benchmarks_rpc
-- RPC polimórfica para buscar RAGs (y futuros Factory Nodes) públicos
-- con benchmarks, para el sistema de benchmarks comunitarios.
-- Soporta p_exclude_resource_id para omitir el mismo nodo del resultado.
-- Referencia: docs/plan-community-benchmarks.md §2
-- ============================================================

DROP FUNCTION IF EXISTS search_community_benchmarks(TEXT, TEXT, INT);
DROP FUNCTION IF EXISTS search_community_benchmarks(TEXT, TEXT, INT, TEXT);

CREATE OR REPLACE FUNCTION search_community_benchmarks(
    p_query TEXT,
    p_resource_type TEXT DEFAULT 'rag',
    p_limit INT DEFAULT 20,
    p_exclude_resource_id TEXT DEFAULT NULL
)
RETURNS TABLE (
    resource_id TEXT,
    resource_name TEXT,
    resource_type TEXT,
    creator_id UUID,
    owner_username TEXT,
    owner_avatar_style TEXT,
    test_count INT
)
LANGUAGE plpgsql
SECURITY DEFINER
AS $$
BEGIN
    -- Guard de resiliencia: las tablas factory_* no existen mientras
    -- Factory Nodes esté diferido -> degradar graceful (0 filas, sin error)
    IF p_resource_type = 'factory' AND to_regclass('public.factory_nodes') IS NULL THEN
        RETURN;
    END IF;

    IF p_resource_type = 'factory' THEN
        RETURN QUERY
        SELECT
            fn.id::TEXT,
            fn.title,
            'factory'::TEXT,
            fn.creator_id,
            u.username,
            u.avatar_style,
            COALESCE(jsonb_array_length(fc.benchmarks->'test_cases'), 0)::INT
        FROM public.factory_nodes fn
        JOIN public.factory_configs fc ON fc.factory_id = fn.id
        LEFT JOIN public.users u ON u.id = fn.creator_id
        WHERE fn.visibility = 'public'
          AND (p_exclude_resource_id IS NULL OR fn.id::TEXT <> p_exclude_resource_id)
          AND fn.title ILIKE '%' || p_query || '%'
          AND fc.benchmarks->'test_cases' IS NOT NULL
          AND jsonb_array_length(fc.benchmarks->'test_cases') > 0
        ORDER BY fn.title ASC
        LIMIT p_limit;
    ELSE
        RETURN QUERY
        SELECT
            rn.id,
            rn.title,
            'rag'::TEXT,
            rn.creator_id,
            u.username,
            u.avatar_style,
            COALESCE(jsonb_array_length(rc.benchmarks->'test_cases'), 0)::INT
        FROM public.rag_nodes rn
        JOIN public.rag_configs rc ON rc.rag_id = rn.id
        LEFT JOIN public.users u ON u.id = rn.creator_id
        WHERE rn.visibility = 'public'
          AND (p_exclude_resource_id IS NULL OR rn.id <> p_exclude_resource_id)
          AND rn.title ILIKE '%' || p_query || '%'
          AND rc.benchmarks->'test_cases' IS NOT NULL
          AND jsonb_array_length(rc.benchmarks->'test_cases') > 0
        ORDER BY rn.title ASC
        LIMIT p_limit;
    END IF;
END;
$$;

GRANT EXECUTE ON FUNCTION search_community_benchmarks TO service_role;
GRANT EXECUTE ON FUNCTION search_community_benchmarks TO authenticated;
