-- Migración DDL: Eliminación de Trust Score y Credibilidad

-- 1. Eliminar columna trust_score de public.users si existe
ALTER TABLE public.users DROP COLUMN IF EXISTS trust_score CASCADE;

-- 2. Eliminar columna credibility de public.data_sources si existe
ALTER TABLE public.data_sources DROP COLUMN IF EXISTS credibility CASCADE;

-- 3. Eliminar filas de métricas con etiqueta 'Trust Score'
DELETE FROM public.rag_metrics WHERE label = 'Trust Score';
