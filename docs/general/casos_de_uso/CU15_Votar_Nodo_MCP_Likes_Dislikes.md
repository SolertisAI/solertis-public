relacionado con
- [D_CU](../D_CU.md)
- [CU_Actor_01_Tecnico_Creador](CU_Actor_01_Tecnico_Creador.md)
- [CU_Actor_03_Contribuidor_Evaluador](CU_Actor_03_Contribuidor_Evaluador.md)
- [DER_05_Servidores_MCP_Comunidad_Scripts_Discusiones](../D_entidad_Relacion/DER_05_Servidores_MCP_Comunidad_Scripts_Discusiones.md)
- [DER_04_Aprendizaje_Continuo_Utility_Ledger](../D_entidad_Relacion/DER_04_Aprendizaje_Continuo_Utility_Ledger.md)
- [D_Entidad_Relacion](../D_entidad_Relacion/D_Entidad_Relacion.md)
- [CU06_Gestionar_Aprendizaje_Continuo](CU06_Gestionar_Aprendizaje_Continuo.md)
- [CU12_Consumir_RAG_Servidor_MCP](CU12_Consumir_RAG_Servidor_MCP.md)
- [Deudas_Tecnicas](../Deudas_Tecnicas.md)

# Arquitectura y Diseño CU15: Votar MCP (Likes / Dislikes y Reputación Automática)

En este documento se presenta la arquitectura vigente implementada para el **Caso de Uso 15**, aplicando el patrón GRASP de **Fabricación Pura**, la arquitectura **BCE (Boundary-Control-Entity)**, los **Patrones de Diseño GoF (Gamma et al.)** y el **Push-Down de Agregaciones SQL**:
- **`<<boundary>>`**: Interfaz de visualización de reputación y estadísticas (`McpVotesUI`), base de datos relacional con RPCs endurecidas (`Database`) y cola persistente de trabajos (`JobQueueBoundary`).
- **`<<control>>`**: Controlador de caso de uso de fabricación pura (`control_VotarNodoMCP`) estructurado como **Facade**, middleware JWT (`AuthMiddleware`), servicio de dominio (`McpVoteService`), repositorios con agregación SQL (`McpVoteRepository`, `McpToolRepository`), cola de trabajos (`JobQueueService`), observador de recálculo (`McpUsageVoteRecalcObserver`) y estrategias de scoring (`ImplicitUsageScoringStrategy`, `HybridExplicitScoringStrategy`).
- **`<<interface>>`**: Abstracciones polimórficas para el algoritmo de puntuación/histéresis (`IVoteScoringStrategy`) y para la reacción desacoplada a ventanas de uso MCP (`IMcpUsageObserver`).
- **`<<entity>>`**: Entidades del dominio (`User`, `RagNode`, `McpNode`, `McpVote`, `McpUsageLog`).

---

## 1. Ficha Funcional

| Campo | Especificación |
| :--- | :--- |
| **Identificador** | `CU15` |
| **Nombre** | Votar Nodo MCP (Likes / Dislikes y Reputación Automática) |
| **Objetivo** | Calcular y exponer la reputación implícita (`likes`, `dislikes`, `wilson_lower`, `non_operational`, `trend_30d`) de los servidores/nodos MCP a partir de su evidencia operativa real en `mcp_usage_log` (invariante T8: el voto MCP es derivado server-side y jamás declarable por el cliente), mediante agregación SQL push-down y recálculo batch idempotente con histéresis. |
| **Actores Iniciadores** | - **Visitante / Usuario del Marketplace** (consulta agregados públicos `GET /api/mcp/votes`).<br>- **Usuario Autenticado** (consulta sus votos implícitos `GET /api/mcp/votes/me`).<br>- **Creador de MCP / Propietario de RAG** (consulta métricas privadas `GET /api/mcp/:id/creator-stats` y `GET /api/rags/:id/mcp-votes` con JWT + propiedad).<br>- **Sistema Autónomo / Cron Nocturno** (`McpUsageVoteRecalcObserver` / `continuousLearningCron.js` encolando `mcp-vote-recalc`). |
| **Actores Secundarios** | - **Supabase PostgreSQL** (`mcp_nodes`, `mcp_votes`, `mcp_usage_log`, `job_queue` y RPCs agregadas con `SET search_path = public, pg_temp`). |
| **Precondiciones** | 1. Para `/votes/me`, `/:id/creator-stats` y `/api/rags/:id/mcp-votes`, el usuario debe contar con Bearer JWT válido (`AuthMiddleware.requireAuth`).<br>2. Para `/:id/creator-stats`, el solicitante debe ser el `creator_id` del `McpNode`.<br>3. Para `/api/rags/:id/mcp-votes`, el solicitante debe ser el propietario del `RagNode` (`verifyOwnership`).<br>4. Para recálculo batch, debe existir evidencia en `mcp_usage_log` dentro de la ventana operativa (30 días). |

### Flujo Principal
1. **Agregados públicos del Marketplace (`GET /api/mcp/votes`)**: `control_VotarNodoMCP.listarAgregadosPublicos()` obtiene los IDs de nodos MCP públicos y delega en `McpVoteService.getAggregates()`, que ejecuta las RPCs `get_mcp_vote_aggregates_batch` y `get_mcp_usage_summary_batch` (push-down SQL sin descargar filas crudas) y calcula `wilson_lower` con `IVoteScoringStrategy`.
2. **Estadísticas privadas del creador (`GET /api/mcp/:id/creator-stats`)**: `AuthMiddleware.requireAuth` valida el JWT; `McpVoteService.getCreatorStats()` verifica `nodeMeta.creator_id === userId`, combina los agregados del nodo con la RPC `get_mcp_vote_trend_30d(mcpNodeId)` y retorna el DTO sin exponer `user_id` de votantes (privacidad T7).
3. **Votos propios y por RAG**: `obtenerMisVotos(userId)` y `obtenerVotosPorRag(ragId, userId)` devuelven los veredictos implícitos del usuario o de los MCP adjuntos al RAG tras validar propiedad.
4. **Recálculo asíncrono batch (`mcp-vote-recalc`)**: Al cerrar una ventana operativa, `McpUsageVoteRecalcObserver` encola en `JobQueueService` un trabajo idempotente por `(mcpNodeId, windowKey)`. El worker invoca `recalculateForNode()`, agrega uso por usuario vía `rpcGetUsageByUserWindow`, evalúa veredicto S9–S11 e histéresis (`≥ 2` ventanas) con `IVoteScoringStrategy` y persiste todo en una sola llamada `upsertVotesBatch()`.

