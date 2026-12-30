relacionado con
- [D_CU](../D_CU.md)
- [CU_Actor_05_Usuario_General](CU_Actor_05_Usuario_General.md)
- [D_Clases_general](../D_Clases_general.md)
- [D_Entidad_Relacion](../D_entidad_Relacion/D_Entidad_Relacion.md)
- [DER_02_Nodos_RAG_Config_Fuentes_Ingesta](../D_entidad_Relacion/DER_02_Nodos_RAG_Config_Fuentes_Ingesta.md)
- [DER_03_Campanas_Escrow_RLHF_RAGAS](../D_entidad_Relacion/DER_03_Campanas_Escrow_RLHF_RAGAS.md)
- [DER_05_Servidores_MCP_Comunidad_Scripts_Discusiones](../D_entidad_Relacion/DER_05_Servidores_MCP_Comunidad_Scripts_Discusiones.md)
- [Deudas_Tecnicas](../Deudas_Tecnicas.md)
- [D_Despliegue_Global](../D_Despliegue_Global.md)

# Arquitectura y Diseño CU22: Explorar Catálogo Global & Model Registry

En este documento se presenta la arquitectura vigente implementada para el **Caso de Uso 22**, aplicando el patrón GRASP de **Fabricación Pura**, la arquitectura **BCE (Boundary-Control-Entity)** y los **Patrones de Diseño GoF (Gamma et al.)**:
- **`<<boundary>>`**: Interfaz pública de catálogo (`LandingCatalogPageUI`), persistencia relacional (`Database`), caché distribuida (`RedisCache`) y almacén de configuración de modelos (`ModelRegistryStore`).
- **`<<control>>`**: Controlador de caso de uso de fabricación pura (`control_ExplorarCatalogoGlobal`) que actúa como **Facade**, constructor sanitizador de filtros (`SafeSearchFilterBuilder`), proxy de caché de lectura (`CatalogReadCacheProxy`), estrategias de consulta polimórfica (`RagCatalogStrategy`, `McpCatalogStrategy`, `UnifiedDiscoverSqlStrategy`) y servicio de catálogo de modelos (`ModelRegistryService`).
- **`<<interface>>`**: Interfaz de estrategia de consulta de catálogo (`ICatalogQueryStrategy`).
- **`<<entity>>`**: Entidades del dominio y objetos de valor (`User`, `RagNode`, `McpNode`, `Campaign`, `ModelDescriptor`, `CatalogFilterSpec`).

> [!NOTE]
> **Alineación con [D_CU](../D_CU.md)**: CU22 tiene impacto **NINGUNO** en el desacoplamiento de roles, dado que sus endpoints de descubrimiento y rankings (`GET /api/discover`, `GET /api/rags/top-competitions`, `GET /api/rags/top-trending`, `GET /api/models/registry`) son **100% públicos** (sin sesión JWT ni header `X-Active-Role`) y filtran estrictamente por `visibility = 'public'`. Por su parte, `GET /api/rags/dashboard` reutiliza el snapshot público compartido de `CatalogReadCacheProxy` bajo el patrón **Overlay** (para usuarios autenticados, fusiona únicamente `findOwnedDashboardRows(userId)` sin contaminar la caché pública).

---

## 1. Ficha Funcional

| Campo | Especificación |
| :--- | :--- |
| **Identificador** | `CU22` |
| **Nombre** | Explorar Catálogo Global & Model Registry |
| **Objetivo** | Permitir a cualquier visitante o usuario explorar el catálogo público unificado de nodos RAG y servidores MCP con búsqueda sanitizada y paginación SQL real, consultar los rankings públicos (*top-competitions* y *top-trending*) y obtener el catálogo vigente de modelos/proveedores (`ModelRegistry`) con soporte de caché Redis y `ETag` HTTP `304`. |
| **Actores Iniciadores** | - **Visitante / Usuario General** (`[CU_Actor_05_Usuario_General](CU_Actor_05_Usuario_General.md)`) desde `LandingCatalogPageUI` (sin autenticación requerida). |
| **Actores Secundarios** | - **Upstash Redis (`RedisCache`)**: caché de lecturas públicas (TTL 60 s para catálogo/rankings; 300 s para Model Registry).<br>- **Supabase PostgreSQL (`Database`)**: consultas y RPCs `discover_public_catalog`, `get_top_competitions`, `get_top_trending`, `get_fork_counts`.<br>- **`ModelRegistryStore`**: configuración estática de proveedores y modelos activos. |
| **Precondiciones** | 1. No requiere sesión JWT ni rol activo (`100%` público).<br>2. Los recursos consultados deben tener `visibility = 'public'`. |

### Flujo Principal
1. **Búsqueda y Descubrimiento Global (`GET /api/discover`)**: `LandingCatalogPageUI` envía `query`, `type`, `tags`, `limit` y `offset`. `SafeSearchFilterBuilder` sanitiza metacaracteres PostgREST/SQL, acota `limit` (`1..100`) y construye `CatalogFilterSpec`. `CatalogReadCacheProxy` consulta Redis; en *MISS*, ejecuta `UnifiedDiscoverSqlStrategy` (`discover_public_catalog` con `UNION ALL` + `COUNT(*) OVER()`), `RagCatalogStrategy` o `McpCatalogStrategy` y cachea por 60 s.
2. **Rankings Públicos (`GET /api/rags/top-competitions` y `/top-trending`)**: `RagNodeController` delega explícitamente en `CatalogReadCacheProxy` (`getOrFetchTopCompetitions` y `getOrFetchTopTrending`, TTL 60 s con `Singleflight` + `_invalidationEpoch` y micro-caché L1 de `10s`) o en *MISS* invoca las RPCs SQL corregidas (`visibility = 'public'`), enriquece con `get_fork_counts(text[])`, campañas activas (priorizando la más reciente con `status === 'active'`) y avatares de creadores.
2b. **Dashboard Público y Overlay de Propietario (`GET /api/rags/dashboard`, Fase 1A / `[DT28](../Deudas_Tecnicas.md)`)**: `RagNodeController.getDashboard` sirve siempre el snapshot público cacheado en `CatalogReadCacheProxy.getOrFetchRagsDashboard` (con **Singleflight** + `_invalidationEpoch` contra *Cache Stampede* y carreras de invalidación, proyección escalar `RAG_DASHBOARD_PUBLIC_CONFIG_FIELDS` en `RagNodeRepository` sin `SELECT *`, y **micro-caché L1 de `10s`** en `RedisCache`). Si el usuario está autenticado (`userId !== null`), aplica el patrón **Overlay** (`findOwnedDashboardRows(userId)` + `applyOwnerDashboardOverlay`), retornando la vista `{ isOwner: true }` solo para sus nodos (incluyendo privados) sin contaminar el snapshot público compartido. *(La consolidación SQL futura en `get_public_dashboard_cards()` y paginación server-side queda registrada en `DT28`).*
3. **Model Registry (`GET /api/models/registry`)**: `CatalogReadCacheProxy` recupera el snapshot + `ETag` SHA-256 (TTL 300 s), exponiendo únicamente `Xenova/multilingual-e5-small` (`384d`) como modelo Edge AI activo (modelos legacy marcados `deprecated: true, removed: true`). Si `If-None-Match` coincide con el `ETag`, responde `304 Not Modified`.

