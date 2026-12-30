-- =============================================================================
-- fix_continuous_learning_table_grants.sql
--
-- MOTIVO: add_continuous_learning_tables.sql (ya aplicada) omitió los GRANT de
-- tabla, por lo que el backend (service_role) devolvía
--   "permission denied for table utility_decisions" (y el resto de las 6 tablas).
--
-- Este fix es idempotente (GRANT es repetible) y puede aplicarse solo, sobre la
-- base de datos ya migrada.
--
--   service_role  -> ALL  (el backend opera con esta role y salta RLS)
--   authenticated -> CRUD (las políticas RLS de owner/usuario restringen filas)
-- =============================================================================

GRANT ALL ON TABLE public.observation_records TO service_role;
GRANT ALL ON TABLE public.utility_signals TO service_role;
GRANT ALL ON TABLE public.utility_ledger_entries TO service_role;
GRANT ALL ON TABLE public.utility_decisions TO service_role;
GRANT ALL ON TABLE public.mcp_votes TO service_role;
GRANT ALL ON TABLE public.pending_knowledge_items TO service_role;

GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.observation_records TO authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.utility_signals TO authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.utility_ledger_entries TO authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.utility_decisions TO authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.mcp_votes TO authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.pending_knowledge_items TO authenticated;
