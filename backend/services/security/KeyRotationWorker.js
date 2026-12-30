'use strict';

/**
 * @file KeyRotationWorker.js
 * @description Worker y orquestador idempotente de re-encriptación por lotes (cierre DT2).
 *
 * Recorre con paginación explícita (`.range()`, sin truncamiento PostgREST de 1.000 filas)
 * todas las tablas y campos JSONB que almacenan ciphertexts AES-256-GCM:
 *   1. `public.rag_configs` (`neo4j_password_enc`, `pinecone_api_key_enc`, `advanced.*.api_key_enc`, `encryption_key_version`)
 *   2. `public.rag_evaluation_models` (`api_key_enc`)
 *   3. `public.sql_source_configs` (`connection_string_enc`)
 *   4. `public.tools` (`headers_enc`)
 *   5. `public.consumer_api_keys` (`provider_api_key_encrypted`)
 *   6. `public.observation_records` (`payload` cuando es ciphertext string)
 *
 * Seguridad:
 *   - `commit = false` (dry-run) por defecto en invocaciones programáticas/CLI.
 *   - Verifica integridad round-trip (`CryptoService.reEncrypt`) antes de cada `UPDATE`.
 *   - Nunca imprime secretos en claro ni ciphertexts completos en logs.
 *   - Aísla filas huérfanas/indescifrables en `errors[]` sin abortar el lote.
 */

const defaultSupabase = require('../../lib/supabase');
const { CryptoService: defaultCrypto } = require('../../lib/crypto');
const defaultLogger = require('../../lib/logger');
const { invalidateInferenceContext } = require('../../lib/inferenceContextCache');
const AuditLogService = require('../AuditLogService');

const DEFAULT_PAGE_SIZE = 500;

/**
 * Pagina de forma determinista cualquier consulta PostgREST ordenada por `id`.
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
    if (batch.length < pageSize) break;
    offset += pageSize;
  }

  return rows;
}

/**
 * Extrae el entero de versión desde 'v1', 'v2', ... (ej. 'v2' -> 2).
 */
function parseVersionNumber(targetVersion) {
  const m = String(targetVersion || 'v1').trim().toLowerCase().match(/^v([0-9]+)$/);
  return m ? Number(m[1]) : 1;
}

/**
 * Recorre recursivamente un objeto JSONB (`rag_configs.advanced`) rotando cualquier
 * propiedad `api_key_enc` que requiera migración hacia `targetVersion`.
 *
 * @returns {{ value: any, rotatedCount: number, errors: Array<string> }}
 */
function rotateNestedAdvancedSecrets(node, cryptoService, targetVersion, pathPrefix = 'advanced') {
  if (!node || typeof node !== 'object') {
    return { value: node, rotatedCount: 0, errors: [] };
  }

  if (Array.isArray(node)) {
    let totalRotated = 0;
    const allErrors = [];
    const nextArr = node.map((item, idx) => {
      const res = rotateNestedAdvancedSecrets(item, cryptoService, targetVersion, `${pathPrefix}[${idx}]`);
      totalRotated += res.rotatedCount;
      allErrors.push(...res.errors);
      return res.value;
    });
    return { value: totalRotated > 0 ? nextArr : node, rotatedCount: totalRotated, errors: allErrors };
  }

  let totalRotated = 0;
  let mutated = false;
  const allErrors = [];
  const clone = { ...node };

  for (const [key, val] of Object.entries(node)) {
    if (key === 'api_key_enc' && typeof val === 'string' && val.trim().length > 0) {
      if (cryptoService.needsReEncryption(val, targetVersion)) {
        try {
          clone[key] = cryptoService.reEncrypt(val, targetVersion);
          totalRotated += 1;
          mutated = true;
        } catch (err) {
          allErrors.push(`${pathPrefix}.${key}: ${err.message}`);
        }
      }
    } else if (val && typeof val === 'object') {
      const sub = rotateNestedAdvancedSecrets(val, cryptoService, targetVersion, `${pathPrefix}.${key}`);
      if (sub.rotatedCount > 0) {
        clone[key] = sub.value;
        totalRotated += sub.rotatedCount;
        mutated = true;
      }
      allErrors.push(...sub.errors);
    }
  }

  return { value: mutated ? clone : node, rotatedCount: totalRotated, errors: allErrors };
}

class KeyRotationWorker {
  /**
   * @param {object} [deps]
   */
  constructor(deps = {}) {
    this.supabase = deps.supabase || defaultSupabase;
    this.crypto = deps.crypto || defaultCrypto;
    this.logger = deps.logger || defaultLogger;
    this.auditLogService = deps.auditLogService || AuditLogService;
  }

