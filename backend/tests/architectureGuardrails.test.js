'use strict';

/**
 * @file architectureGuardrails.test.js
 * @description Guardrails estáticos de arquitectura (Reglas R2, R3, R4 y R6).
 *
 * Escanea únicamente carpetas productivas de runtime (`controllers/`, `controls/`,
 * `services/`, `workers/`, `routes/`, `middleware/`, `cron/` — excluye `scripts/`).
 * Elimina comentarios (`/*...*\/` y `//...`) y parsea llamadas reales con balanceo
 * de paréntesis para evitar falsos positivos en comentarios o invocaciones multilínea.
 */

const fs = require('fs');
const path = require('path');

const BACKEND_ROOT = path.resolve(__dirname, '..');
const RUNTIME_DIRS = [
  'controllers',
  'controls',
  'services',
  'workers',
  'routes',
  'middleware',
  'cron',
];

function collectJsFiles(dir) {
  if (!fs.existsSync(dir)) return [];
  const results = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      results.push(...collectJsFiles(full));
    } else if (entry.isFile() && entry.name.endsWith('.js')) {
      results.push(full);
    }
  }
  return results;
}

/**
 * Elimina comentarios de bloque y de línea preservando strings.
 */
function stripComments(source) {
  let out = '';
  let i = 0;
  let inSingle = false;
  let inDouble = false;
  let inTemplate = false;

  while (i < source.length) {
    const ch = source[i];
    const next = source[i + 1];

    if (inSingle) {
      out += ch;
      if (ch === '\\' && i + 1 < source.length) { out += next; i += 2; continue; }
      if (ch === "'") inSingle = false;
      i++;
      continue;
    }
    if (inDouble) {
      out += ch;
      if (ch === '\\' && i + 1 < source.length) { out += next; i += 2; continue; }
      if (ch === '"') inDouble = false;
      i++;
      continue;
    }
    if (inTemplate) {
      out += ch;
      if (ch === '\\' && i + 1 < source.length) { out += next; i += 2; continue; }
      if (ch === '`') inTemplate = false;
      i++;
      continue;
    }

    if (ch === '/' && next === '*') {
      i += 2;
      while (i < source.length && !(source[i] === '*' && source[i + 1] === '/')) {
        if (source[i] === '\n') out += '\n';
        i++;
      }
      i += 2;
      continue;
    }
    if (ch === '/' && next === '/') {
      i += 2;
      while (i < source.length && source[i] !== '\n') i++;
      continue;
    }

    if (ch === "'") inSingle = true;
    else if (ch === '"') inDouble = true;
    else if (ch === '`') inTemplate = true;

    out += ch;
    i++;
  }
  return out;
}

/**
 * Extrae las listas de argumentos top-level de todas las llamadas a `fnPattern`
 * (soportando llamadas multilínea y expresiones anidadas).
 */
function extractCallArgLists(code, regex) {
  const calls = [];
  let match;
  while ((match = regex.exec(code)) !== null) {
    const startIdx = match.index + match[0].length; // justo después de '('
    let depth = 1;
    let i = startIdx;
    let inSingle = false;
    let inDouble = false;
    let inTemplate = false;
    const args = [];
    let current = '';

    while (i < code.length && depth > 0) {
      const ch = code[i];
      const next = code[i + 1];
      if (inSingle) {
        current += ch;
        if (ch === '\\' && i + 1 < code.length) { current += next; i += 2; continue; }
        if (ch === "'") inSingle = false;
        i++;
        continue;
      }
      if (inDouble) {
        current += ch;
        if (ch === '\\' && i + 1 < code.length) { current += next; i += 2; continue; }
        if (ch === '"') inDouble = false;
        i++;
        continue;
      }
      if (inTemplate) {
        current += ch;
        if (ch === '\\' && i + 1 < code.length) { current += next; i += 2; continue; }
        if (ch === '`') inTemplate = false;
        i++;
        continue;
      }

      if (ch === "'") inSingle = true;
      else if (ch === '"') inDouble = true;
      else if (ch === '`') inTemplate = true;
      else if (ch === '(' || ch === '{' || ch === '[') depth++;
      else if (ch === ')' || ch === '}' || ch === ']') {
        depth--;
        if (depth === 0) break;
      } else if (ch === ',' && depth === 1) {
        args.push(current.trim());
        current = '';
        i++;
        continue;
      }

      current += ch;
      i++;
    }
    if (current.trim().length > 0) args.push(current.trim());

    const lineNumber = code.slice(0, match.index).split('\n').length;
    calls.push({ args, raw: code.slice(match.index, i + 1), lineNumber });
  }
  return calls;
}

