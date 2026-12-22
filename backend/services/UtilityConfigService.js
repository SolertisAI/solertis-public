'use strict';

/**
 * @file UtilityConfigService.js
 * @description Lee/escribe los toggles y parámetros del módulo dentro de
 * `rag_configs.advanced` con sanitización (reusa RagSanitizer).
 *
 * Módulo de Adquisición de Aprendizaje Continuo.
 * Contrato: docs/continuous-learning-acquisition-technical/03-backend.md §13.
 */

const RagConfigRepository = require('../repositories/RagConfigRepository');
const RagConfigService = require('./RagConfigService');
const ragNodeRepository = require('../repositories/RagNodeRepository');

/**
 * Parámetros por nodo (§13) con sus defaults. Config por nodo, nunca hardcodeado
 * en el resto del código: se lee vía getConfig().
 */
const DEFAULT_CONFIG = {
    utilityJudgeEnabled: true,
    autoCaptureEnabled: false,
    utilityPhase: 'e0',
    utilitySamplingRate: 0.20,
    utilityQuorumK: 3,
    utilityUndoWindowDays: 30,
    utilityDecayHalfLifeDays: 30,
    utilityNeutralUses: 3,
    utilityVoteHysteresisWindows: 2,
    pendingExpirationDays: 30,
    pendingMaxItems: 100,
    noveltySimilarityThreshold: 0.9,
    rewardPerConfirmedCents: 0,
    utilityAutoAction: false,
};

const PHASES = ['e0', 'e1', 'e2', 'e3'];

/**
 * Claves permitidas para actualización (whitelist estricta; evita inyección de
 * claves arbitrarias en advanced).
 */
const ALLOWED_KEYS = Object.keys(DEFAULT_CONFIG);

/**
 * Valida tipo/rango de una clave de configuración.
 * @throws {Error} con statusCode 400 si es inválida.
 */
function validateKey(key, value) {
    switch (key) {
        case 'utilityJudgeEnabled':
        case 'autoCaptureEnabled':
        case 'utilityAutoAction':
            if (typeof value !== 'boolean') throw badRequest(`${key} debe ser booleano.`);
            break;
        case 'utilityPhase':
            if (!PHASES.includes(value)) throw badRequest(`utilityPhase debe ser uno de ${PHASES.join(', ')}.`);
            break;
        case 'utilitySamplingRate':
        case 'noveltySimilarityThreshold':
            if (typeof value !== 'number' || value < 0 || value > 1) throw badRequest(`${key} debe ser un número entre 0 y 1.`);
            break;
        case 'utilityQuorumK':
        case 'utilityNeutralUses':
        case 'utilityVoteHysteresisWindows':
        case 'pendingExpirationDays':
        case 'pendingMaxItems':
        case 'utilityUndoWindowDays':
        case 'utilityDecayHalfLifeDays':
        case 'rewardPerConfirmedCents':
            if (typeof value !== 'number' || !Number.isInteger(value) || value < 0) {
                throw badRequest(`${key} debe ser un entero >= 0.`);
            }
            break;
        default:
            throw badRequest(`Clave de configuración no permitida: ${key}.`);
    }
}

function badRequest(message) {
    const err = new Error(message);
    err.statusCode = 400;
    return err;
}

class UtilityConfigService {
    /**
     * Lee la configuración del módulo de un RAG (ownership obligatorio).
     * @param {string} ragId
     * @param {string} userId
     * @returns {Promise<object>} config fusionada con defaults + fase (sanitizada)
     */
    static async getConfig(ragId, userId) {
        await ragNodeRepository.verifyOwnership(ragId, userId);
        const advanced = await RagConfigRepository.findAdvanced(ragId);
        const merged = this.mergeDefaults(advanced || {});
        return this.sanitizeConfig(merged);
    }

    /**
     * Actualiza (merge atómico) la configuración del módulo de un RAG.
     * @param {string} ragId
     * @param {string} userId
     * @param {object} updates
     * @returns {Promise<object>} config resultante (sanitizada)
     */
    static async updateConfig(ragId, userId, updates) {
        await ragNodeRepository.verifyOwnership(ragId, userId);

        const clean = {};
        for (const key of Object.keys(updates || {})) {
            if (!ALLOWED_KEYS.includes(key)) {
                throw badRequest(`Clave de configuración no permitida: ${key}.`);
            }
            validateKey(key, updates[key]);
            clean[key] = updates[key];
        }

        await RagConfigService.updateAdvancedConfig(ragId, userId, clean);

        const advanced = await RagConfigRepository.findAdvanced(ragId);
        const merged = this.mergeDefaults(advanced || {});
        return this.sanitizeConfig(merged);
    }

    /**
     * Fusiona advanced con los defaults (los defaults viven aquí, no en la DB).
     * @param {object} advanced
     * @returns {object}
     */
    static mergeDefaults(advanced) {
        const merged = { ...DEFAULT_CONFIG };
        for (const key of ALLOWED_KEYS) {
            if (advanced[key] !== undefined) merged[key] = advanced[key];
        }
        return merged;
    }

    /**
     * Devuelve SOLO las claves permitidas (nunca credenciales ni apiKeys).
     * @param {object} config
     * @returns {object}
     */
    static sanitizeConfig(config) {
        const out = {};
        for (const key of ALLOWED_KEYS) {
            out[key] = config[key];
        }
        return out;
    }
}

module.exports = UtilityConfigService;
module.exports.DEFAULT_CONFIG = DEFAULT_CONFIG;
module.exports.ALLOWED_KEYS = ALLOWED_KEYS;
