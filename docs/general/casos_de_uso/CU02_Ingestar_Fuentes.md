relacionado con
- [D_CU](../D_CU.md)
- [CU_Actor_01_Tecnico_Creador](CU_Actor_01_Tecnico_Creador.md)
- [CU06_Gestionar_Aprendizaje_Continuo](CU06_Gestionar_Aprendizaje_Continuo.md)
- [Deudas_Tecnicas](../Deudas_Tecnicas.md)
- [DER_02_Nodos_RAG_Config_Fuentes_Ingesta](../D_entidad_Relacion/DER_02_Nodos_RAG_Config_Fuentes_Ingesta.md)
- [DER_07_Grafo_Vectores_Neo4j](../D_entidad_Relacion/DER_07_Grafo_Vectores_Neo4j.md)

# Arquitectura y Diseño CU02: Ingestar Fuentes (PDF / Markdown / SQL / Edge AI)

## 1. Ficha Funcional

- **Objetivo**: Ingestar fuentes de conocimiento heterogéneas (archivos locales PDF/MD/JSON/XML/CSV/XLSX/ZIP, bases de datos SQL externas o lotes vectorizados en navegador mediante Edge AI) hacia el grafo/almacén vectorial del nodo RAG con deduplicación SHA-256 e idempotencia.
- **Actores**:
  - **Iniciador**: Propietario del RAG (`creator_id`, cualquier usuario autenticado dueño del nodo).
  - **Secundarios**: Web Worker Edge AI en navegador (`@huggingface/transformers@4.3.2`), Supabase PostgreSQL (`data_sources`, `rag_chunk_hashes`, `rag_sync_outbox`, `job_queue`), Upstash Redis (rate limiting), Neo4j / Pinecone, PostgreSQL externo (fuentes SQL).
- **Precondiciones**:
  - Sesión JWT válida y propiedad verificada del nodo RAG (`OwnershipGuardHandler`).
  - Para fuentes SQL: URL/host validado contra SSRF (`SsrfSecurityGuardHandler`).
  - Para Edge AI: dimensionalidad de vectores coincidente con `rag_configs.embedding_dimension` (384d para `Xenova/multilingual-e5-small`).
  - Para `render_community`: cuota de almacenamiento/nodos dentro del límite y por debajo del Hard Cap (`CommunityQuotaAndHardCapGuard`).
- **Flujo Principal**:
  1. El usuario selecciona el tipo de fuente en `IngestSourceUI`; si es PDF local en modo Edge AI, extrae texto en navegador (`extractPdfTextInBrowser`), precarga el modelo en Web Worker singleton (`edgeAiEmbedder.ts`) y envía lotes de 128 chunks (`isLastBatch`).
  2. El borde HTTP aplica `ipPreLimiter`, `authorize()` y rate limiters (`edgeBatchRateLimiter` / `ingestRateLimiter` + tenant limiters).
  3. `control_IngestarFuentes` valida propiedad (`OwnershipGuardHandler`) y cuota (`CommunityQuotaAndHardCapGuard`).
  4. Para fuentes asíncronas (`static_file` / `sql_db`), crea `DataSource` (y `SqlSourceConfig`), encola el job *zero-secrets* en `JobQueueService` (`wake()`) y responde `202 Accepted`; el worker resuelve credenciales con `RagExecutionContext.load(ragId)` y ejecuta `UnifiedIngestionPipeline`.
  5. Para Edge AI por lotes, mantiene `data_sources.status = 'uploading'` hasta `isLastBatch = true` (pasando a `'syncing'`).
  6. `UnifiedIngestionPipeline` (**Template Method**) ejecuta extracción (**Strategy** + `IDocumentFormatStrategy`), curación/conceptos (`IMassiveCurationStrategy`, `IConceptExtractionStrategy`), deduplicación SHA-256 (`ContentHashDeduplicationHandler`), embeddings (`LLMHelper` si aplica), escritura vectorial (`IVectorStoreWriter` envuelto en `MandatoryRagScopeWrapper`) y encolado en `rag_sync_outbox` (`wake()` de `RagSyncOutboxWorker`).
- **Flujos Alternativos y Errores**:

| Condición | Comportamiento / Código |
| :--- | :--- |
| Lote o archivo 100% deduplicado por SHA-256 | `0` chunks procesados; refresca `updated_at` (si `isLastBatch=false`) o pasa a `'completed'`/`'syncing'` |
| Dimensión de vector Edge AI incompatible | `400 Bad Request` (`DimensionMismatchError`) |
| Host SQL privado/loopback | `400 Bad Request` (bloqueo SSRF) |
| Archivo ZIP supera cap anti-Zip-Bomb (`> 15 MB` descomprimidos o `> 200` entradas) o offsets fuera de rango | Rechazo en cliente (`massiveIngestionClientStrategy.ts`, `D08`) antes de enviar lotes al backend |
| Payload JSON > `5 MB` en rutas de ingesta/notebooks (o > `1 MB` en rutas generales) | `413 Payload Too Large` (tiering `express.json`, `D11`) |
| Cuota comunitaria / Hard Cap superado | `503 Service Unavailable` / rechazo de cuota |
| Error escribiendo en Neo4j/Pinecone | Marca `data_sources.status = 'failed'`; rollback limpio vía `SourceManagerService.deleteSource` |
| Subida interrumpida (>15 min en `'uploading'`) | `OrphanUploadJanitor` (cada 10 min) ejecuta `cleanup_uploading_source` |

- **Postcondiciones**: Chunks nuevos persistidos en Neo4j/Pinecone, hashes SHA-256 guardados en `rag_chunk_hashes`, contadores actualizados y `data_sources.status = 'completed'` tras drenar `rag_sync_outbox`.
- **Reglas de Negocio Clave**:
  - Política *Zero-Secrets* en `job_queue`: nunca se serializan credenciales SQL, Neo4j ni Pinecone en el payload.
  - Todo o nada por archivo en Edge AI (`'uploading'` $\to$ `'syncing'` $\to$ `'completed'`), con `computeChunkSha256` intacto sin prefijos E5 (`EDGE_AI_E5_PREFIXES_ENABLED` opt-in).
  - Gestión de memoria ONNX en backend (`LLMHelper.js`): `EDGE_AI_ONNX_THREADS=1`, caché de pipeline con TTL `EDGE_AI_PIPELINE_TTL_MS=120000` en producción (`render.yaml`, default fallback `300000`), conteo `inFlight` y liberación idempotente vía `releaseEdgePipelines()`.
  - `MandatoryRagScopeWrapper` fuerza el aislamiento por `ragId` en toda escritura/consulta vectorial.
  - **Validación Anti-SSRF `libpq` y Cero Filas Huérfanas SQL (Fase 1, 2026-12-30):** en `SourceManagerService.addSource`, la validación de `connectionString`, `tablesToIngest` y anti-SSRF `libpq` (`SsrfValidator.validateSqlConnectionAsync` con `ipaddr.js`, bloqueando `?host=`, `?hostaddr=`, `?options=`, sockets Unix y multi-host con coma) se ejecuta **antes** del `INSERT INTO data_sources` (cero filas huérfanas). `IngestionGuardChain` (`SsrfGuard`) reutiliza `validateSqlConnectionAsync`.
  - **Aislamiento y Proyección Explícita SQL (Fase 1, 2026-12-30):** `SqlIngestionService` (`ingestSource` e `ingestSourceViaOutbox`) usa `DataSourceRepository.findSqlConfigForRagSource(sourceId, ragId)` con verificación de pertenencia `(id, rag_id)` (retornando `404` cross-RAG) y proyección explícita `SQL_SOURCE_CONFIG_INGEST_FIELDS` (cero `SELECT *` sobre `sql_source_configs`).
  - **Tiering `express.json` (`5mb`/`1mb`) y Drenado Ordenado en Apagado (Fase 2, `D11`, 2026-12-30):** `backend/index.js` aplica `express.json({ limit: "5mb" })` exclusivamente en `POST /api/rags/analyze-ingestion`, `POST /api/rags/:id/ingest/edge-chunks`, `POST /api/rags/:id/sources` y `POST /api/rags/:id/notebooks` (además de `POST /api/rags`), mientras el resto de rutas generales operan con límite global `express.json({ limit: "1mb" })` devolviendo HTTP `413 Payload Too Large` al excederlo. Ante `SIGTERM`/`SIGINT`, `gracefulShutdown` drena en orden `JobQueueService.drain(15000)` y `RagSyncOutboxWorker.drain(10000)` antes de cerrar Neo4j (`driverCache`), ONNX (`releaseEdgePipelines`) y Redis.
  - **Ciclo de Vida ONNX Worker y Anti-Zip-Bomb en Cliente (Fase 3, `D08`/`D13`, 2026-12-30):** en `edgeAiEmbedder.ts`, el Web Worker ONNX aplica auto-terminación por inactividad a los `60s` (`releaseEdgeWorker()`, liberando `150–300 MB` de memoria WASM), timeout duro de `60s` por solicitud y prohíbe el fallback silencioso al hilo principal de UI cuando el Worker está habilitado. En `massiveIngestionClientStrategy.ts`, la descompresión streaming aplica protección anti-Zip-Bomb (`MAX_TOTAL_UNCOMPRESSED_BYTES = 15 MB`, `MAX_ZIP_ENTRIES = 200`), ignora cualquier `uncompSize` falsificado en cabecera y verifica límites estrictos `localOffset + 30` y `start + compSize`.

