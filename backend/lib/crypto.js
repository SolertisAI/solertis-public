/**
 * @file crypto.js
 * @description Unified CryptoService: AES-256-GCM symmetric encryption with key versioning
 * (`encryption_key_version`), Envelope Encryption keyring backed by Supabase Vault KMS
 * (`KeyVaultService`), SHA-256 hashing, CSPRNG token generation, and safe re-encryption.
 *
 * Key resolution priority per version:
 *   1. In-memory Vault KMS keyring (`_vaultKeyring`, loaded from `vault.decrypted_secrets`)
 *   2. Explicit versioned env var (`ENCRYPTION_KEY_V1`, `ENCRYPTION_KEY_V2`, ...)
 *   3. Test deterministic keys (`NODE_ENV === 'test'`)
 *   4. Primary `ENCRYPTION_KEY` env var fallback
 *
 * Ciphertext format:
 *   - Versioned (current): "<keyVersion>:<ivHex>:<authTagHex>:<ciphertextHex>" (e.g. "v1:...")
 *   - Legacy (backward-compatible read): "<ivHex>:<authTagHex>:<ciphertextHex>"
 */

'use strict';

const crypto = require('crypto');

const ALGORITHM = 'aes-256-gcm';
const IV_LENGTH = 16;       // 128 bits
const AUTH_TAG_LENGTH = 16; // 128 bits
const DEFAULT_KEY_VERSION = 'v1';
const TEST_BASE_KEY = '0123456789abcdef0123456789abcdef';

/**
 * Keyring desencapsulado desde Supabase Vault KMS (`KeyVaultService`):
 * version ("v1", "v2", ...) -> Buffer (32 bytes)
 * @type {Map<string, Buffer>}
 */
const _vaultKeyring = new Map();

/** @type {string|null} */
let _vaultActiveVersion = null;

/**
 * Carga en memoria las DEKs desencapsuladas desde Supabase Vault KMS.
 *
 * @param {Array<{ key_version: string, hex_key: string, status?: string }>} entries
 * @returns {{ loadedCount: number, activeVersion: string|null }}
 */
const setVaultKeyring = (entries = []) => {
    _vaultKeyring.clear();
    _vaultActiveVersion = null;

    if (!Array.isArray(entries)) {
        return { loadedCount: 0, activeVersion: null };
    }

    for (const entry of entries) {
        const ver = String(entry?.key_version || '').trim().toLowerCase();
        const hex = String(entry?.hex_key || '').trim();
        if (!/^v[0-9]+$/.test(ver) || hex.length < 64) continue;

        const buf = Buffer.from(hex.slice(0, 64), 'hex');
        if (buf.length !== 32) continue;

        _vaultKeyring.set(ver, buf);
        if (entry.status === 'active') {
            _vaultActiveVersion = ver;
        }
    }

    return {
        loadedCount: _vaultKeyring.size,
        activeVersion: _vaultActiveVersion,
    };
};

/**
 * Limpia el keyring en memoria (útil para tests unitarios).
 */
const clearVaultKeyring = () => {
    _vaultKeyring.clear();
    _vaultActiveVersion = null;
};

/**
 * Retorna metadatos seguros del keyring activo (sin exponer material criptográfico).
 */
const getVaultKeyringSnapshot = () => ({
    versions: Array.from(_vaultKeyring.keys()),
    activeVersion: _vaultActiveVersion,
});

/**
 * Returns the active encryption key version (defaults to Vault active version or 'v1').
 * @returns {string}
 */
const getCurrentKeyVersion = () => {
    const raw = process.env.ENCRYPTION_KEY_VERSION;
    if (raw && typeof raw === 'string' && raw.trim().length > 0) {
        return raw.trim();
    }
    if (_vaultActiveVersion) {
        return _vaultActiveVersion;
    }
    return DEFAULT_KEY_VERSION;
};

/**
 * Derives the 32-byte AES key for a given keyVersion.
 * Supports Supabase Vault KMS keyring, ENCRYPTION_KEY_<VERSION>, and fallback to ENCRYPTION_KEY.
 *
 * @param {string} [keyVersion]
 * @returns {Buffer}
 */
