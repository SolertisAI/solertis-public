-- =============================================================================
-- Migration: 20261120_paypal_payments_security_hardening.sql
-- Endurecimiento de seguridad y permisos de `public.paypal_payments`.
--
-- Corrige el error 42501 ("permission denied for table paypal_payments") para
-- `service_role` detectado en auditoría de producción, activa RLS y revoca
-- cualquier acceso directo desde `anon` / `authenticated`.
-- Idempotente: puede re-ejecutarse sin error.
-- =============================================================================

DO $$
BEGIN
  IF to_regclass('public.paypal_payments') IS NOT NULL THEN
    -- 1. Activar Row Level Security y restringir acceso exclusivamente a service_role
    ALTER TABLE public.paypal_payments ENABLE ROW LEVEL SECURITY;
    REVOKE ALL ON TABLE public.paypal_payments FROM PUBLIC, anon, authenticated;
    GRANT ALL ON TABLE public.paypal_payments TO service_role;

    -- 2. Integridad de montos y estados
    IF NOT EXISTS (
      SELECT 1 FROM pg_constraint WHERE conname = 'paypal_payments_amount_positive_chk'
    ) THEN
      ALTER TABLE public.paypal_payments
        ADD CONSTRAINT paypal_payments_amount_positive_chk CHECK (amount > 0);
    END IF;

    IF NOT EXISTS (
      SELECT 1 FROM pg_constraint WHERE conname = 'paypal_payments_status_valid_chk'
    ) THEN
      ALTER TABLE public.paypal_payments
        ADD CONSTRAINT paypal_payments_status_valid_chk
        CHECK (status IN ('CREATED', 'CAPTURING', 'CAPTURED', 'FAILED'));
    END IF;

    RAISE NOTICE 'Endurecimiento aplicado a public.paypal_payments.';
  ELSE
    RAISE NOTICE 'public.paypal_payments no existe; omitiendo.';
  END IF;
END $$;
