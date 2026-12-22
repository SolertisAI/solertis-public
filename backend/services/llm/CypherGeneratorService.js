'use strict';

/**
 * @file llm/CypherGeneratorService.js
 * @description Servicio independiente para la generación, validación, ejecución y formateo de consultas Cypher.
 * Incluye sanitización de queries, whitelist de procedimientos y detección robusta de filtros ragId.
 */

const LLMHelper = require('../LLMHelper');
const Neo4jHelper = require('../Neo4jHelper');

// Procedimientos permitidos (solo lectura + utilidades seguras)
const ALLOWED_PROC_PATTERN = /^CALL\s+(db\.|apoc\.meta\.|apoc\.search\.|apoc\.spatial\.|apoc\.coll\.|apoc\.map\.|apoc\.date\.|apoc\.number\.|apoc\.text\.|apoc\.util\.)/i;
const DANGEROUS_PROCEDURES = /\bapoc\.(periodic|cypher\.run|refactor|import|export|trigger)\b/i;

/**
 * Sanitiza una query: elimina comentarios y neutraliza literales string.
 */
const sanitizeCypher = (query) => {
  return query
    .replace(/\/\/.*/g, '')
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/'[^']*'/g, "''")
    .replace(/"[^"]*"/g, '""');
};

/**
 * Valida si una consulta Cypher contiene operaciones de escritura.
 * Detecta mutaciones DML/DDL y procedimientos peligrosos.
 */
