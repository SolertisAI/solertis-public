"use strict";

/**
 * @file controls/control_GestionarPerfilYPrivacidadGDPR.js
 * @description Controlador BCE de Fabricación Pura (CU21 — `Refactor CU21.md` §3–§6).
 *
 * Actúa como **Facade** único para perfil, avatar, preferencias de autoreporte y derechos GDPR:
 *   - `obtenerPerfilPropio(userId)` / `obtenerPerfilPublico(username)`
 *   - `actualizarPerfilSeguro(userId, updates, ipAddress)` — excluye `email` y `preferred_role`
 *   - `subirAvatarValidado(userId, fileBuffer, mimeType, ipAddress)` — Chain of Responsibility + rollback compensatorio
 *   - `eliminarAvatar(userId, ipAddress)`
 *   - `aceptarConsentimientoPrivacidad(userId, ipAddress)`
 *   - `exportarDatosUsuario(userId, ipAddress)` — `AuditedPrivacyOperationDecorator(ExportUserDataOperation)`
 *   - `ejecutarDerechoAlOlvido(userId, ipAddress, options)` — `AuditedPrivacyOperationDecorator(DeleteAccountGdprCommand)`
 *   - `ejecutarOperacionGdpr(userId, actionType, ipAddress, options)`
 *   - `obtenerOptInAutoreporte(userId)` / `actualizarOptInAutoreporte(userId, enabled, ipAddress)`
 */

const defaultUserRepository = require("../repositories/UserRepository");
const defaultApiKeyRepository = require("../repositories/ApiKeyRepository");
const defaultAvatarService = require("../services/user/AvatarService");
const defaultBadgeService = require("../services/BadgeService");
const defaultAuditLogService = require("../services/AuditLogService");
const {
  ExportUserDataOperation,
  DeleteAccountGdprCommand,
} = require("../services/user/DeleteAccountGdprCommand");
const {
  AuditedPrivacyOperationDecorator,
} = require("../services/user/AuditedPrivacyOperationDecorator");
const { User } = require("../domain/DomainEntities");
const logger = require("../lib/logger");

// Whitelist estricta de perfil editable por self-service.
// Seguridad CU21 / T9:
//   - "email" NUNCA es editable aquí (solo vía flujo verificado de Supabase Auth).
//   - "preferred_role" NO es editable por self-service (la navegabilidad vive en workspaceMode/localStorage).
//   - "avatar_url" NO es editable por self-service (solo vía POST/DELETE /api/auth/me/avatar tras
//     la cadena FileSizeGuard → MagicBytesGuard → ImageSanitizer).
const ALLOWED_PROFILE_FIELDS = Object.freeze([
  "username",
  "headline",
  "bio",
  "location",
  "website",
  "avatar_style",
  "avatar_seed",
  "pronouns",
  "skills",
]);

const MAX_WEBSITE_URL_LENGTH = 2048;

/**
 * Valida y normaliza una URL de sitio web proporcionada por el usuario.
 * - `null` o cadena en blanco se normaliza a `null` para permitir limpiar el campo.
 * - Solo admite esquemas `http:` y `https:` sin credenciales embebidas (`user:pass@`)
 *   y con longitud máxima de 2048 caracteres.
 * - Retorna el valor recortado (`trimmed`) para preservar la representación legible del usuario.
 * @param {unknown} value
 * @returns {string|null}
 */
function validateSafeWebsiteUrl(value) {
  const buildError = () => {
    const err = new Error("El campo website debe ser una URL válida con esquema http:// o https://");
    err.statusCode = 400;
    err.code = "INVALID_WEBSITE_URL";
    return err;
  };

  if (value === null) {
    return null;
  }
  if (typeof value !== "string") {
    throw buildError();
  }

  const trimmed = value.trim();
  if (trimmed === "") {
    return null;
  }
  if (trimmed.length > MAX_WEBSITE_URL_LENGTH) {
    throw buildError();
  }

  let parsed;
  try {
    parsed = new URL(trimmed);
  } catch (_err) {
    throw buildError();
  }

  if (
    (parsed.protocol !== "http:" && parsed.protocol !== "https:") ||
    parsed.username ||
    parsed.password
  ) {
    throw buildError();
  }

  return trimmed;
}

