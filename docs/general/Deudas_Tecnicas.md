relacionado con
- [General](General.md)
- [D_Componentes_Global](D_Componentes_Global.md)
- [D_Componentes_Detallado](D_Componentes_Detallado.md)
- [D_Despliegue_Global](D_Despliegue_Global.md)
- [D_Entidad_Relacion](D_entidad_Relacion/D_Entidad_Relacion.md)
- [Estado_Proyecto](Estado_Proyecto.md)

# Registro Analítico de Deudas Técnicas — Solertis

Este documento detalla las **Deudas Técnicas actuales** de la plataforma **Solertis**, verificadas directamente contra el código real (`prototipo/backend`, `prototipo/frontend`, `prototipo/supabase`) y la infraestructura en producción (`api.solertis.dev`, `solertis.dev`, Supabase `<SUPABASE_PROJECT_REF>`), separando claramente las **15 deudas y consideraciones operativas activas o planificadas** (`DT0` PayPal sandbox, `DT1` auto-pausa Aura Free, `DT12` multi-réplica SSE, `DT15` desacoplamiento de `render_community` a VPS dedicado, `DT16` aprovisionamiento dinámico de VPS/instancias pagas, `DT19` aislamiento del motor ONNX en proceso hijo, `DT20` migración ligera de `uptime-watchdog` a servicio externo dedicado, `DT21` escalamiento a planes pagos de infraestructura, `DT22` offload de embeddings de consulta `preComputedEmbedding` en Web Chat y Gateway `/v1`, `DT24` integración futura de Elasticsearch para búsqueda de `rag_nodes` y `mcp_nodes`, `DT25` CSP con `nonce`, `DT26` residuales XSS de perfil/i18n [ítem `#8` `script_votes` cerrado en `D03`], `DT27` webhook de PayPal en `.onrender.com`, `DT28` consolidación SQL futura del dashboard público mediante RPC `get_public_dashboard_cards()` y paginación server-side y `DT29` protección server-side contra contraseñas filtradas bloqueada por plan Supabase Free) —más `DT23` saneamiento de índices PostgreSQL ya resuelta en BD LIVE— de aquellas **13 deudas que ya fueron 100% resueltas y cerradas** (`DT2`, `DT4`, `DT5`, `DT6`, `DT7`, `DT8`, `DT9`, `DT10`, `DT11`, `DT13`, `DT14`, `DT17`, `DT18`) y el **bloque de hardening Fase 1 P0 cerrado (`D01`, `D02`, `D03`, `D04`, `D07-RBAC`, `2026-12-30`)**.

---

## 1. Matriz de Riesgo e Impacto de Deudas Técnicas Activas (Escalado Multi-Instancia / Tier Free)

```mermaid
quadrantChart
    title Matriz de Riesgo e Impacto Operativo Remanente (Escalado)
    x-axis "Dificultad de Implementación Baja" --> "Dificultad de Implementación Alta"
    y-axis "Impacto en Negocio Bajo" --> "Impacto en Negocio Alto"
    quadrant-1 "Prioridad Alta (Planificar en Escalado)"
    quadrant-2 "Quick Wins (Atención Recomendada)"
    quadrant-3 "Bajo Impacto (Higiene / Monitorear)"
    quadrant-4 "Evolución Arquitectónica (Largo Plazo)"
    "DT0: Pagos PayPal en Sandbox": [0.20, 0.80]
    "DT1: Auto-Pausa Neo4j AuraDB Free": [0.25, 0.45]
    "DT12: Sticky Sessions SSE MCP Multi-Réplica": [0.60, 0.72]
    "DT15: Desacoplar Docker render_community a VPS": [0.55, 0.80]
    "DT16: Sin Aprovisionamiento Dinámico de VPS Pagos": [0.80, 0.85]
    "DT19: Aislamiento ONNX Embeddings en Proceso Hijo": [0.65, 0.45]
    "DT20: Migrar uptime-watchdog a Servicio Externo": [0.15, 0.30]
    "DT21: Escalamiento a Planes Pagos (Render/Upstash/Supabase)": [0.35, 0.85]
    "DT22: Offload preComputedEmbedding en Web Chat y /v1": [0.30, 0.55]
    "DT23: Saneamiento de Índices PG (8 Faltantes + 8 Redundantes)": [0.18, 0.62]
    "DT24: Integrar Elasticsearch para Búsqueda (rag_nodes / mcp_nodes)": [0.50, 0.55]
    "DT28: RPC get_public_dashboard_cards() y Paginación (Fase 1B)": [0.35, 0.60]
    "DT29: Leaked Password Protection (HIBP) Bloqueada por Plan Supabase Free": [0.15, 0.50]
```

---

## 2. Deudas Técnicas Activas y Parcialmente Mitigadas (Escalado Horizontal / KMS)

### DT0: Pagos en PayPal en Modo Sandbox / Claves de Prueba
- **Categoría**: Monetización / Operación en Producción.
- **Estado**: 🟡 **ACTIVA (Pendiente de cambio a credenciales `live`)**.
- **Descripción**: Los pagos en PayPal siguen operando con claves y datos de prueba (`PAYPAL_ENV=sandbox`).
- **Mitigación**: Configurar credenciales productivas (`PAYPAL_CLIENT_ID`, `PAYPAL_CLIENT_SECRET`, `PAYPAL_WEBHOOK_ID`, `PAYPAL_ENV=live`) en Render y `NEXT_PUBLIC_PAYPAL_CLIENT_ID` / `NEXT_PUBLIC_PAYPAL_ENV=live` en Vercel antes de habilitar recargas reales.
### DT1: Auto-Pausa por Inactividad del Tier Free de Neo4j AuraDB (Parte Código 100% Cerrada)
- **Categoría**: Operación Cloud / Infraestructura Externa (BYODB).
- **Estado**: 🟢 **RESUELTA EN CÓDIGO (Remanente solo operativo en AuraDB Free)**.
- **Lo que ya está resuelto en código**:
  - La ingesta está desacoplada mediante el patrón **Transactional Outbox** (`public.rag_sync_outbox` + `RagSyncOutboxWorker.js`) con `MERGE` idempotente (`:DatoRAG:Dato`), backoff exponencial y cola `dead_letter`.
  - Bajo el modelo **BYODB**, cada propietario asocia su propia instancia Neo4j y/o Pinecone por `rag_configs` a través de `IVectorStore` / `VectorStoreFactory`.
  - **Aislamiento de índices vectoriales por dimensión (`Neo4jHelper.js` + `Neo4jSqlWriter.js`)**: Los nodos se etiquetan automáticamente como `:Dato:Dato_<dim>` y `:Concepto:Concepto_<dim>` creando índices HNSW independientes (`dato_embeddings_384`, `dato_embeddings_768`, `dato_embeddings_1536`, `dato_embeddings_3072`) con fallback retrocompatible a `dato_embeddings`. Dos RAGs con distintos modelos de embedding pueden compartir la misma instancia Neo4j sin colisionar.
  - **Arquitectura Multi-Tenant de 2 Tiers (`Neo4jTenantRouter` + `MandatoryRagScopeWrapper`)**:
    1. Tier `byodb`: cada propietario (incluidos los 4 RAGs oficiales de lanzamiento) conecta su propia instancia Neo4j AuraDB / Bolt o Pinecone con credenciales cifradas en `rag_configs` (`neo4j_password_enc` / `pinecone_api_key_enc`), sin variables personales ni crons de keep-alive acoplados al backend web.
    2. Tier `render_community`: Neo4j Community Edition auto-hospedado en red privada (`deploy/neo4j-community/Dockerfile` con límites JVM `heap_initial=512m`, `heap_max=768m`, `pagecache=450m` y `db.transaction.timeout=15s`), protegido por `CommunityQuotaAndHardCapGuard` (60 MB por usuario + Freno de Mano Global al 85% con `community_rag_waitlist`).
    3. Wrapper obligatorio de aislamiento `MandatoryRagScopeWrapper` que exige `$ragId` parametrizado e índices `FOR (n:Dato|Fuente|Concepto) ON (n.rag_id)`.
  - `Neo4jHelper.js` reutiliza un pool cacheado de drivers Bolt (`driverCache`).
