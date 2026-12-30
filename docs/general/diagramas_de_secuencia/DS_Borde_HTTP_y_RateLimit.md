## Diagrama de Secuencia 3: Borde HTTP, Rate Limiting, Autenticación y Autorización

Este diagrama transversal ilustra la cadena real de seguridad y control de tráfico en el borde HTTP de Solertis: logging estructurado con `pinoHttp` en `backend/index.js` (**silenciando `/health` y `/`** mediante `autoLogging.ignore`), **tiering de `express.json`** (parser **`5mb`** montado únicamente en las 5 rutas `POST` de carga: `/api/rags`, `/api/rags/analyze-ingestion`, `/api/rags/:id/ingest/edge-chunks`, `/api/rags/:id/sources` y `/api/rags/:id/notebooks` **antes** del parser global **`1mb`**; `express.raw` preservado en `/api/paypal/webhook`), **protección CSRF de origen (`csrfOriginGuard.js`, Fase 3 + alineación Fase 4)** con kill-switch `CSRF_ORIGIN_GUARD_ENABLED=false` (exime `/api/paypal/webhook`, `Authorization: Bearer` [incluido `Bearer sk-rag-` alineado con `extractJwtToken`], `X-API-Key` y peticiones sin cookie), pre-filtrado en memoria por IP (`ipPreLimiter`, `300 req/min`, 0 comandos Upstash), rate limiting por ruta en Upstash Redis mediante `redisCache` (`ioredis` con script Lua atómico `INCR` + `EXPIRE` solo si `count === 1` retornando un `Number` y fallback en memoria acotado vía **`backend/lib/boundedLruMap.js`**: `RateLimiter` máx. `5000` entradas con TTL `26h` sin `setTimeout` por request; `openRagKeyAuth`/`mcpRagAuth` máx. `1000`; `ajvCache` máx. `250`; **`inferenceContextCache.js`** RAM-only máx. `200`, TTL `30s`, CERO Redis `*_enc`; incluye `createAdminDepositLimiter()` de `10 req / 15 min` por usuario `u:${req.user?.id || req.ip}` con prefijo `admin-deposit` en `POST /api/wallet/deposit`), intercambio de sesión `POST /api/auth/session` (`400` sintáctico + `401` `getUser` + `Max-Age` clamped `[60s, 86400s]`), **bifurcación estricta de validación JWT (Fase 4 Final)**:
- **Rutas estándar / opcionales (`authorize()` / `extractOptionalUserId()`):** usan la **micro-caché JWT `<= 30s` en RAM acotada** (`authHelpers.js`, `authorize.js`, `securityHelpers.js`, `maxSize: 2000`, exige `exp` numérico futuro, índice secundario `userId -> Set<tokenHash>` y revocación inmediata vía `invalidateJwtToken` en `DELETE /api/auth/session` e `invalidateJwtUser` en `DeleteAccountGdprCommand`), sellando `req.user = { id, sub, email, metadata }` sin spread de `user_metadata` y devolviendo `"Error interno al validar token"` en HTTP 500.
- **Rutas administrativas (`AdminAuthProxy.requireAdminRole()` en `/api/admin/*`, `POST /api/wallet/deposit`, `/api/admin/queues/*`):** **EXCLUYEN estrictamente la micro-caché JWT** — siempre validan **en vivo contra Supabase Auth / GoTrue + `jwtPayload?.aal === 'aal2'` + consulta directa a `admin_roles`**.

Además aplica validación de `creator_id` (`requireCreator` y precedencia `req.user?.id || req.user?.sub`), verificación de propiedad del recurso (`verifyOwnership()`, `403 Forbidden`), verificación oficial de webhooks PayPal en `PayPalService` (`/v1/notifications/verify-webhook-signature`, rechaza `HS256` en producción) + `PayPalPaymentProcessor` fail-closed en producción y `USD` estricto, validación estructural PNG/JPEG/WebP en `AvatarService` (`400 INVALID_IMAGE_STRUCTURE`), y cierre ordenado de streams SSE activos (`ChatStreamSubject.closeAllActiveStreams` y `SSEStreamStrategy.closeAllActiveStreams`) en `SIGTERM`/`SIGINT` antes de drenar workers.

