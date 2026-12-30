relacionado con 
- [D_CU](../D_CU.md)
- [CU_Actor_01_Tecnico_Creador](CU_Actor_01_Tecnico_Creador.md)
- [DER_03_Campanas_Escrow_RLHF_RAGAS](../D_entidad_Relacion/DER_03_Campanas_Escrow_RLHF_RAGAS.md)
- [DER_02_Nodos_RAG_Config_Fuentes_Ingesta](../D_entidad_Relacion/DER_02_Nodos_RAG_Config_Fuentes_Ingesta.md)
- [DER_07_Grafo_Vectores_Neo4j](../D_entidad_Relacion/DER_07_Grafo_Vectores_Neo4j.md)

# Arquitectura y Diseño CU05: Evaluar con Ragas y Podar Grafo

## 1. Ficha Funcional

- **Objetivo**: Evaluar la calidad semántica de un nodo RAG mediante métricas RAGAS (*Faithfulness*, *Answer Relevance*, *Context Recall*, *Context Precision* y $\Delta Q$), generar sugerencias de poda *dry-run* de nodos de datos sin uso y ejecutar la poda física aprobada en Neo4j/Pinecone preservando `total_dato_nodes`.
- **Actores**:
  - **Iniciador**: Propietario del RAG (`creator_id`) desde `BenchmarkEvalUI`.
  - **Secundarios**: `BackgroundWorker` (`evaluate-ragas` y `prune-after-eval`), Supabase PostgreSQL, Neo4j / Pinecone (`Neo4jGraphDB`), APIs LLM (`LLMExternalAPI`).
- **Precondiciones**:
  - Sesión JWT válida y propiedad verificada del nodo RAG (`ragNode.creator_id === userId`).
  - Existencia de benchmark asociado en `benchmarks` y claves descifrables del modelo evaluador/juez.
  - Para aplicar poda (`POST /api/rags/:id/prune/apply`): existencia de sugerencias pendientes en `graph_pruning_commands` / `rag_configs.advanced.pruning_suggestions`.
- **Flujo Principal**:
  1. `BenchmarkEvalUI` solicita `POST /api/rags/:id/evaluate { evaluationModelId }`.
  2. `Middleware.requireAuth` autentica el JWT y `control_EvaluarRagasPodarGrafo` valida propiedad del nodo.
  3. `StandardRagasEvaluator.prepareEvaluation` valida modelos/claves y encola `evaluate-ragas` (*zero-secrets*, Regla R4) en `JobQueueService` (`wake()`), devolviendo `jobIds` (`useAsyncJob` pollea cada 2,000 ms).
  4. `BackgroundWorker` reclama el job y ejecuta `control_EvaluarRagasPodarGrafo.procesarEvaluacionWorker`, que instancia el evaluador vía `createDefaultEvaluator({ enqueueJob })`.
  5. `StandardRagasEvaluator.evaluateAndPersist` (**Template Method**) carga credenciales en runtime con `RagExecutionContext.load(ragId)`, recupera contexto (`priority: 'cron'`, `role: 'query'`), ejecuta `IRagasMetricStrategy`, calcula $\Delta Q$ y persiste `RagEvaluationResult`, `RagNode` y `RagConfig.advanced.ragasMetrics` (Regla R5).
  6. `PruningSuggestionObserver` recibe `onEvaluationCompleted(ragId, usageTracker, metrics, meta)`; si `usageTracker` no está vacío, encola `prune-after-eval` con `{ evaluationResultId }` y `GraphPruningService` persiste la sugerencia vía `GraphPruningRepository.createSuggestion` con `total_dato_nodes` en `backup_snapshot`.
  7. Cuando el creador pulsa *Aplicar Poda* (`POST /api/rags/:id/prune/apply`), `PruneGraphCommand.execute()` invoca `pruneUnusedDataNodes`, limpia huérfanos y marca la poda ejecutada vía `GraphPruningRepository.markExecuted`.
- **Flujos Alternativos y Errores**:

| Condición | Comportamiento / Código |
| :--- | :--- |
| JWT inválido o usuario no es creador | `401 Unauthorized` / `403 Forbidden` |
| `SystemHealthGovernor` en modo `CRITICAL` durante worker | `LLMHelper` rechaza con `SYSTEM_CRITICAL_DEFERRED` (`503`); el job se reintenta con backoff |
| `usageTracker` vacío al finalizar evaluación | `PruningSuggestionObserver` omite `prune-after-eval` (`empty_usage_tracker`) |
| Sugerencias de poda vacías o ya aplicadas en `/prune/apply` | `400 Bad Request` (`Sin sugerencias pendientes`) |

- **Postcondiciones**: Evaluación persistida en `rag_evaluation_results` y `rag_configs.advanced.ragasMetrics`; sugerencia de poda registrada (si `usageTracker` no vacío) y nodos no utilizados eliminados del grafo tras confirmación.
- **Reglas de Negocio Clave**:
  - **R4 (Zero-Secrets)**: `job_queue` nunca serializa API keys ni credenciales Neo4j/Pinecone.
  - **R5**: `advanced.ragasEnabledMetrics` (booleanos) separado de `advanced.ragasMetrics` (puntajes).
  - **M1/M3/M4/M6**: `priority: 'cron'` explícito en `LLMHelper`, `Xenova/multilingual-e5-small` (384d) único modelo Edge activo, `EPSILON_DELTA_Q = 0.02`, y `total_dato_nodes` preservado en `backup_snapshot`.
  - **Hardening RPC `search_community_benchmarks` (Fase 1, 2026-12-30 — `D03`)**: la RPC `SECURITY DEFINER` `search_community_benchmarks` queda restringida exclusivamente a `service_role` (`REVOKE ALL ... FROM PUBLIC, anon, authenticated`) con `search_path = public, pg_temp` (migración `20261230120000_phase1_security_rpc_hardening.sql`); toda consulta desde frontend pasa vía backend (`GET /api/rags/community/search`).

---

## 2. Contrato de Interfaz (API / Trigger)