class ControlGestionarPerfilYPrivacidadGDPR {
  /**
   * @param {object} [deps]
   * @param {object} [deps.userRepository]
   * @param {object} [deps.apiKeyRepository]
   * @param {object} [deps.avatarService]
   * @param {object} [deps.badgeService]
   * @param {object} [deps.auditLogService]
   * @param {object} [deps.supabase]
   */
  constructor(deps = {}) {
    this.userRepository = deps.userRepository || defaultUserRepository;
    this.apiKeyRepository = deps.apiKeyRepository || defaultApiKeyRepository;
    this.avatarService = deps.avatarService || defaultAvatarService;
    this.badgeService = deps.badgeService || defaultBadgeService;
    this.auditLogService = deps.auditLogService || defaultAuditLogService;
    this.supabase = deps.supabase || null;
  }

  /**
   * Sincroniza/crea el perfil inicial del usuario autenticado en `public.users`
   * tras registrarse en Supabase Auth (T8 — sin mass-assignment ni eco PII).
   * @param {string} userId
   * @param {{ email?: string, username?: string }} payload
   * @param {string|null} [ipAddress=null]
   * @returns {Promise<{ statusCode: number, body: object }>}
   */
  async sincronizarPerfilInicial(userId, { email, username } = {}, ipAddress = null) {
    if (!email || !username) {
      const error = new Error("Datos de perfil incompletos");
      error.statusCode = 400;
      throw error;
    }

    const { alreadyExisted, user } = await User.registerInitialProfile(
      { id: userId, email, username },
      this.supabase ? { supabase: this.supabase } : {}
    );

    if (alreadyExisted) {
      return {
        statusCode: 200,
        body: {
          message: "El usuario ya estaba registrado",
          data: { id: userId },
        },
      };
    }

    const data = user ? user.toJSON() : null;
    if (data) {
      await this.auditLogService.log({
        userId: data.id,
        action: "USER_REGISTER",
        ipAddress,
        metadata: { username, email },
      });
    }

    return {
      statusCode: 201,
      body: {
        message: "Perfil de usuario creado correctamente",
        data,
      },
    };
  }

  /**
   * Obtiene el perfil propio del usuario autenticado vía `UserRepository`
   * enriquecido con métricas de actividad y badges.
   * @param {string} userId
   * @returns {Promise<object>}
   */
  async obtenerPerfilPropio(userId) {
    const data = await this.userRepository.findById(userId);
    if (!data) {
      const err = new Error("Usuario no encontrado en la base de datos");
      err.statusCode = 404;
      throw err;
    }

    const [counts, badges] = await Promise.all([
      this.userRepository.getActivityCounts(userId),
      this.badgeService.getUserBadges(userId),
    ]);

    return {
      ...data,
      ...counts,
      badges: badges || [],
    };
  }

  /**
   * Obtiene el perfil público de un usuario por `username`.
   * @param {string} username
   * @returns {Promise<object>}
   */
  async obtenerPerfilPublico(username) {
    const data = await this.userRepository.findByUsername(username);
    if (!data) {
      const err = new Error("Usuario no encontrado");
      err.statusCode = 404;
      throw err;
    }

    const [counts, badges] = await Promise.all([
      this.userRepository.getActivityCounts(data.id),
      this.badgeService.getUserBadges(data.id),
    ]);

    return {
      ...data,
      ...counts,
      badges: badges || [],
    };
  }

  /**
   * Filtra los campos permitidos de actualización de perfil, descartando
   * explícitamente `email`, `preferred_role`, `credits`, `id`, etc.
   * @param {object} updates
   * @returns {object}
   */
  filtrarCamposPerfil(updates = {}) {
    if (!updates || typeof updates !== "object") {
      return {};
    }

    const filteredUpdates = {};
    for (const field of ALLOWED_PROFILE_FIELDS) {
      if (updates[field] !== undefined) {
        filteredUpdates[field] = updates[field];
      }
    }

    if (updates.socials && typeof updates.socials === "object") {
      if (updates.socials.github !== undefined) filteredUpdates.github = updates.socials.github;
      if (updates.socials.twitter !== undefined) filteredUpdates.twitter = updates.socials.twitter;
      if (updates.socials.linkedin !== undefined) filteredUpdates.linkedin = updates.socials.linkedin;
    }

    return filteredUpdates;
  }

