relacionado con
- [D_CU](../D_CU.md)
- [D_Componentes_Global](../D_Componentes_Global.md)
- [D_Despliegue_Global](../D_Despliegue_Global.md)
- [CU23_Monitoreo_Autonomo_Recursos](CU23_Monitoreo_Autonomo_Recursos.md)

# Caso de Uso por Actor — 1.6. Actor: Sistema Autónomo (Watchdog, Heartbeats & Cron)

### 1.6. Actor: Sistema Autónomo (`uptime-watchdog`, `AuraHeartbeatCron`, `OrphanUploadJanitor`, `SystemHealthGovernor`)

El **Sistema Autónomo** agrupa los procesos periódicos, temporizadores no bloqueantes y monitores externos que operan sin intervención humana para garantizar la disponibilidad, limpieza y autoprotección de la plataforma a costo **$0**:
- **GitHub Actions `uptime-watchdog.yml`**: Dead-man's switch externo ejecutado cada **60 minutos** sobre `GET /health`.
- **GitHub Actions `aura-heartbeat.yml`**: Keep-alive externo ejecutado cada **24 horas** para evitar la hibernación de Neo4j Aura Free.
- **`AuraHeartbeatCron`**: Sonda interna ejecutada cada **36 horas** sobre Neo4j AuraDB.
- **`OrphanUploadJanitor`**: Limpiador periódico ejecutado cada **10 minutos** para purgar archivos temporales/huérfanos de ingesta.
- **`SystemHealthGovernor`**: Gobernador en memoria (máquina de estados `NORMAL → ELEVATED → CRITICAL` con histéresis de 5 minutos) que muestrea métricas cada **15s / 60s** (`CU23`) y activa medidas reversibles de contención (`CU24`, `<< extend >>`) ante saturación o agotamiento de cuota.

```mermaid
flowchart LR

    %% Actores Principales / Iniciadores
    subgraph ActorPrincipal ["Actores Iniciadores (Procesos Autónomos)"]
        direction TB
        A6_GH["⏱️<br/>GitHub Actions<br/>(uptime-watchdog 60m / aura-heartbeat 24h)"]
        A6_CRON["⚙️<br/>Crons Internos Node.js<br/>(AuraHeartbeatCron 36h / OrphanUploadJanitor 10m)"]
        A6_GOV["🛡️<br/>SystemHealthGovernor<br/>(Muestreo 15s/60s + Máquina de Estados)"]
    end

    %% Casos de Uso
    subgraph CUSistema ["Casos de Uso — Sistema Autónomo (CU23, CU24)"]
        direction TB
        CU23(["CU23: Monitoreo Autónomo de Salud & Métricas"])
        CU24(["CU24: Gestión Autónoma de Recursos & Autoprotección ($0)"])
    end

    %% Actores Secundarios y Sistemas Externos
    subgraph SecundariosSistema ["Actores Secundarios & Sistemas Externos"]
        direction TB
        S_PG[("🗄️<br/>Supabase PG<br/>(65 Tablas RLS + 54 RPCs + audit_logs)")]
        S_REDIS[("⚡<br/>Upstash Redis<br/>(LLM_BUDGET_GUARD / Rate Limit)")]
        S_NEO[("🕸️<br/>Neo4j AuraDB<br/>(Keep-Alive & Salud Grafo)")]
        S_ALERT["📣<br/>Telegram / Webhook<br/>(AlertDispatcher Cooldown 15m)"]
    end

    %% Relaciones Actor -> CU
    A6_GH --- CU23
    A6_CRON --- CU23
    A6_GOV --- CU23

    %% Dependencias entre Casos de Uso
    CU24 -. "<< extend >> (si ELEVATED / CRITICAL / tope LLM)" .-> CU23

    %% Conexiones con Actores Secundarios / Sistemas Externos
    CU23 --- S_PG
    CU23 --- S_REDIS
    CU23 --- S_NEO

    CU24 --- S_PG
    CU24 --- S_REDIS
    CU24 --- S_ALERT

    %% Estilos
    style A6_GH fill:none,stroke:none
    style A6_CRON fill:none,stroke:none
    style A6_GOV fill:none,stroke:none
    style ActorPrincipal fill:none,stroke:none
    style SecundariosSistema fill:none,stroke:none
    style CUSistema fill:none,stroke:#ccc,stroke-width:2px
```

---

### Matriz de Trazabilidad del Actor Sistema Autónomo

| Caso de Uso | Controlador / Módulo (`backend/services/` y `backend/cron/`) | Actores Iniciadores | Sistemas Externos y Persistencia Secundaria |
| :--- | :--- | :--- | :--- |
| **[CU23](CU23_Monitoreo_Autonomo_Recursos.md)** | `SystemMetricsCollector` (`backend/services/monitoring/`), `AuraHeartbeatCron` (`backend/cron/auraHeartbeatCron.js`), `OrphanUploadJanitor` (`backend/services/`) | GitHub Actions (`uptime-watchdog.yml` 60m, `aura-heartbeat.yml` 24h), `AuraHeartbeatCron` (36h), `OrphanUploadJanitor` (10m), `SystemHealthGovernor` (15s/60s) | Supabase PG (RPC `get_queue_health_counts`), Upstash Redis (`incrementWindow`, caché uso LLM), Neo4j AuraDB (ping keep-alive). |
| **[CU24](CU23_Monitoreo_Autonomo_Recursos.md)** *(extensión `<< extend >>`)* | `SystemHealthGovernor` (`NormalState` / `ElevatedState` / `CriticalState`), `AlertDispatcher`, `ReActInferenceTemplate`, `JobQueueService` | `SystemHealthGovernor` (transición por umbrales/histéresis 5m), `ReActInferenceTemplate` (`LLM_BUDGET_GUARD`) | Supabase PG (`audit_logs`, pausa de `job_queue` / freeze de ingestas), Upstash Redis (contadores diarios LLM subsidiados), Telegram Bot API / Webhook genérico (alertas con cooldown 15m). |
