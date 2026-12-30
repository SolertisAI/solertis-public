relacionado con
- [D_CU](../D_CU.md)
- [CU_Actor_03_Contribuidor_Evaluador](CU_Actor_03_Contribuidor_Evaluador.md)
- [D_Clases_general](../D_Clases_general.md)
- [DER_05_Servidores_MCP_Comunidad_Scripts_Discusiones](../D_entidad_Relacion/DER_05_Servidores_MCP_Comunidad_Scripts_Discusiones.md)
- [DER_02_Nodos_RAG_Config_Fuentes_Ingesta](../D_entidad_Relacion/DER_02_Nodos_RAG_Config_Fuentes_Ingesta.md)
- [DER_01_Identidad_Billetera_PayPal](../D_entidad_Relacion/DER_01_Identidad_Billetera_PayPal.md)
- [D_Entidad_Relacion](../D_entidad_Relacion/D_Entidad_Relacion.md)
- [CU01_Crear_Configurar_Nodo_RAG](CU01_Crear_Configurar_Nodo_RAG.md)
- [Deudas_Tecnicas](../Deudas_Tecnicas.md)

# Arquitectura y Diseño CU13: Fork, Estrella, Discusiones, Scripts & Notebooks (Comunidad RAG)

En este documento se presenta la arquitectura vigente implementada para el **Caso de Uso 13**, aplicando el patrón GRASP de **Fabricación Pura**, la arquitectura **BCE (Boundary-Control-Entity)**, los **Patrones de Diseño GoF (Gamma et al.)** y el modelo de autorización desacoplado de [D_CU](../D_CU.md) (autenticación pura JWT `requireAuth` + propiedad `verifyOwnership` + control de visibilidad del nodo RAG):
- **`<<boundary>>`**: Interfaz de comunidad (`CommunityViewUI`), persistencia relacional (`Database`) y almacenamiento de objetos (`SupabaseStorageBoundary`).
- **`<<control>>`**: Controlador de caso de uso de fabricación pura (`control_GestionarComunidadRAG`) que actúa como **Facade**, proxy de control de visibilidad anti-IDOR (`RagVisibilityAccessProxy`), middlewares transversales (`AuthMiddleware`, `OwnershipMiddleware`), comandos atómicos de reacción (`ToggleStarCommand`, `ToggleForkLikeCommand`, `ToggleScriptVoteCommand`, `ToggleDiscussionVoteCommand`) y estrategias de contenido para artefactos (`ScriptArtifactStrategy`, `NotebookArtifactStrategy`).
- **`<<interface>>`**: Interfaces de comando de reacción (`IToggleReactionCommand`) y estrategia de artefactos (`IArtifactContentStrategy`).
- **`<<entity>>`**: Entidades del dominio (`User`, `RagNode`, `RagStar`, `ForkLike`, `Discussion`, `DiscussionReply`, `RagScript`, `ScriptVote`).

---

## 1. Ficha Funcional

| Campo | Especificación |
| :--- | :--- |
| **Identificador** | `CU13` |
| **Nombre** | Comunidad RAG: Fork, Estrella, Discusiones, Scripts y Notebooks |
| **Objetivo** | Permitir a los usuarios autenticados y visitantes autorizados interactuar con la comunidad de un nodo RAG (dar estrella, dar like a forks, abrir/responder/votar discusiones, publicar/votar scripts y subir/descargar notebooks `.ipynb`) garantizando control de visibilidad anti-IDOR, atomicidad de contadores y descarga segura. |
| **Actores Iniciadores** | - **Usuario Autenticado** (`JWT` válido vía `AuthMiddleware.requireAuth` / `authorize()`) para mutaciones (estrellas, likes, votos, discusiones, respuestas, subida/borrado de artefactos) y para apertura/descarga de notebooks `.ipynb` (`/download` y `/file`).<br>- **Visitante / Modo Invitado** (estrictamente solo lectura sobre nodos `public`, protegido con `publicReadRateLimiter`, sin mutaciones ni descargas de archivos). |
| **Actores Secundarios** | - **Creador del Nodo RAG / Uploader** (propietario habilitado por `OwnershipMiddleware.verifyOwnership` para eliminar scripts o notebooks).<br>- **Supabase PostgreSQL** (RPCs atómicas y persistencia relacional) y **Supabase Storage** (almacenamiento y URLs firmadas para `.ipynb`). |
| **Precondiciones** | 1. El nodo `rag_nodes` destino debe existir.<br>2. Para nodos con `visibility = 'private'`, el solicitante debe estar autenticado y ser el `creator_id` del nodo (`RagVisibilityAccessProxy` devuelve `403 Forbidden`).<br>3. Para cualquier mutación, consulta de estado personal (`/star`, `/like`, `/scripts/votes`) o descarga/lectura de archivo `.ipynb` (`GET /download` y `GET /file`), el usuario debe presentar un Bearer JWT válido (`401 Unauthorized` en modo invitado).<br>4. Para eliminar un script o notebook, el usuario debe ser el autor del artefacto o el creador del nodo RAG. |

### Flujo Principal
1. **Validación de identidad, rate-limiting y visibilidad**: `publicReadRateLimiter` protege las lecturas públicas (incluyendo `GET /api/discussions/:discussionId`), `AuthMiddleware` exige sesión en mutaciones y descargas `.ipynb`, y `RagVisibilityAccessProxy` verifica que el `ragId` (directo o resuelto desde `discussionId`) sea `public` o pertenezca al solicitante (bloqueando nodos privados con `403 Forbidden`).
2. **Reacciones atómicas (Star / Fork Like / Script Vote / Discussion Vote)**: `control_GestionarComunidadRAG` despacha el comando `IToggleReactionCommand` correspondiente (`ToggleStarCommand`, `ToggleForkLikeCommand`, `ToggleScriptVoteCommand`, `ToggleDiscussionVoteCommand`), que invoca una RPC SQL transaccional y devuelve `{ active, count }`.
3. **Discusiones y respuestas**: Para listar discusiones o respuestas se aplica paginación *keyset* `(created_at, id)` con `limit` acotado; al responder, `atomic_add_discussion_reply` inserta en `discussion_comments` e incrementa `discussions.replies_count` atómicamente.
4. **Scripts y Notebooks (`.ipynb`)**: `IArtifactContentStrategy` (`ScriptArtifactStrategy` o `NotebookArtifactStrategy`) proyecta listados ligeros sin la columna `content`. En la UI, `CodeTab` protege la apertura de `NotebookDetailView` con `requireAuth("guest.reason.download")` (y `useNotebookFile` habilita la query solo con sesión activa); tanto `GET /api/rags/:id/notebooks/:nid/download` como `GET /api/rags/:id/notebooks/:nid/file` exigen `authorize()` (`401` en modo anónimo). `NotebookArtifactStrategy` sanitiza el nombre contra inyección CRLF y genera una URL firmada en `SupabaseStorageBoundary`; si aplica la URL fallback `/api/rags/:id/notebooks/:nid/file`, `NotebookDetailView` descarga mediante `fetch` autenticado → `Blob` → `URL.createObjectURL`.
5. **Eliminación de artefactos**: `OwnershipMiddleware.verifyOwnership` valida que el usuario sea uploader o dueño del RAG y ejecuta el borrado en cascada (incluyendo `script_votes` y objeto en Storage).

