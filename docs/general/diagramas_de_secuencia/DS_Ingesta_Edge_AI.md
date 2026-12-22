## Diagrama de Secuencia 1: Ingesta Edge AI Local y Sincronización (Fases 1–3)

Este diagrama ilustra la vectorización cliente con `@huggingface/transformers@4.3.2` usando el único modelo Edge AI activo (`Xenova/multilingual-e5-small`, `384d`) precargado en Web Worker singleton (`preloadEdgeModel`), el prefijo E5 opt-in `formatEdgeTextForModel(..., "passage")` aplicado únicamente al texto vectorizado (preservando `content` y `computeChunkSha256` intactos), la subida por lotes de **128 chunks** (`ragService.ingestEdgeChunksBatched`) hacia `POST /api/rags/:id/ingest/edge-chunks` con `isLastBatch`, la máquina de estados transitoria en `data_sources` (`'uploading'` → `'syncing'` → `'completed'`) mediante Transactional Outbox (`atomic_enqueue_ingestion_outbox` + `RagSyncOutboxWorker`) y la limpieza periódica de huérfanos por `OrphanUploadJanitor`.

```mermaid
sequenceDiagram
    autonumber
    actor User as Usuario (Creador RAG)
    participant UI as "«boundary»<br/>CreateRagPage / ModelsStep"
    participant Embedder as "«control»<br/>edgeAiEmbedder.ts"
    participant Worker as "«control»<br/>Edge AI Web Worker (@4.3.2 ONNX)"
    participant RagSvc as "«boundary»<br/>ragService (HTTP Client)"
    participant API as "«boundary»<br/>RagNodeController"
    participant Control as "«control»<br/>control_IngestarFuentes"
    participant Outbox as "«control»<br/>RagSyncOutboxWorker"
    participant Janitor as "«control»<br/>OrphanUploadJanitor (10 min)"
    participant SrcEnt as "«entity»<br/>DataSource / RagChunkHash"
    participant SupaDB as "«boundary»<br/>Supabase PostgreSQL"
    participant GraphVec as "«boundary»<br/>Neo4j / Pinecone"

    UI->>Embedder: preloadEdgeModel("Xenova/multilingual-e5-small")
    Embedder->>Worker: Inicializa pipeline singleton ("feature-extraction", { dtype: "q8" })
    Worker-->>Embedder: Modelo Xenova/multilingual-e5-small (384d) listo

    User->>UI: Carga archivo Markdown/Texto y selecciona Edge AI
    UI->>Embedder: vectorizeDocumentForEdgeIngest({ text, modelId, sourceId, fileName, ... })
    Embedder->>Embedder: computeChunkSha256(chunk) sobre rawChunks intactos (sin prefijo)
    Embedder->>Embedder: formatEdgeTextForModel(chunk, hfModel, "passage") [opt-in NEXT_PUBLIC_EDGE_AI_E5_PREFIXES_ENABLED]
    Note over Embedder: El prefijo "passage: " solo se aplica al texto vectorizado — chunk.content y content_hash permanecen intactos
    Embedder->>Worker: Inferencia local en Web Worker singleton
    Worker-->>Embedder: Retorna embeddings normalizados float32 (384d)
    Embedder-->>UI: chunks[] (cada chunk embebe content intacto, content_hash y embedding: number[])

    UI->>RagSvc: ingestEdgeChunksBatched(ragId, edgePayload)
    loop Lotes de 128 chunks (batch 1..N)
        RagSvc->>API: POST /api/rags/:id/ingest/edge-chunks { chunks(<=128 con embedding[]), isLastBatch }
        API->>API: Validar dimensión (384d vs rag_configs.embedding_dimension)
        API->>Control: Procesar lote Edge AI (isLastBatch)
        alt Lote intermedio (isLastBatch = false)
            Control->>SrcEnt: encolar lote intermedio (status = 'uploading')
            SrcEnt->>SupaDB: RPC atomic_enqueue_ingestion_outbox(..., p_is_final_batch = false)
            SupaDB-->>SrcEnt: data_sources.status = 'uploading' (heartbeat actualizado)
            SrcEnt-->>Control: OK
            Control-->>API: Lote intermedio persistido
            API-->>RagSvc: 200 OK { message, data: { chunksProcessed, nodesCreated, deduplicated, sourceId, outboxId, status: 'uploading', vectorIds } }
        else Lote final (isLastBatch = true)
            Control->>SrcEnt: cerrar ingesta y emitir evento outbox (status = 'syncing')
            SrcEnt->>SupaDB: RPC atomic_enqueue_ingestion_outbox(..., p_is_final_batch = true)
            SupaDB-->>SrcEnt: data_sources.status = 'syncing' + evento en rag_sync_outbox
            SrcEnt-->>Control: OK
            Control-->>API: Ingesta encolada para sincronización
            API-->>RagSvc: 200 OK { message, data: { chunksProcessed, nodesCreated, deduplicated, sourceId, outboxId, status: 'syncing', vectorIds } }
        end
    end
    RagSvc-->>UI: Subida por lotes completada
    UI-->>User: Notificación visual "Ingesta Edge AI en sincronización / completada"

    Note over Outbox,GraphVec: Sincronización asíncrona vía Transactional Outbox
    Outbox->>SupaDB: RPC claim_outbox_event_atomic({ p_table_name, p_lock_seconds, p_batch_size }) [SKIP LOCKED]
    SupaDB-->>Outbox: Evento de ingesta ('processing')
    Outbox->>GraphVec: Inserta nodos/vectores en Neo4j y Pinecone
    GraphVec-->>Outbox: OK
    Outbox->>SrcEnt: actualizar cuota y marcar completado
    SrcEnt->>SupaDB: RPC atomic_increment_rag_storage_usage(...) + UPDATE data_sources SET status = 'completed'

    Note over Janitor,SupaDB: Higiene de subidas interrumpidas (cada 10 min)
    Janitor->>SupaDB: Busca data_sources con status = 'uploading' > 15 min sin heartbeat
    Janitor->>SupaDB: RPC cleanup_uploading_source(sourceId)
```

