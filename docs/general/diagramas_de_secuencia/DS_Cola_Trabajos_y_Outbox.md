## Diagrama de Secuencia 4: Cola de Trabajos Asíncrona, Health Governor y Transactional Outbox

Este diagrama transversal muestra el ciclo de vida asíncrono en Solertis: el encolado en `JobQueueService.enqueue()` con `status = 'created'` y despertar inmediato (`scheduler.wake()`), el bucle adaptativo de `AdaptivePollScheduler` (`1 s → 15 s` y reconciliación de locks cada `60 s`) sobre `15` handlers registrados, la extracción segura con `claim_job_atomic(p_instance_id, p_lock_until, p_now)` (`SKIP LOCKED`), la protección de carga mediante `SystemHealthGovernor` (donde los crons periódicos se omiten silenciosamente con `shouldDeferNonUrgentCrons()` en `ELEVATED`/`CRITICAL` sin emitir HTTP 503, mientras que `LLMHelper.queueEdgeEmbedding()` lanza `503 SYSTEM_CRITICAL_DEFERRED` para `priority === 'cron'` en estado `CRITICAL`, siendo reintentado por `JobQueueService`), el flujo Transactional Outbox de `data_sources` (`'uploading'` → `'syncing'` → `claim_outbox_event_atomic({ p_table_name, p_lock_seconds, p_batch_size })` que marca filas en `'processing'` → `RagSyncOutboxWorker` → `'completed'`) y la limpieza periódica de subidas huérfanas por `OrphanUploadJanitor` cada `10 min` (`cleanup_uploading_source` para registros `'uploading'` > `15 min`).

```mermaid
sequenceDiagram
    autonumber
    participant Producer as "«control»<br/>Productor (Controlador / Cron)"
    participant JQ as "«control»<br/>JobQueueService"
    participant Sched as "«control»<br/>AdaptivePollScheduler (1s -> 15s)"
    participant Gov as "«control»<br/>SystemHealthGovernor"
    participant Handler as "«control»<br/>Handler Registrado (15 handlers)"
    participant LLM as "«control»<br/>LLMHelper (queueEdgeEmbedding)"
    participant Outbox as "«control»<br/>RagSyncOutboxWorker"
    participant Janitor as "«control»<br/>OrphanUploadJanitor (10 min)"
    participant JobEnt as "«entity»<br/>JobQueue / OutboxEvent"
    participant SrcEnt as "«entity»<br/>DataSource"
    participant SupaDB as "«boundary»<br/>Supabase PostgreSQL"
    participant GraphVec as "«boundary»<br/>Neo4j / Pinecone"

    rect rgb(240, 245, 255)
        Note over Producer,SupaDB: 1. Cola de Trabajos (JobQueueService + AdaptivePollScheduler + SystemHealthGovernor)
        Producer->>JQ: enqueue(type, payload)
        JQ->>JobEnt: crear registro (status = 'created')
        JobEnt->>SupaDB: INSERT INTO job_queue (status = 'created')
        SupaDB-->>JobEnt: jobId
        JobEnt-->>JQ: jobId
        JQ->>Sched: scheduler.wake() [despertar inmediato]

        loop AdaptivePollScheduler (1 s -> 15 s, reconciliación de locks cada 60 s)
            Sched->>JQ: Ejecuta tick de drenado y reconcilia locks expirados (cada 60 s)
            JQ->>SupaDB: RPC claim_job_atomic(p_instance_id, p_lock_until, p_now) [SKIP LOCKED]
            alt Hay trabajo disponible
                SupaDB-->>JQ: Job { id, type, payload }
                JQ->>Handler: Despacha a uno de los 15 handlers registrados
                opt Handler invoca embedding Edge AI con priority === 'cron'
                    Handler->>LLM: queueEdgeEmbedding(..., { priority: 'cron' })
                    LLM->>Gov: Consulta estado del gobernador
                    alt Estado === CRITICAL
                        Gov-->>LLM: CRITICAL
                        LLM-->>Handler: Lanza 503 SYSTEM_CRITICAL_DEFERRED
                        Handler-->>JQ: Propaga error diferible (reintento con backoff en job_queue)
                    else Estado NORMAL / ELEVATED
                        Gov-->>LLM: OK
                        LLM-->>Handler: Embedding 384d
                    end
                end
                Handler-->>JQ: Resultado de ejecución
                JQ->>JobEnt: marcar estado final ('completed' | 'failed')
                JobEnt->>SupaDB: UPDATE job_queue SET status = 'completed' | 'failed'
            else Cola vacía
                SupaDB-->>JQ: null (backoff exponencial hasta 15 s)
            end
        end

        Note over Producer,Gov: Protección de crons periódicos no urgentes (sin HTTP 503)
        Producer->>Gov: shouldDeferNonUrgentCrons()
        alt Estado ELEVATED o CRITICAL
            Gov-->>Producer: true (omite tick de cron silenciosamente hasta recuperación)
        else Estado NORMAL
            Gov-->>Producer: false (ejecuta ciclo de cron)
        end
    end

    rect rgb(242, 252, 245)
        Note over Producer,GraphVec: 2. Flujo Transactional Outbox y Limpieza de Huérfanos
        Producer->>SupaDB: RPC atomic_enqueue_ingestion_outbox(p_is_final_batch = false)
        SupaDB-->>SrcEnt: data_sources.status = 'uploading'
        Producer->>SupaDB: RPC atomic_enqueue_ingestion_outbox(p_is_final_batch = true)
        SupaDB-->>SrcEnt: data_sources.status = 'syncing' + evento en rag_sync_outbox

        Outbox->>SupaDB: RPC claim_outbox_event_atomic({ p_table_name, p_lock_seconds, p_batch_size }) [SKIP LOCKED]
        SupaDB-->>Outbox: Lote de eventos outbox marcados como 'processing'
        Outbox->>GraphVec: Sincroniza nodos, relaciones y vectores (Neo4j / Pinecone)
        GraphVec-->>Outbox: OK
        Outbox->>SrcEnt: marcar sincronización completada
        SrcEnt->>SupaDB: UPDATE data_sources SET status = 'completed'

        loop Cada 10 min
            Janitor->>SupaDB: Consulta data_sources en 'uploading' > 15 min sin heartbeat
            Janitor->>SupaDB: RPC cleanup_uploading_source(sourceId)
            SupaDB-->>Janitor: Fuente huérfana limpiada
        end
    end
```

