#!/usr/bin/env node
/**
 * @file migrate_rag_isolation.js
 * @description Migración de aislamiento multi-tenant en Neo4j (plan §5.1).
 *
 * Hace la auditoría y el backfill de tenancy (rag_id) para rags que comparten
 * instancia Neo4j, y crea los constraints compuestos de unicidad (§4) SOLO si el
 * gate post-backfill reporta cero tuplas duplicadas y cero nodos sin resolver.
 *
 * Seguridad:
 *   - Usa RAG_CONFIG_CREDENTIALS (proyección segura de lib/queryHelpers.js) +
 *     crypto.decrypt. Nunca SELECT * sobre tablas con columnas _enc.
 *   - No imprime credenciales por stdout (solo nombre de DB y host).
 *   - Todo Cypher es parametrizado ($ragId, $sourceId, $chunkId, ...).
 *   - `--dry-run` es el modo POR DEFECTO: solo audita y reporta, no escribe nada.
 *   - `--apply` ejecuta backfill (SET), re-ingesta (encola ingest-file) y
 *     CREATE CONSTRAINT. Requiere aprobación explícita del operador (§5.2:
 *     ejecutar con TODA escritura/borrado al grafo pausado).
 *
 * Uso:
 *   node backend/scripts/migrate_rag_isolation.js            # dry-run (default)
 *   node backend/scripts/migrate_rag_isolation.js --dry-run  # explícito
 *   node backend/scripts/migrate_rag_isolation.js --apply    # backfill + constraints
 */

'use strict';

const path = require('path');

// Cargar backend/.env sin importar el cwd (gitignored; credenciales nunca a stdout).
require('dotenv').config({ path: path.join(__dirname, '..', '.env') });

const supabase = require('../lib/supabase');
const Neo4jHelper = require('../services/Neo4jHelper');
const { RAG_CONFIG_CREDENTIALS } = require('../lib/queryHelpers');
const { decrypt } = require('../lib/crypto');

const APPLY = process.argv.includes('--apply');
const HELP = process.argv.includes('--help') || process.argv.includes('-h');

if (HELP) {
    console.log(`
migrate_rag_isolation.js — aislamiento multi-tenant Neo4j (plan §5.1)

Uso:
  node backend/scripts/migrate_rag_isolation.js            # dry-run (default)
  node backend/scripts/migrate_rag_isolation.js --apply    # backfill + constraints + re-ingesta

Pasos:
  0. Enumerar instancias Neo4j únicas por presencia de credenciales
     (criterio canónico de getRagNeo4jConfig) + resolución de database.
  1. Auditoría read-only por instancia (conteos, rag_id NULL, legacy, duplicados).
  2. Backfill: 2a Fuente chunk_id → source_id; 2b Dato rag_id derivado de su Fuente;
     2c reporte de no auto-asignables (no se aplica SET no determinista).
  3. Re-ingesta de fuentes afectadas (encola ingest-file; solo --apply).
  4. Gate de constraints: cero duplicados y cero sin-resolver post-backfill
     (solo --apply; en dry-run se muestra el resultado del gate).
`);
    process.exit(0);
}

// ── Helpers de reporte ────────────────────────────────────────────────────────

const section = (title) => console.log(`\n${'='.repeat(72)}\n${title}\n${'='.repeat(72)}`);
const sub = (title) => console.log(`\n--- ${title} ---`);

const summarizeInstance = (inst) => {
    let host = '';
    try {
        host = new URL(inst.uri).hostname || '';
    } catch { /* URI no parseable — se omite el host */ }
    return `${inst.database || '<uri-derivada>'} (${inst.user}@${host})`;
};

const runOnInstance = async (inst, cypher, params = {}) => {
    const result = await Neo4jHelper.runQuery(inst.neo4jConfig, cypher, params);
    return result.records;
};

const rowsOf = (records) => records.map(r => Object.fromEntries(r.keys.map(k => [k, r.get(k)])));

// ── Paso 0: instancias únicas ─────────────────────────────────────────────────

