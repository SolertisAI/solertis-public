-- ============================================================================
-- Fase 2 (D16): RPC Unificada de Retención Operativa Anti-500 MB
-- Compatible con Expand-and-Contract (100% aditivo / idempotente)
--
-- Alcance exclusivo de tablas operativas/efímeras (NUNCA toca tablas
-- financieras ni de auditoría inmutable: transactions, escrow_holds,
-- audit_logs, paypal_payments, campaign_settlement_ledger).
-- ============================================================================

CREATE OR REPLACE FUNCTION public.purge_expired_operational_data(
  p_batch_size integer DEFAULT 500
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_limit integer;
  v_job_queue_completed_deleted integer := 0;
  v_job_queue_failed_deleted integer := 0;
  v_mcp_sessions_deleted integer := 0;
  v_notifications_deleted integer := 0;
  v_api_key_usage_logs_deleted integer := 0;
  v_pending_knowledge_items_deleted integer := 0;
  v_mcp_security_audit_log_deleted integer := 0;
  v_mcp_usage_log_truncated integer := 0;
  v_mcp_usage_log_deleted integer := 0;
  v_observation_records_truncated integer := 0;
  v_observation_records_deleted integer := 0;
  v_total_affected integer := 0;
BEGIN
  v_limit := LEAST(GREATEST(COALESCE(p_batch_size, 500), 1), 5000);

  -- 1a. job_queue: completados > 7 días
  DELETE FROM public.job_queue
  WHERE ctid IN (
    SELECT ctid
    FROM public.job_queue
    WHERE status = 'completed'
      AND COALESCE(completed_at, created_at) < NOW() - INTERVAL '7 days'
    LIMIT v_limit
  );
  GET DIAGNOSTICS v_job_queue_completed_deleted = ROW_COUNT;

  -- 1b. job_queue: failed / cancelled > 30 días
  DELETE FROM public.job_queue
  WHERE ctid IN (
    SELECT ctid
    FROM public.job_queue
    WHERE status IN ('failed', 'cancelled')
      AND COALESCE(completed_at, created_at) < NOW() - INTERVAL '30 days'
    LIMIT v_limit
  );
  GET DIAGNOSTICS v_job_queue_failed_deleted = ROW_COUNT;

  -- 2. mcp_sessions: cerradas / expiradas > 7 días
  DELETE FROM public.mcp_sessions
  WHERE ctid IN (
    SELECT ctid
    FROM public.mcp_sessions
    WHERE status IN ('closed', 'expired')
      AND COALESCE(expires_at, created_at) < NOW() - INTERVAL '7 days'
    LIMIT v_limit
  );
  GET DIAGNOSTICS v_mcp_sessions_deleted = ROW_COUNT;

  -- 3. notifications: leídas > 30 días
  DELETE FROM public.notifications
  WHERE ctid IN (
    SELECT ctid
    FROM public.notifications
    WHERE read_at IS NOT NULL
      AND read_at < NOW() - INTERVAL '30 days'
    LIMIT v_limit
  );
  GET DIAGNOSTICS v_notifications_deleted = ROW_COUNT;

  -- 4. api_key_usage_logs: > 30 días
  DELETE FROM public.api_key_usage_logs
  WHERE ctid IN (
    SELECT ctid
    FROM public.api_key_usage_logs
    WHERE created_at < NOW() - INTERVAL '30 days'
    LIMIT v_limit
  );
  GET DIAGNOSTICS v_api_key_usage_logs_deleted = ROW_COUNT;

  -- 5. pending_knowledge_items: discarded > 30 días
  DELETE FROM public.pending_knowledge_items
  WHERE ctid IN (
    SELECT ctid
    FROM public.pending_knowledge_items
    WHERE status = 'discarded'
      AND created_at < NOW() - INTERVAL '30 days'
    LIMIT v_limit
  );
  GET DIAGNOSTICS v_pending_knowledge_items_deleted = ROW_COUNT;

  -- 6. mcp_security_audit_log: > 90 días
  DELETE FROM public.mcp_security_audit_log
  WHERE ctid IN (
    SELECT ctid
    FROM public.mcp_security_audit_log
    WHERE created_at < NOW() - INTERVAL '90 days'
    LIMIT v_limit
  );
  GET DIAGNOSTICS v_mcp_security_audit_log_deleted = ROW_COUNT;

  -- 7a. mcp_usage_log: truncar payloads pesados > 7 días
  UPDATE public.mcp_usage_log
  SET input_json = NULL,
      output_json = NULL
  WHERE ctid IN (
    SELECT ctid
    FROM public.mcp_usage_log
    WHERE created_at < NOW() - INTERVAL '7 days'
      AND (input_json IS NOT NULL OR output_json IS NOT NULL)
    LIMIT v_limit
  );
  GET DIAGNOSTICS v_mcp_usage_log_truncated = ROW_COUNT;

  -- 7b. mcp_usage_log: purga física TTL unificado 60 días (preserva pending)
  DELETE FROM public.mcp_usage_log
  WHERE ctid IN (
    SELECT ctid
    FROM public.mcp_usage_log
    WHERE created_at < NOW() - INTERVAL '60 days'
      AND status <> 'pending'
    LIMIT v_limit
  );
  GET DIAGNOSTICS v_mcp_usage_log_deleted = ROW_COUNT;

  -- 8a. observation_records: truncar payload a NULL > 7 días (NUNCA '{}'::jsonb)
  UPDATE public.observation_records
  SET payload = NULL
  WHERE ctid IN (
    SELECT ctid
    FROM public.observation_records
    WHERE created_at < NOW() - INTERVAL '7 days'
      AND payload IS NOT NULL
    LIMIT v_limit
  );
  GET DIAGNOSTICS v_observation_records_truncated = ROW_COUNT;

  -- 8b. observation_records: purga física > 90 días
  DELETE FROM public.observation_records
  WHERE ctid IN (
    SELECT ctid
    FROM public.observation_records
    WHERE created_at < NOW() - INTERVAL '90 days'
    LIMIT v_limit
  );
  GET DIAGNOSTICS v_observation_records_deleted = ROW_COUNT;

  v_total_affected :=
    v_job_queue_completed_deleted
    + v_job_queue_failed_deleted
    + v_mcp_sessions_deleted
    + v_notifications_deleted
    + v_api_key_usage_logs_deleted
    + v_pending_knowledge_items_deleted
    + v_mcp_security_audit_log_deleted
    + v_mcp_usage_log_truncated
    + v_mcp_usage_log_deleted
    + v_observation_records_truncated
    + v_observation_records_deleted;

  RETURN jsonb_build_object(
    'job_queue_completed_deleted', v_job_queue_completed_deleted,
    'job_queue_failed_deleted', v_job_queue_failed_deleted,
    'mcp_sessions_deleted', v_mcp_sessions_deleted,
    'notifications_deleted', v_notifications_deleted,
    'api_key_usage_logs_deleted', v_api_key_usage_logs_deleted,
    'pending_knowledge_items_deleted', v_pending_knowledge_items_deleted,
    'mcp_security_audit_log_deleted', v_mcp_security_audit_log_deleted,
    'mcp_usage_log_truncated', v_mcp_usage_log_truncated,
    'mcp_usage_log_deleted', v_mcp_usage_log_deleted,
    'observation_records_truncated', v_observation_records_truncated,
    'observation_records_deleted', v_observation_records_deleted,
    'total_affected', v_total_affected,
    'batch_size', v_limit
  );
END;
$$;

REVOKE ALL ON FUNCTION public.purge_expired_operational_data(integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.purge_expired_operational_data(integer) TO service_role;
