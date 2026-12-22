# Introducción y Visión General de la Plataforma — Solertis

**Solertis** (anteriormente OpenRAG) es una plataforma descentralizada e híbrida para la creación, evaluación, monetización y consumo de nodos de recuperación aumentada por generación (**GraphRAG**) y servicios de herramientas bajo el protocolo **MCP** (Model Context Protocol).

La plataforma combina lo mejor de la representación basada en grafos de conocimiento (**Knowledge Graphs**), la recuperación vectorial semántica, la inferencia distribuida local mediante **Edge AI en navegador** y la economía de incentivos financieros mediante cuentas en garantía temporal (**Escrow**).

---

## 1. Pilares Fundamentales de la Arquitectura

Solertis se cimienta sobre cinco pilares tecnológicos integrados:

1. **Recuperación Híbrida Grafo-Vectorial (GraphRAG)**:
   - Supera las limitaciones de las bases de datos vectoriales puras (que pierden la relación entre entidades) mediante la construcción de un Grafo de Conocimiento en **Neo4j**.
   - Conecta nodos de fragmentos de texto (`:Dato`) con nodos de entidades clave (`:Concepto`) mediante relaciones directas (`:REFIERE_A`), habilitando navegación semántica profunda en Cypher combinada con similitud coseno de vectores.

2. **Incrustaciones en el Cliente (Edge AI Client-Side Execution)**:
   - Integración nativa con `@huggingface/transformers` y el modelo único en formato **ONNX** **`Xenova/multilingual-e5-small` (384d)** (los modelos `bge-small` y `nomic-embed` 768d fueron retirados), ejecutado tanto en Web Workers del navegador durante la ingesta como en el runtime Node.js del backend para vectorizar consultas entrantes en el mismo espacio vectorial.
   - Permite vectorizar documentos masivos directamente en el dispositivo del creador eliminando por completo los costos de API de embeddings de terceros y descargando el cómputo pesado del servidor; los fragmentos de texto (`chunks`) junto con sus vectores resultantes se persisten únicamente en el motor de almacenamiento asociado por el propietario del nodo (Neo4j / Pinecone) para habilitar la generación aumentada por contexto, sin enviarse a proveedores externos de embeddings.

3. **Protocolo Unificado MCP (Model Context Protocol)**:
   - Exposición estandarizada de herramientas, bases de datos externas y nodos RAG como servidores MCP legibles por agentes de inteligencia artificial (Claude Desktop, Cursor, LangChain).
   - Invocación bidireccional: Los agentes externos pueden consumir nodos Solertis, y los nodos RAG de Solertis pueden orquestar servidores MCP de terceros.

4. **Incentivos Financieros y Economía Escrow**:
   - Mecanismo transparente de monetización basado en micro-pagos por llamada (`price_per_call`) y fondos de recompensas para competencias de calidad (`reward_pool_cents`).
   - Retenciones temporales en garantía (`escrow_holds`) y billeteras virtuales (`users.credits` / `cents`) para recompensar a contribuyentes por tareas de validación humana (RLHF).

5. **Evaluación Sintética y Benchmarking Continuo (Ragas Framework)**:
   - Motor automatizado de evaluación de calidad que mide cuantitativamente métricas de **Factual Correctness**, **Faithfulness** (Fidelidad al contexto), **Answer Relevance** y **Context Recall**.
   - Ejecución de evaluaciones sintéticas impulsadas por modelos de referencia en segundo plano mediante colas de trabajo asíncronas.

---

## 2. Diagrama de Visión General de la Plataforma

El siguiente diagrama Mermaid ilustra la interacción entre los distintos roles de usuario, las capas del ecosistema Solertis y las integraciones con servicios externos.