### Flujos Alternativos y Errores

| Código HTTP | Condición | Comportamiento |
| :--- | :--- | :--- |
| **`400 Bad Request`** | Payload inválido, `artifactType` desconocido o archivo `.ipynb` malformado. | `control_GestionarComunidadRAG` / estrategia rechaza la operación sin persistir cambios. |
| **`401 Unauthorized`** | Token JWT ausente, inválido o expirado en rutas protegidas (`authorize()`), incluyendo `GET /api/rags/:id/notebooks/:nid/download` y `GET /api/rags/:id/notebooks/:nid/file` en Modo Invitado. | `AuthMiddleware` interrumpe la petición antes de alcanzar el controlador; en UI, `CodeTab` muestra `GuestAuthModal` vía `requireAuth("guest.reason.download")`. |
| **`403 Forbidden`** | El nodo RAG tiene `visibility = 'private'` y el solicitante no es `creator_id`; o intento de borrar un script/notebook sin ser uploader ni propietario del RAG. | `RagVisibilityAccessProxy` u `OwnershipMiddleware` bloquea el acceso (control anti-IDOR). |
| **`404 Not Found`** | `ragId`, `discussionId`, `scriptId` o `notebookId` inexistente. | El proxy o la entidad devuelve `404` controlado (evitando `TypeError` por nulos). |
| **`413 Payload Too Large`** | Payload JSON supera `5 MB` en `POST /api/rags/:id/notebooks` o supera `1 MB` en el resto de rutas comunitarias (`D11`). | Express corta el cuerpo antes del controlador (tiering `express.json`). |
| **`429 Too Many Requests`** | Exceso de peticiones en rutas públicas (`publicReadRateLimiter`). | El middleware limitador rechaza temporalmente la petición. |

### Postcondiciones y Reglas de Negocio
- **Modo Invitado estrictamente solo lectura**: Los visitantes solo pueden consultar metadatos y listados públicos (con `publicReadRateLimiter`, incluido `GET /api/discussions/:discussionId`); toda mutación, interacción o descarga de archivos `.ipynb` (`/download` y `/file`) exige sesión autenticada (`401 Unauthorized`).
- **Protección UI y descarga autenticada de `.ipynb`**: `CodeTab` bloquea la apertura de `NotebookDetailView` en modo invitado con `requireAuth("guest.reason.download")` y `NotebookDetailView` resuelve descargas por la ruta fallback `/api/rags/:id/notebooks/:nid/file` vía `fetch` autenticado → `Blob` (en lugar de `<a href>` sin cabecera `Authorization`).
- **Control anti-IDOR (`403 Forbidden`)**: Ninguna lectura o mutación comunitaria expone contenido de nodos `private` a terceros.
- **Atomicidad de contadores**: Todos los *toggles* y respuestas en discusiones mutan estado y contador en una única transacción SQL (`RPC`), evitando *lost updates* y duplicados.
- **Descarga segura anti-CRLF**: `NotebookArtifactStrategy.sanitizeFilename()` elimina comillas, `;` y `\r\n` antes de construir `Content-Disposition` o firmar URLs en Storage.
- **Listados ligeros y paginados**: Las consultas de scripts/notebooks omiten `content` y aplican paginación por cursor para evitar el truncamiento de 1,000 filas de PostgREST.
- **Endurecimiento de RPCs y waitlist (Fase 1, `D03`)**: La migración `20261230120000_phase1_security_rpc_hardening.sql` revoca `EXECUTE` a `PUBLIC, anon, authenticated` sobre `increment_script_votes`, `decrement_script_votes` y `get_fork_counts` (exclusivas de `service_role`, `SET search_path = public, pg_temp`), y revoca `SELECT` sobre `community_rag_waitlist` a `PUBLIC, anon`. Todas las lecturas y mutaciones pasan por el backend Express con `service_role`.
- **Tiering de payloads JSON en Notebooks (Fase 2, `D11`, 2026-12-30)**: `POST /api/rags/:id/notebooks` monta explícitamente `express.json({ limit: "5mb" })` en `backend/index.js` antes del límite global endurecido `express.json({ limit: "1mb" })`, permitiendo subir notebooks `.ipynb` JSON de hasta `5 MB` mientras el resto de rutas comunitarias aplican el techo de `1 MB` (`413 Payload Too Large`).

---

## 2. Contrato de Interfaz (API / Trigger)

| Endpoint | Auth / Proxy / Rate Limit | Entrada Clave | Respuestas HTTP Esperadas |
| :--- | :--- | :--- | :--- |
| `GET /api/rags/:id/forks` | `publicReadRateLimiter` + `RagVisibilityAccessProxy` | `params.id`, `query: { cursor, limit }` | `200 OK { items[], nextCursor }`, `403`, `404`, `429` |
| `GET /api/rags/:id/star` · `POST /api/rags/:id/star` | `authorize()` + `RagVisibilityAccessProxy` | `params.id` | `200 OK { active, count }`, `401`, `403`, `404` |
| `GET /api/rags/:id/forks/:forkId/like` · `POST /api/rags/:id/forks/:forkId/like` | `authorize()` + `RagVisibilityAccessProxy` | `params.id`, `params.forkId` | `200 OK { active, count }`, `401`, `403`, `404` |
| `GET /api/rags/:id/discussions` · `POST /api/rags/:id/discussions` | `publicReadRateLimiter` (GET) / `authorize()` (POST) + Proxy | `params.id`, `body: { title, description, tags }` | `200/201 { items[], nextCursor }` o `{ discussion }`, `401`, `403`, `429` |
| `GET /api/discussions/:discussionId` | `publicReadRateLimiter` + `RagVisibilityAccessProxy` | `params.discussionId`, `query: { cursor, limit }` | `200 OK { discussion, replies[], nextCursor }`, `403`, `404`, `429` |
| `POST /api/discussions/:discussionId/comments` | `authorize()` + `RagVisibilityAccessProxy` | `params.discussionId`, `body: { content }` | `201 Created { reply, replies_count }`, `401`, `403`, `404` |
| `POST /api/discussions/:discussionId/vote` | `authorize()` + `RagVisibilityAccessProxy` | `params.discussionId` | `200 OK { active, count }`, `401`, `403`, `404` |
| `GET /api/rags/:id/scripts` · `POST /api/rags/:id/scripts` | `publicReadRateLimiter` (GET) / `authorize()` (POST) + Proxy | `params.id`, `query: { cursor, limit }`, `body: { title, content }` | `200/201 { items[], nextCursor }` o `{ script }`, `401`, `403`, `429` |
| `GET /api/rags/:id/scripts/votes` | `authorize()` + `RagVisibilityAccessProxy` | `params.id` (filtrado por `rag_id`) | `200 OK { votedScriptIds[] }`, `401`, `403` |
| `POST /api/rags/:id/scripts/:scriptId/vote` | `authorize()` + `RagVisibilityAccessProxy` | `params.id`, `params.scriptId` | `200 OK { active, count }`, `401`, `403`, `404` |
| `DELETE /api/rags/:id/scripts/:scriptId` | `authorize()` + `OwnershipMiddleware` | `params.id`, `params.scriptId` | `200 OK { deleted: true }`, `401`, `403`, `404` |
| `GET /api/rags/:id/notebooks` · `POST /api/rags/:id/notebooks` | `publicReadRateLimiter` (GET) / `express.json({ limit: "5mb" })` (`D11`) + `authorize()` (POST) + Proxy | `params.id`, `body/file: .ipynb` (JSON hasta `5 MB`) | `200/201 { items[], nextCursor }` o `{ notebook }`, `400`, `401`, `403`, `413` (`> 5 MB`), `429` |
| `GET /api/rags/:id/notebooks/:nid/download` | `authorize()` + `RagVisibilityAccessProxy` *(401 en modo anónimo)* | `params.id`, `params.nid` | `200 OK { url, filename, contentDisposition }`, `401`, `403`, `404` |
| `GET /api/rags/:id/notebooks/:nid/file` | `authorize()` + `RagVisibilityAccessProxy` *(401 en modo anónimo; `fetch` → `Blob` en UI)* | `params.id`, `params.nid` | `200 OK` (stream `.ipynb` sanitizado anti-CRLF), `401`, `403`, `404` |
| `DELETE /api/rags/:id/notebooks/:nid` | `authorize()` + `OwnershipMiddleware` | `params.id`, `params.nid` | `200 OK { deleted: true }`, `401`, `403`, `404` |

