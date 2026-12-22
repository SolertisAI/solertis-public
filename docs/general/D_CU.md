relacionado con
- [INDEX](INDEX.md)
- [Glosario](Glosario.md)
- [General](General.md)
- [D_Componentes_Global](D_Componentes_Global.md)
- [D_Entidad_Relacion](D_entidad_Relacion/D_Entidad_Relacion.md)
- [D_Clases_general](D_Clases_general.md)
- [D_Despliegue_Global](D_Despliegue_Global.md)
- [Maquinas_de_Estados](Maquinas_de_Estados.md)

# Mapa Global de Casos de Uso (`CU01`–`CU24`) — Solertis

Este documento es el **índice panorámico de Casos de Uso** de **Solertis** (`prototipo/backend` y `prototipo/frontend`). El detalle por actor (diagramas específicos, actores secundarios y trazabilidad) vive en `casos_de_uso/CU_Actor_*.md`, y la especificación funcional de cada caso en `casos_de_uso/CUxx_*.md`.

> **Nota de autorización (arquitectura actual):** los modos de espacio de trabajo (`Técnico` / `Contribuidor` / `Consumidor` en `workspaceMode`) deciden únicamente **qué vistas renderiza la UI**. La frontera real de autorización en el backend es **JWT (`AuthMiddleware.requireAuth`) + Propiedad (`OwnershipMiddleware` / `RagNodeRepository.verifyOwnership` / `McpPublishGuardChain` / `RagVisibilityAccessProxy`)**. Excepción: `POST /api/wallet/deposit` y el panel `/admin` están protegidos por **`AdminAuthProxy` (JWT + `admin_roles` RBAC `SUPER_ADMIN`/`FINANCE`/`AUDITOR` + segundo factor MFA TOTP `aal2`)**.

---

## 1. Vista Panorámica Global (Actores → Grupos de CUs)

```mermaid
flowchart LR
    subgraph Actores ["Actores & Disparadores"]
        A1["👤 Técnico / Creador<br/>(JWT + Ownership)"]
        A2["🤖 Consumidor / Agente<br/>(JWT / API Key sk-rag)"]
        A3["🧪 Contribuidor / Evaluador<br/>(JWT)"]
        A4["🛡️ Administrador<br/>(JWT + RBAC + MFA AAL2)"]
        A5["🌐 Usuario General / Visitante<br/>(JWT / Anónimo)"]
        A6["⚙️ Sistema Autónomo<br/>(Crons / Workers / Watchdog)"]
    end

    subgraph Grupos ["Grupos de Casos de Uso (CU01–CU24)"]
        G1["Creación, Ingesta, Capacidades, Escrow & Calidad<br/>CU01 · CU02 · CU03 · CU04 · CU05 · CU06 · CU07"]
        G2["Inferencia, Gateways IA & Consumo MCP<br/>CU08 · CU09 · CU10 · CU11 · CU12"]
        G3["Comunidad, RLHF, Votos & Feedback<br/>CU13 · CU14 · CU15 · CU16"]
        G4["Tesorería, KPIs & ETL Operativo<br/>CU17 · CU18 · CU19"]
        G5["Billetera PayPal, Perfil GDPR & Catálogo<br/>CU20 · CU21 · CU22"]
        G6["Salud Autónoma & Autoprotección ($0)<br/>CU23 · CU24 (&lt;&lt;extend&gt;&gt;)"]
    end

    A1 --> G1
    A1 --> G3
    A2 --> G2
    A3 --> G3
    A3 --> G1
    A4 --> G4
    A4 -. "override" .-> G6
    A5 --> G5
    A5 --> G3
    A6 --> G6
    A6 -. "workers outbox / crons" .-> G1
    A6 -. "recalc / etl" .-> G4

    classDef actor fill:#0f172a,stroke:#3b82f6,stroke-width:2px,color:#fff;
    classDef group fill:#3b0764,stroke:#a855f7,stroke-width:2px,color:#fff;
    class A1,A2,A3,A4,A5,A6 actor;
    class G1,G2,G3,G4,G5,G6 group;
```

---

## 2. Índice Completo de Casos de Uso (`CU01` – `CU24`)