### Flujos Alternativos y Errores

| Código HTTP | Condición | Comportamiento |
| :--- | :--- | :--- |
| **`304 Not Modified`** | `If-None-Match` coincide con el `ETag` vigente del `ModelRegistry`. | Retorna cuerpo vacío con `ETag` y `Cache-Control: public, max-age=300`. |
| **`400 Bad Request`** | Parámetro `capability` inválido en `/api/models/registry` o `type` fuera de allowlist (`rag`, `mcp`). | `ModelRegistryService` / `SafeSearchFilterBuilder` rechaza la petición. |
| **`429 Too Many Requests`** | Exceso en `ipPreLimiter` (300 req/min) o `publicReadRateLimiter` (60 req/min con prefijo `"public-read"`), evaluado antes del proxy de caché. | El limitador responde `429` protegiendo Redis y PostgreSQL contra scraping abusivo. |

### Postcondiciones y Reglas de Negocio
- **Cero *PostgREST Filter Injection***: Ninguna cadena `query` del usuario se interpola cruda en `.or(...)`.
- **Paginación SQL Real y Sin Consultas Muertas**: Eliminada la consulta a `factory_nodes`; la paginación unificada calcula `COUNT(*) OVER()` en PostgreSQL.
- **Modelo Edge Único (`384d`) y Cero Streaming de Video Local**: `ModelRegistry` expone un único conjunto de pesos ONNX (`edge-multilingual-e5-small`, `384d`, `~90 MB`) y la landing enlaza el video externamente a YouTube (`0` bytes servidos desde Vercel/Render).
- **Endurecimiento de RPCs de catálogo (Fase 1, `D03`)**: La migración `20261230120000_phase1_security_rpc_hardening.sql` revoca `EXECUTE` a `PUBLIC, anon, authenticated` sobre `get_top_trending` y `get_top_competitions` (exclusivas de `service_role`, `search_path = public, pg_temp`); el catálogo global se consulta exclusivamente vía endpoints del backend (`/api/rags/top-trending`, `/api/rags/top-competitions`).
- **Tráfico Cero Anónimo y Carga Perezosa en Frontend (Fase 2, `D14`, 2026-12-30)**:
  - En la landing (`/`) y páginas públicas (`/docs`, `/terminos`, `/early-adopter`), visitantes anónimos generan tráfico cero hacia el backend de sesión/catálogo de modelos: `AuthContext` no invoca `DELETE /api/auth/session` en `INITIAL_SESSION` sin sesión y resetea `lastSyncedTokenRef` en `signOut()`/`SIGNED_OUT` (garantizado con bloque `finally` en `signOut()`).
  - `app/page.tsx` gatea `mcp-search` y renderiza `LandingPage` de forma determinística en SSR/CSR sin spinner bloqueante ni *hydration mismatch*.
  - `Providers.tsx` no invoca `loadRegistry()` globalmente al montar la aplicación; `modelRegistry` se carga bajo demanda de forma reactiva mediante los hooks `useRegistry`.
- **Resiliencia React Query, Error Boundaries y Distinción `404` vs `503/0` (Fase 2, `D15`, 2026-12-30)**:
  - `useRagQueries` configura `refetchOnWindowFocus: false` y deshabilita reintentos en errores `4xx` evaluando `ApiRequestError.statusCode`.
  - Se incorporan `app/error.tsx`, `app/global-error.tsx` (con auto-reload único anti-bucle en `sessionStorage` ante `ChunkLoadError`) y `app/not-found.tsx`.
  - En las vistas de detalle `/rag/[id]` y `/r/[slug]` se distingue `404` definitivo de fallos transitorios `503/0`, mostrando un estado recuperable con botón `"Reintentar"`.
- **SEO Server Component Resiliente, Layouts Estáticos, `robots.ts`/`sitemap.ts`, Fuentes y Accesibilidad (Fase 4 Final, `D22`, 2026-12-30)**:
  - **`generateMetadata` resiliente en `/r/[slug]` (`frontend/src/app/r/[slug]/page.tsx` + `frontend/src/lib/serverApi.ts`)**: verifica URL absoluta (`http(s)://`, fallback `https://api.solertis.dev/api`), aplica timeout de **`2.5s`** (`AbortSignal.timeout(2500)`), ISR **`revalidate: 300`** y `try/catch` seguro para que los builds SSR/CI degraden limpiamente si el backend no está disponible.
  - **Layouts SEO estáticos**: `frontend/src/app/docs/layout.tsx` y `frontend/src/app/early-adopter/layout.tsx`.
  - **`robots.ts` y `sitemap.ts` dinámicos**: `frontend/src/app/robots.ts` bloquea `/admin` (`disallow: ["/admin", "/api/", "/payment", "/create"]`) y `frontend/src/app/sitemap.ts` lista rutas estáticas + RAGs públicos vía `fetchPublicSitemapRags()` (`revalidate: 300` / `5m`).
  - **Tipografía y `metadataBase` en `frontend/src/app/layout.tsx`**: declara `metadataBase` y CSS crítico unificado usando variables `--font-*` (`--font-inter`, `--font-jetbrains-mono`, `--font-silkscreen`) sin etiquetas `<link>` duplicadas hacia Google Fonts.
  - **Fallback sincronizado de Model Registry y accesibilidad**: `frontend/src/data/modelRegistry.fallback.json` se mantiene sincronizado vía `scripts/sync-model-registry.mjs`, y los formularios/filtros públicos incorporan atributos de accesibilidad explícitos (`id`, `name`, `htmlFor`, `aria-label`).

---

## 2. Contrato de Interfaz (API / Trigger)