- **Endpoints / Triggers**:
  - `POST /api/rags/:id/evaluate`: Encola evaluación RAGAS asíncrona.
  - `POST /api/rags/:id/prune/apply`: Ejecuta físicamente el `PruneGraphCommand` pendiente.
  - `POST /api/rags/:id/prune/:commandId/undo`: Revierte una poda ejecutada restaurando el snapshot previo (`PruneGraphCommand.undo()`).
  - `GET /api/rags/:id/prune/history`: Consulta el historial de sugerencias y comandos de poda del nodo RAG (`graph_pruning_commands`).
  - Triggers internos: `BackgroundWorker` (`evaluate-ragas`, `prune-after-eval`).
- **Entrada Clave**: `{ evaluationModelId }` (en `/evaluate`).
- **Respuestas HTTP Esperadas**:
  - `202 Accepted` / `200 OK`: `{ status: "RUNNING", jobIds }` (en `/evaluate`) o `{ prunedCount, status: "success" }` (en `/prune/apply`).
  - `400 Bad Request` / `401 Unauthorized` / `403 Forbidden` / `503 Service Unavailable` (`SYSTEM_CRITICAL_DEFERRED`).

---

En este documento se presenta la arquitectura vigente implementada para el **Caso de Uso 05**, aplicando el patrón GRASP de **Fabricación Pura**, la arquitectura **BCE (Boundary-Control-Entity)** y los **Patrones de Diseño GoF (Gamma et al.)**:
- **`<<boundary>>`**: Pantalla de interfaz (`BenchmarkEvalUI`) y fronteras de comunicación externa hacia bases de datos y servicios de inferencia (`Database`, `Neo4jGraphDB`, `LLMExternalAPI`).
- **`<<control>>`**: Controlador de caso de uso de fabricación pura (`control_EvaluarRagasPodarGrafo`), evaluador abstracto con método plantilla, estrategias de métricas RAGAS y algoritmos de poda, comandos encapsulados de poda, observadores y resolución unificada de contexto/credenciales en runtime (`RagExecutionContext`, `Neo4jTenantRouter`, `EmbeddingConfigResolver`).
- **`<<interface>>`**: Abstracciones para estrategias de evaluación (`IRagasMetricStrategy`), estrategias de poda (`IPruningStrategy`), comandos (`IGraphCommand`) y observadores (`IEvaluationObserver`).
- **`<<entity>>`**: Entidades del dominio (`RagNode`, `RagConfig`, `Benchmark`, `RagEvaluationModel`, `RagEvaluationResult`).

---

## 3. Patrones de Diseño GoF (Gamma) Aplicados

En la implementación actual de `RagasEvaluationService` y `GraphPruningService`, el cálculo de métricas sintéticas y la poda de nodos sin uso se realizan mediante funciones acopladas. La aplicación de patrones GoF introduce extensibilidad y separación de responsabilidades:

| Patrón GoF | Categoría | Responsabilidad arquitectónica que resuelve | Aplicación en la arquitectura actual |
| :--- | :--- | :--- | :--- |
| **Strategy** | Comportamiento | 1) Las métricas RAGAS (*Faithfulness*, *Answer Relevance*, *Context Recall*, *Context Precision*) están codificadas rígidamente.<br>2) La detección de candidatos a podar en el grafo puede variar (por tasa de aciertos 0, por baja centralidad o por nodos huérfanos). | 1) **`IRagasMetricStrategy`** con estrategias concretas (`FaithfulnessMetricStrategy`, `AnswerRelevanceMetricStrategy`, `ContextRecallMetricStrategy`, **`ContextPrecisionMetricStrategy`**).<br>2) **`IPruningStrategy`** (`ZeroHitPruningStrategy`, **`OrphanNodePruningStrategy`**) inyectada en `GraphPruningService`. |
| **Template Method** | Comportamiento | El flujo de evaluación sigue un ciclo de vida invariable (cargar benchmark $\to$ recuperar contexto $\to$ invocar estrategias de métricas con LLM juez $\to$ calcular $\Delta Q$ $\to$ persistir resultados $\to$ notificar observadores). | **`AbstractRagasEvaluator`** define el método plantilla `evaluateAndPersist()`, delegando los pasos variables (`retrieveGraphContext()`, `runMetricStrategies()`, `computeSemanticLift()`) a `StandardRagasEvaluator`. |
| **Command** | Comportamiento | La poda de grafo opera en dos fases: cálculo de sugerencias en modo *dry-run* y ejecución física diferida bajo aprobación humana (`POST /:id/prune/apply`). | **`IGraphCommand`** implementado por **`PruneGraphCommand`** (`execute()`, `undo()`). Encapsula el lote de nodos candidatos, preserva `total_dato_nodes` en `backup_snapshot` durante `execute()` (M6), permite auditar la acción y habilita la reversión mediante snapshot previo. |
| **Observer** | Comportamiento | Al finalizar la evaluación en el worker asíncrono, este encola manualmente el cálculo de sugerencias de poda, acoplando evaluación y mantenimiento del grafo. | **`IEvaluationObserver`** implementado por **`PruningSuggestionObserver`** con `enqueueJob` inyectado desde **`createDefaultEvaluator(deps)`**. Cuando `StandardRagasEvaluator` finaliza vía `control_EvaluarRagasPodarGrafo.procesarEvaluacionWorker`, el observador aplica la guarda `empty_usage_tracker` y encola asíncronamente `prune-after-eval` con `evaluationResultId` y payload *slim*, preservando `EPSILON_DELTA_Q = 0.02` (M4). |
| **Facade / Factory Method** | Estructural / Creacional | `prepareEvaluation` y `evaluateNode` duplicaban consultas a `rag_nodes`/`rag_configs`, descifrado de credenciales Neo4j/Pinecone y mapeo de embeddings (con fallbacks rotos para modelos locales `Xenova/*`). | **`RagExecutionContext.load(ragId)`** centraliza la carga y normalización del contexto delegando en **`Neo4jTenantRouter`** (`buildCredentials(dbEngine, config, rag)` para `aura_personal`, `render_community` y `byodb`, con `driverCache` LRU+TTL con *refcount*) y **`EmbeddingConfigResolver`** (`resolveEmbeddingSpec` fijando `Xenova/multilingual-e5-small` 384d como único modelo Edge AI activo; 768d/`bge-small`/`nomic-embed` retirados). |