---

## 3. Arquitectura y Patrones GoF

### 3.1 Estado Implementado y Controles de Seguridad Vigentes

La arquitectura vigente en `prototipo/backend/` (`routes/rag.routes.js`, `routes/discussion.routes.js`, `control_GestionarComunidadRAG`, `RagVisibilityAccessProxy`, comandos `IToggleReactionCommand` y estrategias `IArtifactContentStrategy`) garantiza los siguientes controles:

| Dimensión | Implementación Vigente |
| :--- | :--- |
| **Modo Invitado (solo lectura estricta)** | Todas las lecturas públicas (incl. `GET /api/discussions/:discussionId`) están protegidas con `publicReadRateLimiter`. Tanto `GET /api/rags/:id/notebooks/:nid/download` como `GET /api/rags/:id/notebooks/:nid/file` exigen `authorize()` (`401 Unauthorized` en modo anónimo). En frontend, `CodeTab` aplica `requireAuth("guest.reason.download")` antes de abrir `NotebookDetailView`, `useNotebookFile` solo consulta con sesión activa y `NotebookDetailView` descarga la ruta fallback `/file` vía `fetch` autenticado → `Blob`. |
| **Control de Visibilidad (Anti-IDOR)** | **`RagVisibilityAccessProxy`** valida `visibility === 'public' \|\| creator_id === userId` en toda lectura e interacción comunitaria, devolviendo `403 Forbidden` ante accesos no autorizados sobre nodos privados. **`OwnershipMiddleware.verifyOwnership`** controla el borrado de artefactos (uploader o creador del RAG). |
| **Orquestación de Comunidad** | Fachada única **`control_GestionarComunidadRAG`** de fabricación pura que coordina visibilidad, comandos de reacción, discusiones y estrategias de artefactos sobre `Database` y `SupabaseStorageBoundary` (sin fachadas legacy redundantes). |
| **Reacciones Atómicas (Stars, Fork Likes, Votos)** | Familia de comandos **`IToggleReactionCommand`** respaldados por **RPCs SQL atómicas** (`atomic_toggle_rag_star`, `atomic_toggle_fork_like`, `atomic_toggle_script_vote`, `atomic_toggle_discussion_vote`) en una sola transacción; `getScriptVotesByRagAndUser(ragId, userId)` filtrado por `rag_id`. |
| **Endurecimiento SQL / RPC (`D03`)** | Migración `20261230120000_phase1_security_rpc_hardening.sql`: revoca `EXECUTE` a `PUBLIC, anon, authenticated` sobre `increment_script_votes`, `decrement_script_votes` y `get_fork_counts` (exclusivas de `service_role`, `search_path = public, pg_temp`), y revoca `SELECT` sobre `community_rag_waitlist` a `PUBLIC, anon`. Toda lectura/mutación pasa por Express con `service_role`. |
| **Scripts y Notebooks (`.ipynb`)** | Familia **`IArtifactContentStrategy`** (`ScriptArtifactStrategy` vs `NotebookArtifactStrategy`) apoyada en columna discriminadora `artifact_type` + metadatos pre-extraídos (`kernel_name`, `cell_count`, `file_size`, `storage_path`). Listados ligeros sin `content` y descarga segura con sanitización estricta anti-CRLF (`sanitizeFilename`) y URL firmada en `SupabaseStorageBoundary`. |
| **Discusiones y Paginación** | **Keyset pagination** `(created_at, id)` con `limit` acotado (default 25, máx. 100) en discusiones, respuestas, scripts, notebooks y forks; `atomic_add_discussion_reply` inserta comentario e incrementa `replies_count` atómicamente. |

---

### 3.2 Patrones de Diseño GoF (Gamma) Aplicados

Para mantener el desacoplamiento entre seguridad de visibilidad, lógica polimórfica de artefactos y atomicidad de reacciones comunitarias, se aplican cuatro patrones GoF:

| Patrón GoF | Categoría | Responsabilidad arquitectónica que resuelve | Aplicación en la arquitectura actual |
| :--- | :--- | :--- | :--- |
| **Proxy** *(Protection Proxy)* | Estructural | Centralizar el control de acceso sobre nodos RAG privados en todas las lecturas e interacciones comunitarias (`forks`, `discussions`, `scripts`, `notebooks`). | **`RagVisibilityAccessProxy`**: Intercepta toda operación de lectura (`assertCanRead`) o interacción comunitaria (`assertCanInteract`) resolviendo el `rag_id` (directo o vía `discussionId`) y bloqueando con `403 Forbidden` / `404` si el nodo es privado y el solicitante no es su propietario. |
| **Strategy** | Comportamiento | Encapsular las diferencias entre scripts de código y notebooks `.ipynb` (proyección sin `content`, extracción de metadatos y descarga autenticada segura anti-CRLF). | **`IArtifactContentStrategy`** con implementaciones concretas **`ScriptArtifactStrategy`** y **`NotebookArtifactStrategy`**. Cada estrategia encapsula la proyección ligera sin `content` en listados (`listLightweight`), validación/extracción de metadatos al subir (`validateAndPrepareUpload`) y descarga segura anti-CRLF (`prepareSafeDownload`, apoyándose en `SupabaseStorageBoundary` para notebooks). |
| **Command** | Comportamiento | Uniformar los *toggles* de reacción comunitaria (`star`, `fork_like`, `script_vote`, `discussion_vote`) eliminando *race conditions* en contadores. | **`IToggleReactionCommand`** con comandos concretos **`ToggleStarCommand`**, **`ToggleForkLikeCommand`**, **`ToggleScriptVoteCommand`** y **`ToggleDiscussionVoteCommand`**. Cada comando encapsula el contrato uniforme `execute(ragId, targetId, userId)` delegando en una RPC PostgreSQL atómica que retorna `{ active, count }`. |
| **Facade** | Estructural | Evitar la dispersión de rutas HTTP, queries Supabase, badges y reglas de ownership en controladores independientes. | **`control_GestionarComunidadRAG`**: Controlador de caso de uso de fabricación pura que actúa como fachada única para el cliente (`CommunityViewUI`), orquestando autenticación, proxy de visibilidad, comandos de reacción, estrategias de artefactos y persistencia. |

