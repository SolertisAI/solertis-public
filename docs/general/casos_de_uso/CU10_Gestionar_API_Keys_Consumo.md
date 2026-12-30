relacionado con
- [D_CU](../D_CU.md)
- [CU_Actor_02_Consumidor_Agente](CU_Actor_02_Consumidor_Agente.md)
- [D_Clases_general](../D_Clases_general.md)
- [DER_01_Identidad_Billetera_PayPal](../D_entidad_Relacion/DER_01_Identidad_Billetera_PayPal.md)
- [DER_02_Nodos_RAG_Config_Fuentes_Ingesta](../D_entidad_Relacion/DER_02_Nodos_RAG_Config_Fuentes_Ingesta.md)
- [D_Entidad_Relacion](../D_entidad_Relacion/D_Entidad_Relacion.md)
- [CU11_Gateway_OpenAI_Compatible](CU11_Gateway_OpenAI_Compatible.md)
- [CU12_Consumir_RAG_Servidor_MCP](CU12_Consumir_RAG_Servidor_MCP.md)
- [Deudas_Tecnicas](../Deudas_Tecnicas.md)

# Arquitectura y Diseño CU10: Gestionar API Keys de Consumo

---

## 1. Ficha Funcional

| Campo | Especificación |
| :--- | :--- |
| **Objetivo** | Permitir a los usuarios emitir (*show-once*), listar de forma segura (solo por prefijo) y revocar lógicamente (*soft-revoke*) API Keys de consumo (`sk-rag-...`) asociadas a un `RagNode`, con protección anti-IDOR, cuotas, scopes, caché distribuida en Redis y auditoría persistente. |
| **Actores** | **Iniciador:** Consumidor o Creador autenticado (`[CU_Actor_02_Consumidor_Agente](CU_Actor_02_Consumidor_Agente.md)`) desde `ApiKeysPanelUI`.<br>**Secundarios:** `RedisCache` (Upstash), `CryptoService`, `Database`. |
| **Precondiciones** | 1. Usuario autenticado con JWT válido (`AuthMiddleware.requireAuth`).<br>2. Para emitir: el `RagNode` existe y es público (`visibility === 'public'`) o pertenece al usuario (`creator_id === userId`).<br>3. El usuario no ha superado la cuota máxima de keys activas para ese `(user_id, rag_id)`. |
| **Postcondiciones** | **Emisión:** key persistida como `api_key_hash` (SHA-256) + `api_key_prefix` y devuelta *show-once* en memoria, evento `API_KEY_CREATED` en `audit_logs`.<br>**Revocación:** `status = 'revoked'` + `revoked_at` en BD, clave invalidada inmediatamente en `RedisCache` (`del`) y evento `API_KEY_REVOKED` en `audit_logs`. |

### Flujo Principal
1. `ApiKeysPanelUI` solicita listar, emitir o revocar una API Key sobre `/api/rags/:id/keys` (o `/api/rags/:id/keys/:keyId`).
2. `AuthMiddleware.requireAuth` valida el JWT y delega en `control_GestionarApiKeysConsumo`.
3. En **emisión** (`POST`): la cadena `IApiKeyIssuanceGuard` ejecuta `RagAccessGuard` (anti-IDOR), `KeyQuotaGuard` (cuota activa) y `ScopeValidationGuard` (`name`, `scopes`, `rate_limit_rpm`, `expires_at`).
4. `ApiKeyFactory` genera `rawApiKey` (`sk-rag-...`), calcula su hash SHA-256 vía `CryptoService` (y cifra `provider_api_key` si aplica), y persiste a través de `DistributedApiKeyCacheProxy` $\to$ `ApiKeyRepository`.
5. `AuditLogService` registra `API_KEY_CREATED` y la respuesta `201 Created` devuelve `rawApiKey` una sola vez (*show-once*).
6. En **listado** (`GET`): retorna únicamente metadatos seguros y `api_key_prefix`.
7. En **revocación** (`DELETE`): valida pertenencia `(keyId, userId, ragId)`, ejecuta *soft-revoke* en BD, invalida `apikey:hash:<hash>` en `RedisCache` y audita `API_KEY_REVOKED`.

### Flujos Alternativos y Errores

| Escenario / Condición | Actor / Componente | Respuesta HTTP | Acción del Sistema |
| :--- | :--- | :---: | :--- |
| `scopes`, `rate_limit_rpm` o `expires_at` inválidos | `ScopeValidationGuard` | `400 Bad Request` | Rechaza la emisión antes de generar el secreto. |
| Token JWT ausente o inválido | `AuthMiddleware` | `401 Unauthorized` | Bloquea el acceso al panel de keys. |
| `RagNode` privado de otro creador (IDOR) | `RagAccessGuard` | `403 Forbidden` | Impide emitir keys sobre nodos privados ajenos. |
| `keyId` inexistente, ajena o de otro `ragId` | `ApiKeyRepository` | `404 Not Found` | Rechaza la revocación cruzada. |
| Cuota máxima de keys activas alcanzada | `KeyQuotaGuard` | `429 Too Many Requests` | Evita proliferación ilimitada de credenciales. |

