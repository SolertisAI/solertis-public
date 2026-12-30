'use strict';

const fs = require('fs');
const path = require('path');
const { CryptoService } = require('../lib/crypto');
const { backfillSecrets, normalizeNonEmptyHeaders } = require('../scripts/phase7_backfill_secrets');

/**
 * Helper: builds an in-memory mock Supabase client supporting paginated
 * `.select().not().is().range()` and `.update().eq()`.
 */
function createMockSupabase({ consumerApiKeys = [], tools = [], failUpdateIds = new Set() } = {}) {
  const tables = {
    consumer_api_keys: consumerApiKeys.map((r) => ({ ...r })),
    tools: tools.map((r) => ({ ...r })),
  };
  const updateCalls = [];

  const supabase = {
    updateCalls,
    tables,
    from(tableName) {
      return {
        select() {
          const filters = [];
          let rangeArgs = null;

          const builder = {
            not(col, op, val) {
              filters.push((row) => (op === 'is' && val === null ? row[col] !== null && row[col] !== undefined : true));
              return builder;
            },
            is(col, val) {
              filters.push((row) => (val === null ? row[col] === null || row[col] === undefined : row[col] === val));
              return builder;
            },
            range(from, to) {
              rangeArgs = [from, to];
              return builder;
            },
            then(resolve, reject) {
              try {
                let rows = (tables[tableName] || []).filter((r) => filters.every((fn) => fn(r)));
                if (rangeArgs) {
                  const [from, to] = rangeArgs;
                  rows = rows.slice(from, to + 1);
                }
                resolve({ data: rows.map((r) => ({ ...r })), error: null });
              } catch (err) {
                if (reject) reject(err);
              }
            },
          };

          return builder;
        },

        update(patch) {
          return {
            async eq(col, val) {
              updateCalls.push({ table: tableName, col, val, patch: { ...patch } });
              if (failUpdateIds.has(val)) {
                return { data: null, error: { message: `simulated failure for ${val}` } };
              }
              const target = (tables[tableName] || []).find((r) => r[col] === val);
              if (target) {
                Object.assign(target, patch);
              }
              return { data: target ? [target] : [], error: null };
            },
          };
        },
      };
    },
  };

  return supabase;
}

/**
 * Recursively lists all `.js` files under the given directories.
 */
function collectJsFiles(dirs) {
  const results = [];
  for (const dir of dirs) {
    if (!fs.existsSync(dir)) continue;
    const entries = fs.readdirSync(dir, { withFileTypes: true });
    for (const entry of entries) {
      const fullPath = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        if (entry.name === 'node_modules' || entry.name === 'tests') continue;
        results.push(...collectJsFiles([fullPath]));
      } else if (entry.isFile() && entry.name.endsWith('.js')) {
        results.push(fullPath);
      }
    }
  }
  return results;
}