  /**
   * Actualiza de forma segura el perfil del usuario vía `UserRepository` y registra traza de auditoría.
   * @param {string} userId
   * @param {object} updates
   * @param {string|null} [ipAddress=null]
   * @returns {Promise<object>}
   */
  async actualizarPerfilSeguro(userId, updates = {}, ipAddress = null) {
    const filteredUpdates = this.filtrarCamposPerfil(updates);

    if (Object.keys(filteredUpdates).length === 0) {
      const err = new Error("No hay campos válidos para actualizar");
      err.statusCode = 400;
      err.code = "NO_VALID_PROFILE_FIELDS";
      throw err;
    }

    if ("website" in filteredUpdates) {
      filteredUpdates.website = validateSafeWebsiteUrl(filteredUpdates.website);
    }

    const updated = await this.userRepository.updateProfileSafe(userId, filteredUpdates);

    let enriched = updated;
    if (updated) {
      const counts = await this.userRepository.getActivityCounts(userId);
      enriched = { ...updated, ...counts };
    }

    await this.auditLogService.logEvent(
      userId,
      "USER_PROFILE_UPDATED",
      userId,
      ipAddress,
      { changedFields: Object.keys(filteredUpdates) }
    );

    return enriched;
  }

  /**
   * Valida (Chain of Responsibility), sube el avatar y persiste `avatar_url`.
   * Incluye limpieza compensatoria en Storage si falla la actualización en BD.
   * @param {string} userId
   * @param {Buffer} fileBuffer
   * @param {string} mimeType
   * @param {string|null} [ipAddress=null]
   * @returns {Promise<{ avatarUrl: string, path: string }>}
   */
  async subirAvatarValidado(userId, fileBuffer, mimeType, ipAddress = null) {
    const uploadResult = await this.avatarService.procesarYSubirAvatar(userId, fileBuffer, mimeType);

    try {
      await this.userRepository.updateProfileSafe(userId, { avatar_url: uploadResult.url });
    } catch (dbErr) {
      // Limpieza compensatoria para evitar objetos huérfanos en Storage
      try {
        await this.avatarService.eliminarAvatarUsuario(userId);
      } catch (rollbackErr) {
        logger.warn(
          { userId, err: rollbackErr.message },
          "[control_GestionarPerfilYPrivacidadGDPR] Error en rollback de avatar tras fallo DB"
        );
      }
      throw dbErr;
    }

    await this.auditLogService.logEvent(
      userId,
      "USER_AVATAR_UPDATED",
      userId,
      ipAddress,
      { path: uploadResult.path, verifiedMime: uploadResult.verifiedMime }
    );

    return { avatarUrl: uploadResult.url, path: uploadResult.path };
  }

  /**
   * Elimina el avatar del usuario en Storage, nulifica `avatar_url` en BD y audita el cambio.
   * @param {string} userId
   * @param {string|null} [ipAddress=null]
   * @returns {Promise<{ deleted: boolean }>}
   */
  async eliminarAvatar(userId, ipAddress = null) {
    await this.avatarService.eliminarAvatarUsuario(userId);
    await this.userRepository.updateProfileSafe(userId, { avatar_url: null });

    await this.auditLogService.logEvent(
      userId,
      "USER_AVATAR_DELETED",
      userId,
      ipAddress,
      {}
    );

    return { deleted: true };
  }

  /**
   * Registra el consentimiento de privacidad del usuario y emite registro en `audit_logs`.
   * @param {string} userId
   * @param {string|null} [ipAddress=null]
   * @returns {Promise<boolean>}
   */
  async aceptarConsentimientoPrivacidad(userId, ipAddress = null) {
    const consentDate = new Date().toISOString();
    await this.userRepository.update(userId, {
      privacy_consent: true,
      privacy_consent_date: consentDate,
    });

    await this.auditLogService.logEvent(
      userId,
      "PRIVACY_CONSENT_ACCEPTED",
      userId,
      ipAddress,
      { consentDate }
    );

    return true;
  }

