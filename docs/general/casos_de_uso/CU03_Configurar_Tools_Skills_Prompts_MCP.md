relacionado con
- [D_CU](../D_CU.md)
- [CU_Actor_01_Tecnico_Creador](CU_Actor_01_Tecnico_Creador.md)
- [D_Clases_general](../D_Clases_general.md)
- [Deudas_Tecnicas](../Deudas_Tecnicas.md)
- [DER_02_Nodos_RAG_Config_Fuentes_Ingesta](../D_entidad_Relacion/DER_02_Nodos_RAG_Config_Fuentes_Ingesta.md)
- [DER_05_Servidores_MCP_Comunidad_Scripts_Discusiones](../D_entidad_Relacion/DER_05_Servidores_MCP_Comunidad_Scripts_Discusiones.md)
- [D_Entidad_Relacion](../D_entidad_Relacion/D_Entidad_Relacion.md)
- [CU01_Crear_Configurar_Nodo_RAG](CU01_Crear_Configurar_Nodo_RAG.md)
- [CU12_Consumir_RAG_Servidor_MCP](CU12_Consumir_RAG_Servidor_MCP.md)

# Arquitectura y Diseño CU03: Configurar Tools, Skills, Prompts y MCP adjuntos

## 1. Ficha Funcional

- **Objetivo**: Permitir al propietario de un nodo RAG configurar de forma segura y atómica sus capacidades extendidas: herramientas MCP externas (`Tool`), habilidades en Markdown (`Skill`), prompts rápidos (`rag_nodes.prompts`) y servidores MCP comunitarios adjuntos (`RagMcpTool`).
- **Actores**:
  - **Iniciador**: Propietario del RAG (`creator_id`, verificado vía JWT + ownership sin roles fijos).
  - **Secundarios**: Supabase PostgreSQL (tablas `tools`, `skills`, `rag_nodes`, `mcp_nodes`, `rag_mcp_tools` y RPCs `FOR UPDATE`), CryptoService (AES-256-GCM), SsrfValidator.
- **Precondiciones**:
  - Sesión JWT válida (`AuthMiddleware.requireAuth`).
  - Propiedad verificada sobre el nodo RAG (`OwnershipMiddleware.verifyOwnership` $\to$ `rag_nodes.creator_id === userId`).
- **Flujo Principal**:
  1. `RagCapabilitiesUI` envía la solicitud de alta, borrado o vinculación de capacidad.
  2. `AuthMiddleware.requireAuth` valida el JWT y `OwnershipMiddleware.verifyOwnership` verifica en `RagNode` que el usuario es el creador.
  3. `control_ConfigurarCapacidadesRAG` (**Facade**) despacha el comando correspondiente en `commandRegistry` (`ManageToolCommand`, `ManageSkillCommand`, `ManagePromptCommand`, `AttachMcpCommand`).
  4. Para **Tools**: `SsrfProtectionProxy` valida `mcpUrl` contra IPs privadas/loopback y `EncryptedToolHeadersDecorator` cifra `headers` en `tools.headers_enc` (AES-256-GCM) antes de persistir vía `Tool`.
  5. Para **Prompts**: `ManagePromptCommand` ejecuta `atomicAddPrompt` / `atomicRemovePrompt` por `promptId` (UUID estable, `FOR UPDATE`), evitando *lost-update* y borrado por índice.
  6. Para **Skills**: `ManageSkillCommand` valida esquema/tamaño y persiste vía `Skill`.
  7. Para **MCP Comunitarios**: `AttachMcpCommand` verifica existencia y visibilidad (`public` o propio) en `McpNode` y realiza `upsert` en `RagMcpTool`.
- **Flujos Alternativos y Errores**:

| Condición | Comportamiento / Código |
| :--- | :--- |
| JWT ausente o inválido | `401 Unauthorized` |
| Nodo inexistente o `creator_id !== userId` | `403 Forbidden` / `404 Not Found` |
| URL de Tool bloqueada por `SsrfValidator` (`SSRF_BLOCKED`) | `400 Bad Request` (`URL MCP no permitida`) |
| Servidor MCP comunitario privado de otro usuario | `403 Forbidden` / `404 Not Found` |
| Alta/vinculación exitosa | `201 Created` (con `headers` omitidos en respuesta) |
| Eliminación exitosa | `200 OK` |

- **Postcondiciones**: Capacidad persistida o eliminada atómicamente en `Database`; credenciales de headers cifradas en reposo (`tools.headers_enc`) y nunca devueltas en claro al cliente.
- **Reglas de Negocio Clave**:
  - Autorización desacoplada de roles (`AuthMiddleware` + `OwnershipMiddleware` en frontera HTTP).
  - Cero secretos en texto plano en `tools.headers` (DT2) y validación anti-SSRF obligatoria en `mcp_url`.
  - Prompts identificados por UUID estable (`promptId`) con mutación atómica `FOR UPDATE`.
  - **Hardening Anti-SSRF `ipaddr.js` y Purga de Headers en Borradores (Fase 1, 2026-12-30):** `SsrfProtectionProxy.validateSafeUrl` delega en `SsrfValidator` con `ipaddr.js@2.2.0` (bloqueo de IPv4-mapped IPv6, NAT64 `64:ff9b::/96` no-unicast, ULA, link-local y CGNAT). En frontend, `CreateRagContext` vacía `tools[].headers` a `""` antes de persistir el borrador en `localStorage` (`D04`).

