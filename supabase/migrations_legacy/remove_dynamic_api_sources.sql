-- =============================================================================
-- Migration: remove_dynamic_api_sources
-- Description: Elimina columnas de "Fuentes Dinámicas (APIs)" del esquema.
--              Con MCP integrado, las fuentes dinámicas ya no son necesarias.
-- Date: 2026-07-02
-- =============================================================================

-- 1. Eliminar columna source_type de rag_nodes
ALTER TABLE public.rag_nodes
  DROP COLUMN IF EXISTS source_type;

-- 2. Eliminar columnas de fuentes dinámicas de data_sources
ALTER TABLE public.data_sources
  DROP COLUMN IF EXISTS type,
  DROP COLUMN IF EXISTS refresh_rate,
  DROP COLUMN IF EXISTS jinja_template;
