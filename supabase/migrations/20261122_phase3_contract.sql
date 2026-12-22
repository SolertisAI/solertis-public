-- ============================================================================
-- Migration: 20261122_phase3_contract.sql
-- Phase 7 (BD Fase 3 — Contract): Constraints Estrictos, Append-Only Ledger y
--           Nulificación de Secretos en Texto Plano (Post-Deploy)
--
-- Referencias:
--   - D_Entidad_Relacion_Refactorizado.md (§2.2, §3.2, §6, §7 Fase 3 Contract)
--   - Plan_Implementacion_Refactorizacion.md (Fase 7)
--
-- ADVERTENCIA EXPAND-AND-CONTRACT:
--   NO ejecutar esta migración hasta que:
--   1. Backend y Frontend de Fase 6 lleven 24–48h estables en producción.
--   2. Se haya ejecutado el backfill de secretos:
--        node backend/scripts/phase7_backfill_secrets.js --commit
--   3. Se haya confirmado que atomic_mcp_payout (Fase 1c) está activo en LIVE
--      y que el tráfico legacy de UPDATE transactions (CU08 pre-Fase 4) es 0.
-- ============================================================================

-- ============================================================================
-- PARTE 1: PRE-FLIGHT SAFETY GUARD (Aborta si falta backfill o hay duplicados)
-- ============================================================================
DO $$
DECLARE
    v_unhashed_keys BIGINT;
    v_unencrypted_tools BIGINT;
    v_dup_signals BIGINT;
