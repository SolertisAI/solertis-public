'use strict';

/**
 * @file EncryptedToolHeadersDecorator.js
 * @description Patrón Decorator (CU03 / CU01 — DT2) para el cifrado autenticado
 *   AES-256-GCM de cabeceras HTTP sensibles de herramientas (`tools.headers_enc`)
 *   con soporte dual-read durante la fase Expand-and-Contract.
 *
 * Responsabilidades:
 *   - `prepareSecureHeaders(rawHeaders)`: normaliza y cifra cabeceras hacia `tools.headers_enc`
 *     usando `CryptoService.encrypt`. Nunca persiste secretos en texto plano en `headers_enc`.
 *   - `revealHeaders(toolOrCipher)`: estrategia dual-read — descifra `headers_enc` si existe;
 *     en su defecto hace fallback a `headers` legado (JSONB / string).
 *   - `sanitizeToolOutput(toolRecord)`: elimina `headers` y `headers_enc` de las respuestas HTTP
 *     hacia el cliente y expone únicamente un indicador booleano `has_headers`.
 */

const defaultCrypto = require('../../lib/crypto');

class EncryptedToolHeadersDecorator {
  /**
   * @param {object} [options]
   * @param {object} [options.cryptoService] - Servicio compatible con { encrypt, decrypt }
   */
  constructor(options = {}) {
    this.crypto = options.cryptoService || defaultCrypto.CryptoService || defaultCrypto;
  }

  /**
   * Normaliza cabeceras crudas (objeto o string JSON/Authorization) a un objeto plano.
   *
   * @param {object|string|null|undefined} rawHeaders
   * @returns {Record<string, string>}
   */
  parseRawHeaders(rawHeaders) {
    if (!rawHeaders) return {};

    if (typeof rawHeaders === 'object' && !Array.isArray(rawHeaders)) {
      const normalized = {};
      for (const [k, v] of Object.entries(rawHeaders)) {
        if (k && v !== undefined && v !== null) {
          normalized[String(k).trim()] = String(v);
        }
      }
      return normalized;
    }

    if (typeof rawHeaders === 'string' && rawHeaders.trim().length > 0) {
      const trimmed = rawHeaders.trim();
      try {
        const parsed = JSON.parse(trimmed);
        if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
          return this.parseRawHeaders(parsed);
        }
      } catch {
        return { Authorization: trimmed };
      }
    }

    return {};
  }

  /**
   * Cifra las cabeceras HTTP con AES-256-GCM para persistirlas en `tools.headers_enc`.
   * Si no hay cabeceras, retorna `null`.
   *
   * @param {object|string|null|undefined} rawHeaders
   * @returns {string|null} Ciphertext versionado ("v1:iv:authTag:ciphertext") o null
   */
  prepareSecureHeaders(rawHeaders) {
    const normalized = this.parseRawHeaders(rawHeaders);
    const keys = Object.keys(normalized);
    if (keys.length === 0) {
      return null;
    }
    const serialized = JSON.stringify(normalized);
    return this.crypto.encrypt(serialized);
  }

  /**
   * Estrategia Dual-Read (Expand-and-Contract):
   *   1. Si recibe un registro de tool con `headers_enc` (o un string cifrado directo),
   *      descifra con AES-256-GCM y retorna el objeto JSON.
   *   2. Si `headers_enc` no existe, hace fallback a `headers` (plaintext legado).
   *
   * @param {object|string|null|undefined} toolRecordOrCipher
   * @returns {Record<string, string>}
   */
  revealHeaders(toolRecordOrCipher) {
    if (!toolRecordOrCipher) return {};

    // Caso 1: string cifrado directo
    if (typeof toolRecordOrCipher === 'string') {
      const decrypted = this.crypto.decrypt(toolRecordOrCipher);
      const parsed = JSON.parse(decrypted);
      return parsed && typeof parsed === 'object' ? parsed : {};
    }

    // Caso 2: registro de tabla `tools`
    if (typeof toolRecordOrCipher === 'object') {
      if (toolRecordOrCipher.headers_enc) {
        const decrypted = this.crypto.decrypt(toolRecordOrCipher.headers_enc);
        const parsed = JSON.parse(decrypted);
        return parsed && typeof parsed === 'object' ? parsed : {};
      }

      if (toolRecordOrCipher.headers) {
        return this.parseRawHeaders(toolRecordOrCipher.headers);
      }
    }

    return {};
  }

  /**
   * Sanitiza un registro de `tools` antes de devolverlo al cliente HTTP:
   * nunca expone `headers_enc` ni `headers` en texto plano.
   *
   * @param {object|null} toolRecord
   * @returns {object|null}
   */
  sanitizeToolOutput(toolRecord) {
    if (!toolRecord || typeof toolRecord !== 'object') return toolRecord;

    const hasHeaders = Boolean(
      toolRecord.headers_enc ||
      (toolRecord.headers &&
        typeof toolRecord.headers === 'object' &&
        Object.keys(toolRecord.headers).length > 0) ||
      (typeof toolRecord.headers === 'string' && toolRecord.headers.trim().length > 0)
    );

    const sanitized = { ...toolRecord, has_headers: hasHeaders };
    delete sanitized.headers_enc;
    delete sanitized.headers;
    return sanitized;
  }
}

const encryptedToolHeadersDecorator = new EncryptedToolHeadersDecorator();

module.exports = {
  EncryptedToolHeadersDecorator,
  encryptedToolHeadersDecorator,
};
