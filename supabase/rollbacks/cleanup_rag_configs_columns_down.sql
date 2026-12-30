ALTER TABLE rag_configs
  ADD COLUMN IF NOT EXISTS neo4j_password TEXT,
  ADD COLUMN IF NOT EXISTS evaluation_framework TEXT;
