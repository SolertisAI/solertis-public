-- Migración DOWN: Idempotente
ALTER TABLE public.consumer_api_keys DROP CONSTRAINT IF EXISTS check_consumer_api_keys_provider_name;
ALTER TABLE public.consumer_api_keys DROP COLUMN IF EXISTS provider_name;
ALTER TABLE public.consumer_api_keys DROP COLUMN IF EXISTS provider_api_key_encrypted;
ALTER TABLE public.escrow_holds DROP COLUMN IF EXISTS amount_cents;

DROP FUNCTION IF EXISTS atomic_deduct_credits(UUID, NUMERIC);
DROP FUNCTION IF EXISTS atomic_refund_credits(UUID, NUMERIC);