> [!IMPORTANT]
> **Contratos arquitectónicos vigentes (R4, R5 y Mejoras M1/M3/M4/M6)**:
> - **R4 (Zero-Secrets en `job_queue`)**: `prepareEvaluation(ragId, evaluationModelId)` valida la existencia y descifrabilidad de las claves del modelo juez y de los modelos de evaluación, pero encola únicamente `{ ragId, opts: { evaluationModelId, topK, judgeTemperature, inferenceTemperature } }`. En ejecución asíncrona, el worker (`evaluateNode`) resuelve `inferenceKey`, `judgeKey`, `judgeProvider`, `storeCredentials` y `embedding` en runtime vía `RagExecutionContext.load(ragId)` y `EvaluationRepository`.
> - **R5 (Separación de métricas en `rag_configs.advanced`)**: `advanced.ragasEnabledMetrics` almacena exclusivamente los flags booleanos de la UI, mientras que `advanced.ragasMetrics` persiste únicamente los puntajes numéricos RAGAS (`faithfulness`, `answerRelevance`, `contextPrecision`, `contextRecall`, `deltaQ`, `evaluatedAt`, `previousEvaluation`).
> - **M1 y M3 (Modelo Edge Único, Cola con `priority: 'cron'` y prefijos E5 en evaluación)**: `RagasEvaluationService` vectoriza las preguntas del benchmark con `role: 'query'` (prefijos E5 opt-in bajo `EDGE_AI_E5_PREFIXES_ENABLED=false`) e invoca `LLMHelper` pasando explícitamente **`priority: 'cron'`** (cola serializada `EDGE_AI` de concurrencia 1 con prioridad `'query' > 'ingest' > 'cron'`, nunca inferida desde `opts.role`, y diferida/rechazada si `SystemHealthGovernor` está en `CRITICAL`). **`Xenova/multilingual-e5-small` (384d)** es el único modelo Edge AI activo (`bge-small` y `nomic-embed` 768d quedan con `removed: true` y rechazo explícito en `LLMHelper`), operando con `EDGE_AI_ONNX_THREADS=1`, TTL `EDGE_AI_PIPELINE_TTL_MS=300000` y `dispose()` idempotente.
> - **M4 (Unificación de `evaluate-ragas` y encolado `prune-after-eval`)**: El worker `evaluate-ragas` ejecuta de forma unificada vía `control_EvaluarRagasPodarGrafo.procesarEvaluacionWorker`; al concluir, `PruningSuggestionObserver` valida la guarda `empty_usage_tracker` y encola `prune-after-eval` con `evaluationResultId` y payload *slim*, preservando el umbral `EPSILON_DELTA_Q = 0.02`.
> - **M6 (Proyección escalar de `total_dato_nodes`)**: `total_dato_nodes` se persiste dentro de `graph_pruning_commands.backup_snapshot`, se preserva durante `PruneGraphCommand.execute()` y se proyecta escalarmente en `RagCrudService.getRagById` vía `total_dato_nodes:backup_snapshot->total_dato_nodes` sin descargar el JSON completo del snapshot.

---

## 4. Diagrama de Clases

El diagrama refleja los patrones **Template Method**, **Strategy**, **Command** y **Observer**, asegurando correspondencia exacta con todas las llamadas del diagrama de secuencia.

