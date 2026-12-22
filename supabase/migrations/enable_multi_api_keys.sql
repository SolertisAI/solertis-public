-- Migración UP: Habilitar múltiples API keys por usuario/RAG
ALTER TABLE public.consumer_api_keys 
  DROP CONSTRAINT IF EXISTS consumer_api_keys_user_id_rag_id_key;

-- Asegurar que la restricción UNIQUE sobre api_key permanezca intacta
DO $$ 
BEGIN 
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'consumer_api_keys_api_key_key'
  ) THEN
    ALTER TABLE public.consumer_api_keys 
      ADD CONSTRAINT consumer_api_keys_api_key_key UNIQUE (api_key);
  END IF;
END $$;
