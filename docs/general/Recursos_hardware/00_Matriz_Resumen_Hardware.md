relacionado con
- [D_Componentes_Global](../D_Componentes_Global.md)
- [D_Despliegue_Global](../D_Despliegue_Global.md)
- [D_CU](../D_CU.md)
- [Plan_Contingencia_Alta_Demanda](../Plan_Contingencia_Alta_Demanda.md)

# Matriz Resumen de Recursos Hardware — Solertis (Realidad Actual)

> **Propósito:** Consolidar la topología física y de despliegue real de **Solertis** (`D_Componentes.md`, `D_Despliegue_Global.md`, `render.yaml`, `Dockerfile`) comparando el **Presupuesto Bruto**, la **Capacidad Útil Máxima** (tras restar *Overhead Fijo* y aplicar *Margen de Seguridad*), el **Consumo Promedio** y el **Consumo Pico estimado para 100 usuarios activos a la vez**.

---

## 1. Mapa de Nodos de Hardware / Despliegue

1. **[01_Cliente_Navegador_Edge](01_Cliente_Navegador_Edge.md)** — Navegador Cliente (WebUI Next.js 16, AdminUI, EdgeEngine ONNX WASM `q8`, `pdfjs-dist`, `MassiveCurator`, Clarity).
2. **[02_Vercel_Edge_CDN](02_Vercel_Edge_CDN.md)** — Vercel Edge Cloud Platform (`solertis-frontend`, CDN global + rewrites `/api/*`, `/v1/*`).
3. **[03_Render_Backend_API_Workers](03_Render_Backend_API_Workers.md)** — Render.com Web Service `solertis-backend` (`plan: starter` — 512 MB RAM, 0.5 vCPU, Oregon `us-west-2`: Express 5, 20 `control_*`, 8 Proxies, ONNX local, Workers & Crons embebidos).
4. **[04_Render_Neo4j_Community_Docker](04_Render_Neo4j_Community_Docker.md)** — Render.com Private Service `solertis-neo4j-community` (`plan: standard` — 2 GB RAM, 1 vCPU, Persistent Disk 10 GB `/data`, Neo4j 5.26 Community Bolt `:7687`).
5. **[05_Upstash_Redis](05_Upstash_Redis.md)** — Upstash Serverless Redis (`us-west-2`, TLS `:6379`, Tier Free 256 MB / 500k cmds/mes, `Eviction: ON`).
6. **[06_Supabase_Cloud](06_Supabase_Cloud.md)** — Supabase Managed Cloud (Free: 1 GB RAM, 2 vCPU ARM, 500 MB PG 17.6, 1 GB Storage, 5 GB Egress, Supavisor, GoTrue Auth + MFA AAL2, `supabase_vault`).
7. **[07_Neo4j_AuraDB_Personal_y_BYODB](07_Neo4j_AuraDB_Personal_y_BYODB.md)** — Neo4j AuraDB Free (`aura_personal` `<NEO4J_AURA_INSTANCE_ID>`: 1 GB RAM, 200k nodos, `6,709` nodos en vivo + Triple Heartbeat + BYODB).
8. **[08_Pinecone_Cloud_BYODB](08_Pinecone_Cloud_BYODB.md)** — Pinecone Cloud (BYODB Vector Store, HTTPS 443, aislado por `namespace = ragId`).
9. **[09_Servicios_Externos_APIs](09_Servicios_Externos_APIs.md)** — Servicios Externos & APIs (LLM APIs, PayPal REST API v2, MCP Remotos, BD SQL Externa del Cliente, Clarity, Telegram/Webhook, GitHub Actions).

---

## 2. Matriz Comparativa Global (Promedio vs. Pico 100 Usuarios Activos)

