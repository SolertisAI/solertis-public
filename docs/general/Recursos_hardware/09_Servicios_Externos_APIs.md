relacionado con
- [D_Componentes_Global](../D_Componentes_Global.md)
- [D_Despliegue_Global](../D_Despliegue_Global.md)
- [D_CU](../D_CU.md)
- [00_Matriz_Resumen_Hardware](00_Matriz_Resumen_Hardware.md)
- [03_Render_Backend_API_Workers](03_Render_Backend_API_Workers.md)
- [01_Cliente_Navegador_Edge](01_Cliente_Navegador_Edge.md)

# Nodo 09: Servicios Externos, APIs de Terceros y Automatización CI

> **Rol en la topología (`D_Componentes.md` / `D_Despliegue_Global.md` / `D_CU.md`):** Conjunto de nodos externos fuera de la infraestructura PaaS propia de Solertis con los que el sistema interactúa vía HTTPS/TLS o SSE: **APIs LLM** (DeepSeek, OpenAI, Gemini, Anthropic), **PayPal REST API v2**, **Servidores MCP Remotos**, **BDs SQL Externas de Clientes** (`sql_source_configs`), **Microsoft Clarity** (telemetría UX en navegador), **Telegram Bot / Webhooks** (`SystemHealthGovernor`), **APIs de Facturación Cloud** (`CU19`) y **GitHub Actions** (`aura-heartbeat.yml`, `uptime-watchdog.yml`).
> **Tipo de nodo:** **Servicios Externos / APIs Multi-Tenant de Terceros** (cuotas por API Key, rate limits externos y latencia de red).

---

## 1. Presupuesto Máximo de Recursos y Margen de Seguridad

Al ser servicios externos de terceros, Solertis **no gestiona su RAM/CPU/Disco físico**, sino **cuotas de llamadas, concurrencia, payloads y timeouts** protegidos por *Circuit Breakers* y presupuestos en Redis:

### Cálculo de Capacidad Útil Máxima (Fórmula de Margen de Seguridad)
- **Paso 1 — Overhead Fijo:** ~**10%** de cuota/tiempo reservado para reintentos (`fetchWithRetry` hasta 3 intentos), handshakes TLS y validación criptográfica (RSA X.509 / CRC-32 en PayPal).
- **Paso 2 — Margen de Seguridad (Nube Elástica / APIs Externas: 30% – 40%, usando 30%):**
  - **Capacidad Útil Máxima:** **70%** de la cuota neta (especialmente crítico en `DAILY_SUBSIDIZED_LLM_MAX_CALLS = 1000`, donde `SystemMetricsCollector` emite alerta preventiva al **80%**).

| Recurso | Presupuesto Bruto (Cuotas Reales Configuradas) | Overhead Fijo (Paso 1: 10%) | Capacidad Neta | Margen de Seguridad (30%) | Capacidad Útil Máxima (70% Neto) |
| :--- | :--- | :--- | :--- | :--- | :--- |
| **RAM / CPU** | Gestionado por cada proveedor externo | — | — | — | Externo |
| **Cuota LLM Subsidiado** | **1,000 llamadas/día** (`DAILY_SUBSIDIZED_LLM_MAX_CALLS=1000`, `ReActInferenceTemplate.js`) *(BYOK ilimitado según clave del usuario)* | 100 reintentos/retries | 900 llamadas/día | 270 llamadas/día | **~630 llamadas/día útiles** *(alerta al 80% = 800)* |
| **Pool BD SQL Externa** | **`max: 5` conexiones** (`PostgreSqlClient.js`), `5,000` filas/tabla (máx. `10,000`) | 1 conexión | 4 conexiones | 1 conexión | **3 – 4 conexiones concurrentes** |
| **Ancho de banda** | **HTTPS 443** (100+ Mbps salientes desde Render/Cliente; payload Express máx. `5 MB`) | 5% TLS | 95 Mbps | 28.5 Mbps | **~66.5 Mbps** |
| **Cuotas de tiempo** | **Máximo operativo / espera por usuario:** | — | — | — | • **LLM APIs:** `fetchWithRetry` 3 intentos (`2s`, `4s`, `6s`), `max_tokens` `2048` (chat) / `4096` (tools), máx. `3` iteraciones ReAct<br/>• **PayPal API v2:** **15,000 ms** OAuth/Orders, **10,000 ms** cert X.509, ventana replay **±5 min**<br/>• **MCP Remotos (`SsrfProtectionProxy`):** **30,000 ms** (`504 TOOL_TIMEOUT`), Circuit Breaker **5 fallos → OPEN 60,000 ms**<br/>• **SQL Externa (`PostgreSqlClient`):** **3,000 ms** connect, **30,000 ms** `statement_timeout`<br/>• **Telegram/Alertas:** **5,000 ms** timeout, cooldown **15 min** (`900,000 ms`) |

---

## 2. Servicios en el Nodo — Valores Promedio (Uso Normal: ~5–15 usuarios concurrentes)

