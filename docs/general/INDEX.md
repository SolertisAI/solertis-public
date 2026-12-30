# Índice Maestro de Documentación — Solertis

Este índice centraliza la arquitectura técnica, los flujos funcionales, el modelado de datos y la infraestructura operativa de **Solertis**. La documentación está diseñada para ser navegable mediante enlaces wiki (`NombreArchivo`).

---

## 1. Organización de la Documentación

La documentación se estructura en la **Raíz** y **4 bloques temáticos** especializados:

- **Raíz**: Visión global, glosario, arquitectura de componentes y clases, despliegue, máquinas de estado, estado actual, deudas técnicas, plan de contingencia y roadmap.
- **`casos_de_uso/`**: 6 diagramas por actor (`CU_Actor_01`..`06`) + especificaciones de casos de uso (`CU01`..`CU24`, con `CU17_CU18` y `CU23`/`CU24` consolidados).
- **`diagramas_de_secuencia/`**: Flujos transversales reutilizables (`DS_Ingesta_Edge_AI`, `DS_Evaluacion_Ragas_Asincrona`, `DS_Borde_HTTP_y_RateLimit`, `DS_Cola_Trabajos_y_Outbox`).
- **`D_entidad_Relacion/`**: Modelo de datos maestro (`D_Entidad_Relacion`), 7 sub-modelos de dominio (`DER_01`..`DER_07`) y registro histórico (`Historial_Migracion_BD`).
- **`Recursos_hardware/`**: Matriz consolidada (`00_Matriz_Resumen_Hardware`), fichas por capa de infraestructura (`01`..`09`) y análisis asintótico (`Ordenes_Complejidad_Big_O`).

---

## 2. Rutas de Lectura Recomendadas por Perfil

- **Nuevo Desarrollador (Onboarding)**:
  `[Glosario](Glosario.md)` → `[General](General.md)` → `[D_CU](D_CU.md)` → `[CU_Actor_01_Tecnico_Creador](casos_de_uso/CU_Actor_01_Tecnico_Creador.md)` → `[D_Componentes_Global](D_Componentes_Global.md)` → `[CU01_Crear_Configurar_Nodo_RAG](casos_de_uso/CU01_Crear_Configurar_Nodo_RAG.md)` / `[CU08_Consulta_Chat_RAG_ReAct](casos_de_uso/CU08_Consulta_Chat_RAG_ReAct.md)`
- **Arquitecto / Tech Lead**:
  `[D_Componentes_Detallado](D_Componentes_Detallado.md)` → `[D_Clases_general](D_Clases_general.md)` → `[D_Entidad_Relacion](D_entidad_Relacion/D_Entidad_Relacion.md)` → `[Maquinas_de_Estados](Maquinas_de_Estados.md)` → `[D_Despliegue_Global](D_Despliegue_Global.md)`
- **Operaciones / SRE / Finanzas**:
  `[Estado_Proyecto](Estado_Proyecto.md)` → `[Deudas_Tecnicas](Deudas_Tecnicas.md)` → `[Plan_Contingencia_Alta_Demanda](Plan_Contingencia_Alta_Demanda.md)` → `[00_Matriz_Resumen_Hardware](Recursos_hardware/00_Matriz_Resumen_Hardware.md)`

---

## 3. Catálogo Completo de Documentos

### Raíz (Arquitectura Global, Estado, Operación y Roadmap)

| Documento | Descripción |
| :--- | :--- |
| `[INDEX](INDEX.md)` | Este índice maestro y rutas de lectura por perfil. |
| `[General](General.md)` | Visión general de la plataforma, pilares tecnológicos y ecosistema Solertis. |
| `[Glosario](Glosario.md)` | Glosario técnico y de dominio (Arquitectura, IA/GraphRAG, Seguridad/Infra, Economía y **Niveles de Seguridad Transaccional ACID/Locking**). |
| `[D_CU](D_CU.md)` | Diagrama global de casos de uso y mapa de actores. |
| `[D_Componentes_Global](D_Componentes_Global.md)` | Vista de alto nivel de los componentes Frontend, Backend, Datos e IA. |
| `[D_Componentes_Detallado](D_Componentes_Detallado.md)` | Desglose interno de módulos, servicios y límites BCE. |
| `[D_Clases_general](D_Clases_general.md)` | Diagrama general de clases, entidades de dominio y patrones GoF/GRASP. |
| `[D_Despliegue_Global](D_Despliegue_Global.md)` | Topología de despliegue (Vercel, Render, Supabase, Upstash Redis, Neo4j). |
| `[Maquinas_de_Estados](Maquinas_de_Estados.md)` | Ciclos de vida y transiciones de estado (Nodos, Ingesta, Escrow, Evaluaciones). |
| `[Estado_Proyecto](Estado_Proyecto.md)` | Estado actual de implementación, madurez por módulo y cobertura. |
| `[Deudas_Tecnicas](Deudas_Tecnicas.md)` | Registro priorizado de deudas técnicas y compromisos arquitectónicos. |
| `[Plan_Contingencia_Alta_Demanda](Plan_Contingencia_Alta_Demanda.md)` | Estrategias de mitigación, degradación controlada y escalado ante picos de carga. |
| `[Mejoras_Futuras](Mejoras_Futuras.md)` | Roadmap técnico, evolución de GraphRAG y nuevas capacidades planificadas. |