  /**
   * Rota en lote todos los ciphertexts hacia `targetVersion`.
   *
   * @param {object} [options]
   * @param {string} [options.targetVersion] - Versión destino (por defecto `crypto.getCurrentKeyVersion()`)
   * @param {boolean} [options.commit=false] - Si es `false`, ejecuta en modo dry-run sin escribir en BD
   * @param {number} [options.pageSize=500]
   * @param {string|null} [options.actorUserId=null]
   */
  async rotateAll({
    targetVersion,
    commit = false,
    pageSize = DEFAULT_PAGE_SIZE,
    actorUserId = null,
  } = {}) {
    const resolvedTarget = String(targetVersion || this.crypto.getCurrentKeyVersion() || 'v1')
      .trim()
      .toLowerCase();

    if (!/^v[0-9]+$/.test(resolvedTarget)) {
      throw new Error(`targetVersion inválida: '${resolvedTarget}' (se esperaba formato v1, v2, ...)`);
    }

    // Validar que la llave destino existe antes de iniciar el barrido
    const probe = this.crypto.encrypt('solertis-dek-probe', resolvedTarget);
    if (this.crypto.decrypt(probe) !== 'solertis-dek-probe') {
      throw new Error(`Fallo de autoverificación para la llave destino ${resolvedTarget}`);
    }

    const targetVersionNum = parseVersionNumber(resolvedTarget);
    const report = {
      commit: Boolean(commit),
      targetVersion: resolvedTarget,
      targetVersionNum,
      tables: {
        rag_configs: { scanned: 0, needsRotation: 0, updated: 0, skipped: 0, errors: [] },
        rag_evaluation_models: { scanned: 0, needsRotation: 0, updated: 0, skipped: 0, errors: [] },
        sql_source_configs: { scanned: 0, needsRotation: 0, updated: 0, skipped: 0, errors: [] },
        tools: { scanned: 0, needsRotation: 0, updated: 0, skipped: 0, errors: [] },
        consumer_api_keys: { scanned: 0, needsRotation: 0, updated: 0, skipped: 0, errors: [] },
        observation_records: { scanned: 0, needsRotation: 0, updated: 0, skipped: 0, errors: [] },
      },
      totalNeedsRotation: 0,
      totalUpdated: 0,
      totalErrors: 0,
    };

    // 1. rag_configs (neo4j_password_enc, pinecone_api_key_enc, advanced.*.api_key_enc, encryption_key_version)
    await this._rotateRagConfigs(report.tables.rag_configs, resolvedTarget, targetVersionNum, commit, pageSize);

    // 2. Columnas simples cifradas
    await this._rotateSimpleColumn({
      stats: report.tables.rag_evaluation_models,
      table: 'rag_evaluation_models',
      column: 'api_key_enc',
      targetVersion: resolvedTarget,
      commit,
      pageSize,
    });

    await this._rotateSimpleColumn({
      stats: report.tables.sql_source_configs,
      table: 'sql_source_configs',
      column: 'connection_string_enc',
      targetVersion: resolvedTarget,
      commit,
      pageSize,
    });

    await this._rotateSimpleColumn({
      stats: report.tables.tools,
      table: 'tools',
      column: 'headers_enc',
      targetVersion: resolvedTarget,
      commit,
      pageSize,
    });

    await this._rotateSimpleColumn({
      stats: report.tables.consumer_api_keys,
      table: 'consumer_api_keys',
      column: 'provider_api_key_encrypted',
      targetVersion: resolvedTarget,
      commit,
      pageSize,
    });

    // 3. observation_records.payload (solo cuando es string con estructura ciphertext)
    await this._rotateObservationPayloads(report.tables.observation_records, resolvedTarget, commit, pageSize);

    for (const tbl of Object.values(report.tables)) {
      report.totalNeedsRotation += tbl.needsRotation;
      report.totalUpdated += tbl.updated;
      report.totalErrors += tbl.errors.length;
    }

    if (commit && this.auditLogService && typeof this.auditLogService.record === 'function') {
      try {
        await this.auditLogService.record({
          actorId: actorUserId,
          action: 'KEY_ROTATION_COMPLETED',
          resourceType: 'encryption_key_registry',
          resourceId: resolvedTarget,
          metadata: {
            targetVersion: resolvedTarget,
            totalNeedsRotation: report.totalNeedsRotation,
            totalUpdated: report.totalUpdated,
            totalErrors: report.totalErrors,
          },
        });
      } catch (_) {
        // Best-effort audit logging
      }
    }

    return report;
  }