/**
 * Enumerar rags Neo4j replicando la precedencia canónica de getRagNeo4jConfig:
 * pinecone_api_key_enc → Pinecone primero; Neo4j solo si hay neo4j_uri y NO
 * pinecone_api_key_enc. Cross-check contra rag_nodes.db_engine. Agrupa por
 * instancia única (uri + user + database), propagando database a
 * Neo4jHelper.createConnection. Si neo4j_database difiere del valor
 * URI-derivado, agrega la DB alternativa como segunda instancia.
 */
const resolveInstances = async () => {
    section('PASO 0 — Enumeración de instancias y resolución de DB canónica');
    console.log(`Modo: ${APPLY ? '--apply (ESCRIBE y crea constraints)' : '--dry-run (solo auditoría, no escribe nada)'}`);

    // Proyección segura: RAG_CONFIG_CREDENTIALS + neo4j_database (columna no cifrada, aparte).
    const { data: configs, error: configsError } = await supabase
        .from('rag_configs')
        .select(`${RAG_CONFIG_CREDENTIALS}, neo4j_database`)
        .not('neo4j_uri', 'is', null);

    if (configsError) throw new Error(`Error leyendo rag_configs: ${configsError.message}`);
    if (!configs || configs.length === 0) {
        console.log('No hay rag_configs con neo4j_uri seteado. Nada que migrar.');
        return { instances: [], rags: [] };
    }

    // db_engine declarado en rag_nodes (solo para cross-check, NO como fuente de verdad).
    const { data: nodes } = await supabase.from('rag_nodes').select('id, db_engine');
    const declaredEngine = new Map((nodes || []).map(n => [n.id, n.db_engine]));

    const neo4jRags = [];
    const discrepancies = [];

    for (const cfg of configs) {
        // Precedencia canónica: Pinecone gana si hay pinecone_api_key_enc.
        if (cfg.pinecone_api_key_enc) {
            const declared = declaredEngine.get(cfg.rag_id);
            if (declared && declared !== 'Pinecone') {
                discrepancies.push(`RAG ${cfg.rag_id}: pinecone_api_key_enc presente pero rag_nodes.db_engine='${declared}'`);
            }
            continue;
        }
        if (!cfg.neo4j_uri) continue;

        const declared = declaredEngine.get(cfg.rag_id);
        if (declared && declared !== 'Neo4j') {
            discrepancies.push(`RAG ${cfg.rag_id}: neo4j_uri presente pero rag_nodes.db_engine='${declared}'`);
        }

        const uriDb = Neo4jHelper.getDbName(cfg.neo4j_uri);
        const password = cfg.neo4j_password_enc ? decrypt(cfg.neo4j_password_enc) : '';

        const dbNames = new Set();
        if (uriDb) dbNames.add(uriDb);
        if (cfg.neo4j_database && cfg.neo4j_database !== uriDb) {
            dbNames.add(cfg.neo4j_database);
            discrepancies.push(`RAG ${cfg.rag_id}: neo4j_database='${cfg.neo4j_database}' difiere del valor URI-derivado '${uriDb || '(sin derivar)'}' — se auditan AMBAS DBs`);
        }
        if (dbNames.size === 0) dbNames.add(undefined);

        for (const database of dbNames) {
            neo4jRags.push({
                ragId: cfg.rag_id,
                uri: cfg.neo4j_uri,
                user: cfg.neo4j_user,
                password,
                database,
                uriDerivedDb: uriDb,
            });
        }
    }

    // Agrupar por instancia única (uri + user + database).
    const byInstance = new Map();
    for (const rag of neo4jRags) {
        const key = `${rag.uri}|${rag.user || ''}|${rag.database || ''}`;
        if (!byInstance.has(key)) {
            byInstance.set(key, {
                uri: rag.uri,
                user: rag.user,
                password: rag.password,
                database: rag.database,
                ragIds: [],
            });
        }
        byInstance.get(key).ragIds.push(rag.ragId);
    }

    const instances = Array.from(byInstance.values());
    // Cada instancia necesita su neo4jConfig para Neo4jHelper.runQuery/createConnection.
    for (const inst of instances) {
        inst.neo4jConfig = { uri: inst.uri, user: inst.user, password: inst.password, database: inst.database };
    }
    console.log(`\nRags Neo4j detectados (por presencia de credenciales): ${neo4jRags.length}`);
    console.log(`Instancias únicas: ${instances.length}`);
    if (discrepancies.length > 0) {
        console.log(`\n⚠️  DISCREPANCIAS (decisión manual requerida): ${discrepancies.length}`);
        discrepancies.forEach(d => console.log(`   - ${d}`));
    }
    instances.forEach((inst, i) => {
        console.log(`   [${i + 1}] ${summarizeInstance(inst)} → rags: ${inst.ragIds.join(', ')}`);
    });

    return { instances, rags: neo4jRags };
};

