-- Migrar datos antes de dropear
UPDATE rag_nodes SET category = domain WHERE category IS NULL AND domain IS NOT NULL;
UPDATE rag_nodes SET visibility = CASE WHEN is_public THEN 'public'::text ELSE 'private'::text END WHERE visibility IS NULL;

-- Verificación pre-DROP
DO $$
DECLARE
  orphan_count integer;
BEGIN
  SELECT count(*) INTO orphan_count FROM rag_nodes
    WHERE visibility IS NULL;
  IF orphan_count > 0 THEN
    RAISE EXCEPTION 'Hay % rag_nodes sin visibility', orphan_count;
  END IF;
END $$;

ALTER TABLE rag_nodes
  DROP COLUMN IF EXISTS long_desc,
  DROP COLUMN IF EXISTS short_desc,
  DROP COLUMN IF EXISTS source_type,
  DROP COLUMN IF EXISTS api_url,
  DROP COLUMN IF EXISTS domain,
  DROP COLUMN IF EXISTS is_public,
  DROP COLUMN IF EXISTS metrics;
