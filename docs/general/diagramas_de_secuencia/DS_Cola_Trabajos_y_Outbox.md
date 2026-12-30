## Diagrama de Secuencia 4: Cola de Trabajos Asíncrona, Health Governor y Transactional Outbox

Este diagrama transversal muestra el ciclo de vida asíncrono en Solertis: el encolado en `JobQueueService.enqueue()` con `status = 'created'` y despertar inmediato (`scheduler.wake()`), el bucle adaptativo de `AdaptivePollScheduler` (`1 s → 15 s`, **heartbeat cada `90 s` con fencing por `INSTANCE_ID`** y reconciliación atómica de locks expirados vía RPC **`reconcile_expired_job_locks_atomic(p_max_retries)`**) sobre `15` handlers registrados, la extracción segura con `claim_job_atomic(p_instance_id, p_lock_until, p_now)` (`SKIP LOCKED`), la protección de carga mediante `SystemHealthGovernor` (**baseline silencioso + incidente independiente `incidentKey: 'job_queue_failed'`**, donde los crons periódicos no urgentes —incluyendo `storageRetentionCron` cada `6h` + arranque a `3m` y `analyticsAggregator`— se omiten silenciosamente con `shouldDeferNonUrgentCrons()` en `ELEVATED`/`CRITICAL` sin emitir HTTP 503, mientras que `LLMHelper.queueEdgeEmbedding()` lanza `503 SYSTEM_CRITICAL_DEFERRED` para `priority === 'cron'` en estado `CRITICAL`, siendo reintentado por `JobQueueService`), la **reconciliación fail-closed de escrow y holds MCP en 2 fases** (`EscrowRepository` / `EscrowReconciliationService`, fallback solo `NODE_ENV==='test'` + `42883`/`PGRST202`, barriendo holds `pending` expirados vía `McpNodeRepository` → `atomic_mcp_refund`), la retención operativa anti-500 MB vía `storageRetentionCron` → `MaintenanceRepository.purgeExpiredOperationalData()` (hasta `5` lotes × `500` con pausa de `200 ms` ejecutando la RPC `public.purge_expired_operational_data` acotada por `ctid`, sin tocar tablas financieras), las validaciones SSRF/BYODB/SQL previo al alta y ejecución (`D02`: `SourceManagerService.addSource` valida `connectionString`, `tablesToIngest` y SSRF antes del `INSERT INTO data_sources` evitando filas huérfanas; `IngestionGuardChain` usa `validateSqlConnectionAsync`; `DataSourceRepository.findByIdAndRagId` y `findSqlConfigForRagSource` proyectan `SQL_SOURCE_CONFIG_INGEST_FIELDS` sin `SELECT *` verificando pertenencia `(id, rag_id)` en `SqlIngestionService.ingestSource` y `ingestSourceViaOutbox`; `Neo4jHelper.verifyByodbEndpointAsync()` realiza resolución DNS real con caché positiva de `60s` / máx. `200` entradas antes de abrir sesiones Bolt), el flujo Transactional Outbox de `data_sources` (`'uploading'` → `'syncing'` → `claim_outbox_event_atomic({ p_table_name, p_lock_seconds, p_batch_size })` que promueve automáticamente *poison pills* con lock expirado y `attempts >= max_attempts` a **`'dead_letter'`**, bloquea eventos con `data_sources.status = 'uploading'` en `rag_sync_outbox`, y marca filas elegibles en `'processing'` → `RagSyncOutboxWorker` → `'completed'`), la **gestión administrativa de DLQ** (`GET /api/admin/queues/failed` y `POST /api/admin/queues/:queue/:id/replay` vía `QueueAdminRepository` con allowlist `['job_queue', 'rag_sync_outbox', 'financial_events_outbox']`, redacción recursiva de secretos, rol `SUPER_ADMIN` y auditoría `audit_logs`), la limpieza periódica de subidas huérfanas por `OrphanUploadJanitor` cada `10 min` (`cleanup_uploading_source` para registros `'uploading'` > `15 min`) y la secuencia estricta de **apagado ordenado (`gracefulShutdown` en `SIGTERM`/`SIGINT`)**: `server.close` → parada de timers/crons y cierre de streams SSE/MCP → **`drain()`** ordenado de `JobQueueService`, `RagSyncOutboxWorker` y `FinancialOutboxWorker` → recién después cierre de drivers Neo4j, liberación de pipelines ONNX y desconexión Redis.