---

## 2. Contrato de Interfaz (API / Trigger)

- **Endpoints / Triggers**:
  - `POST /api/rags/analyze-ingestion`: Análisis previo con `SmartMassiveCurationStrategy` (`express.json({ limit: "5mb" })`, `authorize()`).
  - `POST /api/rags/:id/sources`: Registro e ingesta asíncrona de fuente estática o SQL (`express.json({ limit: "5mb" })`).
  - `POST /api/rags/:id/sources/:sourceId/ingest`: Disparo manual de ingesta SQL (`ingestRateLimiter` 10 req/15 min; límite global `1mb`).
  - `POST /api/rags/:id/ingest/edge-chunks`: Ingesta por lotes Edge AI (`express.json({ limit: "5mb" })`, `edgeBatchRateLimiter` $\ge$ 400 req/15 min).
  - *(Nota de tiering `D11`: `POST /api/rags/:id/notebooks` —ver CU13— y `POST /api/rags` —ver CU01— completan el conjunto de rutas `5mb`; el resto de rutas generales aplican `1mb` con HTTP `413`.)*
  - `DELETE /api/rags/:id/sources/:sourceId`: Eliminación con rollback de vectores y contadores.
  - Triggers internos: `JobQueueService` (`ingest-file`, `ingest-sql-source`, `consolidate-sql-data`), `RagSyncOutboxWorker` y `OrphanUploadJanitor` (cada 10 min).
- **Entrada Clave**: `{ sourceType, file/sqlConfig }` o `{ sourceId, sourceName, chunks: [{ content, embedding, ... }], isLastBatch }`.
- **Respuestas HTTP Esperadas**:
  - `200 OK`: `{ chunksProcessed, nodesCreated, sourceId, status }` (lotes Edge AI).
  - `202 Accepted`: `{ jobId, status: "RUNNING" }` (fuentes asíncronas).
  - `400 Bad Request` / `401 Unauthorized` / `403 Forbidden` / `413 Payload Too Large` / `429 Too Many Requests` / `502 Bad Gateway` / `503 Service Unavailable`.

---

En este documento se presenta la arquitectura vigente implementada para el **Caso de Uso 02**, integrando la arquitectura **BCE (Boundary-Control-Entity)**, el patrón GRASP de **Fabricación Pura** y los **Patrones de Diseño GoF (Gamma et al.)**, resolviendo explícitamente las deudas técnicas **DT1** (escalabilidad multitenant y desacoplamiento de almacenes vectoriales), **DT4** (idempotencia en ingestas mediante hash SHA-256) y **DT6** (validación y normalización de ingesta Edge AI):

- **`<<boundary>>`**: Pantallas de interfaz de usuario (`IngestSourceUI`), persistencia relacional en Supabase (`Database`) y clientes de bases de datos externas (`PostgreSqlClient`).
- **`<<control>>`**: Controlador de caso de uso de fabricación pura (`control_IngestarFuentes`), cadena de guardas/validación, pipeline unificado (*Template Method*), estrategias de extracción (*Strategy*), fábrica de infraestructura (*Abstract Factory*) y servicios de cola/fusión.
- **`<<interface>>`**: Abstracciones polimórficas para las estrategias de extracción (`ISourceExtractorStrategy`), eslabones de validación/idempotencia (`IIngestionGuardHandler`), fábrica de infraestructura (`IIngestionInfrastructureFactory`), clientes SQL (`IRelationalDatabaseClient`) y escritores vectoriales (`IVectorStoreWriter`).
- **`<<entity>>`**: Clases de dominio responsables del estado persistente (`RagNode`, `RagConfig`, `DataSource`, `SqlSourceConfig`, `ChunkRecord`).

---

## 3. Patrones de Diseño GoF (Gamma) Aplicados

Para eliminar la duplicación de lógica entre `IngestionPipelineService`, `SqlIngestionService` y `RagNodeController`, desacoplar los almacenes vectoriales y garantizar idempotencia, se aplican los siguientes cuatro patrones GoF:

| Patrón GoF | Categoría | Responsabilidad arquitectónica que resuelve | Aplicación en la arquitectura actual |
| :--- | :--- | :--- | :--- |
| **Template Method** | Comportamiento | `ingestFile`, `ingestSource` (SQL) e `ingestEdgeChunks` replican por separado la resolución de configuración, generación de embeddings, escritura al store y actualización de estado en `data_sources`, divergiendo en manejo de errores y compensación. | **`AbstractIngestionPipeline`**: Define el esqueleto invariante `executeIngestion(context)` (`runGuards()` $\to$ `extractAndChunk()` $\to$ `deduplicateChunks()` $\to$ `extractSemantics()` $\to$ `generateEmbeddings()` $\to$ `persistToStore()` $\to$ `postProcess()`), delegando los pasos variables en estrategias y hooks de **`UnifiedIngestionPipeline`**. |
| **Strategy** | Comportamiento | Cada tipo de fuente (PDF/MD local, base SQL externa, chunks Edge AI), formato documental, extracción de conceptos y curación masiva requiere algoritmos intercambiables sin acoplar el pipeline. | - **`ISourceExtractorStrategy`**: `PdfMarkdownExtractorStrategy` (usa `DocumentParser` + `Chunker`), `SqlExtractorStrategy` (usa `SsrfValidator` + `IRelationalDatabaseClient` + resolución FK) y `EdgeAiExtractorStrategy` (normaliza chunks y vectores precalculados en cliente [DT6]).<br>- **`IDocumentFormatStrategy`**: `StructuredJsonFormatStrategy`, `StructuredXmlFormatStrategy`, `TabularCsvXlsxFormatStrategy`, `ZipArchiveFormatStrategy` y `PdfProseFormatStrategy`.<br>- **`IConceptExtractionStrategy`**: `HybridConceptExtractionStrategy`.<br>- **`IMassiveCurationStrategy`**: `SmartMassiveCurationStrategy`. |
| **Chain of Responsibility** | Comportamiento | **DT4**: Los `chunkId` se generan con índices o `Date.now()`/`Math.random()`, provocando duplicados en Neo4j/Pinecone ante reintentos. Además, `RagNodeController` mezcla validación de ownership, cuota, SSRF y dimensionalidad Edge AI. | **`IIngestionGuardHandler`** con cadena secuencial: **`OwnershipGuardHandler`** $\to$ **`CommunityQuotaAndHardCapGuard`** $\to$ **`SsrfSecurityGuardHandler`** $\to$ **`ContentHashDeduplicationHandler`** (calcula SHA-256 por chunk/fuente y filtra los ya existentes en `Database` [DT4]) $\to$ **`VectorDimensionGuardHandler`** (verifica dimensiones de vectores Edge AI [DT6]). |
| **Abstract Factory / Factory Method** | Creacional | **DT1**: `if (dbEngine === 'Pinecone') ... else ...` se repite en `IngestionPipelineService`, `SqlIngestionService` y `SourceManagerService`, impidiendo escalar o particionar hacia Qdrant/Neo4j Fabric sin modificar múltiples servicios. | **`IIngestionInfrastructureFactory`** / **`IngestionInfrastructureFactory`**: Crea familias compatibles de **`IRelationalDatabaseClient`** (`createRelationalClient(dbType)`) y **`IVectorStoreWriter`** (`createVectorWriter(dbEngine)` $\to$ `Neo4jVectorWriter` con `driverCache` LRU+TTL con *refcount*, caché `SHOW INDEXES` y timeout; `PineconeVectorWriter` con `deleteVectors` por `vector_id`, ambos protegidos por **`MandatoryRagScopeWrapper`**), cooperando con **`RagExecutionContext.load(ragId)`**, **`Neo4jTenantRouter`** (`buildCredentials(dbEngine, config, rag)`) y **`EmbeddingConfigResolver`** (`resolveEmbeddingSpec` fijando `Xenova/multilingual-e5-small` 384d como único modelo Edge AI). |

---

## 4. Diagrama de Clases

El diagrama mantiene una correspondencia estricta 1 a 1 con las clases, interfaces y métodos invocados en el diagrama de secuencia.