### Niveles de Seguridad Transaccional (ACID y Cerramiento)

| Transacción / Operación | Cerramiento (*Locking*) | Aislamiento (ANSI SQL) | Consistencia | Durabilidad | Atomicidad |
| :--- | :--- | :--- | :--- | :--- | :--- |
| **`POST /api/rags/:id/ingest/edge-chunks` (`atomic_enqueue_ingestion_outbox`)** | Nivel de **fila** (locks en `data_sources`, `UNIQUE(rag_id, content_hash)` en `rag_chunk_hashes`, `rag_sync_outbox`) | **Read Committed** (default PostgreSQL) | **Fuerte (Strong)** en PG; **Eventual** hacia Neo4j/Pinecone | **Síncrona / Estricta (Strict)** (WAL PostgreSQL antes de responder `200 OK`) | **Atómica por lote** (RPC `SECURITY DEFINER` todo-o-nada) + protocolo **todo-o-nada por archivo** (`uploading` → `syncing`) |
| **`RagSyncOutboxWorker` (`claim_outbox_event_atomic` + escritura Neo4j/Pinecone)** | Nivel de **fila** (`FOR UPDATE SKIP LOCKED` en PG) + `MERGE` idempotente en Neo4j | **Read Committed** | **Eventual (Eventual)** (converge en segundos vía `wake()`) | **Síncrona / Estricta (Strict)** al persistir vectores y `data_sources.status = 'completed'` | **Saga / Outbox** (reintentos idempotentes + `atomic_increment_rag_storage_usage`) |
| **`cleanup_uploading_source` (`OrphanUploadJanitor`)** | Nivel de **fila** (`FOR UPDATE` sobre `data_sources` huérfanas > 15 min) | **Read Committed** | **Fuerte (Strong)** | **Síncrona / Estricta (Strict)** | **Atómica** (RPC `SECURITY DEFINER` revierte chunks y outbox pendientes) |

---