---

## 4. Diagrama de Clases

El diagrama integra la fachada `control_GestionarComunidadRAG`, el proxy de protección **`RagVisibilityAccessProxy`**, la jerarquía de comandos **`IToggleReactionCommand`** y las estrategias **`IArtifactContentStrategy`**, utilizando los nombres canónicos de middlewares (`AuthMiddleware`, `OwnershipMiddleware`), boundaries (`Database`, `SupabaseStorageBoundary`) y entidades del dominio.

```mermaid
classDiagram
    class CommunityViewUI {
        <<boundary>>
        +toggleReaccion(ragId, targetId, reactionType)
        +publicarRespuesta(discussionId, content)
        +solicitarListadoArtefactos(ragId, artifactType, cursor, limit)
        +solicitarDescargaNotebook(ragId, notebookId)
        +mostrarResultado(payload)
        +mostrarError(statusCode, message)
    }

    class Database {
        <<boundary>>
        +getRagVisibility(ragId)
        +getDiscussionRagId(discussionId)
        +rpcAtomicToggleStar(ragId, userId)
        +rpcAtomicToggleForkLike(ragId, forkId, userId)
        +rpcAtomicToggleScriptVote(ragId, scriptId, userId)
        +rpcAtomicToggleDiscussionVote(discussionId, userId)
        +rpcAtomicAddDiscussionReply(discussionId, userId, content)
        +listArtifactsWithoutContent(ragId, artifactType, cursor, limit)
        +getArtifactDownloadMeta(ragId, artifactId)
        +getScriptVotesByRagAndUser(ragId, userId)
        +deleteArtifactCascade(ragId, artifactId)
    }

    class SupabaseStorageBoundary {
        <<boundary>>
        +uploadNotebookObject(storagePath, buffer, contentType)
        +createSignedDownloadUrl(storagePath, safeFilename, ttlSeconds)
        +deleteNotebookObject(storagePath)
    }

    class AuthMiddleware {
        <<control>>
        +requireAuth(req)
        +optionalAuth(req)
    }

    class OwnershipMiddleware {
        <<control>>
        +verifyOwnership(userId, resourceId)
    }

    %% Patrón Protection Proxy anti-IDOR
    class RagVisibilityAccessProxy {
        <<control>>
        +assertCanRead(ragId, requesterUserId)
        +assertCanInteract(ragId, requesterUserId)
    }

    %% Patrón Facade en el Controlador de Caso de Uso (Fabricación Pura)
    class control_GestionarComunidadRAG {
        <<control>>
        -String ragId
        -String requesterUserId
        -String activeReactionType
        -String activeArtifactType
        -String nextCursor
        -Map~String,IToggleReactionCommand~ reactionCommands
        -Map~String,IArtifactContentStrategy~ artifactStrategies
        +ejecutarToggleReaccion(ragId, targetId, reactionType, userId)
        +listarDiscusionesPaginadas(ragId, requesterUserId, cursor, limit)
        +crearRespuestaDiscusion(discussionId, userId, content)
        +listarArtefactosPaginados(ragId, artifactType, requesterUserId, cursor, limit)
        +descargarNotebookSeguro(ragId, notebookId, requesterUserId)
        +eliminarArtefacto(ragId, artifactId, artifactType, userId)
        +obtenerEstadoVotosPorRag(ragId, userId)
    }

    %% Patrón Command para Reacciones Atómicas
    class IToggleReactionCommand {
        <<interface>>
        +execute(ragId, targetId, userId)
    }

    class ToggleStarCommand {
        <<control>>
        +execute(ragId, targetId, userId)
    }

    class ToggleForkLikeCommand {
        <<control>>
        +execute(ragId, targetId, userId)
    }

    class ToggleScriptVoteCommand {
        <<control>>
        +execute(ragId, targetId, userId)
    }

    class ToggleDiscussionVoteCommand {
        <<control>>
        +execute(ragId, targetId, userId)
    }

    %% Patrón Strategy para Scripts vs Notebooks
    class IArtifactContentStrategy {
        <<interface>>
        +listLightweight(ragId, cursor, limit)
        +validateAndPrepareUpload(payload)
        +prepareSafeDownload(ragId, artifactId)
    }

    class ScriptArtifactStrategy {
        <<control>>
        +listLightweight(ragId, cursor, limit)
        +validateAndPrepareUpload(payload)
        +prepareSafeDownload(ragId, artifactId)
    }

    class NotebookArtifactStrategy {
        <<control>>
        +listLightweight(ragId, cursor, limit)
        +validateAndPrepareUpload(payload)
        +prepareSafeDownload(ragId, artifactId)
        +sanitizeFilename(rawTitle)
    }

    %% Entidades del Dominio
    class User {
        <<entity>>
        +UUID id
        +String username
        +String avatar_url
        +String avatar_seed
        +String avatar_style
        +new(data)
    }

    class RagNode {
        <<entity>>
        +String id
        +UUID creator_id
        +String parent_rag_id
        +String title
        +String visibility
        +Integer stars
        +Integer forks
        +new(data)
        +getVisibility(ragId)
    }

    class RagStar {
        <<entity>>
        +UUID id
        +String rag_id
        +UUID user_id
        +DateTime created_at
        +new(data)
        +atomicToggle(ragId, userId)
        +getStatus(ragId, userId)
    }

    class ForkLike {
        <<entity>>
        +UUID id
        +String fork_id
        +UUID user_id
        +DateTime created_at
        +new(data)
        +atomicToggle(ragId, forkId, userId)
        +getStatus(forkId, userId)
    }

    class Discussion {
        <<entity>>
        +UUID id
        +String rag_id
        +UUID user_id
        +String title
        +String description
        +String status
        +String[] tags
        +Integer votes
        +Integer replies_count
        +DateTime created_at
        +new(data)
        +findRagIdById(discussionId)
        +findById(discussionId)
        +listPaginated(ragId, cursor, limit)
        +create(payload)
        +atomicToggleVote(discussionId, userId)
    }

    class DiscussionReply {
        <<entity>>
        +UUID id
        +UUID discussion_id
        +UUID user_id
        +String content
        +DateTime created_at
        +new(data)
        +listPaginated(discussionId, cursor, limit)
        +atomicAddReply(discussionId, userId, content)
    }

    class RagScript {
        <<entity>>
        +UUID id
        +String rag_id
        +UUID user_id
        +String artifact_type
        +String title
        +String content
        +String storage_path
        +BigInt file_size
        +String kernel_name
        +Integer cell_count
        +Integer votes
        +DateTime created_at
        +new(data)
        +listLightweight(ragId, artifactType, cursor, limit)
        +create(payload)
        +getDownloadMeta(ragId, artifactId)
        +findByIdAndRag(artifactId, ragId)
        +deleteCascade(ragId, artifactId)
    }

    class ScriptVote {
        <<entity>>
        +UUID id
        +UUID script_id
        +UUID user_id
        +DateTime created_at
        +new(data)
        +atomicToggle(ragId, scriptId, userId)
        +getStatusesByRagAndUser(ragId, userId)
    }

    %% Relaciones de entrada, seguridad y fachada
    CommunityViewUI ..> AuthMiddleware : envia_peticion_http
    AuthMiddleware ..> control_GestionarComunidadRAG : despacha_con_userId
    control_GestionarComunidadRAG ..> RagVisibilityAccessProxy : valida_visibilidad_rag
    control_GestionarComunidadRAG ..> OwnershipMiddleware : verifica_borrado
    control_GestionarComunidadRAG ..> User : opera_en_nombre_de
    OwnershipMiddleware ..> RagScript : verifica_propiedad

    %% Relaciones del patrón Command
    control_GestionarComunidadRAG o-- IToggleReactionCommand : despacha_reaccion
    IToggleReactionCommand <|.. ToggleStarCommand
    IToggleReactionCommand <|.. ToggleForkLikeCommand
    IToggleReactionCommand <|.. ToggleScriptVoteCommand
    IToggleReactionCommand <|.. ToggleDiscussionVoteCommand
    ToggleStarCommand ..> RagStar : gestiona
    ToggleForkLikeCommand ..> ForkLike : gestiona
    ToggleScriptVoteCommand ..> ScriptVote : gestiona
    ToggleDiscussionVoteCommand ..> Discussion : gestiona_voto

    %% Relaciones del patrón Strategy
    control_GestionarComunidadRAG o-- IArtifactContentStrategy : selecciona_estrategia
    IArtifactContentStrategy <|.. ScriptArtifactStrategy
    IArtifactContentStrategy <|.. NotebookArtifactStrategy
    ScriptArtifactStrategy ..> RagScript : proyecta_scripts
    ScriptArtifactStrategy ..> ScriptVote : consulta_votos_rag
    NotebookArtifactStrategy ..> RagScript : proyecta_metadatos
    NotebookArtifactStrategy ..> SupabaseStorageBoundary : firma_y_almacena_ipynb

    %% Relaciones hacia entidades y persistencia
    control_GestionarComunidadRAG ..> Discussion : administra
    control_GestionarComunidadRAG ..> DiscussionReply : registra
    control_GestionarComunidadRAG ..> RagStar : consulta_estado
    control_GestionarComunidadRAG ..> ForkLike : consulta_estado
    control_GestionarComunidadRAG ..> RagScript : administra_artefacto
    IArtifactContentStrategy ..> RagScript : proyecta_y_persiste
    RagVisibilityAccessProxy ..> RagNode : verifica_visibility

    User ..> Database : persiste_identidad
    RagNode ..> Database : consulta_visibilidad
    RagStar ..> Database : invoca_rpc_star
    ForkLike ..> Database : invoca_rpc_fork_like
    Discussion ..> Database : opera_discusiones_y_rpc_voto
    DiscussionReply ..> Database : invoca_rpc_add_reply
    RagScript ..> Database : proyecta_y_elimina_cascada
    ScriptVote ..> Database : invoca_rpc_script_vote_y_consulta

    %% Relaciones estructurales entre entidades
    User "1" -- "*" RagNode : crea
    RagNode "0..1" -- "*" RagNode : bifurca_en
    RagNode "1" -- "*" RagStar : recibe_estrellas
    User "1" -- "*" RagStar : otorga_estrella
    RagNode "1" -- "*" ForkLike : recibe_likes_fork
    User "1" -- "*" ForkLike : otorga_like_fork
    RagNode "1" -- "*" Discussion : aloja
    User "1" -- "*" Discussion : inicia
    Discussion "1" *-- "*" DiscussionReply : contiene
    User "1" -- "*" DiscussionReply : responde
    RagNode "1" -- "*" RagScript : publica
    User "1" -- "*" RagScript : sube
    RagScript "1" -- "*" ScriptVote : recibe_votos
    User "1" -- "*" ScriptVote : vota
```