| Nodo de Hardware                         | Tipo & Margen Seguridad               |          RAM Bruta / Útil Máx.          |      CPU Bruta / Útil Máx.      |     Consumo Promedio (RAM / CPU / RPS)     |             Consumo Pico 100 Usuarios (RAM / CPU / RPS)              | Estado ante Pico de 100 Usuarios                                                         |
| :--------------------------------------- | :------------------------------------ | :-------------------------------------: | :-----------------------------: | :----------------------------------------: | :------------------------------------------------------------------: | :--------------------------------------------------------------------------------------- |
| **[01_Cliente_Navegador_Edge](01_Cliente_Navegador_Edge.md)**        | Cliente (40% margen → **60%** útil)   |         2,048 MB / **1,049 MB**         |      4 vCPU / **2.1 vCPU**      | 235–390 MB / 0.25–0.45 vCPU / 0.1–0.3 RPS  | 700–1,250 MB / 2.4–4.0 vCPU / 0.5–1.5 RPS *(por cliente en ingesta)* | 🟡 **Ajustado en móviles** durante ingesta PDF 25MB + ONNX; UI/chat normal OK.           |
| **[02_Vercel_Edge_CDN](02_Vercel_Edge_CDN.md)**               | Cloud Elástica (35% → **65%** útil)   |      1,024 MB / **582 MB** *(fn)*       |   Edge / **0.55 vCPU** *(fn)*   |     <144 MB / <0.15 vCPU / 2.5–10 RPS      |              256–416 MB / 0.45–0.95 vCPU / 100–300 RPS               | 🟢 **Holgado** (todo CSR estático). Vigilar cuota mensual **100 GB** Hobby.              |
| **[03_Render_Backend_API_Workers](03_Render_Backend_API_Workers.md)**    | Servidor Único (28% → **72%** útil)   | 512 MB / **313 MB** *(368 MB `NORMAL`)* |    0.5 vCPU / **0.29 vCPU**     |  255–380 MB / 0.17–0.36 vCPU / 2.5–8 RPS   |             **520–785 MB / 1.02–1.60 vCPU / 40–90 RPS**              | 🔴 **CRÍTICO (#1):** Excede 512 MB (`OOMKilled` / `SystemHealthGovernor CRITICAL` 503).  |
| **[04_Render_Neo4j_Community_Docker](04_Render_Neo4j_Community_Docker.md)** | Servidor Único (25% → **75%** útil)   |         2,048 MB / **1,274 MB**         |    1.0 vCPU / **0.60 vCPU**     | 812–894 MB / 0.08–0.22 vCPU / 0.5–2.3 q/s  |       **~1,474 MB JVM (+350 OS) / 0.65–1.20 vCPU / 12–33 q/s**       | 🟠 **ALTO:** No hace OOM (`heap_max=768m` fijo), pero satura CPU y aborta txs a `15s`.  |
| **[05_Upstash_Redis](05_Upstash_Redis.md)**                 | Serverless (35% → **65%** útil)       |           256 MB / **150 MB**           | 500k cmds/mes / **325k útiles** |         22–62 MB / ~8.5–34 cmds/s          |                    87–185 MB / **180–405 cmds/s**                    | 🔴 **CRÍTICO (#2):** Agota **500k cmds/mes Free** en ~15–30 min → cae a memoria local.   |
| **[06_Supabase_Cloud](06_Supabase_Cloud.md)**                | PaaS Único Free (25% → **75%** útil)  |          1,024 MB / **580 MB**          |     2 vCPU / **1.12 vCPU**      | 250–390 MB / 0.14–0.34 vCPU / 3.7–10.7 RPS |             **480–705 MB / 0.95–1.87 vCPU / 43–98 RPS**              | 🟠 **ALTO:** Satura Supavisor (`60`) y Egress (`5 GB/mes`) si Redis falla.               |
| **[07_Neo4j_AuraDB_Personal_y_BYODB](07_Neo4j_AuraDB_Personal_y_BYODB.md)** | PaaS Único Free (25% → **75%** útil)  |          1,024 MB / **614 MB**          |    1.0 vCPU / **0.60 vCPU**     | 280–400 MB / 0.08–0.18 vCPU / 0.5–2.6 q/s  |            **500–730 MB / 0.50–0.95 vCPU / 15.5–37 q/s**             | 🟠 **ALTO (#4):** Pool `20` saturado y `10s` timeout en lecturas HNSW sin caché.         |
| **[08_Pinecone_Cloud_BYODB](08_Pinecone_Cloud_BYODB.md)**          | Serverless BYODB (35% → **65%** útil) |               Gestionado                |        1M RU / 2M WU mes        |       ~10–100 MB/ns / 0.15–0.56 RPS        |                       ~50–300 MB/ns / 4–13 RPS                       | 🟢 **Holgado** (solo nodos BYODB; aislado por `namespace`).                              |
| **[09_Servicios_Externos_APIs](09_Servicios_Externos_APIs.md)**       | APIs Terceros (30% → **70%** útil)    |                 Externo                 |  `1,000` LLM/día (subsidiado)   |         0.5–2.1 RPS / 1.2–3.8 Mbps         |                      **35–92 RPS / 20–50 Mbps**                      | 🟠 **CUOTA LLM:** 100 usuarios agotan `1,000` llamadas subsidiadas/día (`429`); BYOK OK. |

---

## 3. Conclusiones Clave de la Realidad Actual

1. **El sistema actual está optimizado para costo $0 / Starter (~5–15 usuarios concurrentes):** En carga promedio, todos los nodos operan dentro de su **Capacidad Útil Máxima**.
2. **Para soportar 100 usuarios activos simultáneos sin degradación**, los 3 puntos de intervención obligatorios según la arquitectura real son:
   - **Escalar `solertis-backend` (Nodo 03):** Subir de Render Starter (`512 MB / 0.5 vCPU`) a **Standard (`2 GB / 1 vCPU`)** o **Pro (`4 GB / 2 vCPU`)** manteniendo **1 réplica** (por sesiones SSE MCP) y separar `JobQueueService` / `RagSyncOutboxWorker` (`RUN_BACKGROUND_WORKERS=true` en worker dedicado).
   - **Upstash Redis (Nodo 05):** Migrar del plan Free (`500k cmds/mes`) a **Pay-as-you-go**, ya que 100 usuarios consumen 180–405 cmds/s y su caída multiplica la carga sobre **Supabase (Nodo 06)** y **AuraDB (Nodo 07)**.
   - **Cuota LLM Subsidiada (Nodo 09):** Ajustar `DAILY_SUBSIDIZED_LLM_MAX_CALLS` (actual `1,000`) o promover uso de BYOK durante picos de tráfico en los 4 RAGs oficiales.
