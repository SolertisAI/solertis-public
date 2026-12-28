## Diagrama de Secuencia 3: Borde HTTP, Rate Limiting, Autenticación y Autorización

Este diagrama transversal ilustra la cadena real de seguridad y control de tráfico en el borde HTTP de Solertis: pre-filtrado en memoria por IP (`ipPreLimiter`, `300 req/min`, 0 comandos Upstash), rate limiting por ruta en Upstash Redis mediante `redisCache` (`ioredis` con script Lua atómico `INCR` + `EXPIRE` solo si `count === 1` retornando un `Number` y fallback en memoria LRU), validación de identidad JWT con Supabase Auth / GoTrue (`authorize()`), validación de `creator_id` (`requireCreator`, que verifica `req.user?.id || req.user?.sub`, asigna `req.creator_id` y retorna `401 MISSING_CREATOR_ID`), verificación de propiedad del recurso (`verifyOwnership()`, `403 Forbidden`), y control de acceso administrativo directo vía `AdminAuthProxy.requireAdminRole()` (que valida JWT + RBAC `admin_roles` + MFA AAL2 en `/api/admin/*` sin pasar previamente por `authorize()`, y se compone tras `authorize()` en `/api/wallet/deposit`) antes de alcanzar el Controlador BCE.

```mermaid
sequenceDiagram
    autonumber
    actor Client as Cliente (Web / SDK / Admin)
    participant PreLim as "«boundary»<br/>ipPreLimiter (Memoria)"
    participant RouteLim as "«control»<br/>Rate Limiter de Ruta"
    participant Auth as "«control»<br/>authorize()"
    participant Guard as "«control»<br/>requireCreator / verifyOwnership / AdminAuthProxy"
    participant BCE as "«control»<br/>Controlador BCE"
    participant Redis as "«boundary»<br/>Upstash Redis (redisCache)"
    participant LRU as "«boundary»<br/>Fallback LRU (Memoria)"
    participant GoTrue as "«boundary»<br/>Supabase Auth (GoTrue)"

    Client->>PreLim: HTTP Request (IP + Ruta + Bearer JWT / Cookie solertis_session)
    PreLim->>PreLim: Verifica contador en memoria (límite 300 req/min por IP, 0 comandos Upstash)
    alt Excede 300 req/min por IP
        PreLim-->>Client: 429 Too Many Requests (bloqueo local, sin consumo Redis)
    else Dentro del límite IP
        PreLim->>RouteLim: Pasa al Rate Limiter de ruta
        alt Redis disponible
            RouteLim->>Redis: incrementWindowAtomic(key, windowSec) [Script Lua: INCR + EXPIRE si count === 1]
            Redis-->>RouteLim: count (Number)
        else Redis no disponible / timeout
            RouteLim->>LRU: Incrementa ventana en caché LRU en memoria
            LRU-->>RouteLim: count (Number)
        end

        alt Excede cuota de la ruta
            RouteLim-->>Client: 429 Too Many Requests
        else Cuota válida
            alt Ruta administrativa (/api/admin/* — directo a AdminAuthProxy sin authorize())
                RouteLim->>Guard: AdminAuthProxy.requireAdminRole() -> verifyRbacAndMfa()
                Guard->>GoTrue: Valida JWT + claims (aal2) + consulta admin_roles
                alt JWT inválido / ausente
                    Guard-->>Client: 401 Unauthorized
                else Sin rol admin o falta MFA AAL2
                    Guard-->>Client: 403 Forbidden (MFA_REQUIRED / FORBIDDEN)
                else Admin verificado
                    Guard->>BCE: Invoca Controlador BCE (req.adminUser)
                    BCE-->>Client: Respuesta HTTP (200 / 201 / 202)
                end
            else Rutas estándar protegidas (/api/rags/*, /api/wallet/*, etc.)
                RouteLim->>Auth: Verifica token JWT (Authorization Bearer o Cookie solertis_session)
                Auth->>GoTrue: Valida firma / sesión JWT (getUser)
                alt JWT ausente, expirado o inválido
                    GoTrue-->>Auth: Error de autenticación
                    Auth-->>Client: 401 Unauthorized
                else JWT válido (req.user)
                    GoTrue-->>Auth: Contexto de usuario autenticado
                    Auth->>Guard: Evalúa guardias de ruta
                    alt Ruta con requireCreator (ej. POST /api/rags)
                        Guard->>Guard: requireCreator: verifica req.user?.id || req.user?.sub y asigna req.creator_id
                        Note over Guard: Si falta identidad devuelve 401 Unauthorized (MISSING_CREATOR_ID)
                    else Ruta de propietario (verifyOwnership)
                        Guard->>Guard: verifyOwnership(): valida rag.creator_id === req.user.id (403 Forbidden si difiere)
                    else Ruta /api/wallet/deposit (AdminAuthProxy tras authorize())
                        Guard->>Guard: AdminAuthProxy.verifyRbacAndMfa() [RBAC admin_roles + MFA AAL2 -> 403 si falla]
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
```

### Niveles de Seguridad Transaccional (ACID y Cerramiento)

| Transacción / Operación | Cerramiento (*Locking*) | Aislamiento (ANSI SQL) | Consistencia | Durabilidad | Atomicidad |
| :--- | :--- | :--- | :--- | :--- | :--- |
| **`ipPreLimiter` (memoria local Node.js)** | **Sin bloqueo BD** (single-threaded Event Loop en `Map` local) | N/A (estado volátil en proceso) | **Eventual (Eventual)** (por instancia de proceso) | **En Memoria (No Durability)** (se reinicia con el contenedor) | **Atómica** en Event Loop (incremento síncrono en memoria) |
| **Rate Limiter de Ruta (`incrementWindowAtomic` / `incrementDualWindow` en Upstash Redis)** | **Sin bloqueo de tabla** (ejecución single-threaded de script Lua en Redis) | N/A (serialización nativa por comando Lua en Redis) | **Fuerte (Strong)** en Upstash Redis; **Eventual** en fallback LRU local | **En Memoria (No Durability)** (`Eviction: ON` / TTL 60s–15m) | **Atómica** (`incrementWindowAtomic`: `INCR` + `EXPIRE` solo si `count === 1`; `incrementDualWindow`: `1 RTT` dual `ipKey+nodeKey` con cortocircuito sin incrementar `nodeKey` cuando `ipCount > maxPerIp`) |
| **Micro-caché L1 en `RedisCache`** | **Sin bloqueo BD** (`Map` LRU en RAM, `<= 1,000` entradas / `<= 256 KB`, kill-switch `REDIS_L1_TTL_MS=0`) | N/A | **Eventual** (allowlist de prefijos `catalog:`, `rag:route:`, `apikey:hash:`, `rag:qemb:`, `rag:qctx:`, `mcp:session:`, `docs:stats:`; `0 ms` invalidación local en 1 réplica, `<= 10s` en multi-réplica) | **En Memoria (No Durability)** | **Solo lectura/caché** (nunca incluye rate-limits, guards financieros ni `null`) |
| **Validación `authorize()` / `verifyOwnership()` / `AdminAuthProxy`** | **Sin bloqueo de escritura** (lectura MVCC sobre GoTrue, `rag_nodes` y `admin_roles`) | **Read Committed** (PostgreSQL) | **Fuerte (Strong)** en consultas a BD (caché de API keys con consistencia **Eventual** TTL 60s) | **Síncrona / Estricta (Strict)** (datos de identidad/roles en Supabase) | **Solo lectura** (no muta estado) |

---
