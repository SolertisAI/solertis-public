/**
 * @file Neo4jHelper.js
 * @description Utilidad compartida para conexiones Neo4j, bulk UNWIND, búsqueda
 * vectorial y limpieza. Sigue el patrón de conexión efímera del resto del backend.
 */

'use strict';

const neo4j = require('neo4j-driver');
const crypto = require('crypto');
const logger = require('../lib/logger');
const SsrfValidator = require('./SsrfValidator');
const { validateByodbNeo4jUriSync, validatePineconeHostSync } = require('./validationService');

const DEFAULT_CONFIG = {
    disableLosslessIntegers: true
};

// ── Caché positiva de verificación DNS BYODB (60s TTL, max 200 entradas) ────
const BYODB_VERIFY_CACHE_TTL_MS = 60 * 1000;
const BYODB_VERIFY_CACHE_MAX_SIZE = 200;
const byodbVerifyCache = new Map(); // hostname -> { expiresAt }

/**
 * Valida síncronamente la URI/host BYODB y ejecuta DNS real anti-SSRF con caché
 * positiva acotada (60s, máx 200 entradas) cuando NODE_ENV !== 'test' o se pide
 * explícitamente vía `opts.enforceDns` / `opts.ssrfValidator`.
 *
 * @param {object} neo4jConfig
 * @param {object} [opts]
 * @returns {Promise<boolean>}
 */
const verifyByodbEndpointAsync = async (neo4jConfig, opts = {}) => {
    const communityUri = process.env.COMMUNITY_NEO4J_URI || '';
    const isCommunity = neo4jConfig?.targetDb !== 'byodb'
        && (neo4jConfig?.targetDb === 'render_community'
            || (Boolean(communityUri) && neo4jConfig?.uri === communityUri));
    if (isCommunity) return true;

    let hostname = null;
    const pineconeHost = opts.pineconeIndexHost || neo4jConfig?.pineconeIndexHost || neo4jConfig?.indexHost || null;

    if (pineconeHost && (!neo4jConfig?.uri || opts.pineconeIndexHost)) {
        const validated = validatePineconeHostSync(pineconeHost, opts);
        hostname = validated.hostname;
    } else if (neo4jConfig?.uri) {
        const validated = validateByodbNeo4jUriSync(neo4jConfig.uri, opts);
        hostname = validated.hostname;
    } else {
        return true;
    }

    const shouldCheckDns = process.env.NODE_ENV !== 'test'
        || opts.enforceDns === true
        || Boolean(opts.ssrfValidator);

    if (!shouldCheckDns) return true;

    const useCache = !opts.ssrfValidator;
    const now = Date.now();
    if (useCache) {
        const cached = byodbVerifyCache.get(hostname);
        if (cached && cached.expiresAt > now) {
            // LRU refresh simple
            byodbVerifyCache.delete(hostname);
            byodbVerifyCache.set(hostname, cached);
            return true;
        }
        if (cached) {
            byodbVerifyCache.delete(hostname);
        }
    }

    const validator = opts.ssrfValidator || SsrfValidator.defaultInstance;
    await validator.validateHost(hostname);

    if (useCache) {
        if (byodbVerifyCache.size >= BYODB_VERIFY_CACHE_MAX_SIZE) {
            const oldestKey = byodbVerifyCache.keys().next().value;
            if (oldestKey !== undefined) {
                byodbVerifyCache.delete(oldestKey);
            }
        }
        byodbVerifyCache.set(hostname, { expiresAt: now + BYODB_VERIFY_CACHE_TTL_MS });
    }

    return true;
};

/**
 * Pool de drivers Neo4j cacheados por credencial (uri:user:sha256(password)).
 * Evita crear/destruir el driver en cada consulta (anti-patrón de driver efímero)
 * y reutiliza el pool interno de sockets Bolt/TLS del SDK.
 */
const driverCache = new Map(); // key → { driver, lastUsed, activeSessions, closePending }
const DRIVER_MAX_CACHE_SIZE = 15; // tope de drivers BYODB simultáneos (Fase 1.3)
const DRIVER_IDLE_TTL_MS = 30 * 60 * 1000; // TTL de inactividad

const getDriverCacheKey = (uri, user, password) => {
    const passwordHash = crypto.createHash('sha256').update(password || '').digest('hex');
    return `${uri}:${user}:${passwordHash}`;
};

/**
 * Evicción LRU + TTL: cierra drivers inactivos (activeSessions === 0) sin tocar
 * jamás un driver con sesiones Bolt activas (patrón inFlight + closePending).
 */
function evictIdleDrivers() {
    const now = Date.now();
    for (const [key, entry] of driverCache.entries()) {
        if (entry.activeSessions === 0 && !entry.closePending && now - entry.lastUsed > DRIVER_IDLE_TTL_MS) {
            entry.closePending = true;
            driverCache.delete(key);
            void entry.driver.close().catch(() => {});
        }
    }
    if (driverCache.size > DRIVER_MAX_CACHE_SIZE) {
        const idle = Array.from(driverCache.entries())
            .filter(([, e]) => e.activeSessions === 0)
            .sort((a, b) => a[1].lastUsed - b[1].lastUsed);
        for (const [key, entry] of idle) {
            if (driverCache.size <= DRIVER_MAX_CACHE_SIZE) break;
            entry.closePending = true;
            driverCache.delete(key);
            void entry.driver.close().catch(() => {});
        }
    }
}

const getCachedDriver = (neo4jConfig) => {
    const communityUri = process.env.COMMUNITY_NEO4J_URI || '';
    const isCommunity = neo4jConfig?.targetDb !== 'byodb'
        && (neo4jConfig?.targetDb === 'render_community'
            || (Boolean(communityUri) && neo4jConfig?.uri === communityUri));
    if (!isCommunity && neo4jConfig?.uri) {
        validateByodbNeo4jUriSync(neo4jConfig.uri);
    }

    const key = getDriverCacheKey(neo4jConfig.uri, neo4jConfig.user, neo4jConfig.password);
    let entry = driverCache.get(key);
    if (!entry) {
        const maxPoolSize = Number(process.env.NEO4J_MAX_POOL_SIZE) || 20;
        const acquisitionTimeoutMs = Number(process.env.NEO4J_ACQUISITION_TIMEOUT_MS) || 10000;
        const driver = neo4j.driver(
            neo4jConfig.uri,
            neo4j.auth.basic(neo4jConfig.user, neo4jConfig.password),
            {
                ...DEFAULT_CONFIG,
                connectionTimeout: 30000,
                maxConnectionPoolSize: maxPoolSize,
                connectionAcquisitionTimeout: acquisitionTimeoutMs,
            }
        );
        entry = { driver, lastUsed: Date.now(), activeSessions: 0, closePending: false };
        driverCache.set(key, entry);
    }
    entry.lastUsed = Date.now();
    evictIdleDrivers();
    return entry.driver;
};

/**
 * Cierra todos los drivers cacheados y limpia el mapa.
 * Útil para shutdown limpio (SIGTERM/SIGINT) al ejecutar index.js directamente.
 */
const closeAllDrivers = async () => {
    const entries = Array.from(driverCache.values());
    driverCache.clear();
    vectorIndexCache.clear();
    await Promise.allSettled(entries.map(e => e.driver.close().catch(() => {})));
};

// ── Caché de `SHOW INDEXES` (Fase 1.3) ──────────────────────────────────────
// Evita 1 round-trip `SHOW INDEXES` en CADA búsqueda vectorial (TTL 5 min).
const vectorIndexCache = new Map(); // key → { snapshot, expiresAt }
const VECTOR_INDEX_CACHE_TTL_MS = 5 * 60 * 1000;