```mermaid
classDiagram
    class BenchmarkEvalUI {
        <<boundary>>
        +solicitarEvaluacion(ragId, evaluationModelId)
        +solicitarAplicarPoda(ragId)
        +mostrarEstadoEvaluacion(status)
        +mostrarResultadoPoda(data)
    }

    class Database {
        <<boundary>>
        +getUser(token)
        +getRagNode(ragId)
        +getBenchmarkByRagId(ragId)
        +getRagConfig(ragId)
        +insertJobQueue(type, payload)
        +claimNextJob(workerId)
        +insertEvaluationResult(resultData)
        +updateRagNodeMetrics(ragId, accuracy, recall)
        +updatePruningSuggestions(ragId, suggestions)
        +markPruningApplied(ragId)
    }

    class Neo4jGraphDB {
        <<boundary>>
        +retrieveContext(storeCredentials, questionEmbedding, ragId, topK, query)
        +getChunkIds(ragId)
        +pruneUnusedDataNodes(candidateIds, ragId)
        +deleteDataNodes(batch, ragId)
        +cleanOrphans(ragId)
        +restoreNodesSnapshot(ragId, snapshotNodes)
    }

    class LLMExternalAPI {
        <<boundary>>
        +generateAnswers(context, prompt)
        +scorePrompt(metricPrompt, variables)
    }

    class Middleware {
        <<control>>
        +requireAuth(req, token)
    }

    class BackgroundWorker {
        <<control>>
        +pollEvaluationJobs()
    }

    class control_EvaluarRagasPodarGrafo {
        <<control>>
        -String ragId
        -String creatorId
        -String evaluationModelId
        -Object benchmarkData
        -Object currentMetrics
        -Numeric deltaQ
        -Object usageTracker
        -Object pruningSuggestions
        +createDefaultEvaluator(deps)
        +ejecutarEvaluacionRagas(ragId, evaluationModelId, userId)
        +validarPropiedadNodo(ragId, userId)
        +procesarEvaluacionWorker(ragId, opts)
        +ejecutarPodaGrafo(ragId, userId)
    }

    %% Patrón Template Method para el ciclo de evaluación
    class AbstractRagasEvaluator {
        <<control>>
        #List~IEvaluationObserver~ observers
        #List~IRagasMetricStrategy~ metricStrategies
        +attachObserver(observer)
        +notifyEvaluationCompleted(ragId, usageTracker, metrics)
        +prepareEvaluation(ragId, evaluationModelId)
        +evaluateNode(ragId, neo4jConfig, opts, benchmark)
        +evaluateAndPersist(ragId, opts, benchmark)
        #retrieveGraphContext(ragId, query)*
        #runMetricStrategies(context, answer, groundTruth)*
        #computeSemanticLift(ragId, newScore)*
    }

    class StandardRagasEvaluator {
        <<control>>
        +retrieveGraphContext(ragId, query)
        +runMetricStrategies(context, answer, groundTruth)
        +computeSemanticLift(ragId, newScore)
    }

    %% Fachada unificada de contexto, ruteo multi-tenant y embeddings
    class RagExecutionContext {
        <<control>>
        +load(ragId)
        +fromLoaded(rag, config)
    }

    class Neo4jTenantRouter {
        <<control>>
        +buildCredentials(dbEngine, config, rag)
        +resolveCredentials(dbEngine, config, rag)
        +normalizeTier(rawTier, config)
    }

    class EmbeddingConfigResolver {
        <<control>>
        +resolveEmbeddingSpec(config, rag)
    }

    %% Patrón Strategy para Métricas RAGAS
    class IRagasMetricStrategy {
        <<interface>>
        +computeScore(context, answer, groundTruth, llmApi)
    }

    class FaithfulnessMetricStrategy {
        <<control>>
        +computeScore(context, answer, groundTruth, llmApi)
    }

    class AnswerRelevanceMetricStrategy {
        <<control>>
        +computeScore(context, answer, groundTruth, llmApi)
    }

    class ContextRecallMetricStrategy {
        <<control>>
        +computeScore(context, answer, groundTruth, llmApi)
    }

    class ContextPrecisionMetricStrategy {
        <<control>>
        +computeScore(context, answer, groundTruth, llmApi)
    }

    %% Patrón Observer para disparar sugerencias de poda post-evaluación
    class IEvaluationObserver {
        <<interface>>
        +onEvaluationCompleted(ragId, usageTracker, metrics, meta)
    }

    class PruningSuggestionObserver {
        <<control>>
        -Function enqueueJob
        +onEvaluationCompleted(ragId, usageTracker, metrics, meta)
    }

    %% Patrón Strategy + Command para Poda de Grafo
    class GraphPruningService {
        <<control>>
        -IPruningStrategy pruningStrategy
        +setPruningStrategy(strategy)
        +analyzeAndSuggestPruning(ragId, usageTracker, opts)
        +createPruneCommand(ragId, candidates)
    }

    class GraphPruningRepository {
        <<control>>
        +createSuggestion(ragId, candidates, backupSnapshot)
        +markExecuted(ragId, commandId)
    }

    class IPruningStrategy {
        <<interface>>
        +identifyCandidates(allChunkIds, usageTracker)
    }

    class ZeroHitPruningStrategy {
        <<control>>
        +identifyCandidates(allChunkIds, usageTracker)
    }

    class OrphanNodePruningStrategy {
        <<control>>
        +identifyCandidates(allChunkIds, usageTracker)
    }

    class IGraphCommand {
        <<interface>>
        +execute()
        +undo()
    }

    class PruneGraphCommand {
        <<control>>
        -String ragId
        -String[] candidateIds
        -Integer totalDatoNodes
        -Object backupSnapshot
        +execute()
        +undo()
    }

    class JobQueueService {
        <<control>>
        +enqueue(jobType, zeroSecretsPayload)
        +wake()
    }

    class RagNode {
        <<entity>>
        +String id
        +UUID creator_id
        +String db_engine
        +String storage_tier
        +Numeric accuracy
        +Numeric recall
        +Numeric overall_score
        +DateTime updated_at
        +new(data)
        +findById(ragId)
        +updateMetrics(ragId, accuracy, recall)
    }

    class RagConfig {
        <<entity>>
        +UUID id
        +String rag_id
        +String inference_model
        +String embedding_model
        +JSONB benchmarks
        +JSONB advanced
        +new(data)
        +findByRagId(ragId)
        +updatePruningSuggestions(ragId, suggestions)
        +markPruningApplied(ragId)
    }

    class Benchmark {
        <<entity>>
        +UUID id
        +String rag_id
        +String title
        +JSONB questions
        +new(data)
        +findByRagId(ragId)
    }

    class RagEvaluationModel {
        <<entity>>
        +UUID id
        +String rag_id
        +String provider
        +String model_name
        +String api_key_enc
        +new(data)
        +findModelsByRag(ragId)
    }

    class RagEvaluationResult {
        <<entity>>
        +UUID id
        +String rag_id
        +UUID evaluation_model_id
        +Numeric faithfulness
        +Numeric answer_relevance
        +Numeric context_recall
        +Numeric delta_q
        +Numeric overall_score
        +DateTime evaluated_at
        +new(data)
        +create(resultData)
    }

    %% Relaciones de invocación inicial
    BenchmarkEvalUI ..> Middleware : envia_solicitud
    Middleware ..> control_EvaluarRagasPodarGrafo : delega_control
    Middleware ..> Database : verifica_token
    BackgroundWorker ..> control_EvaluarRagasPodarGrafo : procesa_job_asincrono
    BackgroundWorker ..> Database : reclama_trabajo
    JobQueueService ..> Database : encola_trabajo

    %% Relaciones Template Method, Strategy y Observer en Evaluación
    AbstractRagasEvaluator <|-- StandardRagasEvaluator
    AbstractRagasEvaluator o-- IRagasMetricStrategy : ejecuta_estrategias
    IRagasMetricStrategy <|.. FaithfulnessMetricStrategy
    IRagasMetricStrategy <|.. AnswerRelevanceMetricStrategy
    IRagasMetricStrategy <|.. ContextRecallMetricStrategy
    IRagasMetricStrategy <|.. ContextPrecisionMetricStrategy
    AbstractRagasEvaluator o-- IEvaluationObserver : notifica
    IEvaluationObserver <|.. PruningSuggestionObserver
    PruningSuggestionObserver ..> GraphPruningService : dispara_analisis_dryrun

    %% Relaciones Strategy y Command en Poda
    GraphPruningService o-- IPruningStrategy : aplica_criterio
    IPruningStrategy <|.. ZeroHitPruningStrategy
    IPruningStrategy <|.. OrphanNodePruningStrategy
    GraphPruningService ..> PruneGraphCommand : instancia_comando
    IGraphCommand <|.. PruneGraphCommand
    PruneGraphCommand ..> Neo4jGraphDB : ejecuta_borrado_y_limpieza
    PruneGraphCommand ..> RagConfig : marca_poda_aplicada

    %% Relaciones del controlador hacia servicios y entidades
    control_EvaluarRagasPodarGrafo ..> StandardRagasEvaluator : delega_evaluacion
    control_EvaluarRagasPodarGrafo ..> GraphPruningService : solicita_comando_poda
    control_EvaluarRagasPodarGrafo ..> IGraphCommand : invoca_execute
    control_EvaluarRagasPodarGrafo ..> JobQueueService : encola_evaluacion
    control_EvaluarRagasPodarGrafo ..> RagNode : consulta_propiedad
    control_EvaluarRagasPodarGrafo ..> Benchmark : consulta_benchmark
    control_EvaluarRagasPodarGrafo ..> RagConfig : consulta_config

    StandardRagasEvaluator ..> RagExecutionContext : carga_contexto_unificado
    RagExecutionContext ..> Neo4jTenantRouter : resuelve_storeCredentials
    RagExecutionContext ..> EmbeddingConfigResolver : resuelve_embedding_spec
    RagExecutionContext ..> RagNode : consulta_nodo_y_tier
    RagExecutionContext ..> RagConfig : consulta_config
    StandardRagasEvaluator ..> Neo4jGraphDB : lee_contexto
    StandardRagasEvaluator ..> LLMExternalAPI : genera_respuesta
    IRagasMetricStrategy ..> LLMExternalAPI : evalua_metrica
    StandardRagasEvaluator ..> RagEvaluationModel : consulta_modelos
    StandardRagasEvaluator ..> RagEvaluationResult : crea_resultado
    StandardRagasEvaluator ..> RagNode : actualiza_score
    StandardRagasEvaluator ..> RagConfig : persiste_ragasMetrics_R5
    GraphPruningService ..> Neo4jGraphDB : obtiene_chunks
    GraphPruningService ..> GraphPruningRepository : persiste_sugerencias
    GraphPruningRepository ..> Database : graph_pruning_commands
    PruneGraphCommand ..> GraphPruningRepository : markExecuted
    GraphPruningService ..> RagConfig : guarda_sugerencias

    %% Relaciones de Entidades hacia Database
    RagNode ..> Database : persiste_y_consulta
    RagConfig ..> Database : persiste_y_consulta
    Benchmark ..> Database : consulta_benchmark
    RagEvaluationModel ..> Database : consulta_modelos
    RagEvaluationResult ..> Database : persiste_resultado

    %% Relaciones estructurales entre entidades
    RagNode "1" *-- "1" RagConfig : posee
    RagNode "1" -- "*" RagEvaluationModel : configura
    RagEvaluationModel "1" -- "*" RagEvaluationResult : produce
    RagNode "1" -- "*" RagEvaluationResult : evaluado_por
    RagNode "1" -- "0..1" Benchmark : referenciado_en
```

