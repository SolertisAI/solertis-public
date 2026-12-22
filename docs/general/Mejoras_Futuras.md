# Lista Estratégica de Mejoras Futuras — Solertis

Este documento presenta la **Hoja de Ruta Estratégica y Mejoras Futuras** de **Solertis**, detallando las evoluciones tecnológicas planificadas a corto, mediano y largo plazo en el ecosistema RAG, MCP y Edge AI.

---

## 1. Roadmap Tecnológico Global (Mermaid Roadmap Diagram)

```mermaid
timeline
    title Hoja de Ruta Tecnológica y Evolución Futura de Solertis
    Q1 2027 : Fase 1 - Edge AI Multi-Modal & PGVector
            : Integración de embeddings de visión/audio en navegador (CLIP/Whisper ONNX)
            : Soporte nativo para PGVector (HNSW) en Supabase
    Q2 2027 : Fase 2 - Stream SSE Mejorado & Backpressure
            : Protocolo Server-Sent Events con control de flujo y backpressure
            : Transmisión en tiempo real de tokens de análisis de sentimiento
    Q3 2027 : Fase 3 - Orquestación Multi-Agente MCP & LLM Nodes
            : Delegación paralela entre clústeres MCP y enrutamiento dinámico
            : Publicación de LLM Nodes especializados (fine-tuned) en el marketplace
    Q4 2027 : Fase 4 - Ecosistema Web3 & Smart Contract Escrow
            : Migración opcional de fondos Escrow hacia contratos inteligentes (Solana / EVM)
            : Micro-recompensas descentralizadas para validadores RLHF
```

---

## 2. Descripción Detallada de las Mejoras Futuras

### 1. Edge AI Multi-Modal (Imágenes, Audio y Documentos Complejos)
- **Visión de Arquitectura**: Ampliar las capacidades de incrustación cliente (`ModelsStep.tsx` / `@huggingface/transformers`) incorporando modelos multi-modales ONNX como **CLIP** (para imágenes/diagramas) y **Whisper-tiny** (para transcripción directa de audio).
- **Impacto Técnico**: Permite ingestar archivos PDF con esquemas, tablas incrustadas e infografías sin requerir servicios de OCR externos ni enviar imágenes a la nube.
- **Beneficio de Negocio**: Reducción drástica de costos de infraestructura y capacidad de construir Grafos RAG Multi-Modales de alta fidelidad.

---

### 2. Soporte Nativo para Nuevos Vector Stores (Qdrant, Milvus y PGVector Native)
- **Visión de Arquitectura**: Desacoplar aún más la capa de persistencia mediante la consolidación de `VectorStoreFactory.js`. Se añadirán conectores nativos para **Qdrant**, **Milvus** y la extensión **PGVector** de Supabase con índices HNSW (Hierarchical Navigable Small World).
- **Impacto Técnico**: Brinda a los creadores de nodos RAG la flexibilidad de elegir la base de datos vectorial que mejor se adapte a sus requisitos de latencia, volumen o presupuesto.
- **Beneficio de Negocio**: Mayor adopción empresarial al permitir despliegues On-Premise o en nubes privadas utilizando bases de datos vectoriales de código abierto.

---

### 3. Streaming SSE Mejorado con Backpressure y Tokens de Opinión
- **Visión de Arquitectura**: Evolucionar la API de streaming (`control_ConsultarChatRAG` / `SSEStreamObserver`) hacia un protocolo robusto basado en **Server-Sent Events (SSE)** que incluya control de flujo (backpressure), tokens de razonamiento en tiempo real (CoT - Chain of Thought) y metadatos de análisis de sentimiento.
- **Impacto Técnico**: Evita el desbordamiento de búferes en el cliente ante respuestas masivas de modelos de altísima velocidad (ej. Groq / Gemini Flash) y permite pausar o reanudar el streaming de forma interactiva.
- **Beneficio de Negocio**: Experiencia de usuario (UX) fluida, estilo aplicaciones conversacionales de última generación.

