-- Migración Down: 20260804_create_expenses_and_assets_down.sql
-- Descripción: Elimina limpiamente las tablas de gastos, activos y tesorería.

DROP TABLE IF EXISTS public.company_treasury CASCADE;
DROP TABLE IF EXISTS public.company_assets CASCADE;
DROP TABLE IF EXISTS public.manual_expenses CASCADE;
