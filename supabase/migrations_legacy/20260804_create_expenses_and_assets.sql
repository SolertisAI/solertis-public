-- Migración: 20260804_create_expenses_and_assets.sql
-- Descripción: Tablas para gastos manuales, activos amortizables y tesorería con RLS y constraints.

-- 1. Tabla de Gastos Manuales (manual_expenses)
CREATE TABLE IF NOT EXISTS public.manual_expenses (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    amount_cents BIGINT NOT NULL CHECK (amount_cents > 0),
    category VARCHAR(50) NOT NULL CHECK (category IN ('hosting', 'hardware', 'software', 'marketing', 'salaries', 'ai_cogs', 'other')),
    provider VARCHAR(100),
    description TEXT,
    expense_date DATE NOT NULL DEFAULT CURRENT_DATE,
    created_at TIMESTAMPTZ DEFAULT NOW()
);

-- 2. Tabla de Activos de la Empresa (company_assets)
CREATE TABLE IF NOT EXISTS public.company_assets (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    name VARCHAR(150) NOT NULL,
    initial_cost_cents BIGINT NOT NULL CHECK (initial_cost_cents > 0),
    annual_depreciation_rate_pct NUMERIC(5,2) NOT NULL CHECK (annual_depreciation_rate_pct >= 0 AND annual_depreciation_rate_pct <= 100),
    purchase_date DATE NOT NULL,
    description TEXT,
    created_at TIMESTAMPTZ DEFAULT NOW()
);

-- 3. Tabla de Tesorería (company_treasury) con restricción de fila única (id = 1)
CREATE TABLE IF NOT EXISTS public.company_treasury (
    id INT PRIMARY KEY DEFAULT 1 CONSTRAINT single_row CHECK (id = 1),
    cash_balance_cents BIGINT NOT NULL DEFAULT 0,
    updated_at TIMESTAMPTZ DEFAULT NOW()
);

-- Insertar registro por defecto de tesorería
INSERT INTO public.company_treasury (id, cash_balance_cents)
VALUES (1, 0)
ON CONFLICT (id) DO NOTHING;

-- Indexación de rendimiento
CREATE INDEX IF NOT EXISTS idx_manual_expenses_date ON public.manual_expenses(expense_date);
CREATE INDEX IF NOT EXISTS idx_manual_expenses_category ON public.manual_expenses(category);

-- Habilitar Row Level Security (RLS)
ALTER TABLE public.manual_expenses ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.company_assets ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.company_treasury ENABLE ROW LEVEL SECURITY;

-- Políticas de RLS para service_role y backend autorizados
CREATE POLICY manual_expenses_service_policy ON public.manual_expenses
    FOR ALL TO service_role USING (true) WITH CHECK (true);

CREATE POLICY company_assets_service_policy ON public.company_assets
    FOR ALL TO service_role USING (true) WITH CHECK (true);

CREATE POLICY company_treasury_service_policy ON public.company_treasury
    FOR ALL TO service_role USING (true) WITH CHECK (true);

-- Permisos generales para authenticated (backend con clave de servicio / auth context)
CREATE POLICY manual_expenses_auth_policy ON public.manual_expenses
    FOR ALL TO authenticated USING (true) WITH CHECK (true);

CREATE POLICY company_assets_auth_policy ON public.company_assets
    FOR ALL TO authenticated USING (true) WITH CHECK (true);

CREATE POLICY company_treasury_auth_policy ON public.company_treasury
    FOR ALL TO authenticated USING (true) WITH CHECK (true);