### `casos_de_uso/`

#### Diagramas por Actor

| Documento | Actor / Alcance |
| :--- | :--- |
| `[CU_Actor_01_Tecnico_Creador](casos_de_uso/CU_Actor_01_Tecnico_Creador.md)` | Técnico / Creador de nodos RAG, ingesta y configuración MCP. |
| `[CU_Actor_02_Consumidor_Agente](casos_de_uso/CU_Actor_02_Consumidor_Agente.md)` | Consumidor humano o Agente IA (Chat ReAct, Gateway OpenAI, MCP). |
| `[CU_Actor_03_Contribuidor_Evaluador](casos_de_uso/CU_Actor_03_Contribuidor_Evaluador.md)` | Contribuidor RLHF y Evaluador de calidad (RAGAS, comunidad). |
| `[CU_Actor_04_Administrador](casos_de_uso/CU_Actor_04_Administrador.md)` | Administrador de plataforma (Tesorería, RBAC, monitoreo). |
| `[CU_Actor_05_Usuario_General](casos_de_uso/CU_Actor_05_Usuario_General.md)` | Usuario general (Recargas, perfil, privacidad, exploración del catálogo). |
| `[CU_Actor_06_Sistema_Autonomo](casos_de_uso/CU_Actor_06_Sistema_Autonomo.md)` | Sistema autónomo (Watchdog, Heartbeat AuraDB, Janitor, Health Governor CU23/CU24). |

#### Especificaciones de Casos de Uso (`CU01`..`CU24`)

