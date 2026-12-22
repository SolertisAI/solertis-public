"use strict";

const supabase = require("../lib/supabase");

// Almacenamiento en memoria como fallback si la tabla pending_badges no está migrada en la BD
const pendingBadgesReserve = new Map();

// Comisión estándar de la plataforma (10%)
const DEFAULT_PLATFORM_FEE_RATE = 0.10;
const MS_PER_DAY = 24 * 60 * 60 * 1000;

/**
 * Tabla centralizada de vigencias (en días) para la exención de comisiones (0%)
 * a partir de la fecha `earned_at` de cada insignia en `public.user_badges`.
 * Para mantener, ajustar plazos o añadir nuevas insignias con beneficio en el futuro,
 * basta con modificar este diccionario.
 */
const BADGE_FEE_EXEMPTION_DAYS = {
  CONTRIBUIDOR: 60,       // Donación $20 USD  -> 2 meses sin comisiones
  INVERSOR: 365,          // Donación $50 USD  -> 1 año sin comisiones
  DIGNATARIO: 365 * 3,    // Donación $300 USD -> 3 años sin comisiones
  EARLY_ADOPTER: 60,      // Acumulación / Early Adopter -> 2 meses sin comisiones
  NUEVO_APRENDIZ: 60,     // Acumulación $200  -> 2 meses sin comisiones
  KING_OF_NODES: 365,     // Acumulación $500  -> 1 año sin comisiones
  REY_DE_NODOS: 365,      // Alias ES          -> 1 año sin comisiones
  GOAT: 365 * 5,          // Líder absoluto    -> 5 años sin comisiones
};

class BadgeService {
  static get DEFAULT_PLATFORM_FEE_RATE() {
    return DEFAULT_PLATFORM_FEE_RATE;
  }

  static get BADGE_FEE_EXEMPTION_DAYS() {
    return BADGE_FEE_EXEMPTION_DAYS;
  }

  get DEFAULT_PLATFORM_FEE_RATE() {
    return DEFAULT_PLATFORM_FEE_RATE;
  }

  get BADGE_FEE_EXEMPTION_DAYS() {
    return BADGE_FEE_EXEMPTION_DAYS;
  }
  /**
   * Attempts to award a badge to a user if they don't already have it.
   * @param {string} userId - UUID of the user
   * @param {string} badgeType - The type of badge (e.g. 'FIRST_RAG', 'EARLY_ADOPTER', 'CONTRIBUIDOR')
   * @returns {Promise<boolean>} True if badge was awarded, false if already possessed or error
   */
  async awardBadge(userId, badgeType) {
    try {
      if (!userId || !badgeType) return false;

      // Intentar insertar la insignia. Supabase respetará el constraint UNIQUE(user_id, badge_type)
      const { data, error } = await supabase
        .from("user_badges")
        .insert({ user_id: userId, badge_type: badgeType })
        .select()
        .single();

      if (error) {
        // Code 23505 is unique_violation in Postgres
        if (error.code === '23505') {
          // Si es una insignia con beneficio temporal (p. ej. una nueva donación),
          // renovar `earned_at` para extender el plazo de exención de comisiones.
          if (BADGE_FEE_EXEMPTION_DAYS[badgeType]) {
            try {
              await supabase
                .from("user_badges")
                .update({ earned_at: new Date().toISOString() })
                .eq("user_id", userId)
                .eq("badge_type", badgeType);
            } catch (_renewErr) {
              // Best-effort
            }
          }
          return false; // Already has the badge
        }
        console.error(`Error awarding badge ${badgeType} to user ${userId}:`, error);
        return false;
      }
      
      console.log(`🎉 Badge awarded: ${badgeType} to user ${userId}`);
      return true;
    } catch (err) {
      console.error("Exception in BadgeService.awardBadge:", err);
      return false;
    }
  }