function getVectorIndexCacheKey(neo4jConfig, dbName) {
    const driverKey = getDriverCacheKey(neo4jConfig.uri, neo4jConfig.user, neo4jConfig.password);
    return `${driverKey}:${dbName}`;
}

const SAFE_INDEX_NAME_RE = /^[A-Za-z0-9_-]+$/;

function invalidateVectorIndexCache(neo4jConfig, dbName) {
    if (!neo4jConfig) {
        vectorIndexCache.clear();
        return;
    }
    vectorIndexCache.delete(getVectorIndexCacheKey(neo4jConfig, dbName));
}

function invalidateAllVectorIndexCache() {
    vectorIndexCache.clear();
}

async function fetchVectorIndexSnapshot(session) {
    const idxRes = await session.run(
        "SHOW INDEXES YIELD name, type, entityType, labelsOrTypes WHERE type = 'VECTOR'"
    );
    const snapshot = [];
    for (const r of idxRes?.records || []) {
        const name = typeof r.get === 'function' ? r.get('name') : null;
        const labels = typeof r.get === 'function' ? r.get('labelsOrTypes') : null;
        if (name && SAFE_INDEX_NAME_RE.test(String(name))) {
            snapshot.push({ name: String(name), labels });
        }
    }
    return snapshot;
}

async function getVectorIndexSnapshot(neo4jConfig, dbName, session, { force = false } = {}) {
    const key = getVectorIndexCacheKey(neo4jConfig, dbName);
    const now = Date.now();
    if (!force) {
        const cached = vectorIndexCache.get(key);
        if (cached && cached.expiresAt > now) return cached.snapshot;
    }
    const snapshot = await fetchVectorIndexSnapshot(session);
    vectorIndexCache.set(key, { snapshot, expiresAt: now + VECTOR_INDEX_CACHE_TTL_MS });
    return snapshot;
}

const vectorSearchDeadlineMs = () => Date.now() + 8000;
const remainingVectorTimeoutMs = (deadlineMs) => Math.max(1000, deadlineMs - Date.now());

/**
 * Detecta errores de timeout de transacción/consulta Neo4j para NO cascadear
 * al fallback coseno O(N·d) (que retendría el socket Bolt 32-40s en cascada).
 */
function isNeo4jTimeoutError(err) {
    if (!err) return false;
    const code = String(err.code || '').toLowerCase();
    const msg = String(err.message || '').toLowerCase();
    return code.includes('timeout') || code.includes('timedout')
        || msg.includes('timeout') || msg.includes('timed out') || msg.includes('transactiontimedout');
}

/**
 * Crea una conexión Neo4j respaldada por un driver cacheado compartido.
 * Establece connectionTimeout para evitar hangs en instancias pausadas.
 * El driver se reutiliza entre llamadas; solo la session es efímera.
 *
 * @param {object} neo4jConfig { uri, user, password, database }
 * @returns {{ driver: object, session: object }}
 */
const createConnection = (neo4jConfig, sessionOpts = {}) => {
    const key = getDriverCacheKey(neo4jConfig.uri, neo4jConfig.user, neo4jConfig.password);
    const driver = getCachedDriver(neo4jConfig);
    const entry = driverCache.get(key);
    if (entry) entry.activeSessions += 1;
    const dbName = neo4jConfig.database || getDbName(neo4jConfig.uri);
    const session = driver.session({ database: dbName, ...sessionOpts });
    return { driver, session };
};

/**
 * Sanitiza y valida una dimensión vectorial (entero entre 1 y 8192) para uso seguro
 * en etiquetas secundarias (:Dato_<dim>) y nombres de índices HNSW.
 *
 * @param {number} dim
 * @returns {number|null}
 */
const sanitizeVectorDim = (dim) => {
    const n = Number(dim);
    if (!Number.isInteger(n) || n < 1 || n > 8192) return null;
    return n;
};

const getDatoDimLabel = (dim) => {
    const safe = sanitizeVectorDim(dim);
    return safe ? `Dato_${safe}` : null;
};

const getConceptoDimLabel = (dim) => {
    const safe = sanitizeVectorDim(dim);
    return safe ? `Concepto_${safe}` : null;
};

const getDatoVectorIndexName = (dim) => {
    const safe = sanitizeVectorDim(dim);
    return safe ? `dato_embeddings_${safe}` : 'dato_embeddings';
};

const getConceptoVectorIndexName = (dim) => {
    const safe = sanitizeVectorDim(dim);
    return safe ? `concepto_embeddings_${safe}` : 'concepto_embeddings';
};

/**
 * Asegura de forma idempotente los índices vectoriales HNSW aislados por dimensión
 * (`dato_embeddings_<dim>` sobre `:Dato_<dim>(embedding)` y `concepto_embeddings_<dim>`
 * sobre `:Concepto_<dim>(embedding)`). En Neo4j 5 la unicidad del esquema de índices
 * es `(Label, propiedad)`, por lo que la etiqueta secundaria `:Dato_<dim>` permite
 * que múltiples RAGs con distintas dimensiones (384, 768, 1536, 3072) coexistan en la
 * misma instancia Neo4j sin colisión ni errores de indexación (cierre código DT1).
 *
 * @param {object} session - Sesión activa de Neo4j
 * @param {{ datoDims?: number|null, conceptDims?: number|null }} dimsOpts
 */
const ensureVectorIndexes = async (session, { datoDims = null, conceptDims = null } = {}) => {
    // Fase 1.3: invalidar la caché de SHOW INDEXES tras crear/asegurar índices.
    invalidateAllVectorIndexCache();
    const safeDatoDims = sanitizeVectorDim(datoDims);
    if (safeDatoDims) {
        const datoLabel = getDatoDimLabel(safeDatoDims);
        const datoIdx = getDatoVectorIndexName(safeDatoDims);
        try {
            await session.run(`
                CREATE VECTOR INDEX ${datoIdx} IF NOT EXISTS
                FOR (d:${datoLabel}) ON (d.embedding)
                OPTIONS { indexConfig: {
                    \`vector.dimensions\`: ${safeDatoDims},
                    \`vector.similarity_function\`: "cosine"
                }}
            `);
        } catch (_) {
            // El índice ya existe o la instancia no soporta vector index — continuar
        }
    }

    const safeConceptDims = sanitizeVectorDim(conceptDims);
    if (safeConceptDims) {
        const conceptLabel = getConceptoDimLabel(safeConceptDims);
        const conceptIdx = getConceptoVectorIndexName(safeConceptDims);
        try {
            await session.run(`
                CREATE VECTOR INDEX ${conceptIdx} IF NOT EXISTS
                FOR (c:${conceptLabel}) ON (c.embedding)
                OPTIONS { indexConfig: {
                    \`vector.dimensions\`: ${safeConceptDims},
                    \`vector.similarity_function\`: "cosine"
                }}
            `);
        } catch (_) {
            // Continuar sin interrumpir la ingesta
        }
    }
    // Invalidar también al finalizar para evitar snapshots stale tomados durante la creación.
    invalidateAllVectorIndexCache();
};

/**
 * Extrae el nombre de base de datos desde la URI AuraDB (subdominio).
 */
const getDbName = (uri) => {
    try {
        const m = uri.match(/\+s?:\/\/([^.]+)\./);
        return m ? m[1] : undefined;
    } catch { return undefined; }
};

/**
 * Verifica conectividad con Neo4j, reintentando si la instancia está dormida.
 * Mejorado: espera hasta que la tabla de ruteo esté disponible.
 *
 * @param {object} neo4jConfig
 * @param {number} [retries=8]   Número de reintentos
 * @param {number} [delayMs=8000] Espera entre reintentos (ms)
 */
