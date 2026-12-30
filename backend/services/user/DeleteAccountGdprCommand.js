"use strict";

/**
 * @file services/user/DeleteAccountGdprCommand.js
 * @description Operaciones GDPR siguiendo los patrones GoF **Template Method** (`AbstractGdprOperation`)
 * y **Command** (`DeleteAccountGdprCommand`, `ExportUserDataOperation`) — CU21 (`Refactor CU21.md` §3–§6).
 */

const defaultSupabase = require("../../lib/supabase");
const defaultUserRepository = require("../../repositories/UserRepository");
const defaultApiKeyRepository = require("../../repositories/ApiKeyRepository");
const defaultAvatarService = require("./AvatarService");
const defaultBadgeService = require("../BadgeService");
const { invalidateJwtUser } = require("../../lib/authHelpers");
const logger = require("../../lib/logger");

/**
 * Contrato base `<<interface>> IGdprOperation`.
 */
class IGdprOperation {
  /**
   * @param {string} _userId
   * @param {object} [_ctx]
   * @returns {Promise<object>}
   */
  async execute(_userId, _ctx = {}) {
    throw new Error("IGdprOperation.execute() debe ser implementado por subclases.");
  }
}

/**
 * Template Method base (`AbstractGdprOperation`) para operaciones GDPR.
 * Define el esqueleto invariante:
 *   1. validarPrecondiciones(userId, ctx)
 *   2. doExecute(userId, ctx, preconditions)
 *   3. construirRecibo(userId, executionResult, ctx)
 */
class AbstractGdprOperation extends IGdprOperation {
  async execute(userId, ctx = {}) {
    if (!userId) {
      const err = new Error("userId es requerido para ejecutar una operación GDPR.");
      err.statusCode = 400;
      err.code = "INVALID_USER_ID";
      throw err;
    }

    const preconditions = await this.validarPrecondiciones(userId, ctx);
    const executionResult = await this.doExecute(userId, ctx, preconditions);
    return this.construirRecibo(userId, executionResult, ctx);
  }

  async validarPrecondiciones(_userId, _ctx) {
    return {};
  }

  async doExecute(_userId, _ctx, _preconditions) {
    throw new Error("AbstractGdprOperation.doExecute() debe ser implementado.");
  }

  construirRecibo(_userId, executionResult, _ctx) {
    return executionResult;
  }
}

/**
 * Operación GDPR — Derecho de Acceso (Exportación de Datos Personales).
 */
class ExportUserDataOperation extends AbstractGdprOperation {
  constructor(deps = {}) {
    super();
    this.userRepository = deps.userRepository || defaultUserRepository;
    this.apiKeyRepository = deps.apiKeyRepository || defaultApiKeyRepository;
    this.badgeService = deps.badgeService || defaultBadgeService;
    this.supabase = deps.supabase || this.userRepository.supabase || defaultSupabase;
  }

  async validarPrecondiciones(userId) {
    const profile = await this.userRepository.findById(userId);
    if (!profile) {
      const err = new Error("Usuario no encontrado");
      err.statusCode = 404;
      err.code = "USER_NOT_FOUND";
      throw err;
    }
    return { profile };
  }

  async doExecute(userId, _ctx, { profile }) {
    const [ragsResult, contribsResult, txsResult, badges, apiKeys, escrowResult] = await Promise.all([
      this.supabase.from("rag_nodes").select("*").eq("creator_id", userId),
      this.supabase.from("contributions").select("*").eq("user_id", userId),
      this.supabase
        .from("transactions")
        .select("id, type, amount, description, created_at")
        .eq("user_id", userId),
      this.badgeService.getUserBadges(userId),
      this.apiKeyRepository.findActiveByUserId(userId).catch(() => []),
      Promise.resolve(
        this.supabase
          .from("escrow_holds")
          .select("id, amount_cents, status, created_at, settled_at")
          .eq("user_id", userId)
      ).catch(() => ({ data: [] })),
    ]);

    return {
      profile,
      rags: ragsResult?.data || [],
      contributions: contribsResult?.data || [],
      transactions: txsResult?.data || [],
      badges: badges || [],
      api_keys: apiKeys || [],
      escrow_holds: escrowResult?.data || [],
    };
  }

  construirRecibo(_userId, result) {
    return {
      ...result,
      exported_at: new Date().toISOString(),
    };
  }
}

