ALTER TABLE rag_configs
  ADD COLUMN IF NOT EXISTS neo4j_database TEXT;