### Flujos Alternativos y Errores

| Código / Evento | Condición | Comportamiento |
| :--- | :--- | :--- |
| **`401 Unauthorized`** | Token JWT ausente o inválido en `/votes/me`, `/:id/creator-stats` o `/api/rags/:id/mcp-votes`. | `AuthMiddleware.requireAuth` rechaza la petición. |
| **`403 Forbidden`** | `nodeMeta.creator_id !== userId` en `/:id/creator-stats`, o usuario no es dueño del RAG en `/api/rags/:id/mcp-votes`. | `McpVoteService` / `OwnershipMiddleware` deniega el acceso. |
| **`404 Not Found`** | `mcpNodeId` o `ragId` inexistente. | El servicio retorna error `404` controlado. |
| **Job duplicado (`skipped`)** | Ya existe un job `mcp-vote-recalc` con la misma `idempotencyKey` (`mcp-vote:<mcpNodeId>:<windowKey>`). | `JobQueueService.enqueue` descarta el duplicado evitando recálculos redundantes $K$ veces. |

### Postcondiciones y Reglas de Negocio
- **Invariante T8 (Voto derivado server-side)**: Ningún cliente puede insertar o modificar directamente `mcp_votes`; la escritura está restringida a `service_role` desde el worker de recálculo.
- **Privacidad T7**: Las métricas del creador agregan conteos y tendencias de 30 días sin exponer identidades de usuarios votantes.
- **Cero truncamiento PostgREST**: Todas las agregaciones (`total_uses`, `non_operational`, `trend_30d`, `usageByUser`) se ejecutan en PostgreSQL mediante RPCs.
- **Endurecimiento de RPCs de agregación (Fase 1, `D03`)**: La migración `20261230120000_phase1_security_rpc_hardening.sql` revoca `EXECUTE` a `PUBLIC, anon, authenticated` sobre `get_mcp_vote_aggregates` y `get_mcp_vote_aggregates_batch` (exclusivas de `service_role`, `search_path = public, pg_temp`); las agregaciones de votos MCP se sirven exclusivamente vía backend Express (`service_role`).

---

## 2. Contrato de Interfaz (API / Trigger)

| Endpoint / Trigger | Auth / Propiedad | Entrada Clave | Respuestas / Salida Esperada |
| :--- | :--- | :--- | :--- |
| `GET /api/mcp/votes` | Pública | — | `200 OK { data: [{ mcp_node_id, likes, dislikes, total_uses, non_operational, wilson_lower }] }` |
| `GET /api/mcp/votes/me` | `requireAuth` (JWT) | `req.user.id` | `200 OK { data: McpVote[] }`, `401` |
| `GET /api/mcp/:id/creator-stats` | `requireAuth` + `creator_id === userId` | `params.id` (`mcpNodeId`) | `200 OK { data: { likes, dislikes, total_uses, non_operational, wilson_lower, trend_30d } }`, `401`, `403`, `404` |
| `GET /api/rags/:id/mcp-votes` | `requireAuth` + `verifyOwnership` | `params.id` (`ragId`) | `200 OK { data: aggregates[] }`, `401`, `403` |
| **Trigger Worker**: `mcp-vote-recalc` | `JobQueueService` (`AdaptivePollScheduler` `1s → 15s` + `wake()`) | `{ mcpNodeId, windowKey }`, `idempotencyKey` | `{ voted, skipped }` tras `rpcUpsertMcpVotesBatch()` |

---

## 3. Arquitectura y Patrones GoF

### 3.1 Diagnóstico: Problemas de Mantenibilidad, Performance y Seguridad

A partir de la auditoría del código real en `prototipo/backend/` y del esquema LIVE en Supabase PostgreSQL, se identifican las siguientes brechas críticas en la implementación actual del CU15:

| Categoría | Archivo y Líneas | Problema Detectado | Impacto Real |
| :--- | :--- | :--- | :--- |
| **Performance / Integridad** | `McpVoteService.js:240-247` | `listAggregates()` descarga todas las filas crudas de `mcp_usage_log` (`.select('mcp_node_id').in('mcp_node_id', mcpNodeIds)`) y cuenta invocaciones en memoria de Node.js. | **Truncamiento silencioso de PostgREST (1,000 filas)**: al superar 1,000 llamadas totales entre los nodos públicos, `total_uses` se calcula sobre datos incompletos en el marketplace. |
| **Performance / Integridad** | `McpVoteService.js:250-257` | Para calcular `non_operational`, descarga `.limit(2000)` filas de `mcp_usage_log` de los últimos 30 días en un lote global (también sujeto al techo de 1,000 filas de PostgREST). | Nodos con tráfico moderado quedan sin muestras en el lote si pocos nodos concentran las primeras 1,000 filas, falsificando el indicador `non_operational`. |
| **Performance / Integridad** | `McpVoteService.js:350-356` | `_trend30d()` descarga todas las filas de `mcp_votes` de los últimos 30 días (`.select('verdict').eq('mcp_node_id', mcpNodeId).gte('updated_at', since)`) para contar `likes` y `dislikes` en un bucle JS. | **Truncamiento silencioso >1,000 votos en 30 días**: las estadísticas del creador (`GET /api/mcp/:id/creator-stats`) reportan tendencias sesgadas o incompletas. |
| **Correctitud / Determinismo** | `McpVoteService.js:76-81` | `recalculateForNode()` consulta `mcp_usage_log` con `.gte('created_at', since).limit(500)` **sin cláusula `.order()`**. | PostgreSQL devuelve 500 filas arbitrarias del heap; puede omitir ejecuciones recientes del día actual y corromper tanto el veredicto S9–S11 como la histéresis de ventanas consecutivas. |
| **Performance (N+1)** | `McpVoteService.js:136-143` | Dentro de `recalculateForNode()`, ejecuta `await McpVoteRepository.upsertVote(...)` en un bucle `for` secuencial (1 round-trip HTTP por cada usuario votante). | Latencia lineal $O(U)$ y agotamiento de conexiones bajo alta concurrencia de usuarios por herramienta MCP. |
| **Performance (N+1)** | `McpVoteService.js:169-173` | `recalculate(ragId)` recorre todos los nodos MCP con `for (const n of nodes || []) { await this.recalculateForNode(n.id); }` de forma estrictamente secuencial. | Tiempo de ejecución acumulado $O(N \times U)$ en el lote nocturno; bloquea el worker único de `JobQueueService`. |
| **Idempotencia / Duplicación** | `continuousLearningCron.js:20-36` | Encola un job `mcp-vote-recalc` por cada fila de `rag_nodes` sin `idempotencyKey`. | Si un mismo `mcp_node_id` está adjunto a $K$ RAGs distintos, se recalcula $K$ veces en la misma noche. |
| **Seguridad (BD LIVE)** | `add_continuous_learning_rpcs.sql:86-109` | Las RPCs `SECURITY DEFINER` `get_mcp_vote_aggregates(uuid)` y `get_mcp_vote_aggregates_batch(uuid[])` carecen de `SET search_path = public, pg_temp` en LIVE (registrado en [D_Entidad_Relacion](../D_entidad_Relacion/D_Entidad_Relacion.md) §1 y §6). | Vulnerabilidad a *search_path hijacking* en funciones privilegiadas expuestas a `anon` y `authenticated`. |
| **Seguridad (RLS)** | `add_continuous_learning_tables.sql:154-158` | Existen políticas RLS `usuario_inserta_su_voto` y `usuario_actualiza_su_voto` para `authenticated` en `mcp_votes`. | Contradice la invariante **T8** (`McpVoteService.js:11-12`): el voto MCP es un hecho derivado server-side de `mcp_usage_log`, jamás declarable por el cliente. |
| **Autorización / Roles** | `mcpVote.routes.js:19`, `utility.routes.js:50` | En la línea base pre-desacoplamiento, `GET /:id/creator-stats` y `GET /api/rags/:id/mcp-votes` estaban acoplados a `authorize(['Tecnico'])`. | Conforme a [D_CU](../D_CU.md), la autorización debe ser estrictamente **JWT puro (`AuthMiddleware.requireAuth`) + Propiedad (`creator_id === userId` / `verifyOwnership`)**, eliminando cualquier bloqueo por rol de UI. |
| **Mantenibilidad** | `McpVoteService.js` (`L76`, `L156`, `L221`, `L240`, `L251`, `L307`, `L324`, `L352`) | El servicio mezcla llamadas a `McpVoteRepository` con 9 consultas directas a `supabase`, y mantiene `computeVerdict`/`shouldFlip` acopladas como funciones privadas del módulo. | Viola el Repository Pattern, impide aislar pruebas unitarias y dificulta introducir nuevas estrategias de scoring (p. ej. ponderación híbrida o juez LLM en casos ambiguos). |

