-- =============================================================================
-- Migration: 20261120_create_pending_badges.sql
-- Persistencia en BD para insignias reservadas por correo electrónico antes
-- del registro de cuenta (usado por BadgeService.reserveBadgeByEmail /
-- claimPendingBadgesByEmail).
--
-- Incluye RLS habilitado y acceso exclusivo a `service_role`.
-- Idempotente: puede re-ejecutarse sin error.
-- =============================================================================

CREATE TABLE IF NOT EXISTS public.pending_badges (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  email TEXT NOT NULL,
  badge_type TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT pending_badges_email_badge_unique UNIQUE (email, badge_type)
);

CREATE INDEX IF NOT EXISTS idx_pending_badges_email ON public.pending_badges(email);

ALTER TABLE public.pending_badges ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.pending_badges FROM PUBLIC, anon, authenticated;
GRANT ALL ON TABLE public.pending_badges TO service_role;