/**
 * Comando GDPR — Derecho al Olvido (`DeleteAccountGdprCommand`).
 *
 * Pasos ejecutados en orden estricto:
 *   1. Verifica ZERO `escrow_holds` activos (`status IN ('held', 'active')`) — si hay alguno,
 *      rechaza con `409 ACTIVE_ESCROW_HOLDS`.
 *   2. Si `user.credits > 0`, registra asiento de cierre append-only en `transactions`
 *      (`type = 'gdpr_account_closure'`, nunca `UPDATE`).
 *   3. Revoca todas las `consumer_api_keys` (`status = 'revoked'`, `revoked_at = now()`)
 *      e invalida sus hashes en `RedisCache`.
 *   4. Limpia `avatar_url` y elimina los objetos de avatar en Supabase Storage (best-effort).
 *   5. Anonimiza la fila en `users` (`username`, `email`, `bio`, `avatar_url = null`,
 *      `contributor_mode = false`, `skills = []`, `credits = 0`, `anonymized_at`).
 *   6. Elimina el usuario en Supabase Auth (`supabase.auth.admin.deleteUser(userId)`).
 */
class DeleteAccountGdprCommand extends AbstractGdprOperation {
  /**
   * @param {object} [deps]
   * @param {object} [deps.supabase]
   * @param {object} [deps.userRepository]
   * @param {object} [deps.apiKeyRepository]
   * @param {object} [deps.avatarService]
   */
  constructor(deps = {}) {
    super();
    this.userRepository = deps.userRepository || defaultUserRepository;
    this.apiKeyRepository = deps.apiKeyRepository || defaultApiKeyRepository;
    this.avatarService = deps.avatarService || defaultAvatarService;
    this.supabase = deps.supabase || this.userRepository.supabase || defaultSupabase;
  }

  /**
   * Consulta retenciones de escrow activas (`held` o `active`) para el usuario.
   * @param {string} userId
   * @returns {Promise<number>}
   */
  async _countActiveEscrowHolds(userId) {
    let query = this.supabase
      .from("escrow_holds")
      .select("id, status")
      .eq("user_id", userId);

    if (query && typeof query.in === "function") {
      query = query.in("status", ["held", "active"]);
    }

    const { data, error } = await query;

    if (error) {
      const msg = String(error.message || "");
      const isMissingTable = error.code === "42P01" || msg.includes("does not exist");
      if (!isMissingTable) {
        const err = new Error(`Error verificando retenciones de escrow activas: ${error.message}`);
        err.statusCode = 500;
        err.code = "ESCROW_CHECK_FAILED";
        throw err;
      }
      return 0;
    }

    const activeRows = (Array.isArray(data) ? data : []).filter(
      (row) => row && (row.status === "held" || row.status === "active")
    );
    return activeRows.length;
  }

  /**
   * Registra asiento contable de cierre en `transactions` (append-only, nunca UPDATE).
   * @param {string} userId
   * @param {number} credits
   * @param {string} idempotencyKey
   * @returns {Promise<{ recorded: boolean, amount: number, idempotencyKey: string }>}
   */
  async _recordClosureTransaction(userId, credits, idempotencyKey) {
    const amount = -Math.abs(Number(credits));
    const entry = {
      user_id: userId,
      amount,
      balance_after: 0,
      type: "gdpr_account_closure",
      description: "Cierre contable de saldo por Derecho al Olvido (GDPR)",
      idempotency_key: idempotencyKey,
    };

    const { error } = await this.supabase.from("transactions").insert(entry);

    if (error) {
      // Idempotencia: si ya fue asentado en un reintento previo, continuar sin duplicar
      if (error.code === "23505") {
        return { recorded: true, amount, idempotencyKey, deduplicated: true };
      }

      // Fallback si `balance_after` o `idempotency_key` aún no existen en esquema pre-migración
      const msg = String(error.message || "");
      const isMissingOptionalCol =
        (error.code === "42703" || error.code === "PGRST204") &&
        (msg.includes("balance_after") || msg.includes("idempotency_key"));

      if (isMissingOptionalCol) {
        const legacyEntry = {
          user_id: userId,
          amount,
          type: "gdpr_account_closure",
          description: "Cierre contable de saldo por Derecho al Olvido (GDPR)",
        };
        const { error: retryErr } = await this.supabase.from("transactions").insert(legacyEntry);
        if (retryErr) {
          throw new Error(`Error registrando cierre contable GDPR: ${retryErr.message}`);
        }
        return { recorded: true, amount, idempotencyKey };
      }

      throw new Error(`Error registrando cierre contable GDPR: ${error.message}`);
    }

    return { recorded: true, amount, idempotencyKey };
  }