---

### 3.2 Alcance de la Refactorización (AS-IS vs. TO-BE)

En el modelo AS-IS heredado previo a esta refactorización, el caso de uso se limitaba a 4 clases de dominio (`User`, `McpNode`, `McpVote`, `McpUsageLog`) donde la entidad `McpVote` absorbía lógica procedimental (`emitVote()`, `recalcWithHysteresis()`), sin capa de control, sin boundaries ni separación de persistencia.

| Dimensión | Estado AS-IS (modelo heredado + código previo) | Estado TO-BE (Arquitectura Refactorizada) |
| :--- | :--- | :--- |
| **Arquitectura de Capas** | Entidad `McpVote` con lógica embebida; `McpVoteController` y `McpVoteService` acceden directamente a `supabase`. | Arquitectura **BCE** estricta con controlador de fabricación pura **`control_VotarNodoMCP`** (`<<control>>`), entidades anémicas de estado (`<<entity>>`) y boundaries explícitos (`McpVotesUI`, `Database`, `JobQueueBoundary`). |
| **Agregaciones y Tendencia 30d** | Descarga de filas crudas de `mcp_usage_log` y `mcp_votes` a Node.js (truncamiento silencioso a 1,000 filas). | **Aggregator Push-Down** en `McpVoteRepository` hacia RPCs SQL dedicadas (`get_mcp_vote_aggregates_batch`, `get_mcp_usage_summary_batch`, `get_mcp_vote_trend_30d`) que retornan solo conteos escalares y banderas `non_operational` sin exponer `user_id` (privacidad T7). |
| **Cómputo de Veredicto e Histéresis** | Funciones estáticas acopladas `computeVerdict()` y `shouldFlip()` dentro de `McpVoteService.js`. | Patrón **Strategy** (`IVoteScoringStrategy`) con `ImplicitUsageScoringStrategy` (S9–S11 + histéresis ≥2 ventanas + exclusión `rejected`) y `HybridExplicitScoringStrategy` (extensible para señales explícitas/juez). |
| **Recálculo Batch y Concurrencia** | Bucle secuencial N+1 (`upsertVote` por usuario y `recalculateForNode` por nodo) + `.limit(500)` sin `.order()` + jobs duplicados por RAG. | Patrón **Observer** (`McpUsageVoteRecalcObserver`) disparando `JobQueueService.enqueue(type, payload, idempotencyKey)` deduplicado por `(mcpNodeId, windowKey)` + consulta agregada por usuario en SQL (`rpcGetUsageByUserWindow`) + **`upsertVotesBatch`** en una sola operación. |
| **Seguridad y Gobernanza** | RPCs `get_mcp_vote_aggregates*` sin `SET search_path`; políticas RLS de escritura para `authenticated` en `mcp_votes`. | `AuthMiddleware.requireAuth(req)` + verificación de propiedad (`verifyOwnership` / `creator_id === userId`); migración `20261230120000_phase1_security_rpc_hardening.sql` (`D03`) revoca `EXECUTE` a `PUBLIC, anon, authenticated` sobre `get_mcp_vote_aggregates` y `get_mcp_vote_aggregates_batch` (`SET search_path = public, pg_temp`, exclusivas de `service_role`); agregaciones servidas exclusivamente vía backend Express (`service_role`) y escritura en `mcp_votes` restringida a `service_role` (invariante T8). |

---

### 3.3 Patrones de Diseño GoF (Gamma) Aplicados

