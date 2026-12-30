#!/usr/bin/env node
/**
 * sync-docs.mjs — Sincronización y verificación de sanitización para docs/general/.
 *
 * Modos de uso:
 *   node scripts/sync-docs.mjs --check-sanitized
 *     Verifica autónomamente (sin bóveda Obsidian) que docs/general/*.md no contenga
 *     wikilinks de Obsidian ([[...]]), rutas locales de usuario ni
 *     referencias literales de proyectos Supabase (*.supabase.co).
 *
 *   node scripts/sync-docs.mjs --write [--source <vaultPath>]
 *     Lee los .md desde <vaultPath> (o SOLERTIS_DOCS_SOURCE), los sanitiza de forma
 *     determinista (convierte wikilinks a links markdown relativos, reemplaza refs
 *     de Supabase/AuraDB y rutas locales) y escribe en docs/general/.
 *     Si existe .sync-docs-ignore.local en la raíz del repo, los archivos relativos
 *     listados (uno por línea) no se sobrescriben.
 *
 *   node scripts/sync-docs.mjs --check [--source <vaultPath>]
 *     Compara en memoria la salida sanitizada de <vaultPath> contra docs/general/
 *     y termina con código 1 si existe drift.
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const REPO_ROOT = path.resolve(__dirname, '..');
const DEST_DIR = path.join(REPO_ROOT, 'docs', 'general');
const IGNORE_FILE = path.join(REPO_ROOT, '.sync-docs-ignore.local');
const BLOCKLIST_FILE = path.join(REPO_ROOT, '.export-blocklist.local');

const ALLOWED_SUPABASE_PLACEHOLDERS = new Set([
  'example',
  'test',
  'your-project',
  'placeholder',
  'localhost',
]);

function parseArgs(argv) {
  const opts = {
    mode: null,
    source: process.env.SOLERTIS_DOCS_SOURCE || null,
  };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--check-sanitized') opts.mode = 'check-sanitized';
    else if (arg === '--write') opts.mode = 'write';
    else if (arg === '--check') opts.mode = 'check';
    else if (arg === '--source' && argv[i + 1]) {
      opts.source = argv[++i];
    } else if (arg.startsWith('--source=')) {
      opts.source = arg.slice('--source='.length);
    } else if (arg === '--help' || arg === '-h') {
      opts.mode = 'help';
    } else {
      console.error(`Argumento desconocido: ${arg}`);
      process.exit(1);
    }
  }
  return opts;
}

function listMarkdownFiles(rootDir) {
  const results = [];
  function walk(dir) {
    if (!fs.existsSync(dir)) return;
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      if (entry.name.startsWith('.')) continue;
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) walk(full);
      else if (entry.isFile() && entry.name.endsWith('.md')) {
        results.push(path.relative(rootDir, full).split(path.sep).join('/'));
      }
    }
  }
  walk(rootDir);
  return results.sort();
}

function loadLocalIgnoreSet() {
  const ignored = new Set();
  if (!fs.existsSync(IGNORE_FILE)) return ignored;
  for (const raw of fs.readFileSync(IGNORE_FILE, 'utf8').split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith('#')) continue;
    ignored.add(line.replace(/^\.?\//, '').split(path.sep).join('/'));
  }
  return ignored;
}

function loadLocalInfraReplacements() {
  const replacements = [];
  if (!fs.existsSync(BLOCKLIST_FILE)) return replacements;
  for (const raw of fs.readFileSync(BLOCKLIST_FILE, 'utf8').split(/\r?\n/)) {
    const term = raw.trim();
    if (!term || term.startsWith('#') || term.startsWith('re:')) continue;
    // Solo reemplaza tokens de infraestructura claros (ref de 20 chars o ID hex de 8 chars).
    if (/^[a-z]{20}$/.test(term)) {
      replacements.push([term, '<SUPABASE_PROJECT_REF>']);
    } else if (/^[0-9a-f]{8}$/.test(term)) {
      replacements.push([term, '<NEO4J_AURA_INSTANCE_ID>']);
    }
  }
  return replacements;
}

function buildVaultIndex(relFiles) {
  const byStem = new Map();
  const byPathNoExt = new Map();
  for (const rel of relFiles) {
    const noExt = rel.replace(/\.md$/i, '');
    byPathNoExt.set(noExt.toLowerCase(), rel);
    const stem = path.posix.basename(noExt).toLowerCase();
    if (!byStem.has(stem)) {
      byStem.set(stem, rel);
    }
  }
  return { byStem, byPathNoExt };
}

function resolveTarget(target, currentRel, index) {
  const cleaned = target.trim().replace(/\\/g, '/').replace(/\.md$/i, '');
  if (!cleaned) return null;
  const fromFull = index.byPathNoExt.get(cleaned.toLowerCase());
  const fromStem = index.byStem.get(path.posix.basename(cleaned).toLowerCase());
  const resolved = fromFull || fromStem;
  if (!resolved) return null;
  const currentDir = path.posix.dirname(currentRel);
  const relLink = path.posix.relative(currentDir === '.' ? '' : currentDir, resolved);
  return relLink || path.posix.basename(resolved);
}

function slugifyHeading(heading) {
  return heading
    .trim()
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s-]/gu, '')
    .replace(/\s+/g, '-');
}

function sanitizeMarkdown(content, currentRel, index, extraReplacements) {
  let out = content;

  // 1. Reemplaza wikilinks de Obsidian: [[Target#Heading|Alias]] / [[Target|Alias]] / [[Target]]
  //    Preserva el caso literal explicativo `[[NombreArchivo]]` -> `NombreArchivo`.
  out = out.replace(/\[\[([^\]]+)\]\]/g, (match, inner) => {
    const unescaped = inner.replace(/\\\|/g, '|');
    const pipeIdx = unescaped.indexOf('|');
    const rawTarget = (pipeIdx >= 0 ? unescaped.slice(0, pipeIdx) : unescaped).trim();
    const alias = pipeIdx >= 0 ? unescaped.slice(pipeIdx + 1).trim() : null;

    if (rawTarget === 'NombreArchivo' && !alias) {
      return rawTarget;
    }

    const hashIdx = rawTarget.indexOf('#');
    const filePart = (hashIdx >= 0 ? rawTarget.slice(0, hashIdx) : rawTarget).trim();
    const headingPart = hashIdx >= 0 ? rawTarget.slice(hashIdx + 1).trim() : '';

    const label = alias || filePart || headingPart || rawTarget;
    if (!filePart && headingPart) {
      return `[${label}](#${slugifyHeading(headingPart)})`;
    }

    const relHref = resolveTarget(filePart, currentRel, index);
    if (!relHref) {
      return label;
    }
    const anchor = headingPart ? `#${slugifyHeading(headingPart)}` : '';
    return `[${label}](${relHref}${anchor})`;
  });

  // 2. Reemplaza referencias literales a proyectos Supabase en URLs y anotaciones.
  out = out.replace(/https?:\/\/([a-z0-9]{20})\.supabase\.co/gi, (m, ref) => {
    if (ALLOWED_SUPABASE_PLACEHOLDERS.has(ref.toLowerCase())) return m;
    return m.replace(ref, '<SUPABASE_PROJECT_REF>');
  });
  out = out.replace(
    /((?:Supabase|PostgreSQL\s+[\d.]+|LIVE)\s*\(?`?)([a-z]{20})(`?\)?)/gi,
    (_, prefix, ref, suffix) => `${prefix}<SUPABASE_PROJECT_REF>${suffix}`
  );

  // 3. Reemplaza IDs literales de instancias Neo4j AuraDB (*.databases.neo4j.io).
  out = out.replace(/([0-9a-f]{8})\.databases\.neo4j\.io/gi, '<NEO4J_AURA_INSTANCE_ID>.databases.neo4j.io');

  // 4. Reemplazos de tokens locales leídos desde .export-blocklist.local (sin hardcodearlos).
  for (const [token, placeholder] of extraReplacements) {
    out = out.split(token).join(placeholder);
  }

  // 5. Normaliza rutas absolutas de directorios personales locales
  out = out.replace(/\/(?:home|Users)\/[A-Za-z0-9._-]+\/[^\s`'"()[\]]*\/prototipo\/?/g, 'prototipo/');
  out = out.replace(/\/(?:home|Users)\/[A-Za-z0-9._-]+\/[^\s`'"()[\]]*/g, '<LOCAL_PATH>');

  return out;
}