  async _rotateRagConfigs(stats, targetVersion, targetVersionNum, commit, pageSize) {
    const rows = await fetchAllPaginated((from, to) => {
      const q = this.supabase
        .from('rag_configs')
        .select('id, rag_id, neo4j_password_enc, pinecone_api_key_enc, advanced, encryption_key_version')
        .order('id', { ascending: true });
      return typeof q.range === 'function' ? q.range(from, to) : q;
    }, pageSize);

    for (const row of rows) {
      stats.scanned += 1;
      const patch = {};
      const rowErrors = [];
      let hasAnySecret = false;

      for (const col of ['neo4j_password_enc', 'pinecone_api_key_enc']) {
        const val = row[col];
        if (typeof val === 'string' && val.trim().length > 0) {
          hasAnySecret = true;
          if (this.crypto.needsReEncryption(val, targetVersion)) {
            try {
              patch[col] = this.crypto.reEncrypt(val, targetVersion);
            } catch (err) {
              rowErrors.push(`${col}: ${err.message}`);
            }
          }
        }
      }

      if (row.advanced && typeof row.advanced === 'object') {
        const advRes = rotateNestedAdvancedSecrets(row.advanced, this.crypto, targetVersion);
        if (advRes.rotatedCount > 0) {
          hasAnySecret = true;
          patch.advanced = advRes.value;
        }
        if (advRes.errors.length > 0) {
          hasAnySecret = true;
          rowErrors.push(...advRes.errors);
        }
      }

      if (rowErrors.length > 0) {
        stats.errors.push({ id: row.id, rag_id: row.rag_id, reasons: rowErrors });
      }

      const needsVersionBump =
        rowErrors.length === 0 &&
        (Object.keys(patch).length > 0 || (hasAnySecret && Number(row.encryption_key_version) !== targetVersionNum));

      if (needsVersionBump) {
        patch.encryption_key_version = targetVersionNum;
      }

      if (Object.keys(patch).length === 0) {
        stats.skipped += 1;
        continue;
      }

      stats.needsRotation += 1;
      if (!commit) continue;

      const { error } = await this.supabase.from('rag_configs').update(patch).eq('id', row.id);
      if (error) {
        stats.errors.push({ id: row.id, rag_id: row.rag_id, reasons: [error.message] });
      } else {
        stats.updated += 1;
        invalidateInferenceContext(row.rag_id);
      }
    }
  }

  async _rotateSimpleColumn({ stats, table, column, targetVersion, commit, pageSize }) {
    const rows = await fetchAllPaginated((from, to) => {
      const q = this.supabase
        .from(table)
        .select(`id, ${column}`)
        .not(column, 'is', null)
        .order('id', { ascending: true });
      return typeof q.range === 'function' ? q.range(from, to) : q;
    }, pageSize);

    for (const row of rows) {
      stats.scanned += 1;
      const val = row[column];
      if (typeof val !== 'string' || !val.trim() || !this.crypto.needsReEncryption(val, targetVersion)) {
        stats.skipped += 1;
        continue;
      }

      let rotated;
      try {
        rotated = this.crypto.reEncrypt(val, targetVersion);
      } catch (err) {
        stats.errors.push({ id: row.id, reasons: [`${column}: ${err.message}`] });
        continue;
      }

      stats.needsRotation += 1;
      if (!commit) continue;

      const { error } = await this.supabase
        .from(table)
        .update({ [column]: rotated })
        .eq('id', row.id);

      if (error) {
        stats.errors.push({ id: row.id, reasons: [error.message] });
      } else {
        stats.updated += 1;
      }
    }
  }

  async _rotateObservationPayloads(stats, targetVersion, commit, pageSize) {
    const rows = await fetchAllPaginated((from, to) => {
      const q = this.supabase
        .from('observation_records')
        .select('id, payload')
        .not('payload', 'is', null)
        .order('id', { ascending: true });
      return typeof q.range === 'function' ? q.range(from, to) : q;
    }, pageSize);

    for (const row of rows) {
      stats.scanned += 1;
      const val = row.payload;
      if (typeof val !== 'string' || !this.crypto.needsReEncryption(val, targetVersion)) {
        stats.skipped += 1;
        continue;
      }

      let rotated;
      try {
        rotated = this.crypto.reEncrypt(val, targetVersion);
      } catch (err) {
        stats.errors.push({ id: row.id, reasons: [`payload: ${err.message}`] });
        continue;
      }

      stats.needsRotation += 1;
      if (!commit) continue;

      const { error } = await this.supabase
        .from('observation_records')
        .update({ payload: rotated })
        .eq('id', row.id);

      if (error) {
        stats.errors.push({ id: row.id, reasons: [error.message] });
      } else {
        stats.updated += 1;
      }
    }
  }
}

const keyRotationWorker = new KeyRotationWorker();

module.exports = {
  KeyRotationWorker,
  keyRotationWorker,
  rotateNestedAdvancedSecrets,
};