| Patrón GoF | Categoría | Responsabilidad arquitectónica que resuelve | Aplicación en la arquitectura actual |
| :--- | :--- | :--- | :--- |
| **Facade** | Estructural | Los 4 endpoints HTTP (`GET /api/mcp/votes`, `/votes/me`, `/:id/creator-stats`, `GET /api/rags/:id/mcp-votes`) y el job nocturno (`mcp-vote-recalc`) orquestan directamente múltiples repositorios, validaciones de propiedad y servicios. | **`control_VotarNodoMCP`** actúa como **Fachada** y controlador de fabricación pura que centraliza la orquestación de consultas públicas, estadísticas privadas de creador, votos por RAG y recálculos asíncronos. |
| **Strategy** | Comportamiento | El algoritmo de veredicto (`computeVerdict`), la histéresis (`shouldFlip`) y el score Wilson están acoplados en `McpVoteService.js:28-62`, impidiendo alternar entre scoring estrictamente implícito (S9–S11) y scoring híbrido con señales explícitas o juez LLM. | **`IVoteScoringStrategy`** encapsula `evaluateVerdict()`, `shouldFlip()` y `computeWilsonLower()`. Las estrategias concretas **`ImplicitUsageScoringStrategy`** (por defecto, S9–S11) y **`HybridExplicitScoringStrategy`** son intercambiables sin modificar `McpVoteService`. |
| **Observer** | Comportamiento | `continuousLearningCron.js:20-36` recorre manualmente todos los RAGs y encola `mcp-vote-recalc` sin deduplicación ni reacción basada en eventos de cierre de ventana de uso MCP. | **`IMcpUsageObserver`** implementado por **`McpUsageVoteRecalcObserver`**: escucha el cierre de ventana operativa (`onUsageWindowClosed`) y encola trabajos idempotentes en `JobQueueService.enqueue('mcp-vote-recalc', payload, idempotencyKey)` por nodo MCP único. |
| **Repository / Aggregator Push-Down** *(complemento arquitectural)* | Estructural / Datos | `McpVoteService.js` ejecuta 9 consultas crudas a `supabase` (`.limit(500)` sin orden, truncamiento a 1,000 filas en `listAggregates` y `_trend30d`, N+1 en `upsertVote`). | **`McpVoteRepository`** y **`McpToolRepository`** concentran todo acceso a `Database`, empujando agregaciones (`total_uses`, `non_operational`, `trend_30d`, conteos por usuario) a RPCs SQL y consolidando escrituras en `upsertVotesBatch()`. |

---

## 4. Diagrama de Clases

El diagrama mantiene una correspondencia estricta 1 a 1 con los métodos invocados en el diagrama de secuencia, aplicando estereotipos BCE en todas las clases y respetando los nombres canónicos compartidos (`AuthMiddleware.requireAuth(req)`, `JobQueueService.enqueue(type, payload, idempotencyKey)`, `McpVoteService.recalculateForNode(mcpNodeId)` / `getAggregates(mcpNodeIds)`, entidades `McpNode`, `McpVote`, `McpUsageLog`, `User`).

```mermaid
classDiagram
    %% Boundaries
    class McpVotesUI {
        <<boundary>>
        +solicitarAgregadosPublicos()
        +solicitarEstadisticasCreador(mcpNodeId)
        +renderizarReputacion(aggregates)
        +renderizarEstadisticasCreador(statsDto)
    }

    class Database {
        <<boundary>>
        +queryPublicMcpNodeIds()
        +queryRagMcpNodeIds(ragId)
        +queryMcpNodeCreator(mcpNodeId)
        +queryMcpVotesByUser(userId)
        +queryMcpVotesByNodeAndUsers(mcpNodeId, userIds)
        +rpcGetMcpVoteAggregatesBatch(mcpNodeIds)
        +rpcGetMcpUsageSummaryBatch(mcpNodeIds, windowDays)
        +rpcGetMcpVoteTrend30d(mcpNodeId)
        +rpcGetUsageByUserWindow(mcpNodeId, windowDays)
        +rpcUpsertMcpVotesBatch(votes)
    }

    class JobQueueBoundary {
        <<boundary>>
        +insertJob(type, payload, idempotencyKey)
        +claimNextJob(instanceId)
    }

    %% Controls de Infraestructura y Seguridad
    class AuthMiddleware {
        <<control>>
        +requireAuth(req)
    }

    class OwnershipMiddleware {
        <<control>>
        +verifyOwnership(userId, resourceId)
    }

    class JobQueueService {
        <<control>>
        +enqueue(type, payload, idempotencyKey)
        +dispatchJob(job)
    }

    %% Patrón Facade: Controlador de Fabricación Pura
    class control_VotarNodoMCP {
        <<control>>
        -String actorUserId
        -String ragId
        -String mcpNodeId
        -String windowKey
        -IVoteScoringStrategy scoringStrategy
        +listarAgregadosPublicos()
        +obtenerMisVotos(userId)
        +obtenerVotosPorRag(ragId, userId)
        +obtenerEstadisticasCreador(mcpNodeId, userId)
        +recalcularVotosNodo(mcpNodeId, config)
    }

    %% Patrón Observer: Disparo Desacoplado de Recálculo
    class IMcpUsageObserver {
        <<interface>>
        +onUsageWindowClosed(ragId, mcpNodeIds, windowKey)
    }

    class McpUsageVoteRecalcObserver {
        <<control>>
        +onUsageWindowClosed(ragId, mcpNodeIds, windowKey)
    }

    %% Patrón Strategy: Scoring e Histéresis
    class IVoteScoringStrategy {
        <<interface>>
        +evaluateVerdict(usageStats, config)
        +shouldFlip(currentVerdict, existingVote, windowKey, hysteresis)
        +computeWilsonLower(likes, dislikes)
    }

    class ImplicitUsageScoringStrategy {
        <<control>>
        +evaluateVerdict(usageStats, config)
        +shouldFlip(currentVerdict, existingVote, windowKey, hysteresis)
        +computeWilsonLower(likes, dislikes)
    }

    class HybridExplicitScoringStrategy {
        <<control>>
        +evaluateVerdict(usageStats, config)
        +shouldFlip(currentVerdict, existingVote, windowKey, hysteresis)
        +computeWilsonLower(likes, dislikes)
    }

    %% Servicios de Dominio y Repositorios (Aggregator Push-Down)
    class McpVoteService {
        <<control>>
        -IVoteScoringStrategy strategy
        +recalculateForNode(mcpNodeId)
        +getAggregates(mcpNodeIds)
        +getMyVotes(userId)
        +getCreatorStats(mcpNodeId, userId)
    }

    class McpVoteRepository {
        <<control>>
        +aggregateBatch(mcpNodeIds)
        +getUsageSummaryBatch(mcpNodeIds, windowDays)
        +getTrend30d(mcpNodeId)
        +getUsageByUserWindow(mcpNodeId, windowDays)
        +listByNodeAndUsers(mcpNodeId, userIds)
        +listByUser(userId)
        +upsertVotesBatch(votes)
    }

    class McpToolRepository {
        <<control>>
        +findPublicMcpNodeIds()
        +findMcpNodeIdsByRagId(ragId)
        +findNodeCreator(mcpNodeId)
    }

    %% Entidades
    class User {
        <<entity>>
        +UUID id
        +String username
        +new(data)
        +findById(userId)
    }

    class RagNode {
        <<entity>>
        +String id
        +UUID creator_id
        +String title
        +String visibility
        +new(data)
        +findMcpNodeIdsByRagId(ragId)
        +verifyOwnership(ragId, userId)
    }

    class McpNode {
        <<entity>>
        +UUID id
        +UUID creator_id
        +String tool_name
        +String visibility
        +Boolean is_verified
        +Boolean is_active
        +Integer total_calls
        +new(data)
        +findPublicMcpNodeIds()
        +findNodeCreator(mcpNodeId)
    }

    class McpVote {
        <<entity>>
        +UUID id
        +UUID user_id
        +UUID mcp_node_id
        +String verdict
        +Numeric confidence
        +JSONB windows
        +DateTime created_at
        +DateTime updated_at
        +new(data)
        +aggregateBatch(mcpNodeIds)
        +getTrend30d(mcpNodeId)
        +listByNodeAndUsers(mcpNodeId, userIds)
        +listByUser(userId)
        +upsertVotesBatch(votes)
    }

    class McpUsageLog {
        <<entity>>
        +UUID id
        +UUID mcp_node_id
        +String caller_rag_id
        +UUID caller_user_id
        +String status
        +JSONB output_json
        +Integer duration_ms
        +DateTime created_at
        +new(data)
        +getUsageSummaryBatch(mcpNodeIds, windowDays)
        +getUsageByUserWindow(mcpNodeId, windowDays)
    }

    %% Relaciones de Entrada y Orquestación (Facade)
    McpVotesUI ..> AuthMiddleware : envia_peticion_http
    McpVotesUI ..> control_VotarNodoMCP : consulta_publica_agregados
    AuthMiddleware ..> control_VotarNodoMCP : delega_operacion_autenticada
    JobQueueService ..> JobQueueBoundary : encola_y_reclama_jobs
    JobQueueService ..> control_VotarNodoMCP : dispara_recalculo_mcp

    %% Relaciones Observer
    IMcpUsageObserver <|.. McpUsageVoteRecalcObserver
    McpUsageVoteRecalcObserver ..> JobQueueService : encola_recalculo_idempotente

    %% Relaciones Strategy
    control_VotarNodoMCP ..> McpVoteService : delega_logica_votos
    control_VotarNodoMCP ..> McpToolRepository : resuelve_nodos_mcp
    control_VotarNodoMCP o-- IVoteScoringStrategy : selecciona_estrategia
    McpVoteService o-- IVoteScoringStrategy : aplica_scoring_e_histeresis
    IVoteScoringStrategy <|.. ImplicitUsageScoringStrategy
    IVoteScoringStrategy <|.. HybridExplicitScoringStrategy

    %% Relaciones Control ->Repositorios -> Entidades -> Database
    McpVoteService ..> McpVoteRepository : delega_agregacion_y_batch
    McpVoteService ..> McpToolRepository : valida_creador_mcp
    AuthMiddleware ..> OwnershipMiddleware : delega_verificacion_propiedad
    AuthMiddleware ..> User : resuelve_identidad
    OwnershipMiddleware ..> RagNode : valida_propiedad_rag

    %% Relaciones hacia Entidades
    McpVoteRepository ..> McpVote : persiste_y_agrega
    McpVoteRepository ..> McpUsageLog : resume_ventana_30d
    McpToolRepository ..> McpNode : recupera
    McpToolRepository ..> RagNode : vincula

    %% Relaciones Entidades -> Database
    User ..> Database : consulta_usuario
    RagNode ..> Database : consulta_propiedad_y_vinculos
    McpNode ..> Database : consulta_nodos_y_creador
    McpVote ..> Database : ejecuta_rpcs_votos_y_batch
    McpUsageLog ..> Database : ejecuta_rpcs_resumen_uso

    %% Relaciones Estructurales entre Entidades
    User "1" -- "*" McpNode : crea
    User "1" -- "*" RagNode : posee
    User "1" -- "*" McpVote : emite_implicitamente
    McpNode "1" -- "*" McpVote : recibe
    McpNode "1" -- "*" McpUsageLog : evidencia_operativa
    RagNode "*" -- "*" McpNode : adjunta_herramientas
```