---

## 2. Contrato de Interfaz (API / Trigger)

- **Endpoints**:
  - `POST /api/rags/:id/tools` | `DELETE /api/rags/:id/tools/:toolId`
  - `POST /api/rags/:id/skills` | `DELETE /api/rags/:id/skills/:skillId`
  - `POST /api/rags/:id/prompts` | `DELETE /api/rags/:id/prompts/:promptId`
  - `POST /api/rags/:id/mcp-tools` | `DELETE /api/rags/:id/mcp-tools/:mcpNodeId`
- **Entrada Clave**: `{ name, description, mcpUrl, headers }` (Tool), `{ name, description, content }` (Skill), `{ label, text }` / `promptId` (Prompt), `{ mcpNodeId }` (MCP comunitario).
- **Respuestas HTTP Esperadas**:
  - `201 Created` / `200 OK`: Recurso creado/actualizado (sanitizado, sin `headers_enc`).
  - `400 Bad Request` / `401 Unauthorized` / `403 Forbidden` / `404 Not Found`.

---

En este documento se presenta la arquitectura vigente implementada para el **Caso de Uso 03**, aplicando el patrón GRASP de **Fabricación Pura**, la arquitectura **BCE (Boundary-Control-Entity)**, los **Patrones de Diseño GoF (Gamma et al.)** y el modelo de autorización desacoplado de roles (`AuthMiddleware.requireAuth` + `OwnershipMiddleware.verifyOwnership`, conforme a [D_CU](../D_CU.md)):

- **`<<boundary>>`**: Interfaz de configuración de capacidades (`RagCapabilitiesUI`) y capa de persistencia relacional en Supabase (`Database`).
- **`<<control>>`**: Controlador de caso de uso de fabricación pura (`control_ConfigurarCapacidadesRAG`) actuando como **Facade**, middlewares de seguridad (`AuthMiddleware`, `OwnershipMiddleware`), comandos de capacidad (`ManageToolCommand`, `ManageSkillCommand`, `ManagePromptCommand`, `AttachMcpCommand`), proxy anti-SSRF (`SsrfProtectionProxy` + `SsrfValidator`) y decorador de cifrado (`EncryptedToolHeadersDecorator` + `CryptoService`).
- **`<<interface>>`**: Interfaz polimórfica de comando de capacidad (`ICapabilityCommand`).
- **`<<entity>>`**: Entidades de dominio (`User`, `RagNode`, `Tool`, `Skill`, `McpNode`, `RagMcpTool`).

---

## 3. Patrones de Diseño GoF (Gamma) Aplicados

Para eliminar el *God Object* `RagNodeController`, retirar la fachada muerta `NodeManagerService` y blindar SSRF, cifrado en reposo y atomicidad de prompts, se aplican cuatro patrones GoF:

| Patrón GoF                   | Categoría      | Responsabilidad arquitectónica que resuelve                                                                                                                                                                          | Aplicación en la arquitectura actual                                                                                                                                                                                                                                                                             |
| :--------------------------- | :------------- | :----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | :---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Facade**                   | Estructural    | En la implementación previa la configuración de capacidades estaba fragmentada entre `RagNodeController` (4 bloques de handlers), `NodeManagerService` (re-exportador sin lógica, DT11), `ToolSkillService` *(retirado en L4)*, `PromptService` y `RagCrudService`. | **`control_ConfigurarCapacidadesRAG`** (Fabricación Pura) expone una interfaz cohesiva y unificada para Tools, Skills, Prompts y MCP adjuntos, orquestando middlewares, comandos y persistencia sin acoplar el cliente HTTP a los subsistemas internos.                                                           |
| **Command**                  | Comportamiento | Añadir una nueva capacidad o regla de validación exige duplicar código de control de errores, ownership y persistencia en múltiples controladores y servicios procedimentales.                                     | **`ICapabilityCommand`** (`validate(context)`, `execute(context)`) con comandos concretos: **`ManageToolCommand`**, **`ManageSkillCommand`**, **`ManagePromptCommand`** y **`AttachMcpCommand`**. La fachada despacha polimórficamente vía `commandRegistry`.                                                     |
| **Proxy (Protection Proxy)** | Estructural    | El antiguo `ToolSkillService.addTool` *(retirado en L4)* persistía `mcp_url` sin verificar destinos internos, abriendo un vector SSRF hacia servicios locales o metadatos de infraestructura.                                             | **`SsrfProtectionProxy`** intercepta el registro de URLs externas en `ManageToolCommand` y delega la verificación DNS/IP/esquema en **`SsrfValidator.validateUrl(rawUrl)`**, rechazando con `400 Bad Request` cualquier endpoint inseguro antes de tocar `Database`.                                              |
| **Decorator**                | Estructural    | El antiguo `ToolSkillService.addTool` *(retirado en L4)* almacenaba encabezados sensibles (`Authorization`, API keys) en texto plano en `tools.headers` (DT2) y los devolvía sin sanitizar en la respuesta.                          | **`EncryptedToolHeadersDecorator`** envuelve la preparación y lectura de encabezados de `Tool`, aplicando cifrado autenticado AES-256-GCM mediante **`CryptoService.encrypt(plainText)`** / **`decrypt(cipherText)`** hacia `tools.headers_enc` y omitiendo secretos en las respuestas hacia `RagCapabilitiesUI`. |