| Endpoint | Auth & Rate Limit | Parámetros Query / Headers | Respuestas HTTP Esperadas |
| :--- | :--- | :--- | :--- |
| **`GET /api/discover`** | Público · `publicReadRateLimiter` (60 req/min) | `query`, `type` (`rag`\|`mcp`), `tags`, `limit` (`1..100`), `offset` | `200 OK` `{ data[], count, hasMore }` (`Cache-Control: public, max-age=60`) · `400` · `429` |
| **`GET /api/rags/dashboard`** | Público / Autenticado (Overlay) · `publicReadRateLimiter` | Opcional JWT / Cookie `solertis_session` | `200 OK` `{ data[] }` (snapshot público compartido + overlay `isOwner: true` solo para propietarios) · `429` |
| **`GET /api/rags/top-competitions`** | Público · `publicReadRateLimiter` (60 req/min) | `limit` (opcional) | `200 OK` `{ count, data[] }` (vía `CatalogReadCacheProxy` + `Singleflight` + L1 `10s`) · `429` |
| **`GET /api/rags/top-trending`** | Público · `publicReadRateLimiter` (60 req/min) | `limit` (opcional) | `200 OK` `{ count, data[] }` (vía `CatalogReadCacheProxy` + `Singleflight` + L1 `10s`) · `429` |
| **`GET /api/models/registry`** | Público · `publicReadRateLimiter` (60 req/min) | Query: `capability` (opcional) · Header: `If-None-Match` | `200 OK` `{ providers, models, embeddingModels }` + `ETag` · `304 Not Modified` · `400` · `429` |
| **`GET /api/mcp`, `GET /api/mcp/search`, `GET /api/mcp/:id`** | Público · `publicReadRateLimiter` (60 req/min) | `query`, `params.id`, `tags`, `limit`, `offset` | `200 OK` `{ data[] }` o `{ mcp }` · `404` · `429` |
| **`GET /api/mcp/votes`** | Público · `publicReadRateLimiter` (60 req/min) | `query` (agregados públicos de votos MCP) | `200 OK` `{ votes[] }` · `429` |

---

## 3. Arquitectura, Diagnóstico y Patrones GoF

### 3.1 Evolución Arquitectónica y Endurecimientos Vigentes

La consolidación en **`control_ExplorarCatalogoGlobal`** (retirando el wrapper legacy de descubrimiento) resolvió 6 defectos estructurales del flujo público y Model Registry:

1. **Sanitización contra *PostgREST Filter Injection* (`SafeSearchFilterBuilder`)**:
   - Se eliminó la interpolación cruda de `filters.query` en cadenas `.or(...)` de PostgREST; **`SafeSearchFilterBuilder`** sanitiza metacaracteres (`,`, `(`, `)`, `*`, `.eq.`), escapa comodines `ILIKE` y construye un `CatalogFilterSpec` parametrizado.
2. **Eliminación de consulta muerta a `factory_nodes`**:
   - Se suprimió el round-trip innecesario contra la tabla diferida `factory_nodes` en `GET /api/discover`.
3. **Paginación polimórfica SQL real (`UnifiedDiscoverSqlStrategy`)**:
   - Se reemplazó la concatenación/recorte en memoria JS por la RPC `discover_public_catalog` (`UNION ALL` + `COUNT(*) OVER()` + `ORDER BY` + `LIMIT/OFFSET` real en PostgreSQL).
4. **Rankings públicos corregidos (`visibility = 'public'`) + caché Redis + endurecimiento `service_role` (`D03`)**:
   - Las RPCs `get_top_competitions` y `get_top_trending` filtran por `visibility = 'public'` (con `SET search_path = public, pg_temp`), tienen `EXECUTE` revocado a `PUBLIC, anon, authenticated` por `20261230120000_phase1_security_rpc_hardening.sql` (exclusivas de `service_role`), enriquecen con `get_fork_counts(text[])` y se sirven exclusivamente vía endpoints del backend (`/api/rags/top-competitions`, `/api/rags/top-trending`) a través de `CatalogReadCacheProxy` (TTL 60 s).
5. **Caché distribuida + `publicReadRateLimiter` en lecturas públicas**:
   - `GET /api/discover`, `GET /api/rags/top-competitions`, `GET /api/rags/top-trending`, `GET /api/models/registry`, `GET /api/mcp`, `GET /api/mcp/search`, `GET /api/mcp/:id` y `GET /api/mcp/votes` aplican **`publicReadRateLimiter`** (`60 req/min` por IP) antes de `CatalogReadCacheProxy` (Redis TTL 60 s / 300 s con `ETag` SHA-256 precalculado).
6. **Desacoplamiento OCP en `control_ExplorarCatalogoGlobal` y `ModelRegistryService`**:
   - Las consultas de catálogo se despachan polimórficamente vía `ICatalogQueryStrategy` (`RagCatalogStrategy`, `McpCatalogStrategy`, `UnifiedDiscoverSqlStrategy`) y `ModelRegistryService` encapsula el acceso a `config/modelRegistry.js` mediante `ModelDescriptor`.

---

### 3.2 Alcance de la Refactorización (AS-IS vs. TO-BE)

| Dimensión                                          | Estado Previo (Legacy)                                                                                                                                      | Arquitectura Vigente (TO-BE)                                                                                                                                             |
| :------------------------------------------------- | :---------------------------------------------------------------------------------------------------------------------------------------------------------- | :----------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Controlador / Orquestación**                     | Lógica dispersa entre `DiscoverController.js`, wrapper legacy de descubrimiento, `RagNodeController.js:984-1015`, `RagCrudService.js:600-646` y `model.routes.js`. | Fachada unificada **`control_ExplorarCatalogoGlobal`** (Fabricación Pura) coordinando los flujos públicos de CU22.                                                       |
| **Seguridad en Búsqueda**                          | Interpolación directa de `filters.query` en `.or(...)` de PostgREST vulnerable a *Filter Injection*.                                                        | **`SafeSearchFilterBuilder`** valida longitud, elimina operadores PostgREST, escapa comodines `ILIKE` y genera un **`CatalogFilterSpec`** parametrizado.                 |
| **Consulta a `factory_nodes`**                     | Consulta muerta ejecutada en cada request que fallaba y se silenciaba en `catch`.                                                                           | **Eliminada** del flujo activo; si en el futuro se habilita Factory, se registra una nueva `ICatalogQueryStrategy` sin tocar el controlador (OCP).                       |
| **Paginación Polimórfica**                         | `.range(offset, offset + limit - 1)` por tabla + `sort` y `slice(0, limit)` en JS con `count` parcial.                                                      | **`UnifiedDiscoverSqlStrategy`** ejecuta la RPC SQL `discover_public_catalog` (`UNION ALL` + `COUNT(*) OVER()` + `ORDER BY` + `LIMIT/OFFSET` real en PostgreSQL).        |
| **Rankings (`top-competitions` / `top-trending`)** | RPCs con bug histórico `is_public = true` + 3–4 round-trips a PostgreSQL en cada visita sin caché.                                                           | RPCs corregidas (`visibility = 'public'`, `SET search_path = public, pg_temp`, `EXECUTE` exclusivo de `service_role` por `20261230120000_phase1_security_rpc_hardening.sql`, `D03`) + `get_fork_counts(text[])` + caché **Redis (TTL 60 s)** vía backend (`/api/rags/top-competitions`, `/api/rags/top-trending`) y `CatalogReadCacheProxy`.     |
| **Model Registry (`/api/models/registry`)**        | Lógica acoplada a `model.routes.js`; recalcula payload + `JSON.stringify` + SHA-256 `ETag` en cada request.                                                  | **`ModelRegistryService`** sobre **`ModelRegistryStore`** + **`CatalogReadCacheProxy`** cacheando snapshot y `ETag` en Redis (TTL 300 s) con soporte `304 Not Modified` y `publicReadRateLimiter`; expone únicamente **`Xenova/multilingual-e5-small` (384d)** como modelo Edge AI activo (`removed: true` en modelos Edge legacy). En frontend, `Providers.tsx` no dispara `loadRegistry()` globalmente y su consumo es perezoso/reactivo vía `useRegistry` (`D14`). |
| **Control de Acceso y Rate Limiting**              | Endpoints públicos sin rate-limiting homogéneo.                                                                                                              | **100% públicos** (`visibility = 'public'`), todos acotados por **`publicReadRateLimiter`** (incl. `GET /api/models/registry`, `GET /api/mcp*` y `GET /api/mcp/votes`), caché Redis y límites estrictos (`limit <= 100`). En visitas anónimas a `/`, `/docs`, `/terminos` y `/early-adopter` se garantiza tráfico cero de sesión/registry (`D14`), junto a `useRagQueries` (`refetchOnWindowFocus: false`, sin retries `4xx` vía `ApiRequestError.statusCode`), error boundaries (`error.tsx`, `global-error.tsx`, `not-found.tsx`) y distinción `404` vs `503/0` con `"Reintentar"` en `/rag/[id]` y `/r/[slug]` (`D15`). |