function checkSanitized() {
  if (!fs.existsSync(DEST_DIR)) {
    console.error(`ERROR: No existe el directorio ${path.relative(REPO_ROOT, DEST_DIR)}`);
    process.exit(1);
  }

  const files = listMarkdownFiles(DEST_DIR);
  const findings = [];

  const WIKILINK_RE = /\[\[[^\]]+\]\]/;
  const LOCAL_PATH_RE = /\/(?:home|Users)\//;
  const SUPABASE_URL_RE = /https?:\/\/([a-z0-9-]+)\.supabase\.co/gi;

  for (const rel of files) {
    const full = path.join(DEST_DIR, rel);
    const lines = fs.readFileSync(full, 'utf8').split(/\r?\n/);
    lines.forEach((line, idx) => {
      const lineNo = idx + 1;
      if (WIKILINK_RE.test(line)) {
        findings.push(`[WIKILINK] docs/general/${rel}:${lineNo}`);
      }
      if (LOCAL_PATH_RE.test(line)) {
        findings.push(`[LOCAL_PATH] docs/general/${rel}:${lineNo}`);
      }
      SUPABASE_URL_RE.lastIndex = 0;
      let match;
      while ((match = SUPABASE_URL_RE.exec(line)) !== null) {
        const ref = match[1].toLowerCase();
        if (!ALLOWED_SUPABASE_PLACEHOLDERS.has(ref) && /^[a-z0-9]{20}$/.test(ref)) {
          findings.push(`[SUPABASE_REF] docs/general/${rel}:${lineNo}`);
        }
      }
    });
  }

  if (findings.length > 0) {
    console.error(`SYNC_DOCS_CHECK_SANITIZED=FAILED (${findings.length} hallazgos):`);
    for (const f of findings) console.error(`  ${f}`);
    process.exit(1);
  }

  console.log(`SYNC_DOCS_CHECK_SANITIZED=PASSED (${files.length} archivos verificados, 0 hallazgos).`);
}