### 3.1 Diagnóstico y Alcance de la Refactorización (AS-IS vs. TO-BE)

La auditoría de `prototipo/backend` identificó seis brechas ya resueltas en la arquitectura vigente: (1) SSRF en el antiguo `ToolSkillService.addTool` *(retirado en L4)* por ausencia de `SsrfValidator`; (2) credenciales en texto plano en `tools.headers` (DT2); (3) *lost-update* y borrado por índice `:index` en `PromptService` sobre `rag_nodes.prompts`; (4) *God Object* `RagNodeController` y fachada muerta `NodeManagerService` (DT11); (5) consultas directas `supabase.from(...)` puenteando repositorios; y (6) falta de `verifyOwnership()` en ruta HTTP y del índice parcial `(rag_id) WHERE status = 'PROMOTED'` en `tools`.

| Dimensión | Estado Previo (Legacy) | Arquitectura Vigente (Implementada) |
| :--- | :--- | :--- |
| **Frontera HTTP y Orquestación** | `routes/rag.routes.js:244-267` sin `verifyOwnership()` en ruta; `NodeManagerService.js` (DT11) y `RagNodeController.js`. | `AuthMiddleware.requireAuth` $\to$ `OwnershipMiddleware.verifyOwnership` $\to$ `control_ConfigurarCapacidadesRAG` (**Facade** + `ICapabilityCommand`). |
| **Tools, Skills, Prompts y MCP** | `ToolSkillService` *(retirado en L4)* sin SSRF ni cifrado; `PromptService` read-modify-write por `:index`; `RagCrudService` gestionando MCPs. | `ManageToolCommand` (`SsrfProtectionProxy` + `EncryptedToolHeadersDecorator` hacia `tools.headers_enc`), `ManageSkillCommand`, `ManagePromptCommand` (UUID `promptId` + `atomic_add_rag_prompt`/`atomic_remove_rag_prompt` `FOR UPDATE`) y `AttachMcpCommand`. |
| **Persistencia** | Queries `supabase.from(...)` dispersos en servicios. | Boundary unificado **`Database`** sobre repositorios y RPCs atómicas de PostgreSQL. |

---

## 4. Diagrama de Clases

El diagrama modela la arquitectura BCE completa con correspondencia exacta 1 a 1 respecto a todos los métodos invocados en el diagrama de secuencia de la Sección 5, utilizando exclusivamente nombres canónicos compartidos y sin dependencias a roles.

