relacionado con
- [INDEX](../INDEX.md)
- [Glosario](../Glosario.md)
- [D_CU](../D_CU.md)
- [D_Componentes_Global](../D_Componentes_Global.md)
- [D_Despliegue_Global](../D_Despliegue_Global.md)
- [CU01_Crear_Configurar_Nodo_RAG](CU01_Crear_Configurar_Nodo_RAG.md)
- [CU02_Ingestar_Fuentes](CU02_Ingestar_Fuentes.md)
- [CU03_Configurar_Tools_Skills_Prompts_MCP](CU03_Configurar_Tools_Skills_Prompts_MCP.md)
- [CU04_Crear_Financiar_Campana_Escrow](CU04_Crear_Financiar_Campana_Escrow.md)
- [CU05_Evaluar_Ragas_Podar_Grafo](CU05_Evaluar_Ragas_Podar_Grafo.md)
- [CU06_Gestionar_Aprendizaje_Continuo](CU06_Gestionar_Aprendizaje_Continuo.md)
- [CU07_Publicar_Gestionar_Nodo_MCP](CU07_Publicar_Gestionar_Nodo_MCP.md)
- [CU15_Votar_Nodo_MCP_Likes_Dislikes](CU15_Votar_Nodo_MCP_Likes_Dislikes.md)

# Caso de Uso por Actor — 1.1. Actor: Técnico / Creador (Propietario de Recursos)

### 1.1. Actor: Técnico / Creador (`workspaceMode: tecnico` + `verifyOwnership`)

El **Técnico / Creador** (cualquier usuario autenticado que crea o administra un nodo RAG o un servidor MCP bajo el principio de *Ownership* `creator_id === userId`) diseña, configura, alimenta de fuentes, equipa herramientas/habilidades, financia campañas de recompensas en Escrow, evalúa la calidad con RAGAS / poda el grafo, supervisa el aprendizaje continuo, publica nodos MCP y audita las estadísticas de reputación de sus herramientas MCP.

Asimismo, el **Worker Asíncrono / Cron (`JobQueueService` + `RagSyncOutboxWorker` + `CampaignReconciliationService` + `ContinuousLearningCron`)** interviene como actor iniciador de sistema en la sincronización diferida de ingesta (`CU02`), reconciliación/liquidación por expiración de campañas (`CU04`), ejecución de corridas de evaluación (`CU05`), consolidación nocturna del Utility Ledger (`CU06`) y recálculo implícito de votos MCP (`CU15`).

```mermaid
flowchart LR

    %% Actores Principales / Iniciadores
    subgraph ActorPrincipal ["Actores Iniciadores"]
        direction TB
        A1["👤<br/>Técnico / Creador<br/>(JWT + Ownership)"]
        A1_SYS["⚙️<br/>Worker Asíncrono / Cron<br/>(JobQueue & Outbox)"]
    end

    %% Casos de Uso
    subgraph CUTecnico ["Casos de Uso — Técnico / Creador (CU01–CU07, CU15)"]
        direction TB
        CU01(["CU01: Crear & Configurar Nodo RAG"])
        CU02(["CU02: Ingestar Fuentes PDF/MD/SQL/Edge"])
        CU03(["CU03: Configurar Tools/Skills/Prompts/MCP"])
        CU04(["CU04: Crear & Financiar Campaña Escrow"])
        CU05(["CU05: Evaluar RAGAS & Podar Grafo"])
        CU06(["CU06: Gestionar Aprendizaje Continuo"])
        CU07(["CU07: Publicar & Gestionar Nodo MCP"])
        CU15_C(["CU15: Consultar Estadísticas & Tendencia 30d de Votos MCP"])
    end

    %% Actores Secundarios y Sistemas Externos
    subgraph SecundariosTecnico ["Actores Secundarios & Sistemas Externos"]
        direction TB
        S_AUTH["🔐<br/>Supabase Auth<br/>(GoTrue JWT)"]
        S_PG[("🗄️<br/>Supabase PG<br/>(65 Tablas RLS + 54 RPCs + Outbox)")]
        S_REDIS[("⚡<br/>Upstash Redis<br/>(Rate Limit / Cache / Dedup)")]
        S_NEO[("🕸️<br/>Neo4j AuraDB<br/>(Grafo + Índice Vectorial)")]
        S_PIN[("📐<br/>Pinecone Cloud<br/>(Vector Store por ragId)")]
        S_SQL[("🛢️<br/>BD SQL Externa del Cliente<br/>(Fuente Relacional CU02)")]
        S_LLM["🧠<br/>APIs LLM Externas<br/>(OpenAI / Gemini / Claude / DeepSeek)"]
        S_MCP["🔌<br/>Servidores MCP Externos<br/>(vía SsrfProtectionProxy)"]
    end

    %% Relaciones Actor -> CU
    A1 --- CU01
    A1 --- CU02
    A1 --- CU03
    A1 --- CU04
    A1 --- CU05
    A1 --- CU06
    A1 --- CU07
    A1 --- CU15_C

    A1_SYS -. "sincroniza outbox / jobs" .-> CU02
    A1_SYS -. "reconcilia expiradas" .-> CU04
    A1_SYS -. "ejecuta evaluate-ragas" .-> CU05
    A1_SYS -. "juez S5 / capture funnel" .-> CU06
    A1_SYS -. "recalcula votos S9-S11" .-> CU15_C

    %% Dependencias entre Casos de Uso
    CU01 -. "<< extend >> (si activa campaña)" .-> CU04
    CU01 -. "<< extend >> (si adjunta fuentes)" .-> CU02
    CU04 -. "<< include >> (reevaluación final)" .-> CU05
    CU06 -. "<< extend >> (promueve ítem al grafo)" .-> CU02

    %% Conexiones con Actores Secundarios / Sistemas Externos
    CU01 --- S_AUTH
    CU01 --- S_PG
    CU01 --- S_REDIS

    CU02 --- S_AUTH
    CU02 --- S_PG
    CU02 --- S_REDIS
    CU02 --- S_NEO
    CU02 --- S_PIN
    CU02 --- S_LLM
    CU02 --- S_SQL

    CU03 --- S_AUTH
    CU03 --- S_PG
    CU03 --- S_REDIS
    CU03 --- S_MCP

    CU04 --- S_AUTH
    CU04 --- S_PG
    CU04 --- S_REDIS

    CU05 --- S_AUTH
    CU05 --- S_PG
    CU05 --- S_REDIS
    CU05 --- S_NEO
    CU05 --- S_PIN
    CU05 --- S_LLM

    CU06 --- S_AUTH
    CU06 --- S_PG
    CU06 --- S_REDIS
    CU06 --- S_NEO
    CU06 --- S_PIN
    CU06 --- S_LLM

    CU07 --- S_AUTH
    CU07 --- S_PG
    CU07 --- S_REDIS
    CU07 --- S_MCP

    CU15_C --- S_AUTH
    CU15_C --- S_PG
    CU15_C --- S_REDIS

    %% Estilos
    style A1 fill:none,stroke:none
    style A1_SYS fill:none,stroke:none
    style ActorPrincipal fill:none,stroke:none
    style SecundariosTecnico fill:none,stroke:none
    style CUTecnico fill:none,stroke:#ccc,stroke-width:2px
```

