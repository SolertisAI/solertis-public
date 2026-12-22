relacionado con
- [D_Componentes_Global](../D_Componentes_Global.md)
- [D_Despliegue_Global](../D_Despliegue_Global.md)
- [00_Matriz_Resumen_Hardware](00_Matriz_Resumen_Hardware.md)
- [03_Render_Backend_API_Workers](03_Render_Backend_API_Workers.md)

# Nodo 08: Pinecone Cloud (BYODB Vector Store)

> **Rol en la topología (`D_Componentes.md` / `D_Despliegue_Global.md`):** Almacén vectorial externo **BYODB (*Bring Your Own Database*)** opcional que los creadores pueden configurar en `rag_configs` para sus nodos RAG en lugar de usar el índice vectorial de Neo4j. Se accede mediante `PineconeVectorStoreAdapter` (`VectorStoreFactory.js`) → `PineconeHelper.js` (`@pinecone-database/pinecone` `^8.0.0`) sobre **HTTPS puerto 443**, con aislamiento multi-tenant estricto por **`namespace = ragId`**.
> **Realidad actual (`PineconeHelper.js`):** No hay un índice central de Solertis en Pinecone para los RAGs oficiales ni comunitarios; el uso ocurre exclusivamente bajo credenciales API propias del creador (descifradas con `ENCRYPTION_KEY` / `KeyVaultService`), instanciando `new Pinecone({ apiKey })` por llamada (timeouts por defecto del SDK HTTP).
> **Tipo de nodo:** **Nube Administrada Serverless / Pod BYODB** (gestionado externamente por cada creador en Pinecone Cloud).

---

## 1. Presupuesto Máximo de Recursos y Margen de Seguridad

Dado que el plan depende de la cuenta Pinecone del creador (típicamente **Pinecone Starter Serverless** gratuito: 2 GB almacenamiento, 2M write units/mes, 1M read units/mes):

### Cálculo de Capacidad Útil Máxima (Fórmula de Margen de Seguridad)
- **Paso 1 — Overhead Fijo:** ~**10%** de almacenamiento/unidades por metadatos JSON por vector (`source_id`, `frequency_level`, texto/snippet) e índices ANN internos de Pinecone.
- **Paso 2 — Margen de Seguridad (Nube con Autoescalado Elástico Serverless: 30% – 40%, usando 35%):**
  - **Capacidad Útil Máxima:** **65%** de la capacidad neta (absorbe ráfagas de `upsertVectors` en lotes de 100 sin agotar los *Write Units* del tier Starter).

| Recurso | Presupuesto Bruto (Base Starter Serverless BYODB) | Overhead Fijo (Paso 1: 10%) | Capacidad Neta | Margen de Seguridad (35%) | Capacidad Útil Máxima (65% Neto) |
| :--- | :--- | :--- | :--- | :--- | :--- |
| **RAM** | Gestionado por Pinecone Serverless | — | — | — | Serverless (sin límite explícito del cliente) |
| **vCPU / Throughput** | **1M Read Units / mes, 2M Write Units / mes** (Starter; ~50–100 RPS/índice) | 10% | 900k RU / 1.8M WU | 315k RU / 630k WU | **~585k RU / ~1.17M WU útiles/mes** |
| **Disco** | **2 GB** almacenamiento vectorial + metadata (Starter) | 200 MB (metadata + índice) | 1.8 GB | 630 MB | **~1.17 GB útiles** (~200k–500k vectores `384d`–`1536d`) |
| **Ancho de banda** | **HTTPS 443** (100+ Mbps) | 5% TLS | 95 Mbps | 33.25 Mbps | **~61.75 Mbps** |
| **Cuotas de tiempo** | **Máximo operativo / espera por usuario:** | — | — | — | • Latencia objetivo `ns.query` (`topK=5`): **50 – 250 ms**<br/>• Timeout HTTP: **Default del SDK `@pinecone-database/pinecone` `^8.0.0`** (sin override propio en `PineconeHelper.js`)<br/>• Tamaño de lote `upsertVectors`: **100 vectores/llamada** |

---

## 2. Servicios en el Nodo — Valores Promedio (Uso Normal: ~5–15 usuarios concurrentes)

