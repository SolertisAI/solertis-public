'use strict';

/**
 * @file AdminAuthProxy.js
 * @description Protection Proxy (GoF) para rutas y operaciones administrativas (CU17/CU18/CU19).
 *
 * Autenticación administrativa pura JWT + RBAC + MFA (Fase 7 — DT8 cerrada):
 *   1. Valida Bearer JWT vía `supabase.auth.getUser(token)`.
 *   2. Consulta `admin_roles` (`user_id = user.id AND is_active = true`).
 *   3. Verifica RBAC (`row.role` dentro de `allowedRoles`: `SUPER_ADMIN`, `FINANCE`, `AUDITOR`).
 *   4. Si `mfa_required === true`, exige evidencia AAL2 en el JWT (`aal === 'aal2'` o
 *      `amr` incluye `'mfa'`/`'totp'`), respondiendo `403` con `code: 'MFA_REQUIRED'`.
 */

const supabase = require('../lib/supabase');
const logger = require('../lib/logger');
const { extractJwtToken } = require('../lib/authHelpers');

const DEFAULT_ALLOWED_ADMIN_ROLES = Object.freeze(['SUPER_ADMIN', 'FINANCE', 'AUDITOR']);

/**
 * Decodifica el payload de un JWT (Base64URL) sin verificar firma (la firma ya fue
 * verificada criptográficamente por `supabase.auth.getUser(token)`).
 * @param {string} token
 * @returns {object|null}
 */
function decodeJwtPayload(token) {
    if (!token || typeof token !== 'string') return null;
    const parts = token.split('.');
    if (parts.length !== 3) return null;
    try {
        const json = Buffer.from(parts[1], 'base64url').toString('utf8');
        return JSON.parse(json);
    } catch (_) {
        return null;
    }
}

/**
 * Determina si el JWT verificado y/o el objeto `user` acreditan autenticación multifactor (AAL2).
 * @param {string} token
 * @param {object} user
 * @returns {boolean}
 */
function hasAal2MfaClaim(token, user) {
    const payload = decodeJwtPayload(token);

    if (payload) {
        if (payload.aal === 'aal2') return true;
        if (Array.isArray(payload.amr)) {
            const hasMfaMethod = payload.amr.some((entry) => {
                const method = typeof entry === 'string' ? entry : entry && entry.method;
                return method === 'mfa' || method === 'totp';
            });
            if (hasMfaMethod) return true;
        }
    }

    if (user && (user.aal === 'aal2' || user.app_metadata?.aal === 'aal2')) {
        return true;
    }

    return false;
}

class AdminAuthProxy {
    /**
     * Verifica JWT + RBAC (`admin_roles`) + MFA (AAL2) para una solicitud/contexto de autenticación.
     * Útil tanto para el middleware Express como para invocaciones programáticas del Proxy GoF.
     *
     * @param {object} authCtx - `{ headers, user }` (puede ser `req` directamente)
     * @param {string[]} [allowedRoles]
     * @param {object} [options]
     * @param {boolean} [options.enforceMfa=true]
     * @returns {Promise<{ ok: boolean, status?: number, body?: object, adminUser?: object, authMethod?: string }>}
     */
    static async verifyRbacAndMfa(authCtx = {}, allowedRoles = DEFAULT_ALLOWED_ADMIN_ROLES, options = {}) {
        const enforceMfa = options.enforceMfa !== undefined ? options.enforceMfa : true;
        const token = extractJwtToken(authCtx);

        if (!token) {
            return {
                ok: false,
                status: 401,
                body: {
                    error: 'No autorizado. Se requiere autenticación admin con Bearer JWT.',
                    code: 'ADMIN_AUTH_REQUIRED',
                },
            };
        }

        try {
            const { data, error } = await supabase.auth.getUser(token);
            if (error || !data || !data.user) {
                return {
                    ok: false,
                    status: 401,
                    body: {
                        error: 'No autorizado. Token Bearer inválido o expirado.',
                        code: 'INVALID_ADMIN_TOKEN',
                    },
                };
            }

            const roleQuery = supabase
                .from('admin_roles')
                .select('role, mfa_required')
                .eq('user_id', data.user.id)
                .eq('is_active', true);

            const { data: row, error: roleError } = typeof roleQuery.maybeSingle === 'function'
                ? await roleQuery.maybeSingle()
                : await roleQuery.single();

            if (roleError || !row || !row.role) {
                return {
                    ok: false,
                    status: 403,
                    body: {
                        error: 'Acceso denegado. El usuario no posee un rol administrativo activo.',
                        code: 'ADMIN_ROLE_REQUIRED',
                    },
                };
            }

            // Verificar RBAC por rol permitido
            if (!allowedRoles.includes(row.role)) {
                return {
                    ok: false,
                    status: 403,
                    body: {
                        error: 'Permisos insuficientes para esta operación administrativa.',
                        code: 'INSUFFICIENT_ADMIN_ROLE',
                        requiredRoles: allowedRoles,
                        currentRole: row.role,
                    },
                };
            }

            // Verificar MFA (AAL2) si está requerido en admin_roles
            const mfaVerified = hasAal2MfaClaim(token, data.user);
            if (enforceMfa && row.mfa_required && !mfaVerified) {
                return {
                    ok: false,
                    status: 403,
                    body: {
                        error: 'Se requiere autenticación multifactor (MFA / AAL2) para acceder a este recurso.',
                        code: 'MFA_REQUIRED',
                    },
                };
            }

            return {
                ok: true,
                adminUser: {
                    id: data.user.id,
                    email: data.user.email,
                    role: row.role,
                    mfa_required: Boolean(row.mfa_required),
                    mfa_verified: mfaVerified,
                },
                authMethod: 'jwt_rbac',
            };
        } catch (err) {
            logger.warn(
                { err: err.message },
                '[AdminAuthProxy] Error validando Bearer JWT / admin_roles'
            );
            return {
                ok: false,
                status: 401,
                body: {
                    error: 'Fallo de autenticación de administración.',
                    code: 'ADMIN_AUTH_ERROR',
                },
            };
        }
    }

    /**
     * Factory de middleware Express que protege una ruta administrativa con RBAC + MFA.
     *
     * @param {string[]} [allowedRoles=['SUPER_ADMIN', 'FINANCE', 'AUDITOR']]
     * @param {object} [options]
     * @returns {import('express').RequestHandler}
     */
    static requireAdminRole(allowedRoles = DEFAULT_ALLOWED_ADMIN_ROLES, options = {}) {
        const roles = Array.isArray(allowedRoles) && allowedRoles.length > 0
            ? allowedRoles
            : DEFAULT_ALLOWED_ADMIN_ROLES;

        return async (req, res, next) => {
            const result = await AdminAuthProxy.verifyRbacAndMfa(req, roles, options);
            if (!result.ok) {
                return res.status(result.status).json(result.body);
            }

            req.adminUser = result.adminUser;
            req.adminAuthMethod = result.authMethod;
            return next();
        };
    }
}

module.exports = {
    AdminAuthProxy,
    requireAdminRole: (allowedRoles, options) => AdminAuthProxy.requireAdminRole(allowedRoles, options),
    verifyRbacAndMfa: (authCtx, allowedRoles, options) =>
        AdminAuthProxy.verifyRbacAndMfa(authCtx, allowedRoles, options),
    DEFAULT_ALLOWED_ADMIN_ROLES,
};