// ── Paso 1: auditoría read-only por instancia ────────────────────────────────

const auditInstance = async (inst) => {
    sub(`PASO 1 — Auditoría de ${summarizeInstance(inst)}`);

    const report = {
        countsByRag: {},
        nullRagId: { Dato: 0, Fuente: 0, Concepto: 0 },
        legacyFuentes: 0,
        duplicateTuples: { Dato: [], Fuente: [], Concepto: [] },
        mismatchedFuentes: [],
    };

    // 1a. Conteo por rag_id por label.
    for (const label of ['Dato', 'Fuente', 'Concepto']) {
        const rows = rowsOf(await runOnInstance(inst, `
            MATCH (n:${label})
            WHERE n.rag_id IS NOT NULL
            RETURN n.rag_id AS rag_id, count(n) AS n
        `));
        for (const row of rows) {
            if (!report.countsByRag[row.rag_id]) report.countsByRag[row.rag_id] = {};
            report.countsByRag[row.rag_id][label] = row.n;
        }
        const nulls = rowsOf(await runOnInstance(inst, `
            MATCH (n:${label})
            WHERE n.rag_id IS NULL
            RETURN count(n) AS n
        `))[0];
        report.nullRagId[label] = nulls ? nulls.n : 0;
    }

    console.log('Conteos por rag_id (Dato/Fuente/Concepto):');
    for (const [ragId, counts] of Object.entries(report.countsByRag)) {
        console.log(`   rag ${ragId}: Dato=${counts.Dato ?? 0} Fuente=${counts.Fuente ?? 0} Concepto=${counts.Concepto ?? 0}`);
    }
    console.log(`Nodos con rag_id IS NULL (esperado ≈ 0): Dato=${report.nullRagId.Dato} Fuente=${report.nullRagId.Fuente} Concepto=${report.nullRagId.Concepto}`);

    // 1b. :Fuente legacy (source_id IS NULL, chunk_id IS NOT NULL).
    const legacyRows = rowsOf(await runOnInstance(inst, `
        MATCH (f:Fuente)
        WHERE f.source_id IS NULL AND f.chunk_id IS NOT NULL
        RETURN f.chunk_id AS chunk_id, f.rag_id AS rag_id
    `));
    report.legacyFuentes = legacyRows.length;
    console.log(`:Fuente con source_id IS NULL y chunk_id IS NOT NULL (forma legacy SQL u otra): ${legacyRows.length}`);
    legacyRows.slice(0, 20).forEach(r => console.log(`   - chunk_id=${r.chunk_id} rag_id=${r.rag_id ?? '(null)'}`));
    if (legacyRows.length > 20) console.log(`   ... y ${legacyRows.length - 20} más`);

    // 1c. Tuplas duplicadas por label (crítico para el gate del Paso 4).
    const dupQueries = {
        Dato: `MATCH (d:Dato) WITH d.chunk_id AS c, d.rag_id AS r, count(*) AS n WHERE n > 1 RETURN c, r, n`,
        Fuente: `MATCH (f:Fuente) WITH f.source_id AS s, f.rag_id AS r, count(*) AS n WHERE n > 1 RETURN s, r, n`,
        Concepto: `MATCH (c:Concepto) WITH c.name AS n, c.rag_id AS r, count(*) AS k WHERE k > 1 RETURN n, r, k`,
    };
    for (const [label, q] of Object.entries(dupQueries)) {
        const rows = rowsOf(await runOnInstance(inst, q));
        report.duplicateTuples[label] = rows;
        console.log(`Tuplas duplicadas ${label}: ${rows.length}`);
        rows.slice(0, 20).forEach(r => console.log(`   - ${JSON.stringify(r)}`));
        if (rows.length > 20) console.log(`   ... y ${rows.length - 20} más`);
    }

    return report;
};