const verifyConnection = async (neo4jConfig, retries = 8, delayMs = 8000) => {
    await verifyByodbEndpointAsync(neo4jConfig);
    for (let attempt = 1; attempt <= retries; attempt++) {
        let conn = null;
        try {
            conn = createConnection(neo4jConfig);
            await conn.driver.verifyConnectivity();
            // Verificar que la instancia responde consultas
            await conn.session.run('RETURN 1 AS test');
            return true;
        } catch (err) {
            if (attempt === retries) throw err;
            const msg = err.message || '';
            if (msg.includes('No routing servers') || msg.includes('Connection acquisition timed out') || msg.includes('FAILED')) {
                logger.warn({ attempt, retries, delayMs }, '[Neo4jHelper] Instancia dormida, reintentando...');
                await new Promise(r => setTimeout(r, delayMs));
            } else {
                throw err; // Error no relacionado con instancia dormida
            }
        } finally {
            if (conn) await closeConnection(conn);
        }
    }
};

/**
 * Cierra la session. SOLO cierra el driver si NO es un driver cacheado/compartido,
 * para no matar sockets Bolt reutilizables a mitad de operación.
 */
const closeConnection = async ({ driver, session }) => {
    try { await session.close(); } catch (_) { /* ignore */ }
    const key = Array.from(driverCache.entries()).find(([, e]) => e.driver === driver)?.[0];
    if (key) {
        const entry = driverCache.get(key);
        if (entry) entry.activeSessions = Math.max(0, entry.activeSessions - 1);
        return; // driver cacheado/compartido: no cerrar (sockets Bolt reutilizables)
    }
    if (driver) {
        try { await driver.close(); } catch (_) { /* ignore */ }
    }
};

/**
 * Ejecuta una consulta Cypher simple (session.run wrapper).
 *
 * @param {object} neo4jConfig
 * @param {string} cypher
 * @param {object} params
 * @returns {Promise<object>} Resultado de session.run
 */
const runQuery = async (neo4jConfig, cypher, params = {}) => {
    await verifyByodbEndpointAsync(neo4jConfig);
    const { driver, session } = createConnection(neo4jConfig);
    try {
        return await session.run(cypher, params);
    } finally {
        await closeConnection({ driver, session });
    }
};

/**
 * Sanitiza comentarios y literales de texto de una consulta Cypher
 * para evitar falsos positivos al inspeccionar palabras clave o LIMIT.
 *
 * @param {string} cypher
 * @returns {string}
 */
const sanitizeCypherForInspection = (cypher) => String(cypher || '')
    .replace(/\/\/.*/g, ' ')
    .replace(/\/\*[\s\S]*?\*\//g, ' ')
    .replace(/'(?:\\.|[^'\\])*'/g, "''")
    .replace(/"(?:\\.|[^"\\])*"/g, '""');

const MUTATING_CYPHER_PATTERNS = [
    { keyword: 'CREATE', regex: /\bCREATE\b/i },
    { keyword: 'MERGE', regex: /\bMERGE\b/i },
    { keyword: 'DELETE', regex: /\bDELETE\b/i },
    { keyword: 'DETACH', regex: /\bDETACH\b/i },
    { keyword: 'SET', regex: /\bSET\b/i },
    { keyword: 'REMOVE', regex: /\bREMOVE\b/i },
    { keyword: 'DROP', regex: /\bDROP\b/i },
    { keyword: 'CALL dbms', regex: /\bCALL\s+dbms\b/i },
    { keyword: 'LOAD CSV', regex: /\bLOAD\s+CSV\b/i },
    { keyword: 'FOREACH', regex: /\bFOREACH\b/i },
];

/**
 * Valida que una consulta Cypher sea estrictamente de solo lectura.
 * Lanza Error (statusCode=400, code='CYPHER_MUTATION_REJECTED') si detecta mutaciones.
 *
 * @param {string} cypher
 */
const assertReadOnlyCypher = (cypher) => {
    if (typeof cypher !== 'string' || !cypher.trim()) {
        const err = new Error('Consulta Cypher vacía o inválida.');
        err.statusCode = 400;
        err.code = 'CYPHER_INVALID';
        throw err;
    }
    const sanitized = sanitizeCypherForInspection(cypher);
    for (const { keyword, regex } of MUTATING_CYPHER_PATTERNS) {
        if (regex.test(sanitized)) {
            const err = new Error(`Consulta Cypher rechazada: operación mutante no permitida (${keyword}).`);
            err.statusCode = 400;
            err.code = 'CYPHER_MUTATION_REJECTED';
            throw err;
        }
    }
};

/**
 * Inyecta LIMIT {maxRows} en una consulta Cypher si no lo tiene ya.
 * Usa sanitización de comentarios/literales para evitar falsos positivos.
 *
 * @param {string} cypher - Consulta Cypher
 * @param {number} [maxRows=500]
 * @returns {string} Consulta con LIMIT inyectado
 */
const injectLimit = (cypher, maxRows = 500) => {
    const sanitized = sanitizeCypherForInspection(cypher);

    if (/\bLIMIT\s+\d+/i.test(sanitized)) {
        return cypher;
    }

    let trimmed = cypher.trimEnd();
    if (/;\s*$/.test(trimmed)) {
        trimmed = trimmed.replace(/;\s*$/, '');
    }
    return `${trimmed}\nLIMIT ${maxRows}`;
};

/**
 * Garantiza que la consulta tenga un LIMIT <= maxRows (por defecto 500).
 * Si la consulta ya contiene un LIMIT mayor a maxRows, lo acota a maxRows.
 *
 * @param {string} cypher
 * @param {number} [maxRows=500]
 * @returns {string}
 */
