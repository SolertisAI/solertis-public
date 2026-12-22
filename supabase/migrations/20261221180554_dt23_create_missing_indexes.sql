-- ============================================================================
-- Migration: 20261221180554_dt23_create_missing_indexes.sql
-- Aplicada en Supabase LIVE (YOUR_SUPABASE_PROJECT_REF) vía MCP apply_migration.
-- Todos los 6 índices verificados con indisvalid = true / indisready = true.
--
-- Nota: los 5 DROP INDEX redundantes (idx_escrow_holds_status_expires,
-- idx_transactions_user_id, idx_transactions_unique_factory_charge,
-- idx_evaluation_results_polymorphic, idx_script_votes_script_id) quedaron
-- listos en `perf/pg-bench/06_dt23_drop_redundant_live.sql` para ejecutar en el
-- SQL Editor de Supabase (el cliente MCP CLI falla al deserializar el prompt
-- `confirm_destructive` de DROP INDEX).
-- ============================================================================

CREATE INDEX IF NOT EXISTS idx_job_queue_rag_type_active
  ON public.job_queue (rag_id, type, status)
  WHERE status IN ('created', 'processing');

CREATE INDEX IF NOT EXISTS idx_rag_sync_outbox_source_status
  ON public.rag_sync_outbox (data_source_id, status);

CREATE INDEX IF NOT EXISTS idx_data_sources_uploading_updated
  ON public.data_sources (status, updated_at)
  WHERE status = 'uploading';

CREATE INDEX IF NOT EXISTS idx_graph_pruning_commands_rag_created_active
  ON public.graph_pruning_commands (rag_id, created_at DESC)
  WHERE status IN ('suggested', 'executed');

CREATE INDEX IF NOT EXISTS idx_escrow_holds_held_expires
  ON public.escrow_holds (status, expires_at)
  WHERE status = 'held';

CREATE INDEX IF NOT EXISTS idx_discussion_votes_discussion_id
  ON public.discussion_votes (discussion_id);

ANALYZE public.job_queue,
        public.rag_sync_outbox,
        public.data_sources,
        public.graph_pruning_commands,
        public.escrow_holds,
        public.discussion_votes;