const getKey = (keyVersion = getCurrentKeyVersion()) => {
    const version = (keyVersion || DEFAULT_KEY_VERSION).trim();
    const normalizedVersion = version.toLowerCase();

    if (_vaultKeyring.has(normalizedVersion)) {
        return _vaultKeyring.get(normalizedVersion);
    }

    const envVarName = `ENCRYPTION_KEY_${version.toUpperCase().replace(/[^A-Z0-9]/g, '_')}`;
    const versionedHex = process.env[envVarName];

    if (versionedHex && versionedHex.length >= 64) {
        return Buffer.from(versionedHex.slice(0, 64), 'hex');
    }

    if (process.env.NODE_ENV === 'test') {
        // Keep exact legacy test key for 'v1' so existing tests remain 100% reproducible
        if (version === DEFAULT_KEY_VERSION) {
            return Buffer.from(TEST_BASE_KEY, 'utf8');
        }
        // Deterministic 32-byte key per version in test mode to allow key-rotation unit tests
        return crypto.createHash('sha256').update(`${TEST_BASE_KEY}:${version}`, 'utf8').digest();
    }

    // Fallback to primary ENCRYPTION_KEY for default/active version
    const keyHex = process.env.ENCRYPTION_KEY;
    if (version === DEFAULT_KEY_VERSION || version === getCurrentKeyVersion()) {
        if (keyHex && keyHex.length >= 64) {
            return Buffer.from(keyHex.slice(0, 64), 'hex');
        }
    }

    throw new Error(
        `Missing 64-char hex encryption key for version '${version}'. ` +
        `Configure in Supabase Vault KMS, set ${envVarName}, or set ENCRYPTION_KEY (openssl rand -hex 32).`
    );
};

/**
 * Inspects a ciphertext string and returns its parsed key version ('legacy' if unversioned 3-part,
 * 'v1'/'v2'/... if versioned 4-part, or null if not a valid ciphertext structure).
 *
 * @param {string} encrypted
 * @returns {string|null}
 */
const extractKeyVersion = (encrypted) => {
    if (!encrypted || typeof encrypted !== 'string') return null;
    const parts = encrypted.split(':');
    if (parts.length === 4 && /^v[0-9]+$/i.test(parts[0])) {
        return parts[0].toLowerCase();
    }
    if (parts.length === 3 && /^[0-9a-f]+$/i.test(parts[0]) && parts[0].length === IV_LENGTH * 2) {
        return 'legacy';
    }
    return null;
};

/**
 * Returns true if the ciphertext is valid and not yet encrypted under `targetVersion`.
 *
 * @param {string} encrypted
 * @param {string} [targetVersion]
 * @returns {boolean}
 */
const needsReEncryption = (encrypted, targetVersion = getCurrentKeyVersion()) => {
    const current = extractKeyVersion(encrypted);
    if (!current) return false;
    return current !== String(targetVersion || DEFAULT_KEY_VERSION).trim().toLowerCase();
};

/**
 * Encrypts a plaintext string using AES-256-GCM with key versioning.
 *
 * @param {string} plaintext
 * @param {string} [keyVersion] - Optional key version (defaults to getCurrentKeyVersion())
 * @returns {string} "<keyVersion>:<ivHex>:<authTagHex>:<ciphertextHex>"
 */
const encrypt = (plaintext, keyVersion = getCurrentKeyVersion()) => {
    if (plaintext === null || plaintext === undefined) {
        throw new Error('Cannot encrypt empty or null value');
    }

    const version = (keyVersion || getCurrentKeyVersion()).trim();
    const key = getKey(version);
    const iv = crypto.randomBytes(IV_LENGTH);
    const cipher = crypto.createCipheriv(ALGORITHM, key, iv, { authTagLength: AUTH_TAG_LENGTH });

    let encrypted = cipher.update(String(plaintext), 'utf8', 'hex');
    encrypted += cipher.final('hex');
    const authTag = cipher.getAuthTag();

    return `${version}:${iv.toString('hex')}:${authTag.toString('hex')}:${encrypted}`;
};

/**
 * Decrypts an encrypted string produced by encrypt().
 * Supports both versioned ("v1:iv:authTag:ciphertext") and legacy ("iv:authTag:ciphertext") formats.
 *
 * @param {string} encrypted
 * @returns {string} original plaintext
 * @throws {Error} if decryption fails (wrong key, tampered data, invalid format)
 */