| Documento | Descripción |
| :--- | :--- |
| `[CU01_Crear_Configurar_Nodo_RAG](casos_de_uso/CU01_Crear_Configurar_Nodo_RAG.md)` | Creación y configuración de un nodo GraphRAG (BYODB / storage tier). |
| `[CU02_Ingestar_Fuentes](casos_de_uso/CU02_Ingestar_Fuentes.md)` | Ingesta de documentos, chunking y vectorización Edge AI / servidor. |
| `[CU03_Configurar_Tools_Skills_Prompts_MCP](casos_de_uso/CU03_Configurar_Tools_Skills_Prompts_MCP.md)` | Configuración de herramientas, skills, prompts y servidores MCP asociados. |
| `[CU04_Crear_Financiar_Campana_Escrow](casos_de_uso/CU04_Crear_Financiar_Campana_Escrow.md)` | Creación y fondeo de campañas de evaluación/RLHF con retención Escrow. |
| `[CU05_Evaluar_Ragas_Podar_Grafo](casos_de_uso/CU05_Evaluar_Ragas_Podar_Grafo.md)` | Ejecución de evaluación RAGAS y poda semántica del grafo. |
| `[CU06_Gestionar_Aprendizaje_Continuo](casos_de_uso/CU06_Gestionar_Aprendizaje_Continuo.md)` | Gestión de aprendizaje continuo, Utility Ledger y Capture Funnel. |
| `[CU07_Publicar_Gestionar_Nodo_MCP](casos_de_uso/CU07_Publicar_Gestionar_Nodo_MCP.md)` | Publicación y ciclo de vida de un nodo como servidor MCP. |
| `[CU08_Consulta_Chat_RAG_ReAct](casos_de_uso/CU08_Consulta_Chat_RAG_ReAct.md)` | Consulta conversacional híbrida GraphRAG con razonamiento ReAct. |
| `[CU09_Invocar_Herramienta_MCP](casos_de_uso/CU09_Invocar_Herramienta_MCP.md)` | Invocación de herramientas MCP externas con proxy SSRF. |
| `[CU10_Gestionar_API_Keys_Consumo](casos_de_uso/CU10_Gestionar_API_Keys_Consumo.md)` | Emisión, rotación y seguimiento de consumo de API Keys. |
| `[CU11_Gateway_OpenAI_Compatible](casos_de_uso/CU11_Gateway_OpenAI_Compatible.md)` | Consumo del nodo mediante endpoint compatible con la API de OpenAI. |
| `[CU12_Consumir_RAG_Servidor_MCP](casos_de_uso/CU12_Consumir_RAG_Servidor_MCP.md)` | Consumo de un nodo Solertis desde clientes MCP externos. |
| `[CU13_Comunidad_RAG_Fork_Estrella_Discusiones](casos_de_uso/CU13_Comunidad_RAG_Fork_Estrella_Discusiones.md)` | Interacción comunitaria: forks, estrellas y discusiones sobre nodos. |
| `[CU14_Contribuir_RLHF_Experiencias](casos_de_uso/CU14_Contribuir_RLHF_Experiencias.md)` | Aporte de feedback humano (RLHF) y experiencias recompensadas. |
| `[CU15_Votar_Nodo_MCP_Likes_Dislikes](casos_de_uso/CU15_Votar_Nodo_MCP_Likes_Dislikes.md)` | Votación y reputación de servidores/nodos MCP. |
| `[CU16_Gestionar_Feedback_Documentacion](casos_de_uso/CU16_Gestionar_Feedback_Documentacion.md)` | Gestión de feedback sobre documentación y calidad de nodos. |
| `[CU17_CU18_Financiero_Tesoreria](casos_de_uso/CU17_CU18_Financiero_Tesoreria.md)` | Operaciones administrativas de tesorería, liquidaciones y auditoría financiera. |
| `[CU19_ETL_Costos_Operativos](casos_de_uso/CU19_ETL_Costos_Operativos.md)` | ETL de costos operativos multi-proveedor e importación CSV. |
| `[CU20_Recargar_Saldo_PayPal](casos_de_uso/CU20_Recargar_Saldo_PayPal.md)` | Recarga de saldo en créditos/centavos mediante PayPal. |
| `[CU21_Gestionar_Perfil_Privacidad](casos_de_uso/CU21_Gestionar_Perfil_Privacidad.md)` | Gestión de perfil, MFA (AAL2), BYOK y preferencias de privacidad. |
| `[CU22_Explorar_Catalogo_Global](casos_de_uso/CU22_Explorar_Catalogo_Global.md)` | Exploración, búsqueda y filtrado del catálogo público de nodos. |
| `[CU23_Monitoreo_Autonomo_Recursos](casos_de_uso/CU23_Monitoreo_Autonomo_Recursos.md)` | Monitoreo autónomo de recursos, cuotas y salud de infraestructura (`CU23` y extensión `CU24`). |

### `diagramas_de_secuencia/`

| Documento | Descripción |
| :--- | :--- |
| `[DS_Ingesta_Edge_AI](diagramas_de_secuencia/DS_Ingesta_Edge_AI.md)` | Flujo transversal de ingesta y vectorización ONNX en Web Worker / servidor. |
| `[DS_Evaluacion_Ragas_Asincrona](diagramas_de_secuencia/DS_Evaluacion_Ragas_Asincrona.md)` | Flujo asíncrono de evaluación RAGAS en cola de trabajos. |
| `[DS_Borde_HTTP_y_RateLimit](diagramas_de_secuencia/DS_Borde_HTTP_y_RateLimit.md)` | Flujo de borde HTTP, autenticación, autorización y limitación de tasa. |
| `[DS_Cola_Trabajos_y_Outbox](diagramas_de_secuencia/DS_Cola_Trabajos_y_Outbox.md)` | Flujo de Outbox Pattern, `JobQueueService` y `SystemHealthGovernor`. |

### `D_entidad_Relacion/`

