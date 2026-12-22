#!/usr/bin/env node
'use strict';

/**
 * @file phase7_backfill_secrets.js
 * @description Idempotent Phase 7 (Expand-and-Contract) secret backfill CLI script.
 *
 * Dry-run by default. Pass `--commit` to apply updates to Supabase.
 *
 * Responsibilities:
 *   1. `consumer_api_keys`: Backfills any row with non-empty plaintext `api_key`
 *      missing `api_key_hash` (SHA-256 via `CryptoService.hashSha256`) and/or
 *      `api_key_prefix` (first 15 chars). If the row schema includes `api_key_enc`
 *      and it is empty, also encrypts `api_key` with `CryptoService.encrypt`.
 *   2. `tools`: Backfills any row with non-empty plaintext `headers` and
 *      `headers_enc IS NULL` into `headers_enc` via `CryptoService.encrypt(JSON.stringify(headers))`.
 *
 * Safety:
 *   - Uses explicit pagination (`.range()`) to avoid PostgREST's 1,000-row silent truncation.
 *   - NEVER logs plaintext API keys or tool headers.
 *   - NEVER deletes or nullifies plaintext columns (nullification is performed by
 *     `supabase/migrations/20261122_phase3_contract.sql` after verifying backfill).
 */

const KEY_PREFIX_LENGTH = 15;
const DEFAULT_PAGE_SIZE = 500;

/**
 * Normalizes tool headers into a non-empty plain object, or returns null if empty.
 * Mirrors `EncryptedToolHeadersDecorator.parseRawHeaders`.
 *
 * @param {object|string|null|undefined} rawHeaders
 * @returns {Record<string, string>|null}
 */
function normalizeNonEmptyHeaders(rawHeaders) {
  if (!rawHeaders) return null;

  if (typeof rawHeaders === 'object' && !Array.isArray(rawHeaders)) {
    const normalized = {};
    for (const [k, v] of Object.entries(rawHeaders)) {
      if (k && v !== undefined && v !== null) {
        normalized[String(k).trim()] = String(v);
      }
    }
    return Object.keys(normalized).length > 0 ? normalized : null;
  }

  if (typeof rawHeaders === 'string') {
    const trimmed = rawHeaders.trim();
    if (!trimmed) return null;
    try {
      const parsed = JSON.parse(trimmed);
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        return normalizeNonEmptyHeaders(parsed);
      }
    } catch (_) {
      return { Authorization: trimmed };
    }
  }

  return null;
}

/**
 * Fetches all rows from a Supabase query using explicit `.range()` pagination
 * to avoid PostgREST's 1,000-row silent truncation.
 *
 * @param {Function} buildQuery - `(from, to) => PostgrestFilterBuilder`
 * @param {number} pageSize
 * @returns {Promise<Array<object>>}
 */
async function fetchAllPaginated(buildQuery, pageSize = DEFAULT_PAGE_SIZE) {
  const rows = [];
  let offset = 0;

  while (true) {
    const query = buildQuery(offset, offset + pageSize - 1);
    const { data, error } = await query;
    if (error) {
      throw new Error(error.message || String(error));
    }

    const batch = Array.isArray(data) ? data : [];
    rows.push(...batch);

    if (batch.length < pageSize) {
      break;
    }
    offset += pageSize;
  }

  return rows;
}

/**
 * Idempotently backfills plaintext secrets in `consumer_api_keys` and `tools`.
 *
 * @param {object} options
 * @param {object} options.supabase - Supabase client instance
 * @param {object} [options.crypto] - CryptoService ({ encrypt, hashSha256 })
 * @param {boolean} [options.commit=false] - When false, runs in dry-run mode (no DB writes)
 * @param {number} [options.pageSize=500] - Pagination batch size
 * @param {object} [options.logger=console] - Logger with `.info`/`.warn`/`.error`
 * @returns {Promise<{
 *   commit: boolean,
 *   consumerApiKeys: { scanned: number, needsBackfill: number, updated: number, skipped: number, errors: Array<object> },
 *   tools: { scanned: number, needsBackfill: number, updated: number, skipped: number, errors: Array<object> }
 * }>}
 */
