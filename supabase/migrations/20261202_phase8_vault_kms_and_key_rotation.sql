-- ============================================================================
-- Migración Fase 8 (Cierre DT2): Envelope Encryption sobre Supabase Vault KMS
-- y Registro Versionado de Data Encryption Keys (DEKs)
-- ============================================================================
-- Propósito:
--   1. Almacenar las llaves de cifrado de datos (DEKs: v1, v2, ...) dentro de
--      `vault.secrets` (`supabase_vault`), cifradas en reposo mediante la Root Key
--      (KEK AEAD) gestionada externamente por la infraestructura KMS de Supabase.
--   2. Registrar el ciclo de vida de cada versión (`active`, `decrypt_only`, `retired`)
--      en `public.encryption_key_registry` con 100% RLS y acceso exclusivo `service_role`.
--   3. Exponer RPCs endurecidas (`SECURITY DEFINER` + `SET search_path = public, pg_temp`)
--      restringidas únicamente a `service_role` para registrar/rotar DEKs y cargar el
--      keyring en memoria del backend.
-- ============================================================================

CREATE EXTENSION IF NOT EXISTS supabase_vault WITH SCHEMA vault;

CREATE TABLE IF NOT EXISTS public.encryption_key_registry (
    key_version TEXT PRIMARY KEY CHECK (key_version ~ '^v[0-9]+$'),
    version_num SMALLINT NOT NULL UNIQUE CHECK (version_num >= 1),
    vault_secret_id UUID NOT NULL,
    status TEXT NOT NULL CHECK (status IN ('active', 'decrypt_only', 'retired')),
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    rotated_at TIMESTAMPTZ,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- Garantizar a nivel SQL que a lo sumo exista 1 versión 'active' simultáneamente
CREATE UNIQUE INDEX IF NOT EXISTS uq_encryption_key_registry_single_active
    ON public.encryption_key_registry ((status))
    WHERE status = 'active';

ALTER TABLE public.encryption_key_registry ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON public.encryption_key_registry FROM PUBLIC, anon, authenticated;
GRANT ALL ON public.encryption_key_registry TO service_role;

-- ----------------------------------------------------------------------------
-- RPC 1: vault_register_dek
-- Registra o actualiza una DEK (64 hex chars = 32 bytes AES-256) en vault.secrets
-- y sincroniza su estado en public.encryption_key_registry.
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.vault_register_dek(
    p_key_version TEXT,
    p_hex_key TEXT,
    p_make_active BOOLEAN DEFAULT TRUE
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
    v_version TEXT := lower(btrim(COALESCE(p_key_version, '')));
    v_hex TEXT := btrim(COALESCE(p_hex_key, ''));
    v_version_num SMALLINT;
    v_secret_name TEXT;
    v_existing_secret_id UUID;
    v_vault_id UUID;
    v_target_status TEXT;
BEGIN
    IF v_version !~ '^v[0-9]+$' THEN
        RAISE EXCEPTION 'INVALID_KEY_VERSION: expected format v1, v2, ... (got %)', v_version;
    END IF;

    IF v_hex !~ '^[0-9a-fA-F]{64,}$' THEN
        RAISE EXCEPTION 'INVALID_HEX_KEY: expected at least 64 hex characters (32 bytes)';
    END IF;

    v_version_num := substring(v_version FROM 2)::SMALLINT;
    v_secret_name := 'solertis_dek_' || v_version;

    -- Buscar si ya existe el secreto en vault.secrets o en el registro
    SELECT r.vault_secret_id
      INTO v_existing_secret_id
      FROM public.encryption_key_registry r
     WHERE r.key_version = v_version;

    IF v_existing_secret_id IS NULL THEN
        SELECT s.id
          INTO v_existing_secret_id
          FROM vault.secrets s
         WHERE s.name = v_secret_name
         LIMIT 1;
    END IF;

    IF v_existing_secret_id IS NOT NULL THEN
        PERFORM vault.update_secret(
            v_existing_secret_id,
            v_hex,
            v_secret_name,
            'Solertis AES-256-GCM DEK (' || v_version || ') managed via Envelope Encryption'
        );
        v_vault_id := v_existing_secret_id;
    ELSE
        v_vault_id := vault.create_secret(
            v_hex,
            v_secret_name,
            'Solertis AES-256-GCM DEK (' || v_version || ') managed via Envelope Encryption'
        );
    END IF;

    IF p_make_active THEN
        UPDATE public.encryption_key_registry
           SET status = 'decrypt_only',
               rotated_at = COALESCE(rotated_at, NOW()),
               updated_at = NOW()
         WHERE status = 'active'
           AND key_version <> v_version;
        v_target_status := 'active';
    ELSE
        v_target_status := 'decrypt_only';
    END IF;

    INSERT INTO public.encryption_key_registry (
        key_version,
        version_num,
        vault_secret_id,
        status,
        updated_at
    )
    VALUES (
        v_version,
        v_version_num,
        v_vault_id,
        v_target_status,
        NOW()
    )
    ON CONFLICT (key_version) DO UPDATE
       SET vault_secret_id = EXCLUDED.vault_secret_id,
           status = EXCLUDED.status,
           updated_at = NOW();

    RETURN jsonb_build_object(
        'key_version', v_version,
        'version_num', v_version_num,
        'vault_secret_id', v_vault_id,
        'status', v_target_status
    );
END;
$$;

REVOKE ALL ON FUNCTION public.vault_register_dek(TEXT, TEXT, BOOLEAN) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.vault_register_dek(TEXT, TEXT, BOOLEAN) TO service_role;

-- ----------------------------------------------------------------------------
-- RPC 2: vault_load_keyring
-- Desencapsula en memoria las DEKs activas y de solo-lectura desde vault.decrypted_secrets
-- exclusivamente para el rol de backend `service_role`.
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.vault_load_keyring()
RETURNS TABLE (
    key_version TEXT,
    version_num SMALLINT,
    hex_key TEXT,
    status TEXT
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
BEGIN
    RETURN QUERY
    SELECT
        r.key_version,
        r.version_num,
        ds.decrypted_secret AS hex_key,
        r.status
      FROM public.encryption_key_registry r
      JOIN vault.decrypted_secrets ds
        ON ds.id = r.vault_secret_id
     WHERE r.status IN ('active', 'decrypt_only')
     ORDER BY r.version_num ASC;
END;
$$;

REVOKE ALL ON FUNCTION public.vault_load_keyring() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.vault_load_keyring() TO service_role;