---

## 5. Diagrama de Secuencia

El diagrama modela los flujos críticos del CU15 con datos explícitos de entrada y salida:
1. **Consulta de agregados del marketplace (`GET /api/mcp/votes`) y estadísticas privadas del creador (`GET /api/mcp/:id/creator-stats`)** resueltos 100 % vía SQL RPC push-down (sin descarga de filas crudas a Node.js), con ramas `401` / `403`.
2. **Consultas autenticadas de votos propios (`GET /api/mcp/votes/me`) y por nodo RAG (`GET /api/rags/:id/mcp-votes`)** con verificación JWT (`401`) y propiedad del RAG (`403`).
3. **Recálculo asíncrono por cierre de ventana de uso** desacoplado con **Observer** (`McpUsageVoteRecalcObserver`), cola idempotente (`JobQueueService.enqueue`), **Strategy** (`IVoteScoringStrategy`) y persistencia batch sin N+1 (`upsertVotesBatch`).

```mermaid
sequenceDiagram
    autonumber
    actor Actor as Usuario / Creador MCP
    participant UI as "«boundary»<br/>McpVotesUI"
    participant Auth as "«control»<br/>AuthMiddleware"
    participant Own as "«control»<br/>OwnershipMiddleware"
    participant Ctrl as "«control»<br/>control_VotarNodoMCP"
    participant ToolRepo as "«control»<br/>McpToolRepository"
    participant VoteSvc as "«control»<br/>McpVoteService"
    participant Strategy as "«interface»<br/>IVoteScoringStrategy"
    participant VoteRepo as "«control»<br/>McpVoteRepository"
    participant Obs as "«control»<br/>McpUsageVoteRecalcObserver"
    participant QueueSvc as "«control»<br/>JobQueueService"
    participant QueueDB as "«boundary»<br/>JobQueueBoundary"
    participant NodeEnt as "«entity»<br/>McpNode"
    participant VoteEnt as "«entity»<br/>McpVote"
    participant LogEnt as "«entity»<br/>McpUsageLog"
    participant DB as "«boundary»<br/>Database"

    %% Flujo 1: Consulta Pública de Agregados (Push-Down SQL, sin truncamiento 1000 filas)
    rect rgb(240, 248, 255)
        Note over Actor,DB: Flujo 1: Agregados Públicos (GET /api/mcp/votes) — SQL Push-Down
        Actor->>UI: Abre marketplace MCP (solicitarAgregadosPublicos())
        UI->>Ctrl: listarAgregadosPublicos()
        Ctrl->>ToolRepo: findPublicMcpNodeIds()
        ToolRepo->>NodeEnt: findPublicMcpNodeIds()
        NodeEnt->>DB: queryPublicMcpNodeIds()
        DB-->>NodeEnt: mcpNodeIds: UUID[]
        NodeEnt-->>ToolRepo: mcpNodeIds: UUID[]
        ToolRepo-->>Ctrl: mcpNodeIds: UUID[]
        Ctrl->>VoteSvc: getAggregates(mcpNodeIds)
        VoteSvc->>VoteRepo: aggregateBatch(mcpNodeIds)
        VoteRepo->>VoteEnt: aggregateBatch(mcpNodeIds)
        VoteEnt->>DB: rpcGetMcpVoteAggregatesBatch(mcpNodeIds)
        DB-->>VoteEnt: voteCounts[] { mcp_node_id, likes, dislikes, total }
        VoteEnt-->>VoteRepo: voteCounts[]
        VoteRepo-->>VoteSvc: voteCounts[]
        VoteSvc->>VoteRepo: getUsageSummaryBatch(mcpNodeIds, 30)
        VoteRepo->>LogEnt: getUsageSummaryBatch(mcpNodeIds, 30)
        LogEnt->>DB: rpcGetMcpUsageSummaryBatch(mcpNodeIds, 30)
        DB-->>LogEnt: usageSummary[] { mcp_node_id, total_uses, non_operational }
        LogEnt-->>VoteRepo: usageSummary[]
        VoteRepo-->>VoteSvc: usageSummary[]
        VoteSvc->>Strategy: computeWilsonLower(likes, dislikes)
        Strategy-->>VoteSvc: wilson_lower: Numeric
        VoteSvc-->>Ctrl: aggregates[] { mcp_node_id, likes, dislikes, total_uses, non_operational, wilson_lower }
        Ctrl-->>UI: 200 OK { data: aggregates[] }
        UI-->>Actor: renderizarReputacion(aggregates)
    end

    %% Flujo 2: Estadísticas de Creador + Tendencia 30d (JWT puro + Ownership + RPC SQL)
    rect rgb(255, 250, 240)
        Note over Actor,DB: Flujo 2: Estadísticas del Creador (GET /api/mcp/:id/creator-stats)
        Actor->>UI: Abre panel de métricas MCP (solicitarEstadisticasCreador(mcpNodeId))
        UI->>Auth: GET /api/mcp/:id/creator-stats + Bearer JWT
        %% [OPT-FASE0-INGRESS]
        Note over Auth,Ctrl: Fase 0 — ipPreLimiter() (300 req/min por IP, memoria local, 0 comandos Upstash) corre en app.use("/api") ANTES de authorize()
        Auth->>Auth: requireAuth(req)
        alt Token JWT ausente o inválido
            Auth-->>UI: 401 Unauthorized
        else Sesión válida
            Auth->>Ctrl: obtenerEstadisticasCreador(mcpNodeId, userId)
            Ctrl->>VoteSvc: getCreatorStats(mcpNodeId, userId)
            VoteSvc->>ToolRepo: findNodeCreator(mcpNodeId)
            ToolRepo->>NodeEnt: findNodeCreator(mcpNodeId)
            NodeEnt->>DB: queryMcpNodeCreator(mcpNodeId)
            DB-->>NodeEnt: nodeMeta { id, creator_id }
            NodeEnt->>NodeEnt: new(nodeMeta)
            NodeEnt-->>ToolRepo: nodeMeta
            ToolRepo-->>VoteSvc: nodeMeta
            alt nodeMeta.creator_id !== userId
                VoteSvc-->>Ctrl: Error 403 Forbidden
                Ctrl-->>UI: 403 { error: "Sin permisos de creador" }
            else Creador verificado
                VoteSvc->>VoteSvc: getAggregates([mcpNodeId])
                VoteSvc->>VoteRepo: getTrend30d(mcpNodeId)
                VoteRepo->>VoteEnt: getTrend30d(mcpNodeId)
                VoteEnt->>DB: rpcGetMcpVoteTrend30d(mcpNodeId)
                DB-->>VoteEnt: trend30d { likes, dislikes, total_votes }
                VoteEnt-->>VoteRepo: trend30d
                VoteRepo-->>VoteSvc: trend30d
                VoteSvc-->>Ctrl: statsDto { likes, dislikes, total_uses, non_operational, wilson_lower, trend_30d }
                Ctrl-->>UI: 200 OK { data: statsDto }
                UI-->>Actor: renderizarEstadisticasCreador(statsDto)
            end
        end
    end

    %% Flujo 2b: Votos Propios (GET /api/mcp/votes/me) y Votos por RAG (GET /api/rags/:id/mcp-votes)
    rect rgb(252, 245, 255)
        Note over Actor,DB: Flujo 2b: Votos Propios (GET /api/mcp/votes/me) y Votos por RAG (GET /api/rags/:id/mcp-votes)
        alt Consulta de votos propios (GET /api/mcp/votes/me)
            UI->>Auth: GET /api/mcp/votes/me + Bearer JWT
            Auth->>Auth: requireAuth(req)
            alt Token JWT ausente o inválido
                Auth-->>UI: 401 Unauthorized
            else Sesión válida
                Auth->>Ctrl: obtenerMisVotos(userId)
                Ctrl->>VoteSvc: getMyVotes(userId)
                VoteSvc->>VoteRepo: listByUser(userId)
                VoteRepo->>VoteEnt: listByUser(userId)
                VoteEnt->>DB: queryMcpVotesByUser(userId)
                DB-->>VoteEnt: votes[]
                VoteEnt-->>VoteRepo: votes[]
                VoteRepo-->>VoteSvc: votes[]
                VoteSvc-->>Ctrl: votes[]
                Ctrl-->>UI: 200 OK { data: votes[] }
            end
        else Consulta de votos MCP adjuntos a un RAG (GET /api/rags/:id/mcp-votes)
            UI->>Auth: GET /api/rags/:id/mcp-votes + Bearer JWT
            Auth->>Auth: requireAuth(req)
            alt Token JWT ausente o inválido
                Auth-->>UI: 401 Unauthorized
            else Sesión válida
                Auth->>Own: verifyOwnership(userId, ragId)
                alt Usuario no es propietario del RAG
                    Own-->>UI: 403 Forbidden
                else Propietario verificado
                    Own->>Ctrl: obtenerVotosPorRag(ragId, userId)
                    Ctrl->>ToolRepo: findMcpNodeIdsByRagId(ragId)
                    ToolRepo->>DB: queryRagMcpNodeIds(ragId)
                    DB-->>ToolRepo: mcpNodeIds[]
                    ToolRepo-->>Ctrl: mcpNodeIds[]
                    Ctrl->>VoteSvc: getAggregates(mcpNodeIds)
                    VoteSvc-->>Ctrl: aggregates[]
                    Ctrl-->>UI: 200 OK { data: aggregates[] }
                end
            end
        end
    end

    %% Flujo 3: Recálculo Asíncrono Batch (Observer + JobQueue Idempotente + Strategy + Upsert Batch)
    rect rgb(245, 255, 245)
        Note over Obs,DB: Flujo 3: Recálculo Batch Sin N+1 (Observer + Strategy + Upsert Lote)
        Obs->>Obs: onUsageWindowClosed(ragId, mcpNodeIds, windowKey)
        loop Para cada mcpNodeId único
            Obs->>QueueSvc: enqueue("mcp-vote-recalc", { mcpNodeId, windowKey }, "mcp-vote:" + mcpNodeId + ":" + windowKey)
            QueueSvc->>QueueDB: insertJob(type, payload, idempotencyKey)
            QueueDB-->>QueueSvc: jobId: UUID (o skipped si duplicado)
        end
        Note over Obs,QueueDB: JobQueueService emplea AdaptivePollScheduler (backoff 1s -> 15s en reposo, reconciliación de locks cada 60s) + wake() en enqueue() para procesar mcp-vote-recalc sin polling agresivo en reposo

        QueueSvc->>QueueDB: claimNextJob(instanceId)
        QueueDB-->>QueueSvc: job { id, type: "mcp-vote-recalc", payload: { mcpNodeId, windowKey } }
        QueueSvc->>QueueSvc: dispatchJob(job)
        QueueSvc->>Ctrl: recalcularVotosNodo(mcpNodeId, config)
        Ctrl->>VoteSvc: recalculateForNode(mcpNodeId)
        VoteSvc->>VoteRepo: getUsageByUserWindow(mcpNodeId, 30)
        VoteRepo->>LogEnt: getUsageByUserWindow(mcpNodeId, 30)
        LogEnt->>DB: rpcGetUsageByUserWindow(mcpNodeId, 30)
        DB-->>LogEnt: usageByUser[] { user_id, total, success, fail, empty }
        LogEnt-->>VoteRepo: usageByUser[]
        VoteRepo-->>VoteSvc: usageByUser[]
        VoteSvc->>VoteRepo: listByNodeAndUsers(mcpNodeId, userIds)
        VoteRepo->>VoteEnt: listByNodeAndUsers(mcpNodeId, userIds)
        VoteEnt->>DB: queryMcpVotesByNodeAndUsers(mcpNodeId, userIds)
        DB-->>VoteEnt: existingVotes[]
        VoteEnt-->>VoteRepo: existingVotes[]
        VoteRepo-->>VoteSvc: existingVotes[]

        loop Para cada [userId, usageStats] en memoria
            VoteSvc->>Strategy: evaluateVerdict(usageStats, config)
            Strategy-->>VoteSvc: currentVerdict ("like" | "dislike" | null)
            opt currentVerdict != null
                VoteSvc->>Strategy: shouldFlip(currentVerdict, existingVote, windowKey, hysteresis)
                Strategy-->>VoteSvc: flipDecision: Boolean
            end
        end

        VoteSvc->>VoteRepo: upsertVotesBatch(votesToPersist[])
        VoteRepo->>VoteEnt: upsertVotesBatch(votesToPersist[])
        VoteEnt->>VoteEnt: new(votesToPersist[])
        VoteEnt->>DB: rpcUpsertMcpVotesBatch(votesToPersist[])
        DB-->>VoteEnt: persistedCount: Integer
        VoteEnt-->>VoteRepo: persistedCount
        VoteRepo-->>VoteSvc: persistedCount
        VoteSvc-->>Ctrl: recalcResult { voted, skipped }
        Ctrl-->>QueueSvc: recalcResult { voted, skipped }
    end
    %% [OPT-FASES-TAIL] Fase 0/1 — Polling adaptativo del JobQueueService y apagado limpio
    rect rgb(250, 245, 255)
        Note over QueueSvc,QueueDB: Fase 0 — JobQueueService con AdaptivePollScheduler (MIN_POLL_INTERVAL_MS = 1000 -> MAX_POLL_INTERVAL_MS = 15000) + wake()
        QueueSvc->>QueueSvc: enqueue() -> scheduler.wake() (reprograma a 0 ms, no-op si !started o paused)
        QueueSvc->>QueueDB: claimNextJob(instanceId)
        QueueDB-->>QueueSvc: job { type: "mcp-vote-recalc" } (hadWork = true)
        QueueSvc->>QueueSvc: _schedule(0) — drena la rafaga hasta vaciar la cola
        loop En reposo (claimNextJob devuelve null, hadWork = false)
            QueueSvc->>QueueDB: claimNextJob(instanceId) -> null
            QueueSvc->>QueueSvc: _currentIntervalMs = min(_currentIntervalMs * 2, 15000)
        end
        Note over QueueSvc,QueueDB: La reconciliacion de locks expirados corre en su propio timer .unref() con LOCK_RECONCILE_INTERVAL_MS = 60000, separada del ciclo de polling
        Note over QueueSvc,DB: Fase 1 — SIGTERM/SIGINT en index.js: JobQueueService.stop() cancela el timer del AdaptivePollScheduler (sin open handles) + Neo4jHelper.closeAllDrivers() + LLMHelper.releaseEdgePipelines() + redisCache.disconnect()
    end
```