BEGIN
    -- 1.1 Verificar que ninguna API key en claro carezca de api_key_hash
    SELECT COUNT(*)
      INTO v_unhashed_keys
      FROM public.consumer_api_keys
     WHERE api_key IS NOT NULL
       AND btrim(api_key) <> ''
       AND api_key_hash IS NULL;

    IF v_unhashed_keys > 0 THEN
        RAISE EXCEPTION
            'PHASE 7 ABORTED: consumer_api_keys has % row(s) with plaintext api_key and api_key_hash IS NULL. Run `node backend/scripts/phase7_backfill_secrets.js --commit` first.',
            v_unhashed_keys;
    END IF;

    -- 1.2 Verificar que ninguna tool con headers no vacíos carezca de headers_enc
    SELECT COUNT(*)
      INTO v_unencrypted_tools
      FROM public.tools
     WHERE headers IS NOT NULL
       AND headers <> '{}'::jsonb
       AND headers <> 'null'::jsonb
       AND NOT (jsonb_typeof(headers) = 'string' AND btrim(headers #>> '{}') = '')
       AND headers_enc IS NULL;

    IF v_unencrypted_tools > 0 THEN
        RAISE EXCEPTION
            'PHASE 7 ABORTED: tools has % row(s) with non-empty plaintext headers and headers_enc IS NULL. Run `node backend/scripts/phase7_backfill_secrets.js --commit` first.',
            v_unencrypted_tools;
    END IF;

    -- 1.3 Verificar ausencia de duplicados en utility_signals antes del índice UNIQUE
    SELECT COUNT(*)
      INTO v_dup_signals
      FROM (
          SELECT observation_id, item_type, item_id, signal_key
            FROM public.utility_signals
           WHERE observation_id IS NOT NULL
           GROUP BY observation_id, item_type, item_id, signal_key
          HAVING COUNT(*) > 1
      ) dup;

    IF v_dup_signals > 0 THEN
        RAISE EXCEPTION
            'PHASE 7 ABORTED: utility_signals has % duplicate (observation_id, item_type, item_id, signal_key) group(s). Deduplicate before creating uq_utility_signals_obs_item_key.',
            v_dup_signals;
    END IF;
END $$;

-- ============================================================================
-- PARTE 2: TRIGGER APPEND-ONLY EN public.transactions (Inmutabilidad Contable)
-- ============================================================================
CREATE OR REPLACE FUNCTION public.prevent_transactions_mutation()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
BEGIN
    RAISE EXCEPTION 'transactions is append-only: % operations are forbidden', TG_OP
        USING ERRCODE = '42501';
END;
$$;

REVOKE ALL ON FUNCTION public.prevent_transactions_mutation() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS trg_transactions_append_only ON public.transactions;
CREATE TRIGGER trg_transactions_append_only
    BEFORE UPDATE OR DELETE ON public.transactions
    FOR EACH ROW
    EXECUTE FUNCTION public.prevent_transactions_mutation();

-- ============================================================================
-- PARTE 3: ÍNDICE ÚNICO PARCIAL EN public.utility_signals (CU06 Idempotencia)
-- ============================================================================
-- Nota: SignalRepository.createBatch ya utiliza ON CONFLICT DO NOTHING (Fase 5).
-- Para ejecución sin bloqueo en tablas muy grandes, puede ejecutarse fuera de
-- transacción con CREATE UNIQUE INDEX CONCURRENTLY IF NOT EXISTS.
CREATE UNIQUE INDEX IF NOT EXISTS uq_utility_signals_obs_item_key
    ON public.utility_signals (observation_id, item_type, item_id, signal_key)
    WHERE observation_id IS NOT NULL;

-- ============================================================================
-- PARTE 4: NULIFICACIÓN DE SECRETOS EN TEXTO PLANO (Idempotente)
-- ============================================================================
UPDATE public.consumer_api_keys
   SET api_key = NULL
 WHERE api_key IS NOT NULL
   AND api_key_hash IS NOT NULL;

UPDATE public.tools
   SET headers = NULL
 WHERE headers IS NOT NULL
   AND (
       headers_enc IS NOT NULL
       OR headers = '{}'::jsonb
       OR headers = 'null'::jsonb
       OR (jsonb_typeof(headers) = 'string' AND btrim(headers #>> '{}') = '')
   );

-- ============================================================================
-- PARTE 5 (OPCIONAL — POST-VERIFICACIÓN FINAL): RETIRO FÍSICO DE COLUMNAS
-- ============================================================================
-- Ejecutar solo tras confirmar 0 lecturas de columnas legacy durante 24–48h
-- adicionales después de la nulificación anterior:
--
--   ALTER TABLE public.consumer_api_keys DROP COLUMN IF EXISTS api_key;
--   DROP INDEX IF EXISTS public.consumer_api_keys_api_key_key;
--   ALTER TABLE public.tools DROP COLUMN IF EXISTS headers;

-- ============================================================================
-- PARTE 6 (MANUAL EN NEO4J AURADB): CONSTRAINT DE DEDUPLICACIÓN DT4 (CU02)
-- ============================================================================
-- Ejecutar en Neo4j AuraDB Browser / Cypher Shell tras backfill de content_hash.
--
-- NOTA DE RECONCILIACIÓN (:Dato vs :DatoRAG):
--   El código real de producción (`Neo4jHelper.js`, `SqlIngestionService.js`,
--   `PruneGraphCommand.js`) y `D_Entidad_Relacion_Refactorizado.md` (§2.2, §8)
--   utilizan el label `:Dato`, mientras que algunos borradores tempranos
--   mencionaban `:DatoRAG`. Verificar labels activos con `CALL db.labels()`
--   antes de aplicar el constraint correspondiente:
--
--   -- Si AuraDB usa `:Dato` (label activo en producción):
--   -- CREATE CONSTRAINT dato_rag_hash_unique IF NOT EXISTS FOR (d:Dato) REQUIRE (d.rag_id, d.content_hash) IS UNIQUE;
--
--   -- Si AuraDB usa `:DatoRAG`:
--   -- CREATE CONSTRAINT dato_rag_hash_unique IF NOT EXISTS FOR (d:DatoRAG) REQUIRE (d.rag_id, d.content_hash) IS UNIQUE;
