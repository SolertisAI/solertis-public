-- ============================================================
-- Migration: add_unique_index_rag_configs
-- Agrega un índice ÚNICO en rag_configs(rag_id) para prevenir
-- duplicados y habilitar UPSERT nativo con ON CONFLICT (rag_id).
-- ============================================================

CREATE UNIQUE INDEX IF NOT EXISTS idx_rag_configs_unique_rag_id
  ON public.rag_configs(rag_id);