describe('Architecture Guardrails — Reglas R2, R3, R4 y R6', () => {
  const runtimeFiles = RUNTIME_DIRS.flatMap((d) => collectJsFiles(path.join(BACKEND_ROOT, d)));

  test('R2: prohibido invocar decrypt(neo4j_password_enc | pinecone_api_key_enc) fuera de Neo4jTenantRouter y KeyRotationWorker', () => {
    const allowed = new Set([
      path.join('services', 'rag', 'Neo4jTenantRouter.js'),
      path.join('services', 'security', 'KeyRotationWorker.js'),
    ]);
    const violations = [];

    for (const file of runtimeFiles) {
      const rel = path.relative(BACKEND_ROOT, file);
      if (allowed.has(rel)) continue;
      const clean = stripComments(fs.readFileSync(file, 'utf8'));
      const re = /decrypt\s*\([^)]*(?:neo4j_password_enc|pinecone_api_key_enc)[^)]*\)/g;
      let m;
      while ((m = re.exec(clean)) !== null) {
        const line = clean.slice(0, m.index).split('\n').length;
        violations.push(`${rel}:${line} -> ${m[0]}`);
      }
    }

    expect(violations).toEqual([]);
  });

  test('R3: toda invocación a buildCredentials(...) debe pasar 3 argumentos (dbEngine, config, rag)', () => {
    const violations = [];

    for (const file of runtimeFiles) {
      const rel = path.relative(BACKEND_ROOT, file);
      if (rel === path.join('services', 'ragCredentials.js')) continue;
      const clean = stripComments(fs.readFileSync(file, 'utf8'));
      const calls = extractCallArgLists(clean, /\bbuildCredentials\s*\(/g);

      for (const call of calls) {
        // Ignorar definiciones de método / función si hubiera
        if (call.args.length > 0 && call.args.length < 3) {
          violations.push(`${rel}:${call.lineNumber} -> ${call.raw}`);
        }
      }
    }

    expect(violations).toEqual([]);
  });

  test('R4: prohibido serializar secretos (neo4jConfig, pineconeCreds, inferenceKey, judgeKey, embeddingKey) en .enqueue()', () => {
    const forbiddenKeys = /\b(neo4jConfig|pineconeCreds|inferenceKey|judgeKey|embeddingKey)\b/;
    const violations = [];

    for (const file of runtimeFiles) {
      const rel = path.relative(BACKEND_ROOT, file);
      const clean = stripComments(fs.readFileSync(file, 'utf8'));
      const calls = extractCallArgLists(clean, /\.enqueue\s*\(/g);

      for (const call of calls) {
        const payloadArg = call.args[1] || '';
        const bad = payloadArg.match(forbiddenKeys);
        if (bad) {
          violations.push(`${rel}:${call.lineNumber} -> clave prohibida "${bad[1]}" en enqueue()`);
        }
      }
    }

    expect(violations).toEqual([]);
  });

  test('R6: prohibido fallback local findProviderByModel(...) || "gemini" fuera de EmbeddingConfigResolver.js', () => {
    const allowed = new Set([path.join('services', 'rag', 'EmbeddingConfigResolver.js')]);
    const violations = [];

    for (const file of runtimeFiles) {
      const rel = path.relative(BACKEND_ROOT, file);
      if (allowed.has(rel)) continue;
      if (!rel.startsWith('services' + path.sep) && !rel.startsWith('controls' + path.sep)) continue;
      const clean = stripComments(fs.readFileSync(file, 'utf8'));
      const re = /(?:findProviderByModel|resolveInternalProvider)\s*\([^)]*\)\s*\|\|\s*['"]gemini['"]/g;
      let m;
      while ((m = re.exec(clean)) !== null) {
        const line = clean.slice(0, m.index).split('\n').length;
        violations.push(`${rel}:${line} -> ${m[0]}`);
      }
    }

    expect(violations).toEqual([]);
  });
});