/**
 * Vectores reales de colisión (plan §5.1 Paso 1):
 *  - data_sources.source_id de negocio compartido entre rags de la misma instancia;
 *  - :Fuente cuyo source_id no corresponde a ningún data_sources.id de su rag.
 */
const auditSourceCollisions = async (inst, allRags) => {
    sub(`PASO 1b — Vectores reales de colisión (${summarizeInstance(inst)})`);

    const { data: sources, error } = await supabase
        .from('data_sources')
        .select('id, rag_id, source_id, name, url, status');

    if (error) throw new Error(`Error leyendo data_sources: ${error.message}`);

    const ragIds = inst.ragIds;
    const sourcesOfRag = (sources || []).filter(s => ragIds.includes(s.rag_id));

    // a) source_id de negocio compartido entre rags (colisión potencial de tenancy).
    const sharedByBusinessSource = new Map(); // source_id de negocio → [{rag_id, id, name}]
    for (const s of sourcesOfRag) {
        if (!s.source_id) continue;
        if (!sharedByBusinessSource.has(s.source_id)) sharedByBusinessSource.set(s.source_id, []);
        sharedByBusinessSource.get(s.source_id).push({ rag_id: s.rag_id, id: s.id, name: s.name, url: s.url, status: s.status });
    }
    const shared = [...sharedByBusinessSource.entries()].filter(([, list]) => new Set(list.map(x => x.rag_id)).size > 1);
    console.log(`data_sources.source_id (campo de negocio) compartido entre rags de esta instancia: ${shared.length}`);
    for (const [sid, list] of shared) {
        console.log(`   - source_id="${sid}" → ${list.map(x => `rag ${x.rag_id} (data_source ${x.id}, "${x.name}")`).join(' | ')}`);
    }

    // b) :Fuente cuyo source_id no corresponde a ningún data_sources.id de su rag.
    const validIdsByRag = new Map();
    for (const s of sourcesOfRag) {
        if (!validIdsByRag.has(s.rag_id)) validIdsByRag.set(s.rag_id, new Set());
        validIdsByRag.get(s.rag_id).add(s.id);
    }
    const mismatched = [];
    for (const ragId of ragIds) {
        const rows = rowsOf(await runOnInstance(inst, `
            MATCH (f:Fuente {rag_id: $ragId})
            RETURN f.source_id AS source_id, f.chunk_id AS chunk_id
        `, { ragId }));
        const valid = validIdsByRag.get(ragId) || new Set();
        for (const row of rows) {
            if (!row.source_id || !valid.has(row.source_id)) {
                mismatched.push({ rag_id: ragId, source_id: row.source_id, chunk_id: row.chunk_id });
            }
        }
    }
    console.log(`:Fuente cuyo source_id no corresponde a ningún data_sources.id de su rag: ${mismatched.length}`);
    mismatched.slice(0, 20).forEach(m => console.log(`   - rag ${m.rag_id}: source_id=${m.source_id ?? '(null)'} chunk_id=${m.chunk_id ?? '(null)'}`));
    if (mismatched.length > 20) console.log(`   ... y ${mismatched.length - 20} más`);

    return { shared, mismatched, sourcesOfRag };
};

// ── Paso 2: backfill (solo --apply) ───────────────────────────────────────────

const BACKFILL_2A = `
    MATCH (f:Fuente)
    WHERE f.source_id IS NULL AND f.chunk_id IS NOT NULL
    SET f.source_id = f.chunk_id
`;

const BACKFILL_2B = `
    MATCH (d:Dato)
    WHERE d.rag_id IS NULL
    OPTIONAL MATCH (d)<-[:CHUNK_N]-(f:Fuente)
    WITH d, [r IN collect(DISTINCT f.rag_id) WHERE r IS NOT NULL] AS rids
    WHERE size(rids) = 1
    SET d.rag_id = rids[0]
`;

