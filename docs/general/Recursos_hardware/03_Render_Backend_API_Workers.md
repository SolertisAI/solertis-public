relacionado con
- [D_Componentes_Global](../D_Componentes_Global.md)
- [D_Despliegue_Global](../D_Despliegue_Global.md)
- [Plan_Contingencia_Alta_Demanda](../Plan_Contingencia_Alta_Demanda.md)
- [00_Matriz_Resumen_Hardware](00_Matriz_Resumen_Hardware.md)
- [04_Render_Neo4j_Community_Docker](04_Render_Neo4j_Community_Docker.md)
- [05_Upstash_Redis](05_Upstash_Redis.md)
- [06_Supabase_Cloud](06_Supabase_Cloud.md)
- [07_Neo4j_AuraDB_Personal_y_BYODB](07_Neo4j_AuraDB_Personal_y_BYODB.md)

# Nodo 03: Render.com Compute — `solertis-backend` (API + Workers + Crons)

> **Rol en la topología (`D_Componentes.md` / `D_Despliegue_Global.md` / `render.yaml`):** Monolito modular **Node.js 22 LTS + Express 5** en Oregon (`us-west-2`), puerto `5000`, expuesto como `https://api.solertis.dev`. Ejecuta en **un único proceso**: el API Gateway REST/SSE/MCP (20 controladores `control_*` + 8 Proxies + `Neo4jTenantRouter`), inferencia local ONNX (`Xenova/multilingual-e5-small`), `SystemMetricsCollector` + `SystemHealthGovernor` (`CU23`/`CU24`), todos los **workers asíncronos** (`JobQueueService`, `RagSyncOutboxWorker`, `FinancialOutboxWorker`) y **7 crons** (`EscrowReconciliationService`, `CampaignReconciliationService`, `auraHeartbeatCron`, `AnalyticsAggregator`, `ContinuousLearningCron`, `ObservationCleaner`, `PendingQueuePurger`, más `KeyVaultService`).
> **Plan actual (`render.yaml:7,60-61`):** Render Web Service **`plan: starter`** (**512 MB RAM / 0.5 vCPU compartido**, 1 sola réplica por sesiones SSE MCP `DT12`).
> **Tipo de nodo:** **Servidor Único / Fijo** (1 instancia sin autoescalado horizontal).

---

## 1. Presupuesto Máximo de Recursos y Margen de Seguridad

### Cálculo de Capacidad Útil Máxima (Fórmula de Margen de Seguridad)
- **Paso 1 — Overhead Fijo (SO Linux/cgroup + Node.js 22 V8 base + Pino):**
  - *Nota crítica de realidad:* La regla estándar de servidores recomienda reservar 1–2 GB de RAM y 0.5–1 vCPU de overhead fijo; **el plan Render Starter (512 MB / 0.5 vCPU) está por debajo de ese mínimo**. Aplicando la proporción mínima real del contenedor (`15%` RAM + `20%` CPU para kernel/cgroup/Node base):
  - **RAM Overhead:** **~77 MB** (15% de 512 MB).
  - **vCPU Overhead:** **~0.10 vCPU** (20% de 0.5 vCPU para event loop base, Pino JSON y timers).
- **Paso 2 — Margen de Seguridad (Servidor Único / Fijo: 25% – 30%, usando 28%):**
  - **Capacidad Útil Máxima:** **72%** de la capacidad neta (coincide con el umbral `NORMAL < 72%` de `SystemHealthGovernor`, `368.6 MB` RSS bruto; a `>= 85%` / `435.2 MB` entra en `CRITICAL`).