```mermaid
classDiagram
    class RagCapabilitiesUI {
        <<boundary>>
        +submitAddTool(ragId, toolForm)
        +submitDeleteTool(ragId, toolId)
        +submitAddSkill(ragId, skillForm)
        +submitDeleteSkill(ragId, skillId)
        +submitAddPrompt(ragId, promptForm)
        +submitDeletePrompt(ragId, promptId)
        +submitAttachMcp(ragId, mcpNodeId)
        +submitDetachMcp(ragId, mcpNodeId)
        +renderCapabilityResult(response)
        +renderError(statusCode, message)
    }

    class Database {
        <<boundary>>
        +findRagOwner(ragId)
        +insertTool(ragId, toolRecord)
        +deleteTool(ragId, toolId)
        +insertSkill(ragId, skillRecord)
        +deleteSkill(ragId, skillId)
        +atomicAddPrompt(ragId, promptItem)
        +atomicRemovePrompt(ragId, promptId)
        +findMcpNodeById(mcpNodeId)
        +upsertRagMcpTool(ragId, mcpNodeId)
        +deleteRagMcpTool(ragId, mcpNodeId)
    }

    %% Middlewares de Seguridad Desacoplados de Roles (JWT + Ownership)
    class AuthMiddleware {
        <<control>>
        +requireAuth(req)
    }

    class OwnershipMiddleware {
        <<control>>
        +verifyOwnership(userId, resourceId)
    }

    %% Patrón Facade + Fabricación Pura
    class control_ConfigurarCapacidadesRAG {
        <<control>>
        -String ragId
        -String userId
        -String capabilityType
        -Object commandPayload
        -Map~String,ICapabilityCommand~ commandRegistry
        +configurarTool(ragId, userId, toolPayload)
        +configurarSkill(ragId, userId, skillPayload)
        +gestionarPrompt(ragId, userId, action, promptPayload)
        +vincularMcpComunitario(ragId, userId, mcpNodeId)
        +despacharComando(capabilityKey, context)
    }

    %% Patrón Command para Capacidades del Nodo RAG
    class ICapabilityCommand {
        <<interface>>
        +validate(context)
        +execute(context)
    }

    class ManageToolCommand {
        <<control>>
        +validate(context)
        +execute(context)
    }

    class ManageSkillCommand {
        <<control>>
        +validate(context)
        +execute(context)
    }

    class ManagePromptCommand {
        <<control>>
        +validate(context)
        +execute(context)
    }

    class AttachMcpCommand {
        <<control>>
        +validate(context)
        +execute(context)
    }

    %% Patrón Protection Proxy (Anti-SSRF)
    class SsrfProtectionProxy {
        <<control>>
        +validateSafeUrl(rawUrl)
    }

    class SsrfValidator {
        <<control>>
        +validateUrl(rawUrl)
    }

    %% Patrón Decorator (Cifrado AES-256-GCM sobre tools.headers_enc)
    class EncryptedToolHeadersDecorator {
        <<control>>
        +prepareSecureHeaders(rawHeaders)
        +revealHeaders(headersEnc)
    }

    class CryptoService {
        <<control>>
        +encrypt(plainText)
        +decrypt(cipherText)
    }

    %% Entidades del Dominio
    class User {
        <<entity>>
        +UUID id
        +String username
        +String email
        +Numeric credits
        +new(data)
        +findById(userId)
    }

    class RagNode {
        <<entity>>
        +String id
        +UUID creator_id
        +String title
        +String visibility
        +JSONB prompts
        +DateTime updated_at
        +new(data)
        +findOwner(ragId)
        +addPromptAtomic(ragId, promptItem)
        +removePromptAtomic(ragId, promptId)
    }

    class Tool {
        <<entity>>
        +UUID id
        +String rag_id
        +String name
        +String description
        +String mcp_url
        +String headers_enc
        +String status
        +new(data)
        +create(ragId, toolRecord)
        +delete(ragId, toolId)
    }

    class Skill {
        <<entity>>
        +UUID id
        +String rag_id
        +String name
        +String description
        +String content
        +DateTime created_at
        +new(data)
        +create(ragId, skillRecord)
        +delete(ragId, skillId)
    }

    class McpNode {
        <<entity>>
        +UUID id
        +UUID creator_id
        +String tool_name
        +String tool_description
        +String endpoint_url
        +String visibility
        +Boolean is_active
        +Integer price_per_call_cents
        +new(data)
        +findById(mcpNodeId)
    }

    class RagMcpTool {
        <<entity>>
        +String rag_id
        +UUID mcp_node_id
        +Boolean is_active
        +DateTime added_at
        +new(data)
        +upsertAttachment(ragId, mcpNodeId)
        +deleteAttachment(ragId, mcpNodeId)
    }

    %% Flujo de entrada y seguridad sin roles
    RagCapabilitiesUI ..> AuthMiddleware : envia_request_jwt
    AuthMiddleware ..> OwnershipMiddleware : delega_propiedad
    OwnershipMiddleware ..> RagNode : verifica_creator_id
    OwnershipMiddleware ..> control_ConfigurarCapacidadesRAG : autoriza_operacion

    %% Patrón Facade + Command
    control_ConfigurarCapacidadesRAG o-- ICapabilityCommand : registra_y_despacha
    ICapabilityCommand <|.. ManageToolCommand
    ICapabilityCommand <|.. ManageSkillCommand
    ICapabilityCommand <|.. ManagePromptCommand
    ICapabilityCommand <|.. AttachMcpCommand

    %% Proxy SSRF + Decorator Cifrado en Tools
    ManageToolCommand ..> SsrfProtectionProxy : valida_mcp_url
    SsrfProtectionProxy ..> SsrfValidator : delega_validacion_red
    ManageToolCommand ..> EncryptedToolHeadersDecorator : cifra_headers
    EncryptedToolHeadersDecorator ..> CryptoService : aplica_aes_256_gcm

    %% Dependencias de Control hacia Entidades
    ManageToolCommand ..> Tool : crea_o_elimina
    ManageSkillCommand ..> Skill : crea_o_elimina
    ManagePromptCommand ..> RagNode : actualiza_prompts_atomico
    AttachMcpCommand ..> McpNode : valida_visibilidad
    AttachMcpCommand ..> RagMcpTool : crea_o_remueve

    %% Dependencias de Entidades hacia Database (Boundary)
    User ..> Database : lee_y_persiste
    RagNode ..> Database : consulta_owner_y_actualiza_prompts
    Tool ..> Database : inserta_y_elimina_tool
    Skill ..> Database : inserta_y_elimina_skill
    McpNode ..> Database : consulta_mcp_node
    RagMcpTool ..> Database : upsert_y_elimina_vinculo

    %% Relaciones estructurales entre Entidades
    User "1" -- "*" RagNode : crea
    User "1" -- "*" McpNode : publica
    RagNode "1" *-- "*" Tool : configura
    RagNode "1" *-- "*" Skill : equipa
    RagNode "1" -- "*" RagMcpTool : vincula
    McpNode "1" -- "*" RagMcpTool : adjuntado_en
```