const decrypt = (encrypted) => {
    if (!encrypted || typeof encrypted !== 'string') {
        throw new Error('Cannot decrypt empty or null value');
    }

    const parts = encrypted.split(':');
    let version = DEFAULT_KEY_VERSION;
    let ivHex;
    let authTagHex;
    let ciphertext;

    if (parts.length === 4) {
        [version, ivHex, authTagHex, ciphertext] = parts;
    } else if (parts.length === 3) {
        // Backward compatibility with legacy unversioned payloads ("iv:authTag:ciphertext")
        [ivHex, authTagHex, ciphertext] = parts;
    } else {
        throw new Error('Invalid encrypted format: expected version:iv:authTag:ciphertext or iv:authTag:ciphertext');
    }

    const key = getKey(version);
    const iv = Buffer.from(ivHex, 'hex');
    const authTag = Buffer.from(authTagHex, 'hex');

    const decipher = crypto.createDecipheriv(ALGORITHM, key, iv, { authTagLength: AUTH_TAG_LENGTH });
    decipher.setAuthTag(authTag);

    let decrypted = decipher.update(ciphertext, 'hex', 'utf8');
    decrypted += decipher.final('utf8');
    return decrypted;
};

/**
 * Safely decrypts a ciphertext (legacy or older keyVersion) and re-encrypts it with a fresh IV
 * under `targetVersion`, verifying round-trip integrity before returning.
 *
 * @param {string} encrypted
 * @param {string} [targetVersion]
 * @returns {string}
 */
const reEncrypt = (encrypted, targetVersion = getCurrentKeyVersion()) => {
    const plain = decrypt(encrypted);
    const rotated = encrypt(plain, targetVersion);
    const verified = decrypt(rotated);
    if (verified !== plain) {
        throw new Error('Round-trip verification failed during reEncrypt');
    }
    return rotated;
};

/**
 * Computes a lowercase hex SHA-256 digest of the input value.
 *
 * @param {string|Buffer} value
 * @returns {string} 64-character hex digest
 */
const hashSha256 = (value) => {
    if (value === null || value === undefined) {
        throw new Error('Cannot hash null or undefined value');
    }
    const input = Buffer.isBuffer(value) ? value : String(value);
    return crypto.createHash('sha256').update(input).digest('hex');
};

/**
 * Generates a cryptographically secure random hex token.
 *
 * @param {number} [bytes=32] - Number of random bytes (default: 32 bytes = 64 hex chars)
 * @returns {string} hex token
 */
const generateSecureToken = (bytes = 32) => {
    const size = Number(bytes);
    if (!Number.isInteger(size || 0) || size <= 0) {
        throw new Error('bytes must be a positive integer');
    }
    return crypto.randomBytes(size).toString('hex');
};

class CryptoService {
    static encrypt(plainText, keyVersion) {
        return encrypt(plainText, keyVersion);
    }

    static decrypt(cipherText) {
        return decrypt(cipherText);
    }

    static reEncrypt(cipherText, targetVersion) {
        return reEncrypt(cipherText, targetVersion);
    }

    static extractKeyVersion(cipherText) {
        return extractKeyVersion(cipherText);
    }

    static needsReEncryption(cipherText, targetVersion) {
        return needsReEncryption(cipherText, targetVersion);
    }

    static setVaultKeyring(entries) {
        return setVaultKeyring(entries);
    }

    static clearVaultKeyring() {
        return clearVaultKeyring();
    }

    static getVaultKeyringSnapshot() {
        return getVaultKeyringSnapshot();
    }

    static hashSha256(value) {
        return hashSha256(value);
    }

    static generateSecureToken(bytes = 32) {
        return generateSecureToken(bytes);
    }

    static getCurrentKeyVersion() {
        return getCurrentKeyVersion();
    }
}

module.exports = {
    encrypt,
    decrypt,
    reEncrypt,
    extractKeyVersion,
    needsReEncryption,
    setVaultKeyring,
    clearVaultKeyring,
    getVaultKeyringSnapshot,
    hashSha256,
    generateSecureToken,
    getCurrentKeyVersion,
    CryptoService,
};
