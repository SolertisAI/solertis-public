-- Feedback de documentación (likes/dislikes por página)
CREATE TABLE IF NOT EXISTS public.docs_feedback (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    page_path TEXT NOT NULL,
    user_id UUID REFERENCES public.users(id) ON DELETE SET NULL,
    rating BOOLEAN NOT NULL,
    created_at TIMESTAMPTZ DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_docs_feedback_page ON public.docs_feedback(page_path, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_docs_feedback_user ON public.docs_feedback(user_id);

ALTER TABLE public.docs_feedback ENABLE ROW LEVEL SECURITY;

CREATE POLICY "Cualquiera puede insertar feedback de docs" ON public.docs_feedback
    FOR INSERT TO anon, authenticated
    WITH CHECK (true);

CREATE POLICY "Cualquiera puede leer feedback de docs" ON public.docs_feedback
    FOR SELECT TO anon, authenticated
    USING (true);

GRANT SELECT, INSERT ON public.docs_feedback TO anon, authenticated;
GRANT USAGE ON SEQUENCE public.docs_feedback_id_seq TO anon, authenticated;