- **Único punto operativo remanente (fuera del código web)**:
  - Las instancias gratuitas de **Neo4j AuraDB Free** conectadas bajo `byodb` se pausan automáticamente tras 72h sin escrituras (y se destruyen tras 30 días de inactividad). Para instancias personales del creador, el keep-alive corre como servicio local autónomo fuera de la web (`aura-pi-keepalive/` con `systemd --user` en Raspberry Pi).
- **Mitigación operativa**: Usar AuraDB Professional (sin auto-pausa) para nodos productivos o reanudar desde consola cuando sea tier Free.

---

### DT12: Afinidad de Instancia (Sticky Sessions) para Transporte SSE MCP Multi-Réplica y Cuotas de Upstash Free
- **Categoría**: Infraestructura Distribuida / Escalabilidad Horizontal.
- **Estado**: 🟡 **ACTIVA AL ESCALAR A $>1$ RÉPLICA EN RENDER**.
- **Descripción**:
  - `lib/mcpSessionContext.js` externaliza los metadatos de sesión MCP en **Upstash Redis** (`mcp:session:<id>`) y PostgreSQL (`mcp_sessions`), pero el objeto `SSEServerTransport` que mantiene abierto el stream HTTP (`GET /mcp/rags/:ragId`) reside en la memoria de la instancia de Node.js que recibió la conexión (`_localTransports`).
  - Mientras Render opere con **1 instancia** (configuración actual), el `POST /mcp/rags/:ragId?sessionId=...` siempre encuentra el transporte local. Si Render se escala horizontalmente a $\ge 2$ réplicas sin *Sticky Sessions*, un `POST` enrutado a otra réplica devolverá `404` pidiendo reconectar.
  - Adicionalmente, Upstash Redis opera en el tier Free (`500k cmds/mes`); si la cuota se agota, `RedisCache` degrada limpiamente a memoria local (`this._memory`). Con la **Fase 2B** ya desplegada —micro-caché **L1 en RAM** (`10s`, allowlist de prefijos acotada a `1,000` entradas / `<= 256 KB`, kill-switch `REDIS_L1_TTL_MS=0`, invalidación sincrónica `0 ms` en instancia única y `<= 10s` eventual al escalar a $\ge 2$ réplicas), script Lua dual atómico **`incrementDualWindow`** (`1 RTT`) y throttle adaptativo **`touchSession`** (`min(60s, ttlMs/3)`)—, el consumo se reduce de `3–10` a `~0.4–1.5 cmds/req`, extendiendo de **4× a 8×** la cuota gratuita de Upstash Free.
- **Mitigación**: Al escalar Render a múltiples instancias, habilitar *Sticky Sessions* o añadir un canal `PUBLISH`/`SUBSCRIBE` en Redis para enrutar mensajes RPC entre réplicas, y monitorear el uso de comandos en la consola de Upstash.

---

### DT15: RAGs Comunitarios (`render_community`) Acoplados en la Misma Instancia/Infraestructura de Render (Futuro Desacoplamiento a VPS)
- **Categoría**: Infraestructura / Capacidad Multi-Tenant.
- **Estado**: 🟡 **ACTIVA PARA ESCALADO POST-MVP (Mitigada en MVP con Hard Cap 85% + Waitlist)**.
- **Descripción**:
  - En el MVP actual, todos los RAGs comunitarios gratuitos de los usuarios comparten **una única instancia Docker (`solertis-neo4j-community`)** alojada como **Private Service** dentro de la misma cuenta/infraestructura de Render junto con `solertis-backend`, limitada a `2 GB RAM` (`heap_initial=512m`, `heap_max=768m`, `pagecache=450m`) y `10 GB` de disco persistente (`/data`).
  - Aunque `CommunityQuotaAndHardCapGuard` protege la estabilidad del servicio mediante cuotas por usuario (`60 MB` / `25,000` nodos) y un **Freno de Mano Global al 85%** que deriva nuevas solicitudes a `community_rag_waitlist`, compartir un único contenedor en Render impone un techo físico y riesgo de contención (*noisy neighbors*) al crecer la base de usuarios gratuitos.
- **Mitigación y Plan de Evolución**:
  - `Neo4jTenantRouter` ya desacopla lógicamente `target_db` (`render_community` / `byodb`) de las URLs públicas `/r/<slug>`. En fase de crecimiento, bastará desplegar la misma imagen (`deploy/neo4j-community/Dockerfile`) en un **VPS dedicado** (mayor RAM/NVMe y menor costo por GB que Render) y actualizar `COMMUNITY_NEO4J_URI` sin romper enlaces ni consultas existentes.

---

### DT16: Ausencia de Sistema de Aprovisionamiento Dinámico para Nuevos VPS / Instancias Pagas
- **Categoría**: Automatización Cloud / Monetización de Hosting.
- **Estado**: 🟡 **FUERA DE ALCANCE DEL MVP (Planificada para Fase de Escalado Comercial)**.
- **Descripción**:
  - Actualmente no existe un sistema automatizado (orquestador de infraestructura vía API de Hetzner, DigitalOcean, AWS o Neo4j Aura API, ni flujos de Terraform/Cloud-Init + facturación recurrente) capaz de **aprovisionar, asegurar, monitorear y destruir dinámicamente nuevos VPS o instancias Neo4j dedicadas pagas** para clientes que quieran alojamiento gestionado dedicado en Solertis.
  - Hoy el sistema soporta únicamente los 2 modos del MVP: `render_community` (capa gratuita compartida) y `byodb` (el creador trae su propia URI de Neo4j AuraDB, Bolt o Pinecone con credenciales cifradas en `rag_configs`).
- **Mitigación y Plan de Evolución**:
  - La tabla de ruteo (`rag_nodes.storage_tier`, `resolve_rag_route_by_slug`) y `Neo4jTenantRouter` quedaron diseñadas para aceptar futuras URIs dedicadas por tenant sin cambiar las rutas `/r/<slug>`. Cuando se habiliten planes pagos de hosting dedicado, se deberá implementar un `DedicatedVpsProvisioningService` con alta/baja automática, cifrado en Vault y reconciliación con facturación.

---

### DT19: Aislamiento del Motor ONNX de Embeddings en Proceso Hijo (`child_process`)
- **Categoría**: Estabilidad de Memoria / Resiliencia de Backend.
- **Estado**: 🟡 **DEUDA TÉCNICA DE BAJA PRIORIDAD (Diferida tras Modelo Único + Cola de Prioridad)**.
- **Descripción**:
  - En la arquitectura actual, `backend/services/LLMHelper.js` ejecuta `@huggingface/transformers` (`onnxruntime-node`, `Xenova/multilingual-e5-small`) dentro del mismo proceso Node.js que atiende la API REST/SSE.
  - Al restringir Edge AI a un único modelo (`multilingual-e5-small`) y serializarlo con cola interna de concurrencia `1` + prioridad (`query > ingest > cron`), el pico de RAM queda acotado y predecible sin introducir la sobrecarga de un proceso adicional (+50–80 MB base + IPC + timeouts + re-arranques).
  - Sin embargo, en un entorno profesional de mayor tráfico, aislar ONNX en un `child_process` dedicado con auto-terminación ante umbral de RSS garantiza que la memoria nativa de ONNX vuelva al SO al reciclarse y que una falla nativa jamás tumbe el servidor Express ni corte streams SSE activos.