const QUERY_2C = `
    MATCH (d:Dato)
    WHERE d.rag_id IS NULL
    OPTIONAL MATCH (d)<-[:CHUNK_N]-(f:Fuente)
    WITH d, [r IN collect(DISTINCT f.rag_id) WHERE r IS NOT NULL] AS rids
    WITH d, size(rids) AS parent_rag_count
    WHERE parent_rag_count <> 1
    RETURN d.chunk_id AS chunk_id, parent_rag_count
`;

const runBackfill = async (inst) => {
    sub(`PASO 2 — Backfill de ${summarizeInstance(inst)}`);

    // Nota: con neo4j-driver v6, summary.counters es un objeto plano con
    // propiedades (propertiesSet, nodesCreated...), no un objeto con métodos.
    const propsSet = (res) => {
        const counters = res.summary?.counters;
        return counters ? Number(counters.propertiesSet) || 0 : 0;
    };

    // 2a. Fuente keyed por chunk_id → source_id (cubre SQL legacy y cualquier otra forma).
    const res2a = await runOnInstance(inst, BACKFILL_2A);
    console.log(`2a. SET f.source_id = f.chunk_id aplicado (propiedades seteadas: ${propsSet(res2a)}).`);

    // 2b. Dato sin rag_id, derivado de su Fuente; con manejo de ambigüedad.
    const res2b = await runOnInstance(inst, BACKFILL_2B);
    console.log(`2b. SET d.rag_id (derivado de Fuente unívoca) aplicado (propiedades seteadas: ${propsSet(res2b)}).`);

    // 2c. Reporte de los que NO se auto-asignan (huérfanos o ambiguos) — no se aplica SET no determinista.
    const orphans = rowsOf(await runOnInstance(inst, QUERY_2C));
    console.log(`2c. :Dato sin resolver (sin Fuente, o con Fuentes de distinto rag): ${orphans.length}`);
    orphans.slice(0, 30).forEach(o => console.log(`   - chunk_id=${o.chunk_id} parent_rag_count=${o.parent_rag_count}`));
    if (orphans.length > 30) console.log(`   ... y ${orphans.length - 30} más (revisión manual)`);

    return orphans;
};

// ── Paso 3: re-ingesta de fuentes afectadas (solo --apply) ────────────────────

const planReingestion = async (collision, allSourcesByRag) => {
    sub('PASO 3 — Re-ingesta de fuentes afectadas (remediación de sobrescritura)');

    // Candidatas: fuentes con source_id de negocio compartido entre rags de la misma instancia
    // (colisión cross-rag potencial) y :Fuente sin data_sources válido.
    const candidates = [];
    for (const [sid, list] of collision.shared) {
        for (const item of list) {
            candidates.push({
                ragId: item.rag_id,
                dataSourceId: item.id,
                reason: `source_id de negocio "${sid}" compartido entre rags`,
                recoverable: Boolean(item.url),
                name: item.name,
            });
        }
    }
    for (const m of collision.mismatched) {
        const source = (allSourcesByRag[m.rag_id] || []).find(s => s.id === m.source_id || s.source_id === m.source_id);
        candidates.push({
            ragId: m.rag_id,
            dataSourceId: m.source_id,
            reason: m.source_id ? `:Fuente source_id=${m.source_id} sin data_sources.id de su rag` : ':Fuente con source_id NULL',
            recoverable: Boolean(source && source.url),
            name: source?.name || '(desconocido)',
        });
    }

    // Dedupe (mismo rag + dataSourceId).
    const seen = new Set();
    const unique = candidates.filter(c => {
        const k = `${c.ragId}|${c.dataSourceId}`;
        if (seen.has(k)) return false;
        seen.add(k);
        return true;
    });

    console.log(`Fuentes candidatas a re-ingesta: ${unique.length}`);
    const notRecoverable = unique.filter(c => !c.recoverable);
    const recoverable = unique.filter(c => c.recoverable);

    for (const c of recoverable) {
        console.log(`   - rag ${c.ragId}, data_source ${c.dataSourceId} ("${c.name}") → ${c.reason} → ${APPLY ? 'RE-ENCOLANDO ingest-file' : '[dry-run] se re-encolaría ingest-file'}`);
    }
    for (const c of notRecoverable) {
        console.log(`   ⚠️  rag ${c.ragId}, data_source ${c.dataSourceId} ("${c.name}") → ${c.reason} → SIN ORIGEN RECUPERABLE (revisión manual, pérdida ya materializada — plan §5.3)`);
    }

    if (!APPLY) {
        console.log('\n(dry-run: no se encoló ninguna re-ingesta)');
        return unique.length;
    }

    const JobQueueService = require('../services/JobQueueService');
    const sourcesById = new Map();
    for (const s of [...allSourcesByRag.values()].flat()) sourcesById.set(s.id, s);

    let enqueued = 0;
    for (const c of recoverable) {
        const src = sourcesById.get(c.dataSourceId);
        if (!src) continue;
        try {
            await JobQueueService.enqueue('ingest-file', {
                ragId: c.ragId,
                filesToIngest: [{
                    id: src.id,
                    name: src.name,
                    description: src.description || '',
                    concepts: src.concepts || '',
                    url: src.url || '',
                    content: null, // data_sources no tiene columna content; el pipeline resuelve por url
                    type: 'static_file',
                }],
            });
            enqueued++;
        } catch (encErr) {
            console.warn(`   Error encolando ingest-file para data_source ${src.id}: ${encErr.message}`);
        }
    }
    console.log(`Re-ingesta encolada: ${enqueued} fuentes.`);
    return unique.length;
};