```mermaid
classDiagram
    class IngestSourceUI {
        <<boundary>>
        +extractPdfTextInBrowser(file)
        +submitStaticSource(ragId, fileData)
        +submitSqlSource(ragId, sqlData)
        +triggerSqlIngest(ragId, sourceId)
        +embedBatchesInSingletonWorker(file)
        +submitEdgeChunks(ragId, payload)
        +showIngestionStatus(statusData)
        +renderSourcesPanelBadges(status)
    }

    class PdfTextExtractor {
        <<control>>
        +extractText(file)
    }

    class EdgeAiEmbedder {
        <<control>>
        +preloadEdgeModel(hfModel)
        +embedBatch(texts, role)
        +formatEdgeTextForModel(text, role)
    }

    class LLMHelper {
        <<control>>
        +getEmbedding(text, opts)
    }

    class CommunityQuotaAndHardCapGuard {
        <<control>>
        +setNext(handler)
        +handle(context)
    }

    class MandatoryRagScopeWrapper {
        <<control>>
        +wrapWriter(writer, ragId)
    }

    class Database {
        <<boundary>>
        +verifyOwnership(ragId, userId)
        +insertDataSource(sourceData)
        +updateDataSourceStatus(sourceId, status, error)
        +insertSqlSourceConfig(configData)
        +updateSqlIngestionStatus(sourceId, status, vectorIds)
        +findExistingHashes(ragId, hashes)
        +saveChunkHashes(ragId, sourceId, hashes)
        +getRagInfraConfig(ragId)
        +insertJobQueue(type, payload)
        +rpcAtomicEnqueueIngestionOutbox(payload)
        +cancelOutboxEvents(sourceId)
        +decrementRagCounters(ragId, bytes, nodes)
    }

    class Middleware {
        <<control>>
        +requireAuth(req, token)
        +ingestRateLimiter(req)
        +edgeBatchRateLimiter(req)
    }

    class control_IngestarFuentes {
        <<control>>
        -String ragId
        -String userId
        -String sourceType
        +registrarYEncolarFuente(ragId, userId, sourceData)
        +iniciarIngestaSql(ragId, userId, sourceId)
        +ingestarChunksEdge(ragId, userId, payload)
        +ejecutarPipelineEnWorker(context)
        +eliminarFuenteConRollback(ragId, sourceId, userId)
    }

    %% Patrón Chain of Responsibility (Guardas e Idempotencia SHA-256 [DT4])
    class IIngestionGuardHandler {
        <<interface>>
        +setNext(handler)
        +handle(context)
    }

    class OwnershipGuardHandler {
        <<control>>
        +setNext(handler)
        +handle(context)
    }

    class SsrfSecurityGuardHandler {
        <<control>>
        +setNext(handler)
        +handle(context)
    }

    class ContentHashDeduplicationHandler {
        <<control>>
        +setNext(handler)
        +handle(context)
        +computeSha256(content)
    }

    class VectorDimensionGuardHandler {
        <<control>>
        +setNext(handler)
        +handle(context)
    }

    %% Patrón Template Method (Pipeline Unificado)
    class AbstractIngestionPipeline {
        <<control>>
        +executeIngestion(context)
        #extractRawChunks(context)
        #extractSemanticsIfNeeded(chunks, context)
        #generateEmbeddingsIfNeeded(chunks, context)
        #persistToStore(chunks, context)
        #postProcess(result, context)
    }

    class UnifiedIngestionPipeline {
        <<control>>
        #extractRawChunks(context)
        #extractSemanticsIfNeeded(chunks, context)
        #generateEmbeddingsIfNeeded(chunks, context)
        #persistToStore(chunks, context)
        #postProcess(result, context)
    }

    %% Patrón Strategy (Extractores por tipo de fuente)
    class ISourceExtractorStrategy {
        <<interface>>
        +extract(context)
    }

    class PdfMarkdownExtractorStrategy {
        <<control>>
        +extract(context)
    }

    class SqlExtractorStrategy {
        <<control>>
        +extract(context)
    }

    class EdgeAiExtractorStrategy {
        <<control>>
        +extract(context)
    }

    class IDocumentFormatStrategy {
        <<interface>>
        +parse(buffer, metadata)
    }

    class StructuredJsonFormatStrategy {
        <<control>>
        +parse(buffer, metadata)
    }

    class StructuredXmlFormatStrategy {
        <<control>>
        +parse(buffer, metadata)
    }

    class TabularCsvXlsxFormatStrategy {
        <<control>>
        +parse(buffer, metadata)
    }

    class ZipArchiveFormatStrategy {
        <<control>>
        +parse(buffer, metadata)
    }

    class PdfProseFormatStrategy {
        <<control>>
        +parse(buffer, metadata)
    }

    class IConceptExtractionStrategy {
        <<interface>>
        +extractConcepts(chunks, context)
    }

    class HybridConceptExtractionStrategy {
        <<control>>
        +extractConcepts(chunks, context)
    }

    class IMassiveCurationStrategy {
        <<interface>>
        +curate(chunks, context)
    }

    class SmartMassiveCurationStrategy {
        <<control>>
        +curate(chunks, context)
    }

    %% Patrón Abstract Factory (Conectores SQL y Vector Stores [DT1])
    class IIngestionInfrastructureFactory {
        <<interface>>
        +createRelationalClient(dbType, connString)
        +createVectorWriter(dbEngine)
    }

    class IngestionInfrastructureFactory {
        <<control>>
        +createRelationalClient(dbType, connString)
        +createVectorWriter(dbEngine)
    }

    class IRelationalDatabaseClient {
        <<interface>>
        +connect()
        +getTables()
        +queryRows(table, columns, limit)
        +getForeignKeys(table)
        +disconnect()
    }

    class PostgreSqlClient {
        <<boundary>>
        +connect()
        +getTables()
        +queryRows(table, columns, limit)
        +getForeignKeys(table)
        +disconnect()
    }

    class IVectorStoreWriter {
        <<interface>>
        +writeBatch(creds, payload, ragId)
        +consolidateStaging(creds, ragId, sourceId)
        +deleteVectors(creds, vectorIdsOrSourceId, ragId)
    }

    class Neo4jVectorWriter {
        <<control>>
        +writeBatch(creds, payload, ragId)
        +consolidateStaging(creds, ragId, sourceId)
        +deleteVectors(creds, vectorIdsOrSourceId, ragId)
    }

    class PineconeVectorWriter {
        <<control>>
        +writeBatch(creds, payload, ragId)
        +consolidateStaging(creds, ragId, sourceId)
        +deleteVectors(creds, vectorIdsOrSourceId, ragId)
    }

    class JobQueueService {
        <<control>>
        +enqueue(jobType, payloadZeroSecrets)
        +wake()
        +handleIngestSqlSource(payload)
        +handleConsolidateSqlData(payload)
    }

    class RagSyncOutboxWorker {
        <<control>>
        +wake()
        +pollAndProcessOutbox()
        +verifyDataSourceExists(sourceId)
    }

    class SourceManagerService {
        <<control>>
        +deleteSource(ragId, sourceId, userId)
    }

    class OrphanUploadJanitor {
        <<control>>
        +sweepStaleUploads()
    }

    class RagExecutionContext {
        <<control>>
        +load(ragId)
        +fromLoaded(rag, config)
    }

    class Neo4jTenantRouter {
        <<control>>
        +normalizeTier(rawTier, config)
        +resolveCredentials(dbEngine, config, rag)
        +buildCredentials(dbEngine, config, rag)
    }

    class EmbeddingConfigResolver {
        <<control>>
        +resolveEmbeddingSpec(config, rag)
    }

    class ConceptMergeService {
        <<control>>
        +runSemanticMerge(ragId, threshold)
        +skipFailedEmbeddingsWithoutZeroVectors()
    }

    %% Entidades de Dominio
    class RagNode {
        <<entity>>
        +String id
        +UUID creator_id
        +String db_engine
        +String storage_tier
        +String status
        +new(data)
        +verifyOwnership(ragId, userId)
        +findById(ragId)
    }

    class RagConfig {
        <<entity>>
        +UUID id
        +String rag_id
        +String embedding_model
        +Integer embedding_dimension
        +String embedding_model_version
        +String neo4j_uri
        +String neo4j_database
        +String neo4j_password_enc
        +String pinecone_api_key_enc
        +new(data)
        +findByRagId(ragId)
        +getInfraConfig(ragId)
    }

    class DataSource {
        <<entity>>
        +UUID id
        +String rag_id
        +String type
        +String name
        +String status
        +new(data)
        +create(sourceData)
        +findByIdAndRag(sourceId, ragId)
        +findBySourceId(ragId, sourceId)
        +updateStatus(sourceId, status, error)
    }

    class SqlSourceConfig {
        <<entity>>
        +UUID id
        +UUID data_source_id
        +String db_type
        +String connection_string_enc
        +JSONB tables_to_ingest
        +String ingestion_status
        +new(data)
        +create(configData)
        +findByDataSourceId(sourceId)
        +updateStatusById(id, status, lastError)
        +updateStatusByDataSourceId(sourceId, status, lastError)
        +updateIngestionStatus(sourceId, status, vectorIds)
    }

    class ChunkRecord {
        <<entity>>
        +String chunkId
        +String sha256_hash
        +String content
        +Float[] embedding
        +Object[] concepts
        +new(data)
        +findExistingHashes(ragId, hashes)
        +saveChunkHashes(ragId, sourceId, hashes)
    }

    %% Relaciones de invocación
    IngestSourceUI ..> Middleware : envia_peticion_http
    Middleware ..> control_IngestarFuentes : delega_caso_de_uso
    control_IngestarFuentes ..> JobQueueService : encola_trabajo
    control_IngestarFuentes ..> AbstractIngestionPipeline : ejecuta_pipeline
    control_IngestarFuentes ..> SourceManagerService : delega_rollback_fuente
    OrphanUploadJanitor ..> SourceManagerService : limpia_uploading_huerfanos
    SourceManagerService ..> Database : cancela_outbox_y_decrementa
    SourceManagerService ..> IVectorStoreWriter : elimina_vectores_por_id
    UnifiedIngestionPipeline ..> RagSyncOutboxWorker : wake_tras_outbox
    RagSyncOutboxWorker ..> IVectorStoreWriter : sincroniza_y_borra_DatoRAG
    RagSyncOutboxWorker ..> Database : verifica_data_source_existente
    control_IngestarFuentes ..> RagNode : consulta_nodo
    control_IngestarFuentes ..> RagConfig : consulta_credenciales
    control_IngestarFuentes ..> DataSource : registra_y_actualiza_fuente
    control_IngestarFuentes ..> SqlSourceConfig : registra_y_actualiza_config_sql
    JobQueueService ..> control_IngestarFuentes : ejecuta_en_worker
    JobQueueService ..> Database : inserta_cola_trabajo

    %% Chain of Responsibility
    IIngestionGuardHandler <|.. OwnershipGuardHandler
    IIngestionGuardHandler <|.. CommunityQuotaAndHardCapGuard
    IIngestionGuardHandler <|.. SsrfSecurityGuardHandler
    IIngestionGuardHandler <|.. ContentHashDeduplicationHandler
    IIngestionGuardHandler <|.. VectorDimensionGuardHandler
    OwnershipGuardHandler --> IIngestionGuardHandler : next
    IngestSourceUI ..> PdfTextExtractor : extrae_texto_pdf
    IngestSourceUI ..> EdgeAiEmbedder : vectoriza_en_worker
    UnifiedIngestionPipeline ..> LLMHelper : getEmbedding_backend
    IVectorStoreWriter <.. MandatoryRagScopeWrapper : envuelve_aislamiento_ragId
    PdfMarkdownExtractorStrategy ..> IDocumentFormatStrategy : delega_formato
    IDocumentFormatStrategy <|.. StructuredJsonFormatStrategy
    IDocumentFormatStrategy <|.. StructuredXmlFormatStrategy
    IDocumentFormatStrategy <|.. TabularCsvXlsxFormatStrategy
    IDocumentFormatStrategy <|.. ZipArchiveFormatStrategy
    IDocumentFormatStrategy <|.. PdfProseFormatStrategy
    UnifiedIngestionPipeline ..> IConceptExtractionStrategy : extrae_conceptos
    IConceptExtractionStrategy <|.. HybridConceptExtractionStrategy
    UnifiedIngestionPipeline ..> IMassiveCurationStrategy : cura_lotes
    IMassiveCurationStrategy <|.. SmartMassiveCurationStrategy
    control_IngestarFuentes ..> IIngestionGuardHandler : valida_y_deduplica
    AbstractIngestionPipeline ..> IIngestionGuardHandler : ejecuta_guardas
    OwnershipGuardHandler ..> RagNode : verifica_propiedad
    ContentHashDeduplicationHandler ..> ChunkRecord : instancia_y_consulta_hashes_sha256
    VectorDimensionGuardHandler ..> RagConfig : consulta_dimension

    %% Template Method y Strategy
    AbstractIngestionPipeline <|-- UnifiedIngestionPipeline
    UnifiedIngestionPipeline ..> ISourceExtractorStrategy : delega_extraccion
    ISourceExtractorStrategy <|.. PdfMarkdownExtractorStrategy
    ISourceExtractorStrategy <|.. SqlExtractorStrategy
    ISourceExtractorStrategy <|.. EdgeAiExtractorStrategy

    %% Abstract Factory
    UnifiedIngestionPipeline ..> IIngestionInfrastructureFactory : solicita_infraestructura
    SqlExtractorStrategy ..> IIngestionInfrastructureFactory : solicita_cliente_sql
    IIngestionInfrastructureFactory <|.. IngestionInfrastructureFactory
    IngestionInfrastructureFactory ..> IRelationalDatabaseClient : crea
    IngestionInfrastructureFactory ..> IVectorStoreWriter : crea
    IRelationalDatabaseClient <|.. PostgreSqlClient
    IVectorStoreWriter <|.. Neo4jVectorWriter
    IVectorStoreWriter <|.. PineconeVectorWriter
    Neo4jVectorWriter ..> ConceptMergeService : fusiona_conceptos
    ConceptMergeService ..> RagExecutionContext : carga_contexto_por_ragId
    UnifiedIngestionPipeline ..> RagExecutionContext : carga_contexto_y_credenciales
    JobQueueService ..> RagExecutionContext : resuelve_credenciales_en_worker
    RagExecutionContext ..> Neo4jTenantRouter : buildCredentials
    RagExecutionContext ..> EmbeddingConfigResolver : resolveEmbeddingSpec
    RagExecutionContext ..> RagNode : consulta_nodo
    RagExecutionContext ..> RagConfig : consulta_config
    UnifiedIngestionPipeline ..> RagConfig : obtiene_config_infra
    UnifiedIngestionPipeline ..> DataSource : actualiza_estado
    UnifiedIngestionPipeline ..> SqlSourceConfig : actualiza_vector_ids
    UnifiedIngestionPipeline ..> ChunkRecord : persiste_hashes

    %% Dependencias de Entidades hacia Database
    RagNode ..> Database : consulta_y_persiste
    RagConfig ..> Database : consulta_y_persiste
    DataSource ..> Database : consulta_y_persiste
    SqlSourceConfig ..> Database : consulta_y_persiste
    ChunkRecord ..> Database : consulta_y_persiste

    %% Relaciones entre Entidades
    RagNode "1" *-- "1" RagConfig : posee
    RagNode "1" o-- "*" DataSource : ingesta
    DataSource "1" *-- "0..1" SqlSourceConfig : extiende
    DataSource "1" *-- "*" ChunkRecord : genera
```