- **Mitigación y Plan de Evolución**: Mantener el modelo único + cola interna en `LLMHelper.js` (ver [Plan de Optimización Hardware y Embeddings](Recursos_hardware/00_Matriz_Resumen_Hardware.md)) y extraer el motor a `child_process` cuando el servicio escale a Render Standard (`2 GB`) o supere la demanda actual.

---

### DT20: Migración de `uptime-watchdog` desde GitHub Actions a Servicio Externo Dedicado
- **Categoría**: Observabilidad / Optimización de Cuotas CI/CD (Peso Ligero).
- **Estado**: 🟡 **DEUDA TÉCNICA DE PESO LIGERO / BAJA PRIORIDAD**.
- **Descripción**:
  - `.github/workflows/uptime-watchdog.yml` ejecutaba el ping de disponibilidad cada 15 min (`*/15 * * * *`), consumiendo `2,880 min/mes` facturables en un repositorio privado (superando el límite gratuito de `2,000 min/mes` de GitHub Actions).
  - Para no agregar un servicio externo adicional en esta etapa, se reduce su frecuencia a cada `60 min` (`0 * * * *` = `720 min/mes`), dejando margen suficiente para CI/CD.
- **Mitigación y Plan de Evolución**: En una iteración posterior, migrar el monitoreo externo a un servicio dedicado (ej. UptimeRobot, BetterStack o Cron-job.org) con chequeos cada 5 min, alertas multi-canal y más acciones automatizadas, liberando el 100% de la cuota de GitHub Actions para CI/CD.

---

### DT21: Escalamiento de Infraestructura a Planes Pagos (Render, Upstash, Supabase)
- **Categoría**: Capacidad / Crecimiento de Demanda (>20–50 Usuarios Activos).
- **Estado**: 🟡 **PLANIFICADA PARA ESCALADO DE TRÁFICO REAL**.
- **Descripción**:
  - Las optimizaciones de Fases 0–2 de [Plan de Optimización Hardware y Embeddings](Recursos_hardware/00_Matriz_Resumen_Hardware.md) y [Plan de Reducción de Tráfico en Reposo](Recursos_hardware/06_Supabase_Cloud.md) permiten operar a costo `$0` adicional hasta ~20 usuarios activos concurrentes. Con la **Fase 1A + 2B** (`CatalogReadCacheProxy` con `Singleflight` + `_invalidationEpoch` + micro-caché L1 de `10s` con allowlist de `1,000` entradas / `<= 256 KB`, coherente en `0 ms` en instancia única y `<= 10s` eventual en multi-réplica, Lua dual `incrementDualWindow` y throttle adaptativo `touchSession`), la cuota gratuita de `500k cmds/mes` de Upstash Free se extiende entre **4× y 8×** (`~0.4–1.5 cmds/req`).
  - Al superar ese umbral de demanda sostenida, los límites físicos de los tiers actuales (`solertis-backend` Starter `512 MB / 0.5 vCPU`, Upstash Redis Free `500k cmds/mes` y Supabase Free `5 GB/mes` Egress) exigirán escalar a planes pagos.
- **Mitigación y Plan de Evolución**:
  1. Subir `solertis-backend` a **Render Standard (`2 GB RAM / 1 vCPU`)** — techo objetivo evaluado — y separar workers (`RUN_BACKGROUND_WORKERS=true`) si la carga de fondo compite con la API.
  2. Migrar **Upstash Redis** a **Pay-as-you-go** para evitar cortes abruptos al cruzar `500k cmds/mes`.
  3. Evaluar **Supabase Pro** al acercarse al 75% de `5 GB/mes` de Egress o `500 MB` de BD. Esta migración cierra además **`DT29`** al habilitar en 1 clic *Leaked Password Protection* (HaveIBeenPwned.org) en Supabase Auth.

---

### DT22: Offload de Embeddings de Consulta (`preComputedEmbedding`) no cableado en Web Chat (CU08) ni Gateway `/v1` (CU11)
- **Categoría**: Optimización de Rendimiento / Edge AI (CPU y RAM ONNX).
- **Estado**: 🟡 **ACTIVA**.
- **Descripción**:
  - La validación y consumo de embeddings de consulta precomputados (`lib/preComputedEmbedding.js`, `ReActInferenceTemplate`, `RetrievalStrategies`) está operativa actualmente solo en el servidor MCP (`CU12`, herramienta `search_context`).
  - Ni el Web Chat (`POST /api/rags/:id/chat` / `control_ConsultarChatRAG.js` y `frontend/src/hooks/useChat.ts`, `CU08`) ni el Gateway compatible con OpenAI (`POST /v1/chat/completions` / `OpenAICompatibilityAdapter.js`, `CU11`) cablean todavía `preComputedEmbedding`, por lo que las consultas web sobre nodos Edge AI continúan generando el embedding de consulta en el motor ONNX del servidor.
- **Mitigación y Plan de Evolución**: Cablear el cálculo opt-in del embedding de consulta en `frontend/src/hooks/useChat.ts` y la validación/propagación vía `lib/preComputedEmbedding.js` en `control_ConsultarChatRAG.js` (`CU08`) y `OpenAICompatibilityAdapter.js` (`CU11`) para descargar CPU y RAM ONNX del backend.

---

### DT23: Saneamiento de Índices PostgreSQL (6 Índices Nuevos Aplicados + 5 Redundantes Eliminados en LIVE)
- **Categoría**: Rendimiento de Base de Datos / Integridad y Overhead de Escrituras (Supabase PostgreSQL).
- **Estado**: 🟢 **RESUELTA EN BD LIVE (`<SUPABASE_PROJECT_REF>`, `2026-12-21`)** *(pendiente solo corrida final de `k6` en curso / limpieza de env vars en Render)*.
- **Auditoría LIVE (`<SUPABASE_PROJECT_REF>`, 60 tablas base, 2 vistas materializadas, `stats_reset = null`)**:
  - `idx_skills_rag_id` **ya existía en LIVE** (`idx_scan = 187`).
  - `discussion_votes` tiene `0` duplicados y **ya tenía** `discussion_votes_user_id_discussion_id_key` (`UNIQUE (user_id, discussion_id)`, `idx_scan = 7`).
  - `rag_mcp_tools` **ya queda cubierta** hoy por su PK `(rag_id, mcp_node_id)` (`idx_scan = 817`; se omite índice parcial por ahora).
  - `notifications` **no tiene conflicto en LIVE**: solo existe `read_at` (`TIMESTAMPTZ`) con `idx_notifications_user_unread` (`idx_scan = 678`).
  - **Excluidos del `DROP`** por uso real confirmado: `idx_data_sources_rag_source_id` (`idx_scan = 565`, porque `uq_data_sources_rag_source` es parcial y tiene `0` scans) e `idx_graph_pruning_commands_rag_status` (`idx_scan = 38`, usado por `GraphPruningRepository` para otros estados).
  - Ya no existían en LIVE: `idx_campaigns_creator`, `idx_campaigns_rag`, `idx_rag_nodes_public_visibility`.
