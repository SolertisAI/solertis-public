relacionado con
- [D_Entidad_Relacion](D_Entidad_Relacion.md)
- [CU01_Crear_Configurar_Nodo_RAG](../casos_de_uso/CU01_Crear_Configurar_Nodo_RAG.md)
- [CU04_Crear_Financiar_Campana_Escrow](../casos_de_uso/CU04_Crear_Financiar_Campana_Escrow.md)
- [CU05_Evaluar_Ragas_Podar_Grafo](../casos_de_uso/CU05_Evaluar_Ragas_Podar_Grafo.md)
- [CU14_Contribuir_RLHF_Experiencias](../casos_de_uso/CU14_Contribuir_RLHF_Experiencias.md)

# DER 03 — Dominio de Campañas Escrow, Contribuciones RLHF y Evaluación RAGAS

Modela las campañas de recompensas (`campaigns`), las tareas y preguntas de RLHF (`contribution_tasks`, `contribution_questions`), los aportes humanos (`contributions`), las retenciones (`escrow_holds`), los modelos/resultados de evaluación sintética RAGAS (`rag_evaluation_models`, `rag_evaluation_results`) y los comandos auditables de poda del grafo (`graph_pruning_commands`).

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
    campaigns {
        uuid id PK
        text rag_id FK
        uuid creator_id FK
        timestamptz start_date
        timestamptz end_date
        numeric prize_pool
        numeric locked_pool
        text status
        timestamptz created_at
        timestamptz updated_at
    }
    contribution_tasks {
        text id PK
        text category
        text title
        text description
        text rag_id FK
    }
    contribution_questions {
        text id PK
        text task_id FK
        text label
        text text
        text placeholder
    }
    contributions {
        uuid id PK
        text rag_id FK
        uuid user_id FK
        text task_id FK
        jsonb correction
        text status
        timestamp created_at
        uuid campaign_id FK
        numeric delta_q
    }
    rag_evaluation_models {
        uuid id PK
        text resource_id
        text provider
        text model_name
        text api_key_enc
        timestamptz created_at
        timestamptz updated_at
        text resource_type
    }
    rag_evaluation_results {
        uuid id PK
        text resource_id
        uuid evaluation_model_id FK
        text provider
        text model_name
        numeric_5_3_ faithfulness
        numeric_5_3_ answer_relevance
        numeric_5_3_ context_precision
        numeric_5_3_ context_recall
        numeric_6_3_ delta_q
        integer total_test_cases
        numeric_5_3_ previous_faithfulness
        numeric_5_3_ previous_answer_relevance
        numeric_5_3_ previous_context_precision
        numeric_5_3_ previous_context_recall
        jsonb details
        timestamptz evaluated_at
        text resource_type
    }
    graph_pruning_commands {
        uuid id PK
        text rag_id FK
        uuid evaluation_result_id FK
        text strategy_name
        text status
        jsonb target_nodes
        jsonb backup_snapshot
        text outbox_status
        text idempotency_key UK
        integer state_version
        timestamptz created_at
        timestamptz executed_at
    }
    escrow_holds {
        uuid id PK
        uuid user_id FK
        numeric amount
        text status
        timestamptz expires_at
        timestamptz settled_at
        numeric real_cost
        text description
        timestamptz created_at
        integer amount_cents
        text idempotency_key
        jsonb response_payload
    }
    users ||--o{ campaigns : "creator_id"
    rag_nodes ||--o{ campaigns : "rag_id"
    contribution_tasks ||--o{ contribution_questions : "task_id"
    rag_nodes ||--o{ contribution_tasks : "rag_id"
    campaigns ||--o{ contributions : "campaign_id"
    rag_nodes ||--o{ contributions : "rag_id"
    contribution_tasks ||--o{ contributions : "task_id"
    users ||--o{ contributions : "user_id"
    users ||--o{ escrow_holds : "user_id"
    rag_evaluation_models ||--o{ rag_evaluation_results : "evaluation_model_id"
    rag_nodes ||--o{ graph_pruning_commands : "rag_id"
    rag_evaluation_results ||--o{ graph_pruning_commands : "evaluation_result_id"
    users ||--o{ rag_nodes : "creator_id"
    rag_nodes ||--o{ rag_nodes : "parent_rag_id"
```

---

## 2. Tablas Incluidas en este Dominio (10)

- `public.users` (22 columnas)
- `public.rag_nodes` (30 columnas)
- `public.campaigns` (10 columnas)
- `public.contribution_tasks` (5 columnas)
- `public.contribution_questions` (5 columnas)
- `public.contributions` (9 columnas)
- `public.rag_evaluation_models` (8 columnas)
- `public.rag_evaluation_results` (18 columnas)
- `public.graph_pruning_commands` (12 columnas — comandos auditables de poda con `backup_snapshot` y `evaluation_result_id`)
- `public.escrow_holds` (12 columnas)

---

## 3. Notas de Poda de Grafo y Evaluación Asíncrona (Plan Maestro v3 — M4 / M6)

- **Enlace `evaluation_result_id` desde `prune-after-eval` (M4):** Al concluir el job `evaluate-ragas`, `PruningSuggestionObserver` encola el job asíncrono `prune-after-eval` propagando `evaluationResultId`. `GraphPruningService.pruneUnusedDataNodes` lo persiste en `graph_pruning_commands.evaluation_result_id`, manteniendo trazabilidad directa con `rag_evaluation_results.id`.
- **Conteo exacto `backup_snapshot.total_dato_nodes` y proyección escalar (M6):** `GraphPruningService` almacena el total exacto de nodos `:Dato` en `graph_pruning_commands.backup_snapshot.total_dato_nodes`, y `PruneGraphCommand.execute()` preserva dicha clave al fusionar el snapshot completo de respaldo en Neo4j/Pinecone. Para evitar egress de megabytes en `RagCrudService.getRagById`, la consulta PostgREST proyecta únicamente el escalar JSON **`total_dato_nodes:backup_snapshot->total_dato_nodes`** sin descargar el resto de `backup_snapshot`.