```mermaid
graph TD
    subgraph Users ["Actores & Roles de la Plataforma (6 Actores — D_CU)"]
        Creator["Técnico / Creador RAG"]
        Consumer["Consumidor / Agente AI"]
        Contributor["Contribuidor / Evaluador RLHF"]
        Admin["Administrador de Plataforma"]
        GeneralUser["Usuario General / Visitante"]
        AutoSys["Sistema Autónomo (Crons / Watchdog)"]
    end

    subgraph SolertisPlatform ["Ecosistema Integral Solertis RAG"]
        subgraph FrontCapa ["Frontend App (Next.js 16 App Router)"]
            UI["Interfaz Cyberpunk UI / Canvas RAG"]
            EdgeEngine["Edge AI Engine (ONNX / HuggingFace Transformers.js)"]
        end

        subgraph BackCapa ["Backend Server (Express Node.js REST API)"]
            RagCore["Motor Core RAG & Inferencia"]
            McpCore["Motor MCP Server & Direct Proxy"]
            EscrowCore["Motor Financiero & Escrow Hold"]
            EvalCore["Orquestador de Evaluación Ragas & Watchdog"]
        end

        subgraph DataCapa ["Persistencia Híbrida y Caché"]
            SupaRel[("Supabase Postgres (Metadatos, Escrow, Auth)")]
            NeoGraph[("Neo4j Graph DB + Vector Index")]
            RedisCache[("Upstash Redis (Rate Limit, Caché, Sesiones)")]
            PineconeDB[("Pinecone Cloud (Vector Store BYODB)")]
        end
    end

    subgraph ExternalServices ["Servicios Externos Integrados"]
        LLMProviders["LLM APIs (OpenAI, Gemini, Anthropic)"]
        MCPAgents["Agentes MCP Externos (Claude, Cursor)"]
    end

    %% Relaciones Usuarios -> Frontend
    Creator -- "1. Diseña RAG & Ingesta Documentos" --> UI
    UI -- "1b. Vectoriza localmente en Edge AI" --> EdgeEngine
    Consumer -- "2. Consulta Chat RAG / Invoca MCP" --> UI
    Contributor -- "3. Evalúa RAGAS & Valida RLHF" --> UI
    Admin -- "4. Audita Métricas & Tesorería" --> UI
    GeneralUser -- "5. Explora Catálogo, Perfil & Recargas" --> UI
    AutoSys -- "6. Watchdog, Heartbeat & Outbox" --> BackCapa

    %% Frontend -> Backend
    UI -- "Peticiones HTTPS REST / SSE Stream" --> BackCapa

    %% Backend -> Persistencia
    BackCapa -- "Metadatos, Usuarios, Transacciones" --> SupaRel
    BackCapa -- "Consultas Cypher Vectoriales & Grafos" --> NeoGraph
    BackCapa -- "Rate Limiting, Caché & Sesiones MCP" --> RedisCache
    BackCapa -- "Vectores BYODB (Opcional)" --> PineconeDB

    %% Backend -> Externos
    RagCore -- "Inferencia Contextualizada" --> LLMProviders
    McpCore <--> MCPAgents

    classDef actor fill:#0f172a,stroke:#3b82f6,stroke-width:2px,color:#fff;
    classDef front fill:#064e3b,stroke:#10b981,stroke-width:2px,color:#fff;
    classDef back fill:#3b0764,stroke:#a855f7,stroke-width:2px,color:#fff;
    classDef data fill:#451a03,stroke:#f59e0b,stroke-width:2px,color:#fff;
    classDef ext fill:#450a0a,stroke:#ef4444,stroke-width:2px,color:#fff;

    class Creator,Consumer,Contributor,Admin,GeneralUser,AutoSys actor;
    class UI,EdgeEngine front;
    class RagCore,McpCore,EscrowCore,EvalCore back;
    class SupaRel,NeoGraph,RedisCache,PineconeDB data;
    class LLMProviders,MCPAgents ext;
```

---

## 3. Matriz de Actores y Funcionalidades Principales (6 Actores — Alineado con `D_CU`)

