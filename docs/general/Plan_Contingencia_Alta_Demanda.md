relacionado con
- [General](General.md)
- [D_Despliegue_Global](D_Despliegue_Global.md)
- [D_Componentes_Global](D_Componentes_Global.md)
- [D_Componentes_Detallado](D_Componentes_Detallado.md)
- [Deudas_Tecnicas](Deudas_Tecnicas.md)
- [Estado_Proyecto](Estado_Proyecto.md)

# Plan de Contingencia, Alta Demanda y Respuesta Rápida ante Tráfico Masivo — Solertis

> **Propósito:** Guía operativa ("Runbook de Emergencia") y plan técnico preventivo diseñado específicamente sobre la arquitectura real de **Solertis** (**Vercel + Render + Supabase + Upstash Redis + Neo4j AuraDB Free `<NEO4J_AURA_INSTANCE_ID>` + Neo4j Community Docker + DeepSeek**), para **absorber picos súbitos de tráfico sin caída de servicios y reaccionar en menos de 5 minutos**.

---

## 1. Radiografía Real: ¿Qué se Satura Primero en Solertis y Por Qué?

A partir de la auditoría directa del código en `prototipo/backend/` y `prototipo/frontend/` y de `render.yaml`, este es el **orden exacto en que los componentes actuales alcanzarán su límite** ante una avalancha de usuarios:

| Orden de Fallo | Servicio / Componente Actual | Límite Físico Actual | Causa Raíz Exacta en el Código | Síntoma Visible |
| :---: | :--- | :--- | :--- | :--- |
| **1º (Crítico)** | **`solertis-backend` en Render (`plan: starter`)** | **512 MB RAM / 0.5 vCPU** (`render.yaml:7`) | El modelo ONNX local `Xenova/multilingual-e5-small` (`384d`) para los 4 RAGs oficiales + Express + `JobQueueService` (`1s` poll) + `RagSyncOutboxWorker` corren en el **mismo proceso**. 2 o 3 ingestas simultáneas junto a streams SSE superan los 512 MB. | Reinicios por **`OOMKilled` (502 Bad Gateway)** en `api.solertis.dev` y corte de streams SSE de chat. |
| **2º (Crítico)** | **Upstash Redis (Tier Free)** | **500k comandos/mes** *(o 10k/día en planes legacy)* | Históricamente cada request ejecutaba entre `3` y `10` comandos Redis. Tras la **Fase 2B** (micro-caché L1 `10s` allowlist `1,000` entradas / `<= 256 KB` con kill-switch `REDIS_L1_TTL_MS=0`, Lua dual `incrementDualWindow` en `1 RTT` y throttle adaptativo `touchSession`), el promedio baja a **`~0.4–1.5 cmds/req`**, extendiendo **4×–8×** la cuota gratuita; aun así, un pico viral sostenido puede agotarla. | Logs `[RateLimiter] Falló Redis... recurriendo a memoria local`; pérdida de caché compartida de embeddings/contexto, multiplicando la carga sobre Neo4j. |
| **3º (Alto)** | **Supabase Auth (`GoTrue`) + Polling de Notificaciones** | Rate limit GoTrue + Pool Supavisor | `useNotifications.ts` hace polling cada **30 s** por pestaña abierta. Con 1,000 pestañas abiertas son ~33 req/s verificando JWT contra Auth y consultando `notifications`. | Respuestas `429` o latencia > 2s en login y carga inicial. |
| **4º (Alto)** | **Neo4j AuraDB Free (`<NEO4J_AURA_INSTANCE_ID>` — `aura_personal`)** | **~50–100 conexiones Bolt** / CPU compartida | `Neo4jHelper.js:36-37` ya acota el pool a `20` sockets (`acquisitionTimeout=10000`), pero `vectorSearch()` aún no pasa `{ timeout }` y si se escalan réplicas o caduca la caché de `120s` (`CONTEXT_CACHE_TTL_SEC`), suben las lecturas HNSW concurrentes. | Errores `Connection acquisition timed out` o `503` al consultar `/r/ciberseguridad` y los otros 3 RAGs oficiales. |
| **5º (Alto)** | **Docker `solertis-neo4j-community` (`plan: standard`)** | **2 GB RAM** (`heap_initial=512m`, `heap_max=768m`, `pagecache=450m`) + **10 GB Disco** | Si decenas de usuarios suben PDFs/JSONs al mismo tiempo en el tier gratuito (`DT15`), las transacciones `UNWIND` compiten por los `768m` de heap JVM con las lecturas. | Queries abortadas a los `15s` (`NEO4J_db_transaction_timeout=15s`) y lentitud en RAGs comunitarios. |
| **6º (Medio-Alto)** | **Cuota y Saldo de `DEEPSEEK_API_KEY`** | RPM/TPM del proveedor + saldo prepago | Los 4 RAGs oficiales en `aura_personal` usan la key de plataforma (`maxPerRag = 120/min` → hasta `480 llamadas/min` entre los 4 RAGs). | Error `429` upstream del LLM o agotamiento rápido de saldo en DeepSeek. |

