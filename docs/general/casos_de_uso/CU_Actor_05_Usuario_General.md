relacionado con
- [D_CU](../D_CU.md)
- [D_Componentes_Global](../D_Componentes_Global.md)
- [D_Despliegue_Global](../D_Despliegue_Global.md)
- [CU13_Comunidad_RAG_Fork_Estrella_Discusiones](CU13_Comunidad_RAG_Fork_Estrella_Discusiones.md)
- [CU16_Gestionar_Feedback_Documentacion](CU16_Gestionar_Feedback_Documentacion.md)
- [CU20_Recargar_Saldo_PayPal](CU20_Recargar_Saldo_PayPal.md)
- [CU21_Gestionar_Perfil_Privacidad](CU21_Gestionar_Perfil_Privacidad.md)
- [CU22_Explorar_Catalogo_Global](CU22_Explorar_Catalogo_Global.md)

# Caso de Uso por Actor — 1.5. Actor: Usuario General / Visitante

### 1.5. Actor: Usuario General Autenticado y Visitante Público

Este diagrama agrupa las capacidades transversales de cuenta, monetización y descubrimiento disponibles en la plataforma:
1. **Usuario General Autenticado (cualquier modo de trabajo con JWT)**: recarga créditos en su billetera mediante la pasarela PayPal (`CU20`, que también puede ser completada asíncronamente por el **Webhook de PayPal REST API v2**), gestiona su perfil público, avatar y derechos de privacidad GDPR (`CU21`: exportación de datos y Derecho al Olvido), e interactúa con las notificaciones in-app.
2. **Visitante / Usuario sin Sesión (o Autenticado)**: explora el catálogo global unificado de nodos RAG y servidores MCP, rankings de competiciones/trending y el registro de modelos (`CU22`), consulta discusiones/artefactos de nodos RAG públicos (`CU13`) y envía o consulta valoraciones de utilidad en páginas de documentación técnica `/docs` (`CU16`).

```mermaid
flowchart LR

    %% Actores Principales / Iniciadores
    subgraph ActorPrincipal ["Actores Iniciadores"]
        direction TB
        A5_AUTH["👤<br/>Usuario General Autenticado<br/>(Cualquier Usuario con JWT)"]
        A5_ANON["🌐<br/>Visitante Público<br/>(Sin Sesión / Anónimo)"]
        A5_PAY["💳<br/>PayPal Webhook<br/>(PAYMENT.CAPTURE.COMPLETED)"]
    end

    %% Casos de Uso
    subgraph CUGeneral ["Casos de Uso — Usuario General & Visitante (CU20, CU21, CU22 + Lecturas Públicas)"]
        direction TB
        CU20(["CU20: Recargar Saldo con Pasarela PayPal"])
        CU21(["CU21: Gestionar Perfil, Avatar & Privacidad GDPR"])
        CU22(["CU22: Explorar Catálogo Global, Rankings & Model Registry"])
        CU16_D(["CU16: Valorar & Consultar Estadísticas de Documentación (/docs)"])
        CU13_P(["CU13: Explorar Forks, Discusiones, Scripts & Notebooks Públicos"])
    end

    %% Actores Secundarios y Sistemas Externos
    subgraph SecundariosGeneral ["Actores Secundarios & Sistemas Externos"]
        direction TB
        S_PAY["💳<br/>PayPal REST API v2<br/>(Orders & Webhook Verification)"]
        S_AUTH["🔐<br/>Supabase Auth<br/>(GoTrue JWT & Admin Auth API)"]
        S_STO[("📦<br/>Supabase Storage<br/>(Buckets Avatares & Notebooks)")]
        S_PG[("🗄️<br/>Supabase PG<br/>(65 Tablas RLS + 54 RPCs /<br/>users / paypal_payments / transactions / audit_logs)")]
        S_REDIS[("⚡<br/>Upstash Redis<br/>(CatalogReadCacheProxy / Dedup /<br/>API Key Revocation / Rate Limit)")]
    end

    %% Relaciones Actor -> CU
    A5_AUTH --- CU20
    A5_AUTH --- CU21
    A5_AUTH --- CU22
    A5_AUTH --- CU16_D
    A5_AUTH --- CU13_P

    A5_ANON --- CU22
    A5_ANON --- CU16_D
    A5_ANON --- CU13_P

    A5_PAY -. "notifica captura asíncrona" .-> CU20

    %% Conexiones con Actores Secundarios / Sistemas Externos
    CU20 --- S_AUTH
    CU20 --- S_PAY
    CU20 --- S_PG
    CU20 --- S_REDIS

    CU21 --- S_AUTH
    CU21 --- S_STO
    CU21 --- S_PG
    CU21 --- S_REDIS

    CU22 --- S_PG
    CU22 --- S_REDIS

    CU16_D --- S_PG
    CU16_D --- S_REDIS

    CU13_P --- S_PG
    CU13_P --- S_STO
    CU13_P --- S_REDIS

    %% Estilos
    style A5_AUTH fill:none,stroke:none
    style A5_ANON fill:none,stroke:none
    style A5_PAY fill:none,stroke:none
    style ActorPrincipal fill:none,stroke:none
    style SecundariosGeneral fill:none,stroke:none
    style CUGeneral fill:none,stroke:#ccc,stroke-width:2px
```

