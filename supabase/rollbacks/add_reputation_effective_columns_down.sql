-- =====================================================================
-- Migration DOWN (manual): add_reputation_effective_columns_down
--
-- Revierte P3.1 (§3.6#2): elimina los conteos efectivos ponderados por
-- reputación anti-troleo (pos_effective / neg_effective).
--
-- ADVERTENCIA: artefacto manual — la CLI de Supabase no ejecuta `_down` solo.
-- Este DROP revierte SOLO la base. Para volver al estado previo a P3.1 también
-- hay que revertir el código, porque `UtilityLedgerRepository.FIELDS` sigue
-- incluyendo `pos_effective/neg_effective` y `recountQuorum`/`decideForEntry`
-- las referencian:
--
--   - backend/repositories/UtilityLedgerRepository.js  (FIELDS)
--   - backend/repositories/SignalRepository.js         (aggregateByItem)
--   - backend/services/UtilityLedgerService.js         (recountQuorum / decideForEntry)
--
-- Si se aplica este DROP sin revertir el código, el flujo `consolidate`
-- volverá a fallar con "column ... does not exist".
-- =====================================================================

ALTER TABLE public.utility_ledger_entries DROP COLUMN IF EXISTS pos_effective;
ALTER TABLE public.utility_ledger_entries DROP COLUMN IF EXISTS neg_effective;