---

## 5. Diagrama de Secuencia

El diagrama refleja el flujo unificado de **CU02**:
1. **`control_IngestarFuentes`** recibe la petición de registro/ingesta (PDF/MD, SQL o Edge AI), ejecuta los guardas iniciales (`OwnershipGuardHandler`), persiste las entidades `DataSource` / `SqlSourceConfig` y encola el trabajo en `JobQueueService` (para archivos y SQL) o ejecuta el pipeline directamente (para Edge AI).
2. **`AbstractIngestionPipeline.executeIngestion(context)`** (**Template Method**) orquesta de forma uniforme la estrategia de extracción (**Strategy**), la cadena de seguridad e idempotencia SHA-256 (**Chain of Responsibility** [DT4]), la resolución polimórfica de conectores y escritores (**Abstract Factory** [DT1]) y la actualización de estado/compensación a través de las entidades de dominio.

```mermaid
sequenceDiagram
    autonumber
    actor Tec as Propietario del RAG (Modo Técnico)
    participant UI as "«boundary»<br/>IngestSourceUI"
    participant MW as "«control»<br/>Middleware"
    participant Ctrl as "«control»<br/>control_IngestarFuentes"
    participant Own as "«control»<br/>OwnershipGuardHandler"
    participant Cap as "«control»<br/>CommunityQuotaAndHardCapGuard"
    participant SSRF as "«control»<br/>SsrfSecurityGuardHandler"
    participant Dedup as "«control»<br/>ContentHashDeduplicationHandler"
    participant Dim as "«control»<br/>VectorDimensionGuardHandler"
    participant JQ as "«control»<br/>JobQueueService"
    participant ExecCtx as "«control»<br/>RagExecutionContext"
    participant Router as "«control»<br/>Neo4jTenantRouter"
    participant EmbRes as "«control»<br/>EmbeddingConfigResolver"
    participant Pipe as "«control»<br/>UnifiedIngestionPipeline"
    participant OutboxW as "«control»<br/>RagSyncOutboxWorker"
    participant SrcMgr as "«control»<br/>SourceManagerService"
    participant Janitor as "«control»<br/>OrphanUploadJanitor"
    participant Strat as "«interface»<br/>ISourceExtractorStrategy"
    participant Fac as "«control»<br/>IngestionInfrastructureFactory"
    participant SqlCli as "«interface»<br/>IRelationalDatabaseClient"
    participant Writer as "«interface»<br/>IVectorStoreWriter"
    participant Merge as "«control»<br/>ConceptMergeService"
    participant RagEnt as "«entity»<br/>RagNode"
    participant CfgEnt as "«entity»<br/>RagConfig"
    participant SrcEnt as "«entity»<br/>DataSource"
    participant SqlCfgEnt as "«entity»<br/>SqlSourceConfig"
    participant ChunkEnt as "«entity»<br/>ChunkRecord"
    participant DB as "«boundary»<br/>Database"

    Tec->>UI: Solicita ingesta (Edge AI en navegador por defecto, PDF/MD o SQL)
    opt Archivo PDF en navegador (Edge AI)
        UI->>UI: extractPdfTextInBrowser(file) vía PdfTextExtractor en cliente
    end
    opt Ingesta Edge AI por defecto en navegador
        UI->>UI: preloadEdgeModel en Web Worker singleton (fallback hilo principal) + edgeAiEmbedder.ts (formatEdgeTextForModel(..., "passage"), manteniendo computeChunkSha256 intacto) + ragService.ingestEdgeChunksBatched (lotes de 128 chunks con isLastBatch, createdRagRef/completedSourceIdsRef, progreso/ETA dinámico, beforeunload, navigator.wakeLock)
    end
    UI->>MW: POST /api/rags/:id/sources | /ingest | /ingest/edge-chunks
    MW->>MW: ipPreLimiter(req) (anti-DoS por IP en memoria, 300 req/min, montado en index.js sobre /api y /v1 ANTES de authorize())
    alt IP supera el pre-limiter (300 req/min)
        MW-->>UI: 429 Too Many Requests (corta antes de authorize(), de Redis y de PostgreSQL)
    else Dentro del límite IP
        Note over MW: rateLimiter.js comparte la instancia ioredis de redisCache con script Lua atómico (INCR y EXPIRE solo cuando count === 1) y prefix único por limitador
        MW->>MW: authorize() (valida JWT y fija req.user)
        alt JWT ausente o inválido
            MW-->>UI: 401 Unauthorized
        else JWT válido
            alt POST /api/rags/:id/ingest/edge-chunks
                MW->>MW: edgeBatchRateLimiter(req) (prefix 'edge-batch', >= 400 req/15 min, key u:${req.user.id})
                MW->>MW: ragTenantEdgeIngestLimiter(req) (scope 'edge-chunks': 120 por IP / 240 por nodo, ventana en segundos)
            else POST /api/rags/:id/sources o /sources/:sourceId/ingest
                MW->>MW: ingestRateLimiter(req) (solo /sources/:sourceId/ingest, prefix 'ingest', 10 req/15 min) y ragTenantIngestLimiter(req) (scope 'ingest': 8 req/min por IP / 20 req/min por nodo RAG)
            end
            alt Cuota de rate limiter excedida
                MW-->>UI: 429 Too Many Requests
            else Cuota disponible
                MW->>Ctrl: registrarYEncolarFuente / iniciarIngestaSql / ingestarChunksEdge

                %% Fase 1: Guardas de Ownership y Cuota/Hard Cap tempranas
                Ctrl->>Own: handle({ ragId, userId, sourceType })
                Own->>RagEnt: verifyOwnership(ragId, userId)
                RagEnt->>DB: verifyOwnership(ragId, userId)
                DB-->>RagEnt: ownerCheck
                RagEnt-->>Own: ownerCheck
                alt No es propietario del RAG
                    Own-->>Ctrl: { valid: false, status: 403 }
                    Ctrl-->>UI: 403 Forbidden
                else Es propietario
                    Own-->>Ctrl: { valid: true }
                    Ctrl->>Cap: handle({ ragId, incomingBytes, storageTier })
                    alt Hard Cap comunitario superado o SystemHealthGovernor en CRITICAL
                        Cap-->>Ctrl: { valid: false, status: 503 }
                        Ctrl-->>UI: 503 Service Unavailable (COMMUNITY_CAPACITY_WAITLIST / SYSTEM_CRITICAL_DEFERRED)
                    else Capacidad disponible
                        Cap-->>Ctrl: { valid: true }

    alt Fuente Asíncrona (static_file o sql_db)
        Ctrl->>SrcEnt: create(sourceData)
        SrcEnt->>DB: insertDataSource(sourceData)
        DB-->>SrcEnt: sourceRow
        SrcEnt->>SrcEnt: new(sourceRow)
        SrcEnt-->>Ctrl: dataSource
        opt sourceType == "sql_db"
            Ctrl->>SqlCfgEnt: create(configData)
            SqlCfgEnt->>DB: insertSqlSourceConfig(configData)
            DB-->>SqlCfgEnt: sqlConfigRow
            SqlCfgEnt->>SqlCfgEnt: new(sqlConfigRow)
            SqlCfgEnt-->>Ctrl: sqlSourceConfig
        end
        Ctrl->>JQ: enqueue(jobType, { ragId, sourceId, sourceType })
        Note over Ctrl,JQ: Política Zero-Secrets en job_queue: ingest-sql-source y consolidate-sql-data jamás serializan credenciales en payload
        JQ->>DB: insertJobQueue(jobType, payloadZeroSecrets)
        DB-->>JQ: jobId
        JQ->>JQ: wake() (AdaptivePollScheduler 1 s -> 15 s, reconciliación de locks expirados cada 60 s, retry deadline vía setNextDeadline)
        Note over JQ: enqueue() llama a scheduler.wake(): el job se drena en la iteración inmediata sin esperar al intervalo máximo
        JQ-->>Ctrl: jobId
        Ctrl-->>UI: 202 Accepted { jobId, status: "RUNNING" }
        Note over JQ,Ctrl: Worker toma el job, resuelve credenciales internamente vía RagExecutionContext.load(ragId) y llama al controlador
        JQ->>ExecCtx: load(ragId)
        ExecCtx->>Router: buildCredentials(dbEngine, config, rag)
        Router-->>ExecCtx: storeCredentials (aura_personal | render_community | byodb)
        ExecCtx->>EmbRes: resolveEmbeddingSpec(config, rag)
        EmbRes-->>ExecCtx: { provider, model, dimensions (384d Xenova/multilingual-e5-small), isLocal }
        ExecCtx-->>JQ: ctx { dbEngine, storageTier, storeCredentials, embedding }
        JQ->>Ctrl: ejecutarPipelineEnWorker(context)
    else Fuente por Lotes / Edge AI en Navegador (Todo o Nada por Archivo)
        alt Lote intermedio (isLastBatch == false)
            Ctrl->>SrcEnt: create({ status: "uploading", ... }) o actualiza heartbeat updated_at
            SrcEnt->>DB: insertDataSource(status="uploading")
            DB-->>SrcEnt: sourceRow
            SrcEnt-->>Ctrl: dataSource (permanece en uploading hasta isLastBatch=true)
        else Lote final (isLastBatch == true)
            Ctrl->>SrcEnt: updateStatus(sourceId, "syncing", null)
            SrcEnt->>DB: updateDataSourceStatus(sourceId, "syncing", null)
            DB-->>SrcEnt: sourceRow
            SrcEnt-->>Ctrl: dataSource
        end
    end

    %% Fase 2: Template Method en UnifiedIngestionPipeline
    rect rgb(240, 248, 255)
        Note over Ctrl,ChunkEnt: Patrón Template Method: AbstractIngestionPipeline.executeIngestion(context)
        Ctrl->>Pipe: executeIngestion(context)

        %% Paso 1: Strategy de Extracción
        rect rgb(245, 255, 245)
            Note over Pipe,SqlCli: Patrón Strategy + Abstract Factory (Extracción)
            alt sourceType == "sql_db"
                Pipe->>SSRF: handle(context)
                SSRF-->>Pipe: host seguro
                Pipe->>Strat: extract(context) [SqlExtractorStrategy]
                Strat->>Fac: createRelationalClient(dbType, connString)
                Fac-->>Strat: SqlCli (PostgreSqlClient)
                Strat->>SqlCli: connect()
                Strat->>SqlCli: getTables(), queryRows(), getForeignKeys()
                SqlCli-->>Strat: filas y relaciones FK
                Strat->>SqlCli: disconnect()
                Strat-->>Pipe: rawChunks[]
            else sourceType == "static_file"
                Pipe->>Strat: extract(context) [PdfMarkdownExtractorStrategy]
                Strat-->>Pipe: rawChunks[] (DocumentParser + Chunker)
            else sourceType == "edge_ai"
                Pipe->>Strat: extract(context) [EdgeAiExtractorStrategy]
                Strat-->>Pipe: rawChunks[] (chunks + vectores cliente)
            end
        end

        %% Paso 2: Chain of Responsibility (Deduplicación SHA-256 [DT4] y Dimensión [DT6])
        rect rgb(255, 248, 240)
            Note over Pipe,ChunkEnt: Patrón Chain of Responsibility: Idempotencia SHA-256 (DT4) y Dimensión (DT6)
            Pipe->>Dedup: handle({ ragId, rawChunks })
            loop Por cada chunk en rawChunks
                Dedup->>Dedup: computeSha256(chunk.content)
                Dedup->>ChunkEnt: new({ ...chunk, sha256_hash })
                ChunkEnt-->>Dedup: chunkRecord
            end
            Dedup->>ChunkEnt: findExistingHashes(ragId, hashes)
            ChunkEnt->>DB: findExistingHashes(ragId, hashes)
            DB-->>ChunkEnt: existingHashes[]
            ChunkEnt-->>Dedup: existingHashes[]
            Dedup->>Dedup: Filtra chunks duplicados (solo nuevos)
            Dedup->>Dim: handle({ newChunks, ragConfig })
            opt sourceType == "edge_ai"
                Dim->>CfgEnt: findByRagId(ragId)
                CfgEnt->>DB: getRagInfraConfig(ragId)
                DB-->>CfgEnt: ragConfigRow
                CfgEnt->>CfgEnt: new(ragConfigRow)
                CfgEnt-->>Dim: ragConfig
            end
            alt sourceType == "edge_ai" y dimensión inválida
                Dim-->>Pipe: throw DimensionMismatchError (400)
            else Dimensión válida o no aplica
                Dim-->>Pipe: { valid: true, chunksToIngest }
            end
        end

        alt chunksToIngest está vacío (100% duplicado / idempotente)
            alt isLastBatch !== false (lote final deduplicado)
                Pipe->>DB: Consulta rag_sync_outbox (pending / processing / failed) para dataSourceId
                alt Existen eventos outbox pendientes
                    Pipe->>SrcEnt: updateStatus(sourceId, "syncing", null)
                    Pipe->>OutboxW: wake()
                else Sin eventos outbox pendientes
                    Pipe->>SrcEnt: updateStatus(sourceId, "completed", null)
                end
            else Lote intermedio deduplicado (isLastBatch == false)
                Pipe->>DB: Refresca data_sources.updated_at (heartbeat)
            end
            Pipe-->>Ctrl: { chunksProcessed: 0, deduplicated: true }
        else Existen chunks nuevos por ingestar
            %% Paso 3: Semántica y Embeddings (omitidos en Edge AI si ya vienen calculados)
            Pipe->>Pipe: extractSemanticsIfNeeded(chunksToIngest, context)
            Pipe->>EmbRes: resolveEmbeddingSpec(config, rag)
            EmbRes-->>Pipe: embSpec (edge-ai único Xenova/multilingual-e5-small 384d o proveedor remoto)
            Note over Pipe: M3: Embedder.js / SqlIngestionService.js pasan role='passage' (E5 opt-in vía EDGE_AI_E5_PREFIXES_ENABLED=false) sin alterar content ni SHA-256
            Pipe->>Pipe: generateEmbeddingsIfNeeded(chunksToIngest, context)
            opt Vectorización vía Edge AI (modelo único Xenova/multilingual-e5-small, 384 d)
                Pipe->>Pipe: LLMHelper.getEmbedding(text, { role: 'passage', priority: 'ingest' })
                Note over Pipe: EMBEDDING_DISPATCH['edge-ai']: prioridad query > ingest > cron, concurrencia 1, queueTimeoutMs 120 s (15 s para query), single-flight en inFlightEmbeddings, en modo CRITICAL las tareas cron se difieren con SYSTEM_CRITICAL_DEFERRED
            end

            %% Paso 4: Contexto Unificado + Abstract Factory para Vector Store [DT1]
            Pipe->>ExecCtx: load(ragId)
            ExecCtx->>CfgEnt: getInfraConfig(ragId)
            CfgEnt->>DB: getRagInfraConfig(ragId)
            DB-->>CfgEnt: { dbEngine, config, rag }
            CfgEnt-->>ExecCtx: { dbEngine, config, rag }
            ExecCtx->>Router: buildCredentials(dbEngine, config, rag)
            Router-->>ExecCtx: storeCredentials
            ExecCtx-->>Pipe: { dbEngine, storeCredentials, embedding }
            Pipe->>Fac: createVectorWriter(dbEngine)
            Fac-->>Pipe: Writer (Neo4jVectorWriter o PineconeVectorWriter)
            Pipe->>Writer: writeBatch(storeCredentials, payload, ragId)

            alt Error escribiendo en Store
                Writer-->>Pipe: throw StoreWriteError
                Pipe->>SrcEnt: updateStatus(sourceId, "failed", error)
                SrcEnt->>DB: updateDataSourceStatus(sourceId, "failed", error)
                DB-->>SrcEnt: true
                SrcEnt-->>Pipe: true
                Pipe-->>Ctrl: throw StoreWriteError
            else Escritura exitosa
                opt dbEngine == "Neo4j"
                    Writer->>Merge: runSemanticMerge(ragId, threshold)
                    Merge->>ExecCtx: load(ragId)
                    ExecCtx-->>Merge: { storeCredentials, embedding }
                    Note over Merge: Si falla la generación de un embedding faltante, se asigna null y se omite del clustering (jamás se persisten vectores cero)
                    Merge-->>Writer: conceptos fusionados
                end
                Writer-->>Pipe: { nodesCreated, vectorIds }
                Pipe->>ChunkEnt: saveChunkHashes(ragId, sourceId, newHashes)
                ChunkEnt->>DB: saveChunkHashes(ragId, sourceId, newHashes)
                DB-->>ChunkEnt: true
                ChunkEnt-->>Pipe: true
                Pipe->>Pipe: postProcess(result, context)
                opt sourceType == "sql_db"
                    Pipe->>JQ: enqueue("consolidate-sql-data", { ragId, sourceId, tableName })
                    Note over Pipe,JQ: Payload sin secretos, el worker consolidate-sql-data resuelve credenciales con buildCredentials
                    Pipe->>SqlCfgEnt: updateIngestionStatus(sourceId, "syncing", vectorIds)
                    SqlCfgEnt->>DB: updateSqlIngestionStatus(sourceId, "syncing", vectorIds)
                    DB-->>SqlCfgEnt: true
                    SqlCfgEnt-->>Pipe: true
                end
                Pipe->>DB: rpcAtomicEnqueueIngestionOutbox(payload, p_is_final_batch) (atomic_enqueue_ingestion_outbox mantiene 'uploading' con p_is_final_batch=false y pasa a 'syncing' en el lote final)
                Pipe->>OutboxW: wake() (AdaptivePollScheduler 3 s -> 15 s, no-op si el worker no está iniciado)
                Note over OutboxW: claim_outbox_event_atomic retiene los eventos de fuentes en 'uploading' hasta el commit (isLastBatch = true)
                OutboxW->>OutboxW: verifyDataSourceExists(sourceId) y sincroniza Neo4j/Pinecone, marca data_sources.status='completed' solo si no quedan otros eventos pending/processing/failed de esa fuente
                Pipe-->>Ctrl: { chunksProcessed, nodesCreated, sourceId }
            end
        end
    end

    alt Fuente Edge AI por lotes
        Ctrl-->>UI: 200 OK { chunksProcessed, nodesCreated, sourceId, status }
    end
    UI->>UI: renderSourcesPanelBadges(status) (badges uploading / syncing)
    UI-->>Tec: showIngestionStatus("Ingesta completada")
                    end
                end
            end
        end
    end

    %% Fase 3: Eliminación manual (DELETE /api/rags/:id/sources/:sourceId) y Recolector de Huérfanos
    opt Eliminación manual (DELETE /api/rags/:id/sources/:sourceId) o interrupción de subida (15 min en uploading)
        alt Eliminación manual por el propietario
            UI->>MW: DELETE /api/rags/:id/sources/:sourceId + Bearer JWT
            MW->>MW: authorize() -> verifyOwnership()
            MW->>Ctrl: eliminarFuenteConRollback(ragId, sourceId, userId)
            Ctrl->>SrcMgr: deleteSource(ragId, sourceId, userId)
        else Limpieza automática por OrphanUploadJanitor
            Janitor->>Janitor: sweepStaleUploads() (OrphanUploadJanitor cada 10 min: status="uploading" con updated_at < now() - 15 min)
            Janitor->>SrcMgr: deleteSource(ragId, sourceId, userId) tras findStaleUploading en DataSourceRepository
        end
        alt Fuente aún en status="uploading"
            SrcMgr->>DB: RPC cleanup_uploading_source (limpieza local ACID con guarda SELECT status ... FOR UPDATE status='uploading' vía DataSourceRepository, 0 llamadas externas)
        else Fuente ya sincronizada
            SrcMgr->>DB: cancelOutboxEvents(sourceId) (elimina pending/failed antes de borrar data_sources)
            SrcMgr->>SrcMgr: pagina vector_id de rag_chunk_hashes con .range()
            SrcMgr->>Writer: deleteVectors(creds, vectorIds, ragId) (PineconeHelper en lotes <= 1000 IDs / Neo4j por sourceId)
            SrcMgr->>DB: decrementa bytes_synced y nodes_synced (atomic_increment_rag_storage_usage con delta negativo)
            SrcMgr->>DB: DELETE en data_sources solo si la limpieza externa fue correcta (si no: 502 y se conserva el manifiesto)
        end
    end
```