---

## 5. Diagrama de Secuencia

El diagrama de secuencia muestra en detalle la ejecución del **Template Method** en `StandardRagasEvaluator`, la iteración polimórfica sobre **`IRagasMetricStrategy`** (**Strategy**), la notificación automática a **`PruningSuggestionObserver`** (**Observer**) y la ejecución encapsulada de la poda mediante **`PruneGraphCommand`** (**Command**).

```mermaid
sequenceDiagram
    autonumber
    actor Tec as Propietario del RAG (Modo Técnico)
    participant UI as "«boundary»<br/>BenchmarkEvalUI"
    participant MW as "«control»<br/>Middleware"
    participant Ctrl as "«control»<br/>control_EvaluarRagasPodarGrafo"
    participant JQ as "«control»<br/>JobQueueService"
    participant Worker as "«control»<br/>BackgroundWorker"
    participant Eval as "«control»<br/>StandardRagasEvaluator"
    participant Ctx as "«control»<br/>RagExecutionContext"
    participant Router as "«control»<br/>Neo4jTenantRouter"
    participant EmbRes as "«control»<br/>EmbeddingConfigResolver"
    participant MetricStrat as "«interface»<br/>IRagasMetricStrategy"
    participant Obs as "«control»<br/>PruningSuggestionObserver"
    participant PruneSvc as "«control»<br/>GraphPruningService"
    participant PruneStrat as "«interface»<br/>IPruningStrategy"
    participant PruneCmd as "«control»<br/>PruneGraphCommand"
    participant DB as "«boundary»<br/>Database"
    participant Neo4j as "«boundary»<br/>Neo4jGraphDB"
    participant LLM as "«boundary»<br/>LLMExternalAPI"
    participant RagEnt as "«entity»<br/>RagNode"
    participant CfgEnt as "«entity»<br/>RagConfig"
    participant BenchEnt as "«entity»<br/>Benchmark"
    participant EvalModEnt as "«entity»<br/>RagEvaluationModel"
    participant EvalResEnt as "«entity»<br/>RagEvaluationResult"

    %% Fase 1: Solicitud y Encolamiento de Evaluación
    Tec->>UI: Clic en "Ejecutar Evaluación RAGAS" (solicitarEvaluacion)
    UI->>MW: POST /api/rags/:id/evaluate { evaluationModelId } + Bearer JWT
    MW->>MW: requireAuth(req, token)
    MW->>DB: getUser(token)
    DB-->>MW: user
    alt No autenticado (JWT inválido)
        MW-->>UI: 401 Unauthorized
    else Autenticado
        MW->>Ctrl: ejecutarEvaluacionRagas(ragId, evaluationModelId, userId)
        Ctrl->>Ctrl: validarPropiedadNodo(ragId, userId)
        Ctrl->>RagEnt: findById(ragId)
        RagEnt->>DB: getRagNode(ragId)
        DB-->>RagEnt: nodeData
        RagEnt->>RagEnt: new(nodeData)
        RagEnt-->>Ctrl: node { creator_id }
        alt No es creador del nodo
            Ctrl-->>UI: 403 Forbidden
        else Propiedad validada
            Ctrl->>Eval: prepareEvaluation(ragId, evaluationModelId)
            Eval->>Ctx: load(ragId)
            Ctx->>Router: buildCredentials(dbEngine, config, rag)
            Router-->>Ctx: storeCredentials (aura_personal | render_community | byodb)
            Ctx->>EmbRes: resolveEmbeddingSpec(config, rag)
            EmbRes-->>Ctx: embeddingSpec (edge-ai Xenova/multilingual-e5-small 384d o remoto)
            Ctx-->>Eval: ctx { rag, config, storeCredentials, embedding }
            Eval->>EvalModEnt: findModelsByRag(ragId)
            EvalModEnt->>DB: getEvaluationModels(ragId)
            DB-->>EvalModEnt: modelsData
            EvalModEnt->>EvalModEnt: new(modelsData)
            EvalModEnt-->>Eval: models (valida descifrabilidad de judgeKey y api_key_enc sin serializar)
            Eval-->>Ctrl: { jobs }
            loop Por cada trabajo de evaluación (R4 Zero-Secrets)
                Ctrl->>JQ: enqueue("evaluate-ragas", { ragId, opts: { evaluationModelId, topK, judgeTemperature, inferenceTemperature } })
                JQ->>DB: insertJobQueue("evaluate-ragas", payloadSinSecretos)
                DB-->>JQ: jobId
                JQ->>JQ: wake()
            end
            Ctrl-->>UI: mostrarEstadoEvaluacion({ status: "RUNNING", jobIds })
            Note over UI: useAsyncJob pollea cada 2_000 ms solo con jobs activos y refetchOnWindowFocus: true
        end
    end

    %% Fase 2: Template Method + Strategy en el Worker Asíncrono
    Worker->>Worker: pollEvaluationJobs() vía AdaptivePollScheduler (backoff 1 s -> 15 s en reposo, drenaje inmediato si hadWork)
    Worker->>DB: claimNextJob("evaluate-ragas")
    DB-->>Worker: job { ragId, opts } (sin API keys — R4)
    Note over Worker,DB: Fase 0: sin trabajo pendiente JobQueueService espacia el sondeo de job_queue hasta 15 s y solo reconcilia locks expirados cada 60 s (LOCK_RECONCILE_INTERVAL_MS), enqueue() llama scheduler.wake() para latencia ~0 ms
    Worker->>Ctrl: procesarEvaluacionWorker(ragId, opts)
    Ctrl->>Ctrl: createDefaultEvaluator({ enqueueJob })
    Ctrl->>BenchEnt: findByRagId(ragId)
    BenchEnt->>DB: getBenchmarkByRagId(ragId)
    DB-->>BenchEnt: benchmarkData
    BenchEnt->>BenchEnt: new(benchmarkData)
    BenchEnt-->>Ctrl: benchmark

    rect rgb(240, 248, 255)
        Note over Ctrl,LLM: Patrones Template Method + Strategy + Resolución Runtime (R4/R5)
        Ctrl->>Eval: evaluateAndPersist(ragId, opts, benchmark)
        Eval->>Ctx: load(ragId)
        Ctx->>Router: buildCredentials(dbEngine, config, rag)
        Router-->>Ctx: storeCredentials
        Ctx->>EmbRes: resolveEmbeddingSpec(config, rag)
        EmbRes-->>Ctx: embedding (edge-ai Xenova/multilingual-e5-small 384d o remoto)
        Ctx-->>Eval: ctx { storeCredentials, embedding, config }
        Eval->>EvalModEnt: findModelsByRag(ragId)
        EvalModEnt-->>Eval: resuelve inferenceKey, judgeKey y judgeProvider en runtime (R4)
        Eval->>Eval: retrieveGraphContext(ragId, query)
        Note over Eval: M1/M3: vectoriza con role='query' y priority='cron' en cola LLMHelper (concurrencia 1, query > ingest > cron, timeout 120 s para cron, single-flight inFlightEmbeddings), único Edge Xenova/multilingual-e5-small (384d)
        Note over Eval,LLM: Fase 1: si SystemHealthGovernor está en CRITICAL, LLMHelper rechaza la tarea cron con SYSTEM_CRITICAL_DEFERRED (503) y el job se reintenta con backoff en lugar de persistir ragasMetrics con deltaQ = 0
        Eval->>Neo4j: retrieveContext(storeCredentials, questionEmbedding, ragId, topK, query)
        Note right of Neo4j: driverCache LRU+TTL con refcount, caché SHOW INDEXES (5 min), timeout 8000 ms en vectorSearch y filtro Pinecone frequency_level != 0
        Neo4j-->>Eval: context y usageTracker
        Eval->>LLM: generateAnswers(context, prompt)
        LLM-->>Eval: generatedAnswer

        Eval->>Eval: runMetricStrategies(context, generatedAnswer, groundTruth)
        loop Para cada estrategia (Faithfulness, AnswerRelevance, ContextRecall, ContextPrecision)
            Eval->>MetricStrat: computeScore(context, generatedAnswer, groundTruth, LLM)
            MetricStrat->>LLM: scorePrompt(metricPrompt, variables)
            LLM-->>MetricStrat: rawScore
            MetricStrat-->>Eval: metricScore
        end

        Eval->>Eval: computeSemanticLift(ragId, overallScore)
        Eval->>CfgEnt: persistMetrics (R5: advanced.ragasMetrics numéricos preservando advanced.ragasEnabledMetrics booleanos)
        Eval->>EvalResEnt: create(resultData)
        EvalResEnt->>DB: insertEvaluationResult(resultData)
        DB-->>EvalResEnt: resultRow
        EvalResEnt->>EvalResEnt: new(resultRow)
        EvalResEnt-->>Eval: { evaluationResultId }
        Eval->>RagEnt: updateMetrics(ragId, accuracy, recall)
        RagEnt->>DB: updateRagNodeMetrics(ragId, accuracy, recall)
        DB-->>RagEnt: updatedNodeRow
        RagEnt->>RagEnt: new(updatedNodeRow)
        RagEnt-->>Eval: ragEnt
    end

    %% Fase 3: Patrón Observer + Strategy para Sugerencias de Poda (Dry-Run)
    rect rgb(255, 248, 240)
        Note over Eval,PruneStrat: Patrones Observer + Strategy (M4/M6): Guarda empty_usage_tracker y encolado prune-after-eval
        Eval->>Eval: notifyEvaluationCompleted(ragId, usageTracker, metrics, { evaluationResultId })
        Eval->>Obs: onEvaluationCompleted(ragId, usageTracker, metrics, { evaluationResultId })
        alt usageTracker vacío (empty_usage_tracker)
            Obs-->>Eval: omite encolado prune-after-eval
        else usageTracker con hits registrados
            Note over Obs,JQ: Preserva EPSILON_DELTA_Q=0.02 y encola payload slim vía enqueueJob con { evaluationResultId }
            Obs->>JQ: enqueue("prune-after-eval", { ragId, evaluationResultId, usageTracker })
            JQ->>PruneSvc: analyzeAndSuggestPruning(ragId, usageTracker, opts)
            PruneSvc->>Neo4j: getChunkIds(ragId)
            Neo4j-->>PruneSvc: allChunkIds
            PruneSvc->>PruneStrat: identifyCandidates(allChunkIds, usageTracker) [ZeroHitPruningStrategy / OrphanNodePruningStrategy]
            PruneStrat-->>PruneSvc: candidateIds
            PruneSvc->>DB: createSuggestion(ragId, target_nodes, { total_dato_nodes }) [GraphPruningRepository → graph_pruning_commands.target_nodes + backup_snapshot.total_dato_nodes]
            Note over DB: En lectura (RagCrudService.getRagById), PostgREST proyecta solo total_dato_nodes:backup_snapshot->total_dato_nodes (4 bytes, sin descargar backup_snapshot completo)
        end
    end
    Eval-->>Ctrl: { metrics, deltaQ, usageTracker }

    %% Fase 4: Patrón Command para Ejecución Explícita de la Poda
    Tec->>UI: Revisa sugerencias y pulsa "Aplicar Poda" (solicitarAplicarPoda)
    UI->>MW: POST /api/rags/:id/prune/apply + Bearer JWT
    MW->>Ctrl: ejecutarPodaGrafo(ragId, userId)
    Ctrl->>Ctrl: validarPropiedadNodo(ragId, userId)
    Ctrl->>RagEnt: findById(ragId)
    RagEnt->>DB: getRagNode(ragId)
    DB-->>RagEnt: nodeData
    RagEnt->>RagEnt: new(nodeData)
    RagEnt-->>Ctrl: node { creator_id }

    rect rgb(245, 255, 245)
        Note over Ctrl,Neo4j: Patrón Command: Ejecución Encapsulada de Poda en el Grafo
        Ctrl->>CfgEnt: findByRagId(ragId)
        CfgEnt->>DB: getRagConfig(ragId)
        DB-->>CfgEnt: cfgData
        CfgEnt->>CfgEnt: new(cfgData)
        CfgEnt-->>Ctrl: config { advanced.pruning_suggestions }
        alt Sugerencias vacías o ya aplicadas
            Ctrl-->>UI: 400 Bad Request ("Sin sugerencias pendientes")
        else Sugerencias válidas
            Ctrl->>PruneSvc: createPruneCommand(ragId, candidateIds)
            PruneSvc-->>Ctrl: PruneCmd (PruneGraphCommand)
            Ctrl->>PruneCmd: execute()
            PruneCmd->>Neo4j: pruneUnusedDataNodes(candidateIds, ragId) (deleteDataNodes + cleanOrphans)
            Neo4j-->>PruneCmd: prunedCount
            PruneCmd->>DB: markExecuted(ragId, commandId) [GraphPruningRepository, preserva total_dato_nodes en backup_snapshot]
            PruneCmd->>CfgEnt: markPruningApplied(ragId)
            CfgEnt->>DB: markPruningApplied(ragId)
            DB-->>CfgEnt: updatedCfg
            CfgEnt-->>PruneCmd: ok
            PruneCmd-->>Ctrl: { prunedCount, status: "success" }
            Ctrl-->>UI: mostrarResultadoPoda({ prunedCount, status: "success" })
        end
    end
```

