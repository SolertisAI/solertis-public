## Diagrama de Secuencia 2: Evaluación Sintética Ragas Asíncrona (Flujo Unificado M4)

Muestra la ejecución asíncrona unificada de un benchmark RAGAS mediante extracción segura con bloqueo `SKIP LOCKED`: el worker `evaluate-ragas` delega en `control_EvaluarRagasPodarGrafo` $\to$ `StandardRagasEvaluator` (con `EPSILON_DELTA_Q = 0.02`), notifica a `PruningSuggestionObserver` (con guarda `empty_usage_tracker`) y encola `prune-after-eval` con `evaluationResultId` sin retener el lock de evaluación.

```mermaid
sequenceDiagram
    autonumber
    actor Evaluator as Evaluador Data Scientist
    participant UI as "«boundary»<br/>Benchmark Dashboard"
    participant API as "«boundary»<br/>RagasEvaluationController"
    participant Sched as "«control»<br/>AdaptivePollScheduler (1s -> 15s)"
    participant Worker as "«control»<br/>JobQueueService Worker"
    participant Ctrl as "«control»<br/>control_EvaluarRagasPodarGrafo"
    participant Eval as "«control»<br/>StandardRagasEvaluator"
    participant Obs as "«control»<br/>PruningSuggestionObserver"
    participant PruneSvc as "«control»<br/>GraphPruningService"
    participant EvalEnt as "«entity»<br/>RagEvaluationResult / PruneCommand"
    participant SupaDB as "«boundary»<br/>Supabase PostgreSQL"
    participant LLM as "«boundary»<br/>LLM Provider (OpenAI/Gemini)"

    Evaluator->>UI: Selecciona Benchmark y hace clic en "Ejecutar Evaluación"
    UI->>API: POST /api/rags/:id/evaluate { evaluationModelId }
    API->>SupaDB: INSERT INTO job_queue (type = 'evaluate-ragas', status = 'created')
    SupaDB-->>API: OK (jobId)
    API->>Sched: wake() inmediato al enqueue()
    API-->>UI: 202 Accepted { jobId, status: 'RUNNING' }

    loop AdaptivePollScheduler (backoff 1 s -> 15 s, wake() inmediato, reconciliación de locks cada 60 s)
        Sched->>Worker: Dispara ciclo de drenado
        Worker->>SupaDB: RPC claim_job_atomic(p_instance_id, p_lock_until, p_now) [SKIP LOCKED]
        SupaDB-->>Worker: Retorna Job Payload ('evaluate-ragas')
    end

    Note over Worker,Ctrl: M4: require lazy de control_EvaluarRagasPodarGrafo (sin ciclo con JobQueueService)
    Worker->>Ctrl: procesarEvaluacionWorker(ragId, null, opts, benchmark, { enqueueJob })
    Ctrl->>Ctrl: createDefaultEvaluator({ enqueueJob })
    Ctrl->>Eval: evaluateAndPersist(ragId, opts, benchmark)
    Eval->>LLM: Invocación de preguntas sintéticas y respuestas (embedding role="query")
    LLM-->>Eval: Context y Generated Answers
    Eval->>Eval: Calcular Faithfulness, AnswerRelevance, Recall y deltaQ (EPSILON_DELTA_Q = 0.02)
    Eval->>EvalEnt: persistir resultado RAGAS
    EvalEnt->>SupaDB: INSERT INTO rag_evaluation_results (...) RETURNING id
    SupaDB-->>EvalEnt: evaluationResultId
    EvalEnt-->>Eval: evaluationResultId
    Eval->>Obs: onEvaluationCompleted(ragId, usageTracker, metrics, { evaluationResultId })
    alt usageTracker vacío (0 chunks recuperados)
        Note over Obs: Guarda empty_usage_tracker — log Pino y omite sugerencia de poda
        Obs-->>Eval: { skipped: true, reason: "empty_usage_tracker" }
    else usageTracker con hits
        Obs->>SupaDB: enqueue("prune-after-eval", { ragId, usageTracker, evaluationResultId })
        SupaDB-->>Obs: OK (pruneJobId)
        Obs->>Sched: wake() inmediato
        Obs-->>Eval: { queued: true }
    end
    Eval-->>Ctrl: { metrics, deltaQ, evaluatedAt, details }
    Ctrl-->>Worker: Resultado slim (sin usageTracker en job_queue.result)
    Worker->>SupaDB: UPDATE job_queue SET status = 'completed', result = slimResult

    Note over Worker,PruneSvc: Ejecución desacoplada del job prune-after-eval (libera LOCK_TTL_MS 5 min)
    Worker->>SupaDB: RPC claim_job_atomic(p_instance_id, p_lock_until, p_now) [prune-after-eval]
    SupaDB-->>Worker: { ragId, usageTracker, evaluationResultId }
    Worker->>PruneSvc: pruneUnusedDataNodes(ragId, usageTracker, { dryRun: true, evaluationResultId })
    PruneSvc->>EvalEnt: registrar comando de poda sugerido
    EvalEnt->>SupaDB: INSERT INTO graph_pruning_commands (evaluation_result_id, backup_snapshot.total_dato_nodes)
    SupaDB-->>EvalEnt: OK

    UI->>API: GET /api/rags/:id/evaluation-status
    API->>SupaDB: SELECT id, rag_id, status, overall_score, faithfulness, answer_relevance, context_recall, delta_q, evaluated_at FROM rag_evaluation_results WHERE rag_id = ragId
    Note over API,SupaDB: Proyección explícita de columnas (cumplimiento de BaseRepository sin SELECT *)
    SupaDB-->>API: { status: 'completed', overall_score: 0.89, deltaQ }
    API-->>UI: 200 OK (Métricas RAGAS y sugerencias de poda)
    UI-->>Evaluator: Despliega Reporte Gráfico de Calidad
```

### Niveles de Seguridad Transaccional (ACID y Cerramiento)

| Transacción / Operación | Cerramiento (*Locking*) | Aislamiento (ANSI SQL) | Consistencia | Durabilidad | Atomicidad |
| :--- | :--- | :--- | :--- | :--- | :--- |
| **Encolado `evaluate-ragas` / `prune-after-eval` (`INSERT job_queue`)** | Nivel de **fila** (inserción MVCC) | **Read Committed** | **Fuerte (Strong)** | **Síncrona / Estricta (Strict)** | **Atómica** (1 `INSERT` antes de responder `202 Accepted`) |
| **Reclamo de job (`claim_job_atomic`)** | Nivel de **fila** (`FOR UPDATE SKIP LOCKED` con `LOCK_TTL_MS = 5 min`) | **Read Committed** | **Fuerte (Strong)** (exclusión mutua entre workers) | **Síncrona / Estricta (Strict)** | **Atómica** (RPC `SECURITY DEFINER` en 1 transacción) |
| **Persistencia de `rag_evaluation_results` y `graph_pruning_commands`** | Nivel de **fila** (inserción + `state_version` optimista en comandos de poda) | **Read Committed** | **Fuerte (Strong)** en PostgreSQL; **Eventual** respecto a la ejecución diferida de poda | **Síncrona / Estricta (Strict)** | **Atómica por etapa** (desacoplada en 2 jobs independientes para no retener locks durante inferencia LLM) |

---