```mermaid
sequenceDiagram
    autonumber
    actor Client as Cliente (Web / SDK / Admin)
    participant Express as "«boundary»<br/>index.js (pinoHttp + Body + CSRF)"
    participant PreLim as "«boundary»<br/>ipPreLimiter (Memoria)"
    participant RouteLim as "«control»<br/>Rate Limiter de Ruta"
    participant Auth as "«control»<br/>authorize()"
    participant Guard as "«control»<br/>requireCreator / verifyOwnership / AdminAuthProxy"
    participant BCE as "«control»<br/>Controlador BCE"
    participant Redis as "«boundary»<br/>Upstash Redis (redisCache)"
    participant LRU as "«boundary»<br/>boundedLruMap (Memoria)"
    participant GoTrue as "«boundary»<br/>Supabase Auth (GoTrue)"

    Client->>Express: HTTP Request (IP + Ruta + Bearer JWT / Cookie solertis_session)
    Note over Express: pinoHttp: autoLogging.ignore silencia /health y /
    alt POST en 5 rutas exactas (/api/rags, /analyze-ingestion, /:id/ingest/edge-chunks, /:id/sources, /:id/notebooks)
        Express->>Express: express.json({ limit: "5mb" }) [montado ANTES del global]
    else Resto de rutas (excepto /api/paypal/webhook que usa express.raw)
        Express->>Express: express.json({ limit: "1mb" }) [límite global endurecido]
    end
    Express->>Express: csrfOriginGuard.js (kill-switch CSRF_ORIGIN_GUARD_ENABLED=false)<br/>Exime /api/paypal/webhook, Bearer (incl. sk-rag-), X-API-Key y no-cookie
    Express->>PreLim: Request parseado, validado CSRF y acotado
    PreLim->>PreLim: Verifica contador en memoria (límite 300 req/min por IP, 0 comandos Upstash)
    alt Excede 300 req/min por IP
        PreLim-->>Client: 429 Too Many Requests (bloqueo local, sin consumo Redis)
    else Dentro del límite IP
        PreLim->>RouteLim: Pasa al Rate Limiter de ruta
        alt Redis disponible
            RouteLim->>Redis: incrementWindowAtomic(key, windowSec) [Script Lua: INCR + EXPIRE si count === 1]
            Redis-->>RouteLim: count (Number)
        else Redis no disponible / timeout
            RouteLim->>LRU: Incrementa ventana en boundedLruMap (max 5000, TTL 26h, sin setTimeout/req)
            LRU-->>RouteLim: count (Number)
        end

        alt Excede cuota de la ruta
            RouteLim-->>Client: 429 Too Many Requests
        else Cuota válida
            alt Ruta de webhook PayPal (POST /api/paypal/webhook)
                RouteLim->>BCE: PayPalService.verifyWebhookSignature (/v1/notifications/verify-webhook-signature; rechaza HS256 en prod)
                Note over BCE: PayPalPaymentProcessor fail-closed en prod + moneda USD estricta
                BCE-->>Client: 200 OK / 400 / 401
            else Ruta de intercambio de sesión (POST /api/auth/session)
                RouteLim->>GoTrue: 400 sintáctico -> 401 getUser() -> Cookie HttpOnly Max-Age [60s, 86400s]
                GoTrue-->>Client: 200 Set-Cookie / 400 / 401
            else Ruta administrativa (/api/admin/* — directo a AdminAuthProxy sin authorize())
                RouteLim->>Guard: AdminAuthProxy.requireAdminRole() -> verifyRbacAndMfa() [SIN micro-caché JWT]
                Guard->>GoTrue: SIEMPRE LIVE: getUser() + jwtPayload?.aal === 'aal2' + consulta admin_roles
                alt JWT inválido / ausente
                    Guard-->>Client: 401 Unauthorized
                else Sin rol admin o falta MFA AAL2
                    Guard-->>Client: 403 Forbidden (MFA_REQUIRED / FORBIDDEN)
                else Admin verificado (DLQ /api/admin/queues/* exige SUPER_ADMIN + audit_logs)
                    Guard->>BCE: Invoca Controlador BCE (req.adminUser)
                    BCE-->>Client: Respuesta HTTP (200 / 201 / 202)
                end
            else Rutas estándar / opcionales (authorize() / extractOptionalUserId() — con micro-caché JWT <= 30s)
                RouteLim->>Auth: Verifica token JWT (Authorization Bearer o Cookie solertis_session)
                Auth->>LRU: Consulta micro-caché JWT RAM (max 2000, TTL <= 30s, exp numérico futuro)
                alt Hit válido en micro-caché JWT
                    LRU-->>Auth: Usuario cacheado (sin round-trip a GoTrue)
                else Miss o expirado (o revocado vía invalidateJwtToken / invalidateJwtUser)
                    LRU-->>Auth: Cache Miss
                    Auth->>GoTrue: Valida firma / sesión JWT en vivo (getUser)
                    alt JWT válido
                        GoTrue-->>Auth: Contexto de usuario autenticado
                        Auth->>LRU: Guarda en caché + índice secundario userId -> Set<tokenHash>
                    end
                end
                alt JWT ausente, expirado o inválido
                    Auth-->>Client: 401 Unauthorized (o anónimo en extractOptionalUserId)
                else Error interno al validar token
                    Auth-->>Client: 500 {"error": "Error interno al validar token"}
                else JWT válido (req.user sellado sin spread de user_metadata)
                    Auth->>Auth: Sella req.user = { id, sub, email, metadata }
                    Auth->>Guard: Evalúa guardias de ruta
                    alt Ruta con requireCreator (ej. POST /api/rags)
                        Guard->>Guard: requireCreator: verifica req.user?.id || req.user?.sub y asigna req.creator_id
                        Note over Guard: Precedencia estandarizada req.user?.id || req.user?.sub (anti-IDOR D01). Si falta identidad devuelve 401 (MISSING_CREATOR_ID)
                    else Ruta de propietario (verifyOwnership)
                        Guard->>Guard: verifyOwnership(): valida rag.creator_id === (req.user?.id || req.user?.sub) (403 Forbidden si difiere)
                    else Ruta POST /api/wallet/deposit (D07-RBAC tras authorize())
                        Guard->>Guard: createAdminDepositLimiter() [10 req / 15 min por u:<userId|ip>, prefijo admin-deposit]
                        Guard->>GoTrue: AdminAuthProxy.requireAdminRole(['SUPER_ADMIN', 'FINANCE']) [LIVE GoTrue, SIN micro-caché JWT, excluye AUDITOR + MFA AAL2 -> 403 si falla]
                    end

                    alt Guardia rechaza acceso
                        Guard-->>Client: 401 Unauthorized (MISSING_CREATOR_ID) o 403 Forbidden
                    else Autorización concedida
                        Guard->>BCE: Invoca Controlador BCE (req.user verificado)
                        BCE-->>Client: Respuesta HTTP (200 / 201 / 202)
                    end
                end
            end
        end
    end
    Note over Express,BCE: Shutdown ordenado (SIGTERM/SIGINT): ChatStreamSubject.closeAllActiveStreams() y SSEStreamStrategy.closeAllActiveStreams() + mcpSessionContext.closeAllLocalSessions() antes de drain() de workers
```