---

### Matriz de Trazabilidad del Actor Usuario General / Visitante

| Caso de Uso | Controlador BCE (`backend/controls/`) | Actores Iniciadores | Sistemas Externos y Persistencia Secundaria |
| :--- | :--- | :--- | :--- |
| **[CU20](CU20_Recargar_Saldo_PayPal.md)** | `control_RecargarSaldoPayPal` | Usuario General Autenticado (JWT) + Webhook de PayPal (`PAYMENT.CAPTURE.COMPLETED`) | Supabase Auth (JWT), PayPal REST API v2 (creación/captura de órdenes y verificación de firma criptográfica), Supabase PG (`paypal_payments`, `users.credits`, `transactions` *append-only*, `user_badges`, `audit_logs`, `financial_events_outbox`, RPC `atomic_settle_paypal_order`), Upstash Redis. |
| **[CU21](CU21_Gestionar_Perfil_Privacidad.md)** | `control_GestionarPerfilYPrivacidadGDPR` | Usuario General Autenticado (JWT) | Supabase Auth (JWT + Admin API para borrado GDPR), Supabase Storage (bucket de avatares con validación Magic Bytes), Supabase PG (`users`, `consumer_api_keys`, `escrow_holds`, `transactions`, `audit_logs`, RPC `atomic_gdpr_anonymize_user`), Upstash Redis (invalidación inmediata de API keys revocadas). |
| **[CU22](CU22_Explorar_Catalogo_Global.md)** | `control_ExplorarCatalogoGlobal` *(+ delegación desde `RagNodeController`)* | Visitante Público (sin sesión) / Usuario Autenticado | Supabase PG (`rag_nodes` con proyección escalar `RAG_DASHBOARD_PUBLIC_CONFIG_FIELDS`, `mcp_nodes`, `campaigns`, RPCs `get_top_competitions`, `get_top_trending`, `get_fork_counts`), Upstash Redis (`CatalogReadCacheProxy` con `Singleflight` + `_invalidationEpoch` + micro-caché L1 `10s`: `GET /api/rags/dashboard` con patrón **Overlay** `findOwnedDashboardRows(userId)`, `top-competitions`, `top-trending`, catálogo TTL 60s y Model Registry TTL 300s con ETag `304 Not Modified`). |
| **[CU16](CU16_Gestionar_Feedback_Documentacion.md)** *(canal `/docs`)* | `control_GestionarFeedbackYDocs` | Visitante Público / Usuario Autenticado | Supabase PG (`docs_feedback`, RPC `get_docs_feedback_stats`), Upstash Redis (anti-spam deduplicado + caché de estadísticas de páginas `/docs`). |
| **[CU13](CU13_Comunidad_RAG_Fork_Estrella_Discusiones.md)** *(lectura pública)* | `control_GestionarComunidadRAG` | Visitante Público / Usuario Autenticado | Supabase PG (`rag_nodes` públicos vía `RagVisibilityAccessProxy`, `discussions`, `discussion_comments`, `rag_scripts`), Supabase Storage (descarga firmada de `.ipynb`), Upstash Redis. |
