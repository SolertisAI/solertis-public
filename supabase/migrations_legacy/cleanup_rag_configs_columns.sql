-- Verificar que no hay passwords sin encryptar
DO $$
DECLARE plain_count integer;
BEGIN
  SELECT count(*) INTO plain_count FROM rag_configs
    WHERE neo4j_password IS NOT NULL AND neo4j_password != ''
      AND (neo4j_password_enc IS NULL OR neo4j_password_enc = '');
  IF plain_count > 0 THEN
    RAISE EXCEPTION 'Hay % registros con neo4j_password sin encryptar. Ejecute migrate-encrypt-passwords.js primero.', plain_count;
  END IF;
END $$;

ALTER TABLE rag_configs
  DROP COLUMN IF EXISTS neo4j_password,
  DROP COLUMN IF EXISTS evaluation_framework;