---

## 5. Diagrama de Secuencia

El diagrama de secuencia detalla los flujos completos con invocaciones, datos de entrada y datos de salida explícitos: (1) autenticación JWT y verificación de ownership sin roles a través de `RagNode`, (2) alta de Tool con validación SSRF, cifrado AES-256-GCM e instanciación en `Tool`, (3) alta/eliminación atómica de Prompt por UUID estable a través de `RagNode`, (4) alta de Skill a través de `Skill` y (5) vinculación de servidor MCP comunitario a través de `McpNode` y `RagMcpTool`.

```mermaid
sequenceDiagram
    autonumber
    actor UI as "«boundary»<br/>RagCapabilitiesUI"
    participant AuthMW as "«control»<br/>AuthMiddleware"
    participant OwnMW as "«control»<br/>OwnershipMiddleware"
    participant Ctrl as "«control»<br/>control_ConfigurarCapacidadesRAG"
    participant Cmd as "«interface»<br/>ICapabilityCommand"
    participant SsrfProxy as "«control»<br/>SsrfProtectionProxy"
    participant SsrfVal as "«control»<br/>SsrfValidator"
    participant HeadersDec as "«control»<br/>EncryptedToolHeadersDecorator"
    participant Crypto as "«control»<br/>CryptoService"
    participant RagEnt as "«entity»<br/>RagNode"
    participant ToolEnt as "«entity»<br/>Tool"
    participant SkillEnt as "«entity»<br/>Skill"
    participant McpEnt as "«entity»<br/>McpNode"
    participant RagMcpEnt as "«entity»<br/>RagMcpTool"
    participant DB as "«boundary»<br/>Database"

    %% 0. Frontera de Seguridad Unificada (Sin Roles: JWT + Ownership)
    rect rgb(245, 245, 245)
        Note over UI,DB: Seguridad transversal: requireAuth (JWT) + verifyOwnership vía RagNode (sin roles)
        UI->>AuthMW: requireAuth(req { authorization: "Bearer jwt" })
        alt JWT ausente o inválido
            AuthMW-->>UI: renderError(401, "Usuario no autenticado")
        else JWT válido
            AuthMW-->>OwnMW: authContext { userId, email }
            OwnMW->>OwnMW: verifyOwnership(userId, ragId)
            OwnMW->>RagEnt: findOwner(ragId)
            RagEnt->>DB: findRagOwner(ragId)
            DB-->>RagEnt: ownerRow { id, creator_id }
            RagEnt->>RagEnt: new(ownerRow)
            RagEnt-->>OwnMW: ownerRecord { id, creator_id }
            alt Nodo inexistente o creator_id !== userId
                OwnMW-->>UI: renderError(403/404, "Sin permisos sobre el RAG")
            else Propietario verificado
                OwnMW-->>Ctrl: verifiedContext { ragId, userId }
            end
        end
    end

    %% 1. Alta y Eliminación de Tool con Proxy Anti-SSRF + Decorator de Cifrado AES-256-GCM
    rect rgb(240, 248, 255)
        Note over UI,DB: Flujo 1: Agregar o Eliminar Tool (POST /api/rags/:id/tools | DELETE /api/rags/:id/tools/:toolId)
        alt Acción == Agregar Tool (POST /api/rags/:id/tools)
            UI->>Ctrl: submitAddTool(ragId, { name, description, mcpUrl, headers })
            Ctrl->>Ctrl: configurarTool(ragId, userId, toolPayload)
            Ctrl->>Ctrl: despacharComando("tool:add", { ragId, userId, toolPayload })
            Ctrl->>Cmd: validate({ ragId, toolPayload })
            Cmd->>SsrfProxy: validateSafeUrl(toolPayload.mcpUrl)
            SsrfProxy->>SsrfVal: validateUrl(toolPayload.mcpUrl)
            alt URL bloqueada (IP privada / loopback / esquema inválido)
                SsrfVal-->>SsrfProxy: { valid: false, reason: "SSRF_BLOCKED" }
                SsrfProxy-->>Cmd: throws ValidationError(400)
                Cmd-->>Ctrl: error(400, "URL MCP no permitida")
                Ctrl-->>UI: renderError(400, "URL MCP no permitida")
            else URL segura validada
                SsrfVal-->>SsrfProxy: { valid: true, normalizedUrl }
                SsrfProxy-->>Cmd: normalizedUrl
                Cmd-->>Ctrl: validationOk
                Ctrl->>Cmd: execute({ ragId, toolPayload, normalizedUrl })
                Cmd->>HeadersDec: prepareSecureHeaders(toolPayload.headers)
                HeadersDec->>Crypto: encrypt(serializedHeadersJson)
                Crypto-->>HeadersDec: headersEnc ("iv:authTag:ciphertext")
                HeadersDec-->>Cmd: headersEnc
                Cmd->>ToolEnt: create(ragId, { name, description, mcp_url: normalizedUrl, headers_enc: headersEnc, status: "PROMOTED" })
                ToolEnt->>DB: insertTool(ragId, { name, description, mcp_url: normalizedUrl, headers_enc: headersEnc, status: "PROMOTED" })
                DB-->>ToolEnt: toolRow { id, rag_id, name, description, mcp_url, status }
                ToolEnt->>ToolEnt: new(toolRow)
                ToolEnt-->>Cmd: toolSanitized { id, rag_id, name, description, mcp_url, status }
                Cmd-->>Ctrl: toolSanitized
                Ctrl-->>UI: renderCapabilityResult({ status: 201, data: toolSanitized })
            end
        else Acción == Eliminar Tool (DELETE /api/rags/:id/tools/:toolId)
            UI->>Ctrl: submitDeleteTool(ragId, toolId)
            Ctrl->>Ctrl: despacharComando("tool:delete", { ragId, toolId })
            Ctrl->>Cmd: execute({ ragId, action: "delete", toolId })
            Cmd->>ToolEnt: delete(ragId, toolId)
            ToolEnt->>DB: deleteTool(ragId, toolId)
            DB-->>ToolEnt: deleted
            ToolEnt-->>Cmd: deleted
            Cmd-->>Ctrl: { deleted: true }
            Ctrl-->>UI: renderCapabilityResult({ status: 200, data: { deleted: true, toolId } })
        end
    end

    %% 2. Alta y Borrado Atómico de Prompt (Elimina Lost-Update e Índice Volátil)
    rect rgb(245, 255, 245)
        Note over UI,DB: Flujo 2: Agregar o Borrar Prompt Atómico (POST /api/rags/:id/prompts | DELETE /api/rags/:id/prompts/:promptId)
        alt Acción == Agregar Prompt (POST /api/rags/:id/prompts)
            UI->>Ctrl: submitAddPrompt(ragId, { label, text })
            Ctrl->>Ctrl: gestionarPrompt(ragId, userId, "add", { label, text })
            Ctrl->>Ctrl: despacharComando("prompt:add", { ragId, label, text })
            Ctrl->>Cmd: validate({ label, text })
            Cmd-->>Ctrl: validationOk
            Ctrl->>Cmd: execute({ ragId, action: "add", promptItem: { id: uuid, label, text } })
            Cmd->>RagEnt: addPromptAtomic(ragId, { id: uuid, label, text })
            RagEnt->>DB: atomicAddPrompt(ragId, { id: uuid, label, text })
            DB-->>RagEnt: updatedPrompts[]
            RagEnt->>RagEnt: new({ id: ragId, prompts: updatedPrompts })
            RagEnt-->>Cmd: updatedPrompts[]
            Cmd-->>Ctrl: updatedPrompts[]
            Ctrl-->>UI: renderCapabilityResult({ status: 201, data: updatedPrompts })
        else Acción == Borrar Prompt por UUID estable (DELETE /api/rags/:id/prompts/:promptId)
            UI->>Ctrl: submitDeletePrompt(ragId, promptId)
            Ctrl->>Ctrl: gestionarPrompt(ragId, userId, "delete", { promptId })
            Ctrl->>Ctrl: despacharComando("prompt:delete", { ragId, promptId })
            Ctrl->>Cmd: validate({ promptId })
            Cmd-->>Ctrl: validationOk
            Ctrl->>Cmd: execute({ ragId, action: "delete", promptId })
            Cmd->>RagEnt: removePromptAtomic(ragId, promptId)
            RagEnt->>DB: atomicRemovePrompt(ragId, promptId)
            DB-->>RagEnt: updatedPrompts[]
            RagEnt->>RagEnt: new({ id: ragId, prompts: updatedPrompts })
            RagEnt-->>Cmd: updatedPrompts[]
            Cmd-->>Ctrl: updatedPrompts[]
            Ctrl-->>UI: renderCapabilityResult({ status: 200, data: updatedPrompts })
        end
    end

    %% 3. Alta y Eliminación de Skill (.md)
    rect rgb(255, 252, 240)
        Note over UI,DB: Flujo 3: Agregar o Eliminar Skill (POST /api/rags/:id/skills | DELETE /api/rags/:id/skills/:skillId)
        alt Acción == Agregar Skill (POST /api/rags/:id/skills)
            UI->>Ctrl: submitAddSkill(ragId, { name, description, content })
            Ctrl->>Ctrl: configurarSkill(ragId, userId, skillPayload)
            Ctrl->>Ctrl: despacharComando("skill:add", { ragId, skillPayload })
            Ctrl->>Cmd: validate({ skillPayload })
            Cmd-->>Ctrl: validationOk
            Ctrl->>Cmd: execute({ ragId, skillPayload })
            Cmd->>SkillEnt: create(ragId, { name, description, content })
            SkillEnt->>DB: insertSkill(ragId, { name, description, content })
            DB-->>SkillEnt: skillRow { id, rag_id, name, description, content, created_at }
            SkillEnt->>SkillEnt: new(skillRow)
            SkillEnt-->>Cmd: skillRecord { id, rag_id, name, description, content, created_at }
            Cmd-->>Ctrl: skillRecord
            Ctrl-->>UI: renderCapabilityResult({ status: 201, data: skillRecord })
        else Acción == Eliminar Skill (DELETE /api/rags/:id/skills/:skillId)
            UI->>Ctrl: submitDeleteSkill(ragId, skillId)
            Ctrl->>Ctrl: despacharComando("skill:delete", { ragId, skillId })
            Ctrl->>Cmd: execute({ ragId, action: "delete", skillId })
            Cmd->>SkillEnt: delete(ragId, skillId)
            SkillEnt->>DB: deleteSkill(ragId, skillId)
            DB-->>SkillEnt: deleted
            SkillEnt-->>Cmd: deleted
            Cmd-->>Ctrl: { deleted: true }
            Ctrl-->>UI: renderCapabilityResult({ status: 200, data: { deleted: true, skillId } })
        end
    end

    %% 4. Vinculación y Desvinculación de Servidor MCP Comunitario
    rect rgb(252, 245, 255)
        Note over UI,DB: Flujo 4: Vincular o Desvincular MCP Comunitario (POST /api/rags/:id/mcp-tools | DELETE /api/rags/:ragId/mcp-tools/:mcpNodeId)
        alt Acción == Vincular MCP (POST /api/rags/:id/mcp-tools)
            UI->>Ctrl: submitAttachMcp(ragId, mcpNodeId)
            Ctrl->>Ctrl: vincularMcpComunitario(ragId, userId, mcpNodeId)
            Ctrl->>Ctrl: despacharComando("mcp:attach", { ragId, userId, mcpNodeId })
            Ctrl->>Cmd: validate({ mcpNodeId })
            Cmd-->>Ctrl: uuidValid
            Ctrl->>Cmd: execute({ ragId, userId, mcpNodeId })
            Cmd->>McpEnt: findById(mcpNodeId)
            McpEnt->>DB: findMcpNodeById(mcpNodeId)
            DB-->>McpEnt: mcpRow { id, visibility, creator_id, is_active }
            McpEnt->>McpEnt: new(mcpRow)
            McpEnt-->>Cmd: mcpNode { id, visibility, creator_id, is_active }
            alt mcpNode inexistente o (visibility !== "public" y creator_id !== userId)
                Cmd-->>Ctrl: error(404/403, "MCP no disponible o sin permisos")
                Ctrl-->>UI: renderError(404/403, "MCP no disponible o sin permisos")
            else MCP público o propio del usuario
                Cmd->>RagMcpEnt: upsertAttachment(ragId, mcpNodeId)
                RagMcpEnt->>DB: upsertRagMcpTool(ragId, mcpNodeId)
                DB-->>RagMcpEnt: attachmentRow { rag_id, mcp_node_id, is_active: true, added_at }
                RagMcpEnt->>RagMcpEnt: new(attachmentRow)
                RagMcpEnt-->>Cmd: attachment { rag_id, mcp_node_id, is_active: true, added_at }
                Cmd-->>Ctrl: attachment
                Ctrl-->>UI: renderCapabilityResult({ status: 201, data: attachment })
            end
        else Acción == Desvincular MCP (DELETE /:ragId/mcp-tools/:mcpNodeId)
            UI->>Ctrl: submitDetachMcp(ragId, mcpNodeId)
            Ctrl->>Ctrl: despacharComando("mcp:detach", { ragId, mcpNodeId })
            Ctrl->>Cmd: execute({ ragId, action: "detach", mcpNodeId })
            Cmd->>RagMcpEnt: deleteAttachment(ragId, mcpNodeId)
            RagMcpEnt->>DB: deleteRagMcpTool(ragId, mcpNodeId)
            DB-->>RagMcpEnt: deleted
            RagMcpEnt-->>Cmd: deleted
            Cmd-->>Ctrl: { deleted: true }
            Ctrl-->>UI: renderCapabilityResult({ status: 200, data: { deleted: true, mcpNodeId } })
        end
    end
```

