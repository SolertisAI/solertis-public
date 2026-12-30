relacionado con
- [D_Componentes_Global](../D_Componentes_Global.md)
- [D_Despliegue_Global](../D_Despliegue_Global.md)
- [D_Entidad_Relacion](../D_entidad_Relacion/D_Entidad_Relacion.md)
- [00_Matriz_Resumen_Hardware](00_Matriz_Resumen_Hardware.md)
- [03_Render_Backend_API_Workers](03_Render_Backend_API_Workers.md)

# Nodo 06: Supabase Managed Cloud (PostgreSQL 17.6 + Supavisor + Auth + Storage + Vault KMS)

> **Rol en la topología (`D_Componentes.md` / `D_Despliegue_Global.md`):** Persistencia relacional transaccional (**PostgreSQL 17.6**: **65 tablas reales en `public`** [58 con `CREATE TABLE` + 7 preexistentes] + **2 vistas materializadas activas en producción** [`mv_monthly_revenue`, `mv_monthly_kpis_by_type`, más la tabla `kpi_monthly_projections`], 100% RLS, **58 RPCs invocables** + 4 funciones trigger), **Supavisor Connection Pooler** (Transaction Mode), **Supabase Vault KMS** (`supabase_vault` + `encryption_key_registry` con DEKs `v1:...`), **Supabase Auth** (GoTrue JWT + MFA TOTP AAL2), **Supabase Storage** (avatares $\le 2$ MB y notebooks `.ipynb`), más las colas transaccionales (`job_queue`, `rag_sync_outbox`, `financial_events_outbox`) leídas por `solertis-backend` mediante `FOR UPDATE SKIP LOCKED`.
> **Conexión real (`prototipo/backend/lib/supabase.js`):** El backend se conecta exclusivamente vía **`@supabase/supabase-js` (`^2.108.2`)** sobre HTTPS/PostgREST (`service_role`, `persistSession: false`, `fetchWithRetry` 2 reintentos ante `EAI_AGAIN`), **sin** `pg.Pool` propio hacia la BD principal.
> **Plan actual (`deployment_guide.md:126`):** **Supabase Free** (micro-instancia dedicada **1 GB RAM / 2 vCPU compartidos ARM / 500 MB DB / 1 GB Storage / 5 GB Egress**; escalable a Pro 8 GB DB / 250 GB egress).
> **Tipo de nodo:** **Servidor Único Administrado / PaaS Fijo** (instancia PostgreSQL única en Free tier).

---

## 1. Presupuesto Máximo de Recursos y Margen de Seguridad

### Cálculo de Capacidad Útil Máxima (Fórmula de Margen de Seguridad)
- **Paso 1 — Overhead Fijo (PostgreSQL shared_buffers/OS + PostgREST + GoTrue + Supavisor):**
  - En instancias pequeñas administradas (1 GB RAM / 2 vCPU compartidos), el kernel Linux + daemon PostgreSQL + PostgREST + GoTrue consumen ~**250 MB** (25%, o 15% mínimo en servidores dedicados) y **0.5 vCPU**.
- **Paso 2 — Margen de Seguridad (Servidor Único / Fijo: 25% – 30%, usando 25%):**
  - **Capacidad Útil Máxima:** **75%** de la capacidad neta (evita saturación de Supavisor, *disk I/O throttling* y pausa automática del proyecto Free al superar 500 MB de BD).

| Recurso | Presupuesto Bruto (Supabase Free) | Overhead Fijo (Paso 1) | Capacidad Neta | Margen de Seguridad (25%) | Capacidad Útil Máxima (75% Neto) |
| :--- | :--- | :--- | :--- | :--- | :--- |
| **RAM** | **1,024 MB** (micro-instancia Free) | 250 MB (Linux + PG + PostgREST + GoTrue) | 774 MB | 194 MB | **~580 MB útiles** para buffers/queries |
| **vCPU** | **2 vCPU compartidos** (burstable ARM) | 0.50 vCPU | 1.50 vCPU | 0.38 vCPU | **~1.12 vCPU** |
| **Disco** | **500 MB** PostgreSQL + **1 GB** Storage | 75 MB (catálogo PG/WAL/índices sistema) | 425 MB PG | 106 MB PG | **~319 MB BD útiles** + **~750 MB Storage** |
| **Ancho de banda** | **5 GB/mes** Egress (Free) *(~100 Mbps enlace)* | 0.5 GB | 4.5 GB | 1.1 GB | **~3.4 GB/mes** Egress |
| **Cuotas de tiempo** | **Máximo operativo / espera por usuario:** | — | — | — | • PostgREST / RPC timeout por defecto: **3–8 s** (anon/authenticated), mayor en `service_role`<br/>• `fetchWithRetry` (`supabase.js`): máx. 2 reintentos (`500 ms`, `1000 ms`)<br/>• `AuthContext.tsx` `getSession()`: **8,000 ms**<br/>• `JobQueueService` Lock TTL: **300,000 ms** (5 min) / Outbox Lock: **120,000 ms** (2 min)<br/>• `KeyVaultService` auto-refresh DEKs: cada **300,000 ms** (5 min) |

