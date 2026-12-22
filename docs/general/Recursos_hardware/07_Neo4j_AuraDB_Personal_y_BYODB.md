relacionado con
- [D_Componentes_Global](../D_Componentes_Global.md)
- [D_Despliegue_Global](../D_Despliegue_Global.md)
- [Plan_Contingencia_Alta_Demanda](../Plan_Contingencia_Alta_Demanda.md)
- [00_Matriz_Resumen_Hardware](00_Matriz_Resumen_Hardware.md)
- [03_Render_Backend_API_Workers](03_Render_Backend_API_Workers.md)
- [04_Render_Neo4j_Community_Docker](04_Render_Neo4j_Community_Docker.md)

# Nodo 07: Neo4j AuraDB Free (`aura_personal` `<NEO4J_AURA_INSTANCE_ID>`) & BYODB

> **Rol en la topología (`D_Componentes.md` / `D_Despliegue_Global.md`):** Capa 1 gestionada en la nube (**`aura_personal`** en `neo4j+s://<NEO4J_AURA_INSTANCE_ID>.databases.neo4j.io:7687`) que aloja los **4 RAGs oficiales de lanzamiento** (`/r/ciberseguridad`, `/r/jurisprudencia-tecnologica`, `/r/proteccion-de-datos`, `/r/inteligencia-militar`, **`6,709` nodos en vivo**). Además, este nodo representa las instancias **BYODB Neo4j AuraDB** externas configuradas por creadores en `rag_configs`.
> **Protección operativa (`D_Despliegue_Global.md:27,85`):** AuraDB Free auto-pausa tras **72 horas** sin escrituras y destruye la instancia tras **30 días** de inactividad; por ello corre una **triple capa Keep-Alive** (`systemd --user` cada 12h + `auraHeartbeatCron` en backend cada 36h + GitHub Actions `aura-heartbeat.yml` diario `06:00 UTC`).
> **Plan actual (`Plan_Contingencia_Alta_Demanda.md:24`):** **Neo4j AuraDB Free** (**1 GB RAM JVM / 200,000 nodos máx. / 400,000 relaciones máx. / ~50–100 conexiones Bolt**, CPU compartida).
> **Tipo de nodo:** **Servidor Único Administrado / PaaS Fijo** (instancia Free single-node).

---

## 1. Presupuesto Máximo de Recursos y Margen de Seguridad

### Cálculo de Capacidad Útil Máxima (Fórmula de Margen de Seguridad)
- **Paso 1 — Overhead Fijo:** En AuraDB Free (~1 GB RAM totales del contenedor Neo4j administrado), el kernel, Netty/Bolt TLS y estructuras internas de Neo4j reservan ~**20%** (~**205 MB** RAM) y ~**0.20 vCPU** de la CPU compartida.
- **Paso 2 — Margen de Seguridad (Servidor Único / Fijo: 25% – 30%, usando 25%):**
  - **Capacidad Útil Máxima:** **75%** de la capacidad neta (y especial vigilancia en **conexiones Bolt simultáneas**: aunque `Neo4jHelper.js` fija `maxConnectionPoolSize = 20` por driver, el límite Free ronda 50–100 sockets).

| Recurso | Presupuesto Bruto (AuraDB Free) | Overhead Fijo (Paso 1) | Capacidad Neta | Margen de Seguridad (25%) | Capacidad Útil Máxima (75% Neto) |
| :--- | :--- | :--- | :--- | :--- | :--- |
| **RAM** | **1,024 MB** (1 GB instancia Free) | 205 MB (OS/Netty/TLS) | 819 MB | 205 MB | **~614 MB útiles** |
| **vCPU** | **~1.0 vCPU compartida** (sin SLA dedicado) | 0.20 vCPU | 0.80 vCPU | 0.20 vCPU | **~0.60 vCPU** |
| **Disco / Grafo** | **200,000 nodos / 400,000 relaciones** (~4 GB almacenamiento Free) | 10% índices HNSW/sistema | 180,000 nodos | 45,000 nodos | **~135,000 nodos útiles** *(actual: **6,709 nodos** = 5% uso)* |
| **Ancho de banda** | **~100 – 250 Mbps** TLS (`bolt+s://`) | 10 Mbps | 90 Mbps | 22.5 Mbps | **~67.5 Mbps** |
| **Cuotas de tiempo** | **Máximo operativo / espera por usuario:** | — | — | — | • `ReadOnlyCypherProxy` (`Neo4jHelper`): **$\le$ 10,000 ms** (`limit <= 500`)<br/>• `MandatoryRagScopeWrapper` Tx: **12,000 ms** default / **15,000 ms** máx.<br/>• `connectionAcquisitionTimeout`: **10,000 ms**<br/>• `connectionTimeout`: **30,000 ms**<br/>• `auraHeartbeatCron` ping timeout: **15,000 ms**<br/>• Auto-pausa AuraDB Free: **72 h** sin escrituras (eliminación **30 d**) |

---

## 2. Servicios en el Nodo — Valores Promedio (Uso Normal: ~5–15 usuarios concurrentes)