function syncFromSource(mode, sourceDir) {
  if (!sourceDir) {
    console.error('ERROR: Debe indicar --source <vaultPath> o la variable SOLERTIS_DOCS_SOURCE.');
    process.exit(1);
  }
  const resolvedSource = path.resolve(sourceDir);
  if (!fs.existsSync(resolvedSource)) {
    console.error(`ERROR: El directorio fuente no existe: ${resolvedSource}`);
    process.exit(1);
  }

  const relFiles = listMarkdownFiles(resolvedSource);
  const index = buildVaultIndex(relFiles);
  const ignored = loadLocalIgnoreSet();
  const extraReplacements = loadLocalInfraReplacements();

  let updated = 0;
  let drifted = [];
  let skipped = 0;

  for (const rel of relFiles) {
    if (ignored.has(rel)) {
      skipped++;
      continue;
    }
    const srcPath = path.join(resolvedSource, rel);
    const dstPath = path.join(DEST_DIR, rel);
    const raw = fs.readFileSync(srcPath, 'utf8');
    const sanitized = sanitizeMarkdown(raw, rel, index, extraReplacements);

    const existing = fs.existsSync(dstPath) ? fs.readFileSync(dstPath, 'utf8') : null;
    if (existing === sanitized) continue;

    if (mode === 'write') {
      fs.mkdirSync(path.dirname(dstPath), { recursive: true });
      fs.writeFileSync(dstPath, sanitized, 'utf8');
      updated++;
    } else {
      drifted.push(rel);
    }
  }

  if (mode === 'write') {
    console.log(
      `SYNC_DOCS_WRITE=OK (${relFiles.length} fuente, ${updated} actualizados, ${skipped} omitidos por ignore local).`
    );
  } else if (drifted.length > 0) {
    console.error(`SYNC_DOCS_CHECK=DRIFT (${drifted.length} archivos con diferencias):`);
    for (const rel of drifted) console.error(`  docs/general/${rel}`);
    process.exit(1);
  } else {
    console.log(
      `SYNC_DOCS_CHECK=PASSED (${relFiles.length} archivos sin drift, ${skipped} omitidos por ignore local).`
    );
  }
}

const opts = parseArgs(process.argv.slice(2));
if (opts.mode === 'check-sanitized') {
  checkSanitized();
} else if (opts.mode === 'write' || opts.mode === 'check') {
  syncFromSource(opts.mode, opts.source);
} else {
  console.log(`Uso:
  node scripts/sync-docs.mjs --check-sanitized
  node scripts/sync-docs.mjs --write --source <vaultPath>
  node scripts/sync-docs.mjs --check --source <vaultPath>`);
  process.exit(opts.mode === 'help' ? 0 : 1);
}