### 5.1 Niveles de Seguridad Transaccional (ACID y Cerramiento)

| Transacción / Operación | Cerramiento (*Locking*) | Aislamiento (ANSI SQL) | Consistencia | Durabilidad | Atomicidad |
| :--- | :--- | :--- | :--- | :--- | :--- |
| **Persistencia batch de votos implícitos (`mcp_votes`)** | Nivel de **fila** (`UNIQUE (user_id, mcp_node_id)` con `ON CONFLICT DO UPDATE` en `mcp_votes`) | **Read Committed** (default PostgreSQL) | **Fuerte (Strong)** al ejecutar el batch; **Eventual (Eventual)** respecto a `mcp_usage_log` | **Síncrona / Estricta (Strict)** | RPC `upsert_mcp_votes_batch` (ejecutada bajo `service_role`, invariante T8): inserta o actualiza todos los veredictos con histéresis del nodo en una única transacción sin N+1. |
| **Encolado y reclamo del job `mcp-vote-recalc`** | Nivel de **fila** (`UNIQUE` por `idempotencyKey = "mcp-vote:" + mcpNodeId + ":" + windowKey` + `FOR UPDATE SKIP LOCKED` en `job_queue`) | **Read Committed** (default PostgreSQL) | **Eventual (Eventual)** (recálculo diferido por cierre de ventana / cron nocturno) | **Síncrona / Estricta (Strict)** | `JobQueueService.enqueue` descarta duplicados por `idempotencyKey` y `claimNextJob` garantiza reclamo exclusivo por instancia worker. |
| **Consultas agregadas push-down SQL (marketplace y creador)** | **Sin bloqueo BD** (lectura MVCC de solo lectura en PostgreSQL) | **Read Committed** (default PostgreSQL) | **Eventual (Eventual)** (proyecciones derivadas de `mcp_votes` y `mcp_usage_log`) | **Síncrona / Estricta (Strict)** | RPCs `get_mcp_vote_aggregates`, `get_mcp_vote_aggregates_batch`, `get_mcp_usage_summary_batch` y `get_mcp_vote_trend_30d` con `SET search_path = public, pg_temp`: agregan en SQL sin truncamiento de 1,000 filas (`EXECUTE` revocado a `PUBLIC, anon, authenticated` en `get_mcp_vote_aggregates*` por `20261230120000_phase1_security_rpc_hardening.sql`, exclusivas de `service_role`, `D03`). |
| **Pre-limitador de borde (`ipPreLimiter`)** | **Sin bloqueo BD** (mapa LRU en memoria local, máx. `10000` entradas) | N/A (memoria local) | **Eventual (Eventual)** | **En Memoria (No Durability)** | Verificación síncrona en RAM (`300 req/min` por IP, `0` comandos Upstash) antes de `AuthMiddleware.requireAuth`. |