---

### 3.3 Patrones de Diseño GoF (Gamma) Aplicados

Para eliminar la inyección de filtros PostgREST, la paginación rota, la consulta muerta a `factory_nodes` y la falta de caché, se aplican los siguientes patrones GoF:

| Patrón GoF | Categoría | Responsabilidad arquitectónica que resuelve | Aplicación en la arquitectura actual |
| :--- | :--- | :--- | :--- |
| **Facade** | Estructural | Los flujos públicos de descubrimiento (`DiscoverController`), rankings (`RagNodeController.getTop*`) y catálogo de modelos (`model.routes.js`) estaban fragmentados y exponían detalles de Supabase, RPCs y `modelRegistry.js`. | **`control_ExplorarCatalogoGlobal`**: Controlador de fabricación pura que expone una fachada única (`explorarCatalogoGlobal`, `obtenerTopCompetitions`, `obtenerTopTrending`, `obtenerModelRegistry`) hacia la UI pública. |
| **Strategy** | Comportamiento | Evitar condicionales monolíticos por tipo (`rag`, `mcp`) y mezcla de estrategias de consulta incompatibles en memoria. | **`ICatalogQueryStrategy`** con implementaciones concretas **`RagCatalogStrategy`** (`type='rag'`), **`McpCatalogStrategy`** (`type='mcp'`) y **`UnifiedDiscoverSqlStrategy`** (búsqueda unificada SQL `UNION ALL` con paginación real). Permite añadir nuevos catálogos sin modificar el controlador. |
| **Builder** *(+ Specification)* | Creacional *(Comportamiento)* | Evitar el paso de `filters.query`, `limit`, `offset` y `type` crudos a PostgREST (previniendo *PostgREST Filter Injection* y rangos de paginación sin acotar). | **`SafeSearchFilterBuilder`**: Construye paso a paso un objeto inmutable **`CatalogFilterSpec`** tras sanitizar metacaracteres PostgREST/SQL, validar `type` contra allowlist, acotar `limit` (`1..100`) y derivar la `cacheKey` determinística. |
| **Proxy** | Estructural | Evitar que cada carga de la landing golpee PostgreSQL (hasta 4 queries por ranking y 2–3 en discover) o recalcule `JSON.stringify` + SHA-256 `ETag` por request, previniendo *Cache Stampede* y carreras de invalidación. | **`CatalogReadCacheProxy`**: *Caching Proxy* sobre **`RedisCache`** (con micro-caché L1 de `10s`, kill-switch `REDIS_L1_TTL_MS=0`) que intercepta lecturas de catálogo (TTL 60 s), dashboard público (TTL 60 s, patrón **Overlay** en `RagNodeController`), rankings (`top-competitions` / `top-trending`, TTL 60 s delegados desde `RagNodeController`) y Model Registry (TTL 300 s con `ETag` precalculado). Implementa **`Singleflight` (`this._inFlight`) + contador monotónico `_invalidationEpoch`** para coalescer *Cache Misses* concurrentes (`1` sola consulta y `1` solo `GET` Redis) e impedir que un *fetch* obsoleto en vuelo escriba sobre una invalidación reciente. |

---

## 4. Diagrama de Clases

El diagrama modela la fachada `control_ExplorarCatalogoGlobal`, el constructor sanitizador **`SafeSearchFilterBuilder`**, el proxy de lectura **`CatalogReadCacheProxy`**, la familia de estrategias **`ICatalogQueryStrategy`** y el servicio **`ModelRegistryService`**, integrando las entidades canónicas **`User`**, **`RagNode`**, **`McpNode`**, **`Campaign`** y **`ModelDescriptor`**.