### 5.1 Niveles de Seguridad Transaccional (ACID y Cerramiento)

| Transacción / Operación | Cerramiento (*Locking*) | Aislamiento (ANSI SQL) | Consistencia | Durabilidad | Atomicidad |
| :--- | :--- | :--- | :--- | :--- | :--- |
| **Alta y borrado de Prompts** (`atomic_add_rag_prompt`, `atomic_remove_rag_prompt` sobre `rag_nodes.prompts`) | Nivel de **fila** (`SELECT ... FOR UPDATE` sobre la fila `rag_nodes` por `ragId`) | **Read Committed** (default PostgreSQL) | **Fuerte (Strong)** | **Síncrona / Estricta (Strict)** (WAL PostgreSQL) | **Atómica (RPC)**: mutación del arreglo JSONB `prompts` por UUID estable `promptId` dentro de una única transacción, eliminando *lost-update*. |
| **CRUD de Tools y Skills** (`ManageToolCommand` en `tools` con `headers_enc` AES-256-GCM; `ManageSkillCommand` en `skills`) | Nivel de **fila** (*row locks* en `INSERT`/`DELETE`; índice parcial `(rag_id) WHERE status = 'PROMOTED'`) | **Read Committed** | **Fuerte (Strong)** | **Síncrona / Estricta (Strict)** (WAL PostgreSQL) | **Atómica por comando**: cada alta o baja ejecuta una sentencia DML individual tras superar `SsrfProtectionProxy` y `EncryptedToolHeadersDecorator`. |
| **Vinculación / desvinculación de MCP comunitario** (`AttachMcpCommand` en `rag_mcp_tools`) | Nivel de **fila** (PK/índice `UNIQUE (rag_id, mcp_node_id)` en `UPSERT`/`DELETE`) | **Read Committed** | **Fuerte (Strong)** | **Síncrona / Estricta (Strict)** (WAL PostgreSQL) | **Atómica por comando**: `upsertRagMcpTool` / `deleteRagMcpTool` idempotente tras verificar existencia y visibilidad en `mcp_nodes`. |

