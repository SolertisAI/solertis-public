-- =====================================================================
-- Migration: add_continuous_learning_tables
-- Módulo de Adquisición de Aprendizaje Continuo — capa de datos (6 tablas).
--
-- Fuente de verdad de diseño: docs/continuous-learning-acquisition-technical/01-base-de-datos.md §2.
--
-- Convención: los UUID de item_id son referencias lógicas a chunk/vector/
-- concepto/skill/mcp (los items viven en Neo4j/Pinecone; Supabase guarda su
-- *estado*). `rag_id` sí es FK real a `rag_nodes.id` para heredar ownership
-- y cascada.
--
-- NOTA DE SEGURIDAD (no-negociable 3): ninguna de estas tablas contiene
-- columnas cifradas de rag_configs (neo4j_password_enc / pinecone_api_key_enc).
-- =====================================================================

-- =====================================================================
-- 2.0 Columna de opt-in del contribuidor (capa 3: autoreporte/recompensas)
-- =====================================================================
ALTER TABLE IF EXISTS public.users
    ADD COLUMN IF NOT EXISTS contributor_mode BOOLEAN NOT NULL DEFAULT false;

-- =====================================================================
-- 2.1 observation_records
-- =====================================================================
CREATE TABLE IF NOT EXISTS public.observation_records (
  id           UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  session_id   TEXT NOT NULL,
  rag_id       TEXT NOT NULL REFERENCES public.rag_nodes(id) ON DELETE CASCADE,
  entry_point  TEXT NOT NULL CHECK (entry_point IN ('chat_web','openai_compat','mcp_native')),
  user_id      UUID REFERENCES public.users(id) ON DELETE SET NULL,
  status       TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','processed','discarded')),
  payload      JSONB,
  verdicts     JSONB,
  created_at   TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_obs_rag_created ON public.observation_records(rag_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_obs_status_created ON public.observation_records(status, created_at);
CREATE INDEX IF NOT EXISTS idx_obs_session ON public.observation_records(session_id);

-- RLS: sin política SELECT para roles de app (solo service_role, que bypasea RLS).
ALTER TABLE public.observation_records ENABLE ROW LEVEL SECURITY;

-- =====================================================================
-- 2.2 utility_signals
-- =====================================================================
CREATE TABLE IF NOT EXISTS public.utility_signals (
  id             UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  observation_id UUID REFERENCES public.observation_records(id) ON DELETE CASCADE,
  rag_id         TEXT NOT NULL REFERENCES public.rag_nodes(id) ON DELETE CASCADE,
  user_id        UUID REFERENCES public.users(id) ON DELETE SET NULL,
  item_id        TEXT NOT NULL,
  item_type      TEXT NOT NULL CHECK (item_type IN ('chunk','vector','concept','skill','skillset','mcp','tool')),
  signal_key     TEXT NOT NULL CHECK (signal_key IN ('S1','S2','S3','S4','S5','S6','S7','S8','S9','S10','S11')),
  polarity       TEXT NOT NULL CHECK (polarity IN ('positive','negative','neutral')),
  weight         NUMERIC(4,3) NOT NULL DEFAULT 0.0,
  source         TEXT NOT NULL CHECK (source IN ('implicit','judge','user_declared','benchmark')),
  created_at     TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_signals_item ON public.utility_signals(rag_id, item_type, item_id);
CREATE INDEX IF NOT EXISTS idx_signals_obs ON public.utility_signals(observation_id);

ALTER TABLE public.utility_signals ENABLE ROW LEVEL SECURITY;

CREATE POLICY "owner_lee_signals" ON public.utility_signals FOR SELECT
  USING (rag_id IN (SELECT id FROM public.rag_nodes WHERE creator_id = auth.uid()));

-- =====================================================================
-- 2.3 utility_ledger_entries
-- =====================================================================
CREATE TABLE IF NOT EXISTS public.utility_ledger_entries (
  id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  rag_id          TEXT NOT NULL REFERENCES public.rag_nodes(id) ON DELETE CASCADE,
  item_id         TEXT NOT NULL,
  item_type       TEXT NOT NULL CHECK (item_type IN ('chunk','vector','concept','skill','skillset')),
  benchmark_state TEXT NOT NULL DEFAULT 'untested'
                    CHECK (benchmark_state IN ('benchmark-useful','benchmark-rejected','untested')),
  ux_state        TEXT NOT NULL DEFAULT 'untested'
                    CHECK (ux_state IN ('untested','flagged','confirmed','pruned')),
  pos_weighted    NUMERIC(12,4) NOT NULL DEFAULT 0,
  neg_weighted    NUMERIC(12,4) NOT NULL DEFAULT 0,
  pos_users       INTEGER NOT NULL DEFAULT 0,
  neg_users       INTEGER NOT NULL DEFAULT 0,
  pos_effective   NUMERIC(12,4) NOT NULL DEFAULT 0,
  neg_effective   NUMERIC(12,4) NOT NULL DEFAULT 0,
  last_signal_at  TIMESTAMPTZ,
  confidence      NUMERIC(5,4) NOT NULL DEFAULT 0.0,
  created_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (rag_id, item_type, item_id)
);

CREATE INDEX IF NOT EXISTS idx_ledger_rag_state ON public.utility_ledger_entries(rag_id, ux_state);
CREATE INDEX IF NOT EXISTS idx_ledger_benchmark ON public.utility_ledger_entries(rag_id, benchmark_state);

ALTER TABLE public.utility_ledger_entries ENABLE ROW LEVEL SECURITY;

CREATE POLICY "owner_lee_ledger" ON public.utility_ledger_entries FOR SELECT
  USING (rag_id IN (SELECT id FROM public.rag_nodes WHERE creator_id = auth.uid()));

-- =====================================================================
-- 2.4 utility_decisions (audit + ventana de deshacer)
-- =====================================================================
CREATE TABLE IF NOT EXISTS public.utility_decisions (
  id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  rag_id          TEXT NOT NULL REFERENCES public.rag_nodes(id) ON DELETE CASCADE,
  item_id         TEXT NOT NULL,
  item_type       TEXT NOT NULL,
  action          TEXT NOT NULL CHECK (action IN ('consolidate','prune','vote','promote','discard')),
  status          TEXT NOT NULL DEFAULT 'suggested'
                    CHECK (status IN ('suggested','executed','undone','expired')),
  evidence        JSONB NOT NULL DEFAULT '[]'::jsonb,
  restore_payload JSONB,
  actor_user_id   UUID REFERENCES public.users(id) ON DELETE SET NULL,
  created_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
  executed_at     TIMESTAMPTZ,
  expires_at      TIMESTAMPTZ
);

CREATE INDEX IF NOT EXISTS idx_decisions_rag ON public.utility_decisions(rag_id, status);
CREATE INDEX IF NOT EXISTS idx_decisions_expires ON public.utility_decisions(expires_at) WHERE status = 'executed';

ALTER TABLE public.utility_decisions ENABLE ROW LEVEL SECURITY;

CREATE POLICY "owner_lee_decisions" ON public.utility_decisions FOR SELECT
  USING (rag_id IN (SELECT id FROM public.rag_nodes WHERE creator_id = auth.uid()));

-- =====================================================================
-- 2.5 mcp_votes
-- =====================================================================
CREATE TABLE IF NOT EXISTS public.mcp_votes (
  id           UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id      UUID NOT NULL REFERENCES public.users(id) ON DELETE CASCADE,
  mcp_node_id  UUID NOT NULL REFERENCES public.mcp_nodes(id) ON DELETE CASCADE,
  verdict      TEXT NOT NULL CHECK (verdict IN ('like','dislike')),
  confidence   NUMERIC(5,4) NOT NULL DEFAULT 0.0,
  windows      JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at   TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at   TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (user_id, mcp_node_id)
);

CREATE INDEX IF NOT EXISTS idx_votes_node ON public.mcp_votes(mcp_node_id, verdict);

ALTER TABLE public.mcp_votes ENABLE ROW LEVEL SECURITY;

-- El usuario ve su propio voto (privacidad); nadie más.
CREATE POLICY "usuario_ve_su_voto" ON public.mcp_votes FOR SELECT
  USING (user_id = auth.uid());

-- Nota: el voto se emite server-side (service_role); estas políticas de
-- escritura del usuario son defensivas.
CREATE POLICY "usuario_inserta_su_voto" ON public.mcp_votes FOR INSERT
  WITH CHECK (user_id = auth.uid());

CREATE POLICY "usuario_actualiza_su_voto" ON public.mcp_votes FOR UPDATE
  USING (user_id = auth.uid()) WITH CHECK (user_id = auth.uid());

-- =====================================================================
-- 2.6 pending_knowledge_items
-- =====================================================================
CREATE TABLE IF NOT EXISTS public.pending_knowledge_items (
  id            UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  rag_id        TEXT NOT NULL REFERENCES public.rag_nodes(id) ON DELETE CASCADE,
  user_id       UUID REFERENCES public.users(id) ON DELETE SET NULL,
  content       TEXT NOT NULL,
  provenance    JSONB NOT NULL DEFAULT '{}'::jsonb,
  domain_score  NUMERIC(6,4) NOT NULL DEFAULT 0.0,
  dedup_hash    TEXT NOT NULL,
  status        TEXT NOT NULL DEFAULT 'untested'
                  CHECK (status IN ('untested','flagged','confirmed','discarded')),
  last_used_at  TIMESTAMPTZ,
  expires_at    TIMESTAMPTZ,
  created_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (rag_id, dedup_hash)
);

CREATE INDEX IF NOT EXISTS idx_pending_rag_status ON public.pending_knowledge_items(rag_id, status);
CREATE INDEX IF NOT EXISTS idx_pending_expires ON public.pending_knowledge_items(expires_at);

ALTER TABLE public.pending_knowledge_items ENABLE ROW LEVEL SECURITY;

CREATE POLICY "owner_lee_pending" ON public.pending_knowledge_items FOR SELECT
  USING (rag_id IN (SELECT id FROM public.rag_nodes WHERE creator_id = auth.uid()));

-- Gestión del propietario (promote/discard). La captura la escribe service_role.
CREATE POLICY "owner_gestiona_pending" ON public.pending_knowledge_items FOR ALL
  USING (rag_id IN (SELECT id FROM public.rag_nodes WHERE creator_id = auth.uid()))
  WITH CHECK (rag_id IN (SELECT id FROM public.rag_nodes WHERE creator_id = auth.uid()));

-- =====================================================================
-- Permisos de tabla (GRANT). El backend opera con service_role (salta RLS);
-- authenticated usa las políticas RLS de owner/usuario definidas arriba.
-- =====================================================================
GRANT ALL ON TABLE public.observation_records TO service_role;
GRANT ALL ON TABLE public.utility_signals TO service_role;
GRANT ALL ON TABLE public.utility_ledger_entries TO service_role;
GRANT ALL ON TABLE public.utility_decisions TO service_role;
GRANT ALL ON TABLE public.mcp_votes TO service_role;
GRANT ALL ON TABLE public.pending_knowledge_items TO service_role;

GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.observation_records TO authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.utility_signals TO authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.utility_ledger_entries TO authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.utility_decisions TO authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.mcp_votes TO authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.pending_knowledge_items TO authenticated;