```mermaid
classDiagram
    class LandingCatalogPageUI {
        <<boundary>>
        +solicitarCatalogoGlobal(rawQuery, type, tags, limit, offset)
        +solicitarTopRankings(rankingType, limit)
        +solicitarModelRegistry(capability, etag)
        +renderizarCatalogo(data, totalCount)
    }

    class Database {
        <<boundary>>
        +rpcDiscoverPublicCatalog(sanitizedQuery, type, tags, limit, offset)
        +queryPublicRagNodes(filterSpec)
        +queryPublicMcpNodes(filterSpec)
        +rpcGetTopCompetitions(limit)
        +rpcGetTopTrending(limit)
        +rpcGetForkCounts(ragIds)
        +getActiveCampaignsByRagIds(ragIds)
    }

    class RedisCache {
        <<boundary>>
        +get(cacheKey)
        +setEx(cacheKey, ttlSeconds, payload)
        +invalidatePrefix(prefix)
    }

    class ModelRegistryStore {
        <<boundary>>
        +getProviderList()
        +getProvidersWithModels(capability)
        +isValidCapability(capability)
    }

    %% Patrón Facade en el Controlador de Caso de Uso (Fabricación Pura)
    class control_ExplorarCatalogoGlobal {
        <<control>>
        -String activeTypeFilter
        -String sanitizedQuery
        -Integer pageLimit
        -Integer pageOffset
        -String selectedCapability
        -String computedEtag
        -Map~String,ICatalogQueryStrategy~ strategyRegistry
        +explorarCatalogoGlobal(rawQuery, type, tags, limit, offset)
        +obtenerTopCompetitions(limit)
        +obtenerTopTrending(limit)
        +obtenerModelRegistry(capability, ifNoneMatchEtag)
        +seleccionarEstrategia(type)
    }

    %% Patrón Builder / Specification para Sanitización de Filtros
    class SafeSearchFilterBuilder {
        <<control>>
        +sanitizeQuery(rawQuery)
        +normalizePagination(limit, offset)
        +buildSafeSpec(rawQuery, type, tags, limit, offset)
    }

    %% Patrón Caching Proxy sobre Redis
    class CatalogReadCacheProxy {
        <<control>>
        -Integer catalogTtlSeconds
        -Integer rankingTtlSeconds
        -Integer registryTtlSeconds
        +getOrFetchCatalog(filterSpec, strategy)
        +getOrFetchTopCompetitions(limit)
        +getOrFetchTopTrending(limit)
        +getOrFetchModelRegistry(capability)
    }

    %% Patrón Strategy para Consultas de Catálogo
    class ICatalogQueryStrategy {
        <<interface>>
        +executeQuery(filterSpec)
    }

    class RagCatalogStrategy {
        <<control>>
        +executeQuery(filterSpec)
    }

    class McpCatalogStrategy {
        <<control>>
        +executeQuery(filterSpec)
    }

    class UnifiedDiscoverSqlStrategy {
        <<control>>
        +executeQuery(filterSpec)
    }

    class ModelRegistryService {
        <<control>>
        +validarCapability(capability)
        +buildRegistrySnapshot(capability)
        +computeEtag(payloadJson)
    }

    %% Entidades del Dominio y Value Objects
    class CatalogFilterSpec {
        <<entity>>
        +String sanitizedQuery
        +String type
        +String[] tags
        +Integer limit
        +Integer offset
        +String cacheKey
        +new(data)
    }

    class User {
        <<entity>>
        +UUID id
        +String username
        +String avatar_style
        +String avatar_seed
        +String avatar_url
        +new(data)
    }

    class RagNode {
        <<entity>>
        +String id
        +UUID creator_id
        +String parent_rag_id
        +String title
        +String short_description
        +String category
        +String visibility
        +String[] tags
        +Integer stars
        +Integer forks
        +String db_engine
        +Boolean is_competition
        +Numeric competition_prize
        +Integer reward_pool_cents
        +DateTime created_at
        +new(data)
        +discoverPublicCatalog(filterSpec)
        +findPublic(filterSpec)
        +findTopCompetitions(limit)
        +findTopTrending(limit)
        +getForkCounts(ragIds)
    }

    class McpNode {
        <<entity>>
        +UUID id
        +UUID creator_id
        +String title
        +String description
        +String tool_name
        +String runtime
        +Integer price_per_call_cents
        +String visibility
        +String[] tags
        +Integer total_calls
        +DateTime created_at
        +new(data)
        +findPublic(filterSpec)
    }

    class Campaign {
        <<entity>>
        +UUID id
        +String rag_id
        +UUID creator_id
        +Numeric prize_pool
        +Numeric locked_pool
        +String status
        +DateTime start_date
        +DateTime end_date
        +new(data)
        +findActiveByRagIds(ragIds)
    }

    class ModelDescriptor {
        <<entity>>
        +String id
        +String provider
        +String displayName
        +String[] capabilities
        +Integer dimensions
        +Boolean deprecated
        +Boolean removed
        +new(data)
        +isValidCapability(capability)
        +getProviderList()
        +getProvidersWithModels(capability)
    }

    %% Relaciones de entrada y Facade
    LandingCatalogPageUI ..> control_ExplorarCatalogoGlobal : solicita_datos_publicos
    control_ExplorarCatalogoGlobal ..> SafeSearchFilterBuilder : construye_filtro_seguro
    SafeSearchFilterBuilder ..> CatalogFilterSpec : instancia
    control_ExplorarCatalogoGlobal ..> CatalogReadCacheProxy : delega_lecturas_cacheadas
    control_ExplorarCatalogoGlobal o-- ICatalogQueryStrategy : registra_estrategias

    %% Relaciones del patrón Strategy
    ICatalogQueryStrategy <|.. RagCatalogStrategy
    ICatalogQueryStrategy <|.. McpCatalogStrategy
    ICatalogQueryStrategy <|.. UnifiedDiscoverSqlStrategy

    %% Relaciones del Proxy hacia Redis, Estrategias, Entidades y Registry
    CatalogReadCacheProxy ..> RedisCache : consulta_y_almacena_ttl
    CatalogReadCacheProxy ..> ICatalogQueryStrategy : ejecuta_en_cache_miss
    CatalogReadCacheProxy ..> RagNode : consulta_rankings_en_miss
    CatalogReadCacheProxy ..> ModelRegistryService : construye_snapshot_en_miss

    %% Relaciones de Estrategias y Registry hacia Entidades y Boundaries
    RagCatalogStrategy ..> RagNode : consulta_rag_nodes
    McpCatalogStrategy ..> McpNode : consulta_mcp_nodes
    UnifiedDiscoverSqlStrategy ..> RagNode : invoca_discover_unificado
    UnifiedDiscoverSqlStrategy ..> McpNode : proyecta
    ModelRegistryService ..> ModelDescriptor : construye_catalogo
    CatalogReadCacheProxy ..> Campaign : enriquece_competiciones
    CatalogReadCacheProxy ..> User : enriquece_creadores

    RagNode ..> Database : consulta_rag_nodes_y_rpcs
    McpNode ..> Database : consulta_mcp_nodes
    Campaign ..> Database : consulta_campanas_activas
    User ..> Database : consulta_creadores
    ModelDescriptor ..> ModelRegistryStore : lee_proveedores_y_modelos

    %% Relaciones estructurales entre entidades
    User "1" -- "*" RagNode : crea
    User "1" -- "*" McpNode : publica
    RagNode "1" -- "*" Campaign : tiene_campana
```

---

## 5. Diagrama de Secuencia

El diagrama de secuencia detalla los tres flujos principales de **CU22** orquestados por `control_ExplorarCatalogoGlobal` (**Facade**):
1. **Búsqueda global sanitizada con paginación SQL real** (`GET /api/discover`) usando **`SafeSearchFilterBuilder`** (**Builder**), **`CatalogReadCacheProxy`** (**Proxy**) e **`ICatalogQueryStrategy`** (**Strategy**).
2. **Consulta de rankings públicos** (`GET /api/rags/top-competitions` y `GET /api/rags/top-trending`) con RPCs corregidas (`visibility = 'public'`) y caché Redis.
3. **Consulta del Model Registry** (`GET /api/models/registry`) con caché de snapshot + `ETag` precalculado y respuesta `304 Not Modified`.