### 5.1 Niveles de Seguridad Transaccional (ACID y Cerramiento)

| Transacción / Operación | Cerramiento (*Locking*) | Aislamiento (ANSI SQL) | Consistencia | Durabilidad | Atomicidad |
| :--- | :--- | :--- | :--- | :--- | :--- |
| **Encolado y reclamo de evaluación/poda** (`job_queue`: `evaluate-ragas`, `prune-after-eval`) | Nivel de **fila** (`SELECT ... FOR UPDATE SKIP LOCKED` en `claimNextJob`) | **Read Committed** (default PostgreSQL) | **Fuerte (Strong)** en cola; **Eventual (Eventual)** en ejecución diferida del worker | **Síncrona / Estricta (Strict)** (WAL PostgreSQL) | **Atómica por trabajo**: reclamo exclusivo *zero-secrets* (R4) con reconciliación de locks expirados cada 60 s. |
| **Persistencia de resultados RAGAS** (`rag_evaluation_results`, `rag_nodes`, `rag_configs.advanced.ragasMetrics`) | Nivel de **fila** (*row locks* en `INSERT`/`UPDATE` por `rag_id`) | **Read Committed** | **Fuerte (Strong)** | **Síncrona / Estricta (Strict)** (WAL PostgreSQL) | **Atómica por sentencia**: inserta `rag_evaluation_results` y actualiza métricas numéricas separadas de `ragasEnabledMetrics` (Regla R5). |
| **Registro y ejecución/reversión de poda** (`graph_pruning_commands` + `PruneGraphCommand.execute()`/`undo()`) | Nivel de **fila** con **bloqueo optimista por `state_version`** en `graph_pruning_commands` (evita doble aplicación/reversión concurrente) | **Read Committed** | **Fuerte (Strong)** en PG; **Eventual (Eventual)** entre grafo Neo4j/Pinecone y estado en PG | **Síncrona / Estricta (Strict)** (WAL PostgreSQL y commit Neo4j) | **Atómica por fase**: `PruneGraphCommand` ejecuta `pruneUnusedDataNodes` en Neo4j y luego sella `markExecuted` preservando `backup_snapshot.total_dato_nodes` para habilitar `undo()`. |

