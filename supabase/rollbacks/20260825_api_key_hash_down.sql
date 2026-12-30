-- =====================================================================
-- Migration DOWN (manual): 20260825_api_key_hash_down
--
-- ADVERTENCIA: artefacto manual — la CLI de Supabase no ejecuta `_down` solo.
-- Revertir T3 implica volver a almacenar keys en claro:
--
--   1. Las keys creadas DESPUÉS de la migración UP NO tienen valor plano
--      (`api_key IS NULL`): su valor en claro nunca se persistió y no es
--      recuperable desde la BD. Antes de restaurar NOT NULL hay que decidir:
--      purgar esas filas (DELETE) o dejarlas con NULL (no aptas para el
--      esquema plano). El DELETE se incluye a continuación con ese fin.
--   2. Restaurar la columna `api_key` con NOT NULL y su índice UNIQUE.
-- =====================================================================

-- 1. Eliminar keys sin valor plano (creadas bajo el esquema hash-only).
--    (Comentar esta línea si se prefiere conservarlas con NULL.)
DELETE FROM public.consumer_api_keys WHERE api_key IS NULL;

-- 2. Restaurar NOT NULL sobre el valor plano.
ALTER TABLE public.consumer_api_keys ALTER COLUMN api_key SET NOT NULL;

-- 3. Restaurar la restricción UNIQUE original si no existe.
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'consumer_api_keys_api_key_key'
  ) THEN
    ALTER TABLE public.consumer_api_keys
      ADD CONSTRAINT consumer_api_keys_api_key_key UNIQUE (api_key);
  END IF;
END $$;

-- 4. Quitar las columnas nuevas e índices.
DROP INDEX IF EXISTS idx_consumer_api_keys_api_key_hash;
DROP INDEX IF EXISTS consumer_api_keys_api_key_hash_key;
ALTER TABLE public.consumer_api_keys DROP COLUMN IF EXISTS api_key_prefix;
ALTER TABLE public.consumer_api_keys DROP COLUMN IF EXISTS api_key_hash;