| CU | Nombre del Caso de Uso | Actor / Diagrama Modular | Controlador BCE / Módulo | Especificación |
| :-: | :--- | :--- | :--- | :--- |
| **CU01** | Crear y Configurar Nodo RAG | [Técnico / Creador](casos_de_uso/CU_Actor_01_Tecnico_Creador.md) | `control_CrearConfigurarNodoRAG` | [CU01_Crear_Configurar_Nodo_RAG](casos_de_uso/CU01_Crear_Configurar_Nodo_RAG.md) |
| **CU02** | Ingestar Fuentes (PDF / MD / SQL / Edge AI) | [Técnico / Creador](casos_de_uso/CU_Actor_01_Tecnico_Creador.md) | `control_IngestarFuentes` | [CU02_Ingestar_Fuentes](casos_de_uso/CU02_Ingestar_Fuentes.md) |
| **CU03** | Configurar Tools, Skills, Prompts y MCP | [Técnico / Creador](casos_de_uso/CU_Actor_01_Tecnico_Creador.md) | `control_ConfigurarCapacidadesRAG` | [CU03_Configurar_Tools_Skills_Prompts_MCP](casos_de_uso/CU03_Configurar_Tools_Skills_Prompts_MCP.md) |
| **CU04** | Crear y Financiar Campaña en Escrow | [Técnico / Creador](casos_de_uso/CU_Actor_01_Tecnico_Creador.md) | `control_GestionarCampanaEscrow` | [CU04_Crear_Financiar_Campana_Escrow](casos_de_uso/CU04_Crear_Financiar_Campana_Escrow.md) |
| **CU05** | Evaluar con RAGAS y Podar Grafo | [Técnico](casos_de_uso/CU_Actor_01_Tecnico_Creador.md) · [Evaluador](casos_de_uso/CU_Actor_03_Contribuidor_Evaluador.md) | `control_EvaluarRagasPodarGrafo` | [CU05_Evaluar_Ragas_Podar_Grafo](casos_de_uso/CU05_Evaluar_Ragas_Podar_Grafo.md) |
| **CU06** | Gestionar Aprendizaje Continuo | [Técnico / Creador](casos_de_uso/CU_Actor_01_Tecnico_Creador.md) | `control_GestionarAprendizajeContinuo` | [CU06_Gestionar_Aprendizaje_Continuo](casos_de_uso/CU06_Gestionar_Aprendizaje_Continuo.md) |
| **CU07** | Publicar y Gestionar Nodo MCP | [Técnico / Creador](casos_de_uso/CU_Actor_01_Tecnico_Creador.md) | `control_PublicarNodoMCP` | [CU07_Publicar_Gestionar_Nodo_MCP](casos_de_uso/CU07_Publicar_Gestionar_Nodo_MCP.md) |
| **CU08** | Consulta Chat RAG (Híbrida + ReAct) | [Consumidor / Agente](casos_de_uso/CU_Actor_02_Consumidor_Agente.md) | `control_ConsultarChatRAG` | [CU08_Consulta_Chat_RAG_ReAct](casos_de_uso/CU08_Consulta_Chat_RAG_ReAct.md) |
| **CU09** | Invocar Herramienta MCP | [Consumidor / Agente](casos_de_uso/CU_Actor_02_Consumidor_Agente.md) | `control_InvocarHerramientaMCP` | [CU09_Invocar_Herramienta_MCP](casos_de_uso/CU09_Invocar_Herramienta_MCP.md) |
| **CU10** | Gestionar API Keys de Consumo | [Consumidor / Agente](casos_de_uso/CU_Actor_02_Consumidor_Agente.md) | `control_GestionarApiKeysConsumo` | [CU10_Gestionar_API_Keys_Consumo](casos_de_uso/CU10_Gestionar_API_Keys_Consumo.md) |
| **CU11** | Usar Gateway OpenAI-Compatible (`/v1`) | [Consumidor / Agente](casos_de_uso/CU_Actor_02_Consumidor_Agente.md) | `control_GatewayOpenAICompatible` | [CU11_Gateway_OpenAI_Compatible](casos_de_uso/CU11_Gateway_OpenAI_Compatible.md) |
| **CU12** | Consumir RAG como Servidor MCP (`/mcp/rags`) | [Consumidor / Agente](casos_de_uso/CU_Actor_02_Consumidor_Agente.md) | `control_ConsumirRagServidorMCP` | [CU12_Consumir_RAG_Servidor_MCP](casos_de_uso/CU12_Consumir_RAG_Servidor_MCP.md) |
| **CU13** | Comunidad RAG (Fork, Estrella, Discusiones, Scripts) | [Contribuidor](casos_de_uso/CU_Actor_03_Contribuidor_Evaluador.md) · [General](casos_de_uso/CU_Actor_05_Usuario_General.md) | `control_GestionarComunidadRAG` | [CU13_Comunidad_RAG_Fork_Estrella_Discusiones](casos_de_uso/CU13_Comunidad_RAG_Fork_Estrella_Discusiones.md) |
| **CU14** | Contribuir RLHF y Experiencias Humanas | [Contribuidor / Evaluador](casos_de_uso/CU_Actor_03_Contribuidor_Evaluador.md) | `control_ContribuirRLHFExperiencias` | [CU14_Contribuir_RLHF_Experiencias](casos_de_uso/CU14_Contribuir_RLHF_Experiencias.md) |
| **CU15** | Votar Nodo MCP (Likes / Dislikes & Scoring) | [Técnico](casos_de_uso/CU_Actor_01_Tecnico_Creador.md) · [Contribuidor](casos_de_uso/CU_Actor_03_Contribuidor_Evaluador.md) | `control_VotarNodoMCP` | [CU15_Votar_Nodo_MCP_Likes_Dislikes](casos_de_uso/CU15_Votar_Nodo_MCP_Likes_Dislikes.md) |
| **CU16** | Gestionar Feedback Explícito y Docs | [Contribuidor](casos_de_uso/CU_Actor_03_Contribuidor_Evaluador.md) · [General](casos_de_uso/CU_Actor_05_Usuario_General.md) | `control_GestionarFeedbackYDocs` | [CU16_Gestionar_Feedback_Documentacion](casos_de_uso/CU16_Gestionar_Feedback_Documentacion.md) |
| **CU17** | Auditar Dashboard Financiero y KPIs | [Administrador](casos_de_uso/CU_Actor_04_Administrador.md) | `control_AuditarFinanzasYTesoreria` | [CU17_CU18_Financiero_Tesoreria](casos_de_uso/CU17_CU18_Financiero_Tesoreria.md) |
| **CU18** | Gestionar Tesorería, Gastos y Activos | [Administrador](casos_de_uso/CU_Actor_04_Administrador.md) | `control_AuditarFinanzasYTesoreria` | [CU17_CU18_Financiero_Tesoreria](casos_de_uso/CU17_CU18_Financiero_Tesoreria.md) |
| **CU19** | Ejecutar ETL de Costos Operativos | [Administrador](casos_de_uso/CU_Actor_04_Administrador.md) · [Sistema](casos_de_uso/CU_Actor_06_Sistema_Autonomo.md) | `control_AuditarFinanzasYTesoreria` | [CU19_ETL_Costos_Operativos](casos_de_uso/CU19_ETL_Costos_Operativos.md) |
| **CU20** | Recargar Saldo con Pasarela PayPal | [Usuario General](casos_de_uso/CU_Actor_05_Usuario_General.md) | `control_RecargarSaldoPayPal` | [CU20_Recargar_Saldo_PayPal](casos_de_uso/CU20_Recargar_Saldo_PayPal.md) |
| **CU21** | Gestionar Perfil, Avatar y Privacidad GDPR | [Usuario General](casos_de_uso/CU_Actor_05_Usuario_General.md) | `control_GestionarPerfilYPrivacidadGDPR` | [CU21_Gestionar_Perfil_Privacidad](casos_de_uso/CU21_Gestionar_Perfil_Privacidad.md) |
| **CU22** | Explorar Catálogo Global & Model Registry | [Usuario General](casos_de_uso/CU_Actor_05_Usuario_General.md) | `control_ExplorarCatalogoGlobal` | [CU22_Explorar_Catalogo_Global](casos_de_uso/CU22_Explorar_Catalogo_Global.md) |
| **CU23** | Monitoreo Autónomo de Salud y Métricas | [Sistema Autónomo](casos_de_uso/CU_Actor_06_Sistema_Autonomo.md) | `SystemMetricsCollector` | [CU23_Monitoreo_Autonomo_Recursos](casos_de_uso/CU23_Monitoreo_Autonomo_Recursos.md) |
| **CU24** | Gestión Autónoma de Recursos y Autoprotección ($0) | [Sistema Autónomo](casos_de_uso/CU_Actor_06_Sistema_Autonomo.md) | `SystemHealthGovernor` + `AlertDispatcher` | [CU23 / CU24](casos_de_uso/CU23_Monitoreo_Autonomo_Recursos.md) |

