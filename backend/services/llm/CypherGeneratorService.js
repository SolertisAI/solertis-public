'use strict';

/**
 * @file llm/CypherGeneratorService.js
 * @description Servicio independiente para la generación, validación, ejecución y formateo de consultas Cypher.
 * Incluye sanitización de queries, whitelist de procedimientos y detección robusta de filtros ragId.
 */

const LLMHelper = require('../LLMHelper');
const Neo4jHelper = require('../Neo4jHelper');

const DANGEROUS_PROCEDURES = /\bapoc\.(periodic|cypher\.run|refactor|import|export|trigger)\b/i;

const MUTATION_AND_CONTROL_REGEX = /\b(CREATE|MERGE|SET|DELETE|REMOVE|DETACH|LOAD|DROP|ALTER|GRANT|REVOKE|SYSTEM|SHOW|USING|PERIODIC|EXPLAIN|PROFILE|TERMINATE|FOREACH|UNION|CALL)\b/i;

const WHERE_TERMINATOR_KEYWORDS = new Set([
  'RETURN', 'WITH', 'MATCH', 'OPTIONAL', 'ORDER', 'SKIP', 'LIMIT', 'UNWIND',
  'UNION', 'CALL', 'CREATE', 'MERGE', 'SET', 'DELETE', 'REMOVE', 'DETACH',
  'FOREACH', 'LOAD', 'WHERE',
]);

/**
 * Elimina comentarios Cypher (`//...` y `/*...*\/`) respetando literales string.
 * Mantiene intactos los literales para poder detectar tautologías reales (ej. 'a' = 'a').
 */
const stripCommentsPreservingStrings = (query) => {
  if (typeof query !== 'string') return '';
  let out = '';
  let i = 0;
  const len = query.length;
  while (i < len) {
    const ch = query[i];
    const next = query[i + 1];

    // String literal
    if (ch === "'" || ch === '"') {
      const quote = ch;
      out += ch;
      i += 1;
      while (i < len) {
        const sc = query[i];
        out += sc;
        if (sc === '\\' && i + 1 < len) {
          out += query[i + 1];
          i += 2;
          continue;
        }
        i += 1;
        if (sc === quote) break;
      }
      continue;
    }

    // Single-line comment
    if (ch === '/' && next === '/') {
      i += 2;
      while (i < len && query[i] !== '\n') i += 1;
      out += ' ';
      continue;
    }

    // Block comment
    if (ch === '/' && next === '*') {
      i += 2;
      while (i + 1 < len && !(query[i] === '*' && query[i + 1] === '/')) i += 1;
      i += 2;
      out += ' ';
      continue;
    }

    out += ch;
    i += 1;
  }
  return out;
};

/**
 * Sanitiza una query: elimina comentarios y neutraliza literales string.
 */
const sanitizeCypher = (query) => {
  return stripCommentsPreservingStrings(query)
    .replace(/'(?:\\.|[^'\\])*'/g, "''")
    .replace(/"(?:\\.|[^"\\])*"/g, '""');
};

/**
 * Detecta si la expresión que sigue a un operador `OR` es una tautología evidente
 * (`true`, `NOT false`, `1 = 1`, `1 <> 2`, `'a' = 'a'`, `'a' <> 'b'`, `x = x`).
 */
