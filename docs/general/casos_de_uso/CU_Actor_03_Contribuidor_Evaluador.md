relacionado con
- [D_CU](../D_CU.md)
- [D_Componentes_Global](../D_Componentes_Global.md)
- [D_Despliegue_Global](../D_Despliegue_Global.md)
- [CU13_Comunidad_RAG_Fork_Estrella_Discusiones](CU13_Comunidad_RAG_Fork_Estrella_Discusiones.md)
- [CU14_Contribuir_RLHF_Experiencias](CU14_Contribuir_RLHF_Experiencias.md)
- [CU15_Votar_Nodo_MCP_Likes_Dislikes](CU15_Votar_Nodo_MCP_Likes_Dislikes.md)
- [CU16_Gestionar_Feedback_Documentacion](CU16_Gestionar_Feedback_Documentacion.md)

# Caso de Uso por Actor — 1.3. Actor: Contribuidor / Evaluador de Experiencias

### 1.3. Actor: Contribuidor / Evaluador de Experiencias (`workspaceMode: contribuidor`)

El **Contribuidor / Evaluador** es el especialista humano que aporta conocimiento no estructurado, correcciones y experiencias validadas (RLHF) para mejorar el $\Delta Q$ de un nodo RAG y ganar recompensas de campañas en Escrow (`CU14`), emite señales explícitas de utilidad sobre fragmentos de conocimiento o reporta la utilidad de la documentación técnica (`CU16`), participa en la comunidad publicando scripts, notebooks `.ipynb`, forks y discusiones técnicas (`CU13`), y genera/consulta votos de calidad sobre herramientas MCP (`CU15`, cuyo cálculo de veredicto con histéresis es ejecutado por el **Worker de Aprendizaje Continuo** a partir del registro real de invocaciones `mcp_usage_log`).

```mermaid
flowchart LR

    %% Actores Principales / Iniciadores
    subgraph ActorPrincipal["Actores Iniciadores"]
        direction TB
        A3["👤<br/>Contribuidor / Evaluador<br/>(Usuario Autenticado JWT)"]
        A3_SYS["⚙️<br/>Worker Aprendizaje Continuo<br/>(McpUsageVoteRecalcObserver / JobQueue)"]
    end

    %% Casos de Uso
    subgraph CUContribuidor["Casos de Uso — Contribuidor / Evaluador (CU13, CU14, CU15, CU16)"]
        direction TB
        CU14(["CU14: Contribuir RLHF & Experiencias Humanas"])
        CU15(["CU15: Votar Nodo MCP (Likes/Dislikes con Histéresis S9–S11)"])
        CU16(["CU16: Feedback Explícito RAG & Reporte de Documentación"])
        CU13_C(["CU13: Publicar Scripts, Notebooks .ipynb, Forks & Discusiones"])
    end

    %% Actores Secundarios y Sistemas Externos
    subgraph SecundariosContribuidor["Actores Secundarios & Sistemas Externos"]
        direction TB
        S_AUTH["🔐<br/>Supabase Auth<br/>(GoTrue JWT)"]
        S_PG[("🗄️<br/>Supabase PG<br/>(65 Tablas RLS + 54 RPCs / Contributions / Votes / Signals)")]
        S_REDIS[("⚡<br/>Upstash Redis<br/>(Anti-Spam Dedup / Rate Limit / Cache)")]
        S_NEO[("🕸️<br/>Neo4j AuraDB<br/>(Ingesta de Contribución & Grafo)")]
        S_PIN[("📐<br/>Pinecone Cloud<br/>(Vector Store por ragId)")]
        S_STO[("📦<br/>Supabase Storage<br/>(Bucket Notebooks .ipynb)")]
        S_LLM["🧠<br/>APIs LLM Externas<br/>(Evaluador Sintético RAGAS ΔQ)"]
    end

    %% Relaciones Actor -> CU
    A3 --- CU14
    A3 --- CU15
    A3 --- CU16
    A3 --- CU13_C

    A3_SYS -. "recalcula votos implícitos S9-S11" .-> CU15
    A3_SYS -. "evalúa ΔQ de contribución" .-> CU14

    %% Dependencias entre Casos de Uso
    CU14 -. "<< include >> (evalúa ΔQ con CU05)" .-> S_LLM
    CU14 -. "<< extend >> (acredita en campaña activa CU04)" .-> S_PG
    CU16 -. "<< include >> (acumula evidencia en Utility Ledger CU06)" .-> S_PG

    %% Conexiones con Actores Secundarios / Sistemas Externos
    CU14 --- S_AUTH
    CU14 --- S_PG
    CU14 --- S_REDIS
    CU14 --- S_NEO
    CU14 --- S_PIN
    CU14 --- S_LLM

    CU15 --- S_AUTH
    CU15 --- S_PG
    CU15 --- S_REDIS

    CU16 --- S_AUTH
    CU16 --- S_PG
    CU16 --- S_REDIS

    CU13_C --- S_AUTH
    CU13_C --- S_PG
    CU13_C --- S_REDIS
    CU13_C --- S_STO

    %% Estilos
    style A3 fill:none,stroke:none
    style A3_SYS fill:none,stroke:none
    style ActorPrincipal fill:none,stroke:none
    style SecundariosContribuidor fill:none,stroke:none
    style CUContribuidor fill:none,stroke:#ccc,stroke-width:2px
```

---

### Matriz de Trazabilidad del Actor Contribuidor / Evaluador

| Caso de Uso | Controlador BCE (`backend/controls/`) | Actores Iniciadores | Sistemas Externos y Persistencia Secundaria |
| :--- | :--- | :--- | :--- |
| **[CU14](CU14_Contribuir_RLHF_Experiencias.md)** | `control_ContribuirRLHFExperiencias` | Contribuidor (JWT) + Worker (`JobQueueService`: `ingest-contribution`) | Supabase Auth (JWT), Supabase PG (`contributions`, `contribution_tasks`, `contribution_questions`, `campaigns`, `user_badges`), Upstash Redis (rate limiting anti-flooding), Neo4j AuraDB, Pinecone, APIs LLM (`RagasEvaluationService` para medir $\Delta Q$). |
| **[CU15](CU15_Votar_Nodo_MCP_Likes_Dislikes.md)** | `control_VotarNodoMCP` | Worker (`McpUsageVoteRecalcObserver` / Cron) + Contribuidor/Consumidor (consulta) | Supabase Auth, Supabase PG (`mcp_votes`, `mcp_usage_log`, `mcp_nodes`, RPCs `get_mcp_vote_aggregates*`), Upstash Redis (deduplicación de ventana `windowKey`). |
| **[CU16](CU16_Gestionar_Feedback_Documentacion.md)** | `control_GestionarFeedbackYDocs` | Contribuidor / Consumidor (JWT en RAG; opcional en Docs) | Supabase Auth, Supabase PG (`utility_signals` con `uq_utility_signals_user_feedback`, `utility_ledger_entries`, `docs_feedback`, RPC `get_docs_feedback_stats`), Upstash Redis (`FeedbackDeduplicationGuard` + caché de estadísticas de `/docs`). |
| **[CU13](CU13_Comunidad_RAG_Fork_Estrella_Discusiones.md)** *(artefactos y discusiones)* | `control_GestionarComunidadRAG` | Contribuidor (JWT) | Supabase Auth, Supabase PG (`rag_scripts`, `script_votes`, `discussions`, `discussion_comments`, `fork_likes`, `rag_stars`), Supabase Storage (almacenamiento y URLs firmadas de `.ipynb`), Upstash Redis. |
