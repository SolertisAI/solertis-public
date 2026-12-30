-- Migración: agregar columna mid_mapping a rag_configs
ALTER TABLE rag_configs
ADD COLUMN IF NOT EXISTS mid_mapping JSONB DEFAULT '{}'::JSONB;

-- Índice GIN para búsquedas dentro del JSONB (opcional para el MVP)
-- CREATE INDEX IF NOT EXISTS idx_rag_configs_mid_mapping ON rag_configs USING GIN (mid_mapping);

COMMENT ON COLUMN rag_configs.mid_mapping IS
  'Mapeo MID→nombre real para el sistema ARoG. Persiste el estado de los identificadores abstractos entre ingestas.';