- **Aplicado y verificado en LIVE (`20261221180554_dt23_create_missing_indexes.sql`, todos `indisvalid = true`)**:
  1. `idx_job_queue_rag_type_active` (`job_queue`: 8,867 filas)
  2. `idx_rag_sync_outbox_source_status` (`rag_sync_outbox`)
  3. `idx_data_sources_uploading_updated` (`data_sources`)
  4. `idx_graph_pruning_commands_rag_created_active` (`graph_pruning_commands`, parcial ESR sin `Sort`)
  5. `idx_escrow_holds_held_expires` (`escrow_holds`, parcial `WHERE status = 'held'`)
  6. `idx_discussion_votes_discussion_id` (`discussion_votes`, lookup por `discussion_id`)
- **Eliminados y verificados en LIVE (`pg_indexes` = 0 filas, vía SQL Editor desde `perf/pg-bench/06_dt23_drop_redundant_live.sql`)**:
  1. `idx_escrow_holds_status_expires` (reemplazado por parcial `idx_escrow_holds_held_expires`)
  2. `idx_transactions_user_id` (cubierto por `idx_transactions_user_created_at`)
  3. `idx_transactions_unique_factory_charge` (`factory_nodes` retirado)
  4. `idx_evaluation_results_polymorphic` (cubierto por `idx_rag_eval_results_resource_evaluated`)
  5. `idx_script_votes_script_id` (cubierto por `script_votes_script_id_user_id_key`)
- **Seguimiento posterior (fuera de DT23)**:
  - Saneamiento de `supabase/migrations/` **completado en Fase 4 Final (`D19`/`D20`)**: `supabase/migrations_legacy/` (`79` archivos), `supabase/rollbacks/` (`14` archivos), `supabase/schema/baseline.sql` (`public`-only sanitizado) y guardrail R11 `/^\d{14}_[a-z0-9_]+\.sql$/`. Queda por evaluar únicamente las 3 columnas legacy con drift detectadas en LIVE (`contribution_questions.label`, `users.trust_score`, `data_sources.credibility`).
- **Avances locales verificados (`prototipo/`)**:
  - **Bypass controlado para k6 (fail-closed)**: `backend/lib/loadTestBypass.js` (`ALLOW_LOAD_TEST_BYPASS=true` + `LOAD_TEST_SECRET >= 16` + header `X-Bypass-Cache` con `crypto.timingSafeEqual` y `AsyncLocalStorage`) cableado en `index.js`, `ipPreLimiter.js`, `rateLimiter.js`, `CatalogReadCacheProxy.js`, `DistributedApiKeyCacheProxy.js` y `DocFeedbackService.js` (`loadTestBypass.test.js`: 6/6, `rateLimiter.test.js`: 4/4).
  - **Benchmark local reproducible en PostgreSQL 17.6 (`prototipo/perf/pg-bench/`)** con seed determinístico de 25k–50k filas: `job_queue` (peor caso sin activos): `8.613 ms` → **`0.023 ms`** (**-99.7% / 374×**); `discussion_votes`: `2.968 ms` → **`0.071 ms`** (**-97.6%**); `rag_mcp_tools`: `2.167 ms` → **`0.062 ms`** (**-97.1%**); `rag_sync_outbox`: `1.210 ms` → **`0.100 ms`** (**-91.7%**); `skills`: `2.537 ms` → **`0.308 ms`** (**-87.9%**); `graph_pruning_commands` (ESR parcial): `0.348 ms` → **`0.056 ms`** (**-83.9%**, sin `Sort`); `escrow_holds`: `0.649 ms` → **`0.180 ms`** (**-72.3%**); `data_sources`: `0.373 ms` → **`0.127 ms`** (**-66.0%**).

---

### DT24: Integración Futura de Elasticsearch para Búsqueda de `rag_nodes` y `mcp_nodes` desde las Tres Vistas
- **Categoría**: Búsqueda / Escalabilidad de Catálogo y Experiencia de Usuario.
- **Estado**: 🟡 **PLANIFICADA A FUTURO (Cuando el proyecto Solertis esté establecido)**.
- **Descripción**:
  - Actualmente la búsqueda y filtrado de los diferentes `rag_node` (`rag_nodes`) y `mcp_nodes` desde las tres vistas de la plataforma se resuelve directamente contra PostgreSQL (Supabase).
  - A medida que el proyecto Solertis se consolide y crezca el volumen de nodos publicados, las consultas de texto libre, relevancia, autocompletado y facetas combinadas entre las tres vistas requerirán un motor de búsqueda dedicado.
- **Mitigación y Plan de Evolución**:
  - Cuando Solertis esté establecido, integrar una base de datos **Elasticsearch** sincronizada (p. ej. vía outbox/eventos de creación y actualización de `rag_nodes` y `mcp_nodes`) para simplificar y acelerar la búsqueda unificada desde las tres vistas.

---

### DT25: Migración de `Content-Security-Policy` de `'unsafe-inline'` a `nonce` Dinámico
- **Categoría**: Seguridad Frontend / Defensa en Profundidad (`XSS`).
- **Estado**: 🟡 **ACTIVA (Tradeoff aceptado en MVP; planificada al escalar / antes de auditoría formal)**.
- **Tradeoff Actual**:
  - En `frontend/next.config.ts`, la directiva `script-src` (y `style-src`) incluye `'unsafe-inline'` por compatibilidad con los scripts de hidratación/RSC de Next.js, los estilos críticos inline de Clarity Replay en `frontend/src/app/layout.tsx` y el loader inline en `frontend/src/components/landing/ClarityTracker.tsx`.
  - Mitigaciones vigentes: cookies de sesión `HttpOnly` (`solertis_session`), escaping nativo de React y eliminación de `dangerouslySetInnerHTML` en páginas públicas (`early-adopter/page.tsx`).
- **Costo / Tradeoff de Resolverlo**:
  - Emitir un `nonce` único por request desde `src/proxy.ts` (Next.js 16) obliga a **renderizado dinámico** en las páginas afectadas, perdiendo caché estática completa (SSG/CDN) y aumentando levemente TTFB y ejecuciones Edge/Serverless.
- **Plan de Evolución**:
  - Crear `frontend/src/proxy.ts` con `nonce` criptográfico por request (`'nonce-<val>' 'strict-dynamic'`), pasar `x-nonce` al `<style>` de `layout.tsx`, migrar `ClarityTracker.tsx` a `next/script` con `nonce` (validando `NEXT_PUBLIC_CLARITY_ID` con `/^[a-z0-9]+$/i`), y validar no-regresión con PayPal, Clarity y workers WASM de HuggingFace.

---