```mermaid
sequenceDiagram
    autonumber
    actor UI as "«boundary»<br/>LandingCatalogPageUI"
    participant Ctrl as "«control»<br/>control_ExplorarCatalogoGlobal"
    participant Builder as "«control»<br/>SafeSearchFilterBuilder"
    participant Spec as "«entity»<br/>CatalogFilterSpec"
    participant Proxy as "«control»<br/>CatalogReadCacheProxy"
    participant Redis as "«boundary»<br/>RedisCache"
    participant Strat as "«interface»<br/>ICatalogQueryStrategy"
    participant RagEnt as "«entity»<br/>RagNode"
    participant McpEnt as "«entity»<br/>McpNode"
    participant CampEnt as "«entity»<br/>Campaign"
    participant UserEnt as "«entity»<br/>User"
    participant DB as "«boundary»<br/>Database"
    participant RegSvc as "«control»<br/>ModelRegistryService"
    participant ModelEnt as "«entity»<br/>ModelDescriptor"
    participant RegStore as "«boundary»<br/>ModelRegistryStore"

    %% 1. Búsqueda global sanitizada con paginación SQL real (Builder + Proxy + Strategy)
    rect rgb(240, 248, 255)
        Note over UI,DB: Flujo 1 — Búsqueda Global Sanitizada con Paginación SQL Real (GET /api/discover)
        %% [OPT-FASE0-INGRESS]
        Note over UI,Ctrl: Fase 0 — ipPreLimiter() (300 req/min por IP) -> publicReadRateLimiter (prefix "public-read", 60/min) antes de CatalogReadCacheProxy
        UI->>Ctrl: explorarCatalogoGlobal(rawQuery, type, tags, limit, offset)
        alt Cuota ipPreLimiter / publicReadRateLimiter excedida
            Ctrl-->>UI: 429 Too Many Requests
        else Dentro de cuota
            Ctrl->>Builder: buildSafeSpec(rawQuery, type, tags, limit, offset)
            Builder->>Builder: sanitizeQuery(rawQuery)
            Builder->>Builder: normalizePagination(limit, offset)
            alt Parámetro type fuera de allowlist ("rag" | "mcp" | null)
                Builder-->>Ctrl: ValidationError(400, "Invalid type filter")
                Ctrl-->>UI: 400 Bad Request
            else Filtro válido
                Builder->>Spec: new({ sanitizedQuery, type, tags, limit, offset, cacheKey })
                Spec-->>Builder: filterSpec
                Builder-->>Ctrl: filterSpec
                Ctrl->>Ctrl: seleccionarEstrategia(filterSpec.type)
                Ctrl->>Proxy: getOrFetchCatalog(filterSpec, strategy)
                Proxy->>Redis: get(filterSpec.cacheKey)
                alt Cache HIT en Redis
                    Redis-->>Proxy: cachedPage { data[], totalCount, hasMore }
                else Cache MISS en Redis
                    Redis-->>Proxy: null
                    Proxy->>Strat: executeQuery(filterSpec)
                    alt Estrategia == UnifiedDiscoverSqlStrategy (type == null)
                        Strat->>RagEnt: discoverPublicCatalog(filterSpec)
                        RagEnt->>DB: rpcDiscoverPublicCatalog(sanitizedQuery, null, tags, limit, offset)
                        DB-->>RagEnt: { rows, totalCount }
                        RagEnt->>RagEnt: new(ragRow)
                        RagEnt->>McpEnt: new(mcpRow)
                        RagEnt->>UserEnt: new(creatorRow)
                        RagEnt-->>Strat: { rows: [RagNode|McpNode + User], totalCount }
                    else Estrategia == RagCatalogStrategy (type == "rag")
                        Strat->>RagEnt: findPublic(filterSpec)
                        RagEnt->>DB: queryPublicRagNodes(filterSpec)
                        DB-->>RagEnt: { rows, totalCount }
                        RagEnt->>RagEnt: new(ragRow)
                        RagEnt->>UserEnt: new(creatorRow)
                        RagEnt-->>Strat: { rows: [RagNode + User], totalCount }
                    else Estrategia == McpCatalogStrategy (type == "mcp")
                        Strat->>McpEnt: findPublic(filterSpec)
                        McpEnt->>DB: queryPublicMcpNodes(filterSpec)
                        DB-->>McpEnt: { rows, totalCount }
                        McpEnt->>McpEnt: new(mcpRow)
                        McpEnt->>UserEnt: new(creatorRow)
                        McpEnt-->>Strat: { rows: [McpNode + User], totalCount }
                    end
                    Strat-->>Proxy: catalogPage { data[], totalCount, hasMore }
                    Proxy->>Redis: setEx(filterSpec.cacheKey, 60, catalogPage)
                    Redis-->>Proxy: "OK"
                end
                Proxy-->>Ctrl: catalogPage { data[], totalCount, hasMore }
                Ctrl-->>UI: 200 OK { data[], count: totalCount, hasMore } (Cache-Control: public, max-age=60)
            end
        end
    end

    %% 2. Consulta de Top Competitions y Top Trending con caché Redis
    rect rgb(245, 255, 245)
        Note over UI,DB: Flujo 2 — Rankings Públicos (GET /api/rags/top-competitions y /top-trending)
        UI->>Ctrl: obtenerTopCompetitions(limit)
        Ctrl->>Proxy: getOrFetchTopCompetitions(safeLimit)
        Proxy->>Redis: get("catalog:top_competitions:" + safeLimit)
        alt Cache HIT en Redis
            Redis-->>Proxy: cachedCompetitions[]
        else Cache MISS en Redis
            Redis-->>Proxy: null
            Proxy->>RagEnt: findTopCompetitions(safeLimit)
            RagEnt->>DB: rpcGetTopCompetitions(safeLimit)
            DB-->>RagEnt: topRagRows[] (visibility = 'public')
            RagEnt->>RagEnt: new(topRagRows)
            RagEnt-->>Proxy: topRagNodes[]
            Proxy->>RagEnt: getForkCounts(ragIds)
            RagEnt->>DB: rpcGetForkCounts(ragIds)
            DB-->>RagEnt: forksMap { rag_id -> fork_count }
            RagEnt-->>Proxy: forksMap
            Proxy->>CampEnt: findActiveByRagIds(ragIds)
            CampEnt->>DB: getActiveCampaignsByRagIds(ragIds)
            DB-->>CampEnt: campaignRows[]
            CampEnt->>CampEnt: new(campaignRows)
            CampEnt-->>Proxy: campaignsMap { rag_id -> Campaign }
            Proxy->>Redis: setEx("catalog:top_competitions:" + safeLimit, 60, enrichedCompetitions)
            Redis-->>Proxy: "OK"
        end
        Proxy-->>Ctrl: enrichedCompetitions[]
        Ctrl-->>UI: 200 OK { count, data: enrichedCompetitions[] }

        UI->>Ctrl: obtenerTopTrending(limit)
        Ctrl->>Proxy: getOrFetchTopTrending(safeLimit)
        Proxy->>Redis: get("catalog:top_trending:" + safeLimit)
        alt Cache MISS en Redis
            Redis-->>Proxy: null
            Proxy->>RagEnt: findTopTrending(safeLimit)
            RagEnt->>DB: rpcGetTopTrending(safeLimit)
            DB-->>RagEnt: trendingRagRows[] (visibility = 'public')
            RagEnt->>RagEnt: new(trendingRagRows)
            RagEnt-->>Proxy: trendingRagNodes[]
            Proxy->>RagEnt: getForkCounts(ragIds)
            RagEnt->>DB: rpcGetForkCounts(ragIds)
            DB-->>RagEnt: forksMap
            RagEnt-->>Proxy: forksMap
            Proxy->>Redis: setEx("catalog:top_trending:" + safeLimit, 60, enrichedTrending)
            Redis-->>Proxy: "OK"
        else Cache HIT en Redis
            Redis-->>Proxy: cachedTrending[]
        end
        Proxy-->>Ctrl: enrichedTrending[]
        Ctrl-->>UI: 200 OK { count, data: enrichedTrending[] }
    end

    %% 3. Consulta de Model Registry con ETag y caché Redis
    rect rgb(255, 250, 240)
        Note over UI,RegStore: Flujo 3 — Model Registry con ETag y Caché (GET /api/models/registry)
        UI->>Ctrl: obtenerModelRegistry(capability, ifNoneMatchEtag)
        Ctrl->>Proxy: getOrFetchModelRegistry(capability)
        Proxy->>Redis: get("catalog:model_registry:" + capability)
        alt Cache HIT en Redis
            Redis-->>Proxy: snapshot { payload, etag }
        else Cache MISS en Redis
            Redis-->>Proxy: null
            Proxy->>RegSvc: validarCapability(capability)
            RegSvc->>ModelEnt: isValidCapability(capability)
            ModelEnt->>RegStore: isValidCapability(capability)
            alt capability inválida
                RegStore-->>ModelEnt: false
                ModelEnt-->>RegSvc: false
                RegSvc-->>Proxy: Error(400, "Invalid capability")
                Proxy-->>Ctrl: Error(400, "Invalid capability")
                Ctrl-->>UI: 400 Bad Request
            else capability válida
                RegStore-->>ModelEnt: true
                ModelEnt-->>RegSvc: true
                Proxy->>RegSvc: buildRegistrySnapshot(capability)
                RegSvc->>ModelEnt: getProviderList()
                ModelEnt->>RegStore: getProviderList()
                RegStore-->>ModelEnt: providers[]
                ModelEnt-->>RegSvc: providers[]
                RegSvc->>ModelEnt: getProvidersWithModels(capability)
                ModelEnt->>RegStore: getProvidersWithModels(capability)
                RegStore-->>ModelEnt: providersWithModels[]
                ModelEnt->>ModelEnt: new(modelRows)
                ModelEnt-->>RegSvc: ModelDescriptor[]
                RegSvc->>RegSvc: computeEtag(payloadJson)
                RegSvc-->>Proxy: snapshot { payload: { providers, models, embeddingModels }, etag }
                Proxy->>Redis: setEx("catalog:model_registry:" + capability, 300, snapshot)
                Redis-->>Proxy: "OK"
            end
        end
        Proxy-->>Ctrl: snapshot { payload, etag }
        alt ifNoneMatchEtag == snapshot.etag
            Ctrl-->>UI: 304 Not Modified (ETag, Cache-Control: public, max-age=300)
        else ETag ausente o distinto
            Ctrl-->>UI: 200 OK { providers, models, embeddingModels } (ETag, Cache-Control: public, max-age=300)
        end
    end
    %% [OPT-FASES-TAIL] Fase 1 — Catalogo con un unico modelo Edge y landing sin video propio
    rect rgb(250, 245, 255)
        Note over Ctrl,RegStore: Fase 1 — ModelRegistry expone un unico modelo Edge activo por provider
        UI->>Ctrl: obtenerModelRegistry(capability, ifNoneMatch)
        Ctrl->>RegSvc: buildRegistrySnapshot(capability)
        RegSvc->>RegStore: getProvidersWithModels(capability)
        RegStore-->>RegSvc: provider edge-ai con edge-multilingual-e5-small activo (384d, ~90 MB)
        Note over RegSvc,RegStore: edge-bge-small-en-v1.5 y edge-nomic-embed-text-v1.5 quedan deprecated = true y removed = true (compatibilidad cero-ruptura: se conservan como descriptores)
        RegSvc-->>Ctrl: snapshot con un solo conjunto de pesos ONNX (~90 MB) en lugar de tres
        Ctrl-->>UI: 304 Not Modified (ETag SHA-256) o 200 OK con Cache-Control: public, max-age=300
        Note over UI,Redis: Fase 1 — la landing resuelve el video como enlace externo a youtube.com/@SolertisAI: 0 bytes de video salen de Vercel o de Render
        Note over Ctrl,Redis: Fase 0 — ipPreLimiter() (300 req/min por IP, memoria local) -> publicReadRateLimiter (prefix "public-read", 60/min) se evalua ANTES de CatalogReadCacheProxy, incluso para un cache HIT
        Note over Ctrl,DB: Fase 1 — render.yaml / LLMHelper.js:553: EDGE_AI_E5_PREFIXES_ENABLED = "false" (default opt-in) y MALLOC_ARENA_MAX = "2", SIGTERM/SIGINT: LLMHelper.releaseEdgePipelines() + Neo4jHelper.closeAllDrivers() + redisCache.disconnect()
    end
```

