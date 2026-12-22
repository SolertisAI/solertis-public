# Solertis `render_community` — Neo4j Community Private Service (Render)

Este directorio contiene la imagen Docker endurecida de **Neo4j 5 Community Edition** para alojar la capa gratuita multi-tenant (`storage_tier = 'render_community'`) de Solertis.

## Configuración de Variables en Render (`solertis-neo4j-community`)

1. **`NEO4J_AUTH`**: Definir en el panel de Render con formato `neo4j/<TU_PASSWORD_FUERTE_32_CHARS>`.
2. **Disco Persistente**: Montado en `/data` (p. ej. 10 GB SSD en región `oregon`).
3. **Memoria (Plan Standard 2 GB RAM)**:
   - `NEO4J_server_memory_heap_initial__size=512m`
   - `NEO4J_server_memory_heap_max__size=700m`
   - `NEO4J_server_memory_pagecache_size=500m`
   - `NEO4J_db_transaction_timeout=15s`

## Conexión privada desde `solertis-backend`

Ambos servicios deben residir en la **misma región (`oregon`)** y `solertis-backend` debe operar en plan **`starter` o superior** para tener acceso a la red privada interna de Render:

- `COMMUNITY_NEO4J_URI=bolt://solertis-neo4j-community:7687`
- `COMMUNITY_NEO4J_USER=neo4j`
- `COMMUNITY_NEO4J_PASSWORD=<TU_PASSWORD_FUERTE_32_CHARS>`
- `COMMUNITY_NEO4J_DATABASE=neo4j`
- `COMMUNITY_MAX_BYTES=1610612736` *(1.5 GB útiles; el freno de mano global salta al 85%)*
- `COMMUNITY_MAX_NODES=180000` *(freno de mano al 85% = 153.000 nodos)*