---

## 2. Flujo de Contención y Niveles de Respuesta (Arquitectura de Emergencia)

```mermaid
flowchart TD
    Traffic["Pico Súbito de Usuarios / Viralización"] --> EdgeCDN["Capa 0: Vercel Edge CDN + WAF<br/>Absorbe 100% de assets estáticos y SSR ligero"]
    EdgeCDN --> RedisShield["Capa 1: Escudo Redis (ragTenantProtection)<br/>• Rate Limit (rag_id + IP: 20/min, Nodo: 120/min)<br/>• Caché Embeddings (1h) + Caché Contexto RAG"]

    RedisShield -- "Cache HIT (80-90% en preguntas repetidas)" --> FastResp["Respuesta Rápida sin tocar Neo4j ni ONNX"]
    RedisShield -- "Cache MISS" --> Decision{"¿Nivel de Saturación?"}

    Decision -- "Nivel 1: Tráfico Alto Controlado" --> ScaleUp["Acción 1 (2 min): Escalar Verticalmente Render<br/>solertis-backend: Starter (512MB) ➔ Standard (2GB) / Pro (4GB)<br/>(1 sola réplica evita DT12 Sticky Sessions MCP)"]

    Decision -- "Nivel 2: Ingestas Saturando RAM/Neo4j" --> HardCap["Acción 2 (30 seg): Freno de Mano Ingestas<br/>COMMUNITY_HARD_CAP_RATIO = 0.0 en Render<br/>➔ Dispara Modal Waitlist (503) · Lecturas siguen 100% ON"]

    Decision -- "Nivel 3: Emergencia Extrema (>1,500 conc.)" --> SplitArch["Acción 3 (10 min): Aislar Cómputo y Datos<br/>• Separar Worker Background de la API HTTP<br/>• Upgrade 1-clic AuraDB Free <NEO4J_AURA_INSTANCE_ID> ➔ Aura Pro<br/>• Migrar render_community a VPS NVMe (DT15)"]
```

---

## 3. Playbook de Emergencia ("Qué Hacer en los Primeros 5 Minutos")

Si detectas lentitud extrema, alertas `502/503` o un pico viral en tiempo real, ejecuta **exactamente en este orden** (no requiere programar ni hacer deploy de código):

### Minuto 0–1: Diagnóstico Rápido en Terminal (30 segundos)
Ejecutar desde `<REPO_ROOT>`:

```bash
# 1. Salud y latencia de la API en producción
curl -sS -w "\nHTTP:%{http_code} TIME:%{time_total}s\n" https://api.solertis.dev/health

# 2. Ver si hay cuello de botella en colas asíncronas (job_queue y rag_sync_outbox)
./scripts/supabase.sh sql "SELECT status, count(*) FROM public.job_queue GROUP BY status;"
./scripts/supabase.sh sql "SELECT status, count(*) FROM public.rag_sync_outbox GROUP BY status;"

# 3. Verificar conectividad de escritura en Neo4j AuraDB (<NEO4J_AURA_INSTANCE_ID> — ejecuta MERGE Heartbeat)
cd backend && npm run aura:heartbeat
```

### Minuto 1–2: Activar el "Freno de Mano" de Escrituras (`Waitlist` Instantánea)
Si los usuarios están creando muchos RAGs gratuitos o subiendo archivos pesados y saturando CPU/RAM:
1. **Vía instantánea (0 reinicios):** Invocar `POST /api/admin/watchdog/override` con `{ "state": "CRITICAL" }` (sesión Admin AAL2) para congelar ingestas gratuitas en caliente.
2. **Vía variable de entorno en Render Dashboard → `solertis-backend` → Environment:** Cambiar **`COMMUNITY_HARD_CAP_RATIO`** de `0.85` a **`0.0`** *(requiere desplegar primero el fix `Number.isFinite` en `CommunityQuotaAndHardCapGuard.js:29,43`, ya que `0 || 0.85` en JS devolvía `0.85`; mientras tanto usar `0.0001` o el endpoint override).*
3. **Efecto inmediato (`CommunityQuotaAndHardCapGuard.js`):**
   - **Cero caída:** Todos los RAGs existentes (incluidos los 4 oficiales `/r/ciberseguridad`, `/r/jurisprudencia-tecnologica`, `/r/proteccion-de-datos`, `/r/inteligencia-militar`) **siguen respondiendo lecturas y chats al 100%**.
   - Toda nueva creación/ingesta gratuita recibe `503 COMMUNITY_CAPACITY_WAITLIST` y el frontend abre automáticamente el **formulario de Lista de Espera (`community_rag_waitlist`)**, capturando los emails de los interesados sin perder leads.

### Minuto 2–3: Escalamiento Vertical Inmediato en Render (Evitando `OOMKilled` y `DT12`)
> [!IMPORTANT]
> **Regla de Oro en Solertis:** Escalar **verticalmente primero** (más RAM/CPU en **1 instancia**) antes que horizontalmente (múltiples instancias). Así eliminas el riesgo de `OOMKilled` por ONNX (`512 MB` → `2 GB / 4 GB`) **sin activar el problema de Sticky Sessions SSE de MCP (`DT12`)** ni multiplicar pools de conexiones hacia Neo4j.

1. En **Render Dashboard → `solertis-backend` → Settings → Instance Type**:
   - Subir de **`Starter` ($7/mes · 512 MB · 0.5 CPU)** a **`Standard` ($25/mes · 2 GB RAM · 1 CPU)** o **`Pro` ($85/mes · 4 GB RAM · 2 CPU)**. *(Render cobra por segundo prorrateado: tener `Pro` encendido durante 48 horas de pico viral cuesta ~$5.60 USD).*
2. Si `solertis-neo4j-community` también supera el 80% de RAM:
   - Subir `solertis-neo4j-community` a **`Pro` (4 GB RAM)** y ajustar sus 3 variables en Render:
     - `NEO4J_server_memory_heap_initial__size=1g`
     - `NEO4J_server_memory_heap_max__size=1500m`
     - `NEO4J_server_memory_pagecache_size=1200m`

### Minuto 3–5: Blindar Redis, AuraDB y Presupuesto de DeepSeek
1. **Upstash Redis (`console.upstash.com`):**
   - Habilitar **Pay-As-You-Go** con **`Max Budget = $10 USD`** y verificar **`Eviction = ON`** (`allkeys-lru`). Con `$0.20` por cada `100,000` comandos adicionales, por menos de `$2 USD` evitas quedarte sin rate-limiting distribuido ni caché de embeddings.