| Documento | Descripción |
| :--- | :--- |
| `[D_Entidad_Relacion](D_entidad_Relacion/D_Entidad_Relacion.md)` | Diagrama Entidad-Relación maestro del sistema. |
| `[DER_01_Identidad_Billetera_PayPal](D_entidad_Relacion/DER_01_Identidad_Billetera_PayPal.md)` | Identidad, perfiles, RBAC, billetera virtual y recargas PayPal. |
| `[DER_02_Nodos_RAG_Config_Fuentes_Ingesta](D_entidad_Relacion/DER_02_Nodos_RAG_Config_Fuentes_Ingesta.md)` | Nodos RAG, configuración, BYODB, fuentes y trabajos de ingesta. |
| `[DER_03_Campanas_Escrow_RLHF_RAGAS](D_entidad_Relacion/DER_03_Campanas_Escrow_RLHF_RAGAS.md)` | Campañas, retenciones Escrow, contribuciones RLHF y métricas RAGAS. |
| `[DER_04_Aprendizaje_Continuo_Utility_Ledger](D_entidad_Relacion/DER_04_Aprendizaje_Continuo_Utility_Ledger.md)` | Aprendizaje continuo, Utility Ledger y Capture Funnel. |
| `[DER_05_Servidores_MCP_Comunidad_Scripts_Discusiones](D_entidad_Relacion/DER_05_Servidores_MCP_Comunidad_Scripts_Discusiones.md)` | Servidores MCP, forks, votos, scripts y discusiones comunitarias. |
| `[DER_06_Finanzas_Admin_Tesoreria_Costos_Matviews](D_entidad_Relacion/DER_06_Finanzas_Admin_Tesoreria_Costos_Matviews.md)` | Tesorería administrativa, libro mayor de costos y 4 vistas materializadas. |
| `[DER_07_Grafo_Vectores_Neo4j](D_entidad_Relacion/DER_07_Grafo_Vectores_Neo4j.md)` | Modelo de grafo en Neo4j (`:Dato`, `:Concepto`, `:REFIERE_A`) y vectores. |
| `[Historial_Migracion_BD](D_entidad_Relacion/Historial_Migracion_BD.md)` | Registro cronológico de migraciones y estrategia Expand-and-Contract. |

### `Recursos_hardware/`

| Documento                              | Descripción                                                                   |
| :------------------------------------- | :---------------------------------------------------------------------------- |
| `[00_Matriz_Resumen_Hardware](Recursos_hardware/00_Matriz_Resumen_Hardware.md)`       | Matriz comparativa consolidada de límites, costos y capacidades por servicio. |
| `[01_Cliente_Navegador_Edge](Recursos_hardware/01_Cliente_Navegador_Edge.md)`        | Requisitos y perfil de cómputo del navegador cliente (Web Workers / ONNX).    |
| `[02_Vercel_Edge_CDN](Recursos_hardware/02_Vercel_Edge_CDN.md)`               | Recursos y límites del frontend en Vercel Edge / CDN.                         |
| `[03_Render_Backend_API_Workers](Recursos_hardware/03_Render_Backend_API_Workers.md)`    | Capacidad de CPU/RAM de la API Express y workers en Render.                   |
| `[04_Render_Neo4j_Community_Docker](Recursos_hardware/04_Render_Neo4j_Community_Docker.md)` | Dimensionamiento de Neo4j Community en Docker sobre Render.                   |
| `[05_Upstash_Redis](Recursos_hardware/05_Upstash_Redis.md)`                 | Límites de memoria, comandos y colas en Upstash Redis.                        |
| `[06_Supabase_Cloud](Recursos_hardware/06_Supabase_Cloud.md)`                | Cuotas de PostgreSQL, Auth, Vault KMS y RLS en Supabase Cloud.                |
| `[07_Neo4j_AuraDB_Personal_y_BYODB](Recursos_hardware/07_Neo4j_AuraDB_Personal_y_BYODB.md)` | Límites y conectividad para Neo4j AuraDB Personal y instancias BYODB.         |
| `[08_Pinecone_Cloud_BYODB](Recursos_hardware/08_Pinecone_Cloud_BYODB.md)`          | Índices vectoriales y cuotas para Pinecone Cloud en modo BYODB.               |
| `[09_Servicios_Externos_APIs](Recursos_hardware/09_Servicios_Externos_APIs.md)`       | Cuotas y latencias de APIs externas (LLMs, PayPal, MCP externos).             |
| `[Ordenes_Complejidad_Big_O](Recursos_hardware/Ordenes_Complejidad_Big_O.md)`        | Análisis de complejidad temporal y espacial de algoritmos clave.              |