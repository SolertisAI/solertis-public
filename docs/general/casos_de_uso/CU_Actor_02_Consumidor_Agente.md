relacionado con
- [D_CU](../D_CU.md)
- [D_Componentes_Global](../D_Componentes_Global.md)
- [D_Despliegue_Global](../D_Despliegue_Global.md)
- [CU08_Consulta_Chat_RAG_ReAct](CU08_Consulta_Chat_RAG_ReAct.md)
- [CU09_Invocar_Herramienta_MCP](CU09_Invocar_Herramienta_MCP.md)
- [CU10_Gestionar_API_Keys_Consumo](CU10_Gestionar_API_Keys_Consumo.md)
- [CU11_Gateway_OpenAI_Compatible](CU11_Gateway_OpenAI_Compatible.md)
- [CU12_Consumir_RAG_Servidor_MCP](CU12_Consumir_RAG_Servidor_MCP.md)
- [CU13_Comunidad_RAG_Fork_Estrella_Discusiones](CU13_Comunidad_RAG_Fork_Estrella_Discusiones.md)
- [CU15_Votar_Nodo_MCP_Likes_Dislikes](CU15_Votar_Nodo_MCP_Likes_Dislikes.md)
- [CU16_Gestionar_Feedback_Documentacion](CU16_Gestionar_Feedback_Documentacion.md)

# Caso de Uso por Actor — 1.2. Actor: Consumidor / Agente Inteligente

### 1.2. Actor: Consumidor / Agente Inteligente (`workspaceMode: consumidor` o API Key `sk-rag-...`)

El **Consumidor** (usuario humano desde la interfaz web con JWT o **Agente IA externo** como Claude Desktop, Cursor o SDK de OpenAI autenticado con API Key `sk-rag-...`) consulta nodos RAG con razonamiento híbrido Grafo-Vectorial + bucle ReAct (`CU08`), invoca herramientas MCP directas o integradas (`CU09`), gestiona sus API Keys de consumo (`CU10`), consume el Gateway OpenAI-compatible `/v1` (`CU11`), se conecta al servidor MCP nativo `/mcp/rags` (`CU12`), participa en la comunidad (forks, estrellas, discusiones, scripts y notebooks en `CU13`), consulta reputación/votos de herramientas MCP (`CU15`) y emite feedback explícito sobre respuestas del chat (`CU16`).

```mermaid
flowchart LR

    %% Actores Principales / Iniciadores
    subgraph ActorPrincipal ["Actores Iniciadores"]
        direction TB
        A2_HUM["👤<br/>Consumidor Web<br/>(Usuario Autenticado JWT)"]
        A2_AGT["🤖<br/>Agente IA / Cliente SDK<br/>(Bearer sk-rag-... / MCP SSE)"]
    end

    %% Casos de Uso
    subgraph CUConsumidor ["Casos de Uso — Consumidor / Agente (CU08–CU13, CU15, CU16)"]
        direction TB
        CU08(["CU08: Consulta Chat RAG híbrida + ReAct (SSE)"])
        CU09(["CU09: Invocar Herramienta MCP (Directa e Integrada)"])
        CU10(["CU10: Gestionar API Keys de Consumo (Show-Once)"])
        CU11(["CU11: Usar Gateway OpenAI-compatible (/v1)"])
        CU12(["CU12: Consumir RAG como Servidor MCP (/mcp/rags)"])
        CU13(["CU13: Comunidad RAG (Fork, Estrella, Discusiones, Scripts & Notebooks)"])
        CU15_V(["CU15: Consultar Agregados Públicos & Mis Votos MCP"])
        CU16_F(["CU16: Emitir Feedback Explícito sobre Respuestas RAG"])
    end

    %% Actores Secundarios y Sistemas Externos
    subgraph SecundariosConsumidor ["Actores Secundarios & Sistemas Externos"]
        direction TB
        S_AUTH["🔐<br/>Supabase Auth<br/>(GoTrue JWT)"]
        S_PG[("🗄️<br/>Supabase PG<br/>(65 Tablas RLS + 54 RPCs + Escrow)")]
        S_REDIS[("⚡<br/>Upstash Redis<br/>(Rate Limit / API Key Cache / MCP Sessions)")]
        S_NEO[("🕸️<br/>Neo4j AuraDB<br/>(Cypher + Vector Index)")]
        S_PIN[("📐<br/>Pinecone Cloud<br/>(Vector Store por ragId)")]
        S_STO[("📦<br/>Supabase Storage<br/>(Bucket Notebooks .ipynb)")]
        S_LLM["🧠<br/>APIs LLM Externas<br/>(DeepSeek / OpenAI / Claude / Gemini)"]
        S_MCP["🔌<br/>Servidores MCP Externos<br/>(JSON-RPC 2.0 vía SsrfProtectionProxy)"]
    end

    %% Relaciones Actor -> CU
    A2_HUM --- CU08
    A2_HUM --- CU09
    A2_HUM --- CU10
    A2_HUM --- CU13
    A2_HUM --- CU15_V
    A2_HUM --- CU16_F

    A2_AGT --- CU08
    A2_AGT --- CU09
    A2_AGT --- CU11
    A2_AGT --- CU12

    %% Dependencias entre Casos de Uso
    CU11 -. "<< include >>" .-> CU08
    CU12 -. "<< include >>" .-> CU08
    CU08 -. "<< extend >> (si invoca tool MCP en bucle ReAct)" .-> CU09
    CU12 -. "<< extend >> (execute_mcp_tool)" .-> CU09
    CU08 -. "<< include >> (registra observación CU06)" .-> S_PG
    CU09 -. "<< include >> (genera log S9-S11 para CU15)" .-> CU15_V

    %% Conexiones con Actores Secundarios / Sistemas Externos
    CU08 --- S_AUTH
    CU08 --- S_PG
    CU08 --- S_REDIS
    CU08 --- S_NEO
    CU08 --- S_PIN
    CU08 --- S_LLM
    CU08 --- S_MCP

    CU09 --- S_AUTH
    CU09 --- S_PG
    CU09 --- S_REDIS
    CU09 --- S_MCP

    CU10 --- S_AUTH
    CU10 --- S_PG
    CU10 --- S_REDIS

    CU11 --- S_PG
    CU11 --- S_REDIS
    CU11 --- S_NEO
    CU11 --- S_PIN
    CU11 --- S_LLM
    CU11 --- S_MCP

    CU12 --- S_PG
    CU12 --- S_REDIS
    CU12 --- S_NEO
    CU12 --- S_PIN
    CU12 --- S_MCP

    CU13 --- S_AUTH
    CU13 --- S_PG
    CU13 --- S_REDIS
    CU13 --- S_STO

    CU15_V --- S_AUTH
    CU15_V --- S_PG
    CU15_V --- S_REDIS

    CU16_F --- S_AUTH
    CU16_F --- S_PG
    CU16_F --- S_REDIS

    %% Estilos
    style A2_HUM fill:none,stroke:none
    style A2_AGT fill:none,stroke:none
    style ActorPrincipal fill:none,stroke:none
    style SecundariosConsumidor fill:none,stroke:none
    style CUConsumidor fill:none,stroke:#ccc,stroke-width:2px
```

