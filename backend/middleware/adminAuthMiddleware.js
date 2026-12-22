'use strict';

/**
 * @file adminAuthMiddleware.js
 * @description Middleware administrativo que delega en `proxies/AdminAuthProxy.js`
 * con autenticación pura Supabase Bearer JWT + `admin_roles` RBAC + MFA AAL2.
 */

const { AdminAuthProxy, DEFAULT_ALLOWED_ADMIN_ROLES } = require('../proxies/AdminAuthProxy');

const defaultAdminMiddleware = AdminAuthProxy.requireAdminRole(DEFAULT_ALLOWED_ADMIN_ROLES);

async function adminAuthMiddleware(req, res, next) {
    return defaultAdminMiddleware(req, res, next);
}

adminAuthMiddleware.requireAdminRole = AdminAuthProxy.requireAdminRole.bind(AdminAuthProxy);
adminAuthMiddleware.AdminAuthProxy = AdminAuthProxy;

module.exports = adminAuthMiddleware;