> [!NOTE]
> **Mapeo físico de `DiscussionReply`**: La entidad canónica de dominio `DiscussionReply` corresponde a la tabla física `public.discussion_comments` existente en Supabase LIVE (`[DER_05_Servidores_MCP_Comunidad_Scripts_Discusiones](../D_entidad_Relacion/DER_05_Servidores_MCP_Comunidad_Scripts_Discusiones.md)`), manteniendo compatibilidad cero-ruptura con el esquema actual y con el contador `discussions.replies_count`.

---

## 5. Diagrama de Secuencia

El diagrama detalla los cinco flujos críticos de CU13 con datos explícitos de entrada y salida, incluyendo las ramas de error `401` / `403` / `404` / `429`:
1. **Toggle de reacción atómica** (`Command`: `ToggleStarCommand`, `ToggleForkLikeCommand`, `ToggleScriptVoteCommand` y `ToggleDiscussionVoteCommand` + `Protection Proxy` + RPC transaccional).
2. **Creación de respuesta en discusión** con validación de visibilidad del RAG padre y actualización atómica de `replies_count`.
3. **Lecturas públicas paginadas (artefactos sin `content` y `GET /api/rags/:id/forks`)** con `publicReadRateLimiter` (`429`), `Strategy` y keyset cursor.
4. **Descarga segura de notebook sin CRLF** (`requireAuth` con `401` en modo anónimo + `NotebookArtifactStrategy.sanitizeFilename` + URL firmada en `SupabaseStorageBoundary`).
5. **Eliminación de artefactos (`DELETE /api/rags/:id/scripts/:scriptId` y `DELETE /api/rags/:id/notebooks/:nid`)** protegida por `OwnershipMiddleware.verifyOwnership` con borrado en cascada y limpieza en Storage.