---

> [!NOTE]
> **Postcondición y Trazabilidad de Estereotipos**:
> - **`<<boundary>>`**: `BenchmarkEvalUI`, `Database`, `Neo4jGraphDB` y `LLMExternalAPI`.
> - **`<<interface>>`**: `IRagasMetricStrategy`, `IEvaluationObserver`, `IPruningStrategy` e `IGraphCommand`.
> - **`<<control>>`**: `control_EvaluarRagasPodarGrafo`, `Middleware`, `BackgroundWorker`, `AbstractRagasEvaluator`, `StandardRagasEvaluator`, `RagExecutionContext`, `Neo4jTenantRouter`, `EmbeddingConfigResolver`, `FaithfulnessMetricStrategy`, `AnswerRelevanceMetricStrategy`, `ContextRecallMetricStrategy`, `ContextPrecisionMetricStrategy`, `PruningSuggestionObserver`, `GraphPruningService`, `GraphPruningRepository`, `ZeroHitPruningStrategy`, `OrphanNodePruningStrategy`, `PruneGraphCommand` y `JobQueueService`.
> - **`<<entity>>`**: `RagNode`, `RagConfig`, `Benchmark`, `RagEvaluationModel` y `RagEvaluationResult`.

---

## 6. Persistencia, Infraestructura y Recursos

