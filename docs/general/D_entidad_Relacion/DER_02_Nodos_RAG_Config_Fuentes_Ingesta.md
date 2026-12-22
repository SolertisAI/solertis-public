relacionado con
- [D_Entidad_Relacion](D_Entidad_Relacion.md)
- [CU01_Crear_Configurar_Nodo_RAG](../casos_de_uso/CU01_Crear_Configurar_Nodo_RAG.md)
- [CU02_Ingestar_Fuentes](../casos_de_uso/CU02_Ingestar_Fuentes.md)
- [CU05_Evaluar_Ragas_Podar_Grafo](../casos_de_uso/CU05_Evaluar_Ragas_Podar_Grafo.md)
- [CU08_Consulta_Chat_RAG_ReAct](../casos_de_uso/CU08_Consulta_Chat_RAG_ReAct.md)
- [CU11_Gateway_OpenAI_Compatible](../casos_de_uso/CU11_Gateway_OpenAI_Compatible.md)
- [CU12_Consumir_RAG_Servidor_MCP](../casos_de_uso/CU12_Consumir_RAG_Servidor_MCP.md)
- [CU14_Contribuir_RLHF_Experiencias](../casos_de_uso/CU14_Contribuir_RLHF_Experiencias.md)

# DER 02 — Dominio Core de Nodos RAG, Configuración, Fuentes e Ingesta Asíncrona

Modela la estructura de cada nodo RAG (`rag_nodes`, incluyendo auto-referencia de forks mediante `parent_rag_id`), su configuración técnica cifrada (`rag_configs`), fuentes documentales (`data_sources`) y relacionales (`sql_source_configs`), herramientas y habilidades (`tools`, `skills`, `rag_mcp_tools`), métricas históricas (`rag_metrics`) y la cola de trabajos en segundo plano (`job_queue`).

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
        text slug UK
        text storage_tier
        text license
        text pricing_model
        numeric price_per_call
        bigint size_bytes
        integer node_count
    }
    community_rag_waitlist {
        uuid id PK
        uuid user_id FK
        text email UK
        text desired_rag_title
        text use_case
        text status
        timestamptz created_at
        timestamptz notified_at
    }
    rag_configs {
        uuid id PK
        text rag_id FK
        text inference_model
        text embedding_model
        uuid reference_model_id FK
        text neo4j_uri
        text neo4j_user
        jsonb benchmarks
        jsonb advanced
        text privacy_mode
        text pinecone_api_key_enc
        text pinecone_index_host
        text neo4j_password_enc
        text neo4j_database
    }
    data_sources {
        uuid id PK
        text rag_id FK
        text type
        text source_id
        text name
        text description
        text concepts
        numeric credibility
        text url
        text refresh_rate
        text jinja_template
        text status
        text error
    }
    sql_source_configs {
        uuid id PK
        uuid data_source_id FK
        text db_type
        text connection_string_enc
        text_array tables_to_ingest
        jsonb column_mapping
        text ingestion_status
        timestamptz last_ingested_at
        text last_error
        timestamptz created_at
        timestamptz updated_at
    }
    tools {
        uuid id PK
        text rag_id FK
        text name
        text description
        text status
        text mcp_url
        text headers_enc
    }
    skills {
        uuid id PK
        text rag_id FK
        text name
        text description
        text content
        timestamptz created_at
    }
    rag_mcp_tools {
        text rag_id PK,FK
        uuid mcp_node_id PK,FK
        timestamptz added_at
        boolean is_active
    }
    rag_metrics {
        uuid id PK
        text rag_id FK
        text label
        numeric value
        text unit
        text trend
    }
    job_queue {
        uuid id PK
        text type
        jsonb payload
        text status
        real progress
        jsonb output
        text error
        timestamptz created_at
        timestamptz started_at
        timestamptz completed_at
        text rag_id
        text locked_by
        timestamptz locked_until
        integer retry_count
        timestamptz next_retry_at
    }
    rag_nodes ||--o{ data_sources : "rag_id"
    rag_nodes ||--o{ rag_configs : "rag_id"
    rag_nodes ||--o{ rag_mcp_tools : "rag_id"
    rag_nodes ||--o{ rag_metrics : "rag_id"
    users ||--o{ rag_nodes : "creator_id"
    users ||--o{ community_rag_waitlist : "user_id"
    rag_nodes ||--o{ rag_nodes : "parent_rag_id"
    rag_nodes ||--o{ skills : "rag_id"
    data_sources ||--o{ sql_source_configs : "data_source_id"
    rag_nodes ||--o{ tools : "rag_id"
```

---

## 2. Tablas Incluidas en este Dominio (11)

- `public.users` (22 columnas)
- `public.rag_nodes` (37 columnas — incluye `slug`, `storage_tier`, `license`, `pricing_model`, `price_per_call`, `size_bytes`, `node_count`)
- `public.community_rag_waitlist` (8 columnas — lista de espera automática cuando `render_community` alcanza el Hard Cap del 85%)
- `public.rag_configs` (14 columnas — incluye `reference_model_id`)
- `public.data_sources` (13 columnas)
- `public.sql_source_configs` (11 columnas)
- `public.tools` (7 columnas)
- `public.skills` (6 columnas)
- `public.rag_mcp_tools` (4 columnas)
- `public.rag_metrics` (6 columnas)
- `public.job_queue` (15 columnas)

---

## 3. Contratos de Consulta y Notas del Dominio (Plan Maestro v3 — M5)

- **`rag_configs.reference_model_id` en `RAG_CONFIG_CREDENTIALS`:** La columna `reference_model_id` (verificada en Supabase LIVE) forma parte de la proyección estándar `RAG_CONFIG_CREDENTIALS` en `backend/lib/queryHelpers.js`. Esto permite que `RagExecutionContext` exponga `ctx.config?.reference_model_id` sin ejecutar consultas adicionales en los jobs `ingest-contribution` y `reevaluate-campaign` (CU04 / CU14).
- **Ubicación exclusiva de `top_k`:** El parámetro `top_k` **vive únicamente en `public.rag_nodes`** (`ctx.rag?.top_k || 5`) y **no existe en `public.rag_configs`**. Cualquier consulta `.from('rag_configs').select('top_k, ...')` provoca un error PostgreSQL `42703` y está prohibida.