```mermaid
sequenceDiagram
    autonumber
    actor UI as "«boundary»<br/>CommunityViewUI"
    participant Auth as "«control»<br/>AuthMiddleware"
    participant Own as "«control»<br/>OwnershipMiddleware"
    participant Ctrl as "«control»<br/>control_GestionarComunidadRAG"
    participant Proxy as "«control»<br/>RagVisibilityAccessProxy"
    participant Cmd as "«interface»<br/>IToggleReactionCommand"
    participant Strat as "«interface»<br/>IArtifactContentStrategy"
    participant RagEnt as "«entity»<br/>RagNode"
    participant StarEnt as "«entity»<br/>RagStar"
    participant ForkEnt as "«entity»<br/>ForkLike"
    participant VoteEnt as "«entity»<br/>ScriptVote"
    participant DiscEnt as "«entity»<br/>Discussion"
    participant ReplyEnt as "«entity»<br/>DiscussionReply"
    participant ScriptEnt as "«entity»<br/>RagScript"
    participant DB as "«boundary»<br/>Database"
    participant Storage as "«boundary»<br/>SupabaseStorageBoundary"

    %% 1. Toggle de Reacción Atómica (Proxy + Command + Entidad + RPC SQL)
    rect rgb(240, 248, 255)
        Note over UI,DB: Flujo 1 — Toggle Reacción Atómica (Star / ForkLike / ScriptVote / DiscussionVote)
        UI->>Auth: toggleReaccion(ragId, targetId, reactionType)
        Auth->>Auth: requireAuth(req)
        alt Token JWT ausente o inválido
            Auth-->>UI: mostrarError(401, "Unauthorized")
        else Sesión válida
            Auth-->>Ctrl: ejecutarToggleReaccion(ragId, targetId, reactionType, userId)
            Ctrl->>Proxy: assertCanInteract(ragId, userId)
            Proxy->>RagEnt: getVisibility(ragId)
            RagEnt->>DB: getRagVisibility(ragId)
            DB-->>RagEnt: ragRow { id, visibility, creator_id } | null
            alt RAG inexistente (ragRow == null)
                Proxy-->>Ctrl: Error(404, "RAG not found")
                Ctrl-->>UI: mostrarError(404, "RAG not found")
            else Nodo privado y userId != creator_id
                RagEnt->>RagEnt: new(ragRow)
                RagEnt-->>Proxy: ragNode { id, visibility, creator_id }
                Proxy-->>Ctrl: Error(403, "Forbidden: private RAG")
                Ctrl-->>UI: mostrarError(403, "Forbidden: private RAG")
            else Acceso autorizado
                RagEnt->>RagEnt: new(ragRow)
                RagEnt-->>Proxy: ragNode { id, visibility, creator_id }
                Proxy-->>Ctrl: allowed = true
                Ctrl->>Cmd: execute(ragId, targetId, userId)
                alt reactionType == "star" (ToggleStarCommand)
                    Cmd->>StarEnt: atomicToggle(ragId, userId)
                    StarEnt->>DB: rpcAtomicToggleStar(ragId, userId)
                    DB-->>StarEnt: { active: starred, count: stars }
                    StarEnt->>StarEnt: new({ rag_id: ragId, user_id: userId })
                    StarEnt-->>Cmd: { active: starred, count: stars }
                else reactionType == "fork_like" (ToggleForkLikeCommand)
                    Cmd->>ForkEnt: atomicToggle(ragId, targetId, userId)
                    ForkEnt->>DB: rpcAtomicToggleForkLike(ragId, targetId, userId)
                    DB-->>ForkEnt: { active: liked, count: likes }
                    ForkEnt->>ForkEnt: new({ fork_id: targetId, user_id: userId })
                    ForkEnt-->>Cmd: { active: liked, count: likes }
                else reactionType == "script_vote" (ToggleScriptVoteCommand)
                    Cmd->>VoteEnt: atomicToggle(ragId, targetId, userId)
                    VoteEnt->>DB: rpcAtomicToggleScriptVote(ragId, targetId, userId)
                    DB-->>VoteEnt: { active: voted, count: votes }
                    VoteEnt->>VoteEnt: new({ script_id: targetId, user_id: userId })
                    VoteEnt-->>Cmd: { active: voted, count: votes }
                else reactionType == "discussion_vote" (ToggleDiscussionVoteCommand — POST /api/discussions/:discussionId/vote)
                    Cmd->>DiscEnt: atomicToggleVote(targetId, userId)
                    DiscEnt->>DB: rpcAtomicToggleDiscussionVote(targetId, userId)
                    DB-->>DiscEnt: { active: voted, count: votes }
                    DiscEnt->>DiscEnt: new({ id: targetId, votes })
                    DiscEnt-->>Cmd: { active: voted, count: votes }
                end
                Cmd-->>Ctrl: reactionResult { active, count }
                Ctrl-->>UI: mostrarResultado(200 OK, reactionResult)
            end
        end
    end

    %% 2. Crear Respuesta en Discusión con Control de Visibilidad y Contador Atómico
    rect rgb(245, 255, 245)
        Note over UI,DB: Flujo 2 — Crear Respuesta en Discusión (Anti-IDOR + Contador Atómico)
        UI->>Auth: publicarRespuesta(discussionId, content)
        Auth->>Auth: requireAuth(req)
        alt Token JWT ausente o inválido
            Auth-->>UI: mostrarError(401, "Unauthorized")
        else Sesión válida
            Auth-->>Ctrl: crearRespuestaDiscusion(discussionId, userId, content)
            Ctrl->>DiscEnt: findRagIdById(discussionId)
            DiscEnt->>DB: getDiscussionRagId(discussionId)
            DB-->>DiscEnt: discRow { id, rag_id } | null
            alt Discusión inexistente
                DiscEnt-->>Ctrl: null
                Ctrl-->>UI: mostrarError(404, "Discussion not found")
            else Discusión encontrada
                DiscEnt->>DiscEnt: new(discRow)
                DiscEnt-->>Ctrl: { id, rag_id }
                Ctrl->>Proxy: assertCanInteract(rag_id, userId)
                Proxy->>RagEnt: getVisibility(rag_id)
                RagEnt->>DB: getRagVisibility(rag_id)
                DB-->>RagEnt: ragRow { id, visibility, creator_id }
                RagEnt->>RagEnt: new(ragRow)
                RagEnt-->>Proxy: ragNode { id, visibility, creator_id }
                alt Nodo privado y userId != creator_id
                    Proxy-->>Ctrl: Error(403, "Forbidden: private RAG")
                    Ctrl-->>UI: mostrarError(403, "Forbidden: private RAG")
                else Acceso autorizado
                    Proxy-->>Ctrl: allowed = true
                    Ctrl->>ReplyEnt: atomicAddReply(discussionId, userId, content)
                    ReplyEnt->>DB: rpcAtomicAddDiscussionReply(discussionId, userId, content)
                    DB-->>ReplyEnt: { replyRow, replies_count }
                    ReplyEnt->>ReplyEnt: new(replyRow)
                    ReplyEnt-->>Ctrl: { reply, replies_count }
                    Ctrl-->>UI: mostrarResultado(201 Created, { reply, replies_count })
                end
            end
        end
    end

    %% 3. Lecturas Públicas Paginadas: Artefactos sin content y Forks (GET /api/rags/:id/forks)
    rect rgb(255, 250, 240)
        Note over UI,DB: Flujo 3 — Listado Paginado sin content y Forks (publicReadRateLimiter + Strategy + Keyset Pagination)
        UI->>Auth: solicitarListadoArtefactos(ragId, artifactType, cursor, limit) / GET /api/rags/:id/forks
        Note over UI,Auth: publicReadRateLimiter protege lecturas públicas (forks, discussions, scripts, notebooks)
        alt Cuota publicReadRateLimiter excedida
            Auth-->>UI: mostrarError(429, "Too Many Requests")
        else Dentro de cuota
            Auth->>Auth: optionalAuth(req)
            Auth-->>Ctrl: listarArtefactosPaginados(ragId, artifactType, requesterUserId, cursor, limit)
            Ctrl->>Proxy: assertCanRead(ragId, requesterUserId)
            Proxy->>RagEnt: getVisibility(ragId)
            RagEnt->>DB: getRagVisibility(ragId)
            DB-->>RagEnt: ragRow { id, visibility, creator_id } | null
            alt RAG inexistente o privado ajeno
                Proxy-->>Ctrl: Error(403 / 404)
                Ctrl-->>UI: mostrarError(403 / 404, "Forbidden / Not Found")
            else Acceso autorizado
                RagEnt->>RagEnt: new(ragRow)
                RagEnt-->>Proxy: ragNode { id, visibility, creator_id }
                Proxy-->>Ctrl: allowed = true
                alt Lectura de scripts / notebooks (Strategy)
                    Ctrl->>Strat: listLightweight(ragId, cursor, limit)
                    Strat->>ScriptEnt: listLightweight(ragId, artifactType, cursor, limit)
                    ScriptEnt->>DB: listArtifactsWithoutContent(ragId, artifactType, cursor, limit)
                    DB-->>ScriptEnt: { rowsWithoutContent[], nextCursor }
                    ScriptEnt->>ScriptEnt: new(rowsWithoutContent[])
                    ScriptEnt-->>Strat: { items[], nextCursor }
                    Strat-->>Ctrl: { items[], nextCursor }
                else Lectura de forks (GET /api/rags/:id/forks)
                    Note over Ctrl,DB: Keyset pagination sobre rag_nodes WHERE parent_rag_id = ragId AND visibility = 'public'
                    Ctrl->>DB: selectPublicForksPaginated(ragId, cursor, limit)
                    DB-->>Ctrl: { items: forks[], nextCursor }
                end
                Ctrl-->>UI: mostrarResultado(200 OK, { items, nextCursor })
            end
        end
    end

    %% 4. Descarga Segura de Notebook sin CRLF Header Injection (autenticada, 401 en modo anónimo)
    rect rgb(250, 240, 255)
        Note over UI,Storage: Flujo 4 — Descarga Segura de Notebook (requireAuth + Sanitización Anti-CRLF + Signed URL / fetch→Blob)
        Note over UI: En UI, CodeTab exige requireAuth("guest.reason.download") antes de abrir NotebookDetailView
        UI->>Auth: solicitarDescargaNotebook(ragId, notebookId) (GET /download o GET /file)
        Auth->>Auth: requireAuth(req) (authorize() -> 401 Unauthorized en modo anónimo)
        alt Token JWT ausente o inválido (Modo Invitado)
            Auth-->>UI: mostrarError(401, "Unauthorized")
        else Sesión válida
            Auth-->>Ctrl: descargarNotebookSeguro(ragId, notebookId, requesterUserId)
            Ctrl->>Proxy: assertCanRead(ragId, requesterUserId)
            Proxy->>RagEnt: getVisibility(ragId)
            RagEnt->>DB: getRagVisibility(ragId)
            DB-->>RagEnt: ragRow { id, visibility, creator_id }
            RagEnt->>RagEnt: new(ragRow)
            RagEnt-->>Proxy: ragNode { id, visibility, creator_id }
            alt Nodo privado y requesterUserId != creator_id
                Proxy-->>Ctrl: Error(403, "Forbidden: private RAG")
                Ctrl-->>UI: mostrarError(403, "Forbidden: private RAG")
            else Acceso autorizado
                Proxy-->>Ctrl: allowed = true
                Ctrl->>Strat: prepareSafeDownload(ragId, notebookId)
                Strat->>ScriptEnt: getDownloadMeta(ragId, notebookId)
                ScriptEnt->>DB: getArtifactDownloadMeta(ragId, notebookId)
                DB-->>ScriptEnt: metaRow { title, storage_path, file_size } | null
                alt Notebook inexistente
                    ScriptEnt-->>Strat: null
                    Strat-->>Ctrl: Error(404, "Notebook not found")
                    Ctrl-->>UI: mostrarError(404, "Notebook not found")
                else Metadatos encontrados
                    ScriptEnt->>ScriptEnt: new(metaRow)
                    ScriptEnt-->>Strat: { title, storage_path, file_size }
                    Strat->>Strat: sanitizeFilename(title)
                    Strat->>Storage: createSignedDownloadUrl(storage_path, safeFilename, 300)
                    Storage-->>Strat: { signedUrl, safeFilename, expiresIn: 300 }
                    Strat-->>Ctrl: downloadPayload { url, filename, contentDisposition }
                    Ctrl-->>UI: mostrarResultado(200 OK, downloadPayload)
                    Note over UI: Si aplica fallback /api/rags/:id/notebooks/:nid/file, NotebookDetailView descarga vía fetch autenticado -> Blob -> URL.createObjectURL
                end
            end
        end
    end

    %% 5. Eliminación de Artefactos (DELETE /api/rags/:id/scripts/:scriptId y DELETE /api/rags/:id/notebooks/:nid)
    rect rgb(255, 240, 240)
        Note over UI,Storage: Flujo 5 — Eliminar Script o Notebook (Auth + OwnershipMiddleware + Borrado en Cascada)
        UI->>Auth: DELETE /api/rags/:id/scripts/:scriptId o /notebooks/:nid + Bearer JWT
        Auth->>Auth: requireAuth(req)
        alt Token JWT ausente o inválido
            Auth-->>UI: mostrarError(401, "Unauthorized")
        else Sesión válida
            Auth-->>Ctrl: eliminarArtefacto(ragId, artifactId, artifactType, userId)
            Ctrl->>Own: verifyOwnership(userId, artifactId)
            Own->>ScriptEnt: findByIdAndRag(artifactId, ragId)
            ScriptEnt->>DB: getArtifactDownloadMeta(ragId, artifactId)
            DB-->>ScriptEnt: artifactRow { id, user_id, storage_path } | null
            alt Artefacto inexistente
                Own-->>Ctrl: Error(404, "Artifact not found")
                Ctrl-->>UI: mostrarError(404, "Artifact not found")
            else Usuario no es uploader ni creador del RAG
                Own-->>Ctrl: Error(403, "Forbidden: not owner")
                Ctrl-->>UI: mostrarError(403, "Forbidden: not owner")
            else Propietario verificado
                Own-->>Ctrl: allowed = true
                Ctrl->>ScriptEnt: deleteCascade(ragId, artifactId)
                ScriptEnt->>DB: deleteArtifactCascade(ragId, artifactId)
                DB-->>ScriptEnt: deleted (true)
                opt artifactType == "notebook" y storage_path != null
                    Ctrl->>Storage: deleteNotebookObject(storage_path)
                    Storage-->>Ctrl: removed (true)
                end
                Ctrl-->>UI: mostrarResultado(200 OK, { deleted: true })
            end
        end
    end
```