---

## 3. Enlaces Relacionados

- [CU_Actor_01_Tecnico_Creador](casos_de_uso/CU_Actor_01_Tecnico_Creador.md), [CU_Actor_02_Consumidor_Agente](casos_de_uso/CU_Actor_02_Consumidor_Agente.md), [CU_Actor_03_Contribuidor_Evaluador](casos_de_uso/CU_Actor_03_Contribuidor_Evaluador.md), [CU_Actor_04_Administrador](casos_de_uso/CU_Actor_04_Administrador.md), [CU_Actor_05_Usuario_General](casos_de_uso/CU_Actor_05_Usuario_General.md), [CU_Actor_06_Sistema_Autonomo](casos_de_uso/CU_Actor_06_Sistema_Autonomo.md): Diagramas modulares por actor.
- [D_Componentes_Global](D_Componentes_Global.md) y [D_Componentes_Detallado](D_Componentes_Detallado.md): Arquitectura BCE, 8 Proxies, 15 handlers de `JobQueueService` y Outbox Workers.
- [D_Entidad_Relacion](D_entidad_Relacion/D_Entidad_Relacion.md): Modelo relacional (65 tablas reales en `public`, 4 vistas materializadas, 54 RPCs invocables).
- [Maquinas_de_Estados](Maquinas_de_Estados.md): Estados GoF de Campañas (5 estados) y `SystemHealthGovernor`.
