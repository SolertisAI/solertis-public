relacionado con
- [00_Matriz_Resumen_Hardware](00_Matriz_Resumen_Hardware.md)
- [01_Cliente_Navegador_Edge](01_Cliente_Navegador_Edge.md)
- [03_Render_Backend_API_Workers](03_Render_Backend_API_Workers.md)
- [04_Render_Neo4j_Community_Docker](04_Render_Neo4j_Community_Docker.md)
- [05_Upstash_Redis](05_Upstash_Redis.md)
- [06_Supabase_Cloud](06_Supabase_Cloud.md)
- [07_Neo4j_AuraDB_Personal_y_BYODB](07_Neo4j_AuraDB_Personal_y_BYODB.md)
- [08_Pinecone_Cloud_BYODB](08_Pinecone_Cloud_BYODB.md)

# Órdenes de Complejidad Big-O en Solertis

> **Propósito:** Referencia breve de los órdenes de complejidad algorítmica citados en las tablas de capacidad de `Recursos_hardware/` (`00`–`09`), explicando su impacto real en latencia, CPU y memoria bajo carga promedio y pico.

---

| Notación | Nombre | Comportamiento al crecer $N$ | Ejemplos en Solertis |
| :--- | :--- | :--- | :--- |
| **$O(1)$** | Constante | Tiempo y costo independientes del tamaño de los datos. | Lecturas/escrituras en micro-caché L1 (`Map` LRU, `<= 1,000` entradas / `<= 256 KB` ≈ `1–3 MB` RAM) y Upstash Redis (`GET`/`SETEX`, script Lua dual `incrementDualWindow` en `1 RTT`), coalescing `Singleflight` (`_inFlight` + `_invalidationEpoch`), verificación JWT/HMAC, acceso a objetos en Storage por clave, `MERGE (h:Heartbeat {id: 1})`. |
| **$O(\log N)$** | Logarítmica | Crece muy lentamente; duplicar $N$ añade solo 1 paso extra. | Búsquedas por índice B-Tree/PK en PostgreSQL (`users`, `rag_configs`), `claim` en `job_queue` con `SKIP LOCKED`, **búsqueda aproximada de vecinos en índices vectoriales HNSW** (`dato_embeddings_384`, Pinecone). |
| **$O(N)$** | Lineal | El tiempo crece proporcionalmente al número de elementos $N$ procesados. | Extracción/hashing SHA-256 de chunks en ingesta (`MassiveCurator`, `edgeAiEmbedder`), lectura acotada `LIMIT <= 10,000` en SQL externo, renderizado de $M$ filas paginadas en AdminUI, batches de Outbox $O(B)$ ($B \le 10$). |
| **$O(N \log N)$** | Lineal-logarítmica | Típico de algoritmos eficientes de ordenamiento. | Ordenamiento del catálogo en cliente (`computeHotnessScore` sobre $R$ nodos RAG en `/`). |
| **$O(N \cdot d)$** | Bilineal (Búsqueda Vectorial Exacta) | Escanea todos los $N$ vectores del tenant multiplicado por la dimensión $d$ (ej. `384d`). | **Fallback de similitud coseno manual** cuando no se utiliza índice HNSW o cuando se aplica post-filtrado pesado sobre un tenant sin índice adecuado; es órdenes de magnitud más costoso en CPU que **HNSW $O(\log N)$**. |

---

## Nota sobre Búsqueda Vectorial: HNSW $O(\log N)$ vs. Fuerza Bruta $O(N \cdot d)$

- **Ruta nominal (HNSW en Neo4j / Pinecone):** Utiliza grafos navegables jerárquicos (*Hierarchical Navigable Small World*), resolviendo consultas *top-K* en **$O(\log N)$** con *over-fetching* (`topK * 8`) y filtro multi-tenant `WHERE node.rag_id = $ragId`.
- **Ruta degradada (Coseno exacto):** Si una consulta cae fuera de índice o recorre todos los nodos de un tenant ($N_{\text{rag}}$) calculando el producto punto sobre $d = 384$ dimensiones (`Xenova/multilingual-e5-small`), el costo sube a **$O(N_{\text{rag}} \cdot d)$**, disparando el uso de CPU en `solertis-neo4j-community` (1 vCPU) hasta el timeout de `15s`.