// ── Paso 4: gate + constraints (solo --apply) ─────────────────────────────────

const DUPLICATE_QUERIES = {
    Dato: `MATCH (d:Dato) WITH d.chunk_id AS c, d.rag_id AS r, count(*) AS n WHERE n > 1 RETURN c, r, n`,
    Fuente: `MATCH (f:Fuente) WITH f.source_id AS s, f.rag_id AS r, count(*) AS n WHERE n > 1 RETURN s, r, n`,
    Concepto: `MATCH (c:Concepto) WITH c.name AS n, c.rag_id AS r, count(*) AS k WHERE k > 1 RETURN n, r, k`,
};

const CONSTRAINTS = [
    `CREATE CONSTRAINT dato_rag_unique IF NOT EXISTS
     FOR (d:Dato) REQUIRE (d.chunk_id, d.rag_id) IS UNIQUE`,
    `CREATE CONSTRAINT fuente_rag_unique IF NOT EXISTS
     FOR (f:Fuente) REQUIRE (f.source_id, f.rag_id) IS UNIQUE`,
    `CREATE CONSTRAINT concepto_rag_unique IF NOT EXISTS
     FOR (c:Concepto) REQUIRE (c.name, c.rag_id) IS UNIQUE`,
];

const gateAndConstraints = async (inst) => {
    sub(`PASO 4 — Gate de constraints (${summarizeInstance(inst)})`);

    // Gate post-backfill: cero tuplas duplicadas y cero nodos sin resolver (incluido 2c).
    let duplicatesTotal = 0;
    for (const [label, q] of Object.entries(DUPLICATE_QUERIES)) {
        const rows = rowsOf(await runOnInstance(inst, q));
        duplicatesTotal += rows.length;
        console.log(`   duplicados ${label} post-backfill: ${rows.length}`);
        rows.slice(0, 10).forEach(r => console.log(`      - ${JSON.stringify(r)}`));
    }
    const unresolved = rowsOf(await runOnInstance(inst, QUERY_2C));
    console.log(`   :Dato sin resolver post-backfill (2c): ${unresolved.length}`);

    const gatePassed = duplicatesTotal === 0 && unresolved.length === 0;
    console.log(`\n   GATE: ${gatePassed ? 'PASA (cero duplicados y cero sin-resolver)' : 'NO PASA — NO se crearán constraints'}`);

    if (!gatePassed) {
        console.log('   Resolver los duplicados/sin-resolver antes de --apply. Ver §5.1 Paso 1/2c del plan.');
        return false;
    }

    if (!APPLY) {
        console.log('   (dry-run: en --apply se ejecutarían los 3 CREATE CONSTRAINT IF NOT EXISTS)');
        return true;
    }

    for (const cypher of CONSTRAINTS) {
        try {
            await runOnInstance(inst, cypher);
            console.log(`   ✓ ${cypher.split('\n')[0]}...`);
        } catch (cErr) {
            console.error(`   ✗ Error creando constraint: ${cErr.message}`);
            throw cErr;
        }
    }
    return true;
};

