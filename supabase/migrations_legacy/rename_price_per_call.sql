-- Migrar pricePer1kTokens → pricePerCall en rag_configs.advanced JSONB
-- Solo afecta registros donde existe la clave vieja
UPDATE rag_configs
SET advanced = (advanced - 'pricePer1kTokens') || jsonb_build_object('pricePerCall', (advanced->>'pricePer1kTokens')::numeric)
WHERE advanced ? 'pricePer1kTokens';