---

### 4. Orquestación Multi-Agente MCP entre Clústeres (Tool Router Paralelo)
- **Visión de Arquitectura**: Ampliar la inferencia actual (`CU08`, donde el bucle ReAct ya está implementado en `ReActInferenceTemplate`) hacia flujos multi-agente paralelos donde un nodo RAG supervisor pueda delegar subtareas simultáneas entre múltiples servidores MCP conectados.
- **Impacto Técnico**: Inclusión de un enrutador inteligente de herramientas (Tool Router) con resolución de dependencias entre servidores MCP externos y agregación de resultados.
- **Beneficio de Negocio**: Escala Solertis hacia flujos complejos de automatización multi-agente coordinada.

---

### 5. Publicación de `LLM Node` Especializados (Modelos Fine-Tuned)
- **Visión de Arquitectura**: Incorporar un nuevo tipo de activo publicable en el catálogo (**`LLM Node`**) para que creadores y organizaciones publiquen modelos de lenguaje especializados (*fine-tuned* o adaptadores LoRA) con inferencia medida y cobro por token o por llamada, integrables directamente en los nodos RAG y servidores MCP.
- **Impacto Técnico**: Extensión del `ModelRegistry` y de las pasarelas `/v1` (`CU11`) y `/mcp/rags` (`CU12`) con aislamiento por `llm_node_id` y liquidación de ingresos vía `EscrowService`.
- **Beneficio de Negocio**: Abre una vertical adicional de monetización para especialistas en *fine-tuning* de modelos de dominio específico.

---

### 6. Micro-Recompensas RLHF en Smart Contracts / Web3 Escrow
- **Visión de Arquitectura**: Hibridar el sistema de cuentas en garantía temporal (`escrow_holds`) habilitando la liquidación de recompensas mediante **Smart Contracts** en redes de baja latencia (ej. Solana, Polygon o Base).
- **Impacto Técnico**: Publicación transparente del historial de validaciones RLHF en la cadena de bloques, garantizando la inmutabilidad de los benchmarks de reputación.
- **Beneficio de Negocio**: Atracción de una comunidad global de contribuidores descentralizados incentivados por micro-pagos instantáneos sin comisiones bancarias intermedias.

---

## 3. Matriz de Priorización Estratégica

| Mejora Futura | Complejidad | Impacto | Horizonte | Objetivo Clave |
| :--- | :--- | :--- | :--- | :--- |
| **Edge AI Multi-Modal** | Media | Alto | Short-term (Q1 2027) | Ingesta cliente de imágenes y audios. |
| **PGVector & Qdrant Support**| Media | Alto | Short-term (Q1 2027) | Flexibilidad de almacenamiento vectorial. |
| **SSE Backpressure Stream** | Baja | Medio | Mid-term (Q2 2027) | UX fluido en streaming de tokens. |
| **Orquestador Multi-Agente MCP** | Alta | Muy Alto | Mid-term (Q3 2027) | Flujos paralelos entre clústeres MCP. |
| **`LLM Node` Especializado** | Alta | Muy Alto | Mid-term (Q3 2027) | Publicación y monetización de LLMs fine-tuned. |
| **Smart Contract Escrow** | Alta | Medio | Long-term (Q4 2027) | Transparencia Web3 en recompensas RLHF. |

---

## 4. Enlaces Relacionados

- [General](General.md): Introducción y visión general de Solertis.
- [Deudas_Tecnicas](Deudas_Tecnicas.md): Registro analítico de deudas técnicas a resolver previamente.
- [D_Componentes_Global](D_Componentes_Global.md): Componentes de software que se extenderán con estas mejoras.
- [D_Despliegue_Global](D_Despliegue_Global.md): Infraestructura de despliegue sujeta a la inclusión de nuevos servicios.
- [D_Entidad_Relacion](D_entidad_Relacion/D_Entidad_Relacion.md): Evolución de base de datos relacional y vectorial.