relacionado con
- [D_Componentes_Global](../D_Componentes_Global.md)
- [D_Despliegue_Global](../D_Despliegue_Global.md)
- [Plan_Contingencia_Alta_Demanda](../Plan_Contingencia_Alta_Demanda.md)
- [00_Matriz_Resumen_Hardware](00_Matriz_Resumen_Hardware.md)
- [03_Render_Backend_API_Workers](03_Render_Backend_API_Workers.md)

# Nodo 05: Upstash Serverless Redis (`us-west-2`)

> **Rol en la topología (`D_Componentes.md` / `D_Despliegue_Global.md`):** Capa transversal serverless de caché y estado distribuido sobre TLS (`rediss://:6379` en Oregon `us-west-2`, misma región que Render). Aloja el **Route Registry** (`rag:route:<slug>`), **Query & Embedding Cache** (`rag:qemb:*`, `rag:qctx:*`), **Rate Limiting** (`rateLimiter.js` y `ragTenantProtection.js` por `(rag_id, IP)`), **API Key Cache** (`apikey:hash:*`), **MCP Sessions** (`mcp:session:*`), **Catalog Cache** (`catalog:*`), **Anti-spam Dedup** (`CU16`) y **Presupuesto Diario LLM Subsidiado** (`guard:llm:daily_subsidized_calls:*`).
> **Plan actual (`Plan_Contingencia_Alta_Demanda.md:22`, `D_Despliegue_Global.md:192`):** **Upstash Redis Tier Free** (política `Eviction: ON`, límite **500,000 comandos/mes** o 10k/día en planes legacy). Delante de Upstash, `lib/redisCache.js` opera con **micro-caché L1 en RAM (`10s`, allowlist acotada a `1,000` entradas / `<= 256 KB` ≈ `1–3 MB` RAM, kill-switch `REDIS_L1_TTL_MS=0`)**, script Lua dual atómico **`incrementDualWindow`** (`1 RTT`, con cortocircuito anti-noisy-neighbor) y throttle adaptativo **`mcpSessionContext.touchSession`** (`min(60s, ttlMs/3)`). Si falta o falla Redis, degrada automáticamente a un `Map` en memoria local (máx. `10,000` entradas).
> **Tipo de nodo:** **Nube con Autoescalado Elástico / Serverless Multi-Tenant** (cuota mensual de comandos y memoria).

---

## 1. Presupuesto Máximo de Recursos y Margen de Seguridad

### Cálculo de Capacidad Útil Máxima (Fórmula de Margen de Seguridad)
- **Paso 1 — Overhead Fijo:** En un servicio Serverless administrado como Upstash Redis, el overhead de sistema/TLS/metadatos de claves Redis es ~**10%** de la memoria asignada (256 MB en Free tier → ~26 MB de overhead de diccionario/TLS).
- **Paso 2 — Margen de Seguridad (Nube con Autoescalado Elástico: 30% – 40%, usando 35%):**
  - **Capacidad Útil Máxima:** **65%** de la capacidad neta (crítico especialmente en la **cuota de 500,000 comandos/mes** para no agotar el tier gratuito a mitad de mes durante un pico).

| Recurso               | Presupuesto Bruto (Upstash Free Tier)                                                  | Overhead Fijo (Paso 1: 10%)     | Capacidad Neta   | Margen de Seguridad (35%) | Capacidad Útil Máxima (65% Neto)                                                                                                                                                                                                                                                                       |
| :-------------------- | :------------------------------------------------------------------------------------- | :------------------------------ | :--------------- | :------------------------ | :----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **RAM**               | **256 MB** (Tier Free estándar)                                                        | 26 MB (diccionario Redis + TLS) | 230 MB           | 80 MB                     | **~150 MB útiles** *(con `Eviction: ON`)*                                                                                                                                                                                                                                                              |
| **vCPU / Throughput** | **~1,000 – 2,000 RPS** serverless compartido *(límite real: **500,000 comandos/mes**)* | —                               | 500,000 cmds/mes | 175,000 cmds/mes          | **~325,000 comandos/mes** (~10,800 cmds/día promedio)                                                                                                                                                                                                                                                  |
| **Disco**             | Persistente gestionado por Upstash (256 MB snapshot)                                   | —                               | —                | —                         | Gestionado por Upstash                                                                                                                                                                                                                                                                                 |
| **Ancho de banda**    | **10 GB/mes** (o 50 GB según plan)                                                     | 0.5 GB                          | 9.5 GB           | 3.3 GB                    | **~6.2 GB/mes**                                                                                                                                                                                                                                                                                        |
| **Cuotas de tiempo**  | **Máximo operativo / espera por usuario:**                                             | —                               | —                | —                         | • `connectTimeout` (`redisCache.js` / `rateLimiter.js`): **2,000 ms**<br/>• `maxRetriesPerRequest`: **1** (`enableOfflineQueue: false`, fail-open inmediato a memoria)<br/>• TTLs: Route `300s`, Emb `3600s`, Context `120s–3600s`, Catalog `60s`, API Key `60s`, MCP Session `900s`, LLM Budget `26h` |