```mermaid
sequenceDiagram
    autonumber
    participant Producer as "«control»<br/>Productor (Controlador / Cron)"
    participant JQ as "«control»<br/>JobQueueService"
    participant Sched as "«control»<br/>AdaptivePollScheduler (1s -> 15s)"
    participant Gov as "«control»<br/>SystemHealthGovernor"
    participant Handler as "«control»<br/>Handler Registrado (15 handlers)"
    participant LLM as "«control»<br/>LLMHelper (queueEdgeEmbedding)"
    participant Outbox as "«control»<br/>RagSyncOutboxWorker / FinancialOutboxWorker"
    participant RetCron as "«control»<br/>storageRetentionCron (6h / +3m)"
    participant MaintRepo as "«entity»<br/>MaintenanceRepository"
    participant Janitor as "«control»<br/>OrphanUploadJanitor (10 min)"
    participant JobEnt as "«entity»<br/>JobQueue / OutboxEvent"
    participant SrcEnt as "«entity»<br/>DataSource"
    participant SupaDB as "«boundary»<br/>Supabase PostgreSQL"
    participant GraphVec as "«boundary»<br/>Neo4j / ONNX / Redis / Pinecone"

    rect rgb(240, 245, 255)
        Note over Producer,SupaDB: 1. Cola de Trabajos (JobQueueService + AdaptivePollScheduler + SystemHealthGovernor)
        Producer->>JQ: enqueue(type, payload)
        JQ->>JobEnt: crear registro (status = 'created')
        JobEnt->>SupaDB: INSERT INTO job_queue (status = 'created')
        SupaDB-->>JobEnt: jobId
        JobEnt-->>JQ: jobId
        JQ->>Sched: scheduler.wake() [despertar inmediato]

        loop AdaptivePollScheduler (1 s -> 15 s, heartbeat 90s + INSTANCE_ID fencing)
            Sched->>JQ: Ejecuta tick de drenado y RPC reconcile_expired_job_locks_atomic(p_max_retries)
            JQ->>SupaDB: RPC claim_job_atomic(p_instance_id, p_lock_until, p_now) [SKIP LOCKED]
            alt Hay trabajo disponible
                SupaDB-->>JQ: Job { id, type, payload }
                JQ->>Handler: Despacha a uno de los 15 handlers (renueva lock cada 90s con INSTANCE_ID)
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
                Note over Gov,SupaDB: SystemHealthGovernor: baseline silencioso + incidente independiente incidentKey='job_queue_failed'
            else Cola vacía
                SupaDB-->>JQ: null (backoff exponencial hasta 15 s)
            end
        end

        Note over Producer,SupaDB: Admin DLQ (SUPER_ADMIN + audit_logs): GET /api/admin/queues/failed y POST /api/admin/queues/:queue/:id/replay (QueueAdminRepository con allowlist y redacción recursiva de secretos)

        Note over Producer,Gov: Protección de crons periódicos no urgentes (sin HTTP 503)
        Producer->>Gov: shouldDeferNonUrgentCrons()
        alt Estado ELEVATED o CRITICAL
            Gov-->>Producer: true (omite tick de cron silenciosamente hasta recuperación)
        else Estado NORMAL
            Gov-->>Producer: false (ejecuta ciclo de cron)
        end
    end

    rect rgb(242, 252, 245)
        Note over Producer,GraphVec: 2. Guardas SSRF/BYODB/SQL (D02), Flujo Transactional Outbox y Limpieza de Huérfanos
        Producer->>SupaDB: [SQL externo] SourceManagerService.addSource: valida connectionString, tablesToIngest y SSRF (validateSqlConnectionAsync) antes del INSERT (cero filas huérfanas)
        opt Ejecución ingest-sql-source / ingestSourceViaOutbox
            Handler->>SupaDB: DataSourceRepository.findByIdAndRagId / findSqlConfigForRagSource (SQL_SOURCE_CONFIG_INGEST_FIELDS, sin SELECT *, verifica (id, rag_id))
            Handler->>SupaDB: IngestionGuardChain (SsrfGuard): validateSqlConnectionAsync (anti-libpq ?host/?hostaddr/?options, anti-Unix socket, anti-multi-host)
        end
        Producer->>SupaDB: RPC atomic_enqueue_ingestion_outbox(p_is_final_batch = false)
        SupaDB-->>SrcEnt: data_sources.status = 'uploading'
        Producer->>SupaDB: RPC atomic_enqueue_ingestion_outbox(p_is_final_batch = true)
        SupaDB-->>SrcEnt: data_sources.status = 'syncing' + evento en rag_sync_outbox

        Outbox->>SupaDB: RPC claim_outbox_event_atomic({ p_table_name, p_lock_seconds, p_batch_size }) [SKIP LOCKED + poison-pill -> dead_letter + guard uploading]
        SupaDB-->>Outbox: Lote de eventos outbox marcados como 'processing' (poison pills agotados -> 'dead_letter')
        Outbox->>GraphVec: [BYODB] Neo4jHelper.verifyByodbEndpointAsync() (DNS real, caché 60s / máx. 200) -> Sincroniza nodos, relaciones y vectores (Neo4j / Pinecone)
        GraphVec-->>Outbox: OK
        Outbox->>SrcEnt: marcar sincronización completada
        SrcEnt->>SupaDB: UPDATE data_sources SET status = 'completed'

        loop Cada 10 min
            Janitor->>SupaDB: Consulta data_sources en 'uploading' > 15 min sin heartbeat
            Janitor->>SupaDB: RPC cleanup_uploading_source(sourceId)
            SupaDB-->>Janitor: Fuente huérfana limpiada
        end
    end

    rect rgb(255, 248, 235)
        Note over RetCron,SupaDB: 3. Retención Operativa Anti-500 MB (D16) y Reconciliación Escrow / MCP 2 Fases (Fase 3)
        Producer->>SupaDB: EscrowReconciliationService (fail-closed; fallback solo NODE_ENV==='test' + 42883/PGRST202)<br/>McpNodeRepository: barre holds mcp_usage_log status='pending' AND expires_at < NOW() (idx_mcp_usage_log_pending_expires) -> RPC atomic_mcp_refund
        RetCron->>Gov: shouldDeferNonUrgentCrons() [arranque +3m y cada 6h]
        alt Estado ELEVATED o CRITICAL
            Gov-->>RetCron: true (difiere corrida hasta recuperación NORMAL)
        else Estado NORMAL
            Gov-->>RetCron: false
            loop Hasta 5 lotes × 500 (pausa 200 ms entre lotes)
                RetCron->>MaintRepo: purgeExpiredOperationalData(500)
                MaintRepo->>SupaDB: RPC purge_expired_operational_data(500) [ctid LIMIT, excluye tablas financieras]
                SupaDB-->>MaintRepo: Conteos por tabla drenada/truncada
                MaintRepo-->>RetCron: totalAffected (detiene loop si < batchSize)
            end
        end
    end

    rect rgb(254, 242, 242)
        Note over Producer,GraphVec: 4. Apagado Ordenado (gracefulShutdown en SIGTERM / SIGINT — D10/D14)
        Producer->>Producer: 1) server.close() + closeIdleConnections()
        Producer->>RetCron: 2) Detiene timers/crons + ChatStreamSubject/SSEStreamStrategy.closeAllActiveStreams() + mcpSessionContext.closeAllLocalSessions()
        par 3) Drenado ordenado en paralelo (drain) antes de cerrar drivers
            Producer->>JQ: JobQueueService.drain(15s) [termina job en curso sin reclamar nuevos]
            Producer->>Outbox: RagSyncOutboxWorker.drain(10s) + FinancialOutboxWorker.drain(10s)
        end
        JQ-->>Producer: Drenado completado
        Outbox-->>Producer: Drenado completado
        Producer->>GraphVec: 4) Cierra drivers Neo4j, libera pipelines ONNX y desconecta Upstash Redis
    end
```