### DT26: Tradeoffs y Puntos Débiles Residuales del Hardening XSS de Perfil e i18n
- **Categoría**: Seguridad Frontend & Backend / Validación de Perfil (`CU21`).
- **Estado**: 🟡 **ACTIVA (Mitigada en la capa crítica; mejoras incrementales pendientes)**.
- **Tradeoffs y Hallazgos Residuales** (detectados en la auditoría adversarial post-implementación):
  1. **`renderTextWithStrong` (`frontend/src/lib/renderTextWithStrong.tsx`)**: solo soporta etiquetas `<strong>...</strong>` simples (sin atributos ni anidación). Tradeoff elegido frente a fragmentar las 4 traducciones `earlyAdopter{,En,Pt,Zh}.ts` en claves JSX separadas; si se requiriera formato más rico, migrar a claves estructuradas en i18n.
  2. **`handleSave` en perfil (`frontend/src/app/profile/[username]/page.tsx`)**: el `catch` solo registra `console.error(...)` y no muestra el error `400 INVALID_WEBSITE_URL` al usuario ni revierte el formulario.
  3. **`socials.{github,twitter,linkedin}` en backend (`control_GestionarPerfilYPrivacidadGDPR.js`)**: actualmente el frontend sanitiza y encodea con `encodeURIComponent`, pero el backend los persiste sin validar tipo (`string`/`null`), longitud máxima ni patrón permitido.
  4. **`buildAvatarUrl` (`frontend/src/data/profile.ts`)**: aunque `avatar_url` ya fue removido de `ALLOWED_PROFILE_FIELDS`, si en BD existiera un valor legado inválido (`javascript:`, `data:image/svg+xml,...`) `buildAvatarUrl` lo devuelve directo sin validar esquema `http:`/`https:`.
  5. **`PROFILE_VALIDATION.website.pattern` (`frontend/src/data/profile.ts`)**: usa regex `/^https?:\/\/\S+\.\S+$/i`, más permisivo que `new URL()` (admite userinfo, `https://..` o >2048 chars).
  6. **`validateSafeWebsiteUrl` (`control_GestionarPerfilYPrivacidadGDPR.js`)**: retorna `trimmed` crudo en lugar de `parsed.href` (conviene rechazar explícitamente caracteres de control `[\x00-\x1f\x7f]` o retornar `parsed.href`).
  7. **`ClarityTracker.tsx`**: `NEXT_PUBLIC_CLARITY_ID` es variable de entorno (no input de usuario), pero conviene validarla contra `/^[a-z0-9]+$/i` antes de interpolarla en el script.
  8. ✅ **Verificación en BD LIVE (`script_votes` y RPCs `SECURITY DEFINER`) — CERRADA (`2026-12-30`, Fase 1 `D03`)**: Aplicada y verificada la migración `20261230120000_phase1_security_rpc_hardening.sql` en Supabase LIVE: revoca `EXECUTE` a `PUBLIC, anon, authenticated` (exclusivo `service_role`) y fija `search_path = public, pg_temp` en las 8 RPCs `SECURITY DEFINER` (`increment_script_votes`, `decrement_script_votes`, `get_fork_counts`, `get_mcp_vote_aggregates`, `get_mcp_vote_aggregates_batch`, `get_top_competitions`, `get_top_trending`, `search_community_benchmarks`) y en `update_modified_column()` (9 rutinas en total); revoca `SELECT` sobre `community_rag_waitlist` a `PUBLIC, anon` y agrega guard condicional sobre `mv_active_resources`. Verificado con `get_advisors(security)`: `0` RPCs `SECURITY DEFINER` ejecutables por `anon`/`authenticated` y `0` `function_search_path_mutable`.

### DT27: Webhook de PayPal Apuntando al Dominio de Render (`solertis-backend.onrender.com`) en Lugar de `api.solertis.dev`
- **Categoría**: Operación / Portabilidad de Infraestructura (Pagos).
- **Estado**: 🟡 **ACTIVA (Baja prioridad / Opcional)**.
- **Descripción**:
  - El webhook productivo de PayPal quedó configurado apuntando a `https://solertis-backend.onrender.com/api/paypal/webhook` en lugar del dominio principal `https://api.solertis.dev/api/paypal/webhook`.
  - Actualmente funciona sin problemas porque ambos dominios apuntan al mismo servicio en Render.
- **Mitigación y Plan de Evolución**:
  - Cuando se realice una migración de backend fuera de Render o una limpieza de dominios, actualizar la URL del webhook en el panel **Live** de PayPal a `https://api.solertis.dev/api/paypal/webhook` para evitar depender del subdominio `.onrender.com`.

### DT28: Consolidación SQL Futura del Dashboard Público mediante RPC `get_public_dashboard_cards()` y Paginación Server-Side (Evolución Fase 1A → 1B)
- **Categoría**: Rendimiento de Catálogo / Reducción de Ondas PostgREST y Egress.
- **Estado**: 🟡 **PLANIFICADA A FUTURO (Tras mitigación Node-only Fase 1A con Singleflight + L1 + Overlay)**.
- **Descripción**:
  - Con la **Fase 1A** ya desplegada (`CatalogReadCacheProxy` con `Singleflight` + `_invalidationEpoch`, micro-caché L1 de `10s`, extracción escalar `RAG_DASHBOARD_PUBLIC_CONFIG_FIELDS` en `RagNodeRepository` y patrón **Overlay** para usuarios autenticados), el 99% de lecturas del dashboard se sirven en `<5–45 ms` sin golpear PostgreSQL.
  - No obstante, en un *Cache Miss* frío siguen ejecutándose **2 ondas HTTP a PostgREST** (`rag_nodes` + `Promise.all` de 4 lecturas `.in(...)`) sin paginación server-side. Si el catálogo público supera **~150–250 nodos**, los filtros `.in('resource_id', ragIds)` por HTTP `GET` se acercarán al límite de longitud de URL de PostgREST (`414 URI Too Long`).
- **Mitigación y Plan de Evolución (Fase 1B)**:
  - Crear una migración aditiva con la RPC `public.get_public_dashboard_cards(p_limit int, p_offset int)` que consolide los joins (`users`, última `rag_evaluation_results` con `DISTINCT ON`, campaña activa `campaigns`, `rag_mcp_tools` y `get_fork_counts`) en **1 sola llamada SQL con paginación server-side**.

### DT29: Protección Server-Side contra Contraseñas Filtradas (HaveIBeenPwned / `auth_leaked_password_protection`) Bloqueada por Plan Supabase Free
- **Categoría**: Seguridad de Autenticación / Control Compensatorio (`CU21`).
- **Estado**: 🟡 **ACTIVA (Bloqueada por Plan Supabase Free; mitigada en cliente con HIBP k-anonymity SHA-1 + fortaleza >= 8)**.
- **Descripción**:
  - Se confirmó (`2026-12-30`) que el toggle **Prevent use of leaked passwords (HaveIBeenPwned.org)** en Supabase Auth (aviso `WARN` `auth_leaked_password_protection` en `get_advisors(security)`) **no está disponible en el plan Supabase Free**, siendo exclusivo de **Supabase Pro**.
  - **Brecha residual**: como la mitigación vigente corre en cliente (navegador), un cliente automatizado que invoque directamente el endpoint de GoTrue `/auth/v1/signup` saltándose la interfaz web no pasa por esta verificación hasta habilitar *Leaked Password Protection* en el servidor al escalar a **Supabase Pro** (`DT21`).
- **Mitigación Compensatoria Activa (`$0`, implementada `2026-12-30`)**:
  1. **Política mínima de fortaleza en registro (`frontend/src/lib/passwordSecurity.ts` + `AuthPage.tsx`)**: exige `>= 8` caracteres con al menos 1 letra y 1 dígito exclusivamente en el flujo de registro (`!isLogin`), sin bloquear logins de cuentas existentes.
  2. **Verificación k-anonymity SHA-1 contra HaveIBeenPwned Pwned Passwords API v3**: consulta `https://api.pwnedpasswords.com/range/<prefix5>` con cabecera `Add-Padding: true` y comportamiento *fail-open* con timeout de `2.5s`; ni la contraseña en claro ni el hash SHA-1 completo abandonan el navegador. Si aparece comprometida (`breachCount > 0`), bloquea el registro con mensaje localizado (`es`, `en`, `pt`, `zh`).
  3. **CSP endurecida (`frontend/next.config.ts`)**: `https://api.pwnedpasswords.com` añadido a `connect-src` y cubierto por `src/__tests__/csp.test.ts` (`6` tests).
  4. **Controles complementarios activos**: MFA TOTP AAL2 obligatorio en `/admin`, cookies de sesión `HttpOnly` (`solertis_session`) y recomendación operativa de subir `Minimum password length` a `8` y exigir `Letters and digits` en la configuración base de Supabase Auth Free.
- **Plan de Cierre**:
  - Al migrar a **Supabase Pro** (`DT21`), activar en 1 clic el toggle *Prevent use of leaked passwords* en Supabase Auth y verificar `get_advisors(security)` = `0` avisos `auth_leaked_password_protection`.