### 5.1 Niveles de Seguridad Transaccional (ACID y Cerramiento)

| Transacción / Operación | Cerramiento (*Locking*) | Aislamiento (ANSI SQL) | Consistencia | Durabilidad | Atomicidad |
| :--- | :--- | :--- | :--- | :--- | :--- |
| **Toggle de estrellas, likes de fork y votos (`rag_stars`, `fork_likes`, `script_votes`, `discussions`)** | Nivel de **fila** (`UNIQUE` sobre `(rag_id, user_id)`, `(fork_id, user_id)` y `(script_id, user_id)` + bloqueo implícito `UPDATE` en contadores) | **Read Committed** (default PostgreSQL) | **Fuerte (Strong)** | **Síncrona / Estricta (Strict)** | RPCs atómicas `atomic_toggle_rag_star`, `atomic_toggle_fork_like`, `atomic_toggle_script_vote` (equivalente a `increment/decrement_script_votes`) y `atomic_toggle_discussion_vote`: insertan/eliminan la reacción y actualizan el contador en una única transacción sin *lost updates*. |
| **Creación de respuesta en discusión** | Nivel de **fila** (`INSERT` en `discussion_comments` + `UPDATE` en `discussions`) | **Read Committed** (default PostgreSQL) | **Fuerte (Strong)** | **Síncrona / Estricta (Strict)** | RPC `atomic_add_discussion_reply`: inserta la respuesta e incrementa `discussions.replies_count` atómicamente en la misma transacción SQL. |
| **Alta y borrado en cascada de scripts y notebooks (`.ipynb`)** | Nivel de **fila** (`DELETE` en cascada sobre `rag_scripts` y `script_votes`) | **Read Committed** (default PostgreSQL) | **Fuerte (Strong)** en PostgreSQL; **Eventual (Eventual)** respecto al objeto en Supabase Storage | **Síncrona / Estricta (Strict)** | `deleteArtifactCascade` elimina metadatos y votos en una transacción SQL; la limpieza del objeto binario `.ipynb` en `SupabaseStorageBoundary` se ejecuta inmediatamente después del borrado relacional. |
| **Rate limiting de lecturas públicas (`publicReadRateLimiter`)** | **Sin bloqueo BD** (script Lua atómico en Upstash Redis; `ipPreLimiter` en memoria local) | N/A (Redis / memoria local) | **Eventual (Eventual)** | **En Memoria (No Durability)** | Script Lua `INCR + EXPIRE` en 1 RTT para proteger listados públicos de forks, discusiones, scripts y notebooks. |