describe('Phase 7 — Contract Prep, Secret Backfill & Static Audit', () => {
  describe('phase7_backfill_secrets.js (dry-run and commit modes)', () => {
    const samplePlainKey1 = 'sk-rag-live-1234567890abcdef1234567890abcdef';
    const samplePlainKey2 = 'sk-rag-live-fedcba0987654321fedcba0987654321';
    const sampleToolHeaders = { Authorization: 'Bearer secret-mcp-token', 'X-Tenant': 'acme' };

    test('dry-run mode (default) identifies rows needing backfill without mutating DB', async () => {
      const supabase = createMockSupabase({
        consumerApiKeys: [
          { id: 'k1', api_key: samplePlainKey1, api_key_hash: null, api_key_prefix: null },
          {
            id: 'k2',
            api_key: samplePlainKey2,
            api_key_hash: CryptoService.hashSha256(samplePlainKey2),
            api_key_prefix: samplePlainKey2.slice(0, 15),
          },
          { id: 'k3', api_key: null, api_key_hash: 'already-hashed', api_key_prefix: 'sk-rag-already' },
        ],
        tools: [
          { id: 't1', headers: sampleToolHeaders, headers_enc: null },
          { id: 't2', headers: {}, headers_enc: null },
          { id: 't3', headers: { Authorization: 'Bearer x' }, headers_enc: 'v1:already:encrypted:payload' },
        ],
      });

      const summary = await backfillSecrets({
        supabase,
        crypto: CryptoService,
      });

      expect(summary.commit).toBe(false);
      expect(summary.consumerApiKeys).toEqual({
        scanned: 2,
        needsBackfill: 1,
        updated: 0,
        skipped: 1,
        errors: [],
      });
      expect(summary.tools).toEqual({
        scanned: 2,
        needsBackfill: 1,
        updated: 0,
        skipped: 1,
        errors: [],
      });
      expect(supabase.updateCalls).toHaveLength(0);
    });

    test('commit mode hashes/encrypts plaintext secrets without losing or nullifying originals', async () => {
      const supabase = createMockSupabase({
        consumerApiKeys: [
          { id: 'k1', api_key: samplePlainKey1, api_key_hash: null, api_key_prefix: null },
          { id: 'k2', api_key: samplePlainKey2, api_key_hash: null, api_key_prefix: null, api_key_enc: null },
        ],
        tools: [
          { id: 't1', headers: sampleToolHeaders, headers_enc: null },
          { id: 't2', headers: 'Bearer raw-header-token', headers_enc: null },
          { id: 't3', headers: {}, headers_enc: null },
        ],
      });

      const summary = await backfillSecrets({
        supabase,
        crypto: CryptoService,
        commit: true,
      });

      expect(summary.commit).toBe(true);
      expect(summary.consumerApiKeys.updated).toBe(2);
      expect(summary.consumerApiKeys.errors).toEqual([]);
      expect(summary.tools.updated).toBe(2);
      expect(summary.tools.skipped).toBe(1);
      expect(summary.tools.errors).toEqual([]);

      // Verify consumer_api_keys k1: hash + prefix populated, plaintext preserved until Contract SQL
      const k1 = supabase.tables.consumer_api_keys.find((r) => r.id === 'k1');
      expect(k1.api_key).toBe(samplePlainKey1);
      expect(k1.api_key_hash).toBe(CryptoService.hashSha256(samplePlainKey1));
      expect(k1.api_key_prefix).toBe(samplePlainKey1.slice(0, 15));
      expect(k1).not.toHaveProperty('api_key_enc');

      // Verify consumer_api_keys k2: when schema includes api_key_enc, it is also encrypted
      const k2 = supabase.tables.consumer_api_keys.find((r) => r.id === 'k2');
      expect(k2.api_key_hash).toBe(CryptoService.hashSha256(samplePlainKey2));
      expect(CryptoService.decrypt(k2.api_key_enc)).toBe(samplePlainKey2);

      // Verify tools t1 & t2: encrypted headers decrypt losslessly
      const t1 = supabase.tables.tools.find((r) => r.id === 't1');
      expect(t1.headers).toEqual(sampleToolHeaders);
      expect(JSON.parse(CryptoService.decrypt(t1.headers_enc))).toEqual(sampleToolHeaders);

      const t2 = supabase.tables.tools.find((r) => r.id === 't2');
      expect(JSON.parse(CryptoService.decrypt(t2.headers_enc))).toEqual({
        Authorization: 'Bearer raw-header-token',
      });

      // Idempotency check: second run performs 0 updates
      const secondRun = await backfillSecrets({
        supabase,
        crypto: CryptoService,
        commit: true,
      });
      expect(secondRun.consumerApiKeys.needsBackfill).toBe(0);
      expect(secondRun.consumerApiKeys.updated).toBe(0);
      expect(secondRun.tools.needsBackfill).toBe(0);
      expect(secondRun.tools.updated).toBe(0);
    });

    test('records per-row errors without aborting remaining rows', async () => {
      const silentLogger = { info: jest.fn(), warn: jest.fn(), error: jest.fn() };
      const supabase = createMockSupabase({
        consumerApiKeys: [
          { id: 'k-fail', api_key: samplePlainKey1, api_key_hash: null, api_key_prefix: null },
          { id: 'k-ok', api_key: samplePlainKey2, api_key_hash: null, api_key_prefix: null },
        ],
        tools: [],
        failUpdateIds: new Set(['k-fail']),
      });

      const summary = await backfillSecrets({
        supabase,
        crypto: CryptoService,
        commit: true,
        logger: silentLogger,
      });

      expect(summary.consumerApiKeys.updated).toBe(1);
      expect(summary.consumerApiKeys.errors).toHaveLength(1);
      expect(summary.consumerApiKeys.errors[0].id).toBe('k-fail');
    });

    test('normalizeNonEmptyHeaders handles objects, JSON strings, raw tokens, and empty values', () => {
      expect(normalizeNonEmptyHeaders(null)).toBeNull();
      expect(normalizeNonEmptyHeaders({})).toBeNull();
      expect(normalizeNonEmptyHeaders('   ')).toBeNull();
      expect(normalizeNonEmptyHeaders('{"X-Api-Key":"abc"}')).toEqual({ 'X-Api-Key': 'abc' });
      expect(normalizeNonEmptyHeaders('Bearer xyz')).toEqual({ Authorization: 'Bearer xyz' });
    });
  });

  describe('Static code audit — zero UPDATE transactions across backend', () => {
    test('prototipo/backend has ZERO .from("transactions").update( calls', () => {
      const backendRoot = path.resolve(__dirname, '..');
      const scanDirs = [
        path.join(backendRoot, 'controllers'),
        path.join(backendRoot, 'controls'),
        path.join(backendRoot, 'services'),
        path.join(backendRoot, 'repositories'),
        path.join(backendRoot, 'proxies'),
        path.join(backendRoot, 'workers'),
        path.join(backendRoot, 'cron'),
        path.join(backendRoot, 'middleware'),
        path.join(backendRoot, 'routes'),
      ];

      const files = collectJsFiles(scanDirs);
      expect(files.length).toBeGreaterThan(20);

      // Matches `.from('transactions')` or `.from("transactions")` followed by `.update(` (multiline-safe)
      const txUpdateRegex = /\.from\(\s*['"]transactions['"]\s*\)\s*\.update\s*\(/gm;
      const violations = [];

      for (const filePath of files) {
        const content = fs.readFileSync(filePath, 'utf8');
        if (txUpdateRegex.test(content)) {
          violations.push(path.relative(backendRoot, filePath));
        }
        txUpdateRegex.lastIndex = 0;
      }

      expect(violations).toEqual([]);
    });
  });

  describe('20261122_phase3_contract.sql migration verification', () => {
    const migrationPath = path.resolve(
      __dirname,
      '../../supabase/migrations_legacy/20261122_phase3_contract.sql'
    );

    test('exists and contains safety guards, append-only trigger, unique index, nullification, and Neo4j note', () => {
      expect(fs.existsSync(migrationPath)).toBe(true);
      const sql = fs.readFileSync(migrationPath, 'utf8');

      // 1. Pre-flight safety guard DO block
      expect(sql).toMatch(/DO\s+\$\$/i);
      expect(sql).toMatch(/consumer_api_keys/i);
      expect(sql).toMatch(/api_key_hash\s+IS\s+NULL/i);
      expect(sql).toMatch(/headers_enc\s+IS\s+NULL/i);
      expect(sql).toMatch(/RAISE\s+EXCEPTION/i);

      // 2. Append-only trigger function & trigger on public.transactions
      expect(sql).toMatch(/CREATE\s+OR\s+REPLACE\s+FUNCTION\s+public\.prevent_transactions_mutation\(\)/i);
      expect(sql).toMatch(/SECURITY\s+DEFINER/i);
      expect(sql).toMatch(/SET\s+search_path\s*=\s*public,\s*pg_temp/i);
      expect(sql).toMatch(/CREATE\s+TRIGGER\s+trg_transactions_append_only/i);
      expect(sql).toMatch(/BEFORE\s+UPDATE\s+OR\s+DELETE\s+ON\s+public\.transactions/i);

      // 3. Partial unique index on utility_signals
      expect(sql).toMatch(
        /CREATE\s+UNIQUE\s+INDEX\s+IF\s+NOT\s+EXISTS\s+uq_utility_signals_obs_item_key/i
      );
      expect(sql).toMatch(/ON\s+public\.utility_signals\s*\(\s*observation_id,\s*item_type,\s*item_id,\s*signal_key\s*\)/i);
      expect(sql).toMatch(/WHERE\s+observation_id\s+IS\s+NOT\s+NULL/i);

      // 4. Nullification of plaintext secrets
      expect(sql).toMatch(/UPDATE\s+public\.consumer_api_keys[\s\S]*SET\s+api_key\s*=\s*NULL/i);
      expect(sql).toMatch(/UPDATE\s+public\.tools[\s\S]*SET\s+headers\s*=\s*NULL/i);

      // 5. Commented Neo4j AuraDB Cypher constraint with :Dato vs :DatoRAG reconciliation
      expect(sql).toMatch(/CREATE\s+CONSTRAINT\s+dato_rag_hash_unique\s+IF\s+NOT\s+EXISTS\s+FOR\s+\(d:DatoRAG\)/i);
      expect(sql).toMatch(/CREATE\s+CONSTRAINT\s+dato_rag_hash_unique\s+IF\s+NOT\s+EXISTS\s+FOR\s+\(d:Dato\)/i);
    });
  });

  describe('20261129_phase7_drop_nullified_secret_columns.sql & DT14 Final Contract Closure', () => {
    const dropMigrationPath = path.resolve(
      __dirname,
      '../../supabase/migrations_legacy/20261129_phase7_drop_nullified_secret_columns.sql'
    );

    test('exists, verifies 0 non-null rows in DO $$ block, and drops api_key and headers columns', () => {
      expect(fs.existsSync(dropMigrationPath)).toBe(true);
      const sql = fs.readFileSync(dropMigrationPath, 'utf8');

      expect(sql).toMatch(/DO\s+\$\$/i);
      expect(sql).toMatch(/consumer_api_keys[\s\S]*api_key\s+IS\s+NOT\s+NULL/i);
      expect(sql).toMatch(/tools[\s\S]*headers\s+IS\s+NOT\s+NULL/i);
      expect(sql).toMatch(/RAISE\s+EXCEPTION/i);
      expect(sql).toMatch(/ALTER\s+TABLE\s+public\.consumer_api_keys\s+DROP\s+COLUMN\s+IF\s+EXISTS\s+api_key\s*;/i);
      expect(sql).toMatch(/ALTER\s+TABLE\s+public\.tools\s+DROP\s+COLUMN\s+IF\s+EXISTS\s+headers\s*;/i);
    });

    test('RagNodeController.js and auth.routes.js have ZERO direct supabase.from(...) queries and DomainEntities has ZERO .select("*")', () => {
      const backendRoot = path.resolve(__dirname, '..');
      const ragNodeCtrlContent = fs.readFileSync(
        path.join(backendRoot, 'controllers/RagNodeController.js'),
        'utf8'
      );
      const authRoutesContent = fs.readFileSync(
        path.join(backendRoot, 'routes/auth.routes.js'),
        'utf8'
      );
      const domainEntitiesContent = fs.readFileSync(
        path.join(backendRoot, 'domain/DomainEntities.js'),
        'utf8'
      );

      expect(ragNodeCtrlContent).not.toMatch(/supabase\s*\.\s*from\s*\(/);
      expect(authRoutesContent).not.toMatch(/supabase\s*\.\s*from\s*\(/);
      expect(domainEntitiesContent).not.toMatch(/\.select\(\s*['"]\*['"]\s*\)/);
      expect(domainEntitiesContent).not.toMatch(/fields\s*\|\|\s*['"]\*['"]/);
    });
  });
});
