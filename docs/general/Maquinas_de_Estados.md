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