---

## 3. Historial de Deudas Técnicas 100% Resueltas (Cerradas en Fases 0–8)

| ID | Deuda Técnica Resuelta | Cómo se Resolvió en el Código y Producción |
| :--- | :--- | :--- |
| ✅ **DT2** | **Envelope Encryption con KMS (`supabase_vault`) y Worker Automatizado de Re-Encriptación** | Desplegada en producción la migración `20261202_phase8_vault_kms_and_key_rotation.sql` sobre **`supabase_vault` (`v0.3.1`)**: tabla `public.encryption_key_registry` (RLS 100%, `service_role` only) y RPCs endurecidas `vault_register_dek` / `vault_load_keyring` que almacenan las DEKs (`solertis_dek_v1`, `v2`, ...) en `vault.secrets` cifradas bajo la Root Key AEAD externa de Supabase. Implementado `KeyVaultService.js` (carga y auto-refresco de keyring en `CryptoService` al arranque de `index.js`), `KeyRotationWorker.js` + handler `rotate-encryption-keys` en `JobQueueService` + CLI `scripts/rotate_encryption_keys.js` (rotación paginada `.range()` con verificación round-trip sobre las 6 tablas cifradas incluyendo `rag_configs.advanced` recursivo y auditoría `KEY_ROTATION_COMPLETED`), y migradas en producción todas las filas activas sin versión a `v1:...`. |
| ✅ **DT4** | **Idempotencia en Ingestas Duplicadas** | Implementado `ContentHashDeduplicationGuard` (SHA-256 por chunk), tabla `public.rag_chunk_hashes` (`UNIQUE (rag_id, content_hash)`), RPC `atomic_enqueue_ingestion_outbox` y sincronización vía `RagSyncOutboxWorker` + `Neo4jHelper.mergeChunksIdempotent` (`:DatoRAG:Dato`). |
| ✅ **DT5** | **Desfase de Vistas Materializadas Financieras** | Implementado `FinancialEventBus` + tabla `public.financial_events_outbox` + `FinancialOutboxWorker` aplicando deltas en tiempo real sobre `public.kpi_monthly_projections` vía RPC `atomic_apply_kpi_delta`, más RPC `refresh_materialized_view` con `CONCURRENTLY` y allowlist. |
| ✅ **DT6** | **Ejecución Edge AI Extremo a Extremo (`@huggingface/transformers` Cliente + Backend ONNX + PDF en Navegador)** | Instalado `@huggingface/transformers` en `prototipo/frontend` (`edgeAiEmbedder.ts` con Web Worker, `pooling: 'mean'`, `normalize: true`, SHA-256 `content_hash`) y en `prototipo/backend` (`LLMHelper.js` con ONNX `q8` nativo en Node.js para embeddings de consulta sin APIs externas, validado en `edgeAiBackendReal.test.js`); implementado `frontend/src/lib/pdfTextExtractor.ts` (`pdfjs-dist@5.5.207` Web Worker) para extraer texto de PDFs localmente tanto en el asistente de creación como en `SourcesPanel`/`useSourcesCrud`, cerrando además la lectura de rutas locales en servidor (`SEC-01`). |
| ✅ **DT7** | **Divergencias Repo ↔ Producción (Schema Drift)** | Desplegadas en producción las migraciones Fase 0 a Fase 7 Contract: **65/65 tablas reales en `public` con RLS activo** (58 `CREATE TABLE` + 7 preexistentes, más 4 vistas materializadas), **54/54 RPCs invocables** (+ 4 funciones trigger) `SECURITY DEFINER` con `search_path = public, pg_temp`, tablas `audit_logs`, `admin_roles`, `notifications`, `fork_likes`, `docs_feedback`, `chat_sessions`, `chat_messages` y RPCs de cobro MCP/PayPal/Campañas operativas. |
| ✅ **DT8** | **Credencial Administrativa Débil (`ADMIN_PANEL_PASSWORD`)** | Eliminados `ADMIN_PANEL_PASSWORD` y `x-admin-password`. Implementado `AdminAuthProxy` en backend y `AdminAuthGate` en `/admin` exigiendo JWT de Supabase Auth + rol activo en `public.admin_roles` (`SUPER_ADMIN`, `FINANCE`, `AUDITOR`) + segundo factor **MFA TOTP verificado (`aal2`)**. |
| ✅ **DT9** | **Chat sin Streaming en el Frontend** | Implementado `SSEStreamObserver` (`text/event-stream`) en `control_ConsultarChatRAG` y `ragService.chatStream` + `useChat.ts` en el frontend con renderizado progresivo de tokens, cancelación con `AbortController` y sesiones multi-turno persistentes (`chat_sessions`, `chat_messages`). |
| ✅ **DT10** | **Almacenamiento de Token JWT en `localStorage` vs. Cookies `HttpOnly`** | Configurado subdominio `https://api.solertis.dev` (`COOKIE_DOMAIN=.solertis.dev`), habilitado `credentials: true` en CORS (`backend/index.js`), creados endpoints `POST /api/auth/session` y `DELETE /api/auth/session` para emitir/limpiar la cookie `solertis_session` (`HttpOnly; Secure; SameSite=Lax; Domain=.solertis.dev`), priorizada la extracción desde cookie `HttpOnly` en `lib/authHelpers.js` (`authorize.js`, `AdminAuthProxy.js`, `control_ConsultarChatRAG.js`) con fallback a `Authorization: Bearer`, y migrado el frontend (`apiClient.ts`, `ragService.ts`, `AuthContext.tsx`, `AdminAuthGate`) a `credentials: "include"` eliminando la persistencia de `solertis.jwt` en `localStorage`. |
| ✅ **DT11** | **Dependencias sin Uso y Archivos Legacy Remanentes** | Eliminados `backend/controllers/RagController.js`, `frontend/src/services/walletService.ts`, el endpoint stub `PUT /:id/tools/:tool_id/promote` (`501`) en `rag.routes.js` y `promoteTool` en `ragService.ts`. Desinstalados `pg-boss`, `lru-cache`, `cross-fetch`, `pino-roll` en backend y `zustand`, `zod`, `canvas-confetti`, `@hookform/resolvers` en frontend. |
| ✅ **DT13** | **Pipeline CI/CD Automatizado en GitHub Actions** | Creado `.github/workflows/ci.yml` en Node.js 22 LTS para `push` y `pull_request` a `main` con 2 jobs en paralelo: `backend-ci` (`npm ci`, `npx jest --runInBand --forceExit`, `npm audit --omit=dev --audit-level=high`) y `frontend-ci` (`npm ci`, `npx tsc --noEmit`, `npx vitest run`, `npm run build`, `npm audit --omit=dev --audit-level=high`). |
| ✅ **DT14** | **Cierre Final del Ciclo *Expand-and-Contract* (Código + Base de Datos)** | Extraídas todas las consultas directas `supabase.from(...)` remanentes en `RagNodeController.js` y `auth.routes.js` (`POST /api/auth/profile`) hacia los controladores BCE (`control_CrearConfigurarNodoRAG`, `control_EvaluarRagasPodarGrafo`, `control_GestionarCampanaEscrow`, `control_GestionarPerfilYPrivacidadGDPR`) y `DomainEntities.js` sin ningún `SELECT *`. Aplicada en producción la migración `20261129_phase7_drop_nullified_secret_columns.sql` ejecutando `DROP COLUMN` sobre `consumer_api_keys.api_key` y `tools.headers` tras verificar `0` filas no nulas. |
| ✅ **DT17** | **Deuda Oculta Crítica: Fugas Silenciosas de API Keys del Servidor (`process.env.*`), Subsidio Preferencial `DEEPSEEK_API_KEY` / `aura_personal` y Heartbeat Acoplado** | Eliminados el 100% de fallbacks a `process.env.*` (`DEEPSEEK_API_KEY`, `GOOGLE_API_KEY`, `OPENAI_API_KEY`, `ANTHROPIC_API_KEY`, `PINECONE_API_KEY`, `AURA_PERSONAL_NEO4J_*`) en providers LLM, `Extractor`, `Embedder`, `ReActInferenceTemplate` y `Neo4jTenantRouter`. Consolidada la plataforma en solo **2 `storage_tier` (`byodb` y `render_community`)**, igualando los 4 nodos oficiales a `byodb` con credenciales cifradas en `rag_configs` (`scripts/migrate_official_rags_to_byodb.js`), extirpando `AuraHeartbeatCron` / `aura-heartbeat.yml` del código web (movido a kit local autónomo `aura-pi-keepalive/` para Raspberry Pi) e incorporando `dailyChatLimitPerUser` en `DangerZone` para proteger los tokens de cualquier creador exclusivamente en la ventana de Chat Web (`entryPoint === 'chat_web'`) sin restringir el API Gateway (`/v1` ni `sk-rag-...`). |
| ✅ **DT18** | **Referencias Legacy a la Insignia `"Experto"` y Desalineación de `+30 Monedas` por Contribución en Foros** | Eliminadas todas las referencias legacy a la insignia `"Experto"` / `"Experto Calificado"` y a la recompensa retirada de `+30 Monedas` por respuestas en foro en `frontend/src/app/docs/page.tsx` (tarjeta `docs.expert.badge*` y viñeta `docs.economy.coin2`), `frontend/src/app/early-adopter/page.tsx` (sección 3 `section-recompensas-foro`, renumerando FAQ a `3.`), los 12 diccionarios i18n (`docs{,En,Pt,Zh}.ts`, `earlyAdopter{,En,Pt,Zh}.ts`, `{es,en,pt,zh}.ts` con paridad 100% verificada) y la documentación (`prototipo/docs/MANUAL_USUARIO.md`, `documentacion/docs/MANUAL_USUARIO.md` e `insignias-donaciones-y-comisiones.md`). Añadido filtro defensivo `LEGACY_REMOVED_BADGES` (`EXPERTO`, `ESPECIALISTA`, `EXPERT`, `EXPERTO_CALIFICADO`) en `BadgesSection.tsx` manteniendo intactas todas las insignias vigentes (`EARLY_ADOPTER`, `NUEVO_APRENDIZ`, `KING_OF_NODES`, `REY_DE_NODOS`, `GOAT`, `CONTRIBUIDOR`, `INVERSOR`, `DIGNATARIO`, `FIRST_*`). |
| ✅ **Fase 1 P0** | **Hardening de Seguridad P0 (`D01`, `D02`, `D03`, `D04`, `D07-RBAC`, `2026-12-30`)** | **`D01`**: `authorize.js` sella `req.user` sin spread de `user_metadata` y devuelve `"Error interno al validar token"` en HTTP 500; precedencia estandarizada `req.user?.id \|\| req.user?.sub` en `securityHelpers.js`, `RagNodeController`, `McpController`, `RagContributionController`, `control_ConsultarChatRAG` y `control_GestionarApiKeysConsumo`. **`D07-RBAC`**: `POST /api/wallet/deposit` restringido a `['SUPER_ADMIN', 'FINANCE']` (excluyendo `AUDITOR`) + `createAdminDepositLimiter()` (`10 req / 15 min`, prefijo `admin-deposit`). **`D02`**: `SsrfValidator.js` (`ipaddr.js@2.2.0`, anti-NAT64/IPv4-mapped, `allowVpcInternal` deshabilitado en `production`), `SsrfProtectionProxy.js` (DNS pinning nativo `node:http`/`node:https`, cero `undici`, tope duro `2 MB` `502 MCP_RESPONSE_TOO_LARGE`), BYODB 2 capas Sync+Async (`validateByodbNeo4jUriSync`, `validatePineconeHostSync`, `verifyByodbEndpointAsync` caché `60s`/máx. `200`, cierre bypass legacy `!form.name`) y SQL externo (`addSource` pre-INSERT, `validateSqlConnectionAsync`, `SQL_SOURCE_CONFIG_INGEST_FIELDS` sin `SELECT *`, pertenencia `(id, rag_id)`). **`D04`**: `CreateRagContext.tsx` (`stripSecretsFromCreateForm`), `useChat.ts` (`consumerApiKey` solo en memoria) y `AuthContext.tsx` (`purgeClientStorageOnSignOut`). **`D03`**: migración `20261230120000_phase1_security_rpc_hardening.sql` verificada en Supabase LIVE (`get_advisors(security)`: `0` RPCs `SECURITY DEFINER` ejecutables por `anon`/`authenticated`, `0` `function_search_path_mutable`; aviso `WARN` `auth_leaked_password_protection` confirmado bloqueado por plan Supabase Free y agendado como **`DT29`**, mitigado en cliente con HIBP k-anonymity SHA-1 + fortaleza `>= 8` en `passwordSecurity.ts` / `AuthPage.tsx`). **Testing**: Backend **`95` suites Jest (`927` tests)** (`phase13.securityHardeningP0.test.js`) y Frontend **`15` suites Vitest (`87` tests)** (`CreateRagContext.test.tsx`, `passwordSecurity.test.ts` [`5` tests] y `csp.test.ts` [`6` tests]). |
| ✅ **Fase 4 Final** | **Escalabilidad Final, Performance RLS, SEO/SSR, Fachadas, Docs & Export (`D17`, `D18`, `D19`, `D20`, `D21`, `D22`, `2026-12-30`)** | **Todas las Fases 1–4 100% completadas.** Supabase LIVE `20261230210000_phase4_admin_snapshot_and_rls_initplan.sql`: **`58` RPCs invocables** (+1: `public.get_admin_dashboard_snapshot`), `get_advisors(performance)` `auth_rls_initplan` **`24 → 0`** (22 políticas con `(select auth.uid())`) y `multiple_permissive_policies` **`12 → 0`** (2 políticas gemelas eliminadas), `get_advisors(security)` `0` warnings nuevos. Backend (`31` repos, +`AnalyticsRepository.js`): `GET /api/admin/dashboard` `35–38` queries → `1` RPC + Redis `60s` (`admin:dashboard:v1:*`) + `Singleflight` + invalidación inmediata; `AuditLoggingDecorator` dedup GET `300s` prod; `inferenceContextCache.js` RAM-only (máx. `200`, TTL `30s`, CERO Redis `*_enc`); micro-caché JWT `<= 30s` (`maxSize: 2000`, `exp` futuro, índice `userId -> Set<tokenHash>`, revocación inmediata, excluye `AdminAuthProxy`); `GET /api/users/:username/rags` (`findByCreatorId` + `RagSanitizer`); higiene (`api_key` fallback eliminado, `csrfOriginGuard` `Bearer sk-rag-`, `logger.js` `pino-pretty`, `sequelize` eliminado, `AGPL-3.0-only`, `package-lock.json`); fachadas `errors.js`, `validate.js`, `edgeOnnxEngine.js`, `workers/handlers/`, `modelRegistry.json` + `scripts/sync-model-registry.mjs`; prefijos E5 verificados `true` (`0.998 > 0.995` en `ciberseguridad`). Frontend/SEO: `serverApi.ts` (`2.5s`, `revalidate: 300`), `/r/[slug]` Server Component, `/docs` & `/early-adopter` SEO layouts, `app/robots.ts` (Static) + `app/sitemap.ts` (Revalidate 5m), `metadataBase`, `--font-*` CSS, `components/admin/*`, `eslint.config.mjs`, `ragService.ts` tipado, a11y. Ops/Docs: `scripts/sync-docs.mjs --check-sanitized` en CI, `scripts/export-public.sh` (`re:/.../` + `"supabase/schema"`), `migrations_legacy/` (`79`), `rollbacks/` (`14`), `baseline.sql`, R11. **Testing final**: Backend **`98` suites / `1,007` tests** (incl. `phase16.scalabilityAndGuardrails.test.js` + `R7`–`R12`), Frontend **`16` suites / `104` tests** (`tsc --noEmit` 0 errores, `next build` limpio). |

