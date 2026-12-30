-- ============================================================================
-- Fix: Grant service_role privileges on Phase 1a additive tables
-- Detected during live authenticated browser E2E testing:
-- 8 tables created in 20261122_phase1a_expand_tables_and_columns.sql had
-- RLS policies for service_role but lacked table-level GRANTs to service_role.
-- ============================================================================

GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE
  public.api_key_usage_logs,
  public.campaign_settlement_ledger,
  public.chat_messages,
  public.chat_sessions,
  public.graph_pruning_commands,
  public.mcp_security_audit_log,
  public.notifications,
  public.rag_chunk_hashes
TO service_role;