---

### Matriz de Trazabilidad del Actor Consumidor / Agente Inteligente

| Caso de Uso | Controlador BCE (`backend/controls/`) | Actores Iniciadores | Sistemas Externos y Persistencia Secundaria |
| :--- | :--- | :--- | :--- |
| **[CU08](CU08_Consulta_Chat_RAG_ReAct.md)** | `control_ConsultarChatRAG` | Consumidor Web (JWT) / Agente IA (`sk-rag-...`) | Supabase Auth (JWT), Supabase PG (`chat_sessions`, `chat_messages`, `escrow_holds`, `observation_records`, RPCs `atomic_create_escrow_hold`, `atomic_settle_chat_escrow_with_fee`), Upstash Redis (`chatRateLimiter`, `DistributedApiKeyCacheProxy`), Neo4j AuraDB, Pinecone, APIs LLM, Servidores MCP Externos. |
| **[CU09](CU09_Invocar_Herramienta_MCP.md)** | `control_InvocarHerramientaMCP` | Consumidor Web / Agente IA / Nodo RAG invocador | Supabase Auth, Supabase PG (`mcp_nodes`, `mcp_usage_log`, `transactions`, `mcp_security_audit_log`, RPCs `atomic_direct_mcp_charge`, `atomic_mcp_charge`, `atomic_mcp_refund`, `atomic_mcp_payout`), Upstash Redis (`mcpExecuteRateLimiter`), Servidores MCP Externos (`SsrfProtectionProxy`). |
| **[CU10](CU10_Gestionar_API_Keys_Consumo.md)** | `control_GestionarApiKeysConsumo` | Consumidor Web (JWT) | Supabase Auth, Supabase PG (`consumer_api_keys` con `api_key_hash`, `audit_logs`), Upstash Redis (`DistributedApiKeyCacheProxy`: caché e invalidación inmediata `DEL apikey:hash:*`). |
| **[CU11](CU11_Gateway_OpenAI_Compatible.md)** | `control_GatewayOpenAICompatible` | Agente IA / Cliente SDK OpenAI (`Bearer sk-rag-...`) | Supabase PG (`consumer_api_keys`, `api_key_usage_logs`, `escrow_holds`), Upstash Redis (`GatewayProtectionProxy`: rate limit RPM por llave + caché SHA-256), Neo4j AuraDB, Pinecone, APIs LLM, Servidores MCP Externos. |
| **[CU12](CU12_Consumir_RAG_Servidor_MCP.md)** | `control_ConsumirRagServidorMCP` | Agente MCP Externo (Claude Desktop, Cursor) | Supabase PG (`mcp_sessions`, `rag_nodes`, `rag_configs`, `skills`, `rag_mcp_tools`, `observation_records`), Upstash Redis (`mcpSessionContext`: sesiones SSE distribuidas + `mcpRagRateLimiter`), Neo4j AuraDB (`ReadOnlyCypherProxy`), Pinecone, Servidores MCP Externos (`SsrfProtectionProxy`). |
| **[CU13](CU13_Comunidad_RAG_Fork_Estrella_Discusiones.md)** | `control_GestionarComunidadRAG` | Consumidor Web (JWT) / Visitante (lecturas públicas) | Supabase Auth, Supabase PG (`rag_stars`, `fork_likes`, `discussions`, `discussion_comments`, `rag_scripts`, `script_votes`, RPCs `atomic_toggle_*`), Supabase Storage (bucket notebooks `.ipynb` con URLs firmadas), Upstash Redis. |
| **[CU15](CU15_Votar_Nodo_MCP_Likes_Dislikes.md)** *(vista consumidor)* | `control_VotarNodoMCP` | Consumidor Web / Visitante | Supabase Auth, Supabase PG (`mcp_votes`, `get_mcp_vote_aggregates_batch`), Upstash Redis. |
| **[CU16](CU16_Gestionar_Feedback_Documentacion.md)** *(feedback chat)* | `control_GestionarFeedbackYDocs` | Consumidor Web (JWT) | Supabase Auth, Supabase PG (`utility_signals`, `utility_ledger_entries`), Upstash Redis (`FeedbackDeduplicationGuard`: anti-spam `checkAndSetDedupKey`). |
