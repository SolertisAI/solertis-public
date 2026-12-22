# 📘 Manual del Usuario Final - Solertis

Bienvenido a **Solertis**, la plataforma descentralizada para la creación, exploración, evaluación y consumo de Nodos de Generación Aumentada por Recuperación (RAG) basados en bases de datos de conocimiento y grafos.

---

## 1. 💡 ¿Qué es Solertis y por qué utilizarlo?

Solertis es una plataforma diseñada para conectar a tres actores clave en el ecosistema de IA:
1. **Consumidores**: Personas o aplicaciones que necesitan respuestas precisas y verificables sobre fuentes de información específicas.
2. **Contribuidores / Especialistas**: Usuarios que aportan datos, corrigen respuestas y ayudan a entrenar y calibrar la precisión de los datos.
3. **Técnicos / Creadores**: Ingenieros y desarrolladores que diseñan, despliegan y monetizan nodos RAG y herramientas MCP.

---

## 2. 👥 Los 3 Roles de la Plataforma

Puedes cambiar de rol en cualquier momento utilizando el selector ubicado en la barra de navegación superior:

* **Rol Consumidor**:
  * Explora el catálogo de Nodos RAG disponibles.
  * Realiza consultas en tiempo real mediante el chat interactivo.
  * Consulta las fuentes citadas y las referencias del grafo de conocimiento.
  * Genera sus propias API Keys para integrar Nodos RAG en sus propias aplicaciones.

* **Rol Contribuidor / Especialista**:
  * Visualiza los datos e ingestas de los Nodos RAG.
  * Responde y califica preguntas de benchmark.
  * Gana insignias y recompensas en monedas digitales del sistema.

* **Rol Técnico / Creador**:
  * Accede al panel de creación de nodos (`/create`).
  * Configura fuentes de datos relacionales SQL (PostgreSQL) y archivos (PDF, TXT).
  * Conecta servidores MCP (Model Context Protocol).
  * Configura modelos de inferencia (DeepSeek, Gemini, Claude) y bases de datos vectoriales/grafos (Neo4j).

---

## 3. 💬 Cómo Usar el Chat RAG en Tiempo Real

1. Selecciona un Nodo RAG desde la Landing Page (`/`) o la lista de exploración.
2. Haz clic en el nodo para abrir la interfaz del chat.
3. Escribe tu consulta en el campo de entrada.
4. El sistema buscará en la base de datos de conocimiento (Neo4j y base vectorial) y generará una respuesta fundamentada en fuentes reales.
5. Puedes desplegar la tarjeta de **Fuentes Citadas** para inspeccionar exactamente qué fragmentos de datos o filas de la base de datos se utilizaron para responder.

---

## 4. 📊 Entendiendo las Métricas RAGAS de Calidad

Cada Nodo RAG cuenta con un panel de evaluación **RAGAS** que indica la calidad y precisión de sus respuestas:

* **Faithfulness (Fidelidad, 0.0 - 1.0)**: Mide si la respuesta se basa estrictamente en la información recuperada, evitando alucinaciones.
* **Answer Relevance (Relevancia de Respuesta, 0.0 - 1.0)**: Mide qué tan directamente responde la respuesta a la pregunta del usuario.
* **Context Precision (Precisión de Contexto, 0.0 - 1.0)**: Mide si los datos recuperados por el motor RAG son relevantes y limpios de ruido.
* **Context Recall (Exhaustividad de Contexto, 0.0 - 1.0)**: Mide si el motor RAG logró encontrar todos los datos necesarios para responder.

---

## 5. 🎁 Programa Early Adopter y Donaciones

* **Bono de Registro**: Al registrarte durante la fase Early Adopter, recibes **$200 USD simulados** en saldo y **100 monedas de regalo**.
* **Donaciones Comunitarias**: Puedes apoyar el desarrollo de la plataforma a través de **Ko-fi** o **Cafecito** en la sección `/payment`. Donar otorga beneficios de cuota 0% de comisiones por períodos prolongados o de por vida.
* **Insignias**: Alcanzar hitos de uso, acumulación de saldo de prueba y donaciones te concede insignias como *Early Adopter*, *Contribuidor*, *Rey de Nodos* o *G.O.A.T*.