---

## 2. Servicios en el Nodo — Valores Promedio (Uso Normal: ~5–15 usuarios concurrentes)

Tras la **Fase 2B** (micro-caché L1 `10s` allowlist `1,000` entradas / `<= 256 KB` + `Singleflight` + Lua dual `incrementDualWindow` `1 RTT` + throttle adaptativo `touchSession`), el consumo efectivo baja de **`3–10`** a **`~0.4–1.5 cmds/req`**, extendiendo **4×–8×** la cuota gratuita de `500k cmds/mes` (con `kill-switch` en caliente `REDIS_L1_TTL_MS=0`).

| Servicio                                                                          |                                          Carga (RPS )                                           |    Réplicas    |      CPU       |                       RAM Total                        |   Red (Mbps Pico)   |  Disco  |              Pool Conexiones DB               | [Ordenes_Complejidad_Big_O](Ordenes_Complejidad_Big_O.md) por consulta/usuario                  |     |
| :-------------------------------------------------------------------------------- | :---------------------------------------------------------------------------------------------: | :------------: | :------------: | :----------------------------------------------------: | :-----------------: | :-----: | :-------------------------------------------: | :-------------------------------------------------------------------- | --- |
| **Rate Limiting (`rateLimiter.js` + `ragTenantProtection.js`)** (`CU01–CU22`)     |                                          5 – 20 cmds/s                                          |   Serverless   |   Compartido   |              ~2 – 5 MB (ventanas 60s–15m)              |     < 0.2 Mbps      |   N/A   | 2 clientes `ioredis` desde `solertis-backend` | $O(1)$ (`INCR` + `EXPIRE` / `MULTI`)                                  |     |
| **RAG Query & Embedding Cache (`rag:qemb:*`, `rag:qctx:*`)** (`CU08, CU11, CU12`) |                                          1 – 4 cmds/s                                           |   Serverless   |   Compartido   | ~15 – 40 MB (vectores `384d`–`1536d` + contexto texto) |   0.2 – 0.8 Mbps    |   N/A   |           Compartido (`redisCache`)           | $O(1)$ (`GET` / `SETEX` por SHA-256)                                  |     |
| **Route Registry, API Key Cache, Catalog & Model Registry** (`CU01, CU10, CU22`)  |                                          2 – 8 cmds/s                                           |   Serverless   |   Compartido   |                       ~5 – 15 MB                       |   0.1 – 0.5 Mbps    |   N/A   |           Compartido (`redisCache`)           | $O(1)$ (`GET`/`SETEX`/`DEL`); $O(N)$ `SCAN` solo al invalidar prefijo |     |
| **MCP Sessions, Anti-Spam Dedup & LLM Daily Budget** (`CU12, CU16, CU23/24`)      |                                         0.5 – 2 cmds/s                                          |   Serverless   |   Compartido   |                         < 2 MB                         |     < 0.1 Mbps      |   N/A   |           Compartido (`redisCache`)           | $O(1)$ (`SET NX EX` / `INCR`)                                         |     |
| **TOTAL NODO (Promedio)**                                                         | **~8.5 – 34 cmds/s** *(~730k+ cmds/día si continuo, pero con tráfico intermitente ~5k–15k/día)* | **Serverless** | **< 5% cuota** |         **~22 – 62 MB** *(bajo 150 MB útiles)*         | **~0.5 – 1.6 Mbps** | **N/A** |       **2 conexiones TLS (`ioredis`)**        | —                                                                     |     |

---

## 3. Servicios en el Nodo — Valores Pico (100 Usuarios Activos a la Vez)

Con **100 usuarios activos simultáneamente** generando **40 – 90 RPS** en `solertis-backend`, y un promedio optimizado de **`~0.4 – 1.5 cmds/req`** (Fase 2B: L1 + `Singleflight` + `incrementDualWindow` + `touchSession`), Upstash recibe solo **~16 – 135 cmds/s** en lugar de los **180 – 405 cmds/s** previos.