2. **Neo4j AuraDB (`console.neo4j.io` — Instancia `<NEO4J_AURA_INSTANCE_ID>`):**
   - Si las lecturas sobre los 4 RAGs oficiales saturan AuraDB Free, hacer clic en **Upgrade to AuraDB Professional** sobre la misma instancia `<NEO4J_AURA_INSTANCE_ID>`. **No cambia la URI `neo4j+s://<NEO4J_AURA_INSTANCE_ID>.databases.neo4j.io` ni requiere re-ingestar nada**, y se factura por hora.
3. **Vercel Security / Firewall (Si el pico proviene de bots o scraping):**
   - En **Vercel Dashboard → Project → Firewall → Enable Attack Challenge Mode** (o añadir regla Rate Limit en `/api/*` y `/r/*`).
4. **DeepSeek Platform API (`platform.deepseek.com`):**
   - Fijar alerta/límite mensual de gasto para que una ráfaga en los 4 RAGs oficiales nunca exceda el presupuesto previsto.

---

## 4. Escalamiento Nivel 3 (Si el Tráfico Supera > 1,500 Usuarios Concurrentes Sostenidos)

Si el crecimiento se sostiene durante días y el escalamiento vertical de 5 minutos necesita pasar a arquitectura desacoplada:

### 4.1 Separar los Workers Pesados del Servidor HTTP/SSE
Actualmente `backend/index.js` arranca tanto la API HTTP/SSE como `JobQueueService`, `RagSyncOutboxWorker` y los crons. En alta carga, la ingesta compite por CPU con el chat:
- **Acción:** Introducir la variable `RUN_BACKGROUND_WORKERS` (`true` por defecto) en `backend/index.js` **junto con estado de control compartido en Redis** (prerequisito obligatorio para que `SystemHealthGovernor` / `JobQueueService.pause()`, `CommunityQuotaAndHardCapGuard.runtimeEmergencyFreeze` y `AdaptivePollScheduler.wake()` no queden desincronizados entre el proceso Web y el Worker):
  - En el Web Service `solertis-backend`: `RUN_BACKGROUND_WORKERS=false` (100% CPU/RAM dedicada a responder HTTP y streams SSE).
  - Crear en Render un **Background Worker** (`solertis-workers`) apuntando al mismo repo con `RUN_BACKGROUND_WORKERS=true` (procesa `job_queue`, `rag_sync_outbox`, `financial_events_outbox` y evaluaciones RAGAS sin tocar la latencia del usuario).

### 4.2 Escalar Horizontalmente a $\ge 2$ Réplicas en Render
Cuando se necesiten 2 o más réplicas de `solertis-backend`:
1. Activar **Session Affinity / Sticky Sessions** si hay tráfico activo en `/mcp/rags/:ragId` (`DT12`). Los endpoints `/api/r/:slug/query`, `/api/rags/:id/chat` y `/v1/chat/completions` ya funcionan horizontalmente gracias a Upstash Redis.
2. Limitar el pool Bolt por réplica (`NEO4J_MAX_POOL_SIZE=25`) para que `N` réplicas no excedan las conexiones máximas de Neo4j.

### 4.3 Desacoplar `render_community` a un VPS Dedicado (`DT15`)
Si el contenedor compartido en Render queda corto de IOPS/RAM:
1. Provisionar un VPS Linux con Docker (ej. Hetzner Cloud CPX31/CCX23 — 8 a 16 GB RAM NVMe en `us-west` o `us-east`, firewall cerrado aceptando `7687` solo desde las IPs salientes de Render o vía Tailscale/WireGuard).
2. Desplegar el mismo `prototipo/deploy/neo4j-community/Dockerfile` ajustando `heap_max=4g` y `pagecache=6g`.
3. Actualizar únicamente `COMMUNITY_NEO4J_URI` en `solertis-backend`. Gracias a `Neo4jTenantRouter`, **ninguna URL pública `/r/<slug>` cambia**.

---