const isReadOnly = (query) => {
  const cleaned = sanitizeCypher(query);
  if (DANGEROUS_PROCEDURES.test(cleaned)) return false;
  const mutationRegex = /\b(CREATE|MERGE|SET|DELETE|REMOVE|DETACH|LOAD|DROP|ALTER|GRANT|REVOKE|SYSTEM|SHOW|USING|PERIODIC|EXPLAIN|PROFILE|TERMINATE|FOREACH)\b/i;
  if (mutationRegex.test(cleaned)) return false;
  const callMatches = cleaned.match(/\bCALL\s+[^\s({]+/gi);
  if (callMatches) {
    for (const callStmt of callMatches) {
      if (!ALLOWED_PROC_PATTERN.test(callStmt)) return false;
    }
  }
  return true;
};

/**
 * Valida que la consulta Cypher contenga el filtro por rag_id.
 * Busca tanto la propiedad literal como el parámetro $ragId.
 */
const hasRagIdFilter = (query) => {
  const cleaned = sanitizeCypher(query);
  return cleaned.includes('rag_id') && cleaned.includes('$ragId');
};

/**
 * Formatea recursivamente valores devueltos por Neo4j para serializarlos a texto plano amigable para el LLM.
 */
const formatValue = (val) => {
    if (val === null || val === undefined) return '';

    if (val.type && typeof val.properties === 'object') {
        const props = { ...val.properties };
        delete props.embedding;
        return `Relación [:${val.type}]: ${JSON.stringify(props)}`;
    }

    if (val.properties && typeof val.properties === 'object') {
        const labelsStr = Array.isArray(val.labels) ? ` (${val.labels.join(', ')})` : '';
        const props = { ...val.properties };
        delete props.embedding;
        return `Nodo${labelsStr}: ${JSON.stringify(props)}`;
    }

    if (val.segments && Array.isArray(val.segments)) {
        return val.segments.map(seg => {
            return `${formatValue(seg.start)} -[${seg.relationship.type}]-> ${formatValue(seg.end)}`;
        }).join(' \n ');
    }

    if (Array.isArray(val)) {
        return val.map(item => formatValue(item)).join(', ');
    }

    if (typeof val === 'object') {
        const copy = { ...val };
        delete copy.embedding;
        return JSON.stringify(copy);
    }

    return String(val);
};

/**
 * Traduce una pregunta en lenguaje natural a Cypher, la ejecuta en Neo4j y formatea los resultados.
 */
const retrieveCypherContext = async (ragId, question, credentials, advancedConfig, modelConfig) => {
    if (!modelConfig || !modelConfig.apiKey || !modelConfig.provider) {
        throw new Error('Configuración de modelo de inferencia inválida para generación de Cypher.');
    }

    const customInstructions = advancedConfig?.cypherInstructions || '';

    const systemPrompt = `Eres un experto en bases de datos de grafos Neo4j y lenguaje Cypher.
Tu tarea es traducir una pregunta en lenguaje natural de un usuario a una consulta Cypher válida para Neo4j.

El esquema del grafo es el siguiente:
- Nodos:
  * (f:Fuente) -> Representa un archivo o fuente de datos. Propiedades: source_id, rag_id, name, description.
  * (d:Dato) -> Representa un fragmento de texto (chunk). Propiedades: chunk_id, rag_id, content (el texto del chunk), voi.
  * (c:Concepto) -> Representa un concepto clave extraído. Propiedades: name (identificador único del concepto), rag_id, type, display_name, abstract: true.
- Relaciones:
  * (f)-[:CHUNK_N {index}]->(d) -> Relaciona una Fuente con sus fragmentos de texto.
  * (d)-[:REFIERE_A]->(c) -> Relaciona un fragmento de texto con los conceptos que menciona.
  * (c1:Concepto)-[:TIPO_RELACION]->(c2:Concepto) -> Relación semántica entre conceptos (por ejemplo, RELACIONADO_CON, PARTE_DE, etc.).

Reglas críticas de generación:
1. Retorna ÚNICAMENTE la consulta Cypher limpia. No agregues preámbulos, explicaciones ni bloques de código de markdown. Si es inevitable usar bloques de código, usa la sintaxis estándar de cypher pero asegúrate de que tu respuesta contenga solo la consulta.
2. Todas las consultas DEBEN filtrar por rag_id utilizando el parámetro $ragId (por ejemplo: d.rag_id = $ragId). Esto es obligatorio para mantener el aislamiento de datos.
3. El resultado de la consulta debe retornar nodos de tipo Dato (ej. RETURN d) o campos de texto (ej. RETURN d.content) que provean el contexto necesario para responder la pregunta del usuario. Puedes retornar múltiples columnas si es útil.
4. Diseña la consulta para recuperar la información más relevante relacionada con la pregunta del usuario.

Instrucciones específicas del creador del nodo RAG:
${customInstructions || 'No hay instrucciones específicas adicionales.'}
`;

    console.log(`[CypherGenerator] Generando consulta Cypher con el proveedor ${modelConfig.provider} (${modelConfig.model})...`);
    const llmResponse = await LLMHelper.deepseekChat(systemPrompt, question, {
        provider: modelConfig.provider,
        model: modelConfig.model,
        apiKey: modelConfig.apiKey,
        temperature: 0.1
    });

    let cypherQuery = llmResponse.trim();
    const markdownRegex = /```(?:cypher)?\s*\n?([\s\S]*?)```/i;
    const match = cypherQuery.match(markdownRegex);
    if (match) {
        cypherQuery = match[1].trim();
    }

    console.log(`[CypherGenerator] Consulta Cypher cruda generada:\n${cypherQuery}`);

    if (!isReadOnly(cypherQuery)) {
        throw new Error('Consulta Cypher rechazada: Se detectaron operaciones de escritura prohibidas.');
    }

    if (!hasRagIdFilter(cypherQuery)) {
        throw new Error('Consulta Cypher rechazada: Falta filtro de aislamiento por rag_id.');
    }

    const results = await Neo4jHelper.runQuery(credentials, cypherQuery, { ragId });

    const contexts = [];
    const nodeIds = [];
    let idCounter = 0;

    for (const record of results.records) {
        const rowParts = [];
        record.forEach((value, key) => {
            const formatted = formatValue(value);
            if (formatted) {
                rowParts.push(`${key}: ${formatted}`);
            }
        });
        if (rowParts.length > 0) {
            contexts.push(rowParts.join(' | '));
            nodeIds.push(`cypher_${idCounter++}`);
        }
    }

    console.log(`[CypherGenerator] Contexto recuperado exitosamente: ${contexts.length} registros.`);
    return { contexts, nodeIds };
};

module.exports = {
    isReadOnly,
    hasRagIdFilter,
    sanitizeCypher,
    formatValue,
    retrieveCypherContext
};