| Recurso | Presupuesto Bruto (`plan: starter`) | Overhead Fijo (Paso 1) | Capacidad Neta | Margen de Seguridad (28%) | Capacidad Útil Máxima (72% Neto) |
| :--- | :--- | :--- | :--- | :--- | :--- |
| **RAM** | **512 MB** (`CONTAINER_MEMORY_LIMIT_MB=512`) | 77 MB (15% Linux/Node base) | 435 MB | 122 MB | **~313 MB útiles** *(~368 MB RSS total antes de `ELEVATED`)* |
| **vCPU** | **0.5 vCPU** (compartido) | 0.10 vCPU | 0.40 vCPU | 0.11 vCPU | **~0.29 vCPU** |
| **Disco** | **Efímero** (~2 GB build/node_modules + `/tmp`; sin Persistent Disk) | ~450 MB (`node_modules` + cache) | ~1,550 MB | ~434 MB | **~1,116 MB efímeros** *(archivos vía `multer` en RAM/tmp)* |
| **Ancho de banda** | **100 GB/mes** incluidos en Starter (~**100 Mbps** enlace red Render) | 5 Mbps (heartbeats/logs) | 95 Mbps | 26.6 Mbps | **~68.4 Mbps** sostenidos |
| **Cuotas de tiempo** | **Máximo operativo / espera por usuario:** | — | — | — | • `Neo4jHelper` Read-Only Cypher: **$\le$ 10,000 ms** (`limit <= 500`)<br/>• `MandatoryRagScopeWrapper` Tx: **12,000 ms** (máx. **15,000 ms**)<br/>• `SsrfProtectionProxy` (MCP): **30,000 ms** (`504 TOOL_TIMEOUT`)<br/>• `PayPalService` OAuth/Orders: **15,000 ms**<br/>• `PostgreSqlClient` (SQL externo): **3,000 ms** conn / **30,000 ms** query<br/>• `redisCache`: **2,000 ms** `connectTimeout`<br/>• `SystemHealthGovernor` histéresis recuperación: **300,000 ms** (5 min) |

---

## 2. Servicios en el Nodo — Valores Promedio (Uso Normal: ~5–15 usuarios concurrentes)

| Servicio | Carga (RPS ) | Réplicas | CPU | RAM Total | Red (Mbps Pico) | Disco | Pool Conexiones DB | [Ordenes_Complejidad_Big_O](Ordenes_Complejidad_Big_O.md) por consulta/usuario |
| :--- | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :--- |
| **API Gateway Express 5 + Proxies (`helmet`, `cors`, `pino-http`, `Auth`, `Ownership`, `AdminAuthProxy`, `SsrfProxy`)** (`CU01–CU22`) | 1.5 – 5 RPS | 1 | 0.03 – 0.06 vCPU | 55 – 75 MB | 1 – 3 Mbps | Efímero (logs stdout) | 0 (delega a repos) | $O(1)$ middleware + $O(1)$ verificación JWT/HMAC |
| **Inferencia RAG, OpenAI `/v1` & MCP Server (`/mcp/rags`)** (`CU08, CU11, CU12`) | 0.5 – 2 RPS (SSE + JSON) | 1 | 0.04 – 0.08 vCPU | 45 – 70 MB | 2 – 5 Mbps (SSE + LLM) | 0 MB | Neo4j pool `<= 20`; Supabase HTTPS; Redis `1` conn | $O(1)$ cache hit / $O(\log V)$ HNSW + $O(1)$ máx. 3 rondas ReAct |
| **ONNX Local `LLMHelper` (`Xenova/multilingual-e5-small` `q8`, 1 hilo)** (`CU02, CU08`) | 0.1 – 0.5 req/s (cache miss) | 1 (`pipelineCache`, TTL 5m) | 0.05 – 0.10 vCPU (en inferencia) | **90 – 130 MB** (cuando cargado; `0` tras TTL 5m) | 0 Mbps (cacheado tras descarga) | ~90 MB cache `/tmp` | 0 | $O(1)$ por query corta ($\le 512$ tokens) / $O(C)$ en ingesta |
| **Catálogo, Comunidad, Feedback, Perfil, PayPal & Admin** (`CU01, CU03, CU04, CU07, CU09, CU10, CU13, CU15–CU22`) | 0.8 – 2.5 RPS | 1 | 0.02 – 0.04 vCPU | 25 – 35 MB *(+ **~1–3 MB** micro-caché L1 `10s`, máx. `1,000` entradas `<= 256 KB`, kill-switch `REDIS_L1_TTL_MS=0`)* | 0.5 – 2 Mbps | Efímero (`avatars <= 2MB`) | Supabase HTTPS + Redis `1` conn | $O(1)$ cache L1/Redis (`Singleflight` + `_invalidationEpoch`) / $O(\log N)$ RPCs PostgreSQL |
| **`JobQueueService` (`15` handlers, `AdaptivePollScheduler` `1s → 15s` + `wake()`, 1 job secuencial)** (`CU02, CU05, CU06, CU14`) | 0.06 – 1 poll/s adaptativo (0.05–0.2 jobs/s) | 1 | 0.02 – 0.05 vCPU | 20 – 40 MB | 0.2 – 1 Mbps | Efímero | 1 claim RPC (`SKIP LOCKED`) | $O(C)$ chunks (`batch=20`) / $O(\log N)$ claim |
| **`RagSyncOutboxWorker` + `FinancialOutboxWorker` (`AdaptivePollScheduler` `1s → 15s` + `wake()`)** (`CU02, CU17`) | Adaptativo (1s activo → 15s idle) | 1 | 0.01 – 0.02 vCPU | 10 – 15 MB | < 0.5 Mbps | 0 MB | 1 claim RPC (`batch <= 10`) | $O(B)$ con $B \le 10$ (`UNWIND` batch 50 en Neo4j) |
| **Crons & `SystemHealthGovernor`** (`Escrow 1m`, `Campaign 1m`, `Aura 36h`, `Analytics 6h`, `Learn 24h`, `Cleaners 24h`, `Metrics 15s/60s`, `KeyVault 5m`) (`CU23, CU24`) | ~0.1 req/s promedio | 1 | < 0.01 vCPU | 10 – 15 MB | < 0.2 Mbps | 0 MB | 1 llamada/60s (`get_queue_health_counts()`) | $O(1)$ métricas / $O(B)$ batches `<= 100` o `<= 500` |
| **TOTAL NODO (Promedio)** | **~2.5 – 8 RPS** | **1** | **~0.17 – 0.36 vCPU** *(cerca de 0.29–0.40 netos)* | **~255 – 380 MB RSS** *(dentro de `NORMAL < 368.6 MB`)* | **~4 – 11 Mbps** | **~90 MB + `node_modules`** | **Pool Neo4j `<= 20` + Redis `2` + Supabase HTTPS** | — |