### Reglas de Negocio Clave
- **Modelo *Show-Once*:** El valor plano `sk-rag-...` nunca se almacena en BD ni se vuelve a exponer en `GET`; solo se persiste `api_key_hash` (SHA-256) y `api_key_prefix`.
- **Invalidación distribuida inmediata:** Toda revocación ejecuta `softRevoke` y borra la entrada en `RedisCache` para evitar ventanas de 60 s de aceptación en otras réplicas.
- **Sin borrado físico:** `status = 'revoked'` preserva integridad referencial con `api_key_usage_logs` y `mcp_sessions`.
- **Precedencia de Identidad Sellada (Fase 1, 2026-12-30 — `D01`):** `control_GestionarApiKeysConsumo` estandarizado a precedencia `req.user?.id || req.user?.sub` sobre el objeto sellado de `authorize.js`, cerrando cualquier suplantación vía `user_metadata.sub`.

---

## 2. Contrato de Interfaz (API / Trigger)

| Aspecto | Detalle |
| :--- | :--- |
| **Endpoints HTTP** | `GET /api/rags/:id/keys` · `POST /api/rags/:id/keys` · `DELETE /api/rags/:id/keys/:keyId` |
| **Entrada Clave** | **Headers:** `Authorization: Bearer <JWT>`.<br>**Body (`POST`):** `{ name, scopes?, rate_limit_rpm?, expires_at?, provider_name?, provider_api_key? }`. |
| **Respuestas Esperadas** | `200 OK` (listado seguro por prefijo o confirmación de revocación) · `201 Created` (`{ ...savedKeySafe, api_key }` *show-once*) · `400 Bad Request` · `401 Unauthorized` · `403 Forbidden` · `404 Not Found` · `429 Too Many Requests`. |

---

## 3. Arquitectura y Patrones GoF

En este documento se presenta la arquitectura vigente implementada para el **Caso de Uso 10**, aplicando el patrón GRASP de **Fabricación Pura**, la arquitectura **BCE (Boundary-Control-Entity)**, los **Patrones de Diseño GoF (Gamma et al.)** y el contrato de autorización limpia definido en [D_CU](../D_CU.md) (autenticación JWT pura mediante `AuthMiddleware.requireAuth(req)`, sin jerarquía de roles RBAC; control de acceso por visibilidad/propiedad del nodo RAG y pertenencia `api_key.user_id === req.user.id`):
- **`<<boundary>>`**: Interfaz de gestión de credenciales (`ApiKeysPanelUI`), persistencia relacional (`Database`) y caché distribuida en Upstash Redis (`RedisCache`).
- **`<<control>>`**: Controlador de caso de uso de fabricación pura (`control_GestionarApiKeysConsumo`) actuando como **Facade**, middleware de autenticación JWT (`AuthMiddleware`), cadena de guardas de emisión (`RagAccessGuard`, `KeyQuotaGuard`, `ScopeValidationGuard`), fábrica criptográfica *show-once* (`ApiKeyFactory`), proxy de caché distribuida (`DistributedApiKeyCacheProxy`), repositorio (`ApiKeyRepository`), servicio criptográfico (`CryptoService`) y servicio de auditoría (`AuditLogService`).
- **`<<interface>>`**: Abstracciones `IApiKeyIssuanceGuard` e `IApiKeyStore`.
- **`<<entity>>`**: Entidades del dominio (`User`, `RagNode`, `ConsumerApiKey`, `AuditLog`).

### 3.1 Diagnóstico Histórico (Pre-Fase 4 — Ya Resuelto): Problemas de Mantenibilidad, Performance y Seguridad

> [!NOTE]
> **Estado resuelto (Post-Fase 4):** Los hallazgos de la tabla siguiente corresponden al **diagnóstico histórico pre-Fase 4** sobre el antiguo `controllers/RagChatController.js:234-280` y ya fueron resueltos. En la implementación vigente, `RagChatController.js` tiene solo 56 líneas y delega la gestión de API Keys en `controlGestionarApiKeysConsumo` (`control_GestionarApiKeysConsumo`).

La auditoría histórica pre-Fase 4 (`prototipo/backend/routes/rag.routes.js`, `controllers/RagChatController.js`, `services/ApiKeyService.js`, `repositories/ApiKeyRepository.js` y `middleware/openRagKeyAuth.js`) había evidenciado las siguientes deficiencias críticas que motivaron la refactorización:

| Dimensión | Evidencia Histórica (`archivo:línea`) | Problema Detectado (Pre-Fase 4, Resuelto) | Impacto Histórico |
| :--- | :--- | :--- | :--- |
| **Seguridad (IDOR Crítico)** | `controllers/RagChatController.js:234-257` | `createApiKey` tomaba `req.params.id` (`ragId`) y llamaba directamente a `ApiKeyRepository.createKey(userId, id, ...)` **sin validar** si el nodo RAG existía, ni si era público (`visibility === 'public'`) o pertenecía al usuario (`creator_id === userId`). | Cualquier usuario autenticado podía emitir una API Key vinculada a un nodo RAG privado ajeno y consumirlo vía `/v1` (`openRagKeyAuth.js:22-37`) o `/mcp/rags`. |
| **Seguridad (Scope de Ruta)** | `controllers/RagChatController.js:262-280` | `deleteApiKey` en `DELETE /api/rags/:id/keys/:keyId` (`rag.routes.js:362`) ignoraba `req.params.id` y borraba por `keyId` + `userId` sin comprobar coherencia con el `:id` de la ruta. | Inconsistencia de dominio y posible revocación cruzada entre nodos RAG distintos desde una ruta equivocada. |
| **Seguridad / Disponibilidad (Sin Cuota)** | `controllers/RagChatController.js:234-257`<br>`repositories/ApiKeyRepository.js:64-85` | No existía límite máximo de API keys activas por `(user_id, rag_id)`, ni validación de `scopes`, `rate_limit_rpm` ni `expires_at`. | Un actor podía generar miles de keys ilimitadas degradando la tabla y saturando la caché LRU (`max: 1000`). |
| **Seguridad / Performance (Caché Local sin Invalidación Distribuida)** | `repositories/ApiKeyRepository.js:22,115,129-130,168,172-174` | `apiKeyCache = new LRUCache({ max: 1000, ttl: 60 * 1000 })` vivía en la memoria local del proceso Node.js y `invalidateCache()` solo borraba la entrada en la instancia que atendía el `DELETE`. | En despliegues multi-instancia (Render/Railway), una API Key revocada seguía siendo aceptada hasta **60 segundos** por las demás réplicas en `/v1` y `/mcp/rags`. |
| **Seguridad / Performance (Fallback Legacy en Claro)** | `repositories/ApiKeyRepository.js:93,115,144-154` | `deleteKeyById` (L93, L115) y `findByApiKey` (L144-154) mantenían lectura/consulta sobre la columna heredada `api_key` en texto plano como fallback dual. | Superficie de exposición de secretos en claro en BD y doble round-trip a PostgreSQL en cada *cache miss* de una clave inválida. |
| **Mantenibilidad (Acoplamiento y Bypass de Servicio)** | `routes/rag.routes.js:350,356,362`<br>`controllers/RagChatController.js:211-280`<br>`services/ApiKeyService.js:1-36` | Los endpoints de API Keys vivían acoplados dentro del antiguo `RagChatController` (que mezclaba chat ReAct y escrow), haciendo `require()` inline de `ApiKeyRepository` y `lib/crypto`, puenteando por completo `ApiKeyService.js`. *(Resuelto: `RagChatController.js` actual tiene 56 líneas y delega en `controlGestionarApiKeysConsumo`.)* | Violación de SRP, código muerto/duplicado en `ApiKeyService.js` (DT11) y dificultad para testear o evolucionar reglas de emisión. |
| **Trazabilidad / Integridad (Borrado Físico sin Auditoría)** | `repositories/ApiKeyRepository.js:106-111` | `deleteKeyById` ejecutaba `DELETE` físico sobre `consumer_api_keys` sin *soft-revoke* (`status = 'revoked'`, `revoked_at`) y sin registrar eventos en `audit_logs` (DT7). | Pérdida de evidencia forense de creación/revocación y ruptura de integridad histórica con `api_key_usage_logs` y `mcp_sessions`. |

---

### 3.2 Alcance de la Refactorización (Pre-Fase 4 vs. Vigente)

| Aspecto | Estado Histórico (Pre-Fase 4) | Estado Vigente (Post-Fase 4) |
| :--- | :--- | :--- |
| **Orquestación y Rutas** | `GET/POST/DELETE /api/rags/:id/keys*` acoplados al antiguo `RagChatController`, puenteando `ApiKeyService`. | Controlador de fabricación pura **`control_GestionarApiKeysConsumo`** (Facade) desacoplado del chat RAG (`RagChatController.js` reducido a 56 líneas delegando en `controlGestionarApiKeysConsumo`). |
| **Autenticación y Anti-IDOR** | `authorize()` sin validar existencia, visibilidad ni propiedad del `RagNode`. | **`AuthMiddleware.requireAuth(req)`** (JWT puro, sin roles) + **`RagAccessGuard`** validando existencia del nodo y `visibility === 'public' \|\| creator_id === userId`. |
| **Cuotas y Gobernanza de Emisión** | Emisión ilimitada sin nombre, sin scopes, sin expiración ni límite de RPM. | Cadena **`IApiKeyIssuanceGuard`**: `RagAccessGuard` $\to$ `KeyQuotaGuard` (cuota activa por usuario/RAG) $\to$ `ScopeValidationGuard` (`name`, `scopes`, `rate_limit_rpm`, `expires_at`). |
| **Generación Criptográfica** | Lógica mezclada en `ApiKeyRepository.createKey` y el antiguo `RagChatController.createApiKey`. | **`ApiKeyFactory`** apoyado en **`CryptoService`** (`generateSecureToken`, `hashSha256`, `encrypt`), garantizando persistencia exclusiva de `api_key_hash` + `api_key_prefix` y entrega *show-once* en memoria. |
| **Caché y Revocación** | `LRUCache` local (TTL 60 s) + `DELETE` físico en BD sin invalidación distribuida. | **`DistributedApiKeyCacheProxy`** sobre **`RedisCache`** (Upstash Redis) + **soft-revoke** (`status = 'revoked'`, `revoked_at = now()`) con `del(hashKey)` inmediato y consistente en todas las réplicas. |
| **Lookup Legacy en Claro** | Doble query (`api_key_hash` y fallback `api_key` plano en `ApiKeyRepository.js:144-154`). | Lookup único y determinista por `api_key_hash` (SHA-256) + estado `status = 'active'` y no expirada, tras backfill y depuración controlada de la columna plana. |
| **Auditoría de Seguridad** | Sin registro en bitácora de emisión ni revocación. | Registro obligatorio vía **`AuditLogService.logEvent(...)`** en `audit_logs` (*append-only*) para `API_KEY_CREATED` y `API_KEY_REVOKED`. |

---

### 3.3 Patrones de Diseño GoF (Gamma) Aplicados