---

> [!NOTE]
> **Postcondición y Trazabilidad de Estereotipos**:
> - **`<<boundary>>`**: `RagCapabilitiesUI` y `Database`.
> - **`<<interface>>`**: `ICapabilityCommand`.
> - **`<<control>>`**: `AuthMiddleware`, `OwnershipMiddleware`, `control_ConfigurarCapacidadesRAG` (Facade y fabricación pura), `ManageToolCommand`, `ManageSkillCommand`, `ManagePromptCommand`, `AttachMcpCommand`, `SsrfProtectionProxy`, `SsrfValidator`, `EncryptedToolHeadersDecorator` y `CryptoService`.
> - **`<<entity>>`**: `User`, `RagNode`, `Tool`, `Skill`, `McpNode` y `RagMcpTool`.

---

## 6. Persistencia, Infraestructura y Recursos

- **Tablas y RPCs principales**:
  - Tablas: `rag_nodes` (`prompts` JSONB), `tools` (`headers_enc`, índice parcial `(rag_id) WHERE status = 'PROMOTED'`), `skills`, `mcp_nodes` y `rag_mcp_tools`.
  - RPCs / Funciones: `atomic_add_rag_prompt`, `atomic_remove_rag_prompt` (ambas con bloqueo `FOR UPDATE` por `promptId`).
  - Referencias de modelo de datos: [DER_02_Nodos_RAG_Config_Fuentes_Ingesta](../D_entidad_Relacion/DER_02_Nodos_RAG_Config_Fuentes_Ingesta.md), [DER_05_Servidores_MCP_Comunidad_Scripts_Discusiones](../D_entidad_Relacion/DER_05_Servidores_MCP_Comunidad_Scripts_Discusiones.md), [D_Entidad_Relacion](../D_entidad_Relacion/D_Entidad_Relacion.md).

