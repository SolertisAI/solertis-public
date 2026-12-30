-- Elimina todos los rag_nodes sin creador asignado (creator_id IS NULL)
-- y agrega una constraint NOT NULL para evitar que vuelva a ocurrir.

BEGIN;

-- 1. Eliminar rag_nodes huérfanos
DELETE FROM public.rag_nodes WHERE creator_id IS NULL;

-- 2. Agregar NOT NULL constraint a creator_id
--    (solo si no existe ya)
DO $$
BEGIN
    IF NOT EXISTS (
        SELECT 1
        FROM information_schema.columns
        WHERE table_schema = 'public'
          AND table_name = 'rag_nodes'
          AND column_name = 'creator_id'
          AND is_nullable = 'NO'
    ) THEN
        ALTER TABLE public.rag_nodes ALTER COLUMN creator_id SET NOT NULL;
    END IF;
END $$;

COMMIT;