| Patrón GoF | Categoría | Responsabilidad arquitectónica que resuelve | Aplicación en la arquitectura actual |
| :--- | :--- | :--- | :--- |
| **Chain of Responsibility** | Comportamiento | El antiguo `RagChatController.createApiKey` carecía de validaciones previas (vulnerabilidad IDOR, ausencia de cuotas y de validación de scopes/expiración); agregarlas con condicionales anidados habría inflado el controlador. | **`IApiKeyIssuanceGuard`** encadena **`RagAccessGuard`** (anti-IDOR: existencia + visibilidad pública o propiedad del `RagNode`) $\to$ **`KeyQuotaGuard`** (cuota máxima de keys activas por usuario y RAG) $\to$ **`ScopeValidationGuard`** (validación de `name`, `scopes`, `rate_limit_rpm` y `expires_at`). Cualquier eslabón corta la ejecución con el código HTTP exacto (`404`/`403`/`429`/`400`). |
| **Proxy** | Estructural | El antiguo `ApiKeyRepository.js:22` acoplaba una caché `LRUCache` local a la capa de persistencia; al revocar una key, las demás instancias Node.js seguían aceptándola hasta 60 s después. | **`DistributedApiKeyCacheProxy`** implementa **`IApiKeyStore`** envolviendo a **`ApiKeyRepository`**. Intercepta `findActiveByHash` (usado por CU11/CU12) consultando `RedisCache`, e intercepta `revokeKey` para ejecutar `invalidateHash(apiKeyHash)` en Upstash Redis de forma inmediata tras el *soft-revoke*. |
| **Factory Method** | Creacional | La generación del token `sk-rag-<hex>`, el recorte de `api_key_prefix`, el cálculo SHA-256 y el cifrado opcional de `provider_api_key` estaban repartidos entre el antiguo `RagChatController.js:247-248` y `ApiKeyRepository.js:66-84`. | **`ApiKeyFactory`** encapsula `createShowOnceKey(userId, ragId, keyRequestDto)` apoyándose en **`CryptoService`** (`generateSecureToken`, `hashSha256`, `encrypt`), retornando la entidad **`ConsumerApiKey`** lista para persistir (sin texto plano) junto con el token `rawApiKey` *show-once* exclusivamente en memoria. |
| **Facade** | Estructural | Las rutas de gestión de keys estaban incrustadas en el antiguo `RagChatController` y coordinaban manualmente repositorios y criptografía sin pasar por `ApiKeyService`. | **`control_GestionarApiKeysConsumo`** (Fabricación Pura GRASP) actúa como **Fachada** única para `listarApiKeys`, `emitirApiKey` y `revocarApiKey`, orquestando la cadena de guardas, la fábrica, el proxy de caché distribuida y `AuditLogService`. |

---

## 4. Diagrama de Clases

El diagrama mantiene una correspondencia estricta 1 a 1 con todos los participantes y métodos invocados en el diagrama de secuencia.