| Servicio | Carga (RPS ) | Réplicas | CPU | RAM Total | Red (Mbps Pico) | Disco | Pool Conexiones DB | [Ordenes_Complejidad_Big_O](Ordenes_Complejidad_Big_O.md) por consulta/usuario |
| :--- | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :--- |
| **Consultas HNSW & Cypher (`aura_personal`: 4 RAGs Oficiales, `6,709` nodos)** (`CU08, CU11, CU12`) | 0.5 – 2.5 queries/s *(post-caché Redis 120s)* | 1 | 0.05 – 0.15 vCPU | ~250 – 350 MB (PageCache + índices `384d`) | 0.5 – 2 Mbps | ~120 MB (`6,709` nodos + embeddings `384d`) | `2 – 6` sockets de `maxPool=20` | $O(\log N)$ HNSW `dato_embeddings_384` + $O(K \cdot d)$ post-filtro `$ragId` |
| **Escrituras Outbox & Aprendizaje Continuo (`RagSyncOutboxWorker`, `CU02, CU06`)** | < 0.1 txs/s | 1 | < 0.03 vCPU | ~30 – 50 MB | < 0.2 Mbps | Mínimo (curación admin) | `1` socket | $O(B \cdot \log N)$ `MERGE` |
| **Triple Heartbeat Keep-Alive (`systemd` 12h + `backend` 36h + `GH Actions` 24h)** | ~0.00004 queries/s (3 pings/día) | 1 | < 0.001 vCPU | < 1 MB | < 0.01 Mbps | 1 nodo `(:Heartbeat {id:1})` | `1` socket efímero | $O(1)$ `MERGE (h:Heartbeat {id: 1})` |
| **Instancias BYODB Neo4j externas** (`CU01, CU02, CU08`) | Variable por creador (0.1 – 1 queries/s) | N externas | Externo al nodo `<NEO4J_AURA_INSTANCE_ID>` | Externo | < 0.5 Mbps (desde backend) | Externo | `driverCache` por `uri:user:hash` (`maxPool=20`) | $O(\log N)$ HNSW / $O(N_{\text{rag}} \cdot d)$ fallback |
| **TOTAL NODO (`<NEO4J_AURA_INSTANCE_ID>` Promedio)** | **~0.5 – 2.6 queries/s** | **1** | **~0.08 – 0.18 vCPU** *(bajo 0.60 útiles)* | **~280 – 400 MB** *(dentro de 614 MB útiles)* | **~0.7 – 2.2 Mbps** | **~120 MB** (`6,709` nodos) | **3 – 7 / 20 pool** | — |

---

## 3. Servicios en el Nodo — Valores Pico (100 Usuarios Activos a la Vez)

Con **100 usuarios activos simultáneamente** (asumiendo ~60% consultando los **4 RAGs oficiales de lanzamiento** vía web `/r/[slug]`, `/v1` o `/mcp/rags`), si la caché de contexto Redis (`120s`) tiene *cache misses* por preguntas distintas, AuraDB Free recibe un pico directo de búsquedas vectoriales HNSW.

| Servicio | Carga (RPS ) | Réplicas | CPU | RAM Total | Red (Mbps Pico) | Disco | Pool Conexiones DB | [Ordenes_Complejidad_Big_O](Ordenes_Complejidad_Big_O.md) por consulta/usuario |
| :--- | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :--- |
| **Consultas HNSW & Cypher (`aura_personal`: 4 RAGs Oficiales)** (`CU08, CU11, CU12`) | **15 – 35 queries/s** *(si falla caché Redis, sube a 40–60 queries/s)* | 1 | **0.45 – 0.85 vCPU** *(contención CPU compartida)* | **450 – 650 MB** (PageCache + heaps tx concurrentes) | **8 – 20 Mbps** (`bolt+s://`) | ~120 MB | **18 – 20 / 20** (`maxPool=20` saturado; riesgo `Connection acquisition timed out` a los `10s`) | $O(\log N)$ HNSW / **$O(N_{\text{rag}} \cdot d)$** si fallback coseno |
| **Escrituras Outbox & Evaluaciones RAGAS** (`CU05, CU06`) | 0.5 – 2 txs/s | 1 | 0.05 – 0.10 vCPU | ~50 – 80 MB | < 0.5 Mbps | ~125 MB | `1–2` sockets | $O(B \cdot \log N)$ |
| **Triple Heartbeat Keep-Alive** | 3 pings/día | 1 | < 0.001 vCPU | < 1 MB | < 0.01 Mbps | 1 nodo | `1` socket efímero | $O(1)$ |
| **TOTAL NODO (`<NEO4J_AURA_INSTANCE_ID>` Pico 100 Usuarios)** | **~15.5 – 37 queries/s** | **1** | **~0.50 – 0.95 vCPU** *(**ROZA/SATURA** 0.60 útiles)* | **~500 – 730 MB** *(roza/supera 614 MB útiles)* | **~8.5 – 20.5 Mbps** | **~125 MB / ~4 GB** *(5% nodos)* | **19 – 20 / 20 pool** *(cola en driver)* | — |

### Veredicto de Capacidad (Realidad Actual)
- **Cuello de botella #4 (`Plan_Contingencia_Alta_Demanda.md:24`):** El volumen de nodos (`6,709` de `200,000`) y disco no es problema, pero la **CPU compartida** y el **pool de conexiones (`maxPool=20` en `Neo4jHelper.js`, `10s` acquisition timeout)** sí sufren si cae la caché de Redis o si se escalan réplicas de backend (cada réplica abriría su propio pool de 20 hacia el límite de ~50–100 sockets de Aura Free).
- **Mitigación activa:** `SystemHealthGovernor` estira `CONTEXT_CACHE_TTL_SEC` de `120s` a `1200s` (`ELEVATED`) y `3600s` (`CRITICAL`) para proteger a `<NEO4J_AURA_INSTANCE_ID>` de lecturas HNSW repetidas.
