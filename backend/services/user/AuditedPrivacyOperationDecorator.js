"use strict";

/**
 * @file services/user/AuditedPrivacyOperationDecorator.js
 * @description Patrón GoF **Decorator** (`AuditedPrivacyOperationDecorator`) para operaciones GDPR
 * y de privacidad (CU21 — `Refactor CU21.md` §3–§5).
 *
 * Envuelve cualquier `IGdprOperation` (como `ExportUserDataOperation` o `DeleteAccountGdprCommand`)
 * garantizando el registro inmutable en `audit_logs` vía `AuditLogService.logEvent(...)`
 * tanto en ejecuciones exitosas como en rechazos relevantes (ej. `409 ACTIVE_ESCROW_HOLDS`).
 */

const { IGdprOperation } = require("./DeleteAccountGdprCommand");
const defaultAuditLogService = require("../AuditLogService");

class AuditedPrivacyOperationDecorator extends IGdprOperation {
  /**
   * @param {IGdprOperation} wrappedOperation
   * @param {object} [options]
   * @param {string} [options.action='GDPR_OPERATION']
   * @param {string|null} [options.failureAction=null]
   * @param {object} [options.auditLogService]
   */
  constructor(wrappedOperation, options = {}) {
    super();
    if (!wrappedOperation || typeof wrappedOperation.execute !== "function") {
      throw new Error("AuditedPrivacyOperationDecorator requiere una operación con método execute().");
    }
    this.wrappedOperation = wrappedOperation;
    this.action = options.action || "GDPR_OPERATION";
    this.failureAction = options.failureAction || null;
    this.auditLogService = options.auditLogService || defaultAuditLogService;
  }

  /**
   * Extrae metadatos seguros (sin PII) del resultado de la operación para `audit_logs`.
   * @param {object} result
   * @returns {object}
   */
  _buildSafeMetadata(result) {
    if (!result || typeof result !== "object") return {};
    const meta = {};

    if (result.anonymized !== undefined) meta.anonymized = result.anonymized;
    if (result.anonymizedAt) meta.anonymizedAt = result.anonymizedAt;
    if (result.revokedApiKeysCount !== undefined) {
      meta.revokedApiKeysCount = result.revokedApiKeysCount;
    }
    if (result.closureTransactionRecorded !== undefined) {
      meta.closureTransactionRecorded = result.closureTransactionRecorded;
    }
    if (result.storageCleared !== undefined) meta.storageCleared = result.storageCleared;
    if (result.authDeleted !== undefined) meta.authDeleted = result.authDeleted;
    if (result.exported_at) meta.exportedAt = result.exported_at;

    return meta;
  }

  /**
   * Ejecuta la operación envuelta y registra la traza en `audit_logs`.
   * @param {string} userId
   * @param {object} [ctx={}]
   * @returns {Promise<object>}
   */
  async execute(userId, ctx = {}) {
    const ipAddress = ctx.ipAddress || null;
    const action = ctx.action || this.action;

    try {
      const result = await this.wrappedOperation.execute(userId, ctx);

      await this.auditLogService.logEvent(
        userId,
        action,
        userId,
        ipAddress,
        this._buildSafeMetadata(result)
      );

      return result;
    } catch (error) {
      const failureAction =
        ctx.failureAction ||
        this.failureAction ||
        (error?.code === "ACTIVE_ESCROW_HOLDS" ? "GDPR_ERASURE_BLOCKED_ESCROW" : null);

      if (failureAction) {
        await this.auditLogService.logEvent(userId, failureAction, userId, ipAddress, {
          code: error.code || "GDPR_OPERATION_FAILED",
          statusCode: error.statusCode || 500,
          activeEscrowCount: error.activeEscrowCount,
        });
      }

      throw error;
    }
  }
}

module.exports = {
  AuditedPrivacyOperationDecorator,
};