---

## 3. Servicios en el Nodo — Valores Pico (100 Usuarios Activos a la Vez)

Con **100 usuarios activos simultáneamente** (ej. 50–70 chateando/navegando catálogo + 10–15 invocando API `/v1` o MCP + 5–10 ejecutando ingestas/evaluaciones), la carga agregada en `solertis-backend` sube a **~40–90 RPS** (acotada por los rate limiters: `ragTenantQueryLimiter` 25 RPM/IP y 150 RPM/RAG, `v1` 60 RPM, `mcp` 120 RPM).

| Servicio                                                                            |                 Carga (RPS )                 |         Réplicas          |                                  CPU                                   |                              RAM Total                              |  Red (Mbps Pico)   |         Disco          |               Pool Conexiones DB                | [Ordenes_Complejidad_Big_O](Ordenes_Complejidad_Big_O.md) por consulta/usuario             |
| :---------------------------------------------------------------------------------- | :------------------------------------------: | :-----------------------: | :--------------------------------------------------------------------: | :-----------------------------------------------------------------: | :----------------: | :--------------------: | :---------------------------------------------: | :--------------------------------------------------------------- |
| **API Gateway Express 5 + Proxies** (`CU01–CU22`)                                   |               **40 – 90 RPS**                |             1             |                          **0.18 – 0.30 vCPU**                          |           90 – 130 MB (buffers HTTP/SSE + maps fallback)            |    15 – 30 Mbps    |        Efímero         |                        0                        | $O(1)$ Redis / $O(W)$ si cae a fallback memoria                  |
| **Inferencia RAG SSE, `/v1` & MCP Server** (`CU08, CU11, CU12`)                     | **20 – 45 RPS** (30–60 streams SSE abiertos) |             1             |                          **0.20 – 0.35 vCPU**                          |    **110 – 170 MB** (sockets SSE + buffers JSON + `mcpSessions`)    |  **25 – 50 Mbps**  |          0 MB          | Neo4j pool `20` saturado; Redis; Supabase HTTPS | $O(\log V)$ HNSW / $O(V_{\text{rag}}\cdot D)$ si fallback coseno |
| **ONNX Local `LLMHelper` (`Xenova/multilingual-e5-small`)** (`CU02, CU08`)          |             3 – 10 embeddings/s              |   1 (`1` hilo intraOp)    |           **0.35 – 0.45 vCPU** *(cola síncrona por 1 hilo)*            |       **160 – 220 MB** (modelo `q8` + tensores concurrentes)        |       0 Mbps       |         ~90 MB         |                        0                        | $O(C)$ por ingesta; bloqueo parcial de Event Loop si `C` es alto |
| **Catálogo, Comunidad, Feedback, Perfil, PayPal & Admin** (`CU13, CU16, CU20–CU22`) |               **15 – 35 RPS**                |             1             |                            0.08 – 0.15 vCPU                            |                             45 – 70 MB                              |    8 – 15 Mbps     | Efímero (`multer 5MB`) |             Supabase HTTPS + Redis              | $O(1)$ cache hit / $O(\log N)$ PG                                |
| **`JobQueueService` (`15` handlers: `ingest-file`, `evaluate-ragas`, `ingest-sql`, etc.)** | `AdaptivePollScheduler` `1s → 15s` + `wake()` (cola `> 20` jobs) | 1 (pausado en `CRITICAL`) |                          **0.15 – 0.25 vCPU**                          |          **80 – 140 MB** *(2–3 ingestas/PDFs en memoria)*           |    5 – 12 Mbps     |        Efímero         |        1 claim + SQL externo (`max: 5`)         | $O(C)$ chunks (`batch=20`) + $O(V)$ `UNWIND`                     |
| **`RagSyncOutboxWorker` + `FinancialOutboxWorker`**                                 | `AdaptivePollScheduler` `1s → 15s` + `wake()` (batches `= 10`) |             1             |                            0.04 – 0.08 vCPU                            |                             20 – 35 MB                              |     2 – 5 Mbps     |          0 MB          |           1 claim RPC (`SKIP LOCKED`)           | $O(B)$ ($B=10$)                                                  |
| **Crons & `SystemHealthGovernor`** (`CU23, CU24`)                                   |                  0.15 req/s                  |             1             |                 0.02 vCPU (difiere crons no urgentes)                  |                             15 – 20 MB                              |     < 0.5 Mbps     |          0 MB          |      1 llamada/60s (`get_queue_health_counts()`) | $O(1)$ métricas                                                  |
| **TOTAL NODO (Pico 100 Usuarios)**                                                  |               **~40 – 90 RPS**               |           **1**           | **~1.02 – 1.60 vCPU** *(**SATURA** 0.5 vCPU → EventLoop p95 > 350 ms)* | **~520 – 785 MB RSS** *(**EXCEDE** 512 MB → **`OOMKilled` / 502**)* | **~55 – 112 Mbps** |  **~90 MB + buffers**  |            **Neo4j `20/20` en cola**            | —                                                                |