// ── Main ──────────────────────────────────────────────────────────────────────

(async () => {
    try {
        const { instances, rags } = await resolveInstances();
        if (instances.length === 0) {
            console.log('\nNada que hacer. (dry-run)');
            await Neo4jHelper.closeAllDrivers();
            process.exit(0);
        }

        // allSourcesByRag: para Paso 3 (re-ingesta) — columnas existentes de data_sources.
        const { data: allSources } = await supabase.from('data_sources').select('id, rag_id, source_id, name, description, concepts, url, status');
        const allSourcesByRag = new Map();
        for (const s of allSources || []) {
            if (!allSourcesByRag.has(s.rag_id)) allSourcesByRag.set(s.rag_id, []);
            allSourcesByRag.get(s.rag_id).push(s);
        }

        let totalOrphans = 0;

        for (const inst of instances) {
            section(`INSTANCIA: ${summarizeInstance(inst)}`);
            console.log(`Rags de esta instancia: ${inst.ragIds.join(', ')}`);

            try {
                const audit = await auditInstance(inst);
                const collision = await auditSourceCollisions(inst, rags);

                if (APPLY) {
                    const orphans = await runBackfill(inst);
                    totalOrphans += orphans.length;
                } else {
                    // En dry-run, igual reportamos 2c (estado actual) para anticipar el gate.
                    const orphans = rowsOf(await runOnInstance(inst, QUERY_2C));
                    totalOrphans += orphans.length;
                    sub(`PASO 2 (dry-run) — :Dato sin resolver en estado actual`);
                    console.log(`2c. ${orphans.length} :Dato sin resolver (sin Fuente, o con Fuentes de distinto rag).`);
                    orphans.slice(0, 20).forEach(o => console.log(`   - chunk_id=${o.chunk_id} parent_rag_count=${o.parent_rag_count}`));
                }

                await planReingestion(collision, allSourcesByRag);
                await gateAndConstraints(inst);

                void audit; // el reporte de auditoría ya se imprimió en Paso 1
            } catch (instErr) {
                const msg = instErr.message || '';
                if (msg.includes('does not exist') || msg.includes('routing table')) {
                    // Paso 0 del plan: si neo4j_database difiere del valor URI-derivado se
                    // auditan AMBAS DBs y se reporta dónde hay datos. Si la DB alternativa
                    // no existe, no hay datos ahí — se reporta y se sigue (decisión manual).
                    console.log(`   ⚠️  La DB "${inst.database || '(sin nombre)'}" no existe en la instancia (${msg}).`);
                    console.log('   Se omite esta DB. Revisar el valor neo4j_database de los rags afectados (decisión manual, plan §5.1 Paso 0).');
                } else {
                    throw instErr;
                }
            }
        }

        section('RESUMEN');
        console.log(`Instancias procesadas: ${instances.length}`);
        console.log(`:Dato sin resolver totales (2c): ${totalOrphans} — revisión manual (plan §5.1 Paso 2c)`);
        if (!APPLY) {
            console.log('\nModo dry-run: no se escribió nada en Neo4j ni se encoló re-ingesta.');
            console.log('Revisar el reporte y re-ejecutar con --apply SOLO con la ingesta pausada (§5.2) y aprobación explícita.');
        } else {
            console.log('\n--apply completado. Recordar: no revertir el código nuevo una vez materializados constraints y datos aislados (plan §6).');
        }

        await Neo4jHelper.closeAllDrivers();
        process.exit(0);
    } catch (err) {
        console.error('\n[FATAL] Error en migrate_rag_isolation:', err.message);
        await Neo4jHelper.closeAllDrivers().catch(() => {});
        process.exit(1);
    }
})();