```mermaid
classDiagram
    class ApiKeysPanelUI {
        <<boundary>>
        +solicitarListadoKeys(ragId)
        +solicitarEmisionKey(ragId, keyRequestDto)
        +mostrarKeyShowOnce(createdKeyDto)
        +solicitarRevocacionKey(ragId, keyId)
        +mostrarConfirmacionRevocacion(keyId)
        +mostrarError(statusCode, message)
    }

    class Database {
        <<boundary>>
        +findRagNodeById(ragId)
        +countActiveKeysByUserAndRag(userId, ragId)
        +findActiveKeysByUserAndRag(userId, ragId)
        +insertConsumerApiKey(keyRecord)
        +findKeyByIdAndRag(keyId, ragId)
        +softRevokeConsumerApiKey(keyId, userId, ragId, revokedAt)
        +findKeyByHash(apiKeyHash)
        +insertAuditLog(auditRecord)
    }

    class RedisCache {
        <<boundary>>
        +get(cacheKey)
        +setEx(cacheKey, ttlSeconds, payload)
        +del(cacheKey)
    }

    class AuthMiddleware {
        <<control>>
        +requireAuth(req)
    }

    %% Patrón Facade + Fabricación Pura (GRASP)
    class control_GestionarApiKeysConsumo {
        <<control>>
        -String userId
        -String ragId
        -String targetKeyId
        -String keyHashToInvalidate
        -Object issuancePayload
        -IApiKeyIssuanceGuard issuanceGuardChain
        -IApiKeyStore apiKeyStore
        -ApiKeyFactory apiKeyFactory
        -AuditLogService auditLogService
        +listarApiKeys(userId, ragId)
        +emitirApiKey(userId, ragId, keyRequestDto, ipAddress)
        +revocarApiKey(userId, ragId, keyId, ipAddress)
    }

    %% Patrón Chain of Responsibility para Guardas de Emisión
    class IApiKeyIssuanceGuard {
        <<interface>>
        +setNext(guard)
        +validate(context)
    }

    class RagAccessGuard {
        <<control>>
        -IApiKeyIssuanceGuard nextGuard
        +setNext(guard)
        +validate(context)
        +verifyRagVisibilityOrOwnership(ragNode, userId)
    }

    class KeyQuotaGuard {
        <<control>>
        -IApiKeyIssuanceGuard nextGuard
        -Integer maxKeysPerRag
        +setNext(guard)
        +validate(context)
    }

    class ScopeValidationGuard {
        <<control>>
        -IApiKeyIssuanceGuard nextGuard
        +setNext(guard)
        +validate(context)
    }

    %% Patrón Factory Method para Emisión Show-Once
    class ApiKeyFactory {
        <<control>>
        +createShowOnceKey(userId, ragId, keyRequestDto)
    }

    class CryptoService {
        <<control>>
        +generateSecureToken(bytes)
        +hashSha256(value)
        +encrypt(plaintext)
    }

    %% Patrón Proxy para Caché Distribuida con Invalidación al Revocar
    class IApiKeyStore {
        <<interface>>
        +listSafeByUserAndRag(userId, ragId)
        +saveKey(consumerApiKey)
        +revokeKey(keyId, userId, ragId)
        +findActiveByHash(apiKeyHash)
    }

    class DistributedApiKeyCacheProxy {
        <<control>>
        -IApiKeyStore repository
        -RedisCache redisCache
        -Integer ttlSeconds
        +listSafeByUserAndRag(userId, ragId)
        +saveKey(consumerApiKey)
        +revokeKey(keyId, userId, ragId)
        +findActiveByHash(apiKeyHash)
        +invalidateHash(apiKeyHash)
    }

    class ApiKeyRepository {
        <<control>>
        +listSafeByUserAndRag(userId, ragId)
        +saveKey(consumerApiKey)
        +revokeKey(keyId, userId, ragId)
        +findActiveByHash(apiKeyHash)
        +countActiveByUserAndRag(userId, ragId)
    }

    class AuditLogService {
        <<control>>
        +logEvent(userId, action, resourceId, ipAddress, metadata)
    }

    %% Entidades del Dominio
    class User {
        <<entity>>
        +UUID id
        +String username
        +String email
        +String preferred_role
        +new(data)
    }

    class RagNode {
        <<entity>>
        +String id
        +UUID creator_id
        +String title
        +String visibility
        +String status
        +new(data)
        +findById(ragId)
    }

    class ConsumerApiKey {
        <<entity>>
        +UUID id
        +UUID user_id
        +String rag_id
        +String name
        +String api_key_prefix
        +String api_key_hash
        +String provider_name
        +String provider_api_key_encrypted
        +String status
        +List~String~ scopes
        +Integer rate_limit_rpm
        +DateTime last_used_at
        +DateTime expires_at
        +DateTime revoked_at
        +DateTime created_at
        +new(data)
        +countActiveByUserAndRag(userId, ragId)
        +listSafeByUserAndRag(userId, ragId)
        +create(keyRecord)
        +findByIdAndRag(keyId, ragId)
        +softRevoke(keyId, userId, ragId, revokedAt)
        +findActiveByHash(apiKeyHash)
    }

    class AuditLog {
        <<entity>>
        +UUID id
        +UUID user_id
        +String action
        +String resource_id
        +String ip_address
        +JSONB metadata
        +DateTime created_at
        +new(data)
        +create(auditRecord)
    }

    %% Relaciones de entrada y Fachada
    ApiKeysPanelUI ..> AuthMiddleware : envia_jwt_bearer
    AuthMiddleware ..> control_GestionarApiKeysConsumo : autoriza_y_delega
    control_GestionarApiKeysConsumo ..> User : opera_en_nombre_de

    %% Relaciones Chain of Responsibility
    control_GestionarApiKeysConsumo --> IApiKeyIssuanceGuard : valida_emision
    IApiKeyIssuanceGuard <|.. RagAccessGuard
    IApiKeyIssuanceGuard <|.. KeyQuotaGuard
    IApiKeyIssuanceGuard <|.. ScopeValidationGuard
    RagAccessGuard ..> RagNode : verifica_visibilidad_o_propiedad
    RagNode ..> Database : consulta_nodo_rag
    KeyQuotaGuard ..> ApiKeyRepository : cuenta_keys_activas

    %% Relaciones Factory Method + CryptoService
    control_GestionarApiKeysConsumo ..> ApiKeyFactory : genera_key_show_once
    ApiKeyFactory ..> CryptoService : genera_hash_y_cifra
    ApiKeyFactory ..> ConsumerApiKey : construye_entidad

    %% Relaciones Proxy + Repository + Boundaries
    control_GestionarApiKeysConsumo --> IApiKeyStore : persiste_lista_y_revoca
    IApiKeyStore <|.. DistributedApiKeyCacheProxy
    IApiKeyStore <|.. ApiKeyRepository
    DistributedApiKeyCacheProxy o-- IApiKeyStore : delega_persistencia
    DistributedApiKeyCacheProxy ..> RedisCache : lee_e_invalida_hash
    ApiKeyRepository ..> ConsumerApiKey : delega_persistencia_y_mapea
    ConsumerApiKey ..> Database : ejecuta_queries

    %% Relaciones Auditoría
    control_GestionarApiKeysConsumo ..> AuditLogService : registra_eventos
    AuditLogService ..> AuditLog : crea_registro
    AuditLog ..> Database : persiste_auditoria
    User ..> Database : persiste_identidad

    %% Relaciones estructurales entre Entidades
    User "1" -- "*" ConsumerApiKey : posee
    RagNode "1" -- "*" ConsumerApiKey : autoriza_consumo
    User "1" -- "*" RagNode : crea
    User "1" -- "*" AuditLog : origina_evento
```

---

## 5. Diagrama de Secuencia

El diagrama cubre los tres flujos del CU10 con entradas y salidas explícitas: **emisión *show-once*** (con cadena anti-IDOR, cuota y scopes), **listado seguro por prefijo** y **revocación lógica con invalidación distribuida en Redis**.

