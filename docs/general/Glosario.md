# Glosario Técnico y de Dominio — Solertis

Definiciones concisas de los conceptos arquitectónicos, de inteligencia artificial, seguridad, infraestructura y economía utilizados en la documentación de **Solertis**.

---

## 1. Arquitectura y Patrones

| Término | Definición |
| :--- | :--- |
| **BCE (Boundary-Control-Entity)** | Patrón arquitectónico que separa las fronteras de entrada/salida (*Boundary*: rutas HTTP, UI, adaptadores), la lógica de orquestación y reglas de caso de uso (*Control*) y los modelos/persistencia de dominio (*Entity*). |
| **Fabricación Pura (GRASP)** | Principio de asignación de responsabilidades que delega comportamientos transversales o de infraestructura a clases de servicio dedicadas cuando no pertenecen naturalmente a ninguna entidad de dominio. |
| **GoF (Builder, Factory, Chain of Responsibility, Strategy, State, Proxy, Decorator)** | Catálogo de patrones de diseño aplicados en el backend y frontend: *Builder* (construcción de prompts/consultas), *Factory* (instanciación de conectores de almacenamiento/LLM), *Chain of Responsibility* (middlewares de borde HTTP y validación), *Strategy* (selección de motor RAG/storage tier), *State* (máquinas de estado de ingesta/escrow), *Proxy* (protección SSRF y gateway MCP) y *Decorator* (telemetría y caché). |
| **SSOT (Single Source of Truth)** | Principio de Fuente Única de Verdad: cada dato autoritativo (saldos, estados de campaña, configuración de nodo) reside en un único lugar canónico para evitar inconsistencias entre servicios. |
| **Expand-and-Contract** | Estrategia de migración de base de datos sin tiempo de inactividad: primero se añaden las nuevas columnas/tablas (*Expand*), se migra el código y los datos de forma compatible, y finalmente se eliminan las estructuras obsoletas (*Contract*). |
| **`workspaceMode`** | Preferencia de interfaz de usuario (`tecnico`, `contribuidor`, `consumidor`) que controla únicamente qué vistas se renderizan en el frontend; **no** otorga permisos en el backend (la autorización real es JWT + Ownership/RBAC). |
| **Single-flight** | Patrón de deduplicación de concurrencia donde múltiples solicitudes simultáneas para la misma clave (p. ej. carga de un modelo ONNX o consulta de caché) comparten una única promesa en vuelo evitando trabajo duplicado. |

---

## 2. IA, GraphRAG y Datos

| Término | Definición |
| :--- | :--- |
| **GraphRAG** | Arquitectura de Recuperación Aumentada por Generación híbrida que combina búsqueda vectorial semántica con navegación estructural sobre un Grafo de Conocimiento (Neo4j). |
| **`:Dato` y `:Concepto`** | Etiquetas principales de nodos en Neo4j: `:Dato` representa fragmentos de texto (*chunks*) con su vector de embedding; `:Concepto` representa entidades semánticas clave conectadas mediante relaciones como `:REFIERE_A`. |
| **Edge AI / ONNX** | Ejecución local de modelos de inferencia en formato **ONNX** mediante Web Workers en el navegador (o runtime Node.js en servidor) usando `@huggingface/transformers`, eliminando costos y exposición de datos hacia APIs externas de embeddings. |
| **`Xenova/multilingual-e5-small (384d)`** | Modelo de embeddings multilingüe en formato ONNX que genera vectores densos de **384 dimensiones**, utilizado como espacio vectorial compartido entre la ingesta en cliente y las consultas en servidor. |
| **RAGAS** | Framework de evaluación cuantitativa para pipelines RAG. Mide: **Faithfulness** (fidelidad al contexto recuperado), **Answer Relevance** (pertinencia de la respuesta), **Context Recall** (cobertura del contexto recuperado frente a la verdad base) y **Factual Correctness** (exactitud factual). |
| **$\Delta Q$ / Semantic Lift** | Métrica que cuantifica la ganancia neta de calidad ($\Delta Q$) o mejora semántica aportada por la recuperación híbrida sobre el grafo respecto a una línea base puramente vectorial o sin contexto. |
| **ARoG (Automated Reasoning over Graphs)** | Razonamiento automatizado sobre grafos de conocimiento para inferir rutas multi-salto entre conceptos y enriquecer el contexto antes de la síntesis del LLM. |
| **ReAct** | Patrón de agente (*Reasoning + Acting*) que alterna pasos de razonamiento explícito con invocación de herramientas (búsqueda en grafo, herramientas MCP) hasta construir una respuesta fundamentada. |
| **MCP (Model Context Protocol)** | Protocolo estándar abierto para exponer herramientas, recursos y nodos RAG como servidores interoperables consumibles por agentes de IA (Claude Desktop, Cursor, LangChain) o invocables desde Solertis. |
| **Utility Ledger** | Registro contable de utilidad que evalúa qué fragmentos (`:Dato`), conceptos o experiencias aportan valor real en consultas exitosas para guiar la poda y el aprendizaje continuo. |
| **Capture Funnel** | Embudo de captura que filtra, estructura y promueve interacciones valiosas (consultas, correcciones RLHF) hacia conocimiento reutilizable o datasets de evaluación. |
| **Outbox Pattern** | Patrón de mensajería transaccional donde los eventos/trabajos asíncronos se persisten primero en una tabla de salida dentro de la misma transacción de base de datos antes de ser despachados a colas (Redis) o workers. |
| **Cypher** | Lenguaje declarativo de consultas sobre grafos utilizado por Neo4j para recuperar nodos (`:Dato`, `:Concepto`), relaciones (`:REFIERE_A`) y ejecutar búsquedas vectoriales híbridas. |
| **ETL (Extract, Transform, Load)** | Proceso automatizado de extracción, transformación y carga de datos de facturación/costos desde proveedores externos (Supabase, Neo4j Aura, Render, CSV) hacia `operational_costs` (`CU19`). |
| **ACID (Atomicity, Consistency, Isolation, Durability)** | Propiedades transaccionales garantizadas por PostgreSQL y las RPCs `SECURITY DEFINER` de Solertis para operaciones financieras, Escrow y liquidaciones sin condiciones de carrera. |
| **Fork** | Copia derivada de un nodo RAG público (`rag_forks` / `rag_nodes.parent_rag_id`) que permite a la comunidad experimentar y evolucionar un conocimiento base preservando trazabilidad al autor original (`CU13`). |

