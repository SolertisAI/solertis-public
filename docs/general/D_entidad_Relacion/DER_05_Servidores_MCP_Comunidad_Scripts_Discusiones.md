relacionado con
- [D_Entidad_Relacion](D_Entidad_Relacion.md)
- [CU12_Consumir_RAG_Servidor_MCP](../casos_de_uso/CU12_Consumir_RAG_Servidor_MCP.md)

# DER 05 — Dominio de Servidores MCP, Comunidad, Scripts y Discusiones

Modela el registro de servidores MCP externos (`mcp_nodes`, `mcp_votes`, `mcp_usage_log`), estrellas (`rag_stars`), scripts comunitarios (`rag_scripts`, `script_votes`) y foros de discusión (`discussions`, `discussion_comments`, `discussion_votes`).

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
    rag_stars {
        uuid id PK
        text rag_id FK
        text user_id UK
        timestamptz created_at
    }
    rag_scripts {
        uuid id PK
        text rag_id
        uuid user_id FK
        text title
        text content
        integer votes
        timestamptz created_at
        timestamptz updated_at
    }
    script_votes {
        uuid id PK
        uuid script_id UK
        uuid user_id FK
        timestamptz created_at
    }
    discussions {
        uuid id PK
        text rag_id
        uuid user_id FK
        text title
        text description
        text status
        text_array tags
        integer votes
        integer replies_count
        timestamptz created_at
        timestamptz updated_at
    }
    discussion_comments {
        uuid id PK
        uuid discussion_id FK
        uuid user_id FK
        text content
        timestamptz created_at
    }
    discussion_votes {
        uuid id PK
        uuid discussion_id FK
        uuid user_id FK
        timestamptz created_at
    }
    mcp_nodes {
        uuid id PK
        text title
        text description
        text_array tags
        text tool_name UK
        text tool_description
        jsonb input_schema
        jsonb output_schema
        text runtime
        text source_code
        text endpoint_url
        integer timeout_ms
        integer price_per_call_cents
        integer revenue_generated_cents
        uuid creator_id FK
        text creator_username
        text visibility
        boolean is_verified
        boolean is_active
        integer total_calls
        integer unique_users
        integer avg_response_ms
        timestamptz created_at
        timestamptz updated_at
    }
    mcp_votes {
        uuid id PK
        uuid user_id FK
        uuid mcp_node_id FK
        text verdict
        numeric_5_4_ confidence
        jsonb windows
        timestamptz created_at
        timestamptz updated_at
    }
    mcp_usage_log {
        uuid id PK
        uuid mcp_node_id FK
        text caller_rag_id FK
        uuid caller_user_id FK
        jsonb input_json
        jsonb output_json
        text status
        text error_message
        integer duration_ms
        integer charge_cents
        integer platform_fee_cents
        integer creator_earnings_cents
        timestamptz expires_at
        timestamptz created_at
    }
    discussions ||--o{ discussion_comments : "discussion_id"
    users ||--o{ discussion_comments : "user_id"
    discussions ||--o{ discussion_votes : "discussion_id"
    users ||--o{ discussion_votes : "user_id"
    users ||--o{ discussions : "user_id"
    users ||--o{ mcp_nodes : "creator_id"
    rag_nodes ||--o{ mcp_usage_log : "caller_rag_id"
    users ||--o{ mcp_usage_log : "caller_user_id"
    mcp_nodes ||--o{ mcp_usage_log : "mcp_node_id"
    mcp_nodes ||--o{ mcp_votes : "mcp_node_id"
    users ||--o{ mcp_votes : "user_id"
    users ||--o{ rag_nodes : "creator_id"
    rag_nodes ||--o{ rag_nodes : "parent_rag_id"
    users ||--o{ rag_scripts : "user_id"
    rag_nodes ||--o{ rag_stars : "rag_id"
    users ||--o{ script_votes : "user_id"
```

---

## 2. Tablas Incluidas en este Dominio (11)

- `public.users` (22 columnas)
- `public.rag_nodes` (30 columnas)
- `public.rag_stars` (4 columnas)
- `public.rag_scripts` (8 columnas)
- `public.script_votes` (4 columnas)
- `public.discussions` (11 columnas)
- `public.discussion_comments` (5 columnas)
- `public.discussion_votes` (4 columnas)
- `public.mcp_nodes` (24 columnas)
- `public.mcp_votes` (8 columnas)
- `public.mcp_usage_log` (14 columnas — actualizada en Fase 3 con `expires_at TIMESTAMPTZ`)

---

## 3. Notas de Esquema Fase 3 (`public.mcp_usage_log`)

Migración `20261230180000_phase3_mcp_escrow_and_outbox_poison_pill.sql` (2026-12-30):
- **Nueva columna**: `expires_at TIMESTAMPTZ` (fijada a `NOW() + INTERVAL '2 minutes'` cuando `p_amount > 0` y limpiada a `NULL` al completar o reembolsar).
- **Constraint actualizado `mcp_usage_log_status_check`**: añade `'pending'` → valores válidos `('pending', 'success', 'error', 'timeout', 'rejected', 'refunded')`.
- **Índice parcial**: `idx_mcp_usage_log_pending_expires ON public.mcp_usage_log (expires_at) WHERE status = 'pending'` para reconciliación eficiente de holds expirados en `EscrowReconciliationService` vía `McpNodeRepository`.