  /**
   * Reserva una insignia vinculada a un correo electrónico.
   * Si el usuario ya existe en la BD, se le otorga inmediatamente.
   * Si no existe, queda reservada para cuando cree su cuenta con ese correo.
   * @param {string} email - Correo del donante/usuario
   * @param {string} badgeType - Tipo de insignia
   * @returns {Promise<{awarded: boolean, reserved: boolean}>}
   */
  async reserveBadgeByEmail(email, badgeType) {
    try {
      if (!email || !badgeType) return { awarded: false, reserved: false };
      const normalizedEmail = email.trim().toLowerCase();

      // Buscar si el usuario ya existe en la BD
      const { data: user } = await supabase
        .from("users")
        .select("id")
        .eq("email", normalizedEmail)
        .maybeSingle();

      if (user) {
        const awarded = await this.awardBadge(user.id, badgeType);
        return { awarded, reserved: false };
      }

      // El usuario aún no existe; reservar la insignia por email
      try {
        const { error: insertErr } = await supabase
          .from("pending_badges")
          .insert({ email: normalizedEmail, badge_type: badgeType });
        if (insertErr) throw insertErr;
      } catch (_tableErr) {
        // Fallback en memoria si la tabla de la BD no está creada o carece de permisos
        const current = pendingBadgesReserve.get(normalizedEmail) || [];
        if (!current.includes(badgeType)) {
          current.push(badgeType);
          pendingBadgesReserve.set(normalizedEmail, current);
        }
      }

      console.log(`📌 Insignia reservada para email ${normalizedEmail}: ${badgeType}`);
      return { awarded: false, reserved: true };
    } catch (err) {
      console.error("Exception in BadgeService.reserveBadgeByEmail:", err);
      return { awarded: false, reserved: false };
    }
  }

  /**
   * Reclama todas las insignias reservadas pendientes asociadas a un email al registrar un usuario.
   * @param {string} userId - UUID del nuevo usuario registrado
   * @param {string} email - Correo electrónico del usuario
   * @returns {Promise<string[]>} Arreglo de tipos de insignias otorgadas
   */
  async claimPendingBadgesByEmail(userId, email) {
    try {
      if (!userId || !email) return [];
      const normalizedEmail = email.trim().toLowerCase();
      const awardedBadges = [];

      // 1. Reclamar desde tabla DB si existe
      try {
        const { data: pending } = await supabase
          .from("pending_badges")
          .select("id, badge_type")
          .eq("email", normalizedEmail);

        if (pending && pending.length > 0) {
          for (const item of pending) {
            const success = await this.awardBadge(userId, item.badge_type);
            if (success) awardedBadges.push(item.badge_type);
          }
          await supabase.from("pending_badges").delete().eq("email", normalizedEmail);
        }
      } catch (dbErr) {
        // Ignorar si la tabla no existe en la BD actual
      }

      // 2. Reclamar desde reserva en memoria
      const inMemory = pendingBadgesReserve.get(normalizedEmail);
      if (inMemory && inMemory.length > 0) {
        for (const badgeType of inMemory) {
          const success = await this.awardBadge(userId, badgeType);
          if (success && !awardedBadges.includes(badgeType)) {
            awardedBadges.push(badgeType);
          }
        }
        pendingBadgesReserve.delete(normalizedEmail);
      }

      if (awardedBadges.length > 0) {
        console.log(`🎉 Insignias pendientes reclamadas para ${normalizedEmail}:`, awardedBadges);
      }

      return awardedBadges;
    } catch (err) {
      console.error("Exception in BadgeService.claimPendingBadgesByEmail:", err);
      return [];
    }
  }

  /**
   * Fetches all badges for a user.
   * @param {string} userId - UUID of the user
   * @returns {Promise<string[]>} Array of badge types
   */
  async getUserBadges(userId) {
    try {
      if (!userId) return [];

      const { data, error } = await supabase
        .from("user_badges")
        .select("badge_type")
        .eq("user_id", userId);

      if (error) {
        console.error(`Error fetching badges for user ${userId}:`, error);
        return [];
      }

      return data.map(b => b.badge_type);
    } catch (err) {
      console.error("Exception in BadgeService.getUserBadges:", err);
      return [];
    }
  }

  /**
   * Evalúa de forma pura si una fila `{ badge_type, earned_at }` tiene exención de comisión vigente.
   * @param {{ badge_type: string, earned_at?: string|Date|null }} badgeRow
   * @param {Date|number} [now=new Date()]
   * @returns {boolean}
   */
  isBadgeFeeExemptionActive(badgeRow, now = new Date()) {
    if (!badgeRow || !badgeRow.badge_type) return false;
    const durationDays = BADGE_FEE_EXEMPTION_DAYS[badgeRow.badge_type];
    if (!durationDays || durationDays <= 0) return false;

    const nowMs = now instanceof Date ? now.getTime() : Number(now);
    if (!badgeRow.earned_at) return false;

    const earnedMs = new Date(badgeRow.earned_at).getTime();
    if (!Number.isFinite(earnedMs)) return false;

    const expiresAtMs = earnedMs + durationDays * MS_PER_DAY;
    return nowMs >= earnedMs && nowMs < expiresAtMs;
  }

