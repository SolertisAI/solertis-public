-- Auditoría Fase 1.5: Fork counting via RPC
-- Reemplaza 4 queries que hacen SELECT parent_rag_id sobre TODA la tabla rag_nodes
-- por una RPC que acepta un array de IDs y retorna conteos agrupados.

CREATE OR REPLACE FUNCTION public.get_fork_counts(p_rag_ids UUID[])
RETURNS TABLE(rag_id UUID, fork_count BIGINT)
LANGUAGE sql
STABLE
SECURITY DEFINER
AS $$
    SELECT parent_rag_id AS rag_id, COUNT(*)::BIGINT AS fork_count
    FROM public.rag_nodes
    WHERE parent_rag_id = ANY(p_rag_ids)
    GROUP BY parent_rag_id;
$$;
