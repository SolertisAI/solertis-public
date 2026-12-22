-- =====================================================================
-- P3.1 — reputación anti-troleo (§3.6#2): conteos efectivos ponderados.
-- Añade pos_effective / neg_effective a utility_ledger_entries para que el
-- quórum pondere por confianza del usuario (negativos de baja confianza
-- pierden poder; positivos siempre a peso 1.0).
-- Idempotente para despliegues existentes.
-- =====================================================================

ALTER TABLE public.utility_ledger_entries
  ADD COLUMN IF NOT EXISTS pos_effective NUMERIC(12,4) NOT NULL DEFAULT 0;

ALTER TABLE public.utility_ledger_entries
  ADD COLUMN IF NOT EXISTS neg_effective NUMERIC(12,4) NOT NULL DEFAULT 0;
