-- =====================================================================
-- Migration: 20260825_api_key_hash
-- T3 del security_remediation_plan: hashear las API keys de consumidor.
--
-- Objetivo:
--   1. Nueva columna `api_key_hash` (sha256 hex del valor plano) + backfill
--      de las keys existentes.
--   2. Nueva columna `api_key_prefix` (prefijo legible para listados, sin
--      exponer el valor completo).
--   3. Índice único sobre el hash.
--   4. `api_key` (valor plano) pasa a NULLable: el backend deja de escribirla;
--      se conserva UNA release para el lookup dual (hash | plano) del
--      ApiKeyRepository.findByApiKey y el rollback.
--
-- PURGA POSTERIOR (documentada, una release después de T3):
--   ALTER TABLE public.consumer_api_keys DROP COLUMN api_key;
--   DROP INDEX IF EXISTS consumer_api_keys_api_key_key;
--   (la restricción UNIQUE viaja con la columna; ya no hay lookups por plano)
-- =====================================================================

-- 1. Columnas nuevas (idempotente)
ALTER TABLE public.consumer_api_keys
  ADD COLUMN IF NOT EXISTS api_key_hash TEXT,
  ADD COLUMN IF NOT EXISTS api_key_prefix TEXT;

-- 2. Backfill: hash de los valores planos existentes + prefijo legible.
--    sha256(convert_to(api_key,'UTF8')) == sha256(raw) de node:crypto (hex).
UPDATE public.consumer_api_keys
SET api_key_hash = encode(sha256(convert_to(api_key, 'UTF8')), 'hex'),
    api_key_prefix = left(api_key, 15)
WHERE api_key IS NOT NULL
  AND api_key <> ''
  AND (api_key_hash IS NULL OR api_key_prefix IS NULL);

-- 3. Índice único sobre el hash (las keys planas son únicas → hashes únicos).
--    Partial: permite filas legacy sin backfill si las hubiera.
CREATE UNIQUE INDEX IF NOT EXISTS consumer_api_keys_api_key_hash_key
  ON public.consumer_api_keys(api_key_hash)
  WHERE api_key_hash IS NOT NULL;

-- 4. Índice de lookup para findByApiKey (hash).
CREATE INDEX IF NOT EXISTS idx_consumer_api_keys_api_key_hash
  ON public.consumer_api_keys(api_key_hash);

-- 5. Las keys nuevas ya no escriben el valor plano: la columna pasa a ser
--    nullable. Postgres permite múltiples NULL en una columna UNIQUE, así que
--    multi-key por usuario/RAG sigue funcionando sin la restricción.
ALTER TABLE public.consumer_api_keys ALTER COLUMN api_key DROP NOT NULL;