---

## 2. Servicios en el Nodo — Valores Promedio (Uso Normal: ~5–15 usuarios concurrentes)

| Servicio | Carga (RPS ) | Réplicas | CPU | RAM Total | Red (Mbps Pico) | Disco | Pool Conexiones DB | [Ordenes_Complejidad_Big_O](Ordenes_Complejidad_Big_O.md) por consulta/usuario |
| :--- | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :--- |
| **PostgreSQL 17.6 + PostgREST (65 tablas RLS + 2 matviews activas + 58 RPCs invocables)** (`CU01–CU22`) | 2 – 8 RPS | 1 | 0.08 – 0.20 vCPU | 180 – 260 MB (`shared_buffers` + conexiones) | 0.5 – 2 Mbps | ~80 – 150 MB / 500 MB | Supavisor Transaction Mode (~60 max clientes; PostgREST pool ~10) | $O(\log N)$ lookups por PK/índices parciales + $O(K)$ paginación `.range()` |
| **Colas Outbox & JobQueue (`job_queue`, `rag_sync_outbox`, `financial_events_outbox` vía `AdaptivePollScheduler` `1s → 15s` + `wake()`)** | ~0.2 – 1.5 polls/s adaptativos (`SKIP LOCKED`) | 1 | 0.03 – 0.06 vCPU | 30 – 50 MB | < 0.3 Mbps | ~5 – 20 MB (retención `storageRetentionCron` 6h: `completed >7d`, `failed/cancelled >30d`) | Reutiliza pool PostgREST | $O(\log N + B)$ con $B \le 10$ (`FOR UPDATE SKIP LOCKED`) |
| **Supabase Auth (GoTrue JWT + MFA TOTP AAL2)** (`CU10, CU17–21`) | 0.2 – 1 RPS | 1 | 0.02 – 0.05 vCPU | 40 – 60 MB | < 0.3 Mbps | ~5 MB (`auth.*`) | Pool interno GoTrue (~5–10) | $O(\log U)$ lookup usuario + $O(1)$ firma JWT/TOTP |
| **Supabase Storage (`avatars` $\le 2$ MB + `.ipynb`)** (`CU13, CU21`) | < 0.2 RPS | Gestionado | < 0.02 vCPU | < 20 MB | < 0.5 Mbps | ~20 – 100 MB / 1 GB | HTTP Storage API | $O(1)$ acceso por clave objeto |
| **Supabase Vault KMS (`supabase_vault` + `encryption_key_registry`)** (`CU01–03, CU23`) | ~0.01 RPS (refresh cada 5m + creaciones) | 1 | < 0.01 vCPU | < 10 MB | < 0.05 Mbps | < 1 MB | Pool PostgREST | $O(1)$ descifrado AEAD de DEK |
| **TOTAL NODO (Promedio)** | **~3.7 – 10.7 RPS** | **1** | **~0.14 – 0.34 vCPU** *(bajo 1.12 útiles)* | **~250 – 390 MB** *(dentro de 580 MB útiles)* | **~1.3 – 3.1 Mbps** | **~110 – 275 MB total** | **~10 – 20 / 60 Supavisor** | — |

---

## 3. Servicios en el Nodo — Valores Pico (100 Usuarios Activos a la Vez)

Con **100 usuarios activos simultáneamente** (catálogo, chats creando `chat_sessions`/`chat_messages`, holds `escrow_holds` atómicos, likes/votos, logs de API keys y `SystemMetricsCollector` invocando `get_queue_health_counts()` 1 vez cada 60s), la carga sobre PostgreSQL + Supavisor sube a **~45 – 95 RPS** (tras caché Redis).