### Niveles de Seguridad Transaccional (ACID y Cerramiento)

| Transacción / Operación | Cerramiento (*Locking*) | Aislamiento (ANSI SQL) | Consistencia | Durabilidad | Atomicidad |
| :--- | :--- | :--- | :--- | :--- | :--- |
| **`JobQueueService.enqueue()`** (`INSERT job_queue`) | Nivel de **fila** (inserción MVCC sin bloqueo de tabla) | **Read Committed** (default PostgreSQL) | **Fuerte (Strong)** en PostgreSQL | **Síncrona / Estricta (Strict)** (WAL PostgreSQL antes de `wake()`) | **Atómica** (1 sentencia `INSERT` en PostgreSQL) |
| **`claim_job_atomic`** / **`claim_outbox_event_atomic`** | Nivel de **fila** (`FOR UPDATE SKIP LOCKED` con `locked_until`) | **Read Committed** | **Fuerte (Strong)** (un único worker reclama cada fila) | **Síncrona / Estricta (Strict)** | **Atómica** (RPC `SECURITY DEFINER` en 1 transacción) |
| **`atomic_enqueue_ingestion_outbox`** | Nivel de **fila** (locks de escritura en `data_sources`, `rag_chunk_hashes`, `rag_sync_outbox`) | **Read Committed** | **Fuerte (Strong)** en PG; **Eventual** hacia Neo4j/Pinecone | **Síncrona / Estricta (Strict)** en PG | **Atómica** (RPC todo-o-nada en 1 transacción; compensada vía `dead_letter`) |
| **`RagSyncOutboxWorker` → Neo4j / Pinecone** | Nivel de **fila/nodo** (idempotencia por `UNIQUE(rag_id, content_hash)` y `MERGE`) | **Read Committed** (Neo4j / PG) | **Eventual (Eventual)** entre PG y Grafo/Vectores | **Síncrona / Estricta (Strict)** tras confirmar en Neo4j y `UPDATE data_sources` | **Saga / Outbox** (reintentos con backoff exponencial hasta `dead_letter`) |
| **`OrphanUploadJanitor` (`cleanup_uploading_source`)** | Nivel de **fila** (`FOR UPDATE` sobre `data_sources` en `'uploading'` > 15 min) | **Read Committed** | **Fuerte (Strong)** en PostgreSQL | **Síncrona / Estricta (Strict)** | **Atómica** (RPC `SECURITY DEFINER` cancela outbox y limpia fuente) |

---