| Servicio | Carga (RPS ) | Réplicas | CPU | RAM Total | Red (Mbps Pico) | Disco | Pool Conexiones DB | [Ordenes_Complejidad_Big_O](Ordenes_Complejidad_Big_O.md) por consulta/usuario |
| :--- | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :--- |
| **LLM APIs (DeepSeek, OpenAI, Gemini, Anthropic)** (`CU02, CU05, CU06, CU08, CU11, CU14`) | 0.3 – 1.5 RPS (SSE + RAGAS/Utility) | Externo | Externo | Externo | 0.5 – 2 Mbps (streams SSE) | 0 MB | HTTPS stateless (`fetchStream` / `fetchWithRetry`) | $O(1)$ rondas ReAct ($\le 3$ iteraciones) por consulta |
| **PayPal REST API v2 (Orders + Webhooks RSA/CRC-32)** (`CU20`) | < 0.05 RPS | Externo | Externo | Externo | < 0.1 Mbps | 0 MB | HTTPS stateless (`AbortSignal 15s`) | $O(1)$ creación/captura + $O(B)$ CRC-32 sobre rawBody |
| **Servidores MCP Remotos (`SsrfProtectionProxy`)** (`CU03, CU07, CU09, CU12`) | 0.1 – 0.5 RPS | Externo | Externo | Externo | < 0.5 Mbps | 0 MB | HTTPS stateless (sin redirects 3xx) | $O(1)$ lookup circuit breaker + AJV validation |
| **BD SQL Externa del Cliente (`sql_source_configs`)** (`CU02`) | < 0.05 RPS (bajo demanda ingesta) | Externo | Externo | Externo | 0.2 – 1 Mbps | 0 MB | `pg.Pool` `max: 5` (desconectado antes de embedding) | $O(R)$ `SELECT` acotado a `5,000` filas/tabla (tope `10,000`) |
| **Microsoft Clarity + Alertas Telegram/Webhook + GitHub Actions** (`CU23, CU24`) | ~0.05 RPS (Clarity) + crons `60m` (`uptime-watchdog.yml` `0 * * * *`) / `24h` (`aura-heartbeat.yml`) | Externo | Externo | Externo | < 0.2 Mbps | 0 MB | HTTPS stateless | $O(1)$ beacons / pings |
| **TOTAL EXTERNOS (Promedio)** | **~0.5 – 2.1 RPS** | **Externo** | **N/A** | **N/A** | **~1.2 – 3.8 Mbps** | **0 MB** | **HTTP stateless + SQL `max: 5`** | — |

---

## 3. Servicios en el Nodo — Valores Pico (100 Usuarios Activos a la Vez)

Con **100 usuarios activos simultáneamente**, el mayor impacto recae sobre las **LLM APIs** (streaming ReAct en `CU08`/`CU11` + jueces en `CU05`/`CU06`) y **Servidores MCP Remotos** (`CU09`/`CU12`).

| Servicio | Carga (RPS ) | Réplicas | CPU | RAM Total | Red (Mbps Pico) | Disco | Pool Conexiones DB | [Ordenes_Complejidad_Big_O](Ordenes_Complejidad_Big_O.md) por consulta/usuario |
| :--- | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :--- |
| **LLM APIs (DeepSeek, OpenAI, Gemini, Anthropic)** (`CU02, CU05, CU06, CU08, CU11, CU14`) | **12 – 30 RPS** (hasta 40–60 streams SSE activos; tope subsidiado `1,000/día`) | Externo | Externo | Externo | **15 – 35 Mbps** (SSE streams concurrentes) | 0 MB | 30–60 sockets HTTPS concurrentes | $O(1)$ rondas ReAct ($\le 3$) + $O(T)$ tool calls |
| **PayPal REST API v2 (Orders + Webhooks)** (`CU20`) | 0.2 – 1 RPS | Externo | Externo | Externo | < 0.5 Mbps | 0 MB | 1–3 sockets HTTPS + lock `inFlightOrders` | $O(1)$ idempotente (`atomic_claim_paypal_order`) |
| **Servidores MCP Remotos (`SsrfProtectionProxy`)** (`CU09, CU12`) | **3 – 10 RPS** (acotado por rate limit 10–60 RPM) | Externo | Externo | Externo | 2 – 8 Mbps | 0 MB | 5–15 sockets HTTPS (protegidos por Circuit Breaker) | $O(1)$ validación + timeout duro `30s` |
| **BD SQL Externa del Cliente (`sql_source_configs`)** (`CU02`) | 0.2 – 1 RPS (1 job secuencial en `JobQueueService`) | Externo | Externo | Externo | 2 – 6 Mbps | 0 MB | `pg.Pool` `max: 5` (1 ingesta SQL a la vez) | $O(R)$ (`LIMIT <= 10,000`) |
| **Microsoft Clarity + Telegram/Webhook + GitHub Actions** (`CU23, CU24`) | **20 – 50 RPS** beacons Clarity + alertas cooldown 15m | Externo | Externo | Externo | < 1 Mbps | 0 MB | HTTPS stateless | $O(1)$ |
| **TOTAL EXTERNOS (Pico 100 Usuarios)** | **~35 – 92 RPS** | **Externo** | **N/A** | **N/A** | **~20 – 50 Mbps** | **0 MB** | **~36 – 83 sockets HTTPS + SQL `max: 5`** | — |

### Veredicto de Capacidad (Realidad Actual)
- **Cuello de botella financiero/cuota (`ReActInferenceTemplate.js`):** Con 100 usuarios activos haciendo 10 consultas cada uno en RAGs oficiales (`aura_personal` sin BYOK), el presupuesto subsidiado de **`1,000` llamadas/día (`DAILY_SUBSIDIZED_LLM_MAX_CALLS`) se agota en minutos**, devolviendo HTTP `429 SUBSIDIZED_LLM_DAILY_LIMIT` (los usuarios con BYOK no se ven afectados).
- **Resiliencia:** `SsrfProtectionProxy` (circuit breaker 5 fallos / 60s + timeout 30s + reembolso automático `atomic_mcp_refund`) y `PayPalPaymentProcessor` (idempotencia multicapa) aíslan correctamente fallos de terceros.