---

> [!NOTE]
> **Postcondición y Trazabilidad de Estereotipos**:
> - **`<<boundary>>`**: `CommunityViewUI`, `Database` y `SupabaseStorageBoundary`.
> - **`<<interface>>`**: `IToggleReactionCommand` y `IArtifactContentStrategy`.
> - **`<<control>>`**: `control_GestionarComunidadRAG` (Facade y fabricación pura), `AuthMiddleware`, `OwnershipMiddleware`, `RagVisibilityAccessProxy`, `ToggleStarCommand`, `ToggleForkLikeCommand`, `ToggleScriptVoteCommand`, `ToggleDiscussionVoteCommand`, `ScriptArtifactStrategy` y `NotebookArtifactStrategy`.
> - **`<<entity>>`**: `User`, `RagNode`, `RagStar`, `ForkLike`, `Discussion`, `DiscussionReply`, `RagScript` y `ScriptVote`.

---

## 6. Persistencia, Infraestructura y Recursos

### Objetos de Base de Datos (Supabase PostgreSQL)
Esquemas de referencia: [DER_05_Servidores_MCP_Comunidad_Scripts_Discusiones](../D_entidad_Relacion/DER_05_Servidores_MCP_Comunidad_Scripts_Discusiones.md), [DER_02_Nodos_RAG_Config_Fuentes_Ingesta](../D_entidad_Relacion/DER_02_Nodos_RAG_Config_Fuentes_Ingesta.md), [DER_01_Identidad_Billetera_PayPal](../D_entidad_Relacion/DER_01_Identidad_Billetera_PayPal.md) y [D_Entidad_Relacion](../D_entidad_Relacion/D_Entidad_Relacion.md).

| Tipo | Objeto | Rol en CU13 |
| :--- | :--- | :--- |
| **Tabla** | `rag_nodes` | Verifica `visibility` (`public` / `private`) y `creator_id` en `RagVisibilityAccessProxy`; mantiene contadores `stars`, `forks` y relación `parent_rag_id`. |
| **Tabla** | `rag_stars` | Registra estrellas únicas `(rag_id, user_id)` sobre nodos RAG. |
| **Tabla** | `fork_likes` | Registra likes únicos `(fork_id, user_id)` sobre forks (requiere reconciliación de FK `TEXT` y RLS). |
| **Tabla** | `discussions` / `discussion_comments` | Alojan hilos de discusión (`votes`, `replies_count`) y respuestas (`DiscussionReply`). |
| **Tabla** | `rag_scripts` / `script_votes` | Almacenan scripts y metadatos de notebooks (`artifact_type`, `storage_path`, `kernel_name`, `cell_count`, `file_size`) y sus votos por usuario. |
| **Tabla** | `users` | Provee identidad (`id`, `username`, `avatar_*`) para autoría en discusiones y artefactos. |
| **Tabla** | `community_rag_waitlist` | `SELECT` revocado a `PUBLIC, anon` por `20261230120000_phase1_security_rpc_hardening.sql` (`D03`); acceso exclusivo vía backend Express (`service_role`). |
| **RPCs** | `atomic_toggle_rag_star`, `atomic_toggle_fork_like`, `atomic_toggle_script_vote`, `atomic_toggle_discussion_vote`, `atomic_add_discussion_reply`, `increment_script_votes`, `decrement_script_votes`, `get_fork_counts` | Ejecutan inserción/eliminación y actualización de contadores en una única transacción PostgreSQL segura (`SET search_path = public, pg_temp`). En Fase 1 (`D03`), `20261230120000_phase1_security_rpc_hardening.sql` revoca `EXECUTE` a `PUBLIC, anon, authenticated` sobre `increment_script_votes`, `decrement_script_votes` y `get_fork_counts` (exclusivas de `service_role`). |

### Infraestructura y Recursos

| Nodo (`Recursos_hardware/`) | Función en CU13 | Parámetro / Restricción Clave |
| :--- | :--- | :--- |
| **[01_Cliente_Navegador_Edge](../Recursos_hardware/01_Cliente_Navegador_Edge.md)** | Renderiza `CommunityViewUI` (pestañas de forks, discusiones, scripts y notebooks), protege `NotebookDetailView` en `CodeTab` con `requireAuth("guest.reason.download")` y ejecuta descarga autenticada vía `fetch` → `Blob` cuando aplica el fallback `/file`. | Paginación *keyset* en cliente (`limit=25`, máx. `100`). |
| **[02_Vercel_Edge_CDN](../Recursos_hardware/02_Vercel_Edge_CDN.md)** | Sirve el frontend Next.js y enruta peticiones `/api/*` hacia el backend. | Proxy SSR / Edge sin estado de sesión. |
| **[03_Render_Backend_API_Workers](../Recursos_hardware/03_Render_Backend_API_Workers.md)** | Ejecuta Express API (`control_GestionarComunidadRAG`, `RagVisibilityAccessProxy`, comandos `IToggleReactionCommand` y estrategias `IArtifactContentStrategy`). | Listados ligeros sin columna `content` para evitar bloqueo del Event Loop; tiering `express.json({ limit: "5mb" })` en `POST /api/rags/:id/notebooks` vs límite global `1mb` (`413`, `D11`). |
| **[05_Upstash_Redis](../Recursos_hardware/05_Upstash_Redis.md)** | Respalda `publicReadRateLimiter` en endpoints de lectura comunitaria. | Límite por IP con ventana fija atómica. |
| **[06_Supabase_Cloud](../Recursos_hardware/06_Supabase_Cloud.md)** | Persistencia PostgreSQL (tablas, RLS, RPCs atómicas) y **Supabase Storage** para `.ipynb`. | URLs firmadas de descarga con TTL `300 s` y sanitización anti-CRLF. |
