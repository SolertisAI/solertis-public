-- =====================================================================
-- Migration: alter_transactions_polymorphic
-- Limpia la columna legacy rota transactions.rag_id UUID (FK incompatible
-- con rag_nodes.id TEXT), agrega columnas polimórficas de métricas de
-- negocio y recrea el CHECK de type con todos los valores actuales y
-- planificados.
--
-- Diagnóstico previo (2026-07-23):
--   - No existía CHECK de type en producción.
--   - Tipos en uso: campaign_lock, campaign_payout, campaign_refund,
--     consumption, escrow_refund.
--   - Se incluyen además deposit, payout, reward (referenciados por
--     migraciones existentes) y los nuevos tipos MCP y Factory.
-- =====================================================================

-- 1. Eliminar columna legacy rota (la FK se dropea automáticamente)
ALTER TABLE IF EXISTS public.transactions
    DROP COLUMN IF EXISTS rag_id;

-- 2. Agregar reference_id UUID para trazabilidad cross-entity
ALTER TABLE IF EXISTS public.transactions
    ADD COLUMN IF NOT EXISTS reference_id UUID;

-- 3. Columnas polimórficas de métricas de negocio
ALTER TABLE IF EXISTS public.transactions
    ADD COLUMN IF NOT EXISTS resource_id TEXT;

ALTER TABLE IF EXISTS public.transactions
    ADD COLUMN IF NOT EXISTS resource_type TEXT
    DEFAULT 'rag' CHECK (resource_type IN ('rag', 'mcp', 'factory'));

ALTER TABLE IF EXISTS public.transactions
    ADD COLUMN IF NOT EXISTS platform_fee_cents INTEGER DEFAULT 0;

ALTER TABLE IF EXISTS public.transactions
    ADD COLUMN IF NOT EXISTS creator_earnings_cents INTEGER DEFAULT 0;

-- 4. Crear CHECK de type (no existía previamente en producción)
ALTER TABLE IF EXISTS public.transactions
    ADD CONSTRAINT transactions_type_check
    CHECK (type IN (
        'consumption', 'deposit', 'payout', 'reward',
        'campaign_lock', 'campaign_payout', 'campaign_refund',
        'escrow_refund',
        'mcp_debit', 'mcp_credit', 'mcp_refund',
        'factory_charge', 'creator_earnings'
    ));

-- 5. Índices únicos condicionales para integridad de facturación
-- (solo cuando reference_id no sea NULL, evita duplicados)
CREATE UNIQUE INDEX IF NOT EXISTS idx_transactions_unique_mcp_credit
    ON public.transactions(reference_id)
    WHERE type = 'mcp_credit' AND reference_id IS NOT NULL;

CREATE UNIQUE INDEX IF NOT EXISTS idx_transactions_unique_mcp_refund
    ON public.transactions(reference_id)
    WHERE type = 'mcp_refund' AND reference_id IS NOT NULL;

CREATE UNIQUE INDEX IF NOT EXISTS idx_transactions_unique_factory_charge
    ON public.transactions(reference_id)
    WHERE type = 'factory_charge' AND reference_id IS NOT NULL;

-- 6. Índices de analytics para agregación mensual
CREATE INDEX IF NOT EXISTS idx_transactions_analytics_month
    ON public.transactions(DATE_TRUNC('month', created_at), type, resource_type)
    WHERE type IN ('consumption', 'mcp_debit', 'factory_charge', 'creator_earnings');

CREATE INDEX IF NOT EXISTS idx_transactions_resource_type_id
    ON public.transactions(resource_type, resource_id)
    WHERE resource_type IS NOT NULL AND resource_id IS NOT NULL;
