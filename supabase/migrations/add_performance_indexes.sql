-- Auditoría Fase 1.3: Índices críticos faltantes
-- Performance: Acelera las consultas más frecuentes en el dashboard

-- rag_nodes: owner lookup (Dashboard, perfil, "my RAGs")
CREATE INDEX IF NOT EXISTS idx_rag_nodes_creator_id ON public.rag_nodes(creator_id);

-- rag_nodes: fork counting (4+ lugares en el código)
CREATE INDEX IF NOT EXISTS idx_rag_nodes_parent_rag_id ON public.rag_nodes(parent_rag_id);

-- rag_nodes: dashboard principal (filtro por visibilidad + fecha)
CREATE INDEX IF NOT EXISTS idx_rag_nodes_public_visibility ON public.rag_nodes(is_public, visibility, created_at DESC);

-- rag_stars: verificación de star status (useStarToggle)
CREATE INDEX IF NOT EXISTS idx_rag_stars_rag_user ON public.rag_stars(rag_id, user_id);

-- campaigns: búsqueda de campañas activas por RAG
CREATE INDEX IF NOT EXISTS idx_campaigns_rag_status ON public.campaigns(rag_id, status);

-- contributions: conteo por usuario (perfil)
CREATE INDEX IF NOT EXISTS idx_contributions_user_id ON public.contributions(user_id);

-- transactions: historial por usuario
CREATE INDEX IF NOT EXISTS idx_transactions_user_id ON public.transactions(user_id);

-- transactions: filtro por fecha
CREATE INDEX IF NOT EXISTS idx_transactions_created_at ON public.transactions(created_at DESC);

-- user_badges: lookup por usuario
CREATE INDEX IF NOT EXISTS idx_user_badges_user_id ON public.user_badges(user_id);

-- users: búsqueda por username (searchUsers)
CREATE INDEX IF NOT EXISTS idx_users_username ON public.users(username);

-- contribution_tasks: tareas por RAG
CREATE INDEX IF NOT EXISTS idx_contribution_tasks_rag ON public.contribution_tasks(category, rag_id);