## 5. Mejoras Preventivas Recomendadas en Código ("Checklist Pre-Lanzamiento Masivo")

Antes de hacer un lanzamiento fuerte en prensa, redes o comunidades, aplicar estos **6 micro-ajustes quirúrgicos** multiplica por **5x** la resistencia del stack actual sin aumentar costos fijos:

| Prioridad | Archivo Real | Ajuste Preventivo | Impacto Directo |
| :---: | :--- | :--- | :--- |
| **P0** | `render.yaml:7` | Pasar `solertis-backend` de `starter` (512 MB) a `standard` (2 GB) el día del lanzamiento. | Elimina el riesgo #1 de `OOMKilled` al ejecutar embeddings ONNX `384d` en servidor. |
| **P0** | `backend/services/Neo4jHelper.js:568-731` | Añadir deadline compartido `{ timeout: 8000 }` en `vectorSearch()` + caché `SHOW INDEXES` (el pool ya está acotado a `20` sockets / `10000 ms` en `L36-37`). | Impide que un pico de requests o el fallback coseno $O(N \cdot d)$ sature los 20 sockets Bolt de AuraDB Free (`<NEO4J_AURA_INSTANCE_ID>`). |
| **P1** | `backend/middleware/ragTenantProtection.js:17` | Hacer configurables por entorno `RAG_CONTEXT_CACHE_TTL_SEC` (subir de `120s` a `1800s` en lanzamientos), `RAG_RL_MAX_PER_IP` y `RAG_RL_MAX_PER_NODE`. | Permite endurecer rate-limits y multiplicar por 15x la duración de caché en caliente desde Render sin hacer redeploy. |
| **P1** | `backend/index.js` | Añadir switch `EMERGENCY_READ_ONLY=true` (bloquea mutaciones pesadas no críticas devolviendo mensaje amigable) y `RUN_BACKGROUND_WORKERS=true\|false` (con estado de control compartido en Redis). | Permite aislar workers o activar modo solo-lectura en 10 segundos durante un incidente. |
| **P1** | `backend/lib/authHelpers.js` | *(Opcional tras subir `useNotifications` a 90–120s)* Cachear en memoria/Redis `<= 30s` (acotado a `jwt.exp - now`) el resultado de `supabase.auth.getUser(sha256(token))`, **excluyendo estrictamente `AdminAuthProxy` (`/api/admin/*`, pagos/MFA AAL2)** e invalidando en `DELETE /api/auth/session` y `DeleteAccountGdprCommand`. | Reduce las llamadas hacia Supabase GoTrue sin comprometer revocación administrativa AAL2 ni borrado GDPR. |
| **P2** | `frontend/src/hooks/useNotifications.ts` | Pausar el intervalo de 30s cuando la pestaña está en segundo plano (`document.hidden`) y duplicar el intervalo (`60s` → `120s`) si el backend responde `429` o `503`. | Evita que miles de pestañas inactivas bombardeen gratuitamente el backend durante un pico viral. |
| **Activo (2B)** | `backend/lib/redisCache.js` | Micro-caché **L1 en RAM** (`10s`, allowlist `1,000` entradas / `<= 256 KB`), kill-switch en caliente **`REDIS_L1_TTL_MS=0`** (sin redeploy), y script Lua dual `incrementDualWindow` (`1 RTT`). | Reduce consumo Redis de `3–10` a `~0.4–1.5 cmds/req` y protege RAM (`~1–3 MB` acotados). |

---

## 6. Presupuesto Estimado de Contingencia (Costo Real de Absorber un Pico Viral de 72 Horas)

Para tomar decisiones rápidas sin incertidumbre financiera, este es el costo real prorrateado de activar todas las palancas durante **3 días completos de tráfico viral intenso**:

| Recurso Escalado Temporalmente | Cambio Aplicado | Costo Mensual Lista | Costo Real por 72 Horas (Prorrateado) |
| :--- | :--- | :---: | :---: |
| **Render `solertis-backend`** | `Starter` (512 MB) ➔ `Pro` (4 GB RAM / 2 vCPU) | $85 / mes | **~$8.50 USD** |
| **Render `solertis-neo4j-community`** | `Standard` (2 GB) ➔ `Pro` (4 GB RAM / 2 vCPU) | $85 / mes | **~$8.50 USD** |
| **Upstash Redis Pay-As-You-Go** | +1,500,000 comandos extra sobre el tier gratuito | $0.20 / 100k cmds | **~$3.00 USD** |
| **Neo4j AuraDB (`<NEO4J_AURA_INSTANCE_ID>`)** | `Free` ➔ `AuraDB Professional` (1 GB dedicado, por hora) | ~$65 / mes ($0.09/h) | **~$6.50 USD** |
| **DeepSeek API (4 RAGs oficiales)** | ~10,000 consultas cacheadas al 70% (~3,000 llamadas LLM reales) | Por tokens (`deepseek-chat`) | **~$1.50 – $3.00 USD** |
| **TOTAL CONTINGENCIA 72H** | **Stack completo blindado sin caídas** | — | **~$28 – $30 USD totales** |

---

## 7. Checklist Post-Emergencia (Vuelta a la Normalidad)

Una vez estabilizado el tráfico:
1. Revisar filas en `dead_letter` en Supabase (`rag_sync_outbox` y `financial_events_outbox`) para reprocesar cualquier ingesta o evento diferido.
2. Restaurar `COMMUNITY_HARD_CAP_RATIO=0.85` (o volver `POST /api/admin/watchdog/override` a `AUTO`) e invitar por lotes a los usuarios registrados en `public.community_rag_waitlist`.
3. Redimensionar instancias de Render / AuraDB si el tráfico base volvió a niveles normales, o ejecutar la migración planificada de `render_community` a VPS dedicado (**[Deudas_Tecnicas](Deudas_Tecnicas.md) DT15**).

---

## 8. Capa de Autoprotección Autónoma ($0) — `SystemHealthGovernor` y Alertas Telegram

Antes de requerir intervención manual o escalar planes pagos, el backend incluye un **sistema autónomo de costo $0 y cero dependencias npm nuevas** (`backend/services/monitoring/`), basado en los patrones GoF **State** y **Observer**:

### 8.1 Sensores Internos Livianos (`SystemMetricsCollector.js`)
- **Cada 15 segundos (< 1 ms CPU):** mide memoria RSS contra `CONTAINER_MEMORY_LIMIT_MB` (default `512` MB), latencia p95 del Event Loop (`perf_hooks.monitorEventLoopDelay`), requests en vuelo, streams SSE activos y errores `5xx`/`429` en ventana móvil de 60s.
- **Cada 60 segundos:** consulta 6 conteos `pending` y `dead_letter` (consolidables en 1 RPC `get_queue_health_counts()` según [Plan de Reducción de Tráfico en Reposo](Recursos_hardware/06_Supabase_Cloud.md)) en `job_queue`, `rag_sync_outbox` y `financial_events_outbox` usando exclusivamente `.select('id', { count: 'exact', head: true })` (`0` `SELECT *`), estado de conexión de `redisCache`, último `auraHeartbeatCron.lastStatus` y consumo diario de `DEEPSEEK_API_KEY`.

### 8.2 Máquina de Estados Autónoma con Histéresis (`SystemHealthGovernor.js` — GoF State)