---

### Matriz de Trazabilidad del Actor Técnico / Creador

| Caso de Uso | Controlador BCE (`backend/controls/`) | Actores Iniciadores | Sistemas Externos y Persistencia Secundaria |
| :--- | :--- | :--- | :--- |
| **[CU01](CU01_Crear_Configurar_Nodo_RAG.md)** | `control_CrearConfigurarNodoRAG` | Técnico / Creador | Supabase Auth (JWT), Supabase PG (`atomic_create_rag_aggregate`), Upstash Redis (`createRagRateLimiter`). |
| **[CU02](CU02_Ingestar_Fuentes.md)** | `control_IngestarFuentes` | Técnico / Creador + Worker Outbox (`RagSyncOutboxWorker`) | Supabase Auth, Supabase PG (`rag_chunk_hashes`, `rag_sync_outbox`), Upstash Redis (`ingestRateLimiter`, `sqlOpsRateLimiter`), Neo4j AuraDB, Pinecone, APIs LLM (Embeddings/ARoG), BD SQL Externa del Cliente (`SsrfProtectionProxy`). |
| **[CU03](CU03_Configurar_Tools_Skills_Prompts_MCP.md)** | `control_ConfigurarCapacidadesRAG` | Técnico / Creador | Supabase Auth, Supabase PG (`tools.headers_enc`, `skills`, `rag_mcp_tools`, RPCs `atomic_*_rag_prompt`), Upstash Redis (`CatalogReadCacheProxy`), Servidores MCP Externos (`SsrfProtectionProxy`). |
| **[CU04](CU04_Crear_Financiar_Campana_Escrow.md)** | `control_GestionarCampanaEscrow` | Técnico / Creador + Cron (`CampaignReconciliationService`) | Supabase Auth, Supabase PG (`campaigns`, `campaign_settlement_ledger`, `notifications`, RPCs `atomic_lock_campaign_funds`, `atomic_settle_campaign`), Upstash Redis (`CatalogReadCacheProxy`). |
| **[CU05](CU05_Evaluar_Ragas_Podar_Grafo.md)** | `control_EvaluarRagasPodarGrafo` | Técnico / Creador + Worker (`JobQueueService`) | Supabase Auth, Supabase PG (`rag_evaluation_models`, `rag_evaluation_results`, `graph_pruning_commands`), Upstash Redis, Neo4j AuraDB, Pinecone, APIs LLM (Juez RAGAS). |
| **[CU06](CU06_Gestionar_Aprendizaje_Continuo.md)** | `control_GestionarAprendizajeContinuo` | Técnico / Creador + Cron (`ContinuousLearningCron`) | Supabase Auth, Supabase PG (`observation_records`, `utility_signals`, `utility_ledger_entries`, `utility_decisions`, `pending_knowledge_items`), Upstash Redis, Neo4j AuraDB, Pinecone, APIs LLM (`UtilityJudgeService`). |
| **[CU07](CU07_Publicar_Gestionar_Nodo_MCP.md)** | `control_PublicarNodoMCP` | Técnico / Creador | Supabase Auth, Supabase PG (`mcp_nodes`, `audit_logs`), Upstash Redis (`CatalogReadCacheProxy`), Servidores MCP Externos (`SsrfProtectionProxy`). |
| **[CU15](CU15_Votar_Nodo_MCP_Likes_Dislikes.md)** *(vista creador)* | `control_VotarNodoMCP` | Técnico / Creador + Worker (`McpUsageVoteRecalcObserver`) | Supabase Auth, Supabase PG (`mcp_votes`, `mcp_usage_log`, `get_mcp_vote_aggregates`), Upstash Redis. |
