relacionado con
- [D_Componentes_Global](../D_Componentes_Global.md)
- [D_Despliegue_Global](../D_Despliegue_Global.md)
- [Plan_Contingencia_Alta_Demanda](../Plan_Contingencia_Alta_Demanda.md)
- [00_Matriz_Resumen_Hardware](00_Matriz_Resumen_Hardware.md)
- [03_Render_Backend_API_Workers](03_Render_Backend_API_Workers.md)
- [07_Neo4j_AuraDB_Personal_y_BYODB](07_Neo4j_AuraDB_Personal_y_BYODB.md)

# Nodo 04: Render.com Private Service — `solertis-neo4j-community` (Docker)

> **Rol en la topología (`D_Componentes.md` / `D_Despliegue_Global.md` / `render.yaml` / `Dockerfile`):** Instancia compartida **Neo4j 5.26 Community Edition** (`render_community`) desplegada como **Private Service (`pserv`)** en Oregon (`us-west-2`), accesible únicamente por la red privada VPC de Render (`bolt://solertis-neo4j-community:7687`, HTTP/HTTPS deshabilitados). Aloja todos los RAGs gratuitos creados por usuarios del marketplace bajo aislamiento estricto por `$ragId` e índices vectoriales `dato_embeddings_<dim>` / `concepto_embeddings_<dim>`.
> **Plan actual (`render.yaml:74-97`, `Dockerfile:5-25`):** Render **`plan: standard`** (**2,048 MB RAM / 1 vCPU**) + **Persistent Disk `10 GB`** montado en `/data`.
> **Tipo de nodo:** **Servidor Único / Fijo** (1 contenedor stateful con disco persistente; en Community Edition no hay clustering nativo).

---

## 1. Presupuesto Máximo de Recursos y Margen de Seguridad

### Cálculo de Capacidad Útil Máxima (Fórmula de Margen de Seguridad)
- **Paso 1 — Overhead Fijo (SO Linux/cgroup + Netty/Bolt + Direct Memory del Dockerfile):**
  - El `Dockerfile:11` reserva explícitamente **~350 MB** (`~17%`) para OS / Direct Memory / Netty / Bolt fuera de Heap (`heap_initial=512m`, `heap_max=768m`) y PageCache (`450m`), y `0.20 vCPU` para I/O de disco y GC.
- **Paso 2 — Margen de Seguridad (Servidor Único / Fijo: 25% – 30%, usando 25%):**
  - **Capacidad Útil Máxima:** **75%** de la capacidad neta (evita *OOMKilled* de cgroup a 2.0 GB y latencia no lineal por contención de JVM GC / disco).
  - Además, `CommunityQuotaAndHardCapGuard` aplica un **Hard Cap de negocio al 85%** de `1.5 GB` (`1,275 MB`) o `180,000` nodos (`153,000` nodos), disparando Waitlist (`503`) antes de llenar el contenedor o el disco.

| Recurso | Presupuesto Bruto (`plan: standard`) | Overhead Fijo (Paso 1) | Capacidad Neta | Margen de Seguridad (25%) | Capacidad Útil Máxima (75% Neto) |
| :--- | :--- | :--- | :--- | :--- | :--- |
| **RAM** | **2,048 MB** (2 GB cgroup limit) | 350 MB (OS + Direct + Netty/Bolt) | 1,698 MB | 424 MB | **~1,274 MB útiles** *(configurado en Dockerfile: `heap_initial=512m`, `heap_max=768m` + `pagecache=450m` = **1,218 MB** + `256m` tx pool)* |
| **vCPU** | **1.0 vCPU** | 0.20 vCPU (OS/Netty/GC) | 0.80 vCPU | 0.20 vCPU | **~0.60 vCPU** |
| **Disco** | **10 GB** (Persistent Disk `/data`) | 1.0 GB (logs/tx-logs/sistema Neo4j) | 9.0 GB | 2.25 GB | **~6.75 GB** *(Hard Cap datos grafo al 85% de 1.5 GB = **1,275 MB** activos)* |
| **Ancho de banda** | **Red Privada VPC Render** (~1,000 Mbps internos, sin egress público) | 20 Mbps | 980 Mbps | 245 Mbps | **~735 Mbps** internos |
| **Cuotas de tiempo** | **Máximo operativo / espera por usuario:** | — | — | — | • `NEO4J_db_transaction_timeout`: **15 s** (aborto duro en servidor)<br/>• `NEO4J_db_lock_acquisition_timeout`: **10 s**<br/>• `ReadOnlyCypherProxy` (`Neo4jHelper`): **10 s** (`limit <= 500`)<br/>• `MandatoryRagScopeWrapper`: **12 s** default / **15 s** máx.<br/>• `HEALTHCHECK` Docker: cada **30 s**, timeout **10 s** |

---

## 2. Servicios en el Nodo — Valores Promedio (Uso Normal: ~5–15 usuarios concurrentes)

