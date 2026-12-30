-- Migration: 20260818_expand_consumer_api_keys_provider_check.sql
-- Description: Amplía la restricción check_consumer_api_keys_provider_name para permitir 'mcp' y 'agnostic'.

ALTER TABLE consumer_api_keys DROP CONSTRAINT IF EXISTS check_consumer_api_keys_provider_name;
ALTER TABLE consumer_api_keys ADD CONSTRAINT check_consumer_api_keys_provider_name 
  CHECK (provider_name IN ('openai', 'anthropic', 'deepseek', 'google', 'custom', 'mcp', 'agnostic'));
