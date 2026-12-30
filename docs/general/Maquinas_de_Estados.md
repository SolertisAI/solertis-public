# Máquina de Estados de Campañas y Fondos Escrow
El estado de una campaña de recompensas evoluciona a través de la siguiente máquina de estados (patrón GoF **State** `ICampaignState`) controlada por `control_GestionarCampanaEscrow` y `CampaignReconciliationService` (ver [CU04_Crear_Financiar_Campana_Escrow](casos_de_uso/CU04_Crear_Financiar_Campana_Escrow.md)):

> **Nota SSOT:** Una campaña posee exactamente **5 estados GoF** (`inactive`, `active | scheduled`, `evaluating`, `settling`, `ended`). **No existe** estado `Draft`, y `ActiveCampaignState.getAllowedTransitions()` solo permite `['active', 'evaluating', 'settling']` (una transición directa `active --> ended` lanza `409 Conflict`).

```mermaid
stateDiagram-v2
    [*] --> inactive : Campaña creada sin fondeo o en espera
    inactive --> active : Transacción Escrow exitosa (status = 'held')
    inactive --> scheduled : Programación futura con fondos bloqueados
    scheduled --> active : Fecha de inicio alcanzada
    active --> evaluating : Fecha de finalización alcanzada o inicio de juzgamiento RAGAS
    active --> settling : Cierre / cancelación manual hacia liquidación o reembolso atómico
    evaluating --> settling : Evaluación RAGAS finalizada (cálculo ΔQ proporcional)
    settling --> ended : Liquidación atómica ejecutada ('settled') o reembolso ejecutado ('refunded')
    ended --> [*]
```

---

# Máquina de Estados Autónoma de Salud del Sistema (`SystemHealthGovernor` — CU23 / M1)

El estado operativo del backend en contenedores de recursos acotados (512 MB RAM) evoluciona mediante la máquina de estados con histéresis de `SystemHealthGovernor.js` (patrón GoF **State**). Cada transición pasa contexto `{ fromState, reason, snapshot }` a `onEnter(governor, ctx)`:

```mermaid
stateDiagram-v2
    [*] --> NORMAL : Arranque del servidor
    NORMAL --> ELEVATED : Presión RSS >= 72% o /RSS=/i (ejecuta hooks async de memoria)
    NORMAL --> ELEVATED : job_queue.pending > 20 o EventLoop p95 > 150ms (sin hooks de memoria)
    ELEVATED --> CRITICAL : RSS >= 85%, EventLoop p95 > 350ms o 5xx/min >= 15 (pausa JobQueue + freeze + hooks memoria)
    NORMAL --> CRITICAL : Pico súbito crítico (pausa JobQueue + freeze + hooks memoria)
    CRITICAL --> ELEVATED : 5 min continuos fuera de zona crítica (sin hooks de memoria)
    CRITICAL --> NORMAL : Recuperación directa bajo umbrales normales (5 min continuos)
    ELEVATED --> NORMAL : 5 min continuos bajo umbrales normales
```

### Reglas de Ejecución de Hooks de Alivio de Memoria (Plan Maestro v3 — M1)
- **Ejecución preventiva en ascenso por RSS (`NORMAL → ELEVATED`):** Cuando `ctx.fromState === 'NORMAL'` y la causa es presión de memoria (`ctx.snapshot.memory.rssPercent >= 72` o `/RSS=/i.test(ctx.reason)`), `ElevatedState.onEnter()` invoca `_runMemoryReliefHooks()`, ejecutando de forma segura hooks síncronos y asíncronos (como `LLMHelper.releaseEdgePipelines()`) con manejo `.catch(...)` para prevenir *unhandled rejections*.
- **Sin hooks de memoria en otras entradas a `ELEVATED`:** En el descenso por recuperación **`CRITICAL → ELEVATED`** y en ascensos **`NORMAL → ELEVATED`** causados exclusivamente por **`job_queue.pending > 20`** o **`EventLoop p95 > 150 ms`**, **NO** se ejecutan los hooks de alivio de memoria (evitando liberar innecesariamente pipelines ONNX recién cargados cuando no existe presión RSS).
- **Ejecución obligatoria en `CRITICAL`:** Al entrar en `CRITICAL`, `CriticalState.onEnter()` pausa `JobQueueService`, congela ingestas comunitarias (`setRuntimeEmergencyFreeze(true)`), limpia cachés en memoria y ejecuta `_runMemoryReliefHooks()` (`releaseEdgePipelines()` + `global.gc()` si está habilitado).
- **Baseline silencioso e incidente independiente de cola fallida (Fase 3):** El arranque no emite falsas alertas sobre estado base y los fallos acumulados en `job_queue` disparan alertas desacopladas mediante `incidentKey: 'job_queue_failed'`.

