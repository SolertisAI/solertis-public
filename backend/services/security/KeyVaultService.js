'use strict';

/**
 * @file KeyVaultService.js
 * @description Proveedor de Envelope Encryption respaldado por Supabase Vault KMS (`supabase_vault`, DT2).
 *
 * Responsabilidades:
 *   1. Cargar al arranque (y refrescar periódicamente) las Data Encryption Keys (DEKs)
 *      desde `public.vault_load_keyring()`, donde permanecen cifradas en reposo bajo la
 *      Root Key (KEK AEAD) gestionada externamente por la infraestructura de Supabase.
 *   2. Sellar automáticamente `v1` desde `process.env.ENCRYPTION_KEY` si el registro en Vault
 *      aún está vacío (migración transparente cero-downtime).
 *   3. Generar y activar nuevas versiones de DEK (`v2`, `v3`, ...) directamente en Vault KMS
 *      mediante `public.vault_register_dek` sin requerir editar variables manuales en Render.
 */

const defaultSupabase = require('../../lib/supabase');
const defaultCrypto = require('../../lib/crypto');
const defaultLogger = require('../../lib/logger');

const DEFAULT_REFRESH_MS = 5 * 60 * 1000; // 5 minutos

class KeyVaultService {
  /**
   * @param {object} [deps]
   */
  constructor(deps = {}) {
    this.supabase = deps.supabase || defaultSupabase;
    this.crypto = deps.crypto || defaultCrypto.CryptoService;
    this.logger = deps.logger || defaultLogger;
    this.refreshIntervalMs = deps.refreshIntervalMs || DEFAULT_REFRESH_MS;
    this._timer = null;
  }

  /**
   * Carga el keyring desde Supabase Vault KMS en la memoria de `CryptoService`.
   * Si Vault aún no tiene ninguna DEK y `ENCRYPTION_KEY` está presente en el entorno,
   * sella `v1` automáticamente (bootstrap idempotente).
   *
   * @param {{ bootstrapFromEnv?: boolean }} [opts]
   * @returns {Promise<{ loadedCount: number, activeVersion: string|null, bootstrapped: boolean }>}
   */
  async initialize(opts = {}) {
    const bootstrapFromEnv = opts.bootstrapFromEnv !== false;
    let bootstrapped = false;

    const { data, error } = await this.supabase.rpc('vault_load_keyring');
    if (error) {
      this.logger.warn(
        { err: error.message || error },
        '[KeyVaultService] No se pudo consultar vault_load_keyring; operando con fallback de variables de entorno'
      );
      return { loadedCount: 0, activeVersion: null, bootstrapped: false };
    }

    let entries = Array.isArray(data) ? data : [];

    if (entries.length === 0 && bootstrapFromEnv) {
      const envHex = (process.env.ENCRYPTION_KEY_V1 || process.env.ENCRYPTION_KEY || '').trim();
      if (/^[0-9a-fA-F]{64,}$/.test(envHex)) {
        const { error: regErr } = await this.supabase.rpc('vault_register_dek', {
          p_key_version: 'v1',
          p_hex_key: envHex.slice(0, 64),
          p_make_active: true,
        });
        if (!regErr) {
          bootstrapped = true;
          const reload = await this.supabase.rpc('vault_load_keyring');
          if (!reload.error && Array.isArray(reload.data)) {
            entries = reload.data;
          }
        } else {
          this.logger.warn(
            { err: regErr.message || regErr },
            '[KeyVaultService] Falló bootstrap automático de v1 en Supabase Vault'
          );
        }
      }
    }

    const result = this.crypto.setVaultKeyring(entries);
    if (result.loadedCount > 0) {
      this.logger.info(
        { loadedCount: result.loadedCount, activeVersion: result.activeVersion, bootstrapped },
        '[KeyVaultService] Keyring DEK cargado desde Supabase Vault KMS'
      );
    }

    return { ...result, bootstrapped };
  }

  /**
   * Registra (o genera con CSPRNG de 256 bits) una nueva versión de llave DEK en Supabase Vault KMS
   * y recarga inmediatamente el keyring en memoria.
   *
   * @param {string} keyVersion - ej. 'v2'
   * @param {{ hexKey?: string, makeActive?: boolean }} [opts]
   */
  async registerKeyVersion(keyVersion, opts = {}) {
    const version = String(keyVersion || '').trim().toLowerCase();
    if (!/^v[0-9]+$/.test(version)) {
      throw new Error(`Formato de versión inválido '${keyVersion}'. Use 'v1', 'v2', etc.`);
    }

    const hexKey = opts.hexKey
      ? String(opts.hexKey).trim()
      : this.crypto.generateSecureToken(32);

    if (!/^[0-9a-fA-F]{64,}$/.test(hexKey)) {
      throw new Error('hexKey debe contener al menos 64 caracteres hexadecimales (32 bytes)');
    }

    const makeActive = opts.makeActive !== false;
    const { data, error } = await this.supabase.rpc('vault_register_dek', {
      p_key_version: version,
      p_hex_key: hexKey.slice(0, 64),
      p_make_active: makeActive,
    });

    if (error) {
      throw new Error(`Error registrando DEK ${version} en Supabase Vault: ${error.message || String(error)}`);
    }

    await this.initialize({ bootstrapFromEnv: false });
    return data;
  }

  /**
   * Inicia el refresco periódico no bloqueante del keyring desde Vault KMS.
   */
  startAutoRefresh() {
    if (this._timer) return;
    this._timer = setInterval(() => {
      this.initialize({ bootstrapFromEnv: false }).catch((err) => {
        this.logger.warn({ err: err?.message }, '[KeyVaultService] Fallo en refresco periódico de Vault KMS');
      });
    }, this.refreshIntervalMs);
    if (typeof this._timer.unref === 'function') {
      this._timer.unref();
    }
  }

  stopAutoRefresh() {
    if (this._timer) {
      clearInterval(this._timer);
      this._timer = null;
    }
  }
}

const keyVaultService = new KeyVaultService();

module.exports = {
  KeyVaultService,
  keyVaultService,
};
