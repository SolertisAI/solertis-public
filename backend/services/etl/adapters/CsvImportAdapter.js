const fs = require('fs');
const path = require('path');
const logger = require('../../../lib/logger');
const { SCRATCH_DIR } = require('../../../lib/constants');

/**
 * CSV Import Adapter
 *
 * Para cuando no hay API de facturación disponible.
 * Formato CSV esperado:
 *   provider,service,billing_period,amount_cents,currency,invoice_url
 *   supabase,database,2026-01-01,2500,USD,https://...
 *
 * Útil para carga manual inicial mientras se implementan las APIs.
 */

class CsvImportAdapter {
  static get provider() { return 'csv_import'; }

  async fetchBilling(period) {
    return [];
  }

  async importFromFile(filePath) {
    // T10: el path debe ser relativo y su resolución final (realpath, que
    // neutraliza symlinks) debe quedar DENTRO de backend/scratch/. Se rechazan
    // paths absolutos, escapes con '..' y symlinks que apunten fuera del
    // directorio permitido. Sin esto, un admin podía leer backend/.env
    // (ENCRYPTION_KEY, service_role) vía LFI.
    if (typeof filePath !== 'string' || filePath.trim() === '') {
      const err = new Error('filePath es requerido.');
      err.statusCode = 400;
      throw err;
    }
    if (path.isAbsolute(filePath)) {
      const err = new Error('Acceso denegado: se requiere un path relativo dentro de backend/scratch/.');
      err.statusCode = 400;
      throw err;
    }

    const scratchDir = fs.realpathSync(SCRATCH_DIR);
    const candidate = path.resolve(scratchDir, filePath);

    // Rechazar '..' que escapen del directorio permitido
    const rel = path.relative(scratchDir, candidate);
    if (rel.startsWith('..') || path.isAbsolute(rel)) {
      const err = new Error('Acceso denegado: el path debe estar dentro de backend/scratch/.');
      err.statusCode = 400;
      throw err;
    }

    // Realpath para neutralizar symlinks: el archivo debe existir y su destino
    // final debe quedar dentro de scratch/.
    let real;
    try {
      real = fs.realpathSync(candidate);
    } catch (e) {
      const err = new Error(`Archivo no encontrado dentro de backend/scratch/: ${filePath}`);
      err.statusCode = 400;
      throw err;
    }
    const realRel = path.relative(scratchDir, real);
    if (realRel.startsWith('..') || path.isAbsolute(realRel)) {
      const err = new Error('Acceso denegado: el path (o un symlink) escapa de backend/scratch/.');
      err.statusCode = 400;
      throw err;
    }

    const absolute = real;
    const content = fs.readFileSync(absolute, 'utf-8');
    const lines = content.trim().split('\n');
    if (lines.length < 2) return [];

    const headers = lines[0].split(',').map(h => h.trim());
    const results = [];

    for (let i = 1; i < lines.length; i++) {
      const vals = lines[i].split(',').map(v => v.trim());
      const row = {};
      headers.forEach((h, idx) => { row[h] = vals[idx]; });
      results.push({
        provider: row.provider,
        service: row.service,
        billing_period: row.billing_period,
        amount_cents: parseInt(row.amount_cents, 10),
        currency: row.currency || 'USD',
        invoice_url: row.invoice_url || null,
        raw_data: row,
      });
    }

    logger.info({ file: absolute, records: results.length }, 'CSV import parsed');
    return results;
  }

  async importAndPersist(filePath) {
    const supabase = require('../../../lib/supabase');
    const items = await this.importFromFile(filePath);
    const loaded = [];

    for (const item of items) {
      const { error } = await supabase
        .from('operational_costs')
        .upsert({
          provider: item.provider,
          service: item.service,
          billing_period: item.billing_period,
          amount_cents: item.amount_cents,
          currency: item.currency,
          invoice_url: item.invoice_url,
          raw_data: item.raw_data,
        }, {
          onConflict: 'provider, service, billing_period',
          ignoreDuplicates: true,
        });
      if (!error) loaded.push(item);
      else logger.error({ error, item }, 'CSV import: upsert failed');
    }

    return { total: items.length, loaded: loaded.length, items: loaded };
  }
}

module.exports = CsvImportAdapter;