---

## 4. Resumen Consolidado de Deudas Técnicas Activas (Escalado)

| ID | Deuda Técnica Activa | Gravedad | Complejidad | Estado | Acción Recomendada |
| :--- | :--- | :---: | :---: | :---: | :--- |
| **DT0** | Pagos PayPal con claves/entorno `sandbox` | Alta (en lanzamiento comercial) | Baja | Activa | Migrar credenciales de PayPal a `live` en Render y Vercel antes de habilitar cobros reales. |
| **DT1** | Auto-Pausa en Neo4j AuraDB Free *(código e índices por dimensión resueltos)* | Baja | Baja | Mitigada (keep-alive externo local en Raspberry Pi fuera de la web) | Mantener activo el servicio autónomo `aura-pi-keepalive` en Raspberry Pi o migrar a Aura Pro. |
| **DT12** | Sticky Sessions SSE MCP Multi-Réplica | Media | Media | Activa al escalar $>1$ réplica | Configurar Sticky Sessions o Pub/Sub Redis antes de escalar Render a $\ge 2$ instancias. |
| **DT15** | RAGs comunitarios (`render_community`) en instancia compartida de Render | Alta | Media | Activa para escalado (Hard Cap 85% en MVP) | Desacoplar `solertis-neo4j-community` hacia un VPS dedicado cuando crezca el volumen comunitario. |
| **DT16** | Sin sistema de aprovisionamiento dinámico para nuevos VPS pagos | Alta | Alta | Fuera de alcance MVP (diseño desacoplado listo) | Implementar `DedicatedVpsProvisioningService` (Terraform/API Cloud + billing) en fase comercial. |
| **DT19** | Aislamiento del motor ONNX de embeddings en proceso hijo (`child_process`) | Baja | Media | Diferida (post modelo único + cola) | Extraer `LLMHelper` ONNX a `child_process` con auto-reciclaje de RSS cuando el tráfico justifique el overhead IPC. |
| **DT20** | Migración de `uptime-watchdog` desde GitHub Actions a monitor externo | Baja | Baja | Peso ligero (mitigada a `1h` = 720 min/mes) | Migrar a UptimeRobot / BetterStack con chequeos c/ 5 min y más acciones para liberar cuota de Actions. |
| **DT21** | Escalamiento a planes pagos (Render Standard 2 GB, Upstash PAYG, Supabase Pro) | Alta (en crecimiento) | Baja | Planificada (post-20 usuarios activos) | Activar upgrades graduales según alertas de `SystemHealthGovernor` y consumo mensual real. |
| **DT22** | Offload de embeddings de consulta (`preComputedEmbedding`) no cableado en Web Chat (`CU08`) ni Gateway `/v1` (`CU11`) | Media | Baja | Activa | Cablear `lib/preComputedEmbedding.js` en `control_ConsultarChatRAG.js`, `OpenAICompatibilityAdapter.js` y `frontend/src/hooks/useChat.ts` (ya operativo en `CU12` MCP `search_context`). |
| **DT23** | Saneamiento de índices PostgreSQL (6 nuevos aplicados + 5 redundantes eliminados en LIVE) | Media-Alta | Baja | Resuelta en BD LIVE (`2026-12-21`) + migraciones saneadas en Fase 4 | Evaluar las 3 columnas legacy con drift (`contribution_questions.label`, `users.trust_score`, `data_sources.credibility`). |
| **DT24** | Integración futura de Elasticsearch para búsqueda de `rag_nodes` y `mcp_nodes` desde las tres vistas | Media | Media | Planificada (post-consolidación de Solertis) | Integrar Elasticsearch sincronizado con `rag_nodes` y `mcp_nodes` para simplificar y acelerar la búsqueda desde las tres vistas. |
| **DT25** | CSP con `'unsafe-inline'` en `script-src` / `style-src` (`frontend/next.config.ts`) | Media | Baja (tradeoff de caché dinámica) | Activa (mitigada con cookies `HttpOnly`) | Migrar a CSP con `nonce` en `src/proxy.ts` (Next.js 16) + `next/script` para Clarity al escalar o antes de auditoría formal. |
| **DT26** | Residuales del hardening XSS de perfil e i18n (`handleSave`, `socials.*` BE, `buildAvatarUrl`, `PROFILE_VALIDATION`, `parsed.href`, `CLARITY_ID`, `renderTextWithStrong`; `#8` `script_votes` cerrado en `D03`) | Media | Baja | Activa (mitigada en capa crítica; `#8` cerrado) | Exponer errores `400` en UI de perfil, validar `socials.*` en BE, validar esquema en `buildAvatarUrl`, alinear `PROFILE_VALIDATION` con `new URL()` y devolver `parsed.href`. |
| **DT27** | Webhook de PayPal apuntando a `solertis-backend.onrender.com` en lugar de `api.solertis.dev` | Baja | Baja | Activa (opcional) | Actualizar la URL del webhook Live en PayPal a `https://api.solertis.dev/api/paypal/webhook` si se migra fuera de Render. |
| **DT28** | Consolidación SQL futura del dashboard público (`get_public_dashboard_cards()` + paginación server-side — Evolución Fase 1A → 1B) | Media | Baja-Media | Planificada a futuro (Fase 1A activa) | Desplegar migración aditiva con RPC `public.get_public_dashboard_cards(p_limit, p_offset)` antes de superar ~150–250 nodos públicos (`414 URI Too Long`). |
| **DT29** | Protección server-side contra contraseñas filtradas (`auth_leaked_password_protection` / HaveIBeenPwned) bloqueada por plan Supabase Free | Media | Baja | Activa (mitigada en cliente con HIBP k-anonymity SHA-1 + fortaleza `>= 8`) | Activar *Prevent use of leaked passwords* en 1 clic al migrar a Supabase Pro (`DT21`) y verificar `get_advisors(security)` = 0. |

---

## 5. Enlaces Relacionados

- [General](General.md): Visión general del sistema.
- [Plan de Optimización Hardware y Embeddings](Recursos_hardware/00_Matriz_Resumen_Hardware.md): Plan macro de optimización de recursos y embeddings.
- [Plan de Reducción de Tráfico en Reposo](Recursos_hardware/06_Supabase_Cloud.md): Sub-plan de reducción de tráfico en reposo a Supabase.
- [D_Componentes_Global](D_Componentes_Global.md) y [D_Componentes_Detallado](D_Componentes_Detallado.md): Arquitectura de componentes (Niveles 1, 2 y 3).
- [D_Despliegue_Global](D_Despliegue_Global.md): Infraestructura de despliegue en producción.
- [D_Entidad_Relacion](D_entidad_Relacion/D_Entidad_Relacion.md): Modelo entidad-relación de 65 tablas reales en `public` (2 vistas materializadas activas + `kpi_monthly_projections`, 58 RPCs invocables).
- [Estado_Proyecto](Estado_Proyecto.md): Reporte general del estado del proyecto.