  async validarPrecondiciones(userId) {
    const user = await this.userRepository.findById(userId);
    const activeEscrowCount = await this._countActiveEscrowHolds(userId);

    if (activeEscrowCount > 0) {
      const err = new Error(
        "No se puede eliminar la cuenta mientras existan retenciones de escrow activas."
      );
      err.statusCode = 409;
      err.code = "ACTIVE_ESCROW_HOLDS";
      err.activeEscrowCount = activeEscrowCount;
      throw err;
    }

    return {
      user: user || { id: userId, credits: 0 },
      activeEscrowCount: 0,
    };
  }

  async doExecute(userId, ctx, { user }) {
    const anonymizedAt = new Date().toISOString();
    const idempotencyKey = ctx.idempotencyKey || `gdpr_closure:${userId}`;

    // Paso 2: Si el usuario tiene saldo remanente, asentar cierre append-only en `transactions`
    let closureTransaction = { recorded: false, amount: 0 };
    const remainingCredits = Number(user?.credits) || 0;
    if (remainingCredits > 0) {
      closureTransaction = await this._recordClosureTransaction(
        userId,
        remainingCredits,
        idempotencyKey
      );
    }

    // Paso 3: Revocar todas las consumer_api_keys del usuario e invalidar en RedisCache
    const revokeResult = await this.apiKeyRepository.revokeAllByUserId(userId);

    // Paso 4: Limpiar objetos de avatar en Supabase Storage (best-effort)
    let storageCleared = false;
    try {
      const storageRes = await this.avatarService.eliminarAvatarUsuario(userId);
      storageCleared = Boolean(storageRes?.cleared);
    } catch (avatarErr) {
      logger.warn(
        { userId, err: avatarErr.message },
        "[DeleteAccountGdprCommand] No se pudo eliminar avatar de Storage (best-effort)"
      );
    }

    // Paso 5: Anonimizar fila en `users` (incluye avatar_url = null y campos PII)
    const anonymizedData = {
      username: `deleted_user_${String(userId).substring(0, 8)}`,
      email: `deleted_user_${userId}@solertis.local`,
      headline: null,
      bio: "Cuenta eliminada/anonimizada por solicitud de privacidad (Derecho al Olvido)",
      location: null,
      website: null,
      avatar_url: null,
      avatar_style: "bottts",
      avatar_seed: userId,
      github: null,
      twitter: null,
      linkedin: null,
      pronouns: null,
      skills: [],
      contributor_mode: false,
      preferred_role: "Consumidor",
      privacy_consent: false,
      privacy_consent_date: null,
      credits: 0,
      anonymized_at: anonymizedAt,
    };

    const anonymizeRes = await this.userRepository.anonymizeUserAtomic(
      userId,
      anonymizedData,
      idempotencyKey
    );

    invalidateJwtUser(userId);

    // Paso 6: Eliminar identidad en Supabase Auth (GoTrue)
    let authDeleted = false;
    if (this.supabase?.auth?.admin && typeof this.supabase.auth.admin.deleteUser === "function") {
      const { error: authErr } = await this.supabase.auth.admin.deleteUser(userId);
      if (authErr) {
        logger.error(
          { userId, err: authErr.message || authErr },
          "[DeleteAccountGdprCommand] Error eliminando usuario en Supabase Auth"
        );
        const err = new Error(`Error eliminando identidad en Supabase Auth: ${authErr.message}`);
        err.statusCode = 502;
        err.code = "SUPABASE_AUTH_DELETE_FAILED";
        throw err;
      }
      authDeleted = true;
    }

    return {
      anonymized: true,
      anonymizedAt: anonymizeRes?.anonymizedAt || anonymizedAt,
      viaRpc: Boolean(anonymizeRes?.viaRpc),
      revokedApiKeysCount: revokeResult?.revokedCount || 0,
      closureTransactionRecorded: Boolean(closureTransaction.recorded),
      closureAmount: closureTransaction.amount || 0,
      storageCleared,
      authDeleted,
    };
  }

  construirRecibo(userId, result) {
    return {
      userId,
      ...result,
    };
  }
}

module.exports = {
  IGdprOperation,
  AbstractGdprOperation,
  ExportUserDataOperation,
  DeleteAccountGdprCommand,
};