| Estado | Umbral de Disparo | Acciones Autónomas Ejecutadas ($0) | Recuperación (Histéresis) |
| :--- | :--- | :--- | :--- |
| **`NORMAL`** | RSS `< 72%` (`< 368 MB`), Event Loop `p95 < 120 ms`, `5xx/min < 5` | Operación estándar: `JobQueueService` activo, caché contexto `120s`, rate-limit `20/min` IP / `120/min` RAG. | Estado base. |
| **`ELEVATED`** *(Preventivo)* | RSS `72%–84%` **O** Event Loop `p95 > 150 ms` **O** `job_queue.pending > 20` | Estira `CONTEXT_CACHE_TTL_SEC` a **`1200s` (20 min)**, endurece rate-limit a **`10/min` IP y `60/min` RAG**, pospone `ContinuousLearningCron` y `AnalyticsAggregator`, y **solo en ascenso `NORMAL → ELEVATED` por presión RSS (`>= 72%` o `/RSS=/i`)** ejecuta `_runMemoryReliefHooks()` (`releaseEdgePipelines`, async seguro con `.catch`). No dispara hooks de memoria en `CRITICAL → ELEVATED` ni por `job_queue.pending > 20` / `EventLoop p95`. | **5 minutos continuos** por debajo de umbrales `NORMAL`. |
| **`CRITICAL`** *(Anti-OOM)* | RSS `>= 85%` (`>= 435 MB`) **O** Event Loop `p95 > 350 ms` **O** `5xx/min >= 15` | 1) `JobQueueService.pause()` en caliente (sin matar el job en curso; trabajos seguros en PostgreSQL).<br/>2) `CommunityQuotaAndHardCapGuard.setRuntimeEmergencyFreeze(true)` (`503 COMMUNITY_CAPACITY_WAITLIST` solo en ingestas gratuitas; **100% de lecturas y chats siguen activos**).<br/>3) Caché contexto **`3600s` (1h)** + rate-limit anónimo **`6/min` IP**.<br/>4) Limpieza de cachés en memoria (`clearMemoryRateLimits`) + `_runMemoryReliefHooks()` (`releaseEdgePipelines` async seguro) + `global.gc()` si existe. | **5 minutos continuos** fuera de zona crítica (vuelve a `ELEVATED` o `NORMAL` automáticamente). |

#### 8.2.1 Mitigación Preventiva de Memoria ONNX Nativa en Instancias de 512 MB (Plan Maestro v3 — M1)
Para controlar el consumo nativo C++ de `onnxruntime-node` (`Xenova/multilingual-e5-small`) y reducir drásticamente el riesgo de `OOMKilled` antes de escalar plan:
- **Control de hilos nativos ONNX (`EDGE_AI_ONNX_THREADS=1`):** `LLMHelper.js` pasa `session_options: { intraOpNumThreads: threads, interOpNumThreads: 1 }` al instanciar el pipeline de `@huggingface/transformers`, evitando la creación de múltiples pools de hilos nativos en contenedores de `0.5 vCPU`.
- **Ciclo de vida seguro con TTL (`acquireEdgePipeline` + `EDGE_AI_PIPELINE_TTL_MS=300000`):** Cada entrada del caché de pipelines incrementa `entry.inFlight++` **sincrónicamente antes del `await entry.promise`** (cerrando la ventana de carrera durante los 1–3 s de carga inicial) y ejecuta un `dispose()` **idempotente** (`entry.disposed`) únicamente cuando `inFlight === 0` (al expirar el TTL de 5 min con `.unref?.()` o al finalizar el `release()` en `finally`).
- **Hook preventivo en `SystemHealthGovernor` (`releaseEdgePipelines`):** `backend/index.js` registra `LLMHelper.releaseEdgePipelines()` vía `systemHealthGovernor.registerMemoryCleanupHook(...)`. `_runMemoryReliefHooks()` soporta promesas con `.catch(...)` para evitar *unhandled rejections* y se activa en `NORMAL → ELEVATED` por RSS (`>= 72%` o `/RSS=/i`) y en `CRITICAL`.
- **Control de arenas `glibc` (`MALLOC_ARENA_MAX=2`):** Configurar `MALLOC_ARENA_MAX=2` en el entorno Linux de Render para limitar la fragmentación de memoria nativa retenida por `malloc` tras liberar sesiones ONNX.
- **Separación de Background Worker en 512 MB:** En instancias `Starter` (512 MB) con ingestas o evaluaciones RAGAS recurrentes, se recomienda separar un **Background Worker** dedicado (`RUN_BACKGROUND_WORKERS=false` en el Web Service HTTP/SSE y `RUN_BACKGROUND_WORKERS=true` en `solertis-workers`, ver §4.1) para aislar la memoria de embeddings de la latencia de chat.