### Veredicto de Capacidad (Realidad Actual)
- **Cuello de botella #1 de todo el sistema (`Plan_Contingencia_Alta_Demanda.md:21`):** Con **100 usuarios activos simultáneos** ejecutando chat SSE + ingestas/ONNX, `solertis-backend` en **Render Starter (512 MB RAM / 0.5 vCPU)** **supera su Capacidad Útil Máxima (313 MB / 0.29 vCPU)** y el límite físico de 512 MB.
- **Comportamiento real implementado:** Antes del `OOMKilled`, `SystemHealthGovernor` (`CU24`) detecta RSS $\ge 72\%$ (`ELEVATED`: libera pipelines ONNX, extiende caché RAG a 20m, baja rate limits a `10/IP`, difiere crons) y a $\ge 85\%$ (`CRITICAL`: pausa `JobQueueService`, activa `emergencyFreeze` `503 COMMUNITY_CAPACITY_WAITLIST` en ingestas gratuitas, caché 1h, alerta Telegram/Webhook). Aun así, 100 usuarios concurrentes reales requieren escalar verticalmente a **Render Standard (2 GB RAM / 1 vCPU)** o **Pro (4 GB RAM / 2 vCPU)** y separar `RUN_BACKGROUND_WORKERS=true` en un worker dedicado.