- **Infraestructura y Recursos**:

| Capa / Servicio | Rol en CU03 | Parámetro / Restricción clave | Referencia |
| :--- | :--- | :--- | :--- |
| **Navegador (Edge)** | Formulario de configuración de Tools, Skills, Prompts y vinculación de MCPs comunitarios. | Nunca recibe `tools.headers_enc` ni secretos descifrados; `CreateRagContext` vacía `tools[].headers` a `""` antes de guardar borrador en `localStorage` (`D04`). | [01_Cliente_Navegador_Edge](../Recursos_hardware/01_Cliente_Navegador_Edge.md) |
| **Render Backend** | Ejecuta `AuthMiddleware`, `OwnershipMiddleware`, `SsrfProtectionProxy`, `EncryptedToolHeadersDecorator` y comandos. | Cifrado AES-256-GCM (`CryptoService`); bloqueo SSRF vía `ipaddr.js@2.2.0` (IPv4-mapped IPv6, NAT64 `64:ff9b::/96` no-unicast, ULA/link-local/CGNAT). | [03_Render_Backend_API_Workers](../Recursos_hardware/03_Render_Backend_API_Workers.md), [DS_Borde_HTTP_y_RateLimit](../diagramas_de_secuencia/DS_Borde_HTTP_y_RateLimit.md) |
| **Supabase PG** | Persiste capacidades y ejecuta mutaciones atómicas de prompts (`FOR UPDATE`). | Índice parcial `(rag_id) WHERE status = 'PROMOTED'` en `tools`; UUID estable `promptId`. | [06_Supabase_Cloud](../Recursos_hardware/06_Supabase_Cloud.md) |