### 5.1 Niveles de Seguridad Transaccional (ACID y Cerramiento)

| Transacción / Operación | Cerramiento (*Locking*) | Aislamiento (ANSI SQL) | Consistencia | Durabilidad | Atomicidad |
| :--- | :--- | :--- | :--- | :--- | :--- |
| **Encolado de lotes e ingesta** (`atomic_enqueue_ingestion_outbox` en `data_sources`, `rag_chunk_hashes`, `rag_sync_outbox`) | Nivel de **fila** (`uq_data_sources_rag_source` y *row lock* en `data_sources` + `UNIQUE` de hashes SHA-256) | **Read Committed** (default PostgreSQL) | **Fuerte (Strong)** en PG; **Eventual (Eventual)** hacia Neo4j/Pinecone vía Outbox | **Síncrona / Estricta (Strict)** (WAL PostgreSQL) | **Atómica (RPC)**: `atomic_enqueue_ingestion_outbox` persiste el evento y transiciona `uploading` $\to$ `syncing` en `p_is_final_batch = true` de forma indivisible. |
| **Reclamo y sincronización Outbox** (`claim_outbox_event_atomic` en `RagSyncOutboxWorker` + escritura Neo4j/Pinecone) | Nivel de **fila** (`SELECT ... FOR UPDATE SKIP LOCKED` sobre `rag_sync_outbox`) | **Read Committed** | **Eventual (Eventual)** (convergencia asíncrona PG $\to$ Neo4j/Pinecone) | **Síncrona / Estricta (Strict)** (WAL PG + commit transaccional Neo4j) | **Atómica por evento**: reclamo sin contención entre workers; `data_sources.status = 'completed'` solo cuando no restan eventos pendientes. |
| **Limpieza de subidas huérfanas y rollback** (`cleanup_uploading_source` y `atomic_increment_rag_storage_usage`) | Nivel de **fila** (`SELECT status ... FOR UPDATE` en `cleanup_uploading_source` y `rag_nodes`) | **Read Committed** | **Fuerte (Strong)** en PG (tras limpieza externa en `deleteSource`) | **Síncrona / Estricta (Strict)** (WAL PostgreSQL) | **Atómica (RPC)**: `cleanup_uploading_source` elimina registros `'uploading'` en 1 transacción ACID; `deleteSource` conserva manifiesto si falla borrado externo (`502`). |
| **Limitación de tasa** (`ipPreLimiter`, `ingestRateLimiter`, `edgeBatchRateLimiter`, tenant limiters) | **Sin bloqueo BD** (script Lua atómico `INCR` + `EXPIRE` en Redis / memoria local) | N/A (No SQL) | **Eventual (Eventual)** (ventanas con TTL) | **En Memoria (No Durability)** (Upstash `Eviction: ON` / LRU local) | **Atómica por comando**: contador e inicialización de TTL en 1 RTT Lua. |

