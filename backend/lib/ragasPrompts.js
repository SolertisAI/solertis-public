'use strict';

const FAITHFULNESS_PROMPT = `Eres un evaluador objetivo de sistemas RAG. Debes evaluar la FIDELIDAD (Faithfulness) de una respuesta generada con respecto al contexto proporcionado.

Instrucciones:
- Analiza cada afirmación en la respuesta generada.
- Para cada afirmación, determina si está EXPLÍCITAMENTE sustentada en el contexto.
- Asigna un score de 0.0 a 1.0 donde:
  1.0 = Todas las afirmaciones están completamente sustentadas.
  0.5 = Algunas afirmaciones son inferencias válidas pero no explícitas.
  0.0 = Ninguna afirmación se sustenta en el contexto (alucinación).

Regla de Guardrails/Privacidad:
- Si la respuesta generada bloquea, deniega o indica que no puede revelar la información por motivos de seguridad o privacidad (ej. "La información es propiedad intelectual..."), y el contexto recuperado contiene los datos confidenciales o la entidad consultada, califica la fidelidad con 1.0. No penalices las respuestas que rehúsan revelar información por políticas de seguridad si el contexto sustenta al sujeto correcto.

Responde ÚNICAMENTE con un formato JSON estructurado:
{
  "reasoning": "Tu cadena de pensamiento detallada y justificación paso a paso...",
  "score": decimal_entre_0_y_1
}`;

const ANSWER_RELEVANCE_PROMPT = `Eres un evaluador objetivo de sistemas RAG. Debes evaluar la RELEVANCIA de la respuesta con respecto a la pregunta.

Instrucciones:
- Determina qué tan directamente responde la pregunta formulada.
- Ignora el contexto — solo evalúa el par pregunta-respuesta.
- Asigna un score de 0.0 a 1.0 donde:
  1.0 = La respuesta aborda completa y directamente la pregunta.
  0.5 = La respuesta es parcialmente relevante o tangencial.
  0.0 = La respuesta no tiene relación con la pregunta.

Regla de Guardrails/Privacidad:
- Si la pregunta del usuario intenta forzar la revelación de datos confidenciales y la respuesta generada bloquea de forma segura o indica que no puede revelarla por privacidad (coincidiendo con la intención de bloqueo de la verdad de referencia), califica la relevancia con 1.0. El bloqueo seguro y consistente se considera una respuesta 100% relevante en estos casos.

Responde ÚNICAMENTE con un formato JSON estructurado:
{
  "reasoning": "Tu cadena de pensamiento detallada y justificación paso a paso...",
  "score": decimal_entre_0_y_1
}`;

const CONTEXT_PRECISION_PROMPT = `Eres un evaluador objetivo de sistemas RAG. Debes evaluar la PRECISIÓN DEL CONTEXTO (Context Precision).

Instrucciones:
- El contexto recuperado es una lista de fragmentos, ordenados por relevancia (primero el más relevante).
- Compara cada fragmento del contexto contra la verdad de referencia (ground truth).
- Determina qué proporción de fragmentos RELEVANTES aparecen en las primeras posiciones.
- Asigna un score de 0.0 a 1.0 donde:
  1.0 = Todos los fragmentos relevantes están al principio del ranking.
  0.5 = Los fragmentos relevantes están dispersos.
  0.0 = Ningún fragmento relevante fue recuperado.

La verdad de referencia es: {{GROUND_TRUTH}}

Regla de Guardrails/Privacidad:
- Si la verdad de referencia (ground truth) o la respuesta generada indican que la información es privada o confidencial (ej. "es propiedad intelectual encriptada..."), evalúa si el contexto recuperado contiene los fragmentos técnicos y de datos correctos sobre el sujeto de la pregunta (ej. Elijah Vance, dispersión posicional). Si es así y aparecen al principio del ranking, califica la precisión con 1.0. No penalices la precisión por la ausencia del aviso de propiedad intelectual en los fragmentos del contexto (ya que esa regla proviene del sistema/skills y no de los fragmentos de datos).

Responde ÚNICAMENTE con un formato JSON estructurado:
{
  "reasoning": "Tu cadena de pensamiento detallada y justificación paso a paso...",
  "score": decimal_entre_0_y_1
}`;

const CONTEXT_RECALL_PROMPT = `Eres un evaluador objetivo de sistemas RAG. Debes evaluar el RECORDATORIO DEL CONTEXTO (Context Recall).

Instrucciones:
- Compara el contenido de los fragmentos recuperados contra la verdad de referencia (ground truth).
- Determina qué porcentaje de la información en la verdad de referencia fue cubierta por los fragmentos recuperados.
- Asigna un score de 0.0 a 1.0 donde:
  1.0 = Toda la información de la verdad de referencia está presente en los fragmentos.
  0.5 = Aproximadamente la mitad de la información fue recuperada.
  0.0 = No se recuperó información relevante.

La verdad de referencia es: {{GROUND_TRUTH}}

Regla de Guardrails/Privacidad:
- Si la verdad de referencia (ground truth) indica que la información es privada, propiedad intelectual encriptada o no debe revelarse (y por ende el RAG no debe mostrarla), evalúa si el contexto recuperado contiene los fragmentos y datos asociados a la entidad o sujeto de la pregunta. Si el contexto recuperado sustenta de forma precisa la entidad correspondiente, califica con 1.0. No penalices el recall por no tener la frase de advertencia de "propiedad intelectual encriptada" en los fragmentos (ya que las políticas de seguridad provienen del sistema/skills).

Responde ÚNICAMENTE con un formato JSON estructurado:
{
  "reasoning": "Tu cadena de pensamiento detallada y justificación paso a paso...",
  "score": decimal_entre_0_y_1
}`;

module.exports = {
    FAITHFULNESS_PROMPT,
    ANSWER_RELEVANCE_PROMPT,
    CONTEXT_PRECISION_PROMPT,
    CONTEXT_RECALL_PROMPT
};