| Servicio | Carga (RPS ) | Réplicas | CPU | RAM Total | Red (Mbps Pico) | Disco | Pool Conexiones DB | [Ordenes_Complejidad_Big_O](Ordenes_Complejidad_Big_O.md) por consulta/usuario |
| :--- | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :--- |
| **PostgreSQL 17.6 + PostgREST (RPCs atómicas + RLS + Writes `chat_messages`/`transactions`)** | **35 – 75 RPS** | 1 | **0.65 – 1.25 vCPU** *(picos por validación RLS + RPCs `atomic_*`)* | **350 – 480 MB** | **6 – 16 Mbps** | ~150 – 300 MB (crecimiento WAL y logs `audit_logs`/`api_key_usage_logs`) | **25 – 45** conexiones en Supavisor | $O(\log N)$ RPCs indexadas; $O(R)$ en matviews/agregaciones |
| **Colas Outbox & JobQueue (`SKIP LOCKED` + RPC `get_queue_health_counts()` cada 60s)** | **~2 – 5 RPS** (batches llenos `B=10`) | 1 | 0.10 – 0.20 vCPU | 50 – 80 MB | 1 – 3 Mbps | ~20 – 60 MB temporal | 3–5 conexiones | $O(\log N + B)$ (`B=10`) |
| **Supabase Auth (GoTrue JWT + MFA AAL2)** | **5 – 15 RPS** (logins/refreshes de sesión) | 1 | 0.15 – 0.30 vCPU | 60 – 90 MB | 1 – 3 Mbps | ~10 MB | 10–15 conexiones | $O(\log U)$ + $O(1)$ bcrypt/JWT |
| **Supabase Storage (`avatars` + `.ipynb`)** | **1 – 3 RPS** | Gestionado | 0.05 – 0.10 vCPU | 20 – 40 MB | 3 – 8 Mbps | ~100 – 250 MB / 1 GB | HTTP Storage API | $O(1)$ por objeto |
| **Supabase Vault KMS** | < 0.2 RPS | 1 | < 0.02 vCPU | < 15 MB | < 0.1 Mbps | < 1 MB | Compartido | $O(1)$ |
| **TOTAL NODO (Pico 100 Usuarios)** | **~43 – 98 RPS** | **1** | **~0.95 – 1.87 vCPU** *(**ROZA/SATURA** 1.12 útiles en bursts)* | **~480 – 705 MB** *(roza/supera 580 MB útiles)* | **~11 – 30 Mbps** *(riesgo de agotar **5 GB/mes Egress** Free)* | **~280 – 610 MB** *(vigilar tope **500 MB DB**)* | **~38 – 65 / 60 Supavisor** *(riesgo cola en Supavisor)* | — |

### Veredicto de Capacidad (Realidad Actual)
- **Cómputo:** En condiciones normales, **Supabase Free** opera holgado gracias a `CatalogReadCacheProxy` (**`Singleflight` + `_invalidationEpoch`** + proyección escalar `RAG_DASHBOARD_PUBLIC_CONFIG_FIELDS` + Overlay en `/api/rags/dashboard`, diferiendo la consolidación SQL `get_public_dashboard_cards()` a `[DT28](../Deudas_Tecnicas.md)`), `DistributedApiKeyCacheProxy`, `RagQueryCacheService` y la micro-caché L1 (`10s`) delante de Upstash Redis.
- **Riesgo en Pico de 100 Usuarios:** Si **Upstash Redis** agota su cuota gratuita (500k cmds/mes) o cae a fallback, los misses de caché multiplican las lecturas sobre PostgreSQL, saturando las **2 vCPU compartidas** y consumiendo rápidamente los **5 GB/mes de Egress** y el tope de **500 MB de almacenamiento** (por `observation_records`, `audit_logs`, `mcp_usage_log` — mitigado por la política unificada `storageRetentionCron` + RPC `purge_expired_operational_data` en `D16`, además de `ObservationCleaner` y `mcpLogCleaner`).

### Seguridad LIVE Verificada (Fase 1 `D03` — 2026-12-30)
- **Migración aplicada**: `20261230120000_phase1_security_rpc_hardening.sql` verificada en Supabase LIVE: revoca `EXECUTE` a `PUBLIC, anon, authenticated` (acceso exclusivo `service_role`) y fija `search_path = public, pg_temp` en las 8 RPCs `SECURITY DEFINER` (`increment_script_votes`, `decrement_script_votes`, `get_fork_counts`, `get_mcp_vote_aggregates`, `get_mcp_vote_aggregates_batch`, `get_top_competitions`, `get_top_trending`, `search_community_benchmarks`) y en `update_modified_column()` (9 rutinas en total); revoca `SELECT` sobre `community_rag_waitlist` a `PUBLIC, anon` y agrega guard condicional sobre `mv_active_resources`.
- **Advisors de seguridad (`get_advisors(security)`)**: **`0`** RPCs `SECURITY DEFINER` ejecutables por `anon`/`authenticated` y **`0`** `function_search_path_mutable`.
- **Aviso `WARN` `auth_leaked_password_protection` — confirmado bloqueado por plan Supabase Free → agendado como [DT29](../Deudas_Tecnicas.md)**: el toggle *Prevent use of leaked passwords (HaveIBeenPwned.org)* en **Supabase Auth** es exclusivo de **Supabase Pro**. Mitigación compensatoria `$0` activa en frontend (`frontend/src/lib/passwordSecurity.ts` + `AuthPage.tsx`): política `>= 8` caracteres (al menos 1 letra y 1 dígito) en registro (`!isLogin`), verificación **k-anonymity SHA-1** contra `https://api.pwnedpasswords.com/range/<prefix5>` (`Add-Padding: true`, fail-open `2.5s`) y CSP `connect-src` en `frontend/next.config.ts`. Disparador de cierre: activar el toggle en 1 clic al migrar a **Supabase Pro** (`DT21`).

