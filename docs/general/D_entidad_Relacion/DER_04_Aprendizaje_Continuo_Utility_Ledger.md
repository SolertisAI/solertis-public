relacionado con
- [D_Entidad_Relacion](D_Entidad_Relacion.md)
- [CU06_Gestionar_Aprendizaje_Continuo](../casos_de_uso/CU06_Gestionar_Aprendizaje_Continuo.md)
- [CU08_Consulta_Chat_RAG_ReAct](../casos_de_uso/CU08_Consulta_Chat_RAG_ReAct.md)
- [CU11_Gateway_OpenAI_Compatible](../casos_de_uso/CU11_Gateway_OpenAI_Compatible.md)
- [CU12_Consumir_RAG_Servidor_MCP](../casos_de_uso/CU12_Consumir_RAG_Servidor_MCP.md)

# DER 04 — Dominio de Aprendizaje Continuo y Utility Ledger

Modela la captura de telemetría cifrada (`observation_records`), la extracción de señales implícitas/explícitas S1–S8 (`utility_signals`), la acumulación ponderada por reputación en el libro mayor (`utility_ledger_entries`), las decisiones reversibles de consolidación/poda (`utility_decisions`) y la cola de promoción de nuevo conocimiento (`pending_knowledge_items`).

## 1. Diagrama Entidad-Relación del Dominio

```mermaid
erDiagram
    users {
        uuid id PK
        text username
        text headline
        text bio
        text email UK
        text location
        text website
        text avatar_style
        text avatar_seed
        text preferred_role
        text pronouns
        text_array skills
        text github
        text twitter
        text linkedin
        integer rags_created
        integer contributions
        numeric trust_score
        numeric credits
        timestamptz created_at
        text avatar_url
        boolean contributor_mode
    }
    rag_nodes {
        text id PK
        uuid creator_id FK
        text title
        text short_description
        text long_description
        text category
        integer stars
        integer forks
        text status
        text db_engine
        text embedding_model
        text inference_model
        integer dimensions
        integer top_k
        text entities
        text_array tags
        text_array tools
        boolean featured
        boolean is_competition
        text competition_prize
        jsonb limitations
        jsonb prompts
        timestamptz created_at
        numeric accuracy
        numeric recall
        text parent_rag_id FK
        timestamptz updated_at
        text visibility
        jsonb structured_description
        integer reward_pool_cents
    }
    observation_records {
        uuid id PK
        text session_id
        text rag_id FK
        text entry_point
        uuid user_id FK
        text status
        jsonb payload
        jsonb verdicts
        timestamptz created_at
    }
    utility_signals {
        uuid id PK
        uuid observation_id FK
        text rag_id FK
        uuid user_id FK
        text item_id
        text item_type
        text signal_key
        text polarity
        numeric_4_3_ weight
        text source
        timestamptz created_at
    }
    utility_ledger_entries {
        uuid id PK
        text rag_id FK
        text item_id UK
        text item_type UK
        text benchmark_state
        text ux_state
        numeric_12_4_ pos_weighted
        numeric_12_4_ neg_weighted
        integer pos_users
        integer neg_users
        timestamptz last_signal_at
        numeric_5_4_ confidence
        timestamptz created_at
        timestamptz updated_at
        numeric_12_4_ pos_effective
        numeric_12_4_ neg_effective
    }
    utility_decisions {
        uuid id PK
        text rag_id FK
        text item_id
        text item_type
        text action
        text status
        jsonb evidence
        jsonb restore_payload
        uuid actor_user_id FK
        timestamptz created_at
        timestamptz executed_at
        timestamptz expires_at
    }
    pending_knowledge_items {
        uuid id PK
        text rag_id FK
        uuid user_id FK
        text content
        jsonb provenance
        numeric_6_4_ domain_score
        text dedup_hash UK
        text status
        timestamptz last_used_at
        timestamptz expires_at
        timestamptz created_at
    }
    rag_nodes ||--o{ observation_records : "rag_id"
    users ||--o{ observation_records : "user_id"
    rag_nodes ||--o{ pending_knowledge_items : "rag_id"
    users ||--o{ pending_knowledge_items : "user_id"
    users ||--o{ rag_nodes : "creator_id"
    rag_nodes ||--o{ rag_nodes : "parent_rag_id"
    users ||--o{ utility_decisions : "actor_user_id"
    rag_nodes ||--o{ utility_decisions : "rag_id"
    rag_nodes ||--o{ utility_ledger_entries : "rag_id"
    observation_records ||--o{ utility_signals : "observation_id"
    rag_nodes ||--o{ utility_signals : "rag_id"
    users ||--o{ utility_signals : "user_id"
```

---

## 2. Tablas Incluidas en este Dominio (7)

- `public.users` (22 columnas)
- `public.rag_nodes` (30 columnas)
- `public.observation_records` (9 columnas)
- `public.utility_signals` (11 columnas)
- `public.utility_ledger_entries` (16 columnas)
- `public.utility_decisions` (12 columnas)
- `public.pending_knowledge_items` (11 columnas)

---

## 3. RPC Atómica e Índices Únicos Parciales sobre `utility_signals` (Plan Maestro v3 — M2)

- **RPC batch `public.atomic_upsert_utility_signals(p_signals jsonb)`:** Definida en `prototipo/supabase/migrations/20261209_atomic_upsert_utility_signals.sql` (`RETURNS SETOF public.utility_signals`, `SECURITY DEFINER`, `SET search_path = public`, ejecutable exclusivamente por `service_role`).
  - Valida inicialmente que `p_signals` sea un arreglo JSON no vacío (`p_signals IS NULL OR jsonb_typeof(p_signals) <> 'array' OR jsonb_array_length(p_signals) = 0`).
  - Inserta registros mediante `jsonb_to_recordset(p_signals)` aplicando `COALESCE` en `id` (`gen_random_uuid()`), `weight` (`0.0`) y `created_at` (`now()`).
- **Índice único parcial de observaciones (`WHERE observation_id IS NOT NULL`):**
  - La RPC ejecuta `ON CONFLICT (observation_id, item_type, item_id, signal_key) WHERE observation_id IS NOT NULL DO NOTHING RETURNING *`, garantizando idempotencia total ante reintentos del extractor de señales implícitas/explícitas S1–S8 (CU06).
- **Preservación estricta de `23505` en `uq_utility_signals_user_feedback` (CU16):**
  - Las filas de feedback explícito de usuario (`observation_id IS NULL AND source = 'user_declared'`) quedan fuera del `ON CONFLICT DO NOTHING`. Si un usuario intenta registrar feedback duplicado, PostgreSQL lanza `23505` sobre `uq_utility_signals_user_feedback` y `SignalRepository.createBatch()` lo propaga estrictamente (tanto en la vía RPC como en el fallback legacy `42P10`) para que `RagUtilityFeedbackStrategy` y `FeedbackDeduplicationGuard` respondan `409 Conflict`.