### Niveles de Seguridad Transaccional (ACID y Cerramiento)

| Transacción / Operación | Cerramiento (*Locking*) | Aislamiento (ANSI SQL) | Consistencia | Durabilidad | Atomicidad |
| :--- | :--- | :--- | :--- | :--- | :--- |
| **`JobQueueService.enqueue()`** (`INSERT job_queue`) | Nivel de **fila** (inserción MVCC sin bloqueo de tabla) | **Read Committed** (default PostgreSQL) | **Fuerte (Strong)** en PostgreSQL | **Síncrona / Estricta (Strict)** (WAL PostgreSQL antes de `wake()`) | **Atómica** (1 sentencia `INSERT` en PostgreSQL) |
| **`claim_job_atomic`** / **`reconcile_expired_job_locks_atomic`** / **`claim_outbox_event_atomic`** | Nivel de **fila** (`FOR UPDATE SKIP LOCKED` con `locked_until` + fencing **`INSTANCE_ID`** y heartbeat **`90s`**) | **Read Committed** | **Fuerte (Strong)** (un único worker reclama cada fila; poison pills con `attempts >= max_attempts` pasan a `dead_letter`; `rag_sync_outbox` ignora filas con `data_sources.status = 'uploading'`) | **Síncrona / Estricta (Strict)** | **Atómica** (RPCs `SECURITY DEFINER`, `search_path=public, pg_temp`, exclusivas `service_role`, 1 transacción) |
| **Reconciliación Escrow & MCP 2 Fases (`EscrowReconciliationService` → `McpNodeRepository`)** | Nivel de **fila** (`FOR UPDATE` sobre `mcp_usage_log` y luego `users`) | **Read Committed** | **Fuerte (Strong)** (**fail-closed** en producción; fallback permitido solo con `NODE_ENV==='test'` + `42883`/`PGRST202`) | **Síncrona / Estricta (Strict)** | **Atómica** (`atomic_mcp_refund` solo acepta `'pending'`, `'error'`, `'timeout'`; `atomic_mcp_payout` solo `'success'`; índice parcial `idx_mcp_usage_log_pending_expires`) |
| **Replay Admin DLQ (`QueueAdminRepository`)** | Nivel de **fila** + registro en `audit_logs` | **Read Committed** | **Fuerte (Strong)** (allowlist `['job_queue', 'rag_sync_outbox', 'financial_events_outbox']`, redacción recursiva de secretos en payloads) | **Síncrona / Estricta (Strict)** | **Atómica por evento** (`GET /api/admin/queues/failed` + `POST /api/admin/queues/:queue/:id/replay`, exclusivo `SUPER_ADMIN`) |
| **`atomic_enqueue_ingestion_outbox`** | Nivel de **fila** (locks de escritura en `data_sources`, `rag_chunk_hashes`, `rag_sync_outbox`) | **Read Committed** | **Fuerte (Strong)** en PG; **Eventual** hacia Neo4j/Pinecone | **Síncrona / Estricta (Strict)** en PG | **Atómica** (RPC todo-o-nada en 1 transacción; compensada vía `dead_letter`) |
| **`RagSyncOutboxWorker` → Neo4j / Pinecone** | Nivel de **fila/nodo** (idempotencia por `UNIQUE(rag_id, content_hash)` y `MERGE`) | **Read Committed** (Neo4j / PG) | **Eventual (Eventual)** entre PG y Grafo/Vectores | **Síncrona / Estricta (Strict)** tras confirmar en Neo4j y `UPDATE data_sources` | **Saga / Outbox** (reintentos con backoff exponencial hasta `dead_letter`; valida BYODB DNS real vía `verifyByodbEndpointAsync` caché `60s`/máx. `200`) |
| **Guardas SQL Externo (`addSource` / `ingestSource` / `ingestSourceViaOutbox`)** | Sin bloqueo de escritura en validación previa; lectura MVCC verificando `(id, rag_id)` | **Read Committed** (PostgreSQL) | **Fuerte (Strong)** (evita filas huérfanas antes del `INSERT INTO data_sources`) | **Síncrona / Estricta (Strict)** | **Fail-closed pre-INSERT** (`validateSqlConnectionAsync` + proyección explícita `SQL_SOURCE_CONFIG_INGEST_FIELDS` sin `SELECT *`) |
| **`OrphanUploadJanitor` (`cleanup_uploading_source`)** | Nivel de **fila** (`FOR UPDATE` sobre `data_sources` en `'uploading'` > 15 min) | **Read Committed** | **Fuerte (Strong)** en PostgreSQL | **Síncrona / Estricta (Strict)** | **Atómica** (RPC `SECURITY DEFINER` cancela outbox y limpia fuente) |
| **`storageRetentionCron` (`MaintenanceRepository.purgeExpiredOperationalData`)** | Nivel de **fila** acotado por `ctid IN (SELECT ctid ... LIMIT v_limit)` (`500` filas/lote, máx. `5` lotes con pausa `200 ms`) | **Read Committed** (PostgreSQL) | **Fuerte (Strong)** en tablas operativas; **cero mutación** en tablas financieras (`transactions`, `escrow_holds`, `audit_logs`, `paypal_payments`, `campaign_settlement_ledger`) | **Síncrona / Estricta (Strict)** | **Atómica por lote** (RPC `SECURITY DEFINER`, `search_path=public, pg_temp`, exclusiva `service_role`; diferida por `SystemHealthGovernor`) |
| **`gracefulShutdown` (`drain()` en `SIGTERM`/`SIGINT`)** | Sin bloqueo BD nuevo (impide nuevos `claim_*` mientras concluyen los trabajos/outbox activos) | **Read Committed** | **Fuerte (Strong)** (evita cerrar Neo4j/ONNX/Redis mientras hay trabajos o outbox escribiendo) | **Síncrona / Estricta (Strict)** (persistencia confirmada antes de cerrar drivers) | **Secuencia determinista**: `server.close` → timers/SSE/MCP → `drain()` (`JobQueueService`, `RagSyncOutboxWorker`, `FinancialOutboxWorker`) → cierre Neo4j/ONNX/Redis |

---