---

> [!NOTE]
> **Postcondición y Trazabilidad de Estereotipos**:
> - **`<<boundary>>`**: `McpVotesUI`, `Database` y `JobQueueBoundary`.
> - **`<<interface>>`**: `IVoteScoringStrategy` y `IMcpUsageObserver`.
> - **`<<control>>`**: `control_VotarNodoMCP` (Facade y fabricación pura), `AuthMiddleware`, `OwnershipMiddleware`, `JobQueueService`, `McpUsageVoteRecalcObserver`, `ImplicitUsageScoringStrategy`, `HybridExplicitScoringStrategy`, `McpVoteService`, `McpVoteRepository` y `McpToolRepository`.
> - **`<<entity>>`**: `User`, `RagNode`, `McpNode`, `McpVote` y `McpUsageLog`.

---

## 6. Persistencia, Infraestructura y Recursos

### Objetos de Base de Datos (Supabase PostgreSQL)
Esquemas de referencia: [DER_05_Servidores_MCP_Comunidad_Scripts_Discusiones](../D_entidad_Relacion/DER_05_Servidores_MCP_Comunidad_Scripts_Discusiones.md), [DER_04_Aprendizaje_Continuo_Utility_Ledger](../D_entidad_Relacion/DER_04_Aprendizaje_Continuo_Utility_Ledger.md) y [D_Entidad_Relacion](../D_entidad_Relacion/D_Entidad_Relacion.md).