| Servicio                                                        |                   Carga (RPS )                   |    Réplicas    |           CPU            |                               RAM Total                               |  Red (Mbps Pico)   |  Disco  |  Pool Conexiones DB  | [Ordenes_Complejidad_Big_O](Ordenes_Complejidad_Big_O.md) por consulta/usuario     |
| :-------------------------------------------------------------- | :----------------------------------------------: | :------------: | :----------------------: | :-------------------------------------------------------------------: | :----------------: | :-----: | :------------------: | :------------------------------------------------------- |
| **Rate Limiting (`rateLimiter.js` + `ragTenantProtection.js`)** |               **120 – 270 cmds/s**               |   Serverless   |        Compartido        |                              ~10 – 20 MB                              |   0.5 – 1.5 Mbps   |   N/A   |   2 conexiones TLS   | $O(1)$ por comando                                       |
| **RAG Query & Embedding Cache (`rag:qemb:*`, `rag:qctx:*`)**    |                **30 – 75 cmds/s**                |   Serverless   |        Compartido        |              **60 – 130 MB** (mayor variedad de queries)              |     2 – 6 Mbps     |   N/A   |      Compartido      | $O(1)$ (`GET` / `SETEX`)                                 |
| **Route Registry, API Key Cache, Catalog & Model Registry**     |                **20 – 45 cmds/s**                |   Serverless   |        Compartido        |                              ~15 – 30 MB                              |     1 – 3 Mbps     |   N/A   |      Compartido      | $O(1)$ lectura / $O(N)$ `SCAN` en mutaciones de catálogo |
| **MCP Sessions, Anti-Spam Dedup & LLM Daily Budget**            |                **10 – 15 cmds/s**                |   Serverless   |        Compartido        |                               ~2 – 5 MB                               |     < 0.5 Mbps     |   N/A   |      Compartido      | $O(1)$                                                   |
| **TOTAL NODO (Pico 100 Usuarios)**                              | **~180 – 405 cmds/s** *(~1.08M–2.43M cmds/hora)* | **Serverless** | **Dentro de límite RPS** | **~87 – 185 MB** *(roza/supera 150 MB útiles → actúa `Eviction: ON`)* | **~3.5 – 11 Mbps** | **N/A** | **2 conexiones TLS** | —                                                        |

### Cuotas Numéricas de Rate Limiting en Redis (`rateLimiter.js` y `ragTenantProtection.js`)
- **`createRagRateLimiter` (CU01):** Keying por **IP normalizada** (`ratelimit:create-rag:<ip>`) al ejecutarse **antes de `authorize()`**.
- **`ragTenantIngestLimiter` (CU02):** **8 req/min por IP** y **20 req/min por nodo RAG** (`rag_id`).
- **`actionRateLimiter` (CU06):** **20 acciones/min por IP** (clave `ratelimit:action:<ip>`).
- **`adminRateLimiter` (CU17/CU18/CU19):** Prefijo dedicado `prefix: 'admin'` (`ratelimit:admin:<ip>`).
- **`edgeBatchRateLimiter` (CU02):** `max: 400` lotes por ventana para cargas Edge AI (`POST /api/rags/:id/ingest/edge-chunks`).
- **Caché de Dashboard Admin (Fase 4 Final):** clave **`admin:dashboard:v1:*`** (TTL **`60s`** + `Singleflight` + invalidación inmediata desde `control_AuditarFinanzasYTesoreria` en `updateTreasury`, `createExpense`, `deleteExpense`, `createAsset`, `deleteAsset`, `runCostEtl` e `importCsv`), respaldada por la RPC única `get_admin_dashboard_snapshot`.

### Aislamiento de Secretos y Estado Solo-RAM (Fase 4 Final — `D17`–`D22`)
- **CERO escrituras Redis de campos `*_enc`:** `backend/lib/inferenceContextCache.js` almacena `(ragConfig, ragNode)` para `/v1` y `/mcp` exclusivamente en RAM local de proceso (`BoundedLruMap`, máx. `200`, TTL `30s`, sin cacheo de `null`).
- **Micro-caché JWT `<= 30s` solo en RAM:** reside únicamente en proceso Node (`maxSize: 2000`, nunca en Redis), exige `exp` numérico futuro, soporta revocación inmediata por token/usuario y **excluye estrictamente a `AdminAuthProxy`** (siempre GoTrue live + AAL2).

### Veredicto de Capacidad (Realidad Actual)
- **Cuello de botella #2 (`Plan_Contingencia_Alta_Demanda.md:22`):** Aunque Upstash soporta fácilmente 180–405 cmds/s en latencia/RAM (`Eviction: ON`), la **cuota gratuita de 500,000 comandos/mes se agota en ~15 a 30 minutos** bajo un pico sostenido de 100 usuarios activos a la vez.
- **Degradación automática:** Al agotarse la cuota o fallar TLS (`connectTimeout: 2000 ms`), `lib/redisCache.js` y `rateLimiter.js` degradan automáticamente al fallback en memoria local (`Map` de `10,000` entradas), evitando caída de la API pero incrementando la presión de lectura directa sobre Neo4j/Supabase.