---

# Máquina de Estados de Escrow MCP en 2 Fases (`public.mcp_usage_log` — Fase 3)

A partir de la migración `20261230180000_phase3_mcp_escrow_and_outbox_poison_pill.sql`, `public.mcp_usage_log` implementa un **hold temporal en 2 fases** (`expires_at TIMESTAMPTZ`, constraint `mcp_usage_log_status_check` e índice parcial `idx_mcp_usage_log_pending_expires (expires_at) WHERE status = 'pending'`) para garantizar atomicidad entre cobro, ejecución remota, reembolso y pago al creador (ver [CU12_Consumir_RAG_Servidor_MCP](casos_de_uso/CU12_Consumir_RAG_Servidor_MCP.md) y [DER_05_Servidores_MCP_Comunidad_Scripts_Discusiones](D_entidad_Relacion/DER_05_Servidores_MCP_Comunidad_Scripts_Discusiones.md)):

```mermaid
stateDiagram-v2
    [*] --> pending : atomic_mcp_charge / atomic_direct_mcp_charge (p_amount > 0, expires_at = NOW() + 2 min)
    [*] --> success : atomic_mcp_charge / atomic_direct_mcp_charge (p_amount = 0, expires_at = NULL)
    pending --> success : atomic_complete_mcp_usage (FOR UPDATE mcp_usage_log, expires_at = NULL)
    pending --> refunded : atomic_mcp_refund (fallo / timeout / hold expirado en EscrowReconciliationService)
    pending --> error : fallo registrado en invocación (antes de reembolso)
    pending --> timeout : timeout remoto MCP (antes de reembolso)
    pending --> rejected : rechazo controlado / validación previa
    error --> refunded : atomic_mcp_refund (FOR UPDATE mcp_usage_log + users)
    timeout --> refunded : atomic_mcp_refund (FOR UPDATE mcp_usage_log + users)
    success --> [*] : Elegible para atomic_mcp_payout (solo status = 'success')
    refunded --> [*] : Saldo devuelto al caller (expires_at = NULL)
    rejected --> [*]
```

### Reglas de Bloqueo (`FOR UPDATE`) e Invariantes Anti-Carrera (`SECURITY DEFINER`, solo `service_role`)
- **`atomic_mcp_charge` / `atomic_direct_mcp_charge`**: Bloquean `public.users` con `FOR UPDATE` antes de debitar `credits`. Si `p_amount > 0`, crean el log en `status = 'pending'` con `expires_at = NOW() + INTERVAL '2 minutes'` y asiento `mcp_debit`; si `p_amount = 0`, nacen en `'success'` con `expires_at = NULL`.
- **`atomic_complete_mcp_usage`**: Bloquea la fila de `public.mcp_usage_log` con `FOR UPDATE`; solo liquida si `status = 'pending'` (o actualiza metadatos si `status = 'success' AND charge_cents = 0`), fijando `status = 'success'` y `expires_at = NULL`. Si ya fue reembolsado/cerrado, retorna `{ settled: false, current_status }`.
- **`atomic_mcp_refund`**: Bloquea `public.mcp_usage_log` con `FOR UPDATE` y luego `public.users` con `FOR UPDATE`. **Guard estricto anti-carrera**: solo procede si `status IN ('pending', 'error', 'timeout')`; en cualquier otro estado (`success`, `refunded`, `rejected`) retorna sin efecto. Captura `unique_violation` para idempotencia del asiento `mcp_refund`.
- **`atomic_mcp_payout`**: Bloquea `public.mcp_usage_log` con `FOR UPDATE` y luego `public.users` con `FOR UPDATE`. **Guard estricto anti-doble-pago**: solo acredita `mcp_credit` si `status = 'success'`; en cualquier otro estado (`pending`, `refunded`, `error`, `timeout`, `rejected`) retorna sin efecto. Captura `unique_violation` para idempotencia.
- **Reconciliación periódica (`EscrowReconciliationService` → `McpNodeRepository`)**: Barre holds `status = 'pending'` con `expires_at < NOW()` apoyado en el índice parcial `idx_mcp_usage_log_pending_expires` y ejecuta `atomic_mcp_refund` (fail-closed en producción; fallback permitido solo con `NODE_ENV === 'test'` y error `42883`/`PGRST202`).