```mermaid
sequenceDiagram
    autonumber
    actor UI as "«boundary»<br/>ApiKeysPanelUI"
    participant AuthMW as "«control»<br/>AuthMiddleware"
    participant Ctrl as "«control»<br/>control_GestionarApiKeysConsumo"
    participant RagGuard as "«control»<br/>RagAccessGuard"
    participant QuotaGuard as "«control»<br/>KeyQuotaGuard"
    participant ScopeGuard as "«control»<br/>ScopeValidationGuard"
    participant Factory as "«control»<br/>ApiKeyFactory"
    participant Crypto as "«control»<br/>CryptoService"
    participant Proxy as "«control»<br/>DistributedApiKeyCacheProxy"
    participant Repo as "«control»<br/>ApiKeyRepository"
    participant Audit as "«control»<br/>AuditLogService"
    participant RagEnt as "«entity»<br/>RagNode"
    participant KeyEnt as "«entity»<br/>ConsumerApiKey"
    participant AuditEnt as "«entity»<br/>AuditLog"
    participant DB as "«boundary»<br/>Database"
    participant Redis as "«boundary»<br/>RedisCache"

    %% ===== FLUJO 1: EMISIÓN SHOW-ONCE CON CHAIN OF RESPONSIBILITY + FACTORY =====
    rect rgb(240, 248, 255)
        Note over UI,Redis: Flujo 1 — POST /api/rags/:id/keys (Emisión show-once + Anti-IDOR + Cuota + Auditoría)
        UI->>UI: solicitarEmisionKey(ragId, keyRequestDto { name, scopes, rate_limit_rpm, expires_at })
        UI->>AuthMW: requireAuth(req { Authorization: Bearer JWT })
        AuthMW->>Ctrl: emitirApiKey(userId, ragId, keyRequestDto, ipAddress)

        %% Chain of Responsibility
        Ctrl->>RagGuard: validate({ userId, ragId, keyRequestDto })
        RagGuard->>RagEnt: findById(ragId)
        RagEnt->>DB: findRagNodeById(ragId)
        DB-->>RagEnt: ragRow { id, creator_id, visibility, status }
        RagEnt->>RagEnt: new(ragRow)
        RagEnt-->>RagGuard: ragNode
        RagGuard->>RagGuard: verifyRagVisibilityOrOwnership(ragNode, userId)
        alt Nodo inexistente o privado de otro creador (Anti-IDOR)
            RagGuard-->>Ctrl: Error 404 / 403 Forbidden
            Ctrl-->>UI: mostrarError(403, "Sin acceso al nodo RAG")
        else Acceso autorizado
            RagGuard->>QuotaGuard: validate({ userId, ragId, keyRequestDto })
            QuotaGuard->>Repo: countActiveByUserAndRag(userId, ragId)
            Repo->>KeyEnt: countActiveByUserAndRag(userId, ragId)
            KeyEnt->>DB: countActiveKeysByUserAndRag(userId, ragId)
            DB-->>KeyEnt: activeCount
            KeyEnt-->>Repo: activeCount
            Repo-->>QuotaGuard: activeCount
            alt activeCount >= maxKeysPerRag
                QuotaGuard-->>Ctrl: Error 429 Quota Exceeded
                Ctrl-->>UI: mostrarError(429, "Límite de API Keys activas alcanzado")
            else Dentro de cuota
                QuotaGuard->>ScopeGuard: validate({ userId, ragId, keyRequestDto })
                ScopeGuard-->>Ctrl: validationOk { normalizedScopes, rateLimitRpm, expiresAt }

                %% Factory Method + CryptoService
                Ctrl->>Factory: createShowOnceKey(userId, ragId, keyRequestDto)
                Factory->>Crypto: generateSecureToken(24)
                Crypto-->>Factory: rawApiKey ("sk-rag-<48hex>")
                Factory->>Crypto: hashSha256(rawApiKey)
                Crypto-->>Factory: apiKeyHash (64 hex)
                opt keyRequestDto.provider_api_key presente
                    Factory->>Crypto: encrypt(provider_api_key)
                    Crypto-->>Factory: providerApiKeyEncrypted
                end
                Factory->>KeyEnt: new(keyRecord)
                KeyEnt-->>Factory: consumerApiKey
                Factory-->>Ctrl: { consumerApiKey (sin texto plano), rawApiKey }

                %% Persistencia vía Proxy -> Repo -> KeyEnt -> DB
                Ctrl->>Proxy: saveKey(consumerApiKey)
                Proxy->>Repo: saveKey(consumerApiKey)
                Repo->>KeyEnt: create(consumerApiKey)
                KeyEnt->>DB: insertConsumerApiKey(keyRecord)
                DB-->>KeyEnt: savedRow
                KeyEnt->>KeyEnt: new(savedRow)
                KeyEnt-->>Repo: savedKeySafe { id, name, api_key_prefix, status, scopes, rate_limit_rpm, expires_at, created_at }
                Repo-->>Proxy: savedKeySafe
                Proxy-->>Ctrl: savedKeySafe

                %% Auditoría
                Ctrl->>Audit: logEvent(userId, "API_KEY_CREATED", savedKeySafe.id, ipAddress, { ragId, prefix, scopes })
                Audit->>AuditEnt: create(auditRecord)
                AuditEnt->>DB: insertAuditLog(auditRecord)
                DB-->>AuditEnt: auditRow
                AuditEnt->>AuditEnt: new(auditRow)
                AuditEnt-->>Audit: auditLog
                Audit-->>Ctrl: auditId

                %% Respuesta Show-Once
                Ctrl-->>UI: 201 Created { ...savedKeySafe, api_key: rawApiKey }
                UI->>UI: mostrarKeyShowOnce(createdKeyDto)
            end
        end
    end

    %% ===== FLUJO 2: LISTADO SEGURO POR PREFIJO =====
    rect rgb(245, 255, 245)
        Note over UI,DB: Flujo 2 — GET /api/rags/:id/keys (Listado seguro por prefijo, nunca valor plano ni hash)
        UI->>UI: solicitarListadoKeys(ragId)
        UI->>AuthMW: requireAuth(req { Authorization: Bearer JWT })
        AuthMW->>Ctrl: listarApiKeys(userId, ragId)
        Ctrl->>Proxy: listSafeByUserAndRag(userId, ragId)
        Proxy->>Repo: listSafeByUserAndRag(userId, ragId)
        Repo->>KeyEnt: listSafeByUserAndRag(userId, ragId)
        KeyEnt->>DB: findActiveKeysByUserAndRag(userId, ragId)
        DB-->>KeyEnt: keyRows[]
        KeyEnt->>KeyEnt: new(keyRows[])
        KeyEnt-->>Repo: safeKeys[] [{ id, name, api_key_prefix, status, scopes, rate_limit_rpm, last_used_at, expires_at }]
        Repo-->>Proxy: safeKeys[]
        Proxy-->>Ctrl: safeKeys[]
        Ctrl-->>UI: 200 OK { data: safeKeys[] }
    end

    %% ===== FLUJO 3: REVOCACIÓN LÓGICA + INVALIDACIÓN DISTRIBUIDA EN REDIS =====
    rect rgb(255, 248, 240)
        Note over UI,Redis: Flujo 3 — DELETE /api/rags/:id/keys/:keyId (Soft-revoke + Invalidación inmediata en Redis)
        UI->>UI: solicitarRevocacionKey(ragId, keyId)
        UI->>AuthMW: requireAuth(req { Authorization: Bearer JWT })
        AuthMW->>Ctrl: revocarApiKey(userId, ragId, keyId, ipAddress)
        Ctrl->>Proxy: revokeKey(keyId, userId, ragId)
        Proxy->>Repo: revokeKey(keyId, userId, ragId)
        Repo->>KeyEnt: findByIdAndRag(keyId, ragId)
        KeyEnt->>DB: findKeyByIdAndRag(keyId, ragId)
        DB-->>KeyEnt: keyRow { id, user_id, rag_id, api_key_hash, status }
        KeyEnt->>KeyEnt: new(keyRow)
        KeyEnt-->>Repo: existingKey
        alt No existe o existingKey.user_id !== userId
            Repo-->>Proxy: Error 404 Not Found
            Proxy-->>Ctrl: Error 404 Not Found
            Ctrl-->>UI: mostrarError(404, "API Key no encontrada o no pertenece al usuario")
        else Pertenece al usuario y al RAG
            Repo->>KeyEnt: softRevoke(keyId, userId, ragId, revokedAt)
            KeyEnt->>DB: softRevokeConsumerApiKey(keyId, userId, ragId, revokedAt)
            DB-->>KeyEnt: revokedRow
            KeyEnt->>KeyEnt: new(revokedRow)
            KeyEnt-->>Repo: revokedKey { id, api_key_hash, status: "revoked", revoked_at }
            Repo-->>Proxy: revokedKey
            Proxy->>Proxy: invalidateHash(revokedKey.api_key_hash)
            Proxy->>Redis: del("apikey:hash:" + revokedKey.api_key_hash)
            Redis-->>Proxy: 1 (invalidated)
            Proxy-->>Ctrl: revokedKey
            Ctrl->>Audit: logEvent(userId, "API_KEY_REVOKED", keyId, ipAddress, { ragId, revokedAt })
            Audit->>AuditEnt: create(auditRecord)
            AuditEnt->>DB: insertAuditLog(auditRecord)
            DB-->>AuditEnt: auditRow
            AuditEnt->>AuditEnt: new(auditRow)
            AuditEnt-->>Audit: auditLog
            Audit-->>Ctrl: auditId
            Ctrl-->>UI: 200 OK { id: keyId, status: "revoked", revoked_at }
            UI->>UI: mostrarConfirmacionRevocacion(keyId)
        end
    end
```