---

### 5.2 Trazabilidad de Deudas Técnicas Resueltas

1. **DT1 (Escalabilidad y Desacoplamiento Multitenant de Vector Stores)**:
   - Se elimina la bifurcación `if (dbEngine === 'Pinecone') ... else ...` de los servicios de negocio.
   - `IngestionInfrastructureFactory` (`Abstract Factory`) encapsula la creación de `IVectorStoreWriter` (`Neo4jVectorWriter`, `PineconeVectorWriter`, y extensible a `QdrantVectorWriter` o Neo4j Fabric sin tocar el pipeline).
2. **DT4 (Idempotencia en Ingestas Duplicadas)**:
   - `ContentHashDeduplicationHandler` calcula el hash **SHA-256** del contenido de cada chunk (`ChunkRecord.sha256_hash`) y consulta `Database.findExistingHashes(ragId, hashes)` **antes** de invocar a los LLMs de extracción/embeddings y al vector store.
   - Reintentos por timeout en `JobQueueService` o re-subidas del mismo PDF/tabla SQL resultan en 0 duplicados y 0 gasto redundante de tokens.
3. **DT6 (Validación y Consistencia de Edge AI)**:
   - `VectorDimensionGuardHandler` valida que los vectores recibidos desde el cliente coincidan con la dimensionalidad configurada en el nodo RAG antes de persistir en `Database` o en el `IVectorStoreWriter`.
   - `EdgeAiExtractorStrategy` integra el flujo dentro del mismo `UnifiedIngestionPipeline` que PDF/MD y SQL, garantizando compensación atómica si falla la escritura.
   - El Web Worker de Edge AI en cliente ejecuta sobre `@huggingface/transformers@4.3.2` como **Web Worker persistente singleton** (`edgeAiEmbedder.ts`, protocolo `{ id, type: 'preload' | 'embed', texts, hfModel }` con reinicio automático ante `onerror`, **auto-terminación tras `60s` de inactividad** vía `releaseEdgeWorker()` liberando `150–300 MB` de memoria WASM, y **timeout de `60s` por solicitud**; Fase 3); `preloadEdgeModel` precarga **exclusivamente** en el Web Worker singleton cuando el navegador soporta `Worker` (**sin fallback silencioso al hilo principal de UI** cuando el Worker está habilitado), evitando la doble carga de ~90 MB ONNX y bloqueos de interfaz, y espeja la política de prefijos E5 (`NEXT_PUBLIC_EDGE_AI_E5_PREFIXES_ENABLED`) sobre el único modelo Edge AI activo (**`Xenova/multilingual-e5-small`**, 384d). En ingestas comprimidas, `massiveIngestionClientStrategy.ts` impone un cap streaming anti-Zip-Bomb (`MAX_TOTAL_UNCOMPRESSED_BYTES = 15 MB`, `MAX_ZIP_ENTRIES = 200`), ignora `uncompSize` falsificado y valida límites estrictos `localOffset + 30` y `start + compSize`.
   - La ingesta en navegador es el flujo por defecto: `CreateRagPage.tsx` y `useSourcesCrud.ts` usan `ragService.ingestEdgeChunksBatched` (lotes de **128 chunks** con `isLastBatch`), y `CreateRagPage.tsx` persiste `createdRagRef` + `completedSourceIdsRef` anti-duplicado tras reintentos, barra de progreso con **ETA dinámico**, aviso de descarga inicial/mantener pestaña abierta, protección `beforeunload`, `navigator.wakeLock` y badges visuales `uploading` / `syncing` en `SourcesPanel.tsx`.
   - **Esquema atómico "todo o nada por archivo"** (sin pausa/reanudación): `DataSource.status` permanece en `'uploading'` (actualizando `updated_at` como *heartbeat*) hasta recibir `isLastBatch: true`. En `UnifiedIngestionPipeline.js`, si el lote final (`isLastBatch !== false`) es 100% deduplicado, pasa a `'syncing'` + `wake()` solo si existen eventos outbox pendientes y a `'completed'` directo si no hay pendientes (los lotes intermedios deduplicados refrescan `updated_at`). `RagSyncOutboxWorker.js` solo marca `data_sources.status = 'completed'` cuando no quedan otros eventos `pending`/`processing`/`failed` de esa fuente. Si se interrumpe o borra la fuente, `SourceManagerService.deleteSource()` ejecuta rollback limpio (vía `cleanup_uploading_source` con guarda `SELECT status ... FOR UPDATE` en `'uploading'`, o cancelando eventos `pending`/`failed` en `rag_sync_outbox` antes de borrar `data_sources`, limpiando `:DatoRAG` y Pinecone por `vector_id` desde `rag_chunk_hashes` en lotes $\le 1,000$ y decrementando `bytes_synced`/`nodes_synced`), respaldado por **`OrphanUploadJanitor`** (recolector cada 10 min para filas en `'uploading'` > 15 min).