### Retención Operativa Anti-500 MB (`D16` — Fase 2, 2026-12-30)
- **Migración aplicada**: `20261230150000_phase2_operational_retention_rpc.sql` crea la RPC **`public.purge_expired_operational_data(p_batch_size integer DEFAULT 500)`** (`SECURITY DEFINER`, `SET search_path = public, pg_temp`, `REVOKE ALL FROM PUBLIC, anon, authenticated; GRANT EXECUTE TO service_role`), llevando el total a **55 RPCs invocables**. Cada operación se ejecuta acotada por `ctid IN (SELECT ctid ... LIMIT v_limit)` (`1..5000`):
  - `job_queue`: `completed > 7d`, `failed`/`cancelled > 30d`.
  - `mcp_sessions`: `closed`/`expired > 7d`.
  - `notifications`: `read_at > 30d`.
  - `api_key_usage_logs`: `> 30d`.
  - `pending_knowledge_items`: `discarded > 30d`.
  - `mcp_security_audit_log`: `> 90d`.
  - `mcp_usage_log`: truncado de `input_json`/`output_json` `> 7d`, purga física unificada `> 60d` preservando `status = 'pending'`.
  - `observation_records`: truncado `payload = NULL > 7d` (nunca `'{}'::jsonb`), purga física `> 90d`.
  - **Exclusión estricta:** jamás toca tablas financieras ni de auditoría inmutable (`transactions`, `escrow_holds`, `audit_logs`, `paypal_payments`, `campaign_settlement_ledger`).
- **Orquestación en backend:** `storageRetentionCron.js` (arranque a `3m`, ciclo cada `6h`, acoplado a `SystemHealthGovernor.shouldDeferNonUrgentCrons()`, hasta `5` lotes × `500` con pausa de `200 ms`) delega en `MaintenanceRepository.purgeExpiredOperationalData`.
- **Evidencia de corrida inicial controlada en LIVE (primer lote de 500):** **`583` registros drenados/truncados** (`500` `job_queue` completed, `73` `job_queue` failed, `1` `mcp_sessions`, `9` `observation_records` truncados a `NULL`); `transactions` verificada intacta en **`27` filas**.
- **Vistas materializadas verificadas en LIVE:** **2 vistas materializadas activas** (`mv_monthly_revenue`, `mv_monthly_kpis_by_type`, más la tabla `kpi_monthly_projections`).

### Snapshot Administrativo y Optimización RLS — Fase 4 Final (`D17`–`D22` — 2026-12-30)
- **Migración aplicada en LIVE:** `20261230210000_phase4_admin_snapshot_and_rls_initplan.sql`.
- **Nueva RPC (n.º 58):** `public.get_admin_dashboard_snapshot(p_months integer DEFAULT 12, p_startup_months integer DEFAULT 12) RETURNS jsonb` — `SELECT` analítico 100% read-only, `SECURITY DEFINER`, `SET search_path = public, pg_temp`, exclusiva `service_role`, con filtro `deleted_at IS NULL` en `operational_costs`, `manual_expenses` y `company_assets`. Reduce `GET /api/admin/dashboard` de `35–38` queries a `1` RPC (+ caché Redis `60s` `admin:dashboard:v1:*` + `Singleflight`).
- **Supabase Performance Advisor (`get_advisors(performance)`):**
  - `auth_rls_initplan`: reducido **`24 → 0`** (22 políticas envueltas con `(select auth.uid())`).
  - `multiple_permissive_policies`: reducido **`12 → 0`** (eliminadas 2 políticas gemelas `FOR SELECT` redundantes: `owner_lee_pending` en `pending_knowledge_items` y `"Propietarios de RAG ven sus tools MCP"` en `rag_mcp_tools`).
- **Supabase Security Advisor (`get_advisors(security)`):** **`0` warnings nuevos**.
- **Higiene de migraciones (`D19`/`D20`):** `supabase/migrations_legacy/` (`79` archivos), `supabase/rollbacks/` (`14` archivos), `supabase/schema/baseline.sql` (DDL `public`-only sanitizado) y regla guardrail R11 `/^\d{14}_[a-z0-9_]+\.sql$/`.