| Tipo | Objeto | Rol en CU15 |
| :--- | :--- | :--- |
| **Tabla** | `mcp_nodes` | Catálogo de nodos MCP (`creator_id`, `visibility`, `is_verified`, `is_active`, `total_calls`). |
| **Tabla** | `mcp_votes` | Almacena el veredicto implícito (`like` / `dislike`), `confidence` y `windows` por `(user_id, mcp_node_id)`; escritura restringida a `service_role` (T8). |
| **Tabla** | `mcp_usage_log` | Fuente de verdad operativa (`status`, `duration_ms`, `created_at`) para derivar votos y bandera `non_operational`. |
| **Tabla** | `rag_nodes` | Validación de propiedad (`verifyOwnership`) en `/api/rags/:id/mcp-votes`. |
| **Tabla** | `job_queue` | Cola persistente deduplicada por `idempotencyKey` para trabajos `mcp-vote-recalc`. |
| **RPCs** | `get_mcp_vote_aggregates`, `get_mcp_vote_aggregates_batch`, `get_mcp_usage_summary_batch`, `get_mcp_vote_trend_30d`, `get_usage_by_user_window`, `upsert_mcp_votes_batch` | Agregación SQL push-down sin truncamiento de 1,000 filas y upsert batch sin N+1 (`SET search_path = public, pg_temp`). En Fase 1 (`D03`), `20261230120000_phase1_security_rpc_hardening.sql` revoca `EXECUTE` a `PUBLIC, anon, authenticated` sobre `get_mcp_vote_aggregates` y `get_mcp_vote_aggregates_batch` (exclusivas de `service_role` vía backend Express). |

### Infraestructura y Recursos

| Nodo (`Recursos_hardware/`) | Función en CU15 | Parámetro / Restricción Clave |
| :--- | :--- | :--- |
| **[01_Cliente_Navegador_Edge](../Recursos_hardware/01_Cliente_Navegador_Edge.md)** | Renderiza `McpVotesUI` (reputación en marketplace y panel de métricas del creador). | Sin exposición de `user_id` de votantes (privacidad T7). |
| **[02_Vercel_Edge_CDN](../Recursos_hardware/02_Vercel_Edge_CDN.md)** | Sirve el frontend Next.js y enruta peticiones `/api/mcp/*`. | Distribución Edge sin estado. |
| **[03_Render_Backend_API_Workers](../Recursos_hardware/03_Render_Backend_API_Workers.md)** | Ejecuta Express API (`control_VotarNodoMCP`, `McpVoteService`), `ipPreLimiter()` local y `JobQueueService`. | `AdaptivePollScheduler` (`1 s → 15 s` + `wake()`), reconciliación de locks cada `60 s`. |
| **[06_Supabase_Cloud](../Recursos_hardware/06_Supabase_Cloud.md)** | Persistencia relacional, RLS (invariante T8) y RPCs SQL agregadas con `SECURITY DEFINER` + `SET search_path`. | Push-down SQL evita límite de `1,000` filas de PostgREST. |
