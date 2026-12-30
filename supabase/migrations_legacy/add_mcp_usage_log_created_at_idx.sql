-- =====================================================================
-- Migration: add_mcp_usage_log_created_at_idx
-- Agrega índice B-Tree sobre created_at en mcp_usage_log para optimizar
-- las consultas de purga automatizada y truncado de payloads por antigüedad.
-- =====================================================================

CREATE INDEX IF NOT EXISTS idx_mcp_usage_log_created_at 
ON public.mcp_usage_log(created_at);
