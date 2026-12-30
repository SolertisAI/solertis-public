-- Migración M2: RPC batch idempotente para inserción de señales en utility_signals
-- Elimina el round-trip N+1 ante PostgreSQL 42P10 por el índice único parcial
-- uq_utility_signals_obs_item_key y preserva 23505 en uq_utility_signals_user_feedback (CU16).

CREATE OR REPLACE FUNCTION public.atomic_upsert_utility_signals(p_signals jsonb)
RETURNS SETOF public.utility_signals
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
BEGIN
  IF p_signals IS NULL
     OR jsonb_typeof(p_signals) <> 'array'
     OR jsonb_array_length(p_signals) = 0 THEN
    RETURN;
  END IF;

  RETURN QUERY
  INSERT INTO public.utility_signals (
    id,
    observation_id,
    rag_id,
    user_id,
    item_id,
    item_type,
    signal_key,
    polarity,
    weight,
    source,
    created_at
  )
  SELECT
    COALESCE(r.id, gen_random_uuid()),
    r.observation_id,
    r.rag_id,
    r.user_id,
    r.item_id,
    r.item_type,
    r.signal_key,
    r.polarity,
    COALESCE(r.weight, 0.0),
    r.source,
    COALESCE(r.created_at, now())
  FROM jsonb_to_recordset(p_signals) AS r(
    id uuid,
    observation_id uuid,
    rag_id text,
    user_id uuid,
    item_id text,
    item_type text,
    signal_key text,
    polarity text,
    weight numeric(4,3),
    source text,
    created_at timestamptz
  )
  ON CONFLICT (observation_id, item_type, item_id, signal_key)
    WHERE observation_id IS NOT NULL
  DO NOTHING
  RETURNING *;
END;
$$;

REVOKE ALL ON FUNCTION public.atomic_upsert_utility_signals(jsonb) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.atomic_upsert_utility_signals(jsonb) TO service_role;
