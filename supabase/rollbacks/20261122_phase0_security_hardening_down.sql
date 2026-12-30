-- Rollback parcial de Fase 0 (NO recomendado en producción; solo referencia de auditoría).
-- Nota: no re-expone api_key_enc ni tesorería salvo rollback de emergencia explícito.
DROP POLICY IF EXISTS "rag_evaluation_models_service_policy" ON public.rag_evaluation_models;
DROP POLICY IF EXISTS "rag_evaluation_results_service_policy" ON public.rag_evaluation_results;