---

## 3. Infraestructura y Seguridad

| Término | Definición |
| :--- | :--- |
| **BYODB (Bring Your Own Database)** | Modalidad donde el creador conecta su propia instancia externa de base de datos (Neo4j AuraDB o Pinecone) para almacenar los vectores y el grafo de sus nodos. |
| **BYOK (Bring Your Own Key)** | Modalidad donde el usuario aporta su propia clave de API de proveedor LLM (OpenAI, Anthropic, etc.), almacenada de forma cifrada para imputar el consumo directamente a su cuenta. |
| **`storage_tier` (`aura_personal`, `render_community`, `byodb`)** | Clasificación del nivel de almacenamiento asignado a un nodo RAG: instancia compartida/gestionada en Render Neo4j Community (`render_community`), instancia personal en Neo4j AuraDB (`aura_personal`) o base de datos propia del usuario (`byodb`). |
| **RLS (Row Level Security)** | Políticas de seguridad a nivel de fila en PostgreSQL (Supabase) que restringen el acceso de lectura y escritura según el identificador y rol del usuario autenticado. |
| **`RPC SECURITY DEFINER`** | Funciones almacenadas en PostgreSQL que se ejecutan con los privilegios del propietario de la función (previa validación estricta de contexto), usadas para operaciones atómicas críticas como movimientos de saldo o Escrow. |
| **Supabase Vault KMS (Key Management Service) / Envelope Encryption** | Gestión de secretos y cifrado por sobre (*Envelope Encryption*) respaldado por el KMS (*Key Management Service*) de Supabase Vault para proteger credenciales BYODB, API keys y secretos BYOK en reposo. |
| **AAL2 (Authenticator Assurance Level 2 / MFA TOTP)** | Nivel de aseguramiento de autenticación multifactor mediante **TOTP** (*Time-based One-Time Password*) exigido para acciones sensibles de administración, tesorería o gestión de credenciales críticas. |
| **JWT (JSON Web Token)** | Token firmado criptográficamente emitido por Supabase Auth que transporta identidad (`sub`), expiración y nivel MFA (`aal`), enviado por cookie `HttpOnly` (`solertis_session`) o cabecera `Authorization: Bearer`. |
| **GoTrue** | Servicio de autenticación de Supabase Auth encargado de emitir, verificar y revocar tokens JWT, sesiones y factores MFA TOTP. |
| **SSE (Server-Sent Events)** | Protocolo HTTP unidireccional de streaming (`text/event-stream`) usado para entregar tokens progresivos en el Chat RAG (`CU08`) y mantener el transporte de sesiones del Servidor MCP (`CU12`). |
| **GDPR (General Data Protection Regulation)** | Marco normativo de privacidad implementado en `CU21` mediante consentimiento explícito, portabilidad/exportación de datos (`GET /api/users/export`) y derecho al olvido/anonimización (`DELETE /api/users/forget`). |
| **Hard Cap (Freno de Mano Global 85%)** | Umbral de protección administrado por `CommunityQuotaAndHardCapGuard` que detiene automáticamente el aprovisionamiento de nuevos RAGs en `render_community` cuando el uso supera el 85% de capacidad, derivando solicitudes a `community_rag_waitlist`. |
| **RBAC (`SUPER_ADMIN`, `FINANCE`, `AUDITOR`)** | Control de acceso basado en roles administrativos internos: `SUPER_ADMIN` (control total de plataforma), `FINANCE` (tesorería, liquidaciones y pagos) y `AUDITOR` (lectura y trazabilidad sin mutación). |
| **SSRF Protection Proxy** | Proxy saliente que valida esquemas, resuelve DNS y bloquea rangos de IP privados/locales antes de ejecutar peticiones hacia servidores MCP externos o webhooks configurados por usuarios. |
| **`AdaptivePollScheduler`** | Planificador adaptativo de sondeo (*polling*) que ajusta dinámicamente los intervalos de consulta de estado (por ejemplo, trabajos asíncronos o colas) según la carga y la tasa de cambios observada. |