### 5.1 Niveles de Seguridad Transaccional (ACID y Cerramiento)

| Transacción / Operación | Cerramiento (*Locking*) | Aislamiento (ANSI SQL) | Consistencia | Durabilidad | Atomicidad |
| :--- | :--- | :--- | :--- | :--- | :--- |
| **Emisión *show-once* de API Key (`POST /api/rags/:id/keys`)** | Nivel de **fila** (`UNIQUE` sobre `api_key_hash` en `consumer_api_keys`) | **Read Committed** (default PostgreSQL) | **Fuerte (Strong)** | **Síncrona / Estricta (Strict)** | Inserción atómica en `consumer_api_keys` guardando únicamente hash SHA-256 (`api_key_hash`), `api_key_prefix` y `provider_api_key_encrypted` (nunca secreto en claro), tras validar `RagAccessGuard`, `KeyQuotaGuard` y `ScopeValidationGuard`. |
| **Revocación lógica (*soft-revoke*) en BD** | Nivel de **fila** (`UPDATE` acotado por `(id, user_id, rag_id)` en `consumer_api_keys`) | **Read Committed** (default PostgreSQL) | **Fuerte (Strong)** | **Síncrona / Estricta (Strict)** | `softRevokeConsumerApiKey` actualiza `status = 'revoked'` y `revoked_at` en una sola sentencia ACID, preservando integridad referencial con `api_key_usage_logs` y `mcp_sessions`. |
| **Invalidación distribuida y caché de lookup en Redis** | **Sin bloqueo BD** (operaciones atómicas `GET`/`SETEX`/`DEL` sobre `apikey:hash:<hash>` en Upstash Redis + **micro-caché L1 de `10s`** en `RedisCache`) | N/A (Redis + L1 RAM) | **Eventual (Eventual)** (TTL 60 s en Redis, L1 `10s` con allowlist; invalidación sincrónica `0 ms` en `revokeKey()` sobre la topología actual de instancia única, y ventana eventual máxima `<= 10s` si se escala a $\ge 2$ réplicas) | **En Memoria (No Durability)** | `DistributedApiKeyCacheProxy.invalidateHash` ejecuta `RedisCache.del("apikey:hash:" + apiKeyHash)` tras el *soft-revoke*, limpiando sincrónicamente L1 y Redis. |
| **Auditoría *append-only* (`API_KEY_CREATED` / `API_KEY_REVOKED`)** | Nivel de **fila** (`INSERT` en `audit_logs`) | **Read Committed** (default PostgreSQL) | **Fuerte (Strong)** | **Síncrona / Estricta (Strict)** | `AuditLogService.logEvent` inserta un registro inmutable por operación de emisión o revocación en `audit_logs`. |