  /**
   * Verifica en la base de datos si el usuario posee al menos una insignia con
   * exención de comisiones vigente en este instante. Una vez cumplido el plazo
   * anunciado desde `earned_at`, el beneficio caduca automáticamente.
   *
   * @param {string|null|undefined} userId
   * @param {Date|number} [now=new Date()]
   * @returns {Promise<boolean>}
   */
  async hasActiveFeeExemption(userId, now = new Date()) {
    try {
      if (!userId) return false;

      const query = supabase
        .from("user_badges")
        .select("badge_type, earned_at")
        .eq("user_id", userId);

      if (!query || typeof query.then !== "function") return false;
      const { data, error } = await query;

      if (error || !Array.isArray(data) || data.length === 0) {
        return false;
      }

      return data.some((row) => this.isBadgeFeeExemptionActive(row, now));
    } catch (_err) {
      return false;
    }
  }

  /**
   * Devuelve la tasa de comisión aplicable a un usuario (0 si tiene insignia vigente,
   * o 0.10 por defecto si no tiene o ya expiró el plazo).
   *
   * @param {string|null|undefined} userId
   * @param {Date|number} [now=new Date()]
   * @returns {Promise<number>}
   */
  async getPlatformFeeRate(userId, now = new Date()) {
    const exempt = await this.hasActiveFeeExemption(userId, now);
    return exempt ? 0 : DEFAULT_PLATFORM_FEE_RATE;
  }

  /**
   * Calcula el desglose exacto de cobro, comisión de plataforma y ganancia del creador
   * en el momento mismo de la transacción (sin cobros ni reintegros diferidos):
   *
   * 1. Si el CREADOR del nodo (RAG / MCP) posee una insignia vigente:
   *    - `platformFeeCents = 0` (0% comisión retenida por Solertis).
   *    - `creatorEarningsCents = grossCents` (el creador recibe el 100% íntegro).
   *    -Si además el CONSUMIDOR también posee insignia vigente, el consumidor recibe
   *      el descuento del 10% (`consumerChargeCents = grossCents - standardFeeCents`)
   *      y el creador recibe el 100% de ese cobro sin comisión para Solertis.
   * 2. Si solo el CONSUMIDOR posee una insignia vigente:
   *    - `platformFeeCents = 0` (Solertis exime su 10% de comisión).
   *    - `creatorEarningsCents = grossCents - standardFeeCents` (el creador recibe su 90% intacto).
   *    - `consumerChargeCents = creatorEarningsCents` (al consumidor se le cobra un 10% menos
   *      directamente en el cálculo del producto).
   * 3. Si ninguno posee insignia vigente (o sus plazos ya expiraron):
   *    - Se aplica la comisión estándar del 10% (`platformFeeCents = Math.round(grossCents * 0.10)`).
   *
   * @param {number} grossCents - Precio bruto en centavos enteros
   * @param {{ creatorId?: string|null, consumerId?: string|null, now?: Date|number }} [participants]
   * @returns {Promise<{ consumerChargeCents: number, platformFeeCents: number, creatorEarningsCents: number, creatorExempt: boolean, consumerExempt: boolean }>}
   */
  async resolveFeeBreakdown(grossCents, { creatorId = null, consumerId = null, now = new Date() } = {}) {
    const baseCents = Math.max(0, Math.round(Number(grossCents) || 0));
    const standardFeeCents = Math.round(baseCents * DEFAULT_PLATFORM_FEE_RATE);

    const [creatorExempt, consumerExempt] = await Promise.all([
      creatorId ? this.hasActiveFeeExemption(creatorId, now) : Promise.resolve(false),
      consumerId ? this.hasActiveFeeExemption(consumerId, now) : Promise.resolve(false),
    ]);

    if (consumerExempt) {
      const discountedCharge = baseCents - standardFeeCents;
      return {
        consumerChargeCents: discountedCharge,
        platformFeeCents: 0,
        creatorEarningsCents: discountedCharge,
        creatorExempt,
        consumerExempt: true,
      };
    }

    if (creatorExempt) {
      return {
        consumerChargeCents: baseCents,
        platformFeeCents: 0,
        creatorEarningsCents: baseCents,
        creatorExempt: true,
        consumerExempt: false,
      };
    }

    return {
      consumerChargeCents: baseCents,
      platformFeeCents: standardFeeCents,
      creatorEarningsCents: baseCents - standardFeeCents,
      creatorExempt: false,
      consumerExempt: false,
    };
  }
}

module.exports = new BadgeService();
