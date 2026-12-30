'use strict';

/**
 * @file architectureGuardrails.test.js
 * @description Guardrails estáticos de arquitectura (Reglas R2, R3, R4, R6 y ratchets R7–R12).
 *
 * Escanea únicamente carpetas productivas de runtime (`controllers/`, `controls/`,
 * `services/`, `workers/`, `routes/`, `middleware/`, `cron/` — excluye `scripts/`).
 * Elimina comentarios (`/*...*\/` y `//...`) y parsea llamadas reales con balanceo
 * de paréntesis para evitar falsos positivos en comentarios o invocaciones multilínea.
 */

const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');

const BACKEND_ROOT = path.resolve(__dirname, '..');
const REPO_ROOT = path.resolve(BACKEND_ROOT, '..');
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

function collectAllBackendRuntimeJsFiles(dir, excludePrefixes = ['tests', 'scripts', 'node_modules', 'coverage']) {
  if (!fs.existsSync(dir)) return [];
  const results = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    const rel = path.relative(BACKEND_ROOT, full).split(path.sep).join('/');
    if (excludePrefixes.some((p) => rel === p || rel.startsWith(`${p}/`))) continue;
    if (entry.isDirectory()) {
      results.push(...collectAllBackendRuntimeJsFiles(full, excludePrefixes));
    } else if (entry.isFile() && entry.name.endsWith('.js')) {
      results.push({ full, rel });
    }
  }
  return results;
}

describe('Architecture Guardrails — Ratchets R7–R12 (Fase 4 / D21–D22)', () => {
  const allBackendFiles = collectAllBackendRuntimeJsFiles(BACKEND_ROOT);

  // Techos ratchet exactos post-extracción Fase 4 (solo pueden bajar, nunca subir).
  const R7_CONSOLE_CEILING = 135;
  const R8_FROM_OUTSIDE_REPO_CEILING = 359;
  const R9_SELECT_STAR_CEILING = 15;
  const R10_LAZY_REQUIRE_CEILING = 170;

  test('R7: console.(log|warn|error) en runtime backend <= techo ratchet', () => {
    let count = 0;
    for (const file of allBackendFiles) {
      if (file.rel === 'lib/logger.js') continue;
      const clean = stripComments(fs.readFileSync(file.full, 'utf8'));
      const matches = clean.match(/\bconsole\.(log|warn|error)\s*\(/g);
      if (matches) count += matches.length;
    }
    expect(count).toBeLessThanOrEqual(R7_CONSOLE_CEILING);
  });

  test('R8: llamadas directas .from() fuera de backend/repositories/ <= techo ratchet', () => {
    let count = 0;
    for (const file of allBackendFiles) {
      if (file.rel.startsWith('repositories/')) continue;
      const clean = stripComments(fs.readFileSync(file.full, 'utf8'));
      const matches = clean.match(/\.from\s*\(/g);
      if (matches) count += matches.length;
    }
    expect(count).toBeLessThanOrEqual(R8_FROM_OUTSIDE_REPO_CEILING);
  });

  test('R9: llamadas .select("*") en runtime backend <= techo ratchet', () => {
    let count = 0;
    for (const file of allBackendFiles) {
      const clean = stripComments(fs.readFileSync(file.full, 'utf8'));
      const matches = clean.match(/\.select\s*\(\s*['"]\*['"]\s*\)/g);
      if (matches) count += matches.length;
    }
    expect(count).toBeLessThanOrEqual(R9_SELECT_STAR_CEILING);
  });

  test('R10: require() lazy dentro de funciones/métodos en runtime backend <= techo ratchet', () => {
    let count = 0;
    for (const file of allBackendFiles) {
      const clean = stripComments(fs.readFileSync(file.full, 'utf8'));
      for (const line of clean.split('\n')) {
        if (/^\s+/.test(line) && /\brequire\s*\(/.test(line)) {
          count += 1;
        }
      }
    }
    expect(count).toBeLessThanOrEqual(R10_LAZY_REQUIRE_CEILING);
  });

  test('R11: todo archivo en supabase/migrations/ cumple estrictamente /^\\d{14}_[a-z0-9_]+\\.sql$/', () => {
    const migrationsDir = path.join(REPO_ROOT, 'supabase', 'migrations');
    const entries = fs.readdirSync(migrationsDir);
    const pattern = /^\d{14}_[a-z0-9_]+\.sql$/;
    const invalid = entries.filter((name) => !pattern.test(name));
    expect(invalid).toEqual([]);
  });

  test('R12: modelRegistry.fallback.json está sincronizado y libre de campos internos', () => {
    const scriptPath = path.join(REPO_ROOT, 'scripts', 'sync-model-registry.mjs');
    const output = execFileSync(process.execPath, [scriptPath, '--check'], {
      cwd: REPO_ROOT,
      encoding: 'utf8',
    });
    expect(output).toContain('MODEL_REGISTRY_SYNC=OK');

    const fallbackPath = path.join(
      REPO_ROOT,
      'frontend',
      'src',
      'data',
      'modelRegistry.fallback.json'
    );
    const raw = fs.readFileSync(fallbackPath, 'utf8');
    expect(raw).not.toMatch(/"envKey"\s*:/);
    expect(raw).not.toMatch(/"internalProvider"\s*:/);
    expect(raw).not.toMatch(/"aliases"\s*:/);
    expect(raw).not.toMatch(/"removed"\s*:\s*true/);
  });
});