---

## 4. Economía y Negocio

| Término | Definición |
| :--- | :--- |
| **Escrow** | Cuenta o retención temporal en garantía (`escrow_holds`) donde se bloquean fondos de una campaña hasta que se validan las contribuciones o se liquidan los pagos correspondientes. |
| **RLHF (Reinforcement Learning from Human Feedback)** | Proceso mediante el cual contribuidores humanos evalúan, corrigen o califican respuestas de nodos RAG a cambio de recompensas económicas o reputación, alimentando la mejora continua. |
| **`credits` / `cents`** | Unidades contables canónicas de la plataforma para saldos, precios por llamada (`price_per_call`), fondos de recompensa (`reward_pool_cents`) y liquidaciones. *Nota: reemplaza al término heredado `RLC` utilizado en versiones anteriores de la documentación.* |

---

## 5. Niveles de Seguridad Transaccional (ACID y Cerramiento)

Referencia rápida de los criterios usados en las tablas **Niveles de Seguridad Transaccional (ACID y Cerramiento)** debajo de cada diagrama de secuencia (`casos_de_uso/CU*.md` y `diagramas_de_secuencia/DS_*.md`).

### 5.1 Aislamiento (*Isolation* — ANSI SQL)
Responde a **qué tanto puede ver una transacción los cambios sin confirmar de otra y cuánto duran los bloqueos**. En Solertis (Supabase PostgreSQL), el nivel por defecto es **`Read Committed`** reforzado con bloqueos de fila (`FOR UPDATE`, `SKIP LOCKED`) y control optimista (`version` / `state_version`).

| Nivel de Aislamiento | Lectura Sucia | Lectura No Repetible | Lectura Fantasma | Uso Típico |
| :--- | :---: | :---: | :---: | :--- |
| **Read Uncommitted** | Permite | Permite | Permite | Reportes aproximados / telemetría de alto volumen. |
| **Read Committed** *(default PostgreSQL)* | Evita | Permite | Permite | Aplicaciones web y CRUD / RPCs reforzadas con `FOR UPDATE`. |
| **Repeatable Read** | Evita | Evita | Permite\* | Exportaciones consistentes (*snapshots* multi-lectura). |
| **Serializable** | Evita | Evita | Evita | Ejecución estrictamente secuencial (máxima contención). |

### 5.2 Cerramiento (*Locking*)
Responde a **qué porción física o lógica de la base de datos se bloquea**:
1. **Nivel de BD:** bloquea la base completa (máxima contención; no usado en Solertis).
2. **Nivel de Tabla:** bloquea la tabla entera (evitado en Solertis usando `REFRESH MATERIALIZED VIEW CONCURRENTLY`).
3. **Nivel de Página:** bloquea grupos de registros en disco.
4. **Nivel de Fila *(estándar en Solertis)*:** bloquea únicamente las filas afectadas mediante `SELECT ... FOR UPDATE`, `FOR UPDATE SKIP LOCKED` (colas/outbox) o bloqueo optimista (`version`/`state_version` + `UNIQUE`).
5. **Nivel de Datos:** bloqueo teórico por columna individual (no implementado por DBMS comerciales).

### 5.3 Consistencia (*Consistency*)
Garantiza que toda transacción lleva los datos de un estado válido a otro cumpliendo esquemas y restricciones:
- **Fuerte (*Strong*):** todas las lecturas posteriores reflejan inmediatamente la última escritura confirmada (PostgreSQL primario en Supabase).
- **De sesión (*Session*):** *read-your-writes* garantizado para el propio usuario; otras sesiones pueden converger milisegundos después.
- **Prefijo constante (*Consistent Prefix*):** las actualizaciones siempre se observan en el orden causal correcto aunque con ligero retraso.
- **Eventual (*Eventual*):** sin garantía de orden inmediato, converge tras procesar colas/outbox o expirar TTL (`rag_sync_outbox` → Neo4j/Pinecone, `financial_events_outbox` → `kpi_monthly_projections`, cachés en Upstash Redis).

### 5.4 Durabilidad (*Durability*)
Garantiza la persistencia de los cambios confirmados ante caídas o reinicios:
- **Síncrona / Estricta (*Strict*):** escritura confirmada en disco/WAL antes de devolver éxito al cliente (Supabase PostgreSQL, Neo4j).
- **Asíncrona / Relajada (*Relaxed*):** persistencia diferida en segundo plano o lotes (`setImmediate`, telemetría `observation_records` best-effort).
- **En Memoria (*No Durability*):** datos volátiles en RAM que se pierden al reiniciar o desalojarse (Upstash Redis con `Eviction: ON`, `ipPreLimiter` y fallback LRU en Node.js).