- **Tablas y RPCs principales**:
  - Tablas: `rag_nodes`, `rag_configs` (`advanced.ragasEnabledMetrics`, `advanced.ragasMetrics`), `benchmarks`, `rag_evaluation_models`, `rag_evaluation_results`, `graph_pruning_commands` (`backup_snapshot->total_dato_nodes`) y `job_queue`.
  - Referencias de modelo de datos: [DER_03_Campanas_Escrow_RLHF_RAGAS](../D_entidad_Relacion/DER_03_Campanas_Escrow_RLHF_RAGAS.md), [DER_02_Nodos_RAG_Config_Fuentes_Ingesta](../D_entidad_Relacion/DER_02_Nodos_RAG_Config_Fuentes_Ingesta.md), [DER_07_Grafo_Vectores_Neo4j](../D_entidad_Relacion/DER_07_Grafo_Vectores_Neo4j.md), [D_Entidad_Relacion](../D_entidad_Relacion/D_Entidad_Relacion.md).

- **Infraestructura y Recursos**:

| Capa / Servicio | Rol en CU05 | Parámetro / Restricción clave | Referencia |
| :--- | :--- | :--- | :--- |
| **Navegador (Edge)** | Dispara `/evaluate` y `/prune/apply`, pollea estado de jobs activos. | `useAsyncJob` cada `2_000 ms` solo con jobs activos (`refetchOnWindowFocus: true`). | [01_Cliente_Navegador_Edge](../Recursos_hardware/01_Cliente_Navegador_Edge.md) |
| **Render Backend** | Ejecuta `JobQueueService`, `StandardRagasEvaluator`, `PruningSuggestionObserver` y `GraphPruningService`. | `AdaptivePollScheduler` (`1 s -> 15 s`, locks cada `60 s`, `wake()`), cola ONNX `priority: 'cron'`, `EPSILON_DELTA_Q = 0.02`; reintentos ante `isTransientCapacityError` (`INITIAL_RETRY_MS = 5000`, `MAX_RETRY_MS = 300000`, `MAX_RETRIES = 3`). | [03_Render_Backend_API_Workers](../Recursos_hardware/03_Render_Backend_API_Workers.md), [DS_Cola_Trabajos_y_Outbox](../diagramas_de_secuencia/DS_Cola_Trabajos_y_Outbox.md) |
| **Supabase PG** | Persiste evaluaciones, comandos de poda (`backup_snapshot`) y `job_queue` (*zero-secrets*, R4). | Índice `graph_pruning_commands(rag_id, status, created_at DESC)`; proyección escalar `total_dato_nodes:backup_snapshot->total_dato_nodes` (M6); `search_community_benchmarks` restringida a `service_role` con `search_path = public, pg_temp` (`D03`). | [06_Supabase_Cloud](../Recursos_hardware/06_Supabase_Cloud.md) |
| **Neo4j / Pinecone** | Recupera contexto de evaluación y ejecuta `pruneUnusedDataNodes` (`Neo4jHelper` / `Neo4jGraphDB`). | `driverCache` LRU+TTL con *refcount*, caché `SHOW INDEXES` (5 min), timeout `8000 ms` en `vectorSearch`. | [DER_07_Grafo_Vectores_Neo4j](../D_entidad_Relacion/DER_07_Grafo_Vectores_Neo4j.md) |
| **APIs LLM** | Generación de respuestas y puntuación de métricas RAGAS como juez. | Claves resueltas en runtime desde BD cifrada; diferimiento `SYSTEM_CRITICAL_DEFERRED` (`503`) si `SystemHealthGovernor` está en `CRITICAL`. | [03_Render_Backend_API_Workers](../Recursos_hardware/03_Render_Backend_API_Workers.md) |