### 5.1 Niveles de Seguridad Transaccional (ACID y Cerramiento)

| Transacción / Operación | Cerramiento (*Locking*) | Aislamiento (ANSI SQL) | Consistencia | Durabilidad | Atomicidad |
| :--- | :--- | :--- | :--- | :--- | :--- |
| **Control de tráfico público** (`ipPreLimiter` + `publicReadRateLimiter` Redis `prefix: 'public-read'`) | **Sin bloqueo BD** (contadores en memoria local y script Lua atómico en Redis) | N/A (Redis / memoria de proceso) | **Eventual (Eventual)** | **En Memoria (No Durability)** | Evaluación atómica por IP (`300/min` local y `60/min` distribuido) antes de `CatalogReadCacheProxy`, protegiendo incluso cache *HIT* |
| **Lectura cacheada de catálogo y rankings** (`CatalogReadCacheProxy` en `GET /api/discover`, `/top-competitions`, `/top-trending`) | **Sin bloqueo BD** en cache *HIT* (lectura/escritura por clave en Upstash Redis, TTL `60 s`) | N/A (Upstash Redis) | **Eventual (Eventual)** (ventana de frescura acotada por TTL `60 s`) | **En Memoria (No Durability)** | Lectura o `setEx` atómico de página/ranking completo en Redis con clave determinística derivada de `CatalogFilterSpec` |
| **Consulta SQL en *cache miss*** (`discover_public_catalog`, `get_top_competitions`, `get_top_trending`, `get_fork_counts`) | Sin bloqueo exclusivo (lectura MVCC sobre `rag_nodes`, `mcp_nodes`, `campaigns`, `users` con `visibility = 'public'`) | **Read Committed** (default PostgreSQL) | **Fuerte (Strong)** por sentencia SQL | **Síncrona / Estricta (Strict)** (origen en PostgreSQL) | Solo lectura atómica por RPC (`UNION ALL` + `COUNT(*) OVER()` en `discover_public_catalog`), sin mutación de estado; en Fase 1 (`D03`), `get_top_trending`, `get_top_competitions` y `get_fork_counts` son exclusivas de `service_role` vía backend Express (`20261230120000_phase1_security_rpc_hardening.sql`). |
| **Lectura de Model Registry + `ETag`** (`GET /api/models/registry`) | **Sin bloqueo BD** (caché en `CatalogReadCacheProxy` TTL `300 s` sobre `ModelRegistryStore` en memoria) | N/A (Upstash Redis / memoria) | **Eventual (Eventual)** (TTL `300 s` + validación `If-None-Match` / `304 Not Modified`) | **En Memoria (No Durability)** | Snapshot inmutable del catálogo de modelos y `ETag` SHA-256 precalculado servidos atómicamente |

