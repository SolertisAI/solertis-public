#!/usr/bin/env node
'use strict';

/**
 * @file rotate_encryption_keys.js
 * @description CLI para gestionar Envelope Encryption sobre Supabase Vault KMS y
 * ejecutar la re-encriptación en lote de secretos en base de datos (cierre DT2).
 *
 * Ejemplos de uso:
 *   # 1. Dry-run (por defecto, sin escrituras): audita cuántas filas requieren migración a la versión activa
 *   node backend/scripts/rotate_encryption_keys.js
 *
 *   # 2. Sellar v1 en Supabase Vault (si no existe) y migrar filas legadas sin prefijo a v1:...
 *   node backend/scripts/rotate_encryption_keys.js --target v1 --commit
 *
 *   # 3. Generar una nueva DEK CSPRNG (ej. v2) dentro de Supabase Vault KMS, activarla y re-encriptar toda la BD
 *   node backend/scripts/rotate_encryption_keys.js --generate-new v2 --commit
 */

const path = require('node:path');
require('dotenv').config({ path: path.resolve(__dirname, '../.env') });

const { keyVaultService } = require('../services/security/KeyVaultService');
const { keyRotationWorker } = require('../services/security/KeyRotationWorker');
const { CryptoService } = require('../lib/crypto');

function parseArgs(argv) {
  const opts = {
    commit: false,
    targetVersion: null,
    generateNew: null,
  };

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--commit') {
      opts.commit = true;
    } else if (arg === '--target' && argv[i + 1]) {
      opts.targetVersion = argv[++i];
    } else if (arg.startsWith('--target=')) {
      opts.targetVersion = arg.split('=')[1];
    } else if (arg === '--generate-new' && argv[i + 1]) {
      opts.generateNew = argv[++i];
    } else if (arg.startsWith('--generate-new=')) {
      opts.generateNew = arg.split('=')[1];
    }
  }

  return opts;
}

async function main() {
  const opts = parseArgs(process.argv.slice(2));

  const initRes = await keyVaultService.initialize({ bootstrapFromEnv: opts.commit });
  console.log('[KeyVaultService] Keyring inicializado:', initRes);

  if (opts.generateNew) {
    if (!opts.commit) {
      throw new Error('Para crear y activar una nueva DEK en Supabase Vault KMS con --generate-new debe pasar también --commit.');
    }
    const reg = await keyVaultService.registerKeyVersion(opts.generateNew, { makeActive: true });
    console.log('[KeyVaultService] Nueva DEK registrada y activada en Supabase Vault:', reg);
    opts.targetVersion = opts.generateNew;
  }

  const targetVersion = opts.targetVersion || CryptoService.getCurrentKeyVersion();
  const summary = await keyRotationWorker.rotateAll({
    targetVersion,
    commit: opts.commit,
  });

  console.log(JSON.stringify(summary, null, 2));
}

if (require.main === module) {
  main().catch((err) => {
    console.error('[rotate_encryption_keys] Error:', err.message);
    process.exit(1);
  });
}

module.exports = { parseArgs, main };