async function backfillSecrets({
  supabase,
  crypto: cryptoService,
  commit = false,
  pageSize = DEFAULT_PAGE_SIZE,
  logger = console,
} = {}) {
  if (!supabase) {
    throw new Error('backfillSecrets requires a supabase client instance');
  }

  const resolvedCrypto = cryptoService || require('../lib/crypto').CryptoService;
  if (!resolvedCrypto || typeof resolvedCrypto.hashSha256 !== 'function' || typeof resolvedCrypto.encrypt !== 'function') {
    throw new Error('backfillSecrets requires a crypto service with hashSha256() and encrypt()');
  }

  const summary = {
    commit: Boolean(commit),
    consumerApiKeys: { scanned: 0, needsBackfill: 0, updated: 0, skipped: 0, errors: [] },
    tools: { scanned: 0, needsBackfill: 0, updated: 0, skipped: 0, errors: [] },
  };

  // -------------------------------------------------------------------------
  // 1. Backfill public.consumer_api_keys (api_key -> api_key_hash + api_key_prefix [+ api_key_enc if present])
  // -------------------------------------------------------------------------
  const apiKeyRows = await fetchAllPaginated((from, to) => {
    const q = supabase
      .from('consumer_api_keys')
      .select('id, api_key, api_key_hash, api_key_prefix')
      .not('api_key', 'is', null);
    return typeof q.range === 'function' ? q.range(from, to) : q;
  }, pageSize);

  for (const row of apiKeyRows) {
    summary.consumerApiKeys.scanned += 1;

    const plainKey = typeof row.api_key === 'string' ? row.api_key.trim() : '';
    if (!plainKey) {
      summary.consumerApiKeys.skipped += 1;
      continue;
    }

    const patch = {};
    if (!row.api_key_hash) {
      patch.api_key_hash = resolvedCrypto.hashSha256(plainKey);
    }
    if (!row.api_key_prefix) {
      patch.api_key_prefix = plainKey.slice(0, KEY_PREFIX_LENGTH);
    }
    // Only populate api_key_enc when the schema/row explicitly exposes that column
    if (Object.prototype.hasOwnProperty.call(row, 'api_key_enc') && !row.api_key_enc) {
      patch.api_key_enc = resolvedCrypto.encrypt(plainKey);
    }

    if (Object.keys(patch).length === 0) {
      summary.consumerApiKeys.skipped += 1;
      continue;
    }

    summary.consumerApiKeys.needsBackfill += 1;

    if (!commit) {
      continue;
    }

    const { error } = await supabase
      .from('consumer_api_keys')
      .update(patch)
      .eq('id', row.id);

    if (error) {
      summary.consumerApiKeys.errors.push({ id: row.id, message: error.message || String(error) });
      if (logger && typeof logger.error === 'function') {
        logger.error(`[phase7_backfill_secrets] Failed to backfill consumer_api_keys id=${row.id}: ${error.message || error}`);
      }
    } else {
      summary.consumerApiKeys.updated += 1;
    }
  }

  // -------------------------------------------------------------------------
  // 2. Backfill public.tools (headers -> headers_enc)
  // -------------------------------------------------------------------------
  const toolRows = await fetchAllPaginated((from, to) => {
    const q = supabase
      .from('tools')
      .select('id, headers, headers_enc')
      .not('headers', 'is', null)
      .is('headers_enc', null);
    return typeof q.range === 'function' ? q.range(from, to) : q;
  }, pageSize);

  for (const row of toolRows) {
    summary.tools.scanned += 1;

    if (row.headers_enc) {
      summary.tools.skipped += 1;
      continue;
    }

    const normalizedHeaders = normalizeNonEmptyHeaders(row.headers);
    if (!normalizedHeaders) {
      summary.tools.skipped += 1;
      continue;
    }

    summary.tools.needsBackfill += 1;

    if (!commit) {
      continue;
    }

    const encryptedHeaders = resolvedCrypto.encrypt(JSON.stringify(normalizedHeaders));
    const { error } = await supabase
      .from('tools')
      .update({ headers_enc: encryptedHeaders })
      .eq('id', row.id);

    if (error) {
      summary.tools.errors.push({ id: row.id, message: error.message || String(error) });
      if (logger && typeof logger.error === 'function') {
        logger.error(`[phase7_backfill_secrets] Failed to backfill tools id=${row.id}: ${error.message || error}`);
      }
    } else {
      summary.tools.updated += 1;
    }
  }

  return summary;
}

if (require.main === module) {
  (async () => {
    try {
      require('dotenv').config({ path: require('path').resolve(__dirname, '../.env') });
    } catch (_) {
      // dotenv optional if env vars are already exported
    }

    const commit = process.argv.includes('--commit');
    const supabase = require('../lib/supabase');
    const { CryptoService } = require('../lib/crypto');

    try {
      const mode = commit ? 'COMMIT' : 'DRY-RUN';
      console.log(`[phase7_backfill_secrets] Starting backfill in ${mode} mode...`);

      const result = await backfillSecrets({
        supabase,
        crypto: CryptoService,
        commit,
        logger: console,
      });

      console.log(JSON.stringify(result, null, 2));

      const totalErrors = result.consumerApiKeys.errors.length + result.tools.errors.length;
      if (totalErrors > 0) {
        process.exitCode = 1;
      }
    } catch (err) {
      console.error('[phase7_backfill_secrets] Fatal error:', err.message || err);
      process.exitCode = 1;
    }
  })();
}

module.exports = {
  backfillSecrets,
  normalizeNonEmptyHeaders,
};