  /**
   * Ejecuta la exportación de datos personales (Derecho de Acceso GDPR) envuelta en `AuditedPrivacyOperationDecorator`.
   * @param {string} userId
   * @param {string|null} [ipAddress=null]
   * @returns {Promise<object>}
   */
  async exportarDatosUsuario(userId, ipAddress = null) {
    const operation = new ExportUserDataOperation({
      userRepository: this.userRepository,
      apiKeyRepository: this.apiKeyRepository,
      badgeService: this.badgeService,
      supabase: this.supabase,
    });
    const decorated = new AuditedPrivacyOperationDecorator(operation, {
      action: "USER_DATA_EXPORTED",
      auditLogService: this.auditLogService,
    });

    return decorated.execute(userId, { ipAddress });
  }

  /**
   * Ejecuta el Derecho al Olvido GDPR (`DeleteAccountGdprCommand`) envuelto en `AuditedPrivacyOperationDecorator`.
   * @param {string} userId
   * @param {string|null} [ipAddress=null]
   * @param {object} [options={}]
   * @returns {Promise<object>}
   */
  async ejecutarDerechoAlOlvido(userId, ipAddress = null, options = {}) {
    const command = new DeleteAccountGdprCommand({
      userRepository: this.userRepository,
      apiKeyRepository: this.apiKeyRepository,
      avatarService: this.avatarService,
      supabase: this.supabase,
    });
    const decorated = new AuditedPrivacyOperationDecorator(command, {
      action: "USER_DATA_ANONYMIZED",
      failureAction: "GDPR_ERASURE_BLOCKED_ESCROW",
      auditLogService: this.auditLogService,
    });

    return decorated.execute(userId, {
      ipAddress,
      idempotencyKey: options.idempotencyKey,
    });
  }

  /**
   * Despachador unificado de operaciones GDPR (`EXPORT` / `RIGHT_TO_ERASURE`).
   * @param {string} userId
   * @param {string} actionType
   * @param {string|null} [ipAddress=null]
   * @param {object} [options={}]
   */
  async ejecutarOperacionGdpr(userId, actionType, ipAddress = null, options = {}) {
    const normalized = String(actionType || "").toUpperCase();
    if (normalized === "EXPORT" || normalized === "RIGHT_OF_ACCESS") {
      return this.exportarDatosUsuario(userId, ipAddress);
    }
    if (normalized === "RIGHT_TO_ERASURE" || normalized === "DELETE_ACCOUNT" || normalized === "FORGET") {
      return this.ejecutarDerechoAlOlvido(userId, ipAddress, options);
    }
    const err = new Error(`Operación GDPR no soportada: ${actionType}`);
    err.statusCode = 400;
    err.code = "UNSUPPORTED_GDPR_ACTION";
    throw err;
  }

  /**
   * Obtiene el estado del opt-in de autoreporte (`contributor_mode`).
   * @param {string} userId
   * @returns {Promise<{ contributorMode: boolean }>}
   */
  async obtenerOptInAutoreporte(userId) {
    const user = await this.userRepository.findById(userId);
    return { contributorMode: Boolean(user?.contributor_mode) };
  }

  /**
   * Actualiza el opt-in de autoreporte (`contributor_mode`) y audita el cambio.
   * @param {string} userId
   * @param {boolean} enabled
   * @param {string|null} [ipAddress=null]
   * @returns {Promise<{ contributorMode: boolean }>}
   */
  async actualizarOptInAutoreporte(userId, enabled, ipAddress = null) {
    const normalizedEnabled = Boolean(enabled);
    await this.userRepository.update(userId, { contributor_mode: normalizedEnabled });

    await this.auditLogService.logEvent(
      userId,
      normalizedEnabled ? "REPORTING_OPT_IN_ENABLED" : "REPORTING_OPT_IN_DISABLED",
      userId,
      ipAddress,
      { contributorMode: normalizedEnabled }
    );

    return { contributorMode: normalizedEnabled };
  }
}

const control = new ControlGestionarPerfilYPrivacidadGDPR();
control.ControlGestionarPerfilYPrivacidadGDPR = ControlGestionarPerfilYPrivacidadGDPR;
control.ALLOWED_PROFILE_FIELDS = ALLOWED_PROFILE_FIELDS;

module.exports = control;