### Niveles de Seguridad Transaccional (ACID y Cerramiento)

| Transacción / Operación | Cerramiento (*Locking*) | Aislamiento (ANSI SQL) | Consistencia | Durabilidad | Atomicidad |
| :--- | :--- | :--- | :--- | :--- | :--- |
| **`ipPreLimiter` (memoria local Node.js)** | **Sin bloqueo BD** (single-threaded Event Loop en `Map` local) | N/A (estado volátil en proceso) | **Eventual (Eventual)** (por instancia de proceso) | **En Memoria (No Durability)** (se reinicia con el contenedor) | **Atómica** en Event Loop (incremento síncrono en memoria) |
| **Rate Limiter de Ruta (`incrementWindowAtomic` / `incrementDualWindow` / `createAdminDepositLimiter` en Upstash Redis)** | **Sin bloqueo de tabla** (ejecución single-threaded de script Lua en Redis) | N/A (serialización nativa por comando Lua en Redis) | **Fuerte (Strong)** en Upstash Redis; **Eventual** en fallback `boundedLruMap` local | **En Memoria (No Durability)** (`Eviction: ON` / TTL 60s–26h) | **Atómica** (`incrementWindowAtomic`: `INCR` + `EXPIRE` solo si `count === 1`; `incrementDualWindow`: `1 RTT` dual `ipKey+nodeKey` con cortocircuito sin incrementar `nodeKey` cuando `ipCount > maxPerIp`; fallback `RateLimiter` acotado a `5000` entradas TTL `26h` sin `setTimeout` por request; `createAdminDepositLimiter`: `10 req / 15 min` por `u:${req.user?.id || req.ip}`, prefijo `admin-deposit`) |
| **`csrfOriginGuard.js` & `POST /api/auth/session` (Fase 3)** | Sin bloqueo BD (middleware stateless + `getUser()`) | N/A | **Fuerte (Strong)** (rechaza `Origin`/`Referer` no autorizado en requests con cookie; kill-switch `CSRF_ORIGIN_GUARD_ENABLED=false`) | **En Memoria (No Durability)** | **Fail-closed**: exime `/api/paypal/webhook`, `Bearer`, `X-API-Key` y peticiones sin cookie; `/api/auth/session` aplica `400` sintáctico + `401` `getUser` + `Max-Age` clamped `[60s, 86400s]` |
| **Micro-caché L1 en `RedisCache` y `boundedLruMap.js`** | **Sin bloqueo BD** (`Map` LRU acotado en RAM: L1 `<= 1,000` entradas / `<= 256 KB`, kill-switch `REDIS_L1_TTL_MS=0`; `openRagKeyAuth`/`mcpRagAuth` max `1000`; `ajvCache` max `250`; `RateLimiter` max `5000` TTL `26h`) | N/A | **Eventual** (allowlist de prefijos `catalog:`, `rag:route:`, `apikey:hash:`, `rag:qemb:`, `rag:qctx:`, `mcp:session:`, `docs:stats:`; `0 ms` invalidación local en 1 réplica, `<= 10s` en multi-réplica) | **En Memoria (No Durability)** | **Solo lectura/caché** (nunca incluye rate-limits, guards financieros ni `null`; cero fugas por crecimiento no acotado ni `setTimeout` por request) |
| **Validación `authorize()` / `extractOptionalUserId()` (micro-caché JWT `<= 30s`)** | **Sin bloqueo de escritura** (`BoundedLruMap` RAM `maxSize: 2000`, exige `exp` numérico futuro, índice secundario `userId -> Set<tokenHash>`) | **Read Committed** (en cache miss hacia GoTrue) | **Eventual `<= 30s`** en proceso local; **revocación inmediata** vía `invalidateJwtToken` (`DELETE /api/auth/session`) e `invalidateJwtUser` (`DeleteAccountGdprCommand`) | **En Memoria (No Durability)** (nunca en Redis) | **Solo lectura** (`req.user` sellado sin spread de `user_metadata`, error 500 genérico) |
| **Validación `AdminAuthProxy.requireAdminRole()` & `verifyOwnership()`** | **Sin bloqueo de escritura** (lectura MVCC directa sobre GoTrue, `admin_roles` y `rag_nodes`; **SIN micro-caché JWT**) | **Read Committed** (PostgreSQL) | **Fuerte (Strong)** (**siempre GoTrue live** + `jwtPayload?.aal === 'aal2'` estricto + `admin_roles`) | **Síncrona / Estricta (Strict)** (datos de identidad/roles en Supabase) | **Solo lectura** (`POST /api/wallet/deposit` limitado a `['SUPER_ADMIN', 'FINANCE']` excluyendo `AUDITOR`; `/api/admin/queues/*` solo `SUPER_ADMIN` + `audit_logs`) |
| **`inferenceContextCache.js` (`/v1` y `/mcp`)** | **Sin bloqueo BD** (`BoundedLruMap` RAM `maxSize: 200`, TTL `30s`, sin cacheo de `null`) | N/A | **Eventual `<= 30s`** (invalidación explícita en `RagConfigService`, `RagCrudService`, `KeyRotationWorker`, `CommunityQuotaAndHardCapGuard`) | **En Memoria (No Durability)** (**CERO escrituras Redis de `*_enc`**) | **Solo lectura/caché** (aislamiento estricto de credenciales cifradas en RAM local) |
| **Webhooks PayPal (`PayPalService` / `PayPalPaymentProcessor`) & `AvatarService`** | Sin bloqueo BD en verificación remota/binaria | N/A | **Fuerte (Strong)** (firma verificada en `/v1/notifications/verify-webhook-signature`, rechaza `HS256` en prod; `USD` estricto) | **Síncrona** tras validación en PayPal/Storage | **Fail-closed**: rechaza payloads/monedas inválidos en producción; `AvatarService` valida estructura PNG/JPEG/WebP (`400 INVALID_IMAGE_STRUCTURE`) |
| **Tiering `express.json` (`1mb` global / `5mb` 5 rutas `POST`) + cierre SSE** | Sin bloqueo BD (middleware en Event Loop) | N/A | **Fuerte (Strong)** (rechaza payloads > límite antes de routing/DB con HTTP 413) | **En Memoria (No Durability)** | **Fail-fast**: parser `5mb` registrado antes del `1mb` global; `pinoHttp` silencia `/health` y `/`; cierre ordenado de `ChatStreamSubject` y `SSEStreamStrategy` en shutdown |

---