> [!NOTE]
> **Postcondición y Trazabilidad de Estereotipos**:
> - **`<<boundary>>`**: `IngestSourceUI`, `Database` (Supabase PostgreSQL) y `PostgreSqlClient` (cliente externo `pg`).
> - **`<<interface>>`**: `IIngestionGuardHandler`, `ISourceExtractorStrategy`, `IIngestionInfrastructureFactory`, `IRelationalDatabaseClient` y `IVectorStoreWriter`.
> - **`<<control>>`**: `control_IngestarFuentes` (fabricación pura), `Middleware`, `OwnershipGuardHandler`, `SsrfSecurityGuardHandler`, `ContentHashDeduplicationHandler`, `VectorDimensionGuardHandler`, `AbstractIngestionPipeline`, `UnifiedIngestionPipeline`, `PdfMarkdownExtractorStrategy`, `SqlExtractorStrategy`, `EdgeAiExtractorStrategy`, `IngestionInfrastructureFactory`, `RagExecutionContext`, `Neo4jTenantRouter`, `EmbeddingConfigResolver`, `Neo4jVectorWriter`, `PineconeVectorWriter`, `JobQueueService`, `RagSyncOutboxWorker`, `SourceManagerService`, `OrphanUploadJanitor` y `ConceptMergeService`.
> - **`<<entity>>`**: `RagNode`, `RagConfig`, `DataSource`, `SqlSourceConfig` y `ChunkRecord`.
>
> **Reglas de Alineación Arquitectónica Vigentes**:
> - **Contexto Unificado, Modelo Edge Único y Optimizaciones Neo4j**: Los workers y pipelines hidratan credenciales y configuración mediante `RagExecutionContext.load(ragId)`, que delega en `Neo4jTenantRouter` (`buildCredentials(dbEngine, config, rag)`) y `EmbeddingConfigResolver` (`resolveEmbeddingSpec` fijando **`Xenova/multilingual-e5-small` (384d)** como único modelo Edge AI; `bge-small` y `nomic-embed` 768d quedan marcados `removed: true` y rechazados explícitamente en `LLMHelper`). `Neo4jHelper`/`Neo4jVectorWriter` operan con `driverCache` LRU+TTL con *refcount* (`activeSessions`), caché de `SHOW INDEXES` (TTL 5 min con invalidación explícita) y `{ timeout: 8000 }` en `vectorSearch()`.
> - **Polling Adaptativo y `wake()`**: `JobQueueService` (1 s $\to$ 15 s, reconciliación de locks cada 60 s) y `RagSyncOutboxWorker` (3 s $\to$ 15 s, drenaje inmediato cuando `claimed === batchSize`) usan `AdaptivePollScheduler` con `wake()` cableado en `UnifiedIngestionPipeline` tras `atomic_enqueue_ingestion_outbox`.
> - **Zero-Secrets en `job_queue`**: Los trabajos `ingest-sql-source` y `consolidate-sql-data` nunca serializan contraseñas, tokens ni credenciales Neo4j/Pinecone en `job_queue.payload`; cada handler resuelve las credenciales en runtime dentro del worker.
> - **Integridad Vectorial en `ConceptMergeService`**: Al generar embeddings faltantes para conceptos existentes en Neo4j, solo se persisten los vectores válidos; si una llamada falla, el concepto se marca con `embedding = null` y se omite del clustering sin persistir jamás vectores cero.
> - **Prefijos E5 Opt-in en Ingesta (M3)**: El formateo asimétrico para modelos `e5-*` está controlado por *feature flag* opt-in (`EDGE_AI_E5_PREFIXES_ENABLED=false` por defecto en backend y espejo `NEXT_PUBLIC_EDGE_AI_E5_PREFIXES_ENABLED` en frontend). `Embedder.js`, `SqlIngestionService.js` y `edgeAiEmbedder.ts` aplican `role: 'passage'` únicamente a la entrada del modelo sin contaminar `content` ni el `content_hash` SHA-256 persistido; el CDN del Web Worker cliente está actualizado a `@huggingface/transformers@4.3.2`.
> - **Re-lanzamiento de errores transitorios en `ingest-contribution`**: Ante fallos transitorios de capacidad o infraestructura (p. ej. `SYSTEM_CRITICAL_DEFERRED`, timeouts de cola ONNX o errores temporales de Neo4j/LLM), el handler `ingest-contribution` re-lanza la excepción para que `JobQueueService` reintente con backoff, evitando aprobar silenciosamente contribuciones RLHF con `deltaQ = 0`.

