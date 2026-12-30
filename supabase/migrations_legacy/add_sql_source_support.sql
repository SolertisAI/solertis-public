-- =============================================================================
-- Migration: add_sql_source_support
-- Description: Agrega la columna de tipo a data_sources y crea la tabla
--              sql_source_configs para ingesta segura de base de datos relacionales.
-- Date: 2026-07-03
-- =============================================================================

-- 1. Re-agregar columna type a data_sources
ALTER TABLE public.data_sources
  ADD COLUMN IF NOT EXISTS type TEXT DEFAULT 'static_file' CHECK (type IN ('static_file', 'sql_db'));

-- 2. Crear tabla sql_source_configs
CREATE TABLE IF NOT EXISTS public.sql_source_configs (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    data_source_id UUID REFERENCES public.data_sources(id) ON DELETE CASCADE,
    db_type TEXT NOT NULL DEFAULT 'postgresql',
    connection_string_enc TEXT NOT NULL,
    tables_to_ingest JSONB NOT NULL DEFAULT '[]'::jsonb,
    column_mapping JSONB DEFAULT NULL,
    ingestion_status TEXT NOT NULL DEFAULT 'pending' CHECK (ingestion_status IN ('pending', 'ingesting', 'ingested', 'failed', 'consolidated', 'rejected')),
    last_error TEXT DEFAULT NULL,
    last_ingested_at TIMESTAMP WITH TIME ZONE DEFAULT NULL,
    last_ingested_vector_ids JSONB DEFAULT '[]'::jsonb,
    created_at TIMESTAMP WITH TIME ZONE DEFAULT timezone('utc'::text, now()) NOT NULL
);

-- 3. Crear índice para búsquedas rápidas
CREATE INDEX IF NOT EXISTS idx_sql_source_configs_data_source_id ON public.sql_source_configs(data_source_id);

-- 4. Otorgar permisos
GRANT ALL ON TABLE public.sql_source_configs TO postgres;
GRANT ALL ON TABLE public.sql_source_configs TO service_role;
GRANT ALL ON TABLE public.sql_source_configs TO authenticated;
GRANT ALL ON TABLE public.sql_source_configs TO anon;
