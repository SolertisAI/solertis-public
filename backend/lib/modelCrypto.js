'use strict';

const { encrypt, decrypt } = require('./crypto');

/**
 * Encrypts the apiKey field of a model config object.
 * Stores encrypted version as api_key_enc and removes plaintext apiKey.
 * Returns null/undefined if model is null/undefined.
 */
const encryptModelApiKey = (model) => {
    if (!model || !model.apiKey) return model || null;
    return {
        ...model,
        api_key_enc: encrypt(model.apiKey),
        apiKey: undefined
    };
};

/**
 * Decrypts the api_key_enc field of a model config object.
 * Returns decrypted apiKey ready for use. Handles legacy plaintext apiKey as fallback.
 */
const decryptModelApiKey = (model) => {
    if (!model) return null;
    if (model.api_key_enc) {
        try {
            return { ...model, apiKey: decrypt(model.api_key_enc) };
        } catch (_) {
            return { ...model, apiKey: '' };
        }
    }
    // Legacy fallback: plaintext apiKey still present
    return model;
};

module.exports = { encryptModelApiKey, decryptModelApiKey };