---

## 6. Persistencia, Infraestructura y Recursos

- **Tablas y RPCs principales**:
  - Tablas: `rag_nodes`, `rag_configs`, `data_sources`, `sql_source_configs`, `rag_chunk_hashes`, `rag_sync_outbox`, `job_queue`.
  - RPCs / Funciones: `atomic_enqueue_ingestion_outbox`, `claim_outbox_event_atomic`, `cleanup_uploading_source`, `atomic_increment_rag_storage_usage`.
  - Referencias de modelo de datos: [DER_02_Nodos_RAG_Config_Fuentes_Ingesta](../D_entidad_Relacion/DER_02_Nodos_RAG_Config_Fuentes_Ingesta.md), [DER_07_Grafo_Vectores_Neo4j](../D_entidad_Relacion/DER_07_Grafo_Vectores_Neo4j.md), [D_Entidad_Relacion](../D_entidad_Relacion/D_Entidad_Relacion.md).

- **Infraestructura y Recursos**:

| Capa / Servicio | Rol en CU02 | Parámetro / Restricción clave | Referencia |
| :--- | :--- | :--- | :--- |
| **Navegador (Edge)** | Extrae texto PDF (`extractPdfTextInBrowser`), precarga ONNX en Web Worker singleton (`edgeAiEmbedder.ts`) y sube lotes. | `@huggingface/transformers@4.3.2`, lotes de 128 chunks, `Xenova/multilingual-e5-small` (384d); `60s` idle auto-termination (`releaseEdgeWorker()`, `150–300 MB` WASM), `60s` timeout/request sin fallback silencioso al hilo UI; anti-Zip-Bomb streaming (`15 MB`, `200` entradas, `localOffset + 30`, `start + compSize`). | [01_Cliente_Navegador_Edge](../Recursos_hardware/01_Cliente_Navegador_Edge.md), [DS_Ingesta_Edge_AI](../diagramas_de_secuencia/DS_Ingesta_Edge_AI.md) |
| **Render Backend** | Ejecuta `UnifiedIngestionPipeline`, guardas, workers `JobQueueService`, `RagSyncOutboxWorker` y `OrphanUploadJanitor`. | Tiering `express.json` `5mb` en `analyze-ingestion`/`edge-chunks`/`sources`/`notebooks` vs `1mb` global (`413`); `ipPreLimiter` 300 req/min; `AdaptivePollScheduler` (`wake()`, 1 s $\to$ 15 s / 3 s $\to$ 15 s); `OrphanUploadJanitor` cada 10 min (>15 min `'uploading'`); en `SIGTERM`/`SIGINT`, `JobQueueService.drain(15000)` y `RagSyncOutboxWorker.drain(10000)` antes de cerrar Neo4j/ONNX/Redis (`D11`). | [03_Render_Backend_API_Workers](../Recursos_hardware/03_Render_Backend_API_Workers.md), [DS_Borde_HTTP_y_RateLimit](../diagramas_de_secuencia/DS_Borde_HTTP_y_RateLimit.md), [DS_Cola_Trabajos_y_Outbox](../diagramas_de_secuencia/DS_Cola_Trabajos_y_Outbox.md) |
| **Upstash Redis** | Contabiliza ventanas fijas atómicas para `ingestRateLimiter` y `edgeBatchRateLimiter` (+ tenant limiters vía script Lua atómico **`incrementDualWindow`** en `1 RTT`, con cortocircuito anti-noisy-neighbor que no incrementa `nodeKey` si una IP supera `maxPerIp`, y serialización JSON simple en `RagQueryCacheService` / `Neo4jTenantRouter`). | `ingest`: 10 req/15 min; `ragTenantIngestLimiter` (scope `ingest`): **8 req/min por IP / 20 req/min por nodo RAG**; `edge-batch`: $\ge$ 400 req/15 min; `edge-chunks`: 120 IP / 240 nodo. | [05_Upstash_Redis](../Recursos_hardware/05_Upstash_Redis.md) |
| **Supabase PG** | Persiste `data_sources`, `rag_chunk_hashes` (SHA-256), `rag_sync_outbox` y `job_queue` (*zero-secrets*). | Índice único parcial `uq_data_sources_rag_source`; índice compuesto `rag_sync_outbox(status, next_retry_at)`; limpieza atómica vía `cleanup_uploading_source`. | [06_Supabase_Cloud](../Recursos_hardware/06_Supabase_Cloud.md) |
| **Neo4j / Pinecone** | Almacena nodos `:DatoRAG`, conceptos y vectores bajo `MandatoryRagScopeWrapper`. | `driverCache` LRU+TTL con *refcount*, caché `SHOW INDEXES` (5 min), `deleteVectors` en lotes $\le$ 1,000 IDs. | [DER_07_Grafo_Vectores_Neo4j](../D_entidad_Relacion/DER_07_Grafo_Vectores_Neo4j.md) |
| **APIs LLM / SQL Externas** | Extracción semántica / embeddings remotos y lectura de tablas SQL externas (bajo `SsrfSecurityGuardHandler`). | `queueTimeoutMs` 120 s para `priority: 'ingest'` en cola ONNX; diferimiento `SYSTEM_CRITICAL_DEFERRED` en `CRITICAL`; SQL validado con `validateSqlConnectionAsync` (`ipaddr.js`, bloqueo `libpq`) y `SQL_SOURCE_CONFIG_INGEST_FIELDS`. | [03_Render_Backend_API_Workers](../Recursos_hardware/03_Render_Backend_API_Workers.md) |