const isOrTautology = (rhs) => {
  const s = String(rhs || '').trim();
  if (!s) return false;

  // Quitar paréntesis envolventes iniciales para chequear `OR (true)`, `OR (1 = 1)`, etc.
  const unwrapped = s.replace(/^\(+\s*/, '');

  if (/^true\b/i.test(unwrapped)) return true;
  if (/^not\s+\(*\s*false\b/i.test(unwrapped)) return true;

  // Comparaciones numéricas: 1 = 1, 1 <> 2, 1 != 2
  const numMatch = unwrapped.match(/^(-?\d+(?:\.\d+)?)\s*(=|<>|!=)\s*(-?\d+(?:\.\d+)?)\b/);
  if (numMatch) {
    const left = Number(numMatch[1]);
    const op = numMatch[2];
    const right = Number(numMatch[3]);
    if (op === '=' && left === right) return true;
    if ((op === '<>' || op === '!=') && left !== right) return true;
  }

  // Comparaciones entre literales string: 'a' = 'a', 'a' <> 'b'
  const strMatch = unwrapped.match(/^('(?:\\.|[^'\\])*'|"(?:\\.|[^"\\])*")\s*(=|<>|!=)\s*('(?:\\.|[^'\\])*'|"(?:\\.|[^"\\])*")/);
  if (strMatch) {
    const left = strMatch[1].slice(1, -1);
    const op = strMatch[2];
    const right = strMatch[3].slice(1, -1);
    if (op === '=' && left === right) return true;
    if ((op === '<>' || op === '!=') && left !== right) return true;
  }

  // Auto-comparación reflexiva de identificador/propiedad: d.rag_id = d.rag_id
  const selfMatch = unwrapped.match(/^([a-zA-Z_]\w*(?:\.[a-zA-Z_]\w*)?)\s*=\s*([a-zA-Z_]\w*(?:\.[a-zA-Z_]\w*)?)\b/);
  if (selfMatch && selfMatch[1].toLowerCase() === selfMatch[2].toLowerCase()) {
    return true;
  }

  return false;
};

const isIdentChar = (ch) => Boolean(ch) && /[a-zA-Z0-9_$]/.test(ch);

/**
 * Analiza las cláusulas `WHERE` con seguimiento de profundidad de paréntesis
 * (ignorando literales string):
 *  - Rechaza cualquier `OR` en profundidad 0 dentro de `WHERE`.
 *  - Rechaza tautologías (`OR true`, `OR 1 = 1`, `OR 'a' = 'a'`) incluso entre paréntesis.
 *  - Rechaza grupos parentizados que combinen `$ragId` directamente con `OR` en el mismo nivel.
 *  - Permite disyunciones agrupadas combinadas con `AND` (ej. `d.rag_id = $ragId AND (d.type = 'A' OR d.type = 'B')`).
 */
const areWhereClausesSafe = (query) => {
  const src = stripCommentsPreservingStrings(query);
  const len = src.length;
  let i = 0;

  while (i < len) {
    const ch = src[i];
    if (ch === "'" || ch === '"') {
      const quote = ch;
      i += 1;
      while (i < len) {
        if (src[i] === '\\' && i + 1 < len) {
          i += 2;
          continue;
        }
        const cur = src[i++];
        if (cur === quote) break;
      }
      continue;
    }

    if (isIdentChar(ch) && !isIdentChar(src[i - 1])) {
      let end = i;
      while (end < len && isIdentChar(src[end])) end += 1;
      const word = src.slice(i, end).toUpperCase();
      if (word === 'WHERE') {
        // Analizar cuerpo de esta cláusula WHERE
        let j = end;
        let depth = 0;
        let pendingNot = false;
        const groupFlags = new Map(); // depth -> { hasOr, hasRagIdBinding, negated }
        const getGroup = (d) => {
          if (!groupFlags.has(d)) {
            groupFlags.set(d, { hasOr: false, hasRagIdBinding: false, negated: false });
          }
          return groupFlags.get(d);
        };
        const isInsideNegatedGroup = (currentDepth) => {
          for (let d = 0; d <= currentDepth; d += 1) {
            if (groupFlags.get(d)?.negated) return true;
          }
          return false;
        };
        const closeGroup = (d) => {
          const g = groupFlags.get(d);
          groupFlags.delete(d);
          if (!g) return true;
          if (g.hasRagIdBinding && (g.hasOr || g.negated)) return false;
          if (g.hasRagIdBinding && d > 0) {
            getGroup(d - 1).hasRagIdBinding = true;
          }
          return true;
        };

        while (j < len) {
          const wc = src[j];
          if (wc === "'" || wc === '"') {
            const q = wc;
            j += 1;
            while (j < len) {
              if (src[j] === '\\' && j + 1 < len) {
                j += 2;
                continue;
              }
              if (src[j++] === q) break;
            }
            continue;
          }

          if (wc === ';') break;

          if (wc === '(') {
            depth += 1;
            const grp = getGroup(depth);
            if (pendingNot) {
              grp.negated = true;
              pendingNot = false;
            }
            j += 1;
            continue;
          }

          if (wc === ')') {
            pendingNot = false;
            if (depth === 0) break;
            if (!closeGroup(depth)) return false;
            depth -= 1;
            j += 1;
            continue;
          }

          if (wc === ',') {
            pendingNot = false;
            j += 1;
            continue;
          }

          if (isIdentChar(wc) && !isIdentChar(src[j - 1])) {
            let wEnd = j;
            while (wEnd < len && isIdentChar(src[wEnd])) wEnd += 1;
            const tok = src.slice(j, wEnd).toUpperCase();

            if (depth === 0 && WHERE_TERMINATOR_KEYWORDS.has(tok)) {
              break;
            }

            if (tok === 'NOT') {
              pendingNot = true;
              j = wEnd;
              continue;
            }

            if (tok === 'AND') {
              pendingNot = false;
              j = wEnd;
              continue;
            }

            if (tok === 'OR' || tok === 'XOR') {
              pendingNot = false;
              if (depth === 0) return false;
              const rhs = src.slice(wEnd);
              if (isOrTautology(rhs)) return false;
              getGroup(depth).hasOr = true;
              j = wEnd;
              continue;
            }

            // Detectar enlace `[alias.]rag_id = $ragId` o `$ragId = [alias.]rag_id`
            const sliceFromHere = src.slice(j, Math.min(len, j + 80));
            if (
              /^(?:[a-zA-Z_]\w*\.)?rag_id\s*=\s*\$ragId\b/i.test(sliceFromHere) ||
              /^\$ragId\s*=\s*(?:[a-zA-Z_]\w*\.)?rag_id\b/i.test(sliceFromHere)
            ) {
              if (pendingNot || isInsideNegatedGroup(depth)) {
                return false;
              }
              getGroup(depth).hasRagIdBinding = true;
            }

            j = wEnd;
            continue;
          }

          j += 1;
        }

        // Cerrar grupos pendientes desde mayor profundidad hacia 0 para propagar bindings
        for (const d of Array.from(groupFlags.keys()).sort((a, b) => b - a)) {
          if (!closeGroup(d)) return false;
        }

        i = j;
        continue;
      }
      i = end;
      continue;
    }

    i += 1;
  }

  return true;
};

/**
 * Valida si una consulta Cypher es estrictamente de solo lectura.
 * Bloquea mutaciones DML/DDL, UNION (incl. UNION ALL), CALL y procedimientos peligrosos.
 */
const isReadOnly = (query) => {
  if (typeof query !== 'string' || !query.trim()) return false;
  const cleaned = sanitizeCypher(query);
  if (DANGEROUS_PROCEDURES.test(cleaned)) return false;
  if (MUTATION_AND_CONTROL_REGEX.test(cleaned)) return false;
  return true;
};

/**
 * Valida que la consulta Cypher enlace `rag_id` al parámetro `$ragId`
 * y que las cláusulas `WHERE` no evadan el aislamiento mediante `OR` o tautologías.
 */
const hasRagIdFilter = (query) => {
  if (typeof query !== 'string' || !query.trim()) return false;
  const cleaned = sanitizeCypher(query);
  const boundToParam =
    /\brag_id\s*[:=]\s*\$ragId\b/i.test(cleaned) ||
    /\$ragId\s*=\s*(?:[a-zA-Z_]\w*\.)?rag_id\b/i.test(cleaned);
  if (!boundToParam) return false;
  return areWhereClausesSafe(query);
};

/**
 * Filtro defensivo post-ejecución: comprueba recursivamente que ningún nodo,
 * relación, path u objeto devuelto porte un `rag_id` distinto al tenant autorizado.
 */
const valueMatchesRagId = (val, expectedRagId, seen = new WeakSet()) => {
  if (val === null || val === undefined || typeof val !== 'object') {
    return true;
  }
  if (seen.has(val)) return true;
  seen.add(val);

  if (Array.isArray(val)) {
    return val.every((item) => valueMatchesRagId(item, expectedRagId, seen));
  }

  if (Array.isArray(val.segments)) {
    return val.segments.every(
      (seg) =>
        valueMatchesRagId(seg.start, expectedRagId, seen) &&
        valueMatchesRagId(seg.end, expectedRagId, seen) &&
        valueMatchesRagId(seg.relationship, expectedRagId, seen)
    );
  }

  if (val.properties && typeof val.properties === 'object') {
    if (
      Object.prototype.hasOwnProperty.call(val.properties, 'rag_id') &&
      val.properties.rag_id !== null &&
      val.properties.rag_id !== undefined &&
      String(val.properties.rag_id) !== String(expectedRagId)
    ) {
      return false;
    }
    return true;
  }

  if (
    Object.prototype.hasOwnProperty.call(val, 'rag_id') &&
    val.rag_id !== null &&
    val.rag_id !== undefined &&
    String(val.rag_id) !== String(expectedRagId)
  ) {
    return false;
  }

  for (const propVal of Object.values(val)) {
    if (!valueMatchesRagId(propVal, expectedRagId, seen)) {
      return false;
    }
  }
  return true;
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

    const results = await Neo4jHelper.runReadOnlyQuery(credentials, cypherQuery, { ragId });
    const records = Array.isArray(results) ? results : (results?.records || []);

    const contexts = [];
    const nodeIds = [];
    let idCounter = 0;

    for (const record of records) {
        const entries = [];
        if (record && typeof record.forEach === 'function') {
            record.forEach((value, key) => {
                entries.push([key, value]);
            });
        } else if (record && typeof record === 'object') {
            for (const [key, value] of Object.entries(record)) {
                entries.push([key, value]);
            }
        }

        // Filtro defensivo post-ejecución: descartar cualquier registro/nodo con rag_id !== $ragId
        const isTenantSafe = entries.every(([, value]) => valueMatchesRagId(value, ragId));
        if (!isTenantSafe) {
            continue;
        }

        const rowParts = [];
        for (const [key, value] of entries) {
            const formatted = formatValue(value);
            if (formatted) {
                rowParts.push(`${key}: ${formatted}`);
            }
        }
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
    areWhereClausesSafe,
    valueMatchesRagId,
    formatValue,
    retrieveCypherContext
};
