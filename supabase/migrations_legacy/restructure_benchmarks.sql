-- Migración: Restructurar benchmarks al nuevo formato
-- Transforma el formato legacy [{id, text}] a {test_cases: [{id, question, ground_truth}]}
-- Solo afecta filas donde benchmarks es un array JSON

UPDATE rag_configs
SET benchmarks = jsonb_build_object(
  'test_cases',
  COALESCE(
    (SELECT jsonb_agg(
      jsonb_build_object(
        'id', COALESCE(item->>'id', gen_random_uuid()::text),
        'question', item->>'text',
        'ground_truth', ''
      )
    ) FROM jsonb_array_elements(benchmarks) AS item),
    '[]'::jsonb
  )
)
WHERE benchmarks IS NOT NULL
  AND jsonb_typeof(benchmarks) = 'array';
