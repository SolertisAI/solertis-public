-- Migration: Add Pinecone columns + encrypted Neo4j password column
-- Applied: manual execution

-- Add Pinecone credential columns
ALTER TABLE public.rag_configs
  ADD COLUMN IF NOT EXISTS pinecone_api_key_enc TEXT,
  ADD COLUMN IF NOT EXISTS pinecone_index_host  TEXT;

-- Add encrypted Neo4j password column (will coexist with plaintext during migration)
ALTER TABLE public.rag_configs
  ADD COLUMN IF NOT EXISTS neo4j_password_enc TEXT;

-- Index for lookups (unchanged, rag_id already indexed)
