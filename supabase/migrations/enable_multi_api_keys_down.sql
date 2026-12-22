-- Migración DOWN: Limpiar duplicados y restaurar restricción UNIQUE
DELETE FROM public.consumer_api_keys
WHERE id NOT IN (
  SELECT DISTINCT ON (user_id, rag_id) id
  FROM public.consumer_api_keys
  ORDER BY user_id, rag_id, created_at DESC
);

ALTER TABLE public.consumer_api_keys 
  ADD CONSTRAINT consumer_api_keys_user_id_rag_id_key UNIQUE (user_id, rag_id);