| Servicio | Carga (RPS ) | Réplicas | CPU | RAM Total | Red (Mbps Pico) | Disco | Pool Conexiones DB | [Ordenes_Complejidad_Big_O](Ordenes_Complejidad_Big_O.md) por consulta/usuario |
| :--- | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :--- |
| **Búsqueda Vectorial `retrieveContext` (`ns.query`, `topK=5`)** (`CU08, CU11, CU12`) | 0.1 – 0.5 RPS (solo nodos BYODB Pinecone) | Serverless | Compartido Pinecone | Gestionado | 0.1 – 0.5 Mbps (HTTPS 443) | ~10 – 100 MB por namespace | HTTPS stateless (`new Pinecone` por llamada) | $O(\log N_{\text{ns}} \cdot d + \text{topK})$ búsqueda ANN + filtro `frequency_level !== 0` |
| **Ingesta Outbox `upsertVectors` (lotes de `100`) & Borrado** (`CU02, CU05, CU06`) | < 0.05 RPS | Serverless | Compartido Pinecone | Gestionado | < 0.5 Mbps | Incremento gradual | HTTPS stateless | $O(\lceil V/100 \rceil)$ requests HTTP; $O(V \cdot \log N_{\text{ns}})$ escritura índice |
| **Stats & Paginación (`describeIndexStats`, `listPaginated`)** (`CU01, CU05`) | < 0.01 RPS | Serverless | Compartido Pinecone | Gestionado | < 0.05 Mbps | 0 MB | HTTPS stateless | $O(1)$ stats / $O(N_{\text{ns}} / \text{pageSize})$ list |
| **TOTAL NODO (Promedio)** | **~0.15 – 0.56 RPS** | **Serverless** | **Mínimo** | **Gestionado** | **~0.15 – 1.0 Mbps** | **~10 – 100 MB/ns** | **HTTPS stateless** | — |

---

## 3. Servicios en el Nodo — Valores Pico (100 Usuarios Activos a la Vez)

Con **100 usuarios activos simultáneamente**, solo la fracción que consulte o ingeste en RAGs BYODB configurados con Pinecone impacta este nodo (estimado ~10–15% del tráfico total, i.e., **4 – 12 RPS** tras caché Redis).

| Servicio | Carga (RPS ) | Réplicas | CPU | RAM Total | Red (Mbps Pico) | Disco | Pool Conexiones DB | [Ordenes_Complejidad_Big_O](Ordenes_Complejidad_Big_O.md) por consulta/usuario |
| :--- | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :--- |
| **Búsqueda Vectorial `retrieveContext` (`ns.query`, `topK=5`)** | **3 – 10 RPS** | Serverless | Auto-escalado Pinecone | Gestionado | 2 – 8 Mbps | ~50 – 300 MB por namespace | HTTPS stateless (3–10 sockets TLS concurrentes) | $O(\log N_{\text{ns}} \cdot d + \text{topK})$ |
| **Ingesta Outbox `upsertVectors` (`BATCH_SIZE = 100`) & Borrado** | **1 – 3 RPS** | Serverless | Auto-escalado Pinecone | Gestionado | 3 – 10 Mbps (vectores `1536d`–`3072d` JSON) | Crecimiento por ingesta | HTTPS stateless | $O(\lceil V/100 \rceil)$ HTTP + $O(V \cdot \log N_{\text{ns}})$ |
| **Delete por fuente (`deleteMany` / filtro `source_id`)** | < 0.2 RPS | Serverless | Auto-escalado Pinecone | Gestionado | < 0.2 Mbps | Libera vectores | HTTPS stateless | $O(K)$ por IDs / **$O(N_{\text{ns}})$** por filtro metadata |
| **TOTAL NODO (Pico 100 Usuarios)** | **~4 – 13 RPS** | **Serverless** | **Dentro de cuota Serverless** | **Gestionado** | **~5 – 18 Mbps** | **Dentro de 1.17 GB útiles** | **~4 – 13 sockets TLS** | — |

### Veredicto de Capacidad (Realidad Actual)
- **Sin riesgo de saturación global de Solertis:** Al ser BYODB por creador y estar protegido por la caché de embeddings/contexto en Redis, Pinecone Serverless absorbe sin problemas un pico de 100 usuarios concurrentes.
- **Observación técnica de código:** `PineconeHelper.getClient()` crea `new Pinecone({ apiKey })` en cada llamada sin caché de cliente ni `AbortSignal.timeout` explícito; en ráfagas muy altas depende de los timeouts por defecto del SDK y de `RagSyncOutboxWorker` para reintentos en escritura.
