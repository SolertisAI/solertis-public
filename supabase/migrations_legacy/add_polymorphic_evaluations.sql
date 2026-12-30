-- =====================================================================
-- Migration: add_polymorphic_evaluations
-- Convierte rag_evaluation_models y rag_evaluation_results a sistema
-- polimórfico (resource_id + resource_type) para soportar RAG y factory.
-- Corrige bug de tipos en rag_notebooks.rag_id (UUID → TEXT).
-- Elimina FKs de rag_id a rag_nodes(id) de forma defensiva en tablas
-- que no se migran en este sprint (discussions, rag_scripts, etc.)
-- =====================================================================

-- 1. Eliminar FKs de evaluación que atan rag_id a rag_nodes(id)
ALTER TABLE IF EXISTS public.rag_evaluation_models
    DROP CONSTRAINT IF EXISTS rag_evaluation_models_rag_id_fkey;

ALTER TABLE IF EXISTS public.rag_evaluation_results
    DROP CONSTRAINT IF EXISTS rag_evaluation_results_rag_id_fkey;

-- 2. Renombrar rag_id → resource_id (se mantiene TEXT)
ALTER TABLE IF EXISTS public.rag_evaluation_models
    RENAME COLUMN rag_id TO resource_id;

ALTER TABLE IF EXISTS public.rag_evaluation_results
    RENAME COLUMN rag_id TO resource_id;

-- 3. Agregar columna resource_type con CHECK polimórfico
ALTER TABLE IF EXISTS public.rag_evaluation_models
    ADD COLUMN IF NOT EXISTS resource_type TEXT
    DEFAULT 'rag' CHECK (resource_type IN ('rag', 'factory'));

ALTER TABLE IF EXISTS public.rag_evaluation_results
    ADD COLUMN IF NOT EXISTS resource_type TEXT
    DEFAULT 'rag' CHECK (resource_type IN ('rag', 'factory'));

-- 4. Corregir bug: rag_notebooks.rag_id es UUID pero rag_nodes.id es TEXT
-- (la tabla puede no existir si la migración add_notebooks no se ejecutó)
DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM pg_class WHERE relname = 'rag_notebooks' AND relnamespace = 'public'::regnamespace) THEN
        ALTER TABLE public.rag_notebooks DROP CONSTRAINT IF EXISTS rag_notebooks_rag_id_fkey;
        ALTER TABLE public.rag_notebooks ALTER COLUMN rag_id TYPE TEXT;
        DROP INDEX IF EXISTS public.idx_rag_notebooks_rag_id;
        CREATE INDEX IF NOT EXISTS idx_rag_notebooks_resource ON public.rag_notebooks(rag_id);
    END IF;
END $$;

-- 5. Eliminar FKs de rag_id a rag_nodes(id) en tablas no migradas (defensivo)
DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM pg_class WHERE relname = 'discussions' AND relnamespace = 'public'::regnamespace) THEN
        ALTER TABLE public.discussions DROP CONSTRAINT IF EXISTS discussions_rag_id_fkey;
    END IF;
    IF EXISTS (SELECT 1 FROM pg_class WHERE relname = 'rag_forks' AND relnamespace = 'public'::regnamespace) THEN
        ALTER TABLE public.rag_forks DROP CONSTRAINT IF EXISTS rag_forks_rag_id_fkey;
    END IF;
    IF EXISTS (SELECT 1 FROM pg_class WHERE relname = 'rag_scripts' AND relnamespace = 'public'::regnamespace) THEN
        ALTER TABLE public.rag_scripts DROP CONSTRAINT IF EXISTS rag_scripts_rag_id_fkey;
    END IF;
END $$;

-- 6. Índices polimórficos combinados (reemplazan los viejos por rag_id)
DROP INDEX IF EXISTS public.idx_rag_eval_models_rag_id;
CREATE INDEX IF NOT EXISTS idx_evaluation_models_polymorphic
    ON public.rag_evaluation_models(resource_id, resource_type);

DROP INDEX IF EXISTS public.idx_rag_eval_results_rag_id;
CREATE INDEX IF NOT EXISTS idx_evaluation_results_polymorphic
    ON public.rag_evaluation_results(resource_id, resource_type);