---

> [!NOTE]
> **Postcondición y Trazabilidad de Estereotipos**:
> - **`<<boundary>>`**: `LandingCatalogPageUI`, `Database`, `RedisCache` y `ModelRegistryStore`.
> - **`<<interface>>`**: `ICatalogQueryStrategy`.
> - **`<<control>>`**: `control_ExplorarCatalogoGlobal` (Facade y fabricación pura), `SafeSearchFilterBuilder`, `CatalogReadCacheProxy`, `RagCatalogStrategy`, `McpCatalogStrategy`, `UnifiedDiscoverSqlStrategy` y `ModelRegistryService`.
> - **`<<entity>>`**: `CatalogFilterSpec`, `User`, `RagNode`, `McpNode`, `Campaign` y `ModelDescriptor`.

---

## 6. Persistencia, Infraestructura y Recursos

### Objetos de Base de Datos ([DER_02_Nodos_RAG_Config_Fuentes_Ingesta](../D_entidad_Relacion/DER_02_Nodos_RAG_Config_Fuentes_Ingesta.md), [DER_03_Campanas_Escrow_RLHF_RAGAS](../D_entidad_Relacion/DER_03_Campanas_Escrow_RLHF_RAGAS.md), [DER_05_Servidores_MCP_Comunidad_Scripts_Discusiones](../D_entidad_Relacion/DER_05_Servidores_MCP_Comunidad_Scripts_Discusiones.md))

| Tipo | Objeto | Operación en CU22 |
| :--- | :--- | :--- |
| **Tabla** | `public.rag_nodes` | Lectura pública (`visibility = 'public'`) en `RagCatalogStrategy`, `discover_public_catalog` y rankings. |
| **Tabla** | `public.mcp_nodes` | Lectura pública (`visibility = 'public'`) en `McpCatalogStrategy` y `discover_public_catalog`. |
| **Tabla** | `public.campaigns` | Enriquecimiento de premios y estado activo en `top-competitions`. |
| **Tabla** | `public.users` | Proyección pública de `username` y `avatar_*` de los creadores. |
| **RPC** | `discover_public_catalog` | Búsqueda unificada `UNION ALL` con paginación SQL real (`COUNT(*) OVER()`). |
| **RPC** | `get_top_competitions` / `get_top_trending` / `get_fork_counts` | Rankings públicos corregidos (`visibility = 'public'`, `SET search_path = public, pg_temp`) y conteo agregado de forks; en Fase 1 (`D03`), `20261230120000_phase1_security_rpc_hardening.sql` revoca `EXECUTE` a `PUBLIC, anon, authenticated` (exclusivas de `service_role`, servidas vía `/api/rags/top-trending` y `/api/rags/top-competitions`). |

### Infraestructura y Recursos

| Componente | Especificación / Recurso | Función en CU22 |
| :--- | :--- | :--- |
| **Frontend Web** | [02_Vercel_Edge_CDN](../Recursos_hardware/02_Vercel_Edge_CDN.md) (Next.js 16) | Renderiza `LandingCatalogPageUI` de forma determinística SSR/CSR (tráfico cero anónimo en `/`, `/docs`, `/terminos`, `/early-adopter`; `AuthContext` sin `DELETE /api/auth/session` en `INITIAL_SESSION` sin sesión y con reset de `lastSyncedTokenRef` en `finally` de `signOut()`; `page.tsx` gateando `mcp-search`; sin `loadRegistry()` global en `Providers.tsx`, `D14`), aplica `useRagQueries` (`refetchOnWindowFocus: false`, sin retries `4xx` vía `ApiRequestError.statusCode`), error boundaries (`app/error.tsx`, `app/global-error.tsx` anti-bucle `ChunkLoadError` en `sessionStorage`, `app/not-found.tsx`), distinción `404` vs `503/0` con `"Reintentar"` en `/rag/[id]` y `/r/[slug]` (`D15`), SEO resiliente Server Component (`generateMetadata` vía `lib/serverApi.ts`: URL absoluta, timeout `2.5s`, `revalidate: 300`, `try/catch`), layouts estáticos `/docs` y `/early-adopter`, `robots.ts` (`Disallow: /admin`) + `sitemap.ts` (`revalidate: 5m`), `metadataBase` y `--font-*` unificados sin `<link>` duplicado de Google Fonts en `layout.tsx`, `data/modelRegistry.fallback.json` vía `scripts/sync-model-registry.mjs`, atributos `id`/`name`/`htmlFor`/`aria-label` (`D22`), y enlaza video externo a YouTube (`0` bytes de video servidos). |
| **Backend API** | [03_Render_Backend_API_Workers](../Recursos_hardware/03_Render_Backend_API_Workers.md) (Node.js 22) | Ejecuta `control_ExplorarCatalogoGlobal`, `SafeSearchFilterBuilder`, `ModelRegistryService` (`edge-multilingual-e5-small` `384d`) y `publicReadRateLimiter`. |
| **Caché & Rate Limiting** | [05_Upstash_Redis](../Recursos_hardware/05_Upstash_Redis.md) | Cachea resultados de catálogo/rankings (TTL `60 s`), snapshot + `ETag` de `ModelRegistry` (TTL `300 s`) y contadores `ratelimit:public-read:*`. |
| **Base de Datos** | [06_Supabase_Cloud](../Recursos_hardware/06_Supabase_Cloud.md) (PostgreSQL) | Ejecuta las RPCs públicas de descubrimiento y rankings en *cache miss*. |
| **Catálogo Externo** | [09_Servicios_Externos_APIs](../Recursos_hardware/09_Servicios_Externos_APIs.md) | Metadatos de proveedores LLM/Embeddings expuestos en `ModelRegistryStore`. |