---

> [!NOTE]
> **Postcondición y Trazabilidad de Estereotipos**:
> - **`<<boundary>>`**: `ApiKeysPanelUI`, `Database`, `RedisCache`.
> - **`<<interface>>`**: `IApiKeyIssuanceGuard`, `IApiKeyStore`.
> - **`<<control>>`**: `control_GestionarApiKeysConsumo` (Facade y fabricación pura), `AuthMiddleware`, `RagAccessGuard`, `KeyQuotaGuard`, `ScopeValidationGuard`, `ApiKeyFactory`, `CryptoService`, `DistributedApiKeyCacheProxy`, `ApiKeyRepository`, `AuditLogService`.
> - **`<<entity>>`**: `User`, `RagNode`, `ConsumerApiKey`, `AuditLog`.

---

## 6. Persistencia, Infraestructura y Recursos

### 6.1 Tablas y RPCs Afectadas
- **Tablas:** `consumer_api_keys` (emisión con `api_key_hash` + `api_key_prefix`, listado seguro y *soft-revoke* con `status = 'revoked'`), `rag_nodes` (verificación anti-IDOR de visibilidad/propiedad), `users`, `audit_logs` (registro *append-only* de `API_KEY_CREATED` y `API_KEY_REVOKED`).
- **Modelos relacionados:** [DER_01_Identidad_Billetera_PayPal](../D_entidad_Relacion/DER_01_Identidad_Billetera_PayPal.md), [DER_02_Nodos_RAG_Config_Fuentes_Ingesta](../D_entidad_Relacion/DER_02_Nodos_RAG_Config_Fuentes_Ingesta.md) y [D_Entidad_Relacion](../D_entidad_Relacion/D_Entidad_Relacion.md).

### 6.2 Infraestructura y Nodos de Hardware

| Nodo de Hardware | Rol en CU10 | Parámetro / Restricción Clave |
| :--- | :--- | :--- |
| **[01_Cliente_Navegador_Edge](../Recursos_hardware/01_Cliente_Navegador_Edge.md)** | `ApiKeysPanelUI` solicita emisión, muestra el secreto *show-once* y gestiona revocaciones. | El token plano nunca se vuelve a consultar tras cerrarse el modal. |
| **[02_Vercel_Edge_CDN](../Recursos_hardware/02_Vercel_Edge_CDN.md)** | Sirve la SPA y proxifica `/api/rags/:id/keys*`. | Tráfico ligero JSON bajo HTTPS. |
| **[03_Render_Backend_API_Workers](../Recursos_hardware/03_Render_Backend_API_Workers.md)** | Ejecuta `control_GestionarApiKeysConsumo`, `ApiKeyFactory` (SHA-256 + AES-256-GCM) y guardas. | Sin caché local aislada; delega estado de invalidación a Redis. |
| **[05_Upstash_Redis](../Recursos_hardware/05_Upstash_Redis.md)** | `DistributedApiKeyCacheProxy` aprovecha la **micro-caché L1 (`10s`)** para `apikey:hash:<hash>` e invalida Redis + L1 al revocar. | `del(...)` sincrónico (`0 ms` en instancia única; `<= 10s` eventual al escalar a $\ge 2$ réplicas) para consistencia en CU11/CU12. |
| **[06_Supabase_Cloud](../Recursos_hardware/06_Supabase_Cloud.md)** | Persiste `consumer_api_keys`, valida `rag_nodes` y registra `audit_logs`. | Lookup único y determinista por `api_key_hash` (sin fallback plano). |

- **Flujos transversales:** [DS_Borde_HTTP_y_RateLimit](../diagramas_de_secuencia/DS_Borde_HTTP_y_RateLimit.md) (`ipPreLimiter` + `AuthMiddleware.requireAuth`).