const enforceMaxLimit = (cypher, maxRows = 500) => {
    const cappedMax = Math.min(Math.max(1, Number(maxRows) || 500), 500);
    const sanitized = sanitizeCypherForInspection(cypher);
    const match = sanitized.match(/\bLIMIT\s+(\d+)/i);
    if (!match) {
        return injectLimit(cypher, cappedMax);
    }
    const requested = parseInt(match[1], 10);
    if (Number.isFinite(requested) && requested > cappedMax) {
        return cypher.replace(/\bLIMIT\s+\d+(?![^'"]*['"])/i, `LIMIT ${cappedMax}`);
    }
    return cypher;
};

/**
 * Resuelve la configuración de Neo4j desde opciones o variables de entorno.
 * @param {object} [configOrOpts]
 * @returns {object}
 */
const resolveNeo4jConfig = (configOrOpts = {}) => {
    if (configOrOpts && configOrOpts.uri) return configOrOpts;
    if (configOrOpts && configOrOpts.neo4jConfig && configOrOpts.neo4jConfig.uri) return configOrOpts.neo4jConfig;
    if (configOrOpts && configOrOpts.credentials && configOrOpts.credentials.uri) return configOrOpts.credentials;
    return {
        uri: process.env.NEO4J_URI || '',
        user: process.env.NEO4J_USER || 'neo4j',
        password: process.env.NEO4J_PASSWORD || '',
        database: process.env.NEO4J_DATABASE || undefined,
    };
};

/**
 * Ejecuta una consulta Cypher en modo READ_ONLY con validación de mutaciones,
 * timeout <= 10s y límite de registros <= 500.
 *
 * Soporta dos firmas (Expand-and-Contract):
 *   1) runReadOnlyQuery(neo4jConfig, cypher, params = {}, optionsOrTimeout = 10000)
 *   2) runReadOnlyQuery(cypher, params = {}, options = { limit: 500, timeoutMs: 10000 })
 *
 * @returns {Promise<object[]>} Array de records (máximo 500)
 */
const runReadOnlyQuery = async (firstArg, secondArg, thirdArg = {}, fourthArg = {}) => {
    let neo4jConfig;
    let cypher;
    let params;
    let options;

    if (typeof firstArg === 'string') {
        cypher = firstArg;
        params = secondArg || {};
        options = typeof thirdArg === 'number' ? { timeoutMs: thirdArg } : (thirdArg || {});
        neo4jConfig = resolveNeo4jConfig(options);
    } else {
        neo4jConfig = resolveNeo4jConfig(firstArg);
        cypher = secondArg;
        params = thirdArg || {};
        options = typeof fourthArg === 'number' ? { timeoutMs: fourthArg } : (fourthArg || {});
    }

    // 1. Rechazar palabras clave mutantes ANTES de abrir sesión
    assertReadOnlyCypher(cypher);

    // 2. Acotar límite (<= 500) y timeout (<= 10000 ms)
    const effectiveLimit = Math.min(Math.max(1, Number(options.limit) || 500), 500);
    const effectiveTimeoutMs = Math.min(Math.max(100, Number(options.timeoutMs) || 10000), 10000);
    const safeCypher = enforceMaxLimit(cypher, effectiveLimit);

    await verifyByodbEndpointAsync(neo4jConfig);
    const conn = createConnection(neo4jConfig, { defaultAccessMode: neo4j.session.READ });
    try {
        const queryParams = params.ragId !== undefined ? { ...params, ragId: params.ragId } : { ...params };
        const result = await conn.session.executeRead(
            tx => tx.run(safeCypher, queryParams),
            { timeout: effectiveTimeoutMs }
        );
        return (result?.records || []).slice(0, effectiveLimit);
    } finally {
        await closeConnection(conn);
    }
};

/**
 * Bulk insert mediante UNWIND. Crea nodos Fuente, Dato y Concepto con relaciones
 * en una sola transacción Cypher.
 *
 * @param {object} neo4jConfig
 * @param {object} payload
 * @param {object} payload.source   { sourceId, name, description }
 * @param {Array}  payload.chunks   [{ chunkId, content, embedding, concepts[] }]
 *   Cada chunk tiene: chunkId (string único), content (texto), embedding (array),
 *   concepts (array de { name, type, mid })
 * @param {string} ragId     ID del RAG para etiquetar nodos
 */
const bulkInsertKnowledge = async (neo4jConfig, payload, ragId) => {
    await verifyByodbEndpointAsync(neo4jConfig);
    // Wake up instance if sleeping (with retries)
    await verifyConnection(neo4jConfig, 8, 8000);

    // Retry wrapper around the entire operation
    const maxRetries = 3;
    let lastError;

    for (let attempt = 1; attempt <= maxRetries; attempt++) {
        try {
            return await _doBulkInsert(neo4jConfig, payload, ragId);
        } catch (err) {
            lastError = err;
            const msg = err.message || '';
            if (msg.includes('No routing servers') || msg.includes('Connection acquisition timed out')) {
                if (attempt < maxRetries) {
                    console.warn(`[Neo4jHelper] bulkInsert felló (intento ${attempt}/${maxRetries}). Reintentando en 10s...`);
                    await new Promise(r => setTimeout(r, 10000));
                    await verifyConnection(neo4jConfig, 5, 5000);
                    continue;
                }
            }
            throw err;
        }
    }
    throw lastError;
};

/**
 * Implementación interna del bulk insert.
 */
const _doBulkInsert = async (neo4jConfig, payload, ragId) => {
    const { driver, session } = createConnection(neo4jConfig);
    try {
        // 1. Merge de la Fuente — clave compuesta (source_id, rag_id): la tenancy
        // es parte de la clave de MERGE, no un SET redundante (plan §3.1, R1).
        await session.run(`
            MERGE (f:Fuente {source_id: $sourceId, rag_id: $ragId})
            SET f.name = $sourceName,
                f.description = $sourceDesc,
                f.contributor_id = $contributorId,
                f.contributor_name = $contributorName,
                f.contribution_id = $contributionId,
                f.created_at = timestamp()
        `, {
            sourceId: payload.source.sourceId,
            ragId,
            sourceName: payload.source.name,
            sourceDesc: payload.source.description,
            contributorId: payload.source.contributorId || null,
            contributorName: payload.source.contributorName || null,
            contributionId: payload.source.contributionId || null,
        });

        if (!payload.chunks || payload.chunks.length === 0) return;

        // Determinar dimensiones reales para etiquetar por dimensión (:Dato_<dim>, :Concepto_<dim>)
        const firstChunkWithEmb = payload.chunks.find(ch => Array.isArray(ch.embedding) && ch.embedding.length > 0);
        const datoDims = sanitizeVectorDim(firstChunkWithEmb?.embedding?.length || 768);
        const datoDimLabelClause = datoDims ? `\n                SET d:${getDatoDimLabel(datoDims)}` : '';

        let conceptDims = null;
        for (const ch of payload.chunks) {
            const firstConceptWithEmb = (ch.concepts || []).find(c => Array.isArray(c.embedding) && c.embedding.length > 0);
            if (firstConceptWithEmb) {
                conceptDims = sanitizeVectorDim(firstConceptWithEmb.embedding.length);
                break;
            }
        }
        const conceptDimLabelClause = conceptDims ? `\n                SET c:${getConceptoDimLabel(conceptDims)}` : '';

        // 2. Bulk UNWIND para Datos y Conceptos (sin APOC — compatible AuraDB)
        const batchSize = 50;
        for (let i = 0; i < payload.chunks.length; i += batchSize) {
            const batch = payload.chunks.slice(i, i + batchSize);

            // Primero: crear Datos, Conceptos y relaciones Dato->Concepto
            await session.run(`
                UNWIND $batch AS chunk

                // Merge del Dato — clave compuesta (chunk_id, rag_id) + etiqueta dimensional (:Dato_<dim>)
                MERGE (d:Dato {chunk_id: chunk.chunkId, rag_id: $ragId})${datoDimLabelClause}
                SET d.content = chunk.content,
                    d.embedding = chunk.embedding,
                    d.voi = chunk.voi,
                    d.contributor_id = chunk.contributorId,
                    d.contributor_name = chunk.contributorName,
                    d.contributor_id_safe = coalesce(chunk.contributorId, ''),
                    d.contribution_id = chunk.contributionId,
                    d.created_at = timestamp()

                // Relación Fuente -> Dato (MATCH scoped por rag_id)
                WITH d, chunk
                MATCH (f:Fuente {source_id: $sourceId, rag_id: $ragId})
                MERGE (f)-[:CHUNK_N {index: chunk.idx}]->(d)

                // Procesar Conceptos si existen
                WITH d, chunk
                UNWIND chunk.concepts AS concept
                MERGE (c:Concepto {name: concept.mid, rag_id: $ragId})${conceptDimLabelClause}
                SET c.type = concept.type,
                    c.display_name = concept.name,
                    c.embedding = concept.embedding,
                    c.abstract = true
                MERGE (d)-[:REFIERE_A]->(c)
            `, {
                batch: batch.map((ch, idx) => ({
                    chunkId: ch.chunkId,
                    content: ch.content,
                    embedding: ch.embedding || [],
                    voi: ch.voi || 0.5,
                    concepts: (ch.concepts || []).map(c => ({
                        mid: c.mid,
                        name: c.name,
                        type: c.type,
                        embedding: c.embedding || []
                    })),
                    idx
                })),
                ragId,
                sourceId: payload.source.sourceId
            });

            // Segundo pase: relaciones entre Conceptos (tipo dinámico via MERGE)
            const allRelations = batch.flatMap(ch => ch.relations || []);
            if (allRelations.length > 0) {
                // Agrupar por tipo de relación para usar MERGE con tipo fijo
                const byType = {};
                for (const rel of allRelations) {
                    if (!byType[rel.type]) byType[rel.type] = [];
                    byType[rel.type].push(rel);
                }
                for (const [relType, rels] of Object.entries(byType)) {
                    // SECURITY: sanitizar relType — mismo patrón que ConceptMergeService
                    const safeRelType = relType.replace(/[^A-Z0-9_]/gi, '').toUpperCase();
                    if (!safeRelType) {
                        console.warn(`[Neo4jHelper] relType inválido ignorado: "${relType}"`);
                        continue;
                    }
                    await session.run(`
                        UNWIND $rels AS r
                        MATCH (c1:Concepto {name: r.sourceMid, rag_id: $ragId})
                        MATCH (c2:Concepto {name: r.targetMid, rag_id: $ragId})
                        MERGE (c1)-[:` + safeRelType + `]->(c2)
                    `, { rels, ragId });
                }
            }
        }

        // 3. Crear índices vectoriales aislados por dimensión si no existen (AuraDB-compatible, DT1)
        await ensureVectorIndexes(session, { datoDims, conceptDims: conceptDims || datoDims });
    } finally {
        await closeConnection({ driver, session });
    }
};

/**
 * Búsqueda vectorial híbrida: embedding + filtro por rag_id.
 *
 * @param {object} neo4jConfig
 * @param {number[]} embedding
 * @param {string} ragId
 * @param {number} topK
 * @returns {Promise<Array<{ node: object, score: number }>>}
 */
const vectorSearch = async (neo4jConfig, embedding, ragId, topK = 5, textQuery = '') => {
    await verifyByodbEndpointAsync(neo4jConfig);
    const { driver, session } = createConnection(neo4jConfig);
    const dbName = neo4jConfig.database || getDbName(neo4jConfig.uri);
    // Fase 1.3: deadline compartido de 8s para todas las queries de esta búsqueda.
    const deadlineMs = vectorSearchDeadlineMs();
    try {
        const queryDim = sanitizeVectorDim(Array.isArray(embedding) ? embedding.length : null);
        const preferredDatoIdx = queryDim ? getDatoVectorIndexName(queryDim) : null;
        const preferredConceptIdx = queryDim ? getConceptoVectorIndexName(queryDim) : null;
        const preferredDatoLabel = queryDim ? getDatoDimLabel(queryDim) : null;
        const preferredConceptLabel = queryDim ? getConceptoDimLabel(queryDim) : null;

        // Índices vectoriales disponibles (cacheado 5 min; invalida en ensureVectorIndexes).
        const snapshot = await getVectorIndexSnapshot(neo4jConfig, dbName, session);
        const indexNames = new Set(snapshot.map(s => s.name));

        const resolveActiveIndex = (preferredName, preferredLabel, legacyName, legacyLabel) => {
            if (preferredName && indexNames.has(preferredName)) return preferredName;
            if (preferredLabel) {
                const byDimLabel = snapshot.find(s => Array.isArray(s.labels) && s.labels.includes(preferredLabel));
                if (byDimLabel && byDimLabel.name) return byDimLabel.name;
            }
            if (indexNames.has(legacyName)) return legacyName;
            const byLegacyLabel = snapshot.find(s => Array.isArray(s.labels) && s.labels.includes(legacyLabel));
            return (byLegacyLabel && byLegacyLabel.name) ? byLegacyLabel.name : (byLegacyLabel ? legacyName : null);
        };

        const activeConceptIndex = resolveActiveIndex(
            preferredConceptIdx,
            preferredConceptLabel,
            'concepto_embeddings',
            'Concepto'
        );
        const activeDatoIndex = resolveActiveIndex(
            preferredDatoIdx,
            preferredDatoLabel,
            'dato_embeddings',
            'Dato'
        );

        // 1. Intentar recuperación en dos pasos filtrada por conceptos (DOC-001)
        if (activeConceptIndex) {
            try {
                const topKConcepts = Math.round(Math.max(topK * 10, 100)); // searchK controlado de conceptos
                const result = await session.run(`
                    CALL db.index.vector.queryNodes('${activeConceptIndex}', ${topKConcepts}, $embedding)
                    YIELD node AS c, score AS conceptScore
                    MATCH (d:Dato)-[:REFIERE_A]->(c)
                    WHERE d.rag_id = $ragId
                      AND d.embedding IS NOT NULL
                      AND size(d.embedding) = size($embedding)
                      AND (d.frequency_level IS NULL OR d.frequency_level >= 1)
                    WITH d, max(conceptScore) AS maxConceptScore
                    WITH d, maxConceptScore, vector.similarity.cosine(d.embedding, $embedding) AS dataScore
                    WITH d, (dataScore * 0.7 + maxConceptScore * 0.3) AS finalScore
                    ORDER BY finalScore DESC
                    LIMIT ${Math.round(topK)}
                    RETURN d AS node, finalScore AS score
                `, {
                    embedding,
                    ragId
                }, { timeout: remainingVectorTimeoutMs(deadlineMs) });

                if (result.records.length > 0) {
                    return result.records.map(r => ({
                        node: r.get('node')?.properties || {},
                        score: r.get('score')
                    }));
                }
            } catch (conceptErr) {
                // Invalidar caché si el índice desapareció/cambió; no cascadear si expiró el deadline.
                if (/index|no such|not found|unknown/i.test(String(conceptErr?.message || ''))) {
                    invalidateVectorIndexCache(neo4jConfig, dbName);
                }
                if (isNeo4jTimeoutError(conceptErr)) throw conceptErr;
            }
        }

        // 2. Fallback a búsqueda vectorial directa en :Dato_<dim> / :Dato
        if (activeDatoIndex && Date.now() < deadlineMs) {
            const searchK = Math.round(Math.max(topK * 10, 100));
            const limitK = Math.round(topK);
            try {
                const result = await session.run(`
                    CALL {
                        CALL db.index.vector.queryNodes('${activeDatoIndex}', ${searchK}, $embedding)
                        YIELD node, score
                        RETURN node, score
                    }
                    WITH node, score
                    WHERE node.rag_id = $ragId
                      AND (node.frequency_level IS NULL OR node.frequency_level >= 1)
                    ORDER BY score DESC
                    LIMIT ${limitK}
                    RETURN node, score
                `, {
                    embedding,
                    ragId
                }, { timeout: remainingVectorTimeoutMs(deadlineMs) });

                if (result.records.length > 0) {
                    return result.records.map(r => ({
                        node: r.get('node')?.properties || {},
                        score: r.get('score')
                    }));
                }
            } catch (vectorErr) {
                if (/index|no such|not found|unknown/i.test(String(vectorErr?.message || ''))) {
                    invalidateVectorIndexCache(neo4jConfig, dbName);
                }
                if (isNeo4jTimeoutError(vectorErr)) throw vectorErr;
            }
        }

        // Si el deadline compartido de 8s ya expiró, cortar antes del fallback coseno O(N·d).
        if (Date.now() >= deadlineMs) {
            return [];
        }

        // Fallback: Si el índice falla o el índice retornó 0 resultados por culpa del post-filtering.
        // Hacemos un pre-filtrado manual (MATCH WHERE) acotado a la misma dimensión vectorial.
        try {
            const limitK = Math.round(topK);
            const result = await session.run(`
                MATCH (d:Dato {rag_id: $ragId})
                WHERE d.content IS NOT NULL
                  AND d.embedding IS NOT NULL
                  AND size(d.embedding) = size($embedding)
                  AND (d.frequency_level IS NULL OR d.frequency_level >= 1)
                WITH d, vector.similarity.cosine(d.embedding, $embedding) AS score
                ORDER BY score DESC
                LIMIT ${limitK}
                RETURN d AS node, score
            `, { ragId, embedding }, { timeout: remainingVectorTimeoutMs(deadlineMs) });

            if (result.records.length > 0) {
                return result.records.map(r => ({
                    node: r.get('node')?.properties || {},
                    score: r.get('score')
                }));
            }
        } catch (simErr) {
            if (isNeo4jTimeoutError(simErr)) throw simErr;
        }

        // Fallback: CONTAINS
        const result = await session.run(`
            MATCH (d:Dato {rag_id: $ragId})
            WHERE d.content CONTAINS $query
              AND (d.frequency_level IS NULL OR d.frequency_level >= 1)
            RETURN d AS node, 0.5 AS score
            LIMIT $topK
        `, { ragId, topK: neo4j.int(Math.round(topK)), query: textQuery }, { timeout: remainingVectorTimeoutMs(deadlineMs) });
        return result.records.map(r => ({
            node: r.get('node')?.properties || {},
            score: r.get('score')
        }));
    } finally {
        await closeConnection({ driver, session });
    }
};

/**
 * Obtiene el contexto textual y los IDs de los nodos Dato recuperados.
 *
 * @param {object} neo4jConfig
 * @param {number[]} embedding
 * @param {string} ragId
 * @param {number} topK
 * @returns {Promise<{ contexts: string[], nodeIds: string[] }>}
 */
const retrieveContext = async (neo4jConfig, embedding, ragId, topK = 5, textQuery = '') => {
    const results = await vectorSearch(neo4jConfig, embedding, ragId, topK, textQuery);
    const contexts = [];
    const nodeIds = [];
    const contributors = [];

    for (const { node, score } of results) {
        if (node.content) {
            const nodeId = node.chunk_id || node.id || `dato_${nodeIds.length}`;
            contexts.push(node.content);
            nodeIds.push(nodeId);
            contributors.push({
                nodeId,
                contributorId: node.contributor_id || node.user_id || null,
                contributorName: node.contributor_name || null,
                contributionId: node.contribution_id || null,
                sourceId: node.source_id || null,
                score: score ?? 0,
            });
        }
    }

    return { contexts, nodeIds, contributors };
};

/**
 * Cuenta nodos Dato para un RAG.
 */
const countDataNodes = async (neo4jConfig, ragId) => {
    const result = await runQuery(neo4jConfig,
        'MATCH (d:Dato {rag_id: $ragId}) RETURN count(d) AS count',
        { ragId }
    );
    // El driver usa disableLosslessIntegers: el valor ya llega como number;
    // Number() cubre también el caso Integer de drivers sin esa config.
    return Number(result.records[0]?.get('count')) || 0;
};

/**
 * Elimina nodos Dato específicos (DETACH DELETE), scoped al ragId.
 */
const deleteDataNodes = async (neo4jConfig, chunkIds, ragId) => {
    if (!chunkIds.length) return;
    const { driver, session } = createConnection(neo4jConfig);
    try {
        await session.run(`
            UNWIND $ids AS chunkId
            MATCH (d:Dato {chunk_id: chunkId, rag_id: $ragId})
            DETACH DELETE d
        `, { ids: chunkIds, ragId });
    } finally {
        await closeConnection({ driver, session });
    }
};

/**
 * Limpia nodos huérfanos (Conceptos sin relaciones entrantes, Fuentes sin Datos).
 */
const cleanOrphans = async (neo4jConfig, ragId) => {
    const { driver, session } = createConnection(neo4jConfig);
    try {
        // Eliminar Conceptos huérfanos scoped al ragId (previene race condition multi-tenant)
        await session.run(`
            MATCH (c:Concepto {rag_id: $ragId})
            WHERE NOT EXISTS {
                MATCH (:Dato {rag_id: $ragId})-[:REFIERE_A]->(c)
            }
            DETACH DELETE c
        `, { ragId });

        // Eliminar Fuentes sin Datos scoped al ragId
        await session.run(`
            MATCH (f:Fuente {rag_id: $ragId})
            WHERE NOT EXISTS {
                MATCH (f)-[]->(:Dato)
            }
            DETACH DELETE f
        `, { ragId });
    } finally {
        await closeConnection({ driver, session });
    }
};

/**
 * Elimina todo el subgrafo de un RAG (Fuente, Dato, Concepto por rag_id).
 * Labels restringidas a las que el RAG posee, para no borrar futuros tipos
 * de nodo que casualmente tengan una propiedad rag_id (plan §3.4, R6).
 */
const deleteRagSubgraph = async (neo4jConfig, ragId) => {
    const { driver, session } = createConnection(neo4jConfig);
    try {
        await session.run(`
            MATCH (n:Fuente|Dato|Concepto {rag_id: $ragId})
            DETACH DELETE n
        `, { ragId });
    } finally {
        await closeConnection({ driver, session });
    }
};

/**
 * Inserta o actualiza chunks de forma 100% idempotente mediante
 * MERGE (d:DatoRAG { rag_id: $ragId, content_hash: chunk.content_hash }).
 * Diseñado para reintentos seguros del RagSyncOutboxWorker (CU02 / DT4).
 *
 * Soporta dos firmas:
 *   1) mergeChunksIdempotent(neo4jConfig, ragId, chunks, options = {})
 *   2) mergeChunksIdempotent(ragId, chunks, options = {})
 *
 * @returns {Promise<{ upserted: number, ragId: string }>}
 */
const mergeChunksIdempotent = async (firstArg, secondArg, thirdArg, fourthArg = {}) => {
    let neo4jConfig;
    let ragId;
    let chunks;
    let options;

    if (typeof firstArg === 'string') {
        ragId = firstArg;
        chunks = Array.isArray(secondArg) ? secondArg : [];
        options = thirdArg || {};
        neo4jConfig = resolveNeo4jConfig(options);
    } else {
        neo4jConfig = resolveNeo4jConfig(firstArg);
        ragId = secondArg;
        chunks = Array.isArray(thirdArg) ? thirdArg : [];
        options = fourthArg || {};
    }

    if (!ragId) {
        throw new Error('mergeChunksIdempotent requiere un ragId válido.');
    }
    if (chunks.length === 0) {
        return { upserted: 0, ragId };
    }

    const { driver, session } = createConnection(neo4jConfig);
    const batchSize = Math.max(1, Number(options.batchSize) || 50);
    let totalProcessed = 0;

    const firstWithEmb = chunks.find(ch => Array.isArray(ch?.embedding) && ch.embedding.length > 0);
    const datoDims = sanitizeVectorDim(firstWithEmb?.embedding?.length || null);
    const datoDimLabel = datoDims ? getDatoDimLabel(datoDims) : null;
    const setLabelsClause = datoDimLabel ? `SET d:Dato:${datoDimLabel}` : 'SET d:Dato';

    try {
        for (let i = 0; i < chunks.length; i += batchSize) {
            const batch = chunks.slice(i, i + batchSize).map((ch, idx) => {
                const content = ch.content ?? '';
                const contentHash = ch.content_hash
                    || ch.contentHash
                    || ch.sha256_hash
                    || crypto.createHash('sha256').update(String(content), 'utf8').digest('hex');

                return {
                    content_hash: contentHash,
                    chunk_id: ch.chunk_id || ch.chunkId || ch.id || `${ragId}_${contentHash.slice(0, 16)}_${i + idx}`,
                    content,
                    embedding: Array.isArray(ch.embedding) ? ch.embedding : [],
                    source_id: ch.source_id || ch.sourceId || options.sourceId || null,
                    voi: typeof ch.voi === 'number' ? ch.voi : 0.5,
                    contributor_id: ch.contributor_id || ch.contributorId || null,
                    contributor_name: ch.contributor_name || ch.contributorName || null,
                    contribution_id: ch.contribution_id || ch.contributionId || null,
                };
            });

            await session.run(`
                UNWIND $batch AS chunk
                MERGE (d:DatoRAG { rag_id: $ragId, content_hash: chunk.content_hash })
                ON CREATE SET
                    d.chunk_id = chunk.chunk_id,
                    d.content = chunk.content,
                    d.embedding = chunk.embedding,
                    d.source_id = chunk.source_id,
                    d.voi = chunk.voi,
                    d.contributor_id = chunk.contributor_id,
                    d.contributor_name = chunk.contributor_name,
                    d.contribution_id = chunk.contribution_id,
                    d.created_at = timestamp(),
                    d.updated_at = timestamp()
                ON MATCH SET
                    d.content = chunk.content,
                    d.embedding = CASE WHEN size(chunk.embedding) > 0 THEN chunk.embedding ELSE d.embedding END,
                    d.source_id = coalesce(chunk.source_id, d.source_id),
                    d.updated_at = timestamp()
                ${setLabelsClause}
            `, { batch, ragId });

            totalProcessed += batch.length;
        }

        // Asegurar índice vectorial por dimensión en embeddings reales (>= 64d) o cuando se pida explícitamente
        if (datoDims && (options.ensureIndex === true || (options.ensureIndex !== false && datoDims >= 64))) {
            await ensureVectorIndexes(session, { datoDims });
        }

        return { upserted: totalProcessed, ragId };
    } finally {
        await closeConnection({ driver, session });
    }
};

const isNeo4jIntMap = (v) =>
    v !== null &&
    typeof v === 'object' &&
    !Array.isArray(v) &&
    Object.keys(v).length === 2 &&
    typeof v.low === 'number' &&
    typeof v.high === 'number';

const unwrapNeo4jInt = (v) => {
    if (neo4j.isInt(v)) {
        return v.inSafeRange() ? v.toNumber() : v;
    }
    if (isNeo4jIntMap(v)) {
        const wrapped = neo4j.int(v);
        return wrapped.inSafeRange() ? wrapped.toNumber() : wrapped;
    }
    return v;
};

const isNativeNeo4jValue = (v) =>
    neo4j.isDate(v) ||
    neo4j.isDateTime(v) ||
    neo4j.isLocalDateTime(v) ||
    neo4j.isTime(v) ||
    neo4j.isLocalTime(v) ||
    neo4j.isDuration(v) ||
    neo4j.isPoint(v);

const reconstructNeo4jTemporal = (v) => {
    const year = Number(unwrapNeo4jInt(v.year));
    const month = Number(unwrapNeo4jInt(v.month));
    const day = Number(unwrapNeo4jInt(v.day));
    if (!Number.isFinite(year) || !Number.isFinite(month) || !Number.isFinite(day)) {
        return JSON.stringify(v);
    }

    const hasTime = v.hour !== undefined || v.minute !== undefined || v.second !== undefined;
    if (!hasTime) {
        try {
            return new neo4j.types.Date(year, month, day);
        } catch (_) {
            const pad = (n) => String(n).padStart(2, '0');
            return `${String(year).padStart(4, '0')}-${pad(month)}-${pad(day)}`;
        }
    }

    const hour = v.hour !== undefined ? Number(unwrapNeo4jInt(v.hour)) : 0;
    const minute = v.minute !== undefined ? Number(unwrapNeo4jInt(v.minute)) : 0;
    const second = v.second !== undefined ? Number(unwrapNeo4jInt(v.second)) : 0;
    const nanosecond = v.nanosecond !== undefined ? Number(unwrapNeo4jInt(v.nanosecond)) : 0;
    const tzOffset = v.timeZoneOffsetSeconds !== undefined && v.timeZoneOffsetSeconds !== null
        ? Number(unwrapNeo4jInt(v.timeZoneOffsetSeconds))
        : 0;
    const tzId = typeof v.timeZoneId === 'string' && v.timeZoneId ? v.timeZoneId : undefined;

    try {
        return new neo4j.types.DateTime(year, month, day, hour, minute, second, nanosecond, tzOffset, tzId);
    } catch (_) {
        try {
            return new Date(Date.UTC(year, month - 1, day, hour, minute, second, Math.floor(nanosecond / 1e6))).toISOString();
        } catch (__) {
            return JSON.stringify(v);
        }
    }
};

const sanitizeValueForNeo4j = (val, key = '') => {
    if (val === null || val === undefined) return undefined;
    if (typeof val === 'string' || typeof val === 'boolean') return val;
    if (typeof val === 'number') return Number.isFinite(val) ? val : undefined;
    if (neo4j.isInt(val) || isNeo4jIntMap(val)) return unwrapNeo4jInt(val);
    if (val instanceof Date) return val.toISOString();
    if (isNativeNeo4jValue(val)) return val;

    if (Array.isArray(val)) {
        if (key === 'embedding') {
            return val
                .map((x) => Number(unwrapNeo4jInt(x)))
                .filter((x) => Number.isFinite(x));
        }

        const sanitized = [];
        for (const item of val) {
            if (item === null || item === undefined) continue;
            if (typeof item === 'string' || typeof item === 'boolean') {
                sanitized.push(item);
            } else if (typeof item === 'number') {
                if (Number.isFinite(item)) sanitized.push(item);
            } else if (neo4j.isInt(item) || isNeo4jIntMap(item)) {
                sanitized.push(unwrapNeo4jInt(item));
            } else if (item instanceof Date) {
                sanitized.push(item.toISOString());
            } else if (isNativeNeo4jValue(item)) {
                sanitized.push(item);
            } else if (typeof item === 'object' && item.year !== undefined && item.month !== undefined && item.day !== undefined) {
                sanitized.push(reconstructNeo4jTemporal(item));
            } else {
                sanitized.push(JSON.stringify(item));
            }
        }

        if (sanitized.length === 0) return [];

        // Si el array es homogéneo numérico, asegurar float64 puro
        if (sanitized.every((x) => typeof x === 'number' && Number.isFinite(x))) {
            return sanitized;
        }
        // Neo4j exige arrays homogéneos; si hay tipos mezclados, homogeneizar a string
        const firstType = typeof sanitized[0];
        const isHomogeneous = sanitized.every((x) => typeof x === firstType && (firstType !== 'object' || x.constructor === sanitized[0].constructor));
        return isHomogeneous ? sanitized : sanitized.map((x) => (typeof x === 'string' ? x : String(x)));
    }

    if (typeof val === 'object') {
        if (val.year !== undefined && val.month !== undefined && val.day !== undefined) {
            return reconstructNeo4jTemporal(val);
        }
        return JSON.stringify(val);
    }

    return undefined;
};

/**
 * Sanitiza recursivamente (bottom-up) un mapa de propiedades para escritura segura en Neo4j:
 *  - Desenvuelve `{ low, high }` (neo4j.Integer serializado en JSONB) a Number / neo4j.int
 *  - Reconstruye `DateTime`/`Date` serializados en JSONB tras desenvolver sus campos internos
 *  - Preserva `embedding` como `number[]` primitivo finito para índices HNSW
 *  - Serializa cualquier `MAP` residual a JSON string para prevenir `GQL 22N01`
 *
 * @param {object} rawProps
 * @returns {object}
 */
const sanitizePropertiesForNeo4j = (rawProps) => {
    const out = {};
    if (!rawProps || typeof rawProps !== 'object') return out;
    for (const [k, v] of Object.entries(rawProps)) {
        const clean = sanitizeValueForNeo4j(v, k);
        if (clean !== undefined) {
            out[k] = clean;
        }
    }
    return out;
};

/**
 * Extrae y valida dinámicamente las etiquetas permitidas (`Dato`, `DatoRAG`, `Dato_<dims>`)
 * para restauración segura en Cypher y re-indexación en HNSW (DT1).
 */
const extractRestorableDatoLabels = (rawLabels, embedding, baseLabel) => {
    const labelSet = new Set([baseLabel]);
    if (Array.isArray(rawLabels)) {
        for (const lbl of rawLabels) {
            if (lbl === 'Dato' || lbl === 'DatoRAG') {
                labelSet.add(lbl);
            } else if (typeof lbl === 'string') {
                const m = /^Dato_(\d+)$/.exec(lbl);
                if (m) {
                    const dimLabel = getDatoDimLabel(Number(m[1]));
                    if (dimLabel) {
                        labelSet.add('Dato');
                        labelSet.add(dimLabel);
                    }
                }
            }
        }
    }
    if (Array.isArray(embedding) && embedding.length > 0) {
        const dimLabel = getDatoDimLabel(embedding.length);
        if (dimLabel) {
            labelSet.add('Dato');
            labelSet.add(dimLabel);
        }
    }
    return Array.from(labelSet).sort();
};

/**
 * Restaura nodos y relaciones podados desde un snapshot de `graph_pruning_commands.backup_snapshot`
 * para soportar `undo` en CU05 (PruneGraphCommand).
 *
 * Soporta dos firmas:
 *   1) restoreNodesSnapshot(neo4jConfig, ragId, snapshotNodes, options = {})
 *   2) restoreNodesSnapshot(ragId, snapshotNodes, options = {})
 *
 * `snapshotNodes` puede ser:
 *   - Array de nodos: [{ chunk_id, content_hash, labels, properties, relationships }]
 *   - Objeto snapshot: { nodes: [...], relationships: [...] }
 *
 * @returns {Promise<{ restoredNodes: number, restoredRelationships: number, ragId: string }>}
 */
const restoreNodesSnapshot = async (firstArg, secondArg, thirdArg, fourthArg = {}) => {
    let neo4jConfig;
    let ragId;
    let snapshotInput;
    let options;

    if (typeof firstArg === 'string') {
        ragId = firstArg;
        snapshotInput = secondArg;
        options = thirdArg || {};
        neo4jConfig = resolveNeo4jConfig(options);
    } else {
        neo4jConfig = resolveNeo4jConfig(firstArg);
        ragId = secondArg;
        snapshotInput = thirdArg;
        options = fourthArg || {};
    }

    if (!ragId) {
        throw new Error('restoreNodesSnapshot requiere un ragId válido.');
    }

    const rawNodes = Array.isArray(snapshotInput)
        ? snapshotInput
        : (Array.isArray(snapshotInput?.nodes) ? snapshotInput.nodes : []);

    const rawRelationships = Array.isArray(snapshotInput?.relationships)
        ? [...snapshotInput.relationships]
        : [];

    for (const node of rawNodes) {
        if (Array.isArray(node?.relationships)) {
            rawRelationships.push(...node.relationships);
        }
    }

    if (rawNodes.length === 0 && rawRelationships.length === 0) {
        return { restoredNodes: 0, restoredRelationships: 0, ragId };
    }

    const { driver, session } = createConnection(neo4jConfig);
    let restoredNodes = 0;
    let restoredRelationships = 0;

    try {
        if (rawNodes.length > 0) {
            const datoRagByLabels = new Map();
            const datoByLabels = new Map();

            for (let idx = 0; idx < rawNodes.length; idx++) {
                const n = rawNodes[idx];
                const rawProps = { ...(n.properties || n) };
                delete rawProps.labels;
                delete rawProps.relationships;
                delete rawProps.properties;

                const props = sanitizePropertiesForNeo4j(rawProps);
                const chunkId = props.chunk_id || n.chunk_id || n.chunkId || n.id || null;
                const contentHash = props.content_hash || n.content_hash || n.contentHash || null;
                const labels = Array.isArray(n.labels) ? n.labels : [];
                props.rag_id = ragId;

                if (labels.includes('DatoRAG') || (!chunkId && contentHash)) {
                    const safeLabels = extractRestorableDatoLabels(labels, props.embedding, 'DatoRAG');
                    const labelKey = safeLabels.join(':');
                    if (!datoRagByLabels.has(labelKey)) datoRagByLabels.set(labelKey, []);
                    datoRagByLabels.get(labelKey).push({
                        content_hash: contentHash || crypto.createHash('sha256').update(String(props.content || chunkId || ''), 'utf8').digest('hex'),
                        props,
                    });
                } else {
                    const safeLabels = extractRestorableDatoLabels(labels, props.embedding, 'Dato');
                    const labelKey = safeLabels.join(':');
                    if (!datoByLabels.has(labelKey)) datoByLabels.set(labelKey, []);
                    datoByLabels.get(labelKey).push({
                        chunk_id: chunkId || `restored_${idx}`,
                        props,
                    });
                }
            }

            for (const [labelKey, groupNodes] of datoByLabels.entries()) {
                await session.run(`
                    UNWIND $nodes AS item
                    MERGE (d:Dato { chunk_id: item.chunk_id, rag_id: $ragId })
                    SET d += item.props,
                        d.rag_id = $ragId,
                        d.restored_at = timestamp()
                    SET d:${labelKey}
                `, { nodes: groupNodes, ragId });
                restoredNodes += groupNodes.length;
            }

            for (const [labelKey, groupNodes] of datoRagByLabels.entries()) {
                await session.run(`
                    UNWIND $nodes AS item
                    MERGE (d:DatoRAG { content_hash: item.content_hash, rag_id: $ragId })
                    SET d += item.props,
                        d.rag_id = $ragId,
                        d.restored_at = timestamp()
                    SET d:${labelKey}
                `, { nodes: groupNodes, ragId });
                restoredNodes += groupNodes.length;
            }
        }

        if (rawRelationships.length > 0) {
            const byType = {};
            for (const rel of rawRelationships) {
                const safeType = String(rel.type || 'RELATES_TO').replace(/[^A-Z0-9_]/gi, '').toUpperCase();
                if (!safeType) continue;
                if (!byType[safeType]) byType[safeType] = [];
                byType[safeType].push({
                    fromChunkId: rel.fromChunkId || rel.sourceChunkId || rel.from,
                    toName: rel.toName || rel.targetName || rel.to,
                    props: sanitizePropertiesForNeo4j(rel.properties || {}),
                });
            }

            for (const [relType, rels] of Object.entries(byType)) {
                const validRels = rels.filter(r => r.fromChunkId && r.toName);
                if (validRels.length === 0) continue;
                await session.run(`
                    UNWIND $rels AS r
                    MATCH (a { rag_id: $ragId })
                    WHERE a.chunk_id = r.fromChunkId OR a.content_hash = r.fromChunkId
                    MERGE (b:Concepto { name: r.toName, rag_id: $ragId })
                    MERGE (a)-[rel:${relType}]->(b)
                    SET rel += r.props
                `, { rels: validRels, ragId });
                restoredRelationships += validRels.length;
            }
        }

        return { restoredNodes, restoredRelationships, ragId };
    } finally {
        await closeConnection({ driver, session });
    }
};

module.exports = {
    createConnection,
    closeConnection,
    verifyConnection,
    verifyByodbEndpointAsync,
    runQuery,
    runReadOnlyQuery,
    assertReadOnlyCypher,
    injectLimit,
    enforceMaxLimit,
    bulkInsertKnowledge,
    mergeChunksIdempotent,
    sanitizePropertiesForNeo4j,
    restoreNodesSnapshot,
    vectorSearch,
    retrieveContext,
    countDataNodes,
    deleteDataNodes,
    cleanOrphans,
    deleteRagSubgraph,
    getDbName,
    closeAllDrivers,
    sanitizeVectorDim,
    getDatoDimLabel,
    getConceptoDimLabel,
    getDatoVectorIndexName,
    getConceptoVectorIndexName,
    ensureVectorIndexes
};

// Registrar handlers de shutdown SOLO cuando se ejecuta como script principal
// (evita instalar process.exit dentro de workers Jest, que cuelga la suite).
if (require.main === module) {
    const shutdown = async () => {
        await closeAllDrivers();
        process.exit(0);
    };
    process.on('SIGTERM', shutdown);
    process.on('SIGINT', shutdown);
}
