relacionado con
- [D_Entidad_Relacion](D_Entidad_Relacion.md)
- [CU02_Ingestar_Fuentes](../casos_de_uso/CU02_Ingestar_Fuentes.md)
- [CU05_Evaluar_Ragas_Podar_Grafo](../casos_de_uso/CU05_Evaluar_Ragas_Podar_Grafo.md)
- [CU06_Gestionar_Aprendizaje_Continuo](../casos_de_uso/CU06_Gestionar_Aprendizaje_Continuo.md)
- [CU08_Consulta_Chat_RAG_ReAct](../casos_de_uso/CU08_Consulta_Chat_RAG_ReAct.md)
- [CU12_Consumir_RAG_Servidor_MCP](../casos_de_uso/CU12_Consumir_RAG_Servidor_MCP.md)
- [CU14_Contribuir_RLHF_Experiencias](../casos_de_uso/CU14_Contribuir_RLHF_Experiencias.md)

# DER 07 — Modelo de Grafo y Vectores Multi-Tenant en Neo4j (`aura_personal`, `render_community` & BYODB)

Además del esquema relacional en PostgreSQL (Supabase), Solertis mantiene el grafo de conocimiento ARoG bajo una arquitectura **Multi-Tenant de 2 capas gestionadas + BYODB** orquestada por `Neo4jTenantRouter` y protegida por `MandatoryRagScopeWrapper`:

1. **`aura_personal` (Neo4j AuraDB Free)**: Aloja los 4 RAGs oficiales de lanzamiento (`/r/ciberseguridad`, `/r/jurisprudencia-tecnologica`, `/r/proteccion-de-datos`, `/r/inteligencia-militar`) con mantenimiento `Heartbeat` cada **36h** (`AuraHeartbeatCron`, respaldado por `aura-heartbeat.yml` cada 24h).
2. **`render_community` (Neo4j 5 Community Private Service + Persistent Disk en Render)**: Instancia auto-hospedada compartida para RAGs gratuitos creados por usuarios del marketplace (JVM `heap_initial=512m`, `heap_max=768m`, `pagecache=450m`, `db_transaction_timeout=15s`, Hard Cap 85% → Waitlist).
3. **`byodb`**: Instancias Neo4j AuraDB / Pinecone propias conectadas por el propietario del RAG.

Todo nodo y consulta está aislado obligatoriamente mediante la propiedad indexada `rag_id` (`WHERE n.rag_id = $ragId`) y etiquetas dinámicas por dimensión vectorial (`:Dato_<dim>`, `:Concepto_<dim>`).

## 1. Diagrama Entidad-Relación del Grafo Neo4j

```mermaid
erDiagram
    Fuente {
        string id PK
        string rag_id FK
        string nombre
        string tipo
    }
    Dato {
        string id PK
        string rag_id FK
        string contenido
        string content_hash "SHA-256 deduplicacion"
        int embedding_dimension "384d por defecto (e5-small) o dinamico"
        int frequency_level "0=Staging, 1=Consolidado"
        float_array embedding "Vector N dims (dato_embeddings_384 / _<dim>)"
        int chunk_index
    }
    Concepto {
        string id PK
        string nombre
        string rag_id FK
        string categoria
        int embedding_dimension
        float_array embedding "Vector N dims (concepto_embeddings_384 / _<dim>)"
    }
    Heartbeat {
        int id PK
        datetime last_ping
        string source
    }

    Dato }o--|| Fuente : "PERTENECE_A"
    Dato }o--o{ Concepto : "MENCIONA"
    Concepto }o--o{ Concepto : "REFIERE_A"
```

---

## 2. Nodos, Índices Multi-Tenant y Mantenimiento

- **`:Fuente`** (`idx_fuente_rag_id`): Documento, archivo curado, tabla SQL o experiencia RLHF de origen, particionado por `rag_id`.
- **`:Dato` / `:Dato_<dim>`** (`idx_dato_rag_id`, constraint `dato_rag_hash_unique(rag_id, content_hash)` + HNSW `dato_embeddings_<dim>`): Unidad semántica o fragmento (*chunk*) con propiedades `content_hash` (SHA-256), `embedding_dimension` (`384` por defecto con `Xenova/multilingual-e5-small`, o dinámico por tenant) y `frequency_level` (`0=Staging`, `1=Consolidado`). Se consulta con estrategia de *over-fetching* (`topK * 8`) + filtro estricto `WHERE node.rag_id = $ragId` para evitar pérdida de *recall* o fugas entre tenants.
- **`:Concepto` / `:Concepto_<dim>`** (`idx_concepto_rag_id` + HNSW `concepto_embeddings_<dim>`): Entidad semántica extraída mediante `HybridConceptExtractionStrategy` (patrones determinísticos `CVE`/`CWE`/`MITRE`/`NIST`/`GDPR`/`USC` + LLM) o fusionada desde contribuciones RLHF.
- **Relaciones del grafo**: `:PERTENECE_A` (`Dato -> Fuente`), `:MENCIONA` (`Dato -> Concepto`) y `:REFIERE_A` (`Concepto -> Concepto`).
- **`:Heartbeat {id: 1}`**: Nodo técnico actualizado cada **36h** por `AuraHeartbeatCron` (complementado por `aura-heartbeat.yml` cada **24h**) en `aura_personal` para impedir la pausa automática tras 72h sin escrituras en Neo4j AuraDB Free.