- **Freno Financiero Independiente (`LLM_BUDGET_GUARD` en `ReActInferenceTemplate.js`):** cuenta en Redis (`guard:llm:daily_subsidized_calls:YYYY-MM-DD`, TTL 26h) las llamadas con `DEEPSEEK_API_KEY` sobre RAGs `aura_personal` frente a `DAILY_SUBSIDIZED_LLM_MAX_CALLS` (default `1000`). Al alcanzar el 100%, rechaza únicamente consultas sin BYOK con `429 SUBSIDIZED_LLM_DAILY_LIMIT` invitando al usuario a usar su propia API key, protegiendo al 100% el saldo del creador.

### 8.3 Alertas Gratuitas (`AlertDispatcher.js` — GoF Observer) y Dead-Man's Switch Externo
- **Alertas push gratuitas:** despacha vía `fetch` nativo (timeout 5s, *fail-safe*) a **Telegram Bot API** (`TELEGRAM_BOT_TOKEN` + `TELEGRAM_CHAT_ID`) y/o Webhook genérico Discord/Slack (`ALERT_WEBHOOK_URL`), con **cooldown anti-spam de 15 minutos** por clave de incidente (`ALERT_COOLDOWN_MS=900000`) y registro en `public.audit_logs` (`SYSTEM_GOVERNOR_TRANSITION`).
- **Observabilidad:**
  - `GET /health`: expone `systemState` (`NORMAL | ELEVATED | CRITICAL`) sin datos sensibles.
  - `GET /api/admin/watchdog`, `POST /api/admin/watchdog/override` (`NORMAL|ELEVATED|CRITICAL|AUTO`) y `POST /api/admin/watchdog/test-alert`: protegidos detrás de `AdminAuthProxy` (JWT + RBAC + MFA AAL2).
- **Monitor externo si Render cae por completo (`.github/workflows/uptime-watchdog.yml`):** cron en GitHub Actions (planificado cada 60 min `0 * * * *` para proteger los 2,000 min/mes Free; ver DT20) que consulta `https://api.solertis.dev/health`; si falla 2 veces consecutivas (retry a los 20s), envía alerta directa a Telegram avisando que el backend no responde.

### 8.4 Guía de 3 Pasos para Crear el Bot de Alertas en `@BotFather` (Telegram — $0)
1. **Crear el bot y obtener `TELEGRAM_BOT_TOKEN`:**
   - Abrir Telegram, buscar a **`@BotFather`** (verificado), enviar `/newbot`, elegir un nombre (ej. `Solertis Watchdog`) y un username terminado en `bot` (ej. `solertis_watchdog_bot`). Copiar el **HTTP API Token** entregado por `@BotFather`.
2. **Obtener tu `TELEGRAM_CHAT_ID`:**
   - Abrir un chat con tu nuevo bot y enviar `/start` (o cualquier mensaje como `hola`).
   - Ejecutar en tu navegador o terminal: `curl -s "https://api.telegram.org/bot<TU_TOKEN>/getUpdates"` y copiar el número de `"chat":{"id": 123456789}` (o usar `@userinfobot`).
3. **Configurar los secretos y probar:**
   - Cargar `TELEGRAM_BOT_TOKEN` y `TELEGRAM_CHAT_ID` en **Render Dashboard → `solertis-backend` → Environment** y en **GitHub Repo → Settings → Secrets and variables → Actions** (para `uptime-watchdog.yml`).
   - Verificar la entrega inmediata invocando `POST /api/admin/watchdog/test-alert` con sesión administrativa AAL2.