| Servicio | Carga (RPS ) | Réplicas | CPU | RAM Total | Red (Mbps Pico) | Disco | Pool Conexiones DB | [Ordenes_Complejidad_Big_O](Ordenes_Complejidad_Big_O.md) por consulta/usuario |
| :--- | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :--- |
| **Motor Neo4j 5.26 Bolt Server (`0.0.0.0:7687`, `thread_pool 2..32`)** (`CU08, CU11, CU12`) | 0.5 – 2.0 queries/s (lecturas HNSW/Cypher post-caché Redis) | 1 | 0.05 – 0.12 vCPU | 512 MB (`heap_initial`) + 250 MB (`pagecache` activo) | 0.5 – 2 Mbps (VPC) | ~300 – 800 MB (`/data`) | `2–5` sockets activos (de `maxPool=20` desde backend) | $O(\log N)$ HNSW `dato_embeddings_<dim>` + $O(K \cdot d)$ post-filtro `$ragId` |
| **Escrituras Sync Outbox (`RagSyncOutboxWorker` `UNWIND` batch 50)** (`CU02, CU06, CU14`) | 0.05 – 0.3 txs/s | 1 | 0.03 – 0.08 vCPU | 50 – 100 MB (tx heap temporal) | 0.2 – 1 Mbps (VPC) | Incremento gradual (tope 60 MB/usuario) | `1` socket desde outbox | $O(B \cdot \log N)$ por lote (`MERGE` sobre índice único `dato_rag_hash_unique`) |
| **Poda de Grafo & Evaluaciones (`PruneGraphCommand`, `CU05`)** | < 0.01 queries/s | 1 | < 0.02 vCPU | < 32 MB | < 0.1 Mbps | Libera nodos | `1` socket bajo demanda | $O(V_{\text{rag}} + E_{\text{rag}})$ escaneo acotado por `rag_id` |
| **TOTAL NODO (Promedio)** | **~0.5 – 2.3 queries/s** | **1** | **~0.08 – 0.22 vCPU** *(muy bajo 0.60 útiles)* | **~812 – 894 MB** *(dentro de 1,274 MB útiles)* | **~0.8 – 3.1 Mbps** | **~0.3 – 0.8 GB / 10 GB** | **3 – 6 / 32 hilos Bolt** | — |

---

## 3. Servicios en el Nodo — Valores Pico (100 Usuarios Activos a la Vez)

Con **100 usuarios activos simultáneamente** (asumiendo ~40% consultando RAGs gratuitos en `render_community` y ~5–10 subiendo documentos simultáneamente; los 4 RAGs oficiales van a `aura_personal`), las lecturas HNSW y escrituras `UNWIND` compiten por los `768 MB` de heap JVM y los `32` hilos Bolt.

| Servicio | Carga (RPS ) | Réplicas | CPU | RAM Total | Red (Mbps Pico) | Disco | Pool Conexiones DB | [Ordenes_Complejidad_Big_O](Ordenes_Complejidad_Big_O.md) por consulta/usuario |
| :--- | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :--- |
| **Motor Neo4j 5.26 Bolt Server (Lecturas HNSW + Cypher `ReadOnlyCypherProxy`)** (`CU08, CU11, CU12`) | **10 – 25 queries/s** *(amortiguado por caché Redis 120s–3600s)* | 1 | **0.35 – 0.65 vCPU** | **768 MB (`heap_max`) + 450 MB (`pagecache`)** | 5 – 15 Mbps (VPC) | ~1.0 – 1.5 GB (`/data`) | **15 – 20** sockets concurrentes (pool backend `max=20`) | $O(\log N)$ HNSW / **$O(N_{\text{rag}} \cdot d)$** si cae a fallback coseno manual |
| **Escrituras Sync Outbox (`RagSyncOutboxWorker` `UNWIND` + índices HNSW)** (`CU02, CU06, CU14`) | **2 – 6 txs/s** (contención de locks por `$ragId`) | 1 | **0.25 – 0.45 vCPU** | **180 – 256 MB** (`transaction_total_max=256m`, `64m/tx`) | 3 – 8 Mbps (VPC) | Crecimiento rápido hasta Hard Cap `1,275 MB` | `1–2` sockets outbox | $O(B \cdot \log N)$ `MERGE` + actualización grafo HNSW |
| **Poda de Grafo & Conteo Cuotas (`CommunityQuotaAndHardCapGuard`)** (`CU01, CU02, CU05`) | 0.5 – 2 queries/s | 1 | 0.05 – 0.10 vCPU | < 64 MB | < 0.5 Mbps | 0 MB | `1` socket | $O(1)$ / $O(\log N)$ conteo indexado por `rag_id` |
| **TOTAL NODO (Pico 100 Usuarios)** | **~12 – 33 queries/s** | **1** | **~0.65 – 1.20 vCPU** *(**ROZA/SATURA** 0.60 útiles / 1.0 bruto)* | **~1,398 – 1,474 MB JVM + 350 MB OS = ~1,824 MB** *(bajo 2,048 MB pero sobre 1,274 MB útiles)* | **~8.5 – 23.5 Mbps** | **~1.0 – 1.5 GB / 10 GB** | **17 – 23 / 32 hilos Bolt** | — |

### Veredicto de Capacidad (Realidad Actual)
- **Memoria protegida contra OOMKilled:** El diseño del `Dockerfile` (`heap_initial=512m`, `heap_max=768m`, `pagecache=450m`, `transaction_total_max=256m`) impide que Neo4j exceda los 2 GB del cgroup incluso bajo pico, **pero** a costa de abortar transacciones lentas a los `15s` (`NEO4J_db_transaction_timeout=15s`) y presión de GC en `1.0 vCPU` cuando hay ingestas masivas concurrentes (`Plan_Contingencia_Alta_Demanda.md:25`).
- **Freno automático:** Si los datos se acercan al 85% (`1,275 MB` o `153,000` nodos), `CommunityQuotaAndHardCapGuard` bloquea nuevas creaciones/ingestas con `503 COMMUNITY_CAPACITY_WAITLIST` manteniendo las lecturas al 100%.
