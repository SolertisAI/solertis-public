/**
 * Servicio: AuditLogService
 *
 * Registra acciones sensibles de usuarios tanto en salida estándar (JSON estructurado)
 * como en la tabla append-only `audit_logs` en Supabase.
 *
 * Contrato armonizado (Plan_Implementacion_Refactorizacion.md §1.2):
 *   - `logEvent(userId, action, resourceId, ipAddress, metadata = {}, options = {})`
 *   - `log(...)` alias retrocompatible (acepta tanto objeto `{ userId, action, ... }`
 *     como argumentos posicionales).
 *
 * Nunca silencia fallos de BD: registra alerta estructurada con `logger.error` y retorna
 * `{ ok: false, error }` (o relanza la excepción cuando `strict: true`).
 */

'use strict';

const supabase = require('../lib/supabase');
const logger = require('../lib/logger');

class AuditLogService {
    /**
     * Normaliza los parámetros tanto si llegan en formato objeto legacy como posicional.
     *
     * @param {string|object} userIdOrParams
     * @param {string} [action]
     * @param {string} [resourceId]
     * @param {string} [ipAddress]
     * @param {object} [metadata]
     * @param {object} [options]
     * @returns {{ userId: string|null, action: string, resourceId: string|null, ipAddress: string|null, metadata: object, strict: boolean }}
     */
    _normalizeParams(userIdOrParams, action, resourceId, ipAddress, metadata, options) {
        if (userIdOrParams && typeof userIdOrParams === 'object' && !Array.isArray(userIdOrParams)) {
            const {
                userId = null,
                action: objAction = 'UNKNOWN_ACTION',
                resourceId: objResourceId = null,
                ipAddress: objIpAddress = null,
                metadata: objMetadata = {},
                strict = false,
            } = userIdOrParams;

            return {
                userId: userId || null,
                action: objAction || 'UNKNOWN_ACTION',
                resourceId: objResourceId !== null && objResourceId !== undefined ? String(objResourceId) : null,
                ipAddress: objIpAddress || null,
                metadata: objMetadata && typeof objMetadata === 'object' ? objMetadata : {},
                strict: Boolean(strict),
            };
        }

        const opts = options && typeof options === 'object' ? options : {};
        return {
            userId: userIdOrParams || null,
            action: action || 'UNKNOWN_ACTION',
            resourceId: resourceId !== null && resourceId !== undefined ? String(resourceId) : null,
            ipAddress: ipAddress || null,
            metadata: metadata && typeof metadata === 'object' ? metadata : {},
            strict: Boolean(opts.strict),
        };
    }

    /**
     * Registra un evento de auditoría en consola estructurada y en la tabla `audit_logs`.
     *
     * @param {string|object} userId - UUID del usuario (o objeto `{ userId, action, resourceId, ipAddress, metadata, strict }`)
     * @param {string} [action] - Acción auditada (ej: 'CREATE_RAG', 'UPDATE_TREASURY', 'WALLET_DEPOSIT')
     * @param {string} [resourceId] - ID del recurso afectado
     * @param {string} [ipAddress] - IP de origen del cliente
     * @param {object} [metadata={}] - Contexto adicional sin secretos
     * @param {object} [options={}] - `{ strict?: boolean }` (si `true`, relanza en caso de fallo DB)
     * @returns {Promise<{ ok: boolean, entry?: object, error?: any }>}
     */
    async logEvent(userId, action, resourceId, ipAddress, metadata = {}, options = {}) {
        const normalized = this._normalizeParams(userId, action, resourceId, ipAddress, metadata, options);

        const logEntry = {
            user_id: normalized.userId,
            action: normalized.action,
            resource_id: normalized.resourceId,
            ip_address: normalized.ipAddress,
            metadata: normalized.metadata,
            created_at: new Date().toISOString(),
        };

        // 1. Log estructurado a stdout (útil para recolectores SIEM / Render logs)
        console.log(JSON.stringify({
            level: 'INFO',
            service: 'solertis-backend',
            type: 'AUDIT',
            timestamp: logEntry.created_at,
            ...logEntry,
        }));

        // 2. Persistencia en la tabla audit_logs de Supabase (sin silenciar errores)
        try {
            const result = await supabase
                .from('audit_logs')
                .insert(logEntry);

            const dbError = result && result.error ? result.error : null;

            if (dbError) {
                logger.error(
                    {
                        alert: 'AUDIT_LOG_PERSISTENCE_FAILURE',
                        action: logEntry.action,
                        userId: logEntry.user_id,
                        resourceId: logEntry.resource_id,
                        err: dbError.message || dbError,
                        code: dbError.code,
                    },
                    '[AuditLogService] Error persistiendo evento en audit_logs'
                );

                if (normalized.strict) {
                    const err = dbError instanceof Error
                        ? dbError
                        : new Error(dbError.message || 'Error persistiendo audit_logs');
                    err.code = dbError.code;
                    err._auditAlreadyLogged = true;
                    throw err;
                }

                return { ok: false, error: dbError, entry: logEntry };
            }

            return { ok: true, entry: logEntry };
        } catch (err) {
            // Evitar loguear dos veces si el error ya fue generado por el bloque `if (dbError)` en modo strict
            if (!(normalized.strict && err && err._auditAlreadyLogged)) {
                logger.error(
                    {
                        alert: 'AUDIT_LOG_PERSISTENCE_EXCEPTION',
                        action: logEntry.action,
                        userId: logEntry.user_id,
                        resourceId: logEntry.resource_id,
                        err: err.message || String(err),
                    },
                    '[AuditLogService] Excepción escribiendo evento en audit_logs'
                );
            }

            if (normalized.strict) {
                throw err;
            }

            return { ok: false, error: err, entry: logEntry };
        }
    }

    /**
     * Alias retrocompatible de `logEvent`.
     * Acepta tanto `log({ userId, action, resourceId, ipAddress, metadata })` como firma posicional.
     */
    async log(...args) {
        return this.logEvent(...args);
    }
}

const auditLogService = new AuditLogService();
auditLogService.AuditLogService = AuditLogService;

module.exports = auditLogService;