| Actor | Principales Casos de Uso | Módulos Impactados |
| :--- | :--- | :--- |
| **Técnico / Creador** | Configura nodos RAG, usa el modelo único Edge AI (`Xenova/multilingual-e5-small` 384d) o selecciona modelos de incrustación externos en modo **BYOK**, ingesta archivos PDF/Markdown o bases SQL relacionales, fija precios por llamada, crea campañas Escrow, ejecuta RAGAS y publica nodos MCP (`CU01`–`CU07`, `CU15`). | [CU_Actor_01_Tecnico_Creador](casos_de_uso/CU_Actor_01_Tecnico_Creador.md), [D_Componentes_Global](D_Componentes_Global.md), [D_Entidad_Relacion](D_entidad_Relacion/D_Entidad_Relacion.md) |
| **Consumidor / Agente** | Realiza consultas interactivas vía Chat ReAct (`CU08`), invoca herramientas MCP (`CU09`), gestiona API keys (`CU10`) y consume el Gateway OpenAI `/v1` (`CU11`) o servidores MCP (`CU12`). | [CU_Actor_02_Consumidor_Agente](casos_de_uso/CU_Actor_02_Consumidor_Agente.md), [D_Componentes_Global](D_Componentes_Global.md), [Vistas Financieras](D_entidad_Relacion/DER_06_Finanzas_Admin_Tesoreria_Costos_Matviews.md) |
| **Contribuidor / Evaluador** | Participa en la comunidad (forks, estrellas, discusiones `CU13`), aporta validaciones RLHF recompensadas (`CU14`), vota nodos MCP (`CU15`) y envía feedback de documentación (`CU16`). | [CU_Actor_03_Contribuidor_Evaluador](casos_de_uso/CU_Actor_03_Contribuidor_Evaluador.md), [D_CU](D_CU.md), [D_Entidad_Relacion](D_entidad_Relacion/D_Entidad_Relacion.md) |
| **Administrador** | Audita proyecciones KPI y vistas materializadas (`CU17`), gestiona tesorería/gastos/activos (`CU18`) y ejecuta ETL de costos operativos (`CU19`) bajo RBAC + MFA AAL2. | [CU_Actor_04_Administrador](casos_de_uso/CU_Actor_04_Administrador.md), [D_Entidad_Relacion](D_entidad_Relacion/D_Entidad_Relacion.md), [Deudas_Tecnicas](Deudas_Tecnicas.md) |
| **Usuario General / Visitante** | Recarga saldo vía PayPal (`CU20`), gestiona perfil/avatar/privacidad GDPR (`CU21`) y explora el catálogo público y registro de modelos en modo autenticado o anónimo de solo lectura (`CU22`). | [CU_Actor_05_Usuario_General](casos_de_uso/CU_Actor_05_Usuario_General.md), [D_CU](D_CU.md), [D_Entidad_Relacion](D_entidad_Relacion/D_Entidad_Relacion.md) |
| **Sistema Autónomo** | Ejecuta monitoreo de recursos, keep-alive de AuraDB, limpieza de subidas huérfanas (`CU23`) y degradación controlada + alertas vía `SystemHealthGovernor` (`CU24`). | [CU_Actor_06_Sistema_Autonomo](casos_de_uso/CU_Actor_06_Sistema_Autonomo.md), [Maquinas_de_Estados](Maquinas_de_Estados.md), [Plan_Contingencia_Alta_Demanda](Plan_Contingencia_Alta_Demanda.md) |

---

## 4. Navegación por la Documentación

- [INDEX](INDEX.md): Índice maestro de toda la documentación de Solertis.
- [Glosario](Glosario.md): Glosario de términos del dominio, arquitectura y economía.
- [D_Componentes_Global](D_Componentes_Global.md): Diagrama C4 de componentes de software de Solertis.
- [D_Componentes_Detallado](D_Componentes_Detallado.md): Arquitectura detallada y secuencias de comunicación asíncrona.
- [D_Despliegue_Global](D_Despliegue_Global.md): Infraestructura de producción (Render, Vercel, Supabase, Neo4j, Upstash Redis).
- [D_CU](D_CU.md): Mapa global de casos de uso (`CU01`–`CU24`) por actor.
- [D_Clases_general](D_Clases_general.md): Modelo de clases del dominio del problema.
- [Maquinas_de_Estados](Maquinas_de_Estados.md): Máquinas de estados GoF de Campañas y `SystemHealthGovernor`.
- [D_Entidad_Relacion](D_entidad_Relacion/D_Entidad_Relacion.md): Modelo relacional en Supabase PostgreSQL (65 tablas reales en `public`, 4 vistas materializadas, 54 RPCs invocables).
- [00_Matriz_Resumen_Hardware](Recursos_hardware/00_Matriz_Resumen_Hardware.md): Matriz resumen de recursos de hardware, límites y presupuestos.
- [Deudas_Tecnicas](Deudas_Tecnicas.md): Registro analítico de deudas técnicas y riesgos de escalabilidad.
- [Plan_Contingencia_Alta_Demanda](Plan_Contingencia_Alta_Demanda.md): Runbook operativo y plan preventivo ante picos súbitos de usuarios y saturación de servicios.
- [Mejoras_Futuras](Mejoras_Futuras.md): Hoja de ruta estratégica de evolución de la plataforma.
- [Estado_Proyecto](Estado_Proyecto.md): Reporte general del estado del proyecto y prerequisitos de salida a mercado.
