"use strict";

jest.mock("../lib/supabase", () => {
  const mockDb = {
    user_badges: [],
  };

  return {
    __mockDb: mockDb,
    from: jest.fn((table) => {
      if (table === "user_badges") {
        let filterUserId = null;
        let filterBadgeType = null;
        let pendingUpdate = null;

        const builder = {
          select: jest.fn(() => builder),
          eq: jest.fn((col, val) => {
            if (col === "user_id") filterUserId = val;
            if (col === "badge_type") filterBadgeType = val;
            if (pendingUpdate && filterUserId && filterBadgeType) {
              for (const row of mockDb.user_badges) {
                if (row.user_id === filterUserId && row.badge_type === filterBadgeType) {
                  Object.assign(row, pendingUpdate);
                }
              }
            }
            return builder;
          }),
          insert: jest.fn((row) => {
            const exists = mockDb.user_badges.find(
              (r) => r.user_id === row.user_id && r.badge_type === row.badge_type
            );
            if (exists) {
              return {
                select: () => ({
                  single: async () => ({ data: null, error: { code: "23505", message: "duplicate" } }),
                }),
              };
            }
            const inserted = {
              id: `badge-${mockDb.user_badges.length + 1}`,
              user_id: row.user_id,
              badge_type: row.badge_type,
              earned_at: row.earned_at || new Date().toISOString(),
            };
            mockDb.user_badges.push(inserted);
            return {
              select: () => ({
                single: async () => ({ data: inserted, error: null }),
              }),
            };
          }),
          update: jest.fn((patch) => {
            pendingUpdate = patch;
            return builder;
          }),
          then: (resolve) => {
            const rows = mockDb.user_badges.filter(
              (r) => (!filterUserId || r.user_id === filterUserId) && (!filterBadgeType || r.badge_type === filterBadgeType)
            );
            return Promise.resolve({ data: rows, error: null }).then(resolve);
          },
        };
        return builder;
      }
      return {};
    }),
  };
});

const supabase = require("../lib/supabase");
const badgeService = require("../services/BadgeService");

const DAY_MS = 24 * 60 * 60 * 1000;

describe("BadgeService — Exención temporal de comisiones por insignia", () => {
  beforeEach(() => {
    supabase.__mockDb.user_badges.length = 0;
  });

  test("tabla centralizada BADGE_FEE_EXEMPTION_DAYS define los plazos anunciados", () => {
    expect(badgeService.BADGE_FEE_EXEMPTION_DAYS).toMatchObject({
      CONTRIBUIDOR: 60,
      INVERSOR: 365,
      DIGNATARIO: 365 * 3,
      EARLY_ADOPTER: 60,
      NUEVO_APRENDIZ: 60,
      KING_OF_NODES: 365,
      REY_DE_NODOS: 365,
      GOAT: 365 * 5,
    });
  });

  test("usuario sin insignias o solo con insignias técnicas paga 10% (0.10)", async () => {
    const now = new Date("2026-11-19T12:00:00Z");
    expect(await badgeService.getPlatformFeeRate("u-none", now)).toBe(0.10);

    supabase.__mockDb.user_badges.push({
      user_id: "u-tech",
      badge_type: "FIRST_RAG",
      earned_at: "2026-11-19T00:00:00Z",
    });
    expect(await badgeService.getPlatformFeeRate("u-tech", now)).toBe(0.10);
  });

  test("CONTRIBUIDOR tiene 0% de comisión durante 60 días y vuelve a 10% al día 61", async () => {
    const earnedAt = new Date("2026-11-01T00:00:00Z");
    supabase.__mockDb.user_badges.push({
      user_id: "u-contrib",
      badge_type: "CONTRIBUIDOR",
      earned_at: earnedAt.toISOString(),
    });

    // Día 30: activo -> 0%
    const day30 = new Date(earnedAt.getTime() + 30 * DAY_MS);
    expect(await badgeService.getPlatformFeeRate("u-contrib", day30)).toBe(0);

    // Día 59.9: activo -> 0%
    const day59 = new Date(earnedAt.getTime() + 59.9 * DAY_MS);
    expect(await badgeService.getPlatformFeeRate("u-contrib", day59)).toBe(0);

    // Exactamente al cumplir 60 días: vencido -> vuelve a 10%
    const day60 = new Date(earnedAt.getTime() + 60 * DAY_MS);
    expect(await badgeService.getPlatformFeeRate("u-contrib", day60)).toBe(0.10);
  });

  test("INVERSOR dura 365 días (1 año) y DIGNATARIO dura 1095 días (3 años)", async () => {
    const earnedAt = new Date("2026-11-01T00:00:00Z");
    supabase.__mockDb.user_badges.push(
      {
        user_id: "u-inv",
        badge_type: "INVERSOR",
        earned_at: earnedAt.toISOString(),
      },
      {
        user_id: "u-dig",
        badge_type: "DIGNATARIO",
        earned_at: earnedAt.toISOString(),
      }
    );

    const day200 = new Date(earnedAt.getTime() + 200 * DAY_MS);
    expect(await badgeService.getPlatformFeeRate("u-inv", day200)).toBe(0);
    expect(await badgeService.getPlatformFeeRate("u-dig", day200)).toBe(0);

    // Al día 400: INVERSOR ya venció (10%), pero DIGNATARIO sigue activo (0%)
    const day400 = new Date(earnedAt.getTime() + 400 * DAY_MS);
    expect(await badgeService.getPlatformFeeRate("u-inv", day400)).toBe(0.10);
    expect(await badgeService.getPlatformFeeRate("u-dig", day400)).toBe(0);

    // Al día 1100: DIGNATARIO también venció (10%)
    const day1100 = new Date(earnedAt.getTime() + 1100 * DAY_MS);
    expect(await badgeService.getPlatformFeeRate("u-dig", day1100)).toBe(0.10);
  });

  test("resolveFeeBreakdown: creador con insignia vigente recibe el 100% (platformFeeCents = 0)", async () => {
    const now = new Date("2026-11-19T12:00:00Z");
    supabase.__mockDb.user_badges.push({
      user_id: "u-creator",
      badge_type: "CONTRIBUIDOR",
      earned_at: "2026-11-15T00:00:00Z",
    });

    const res = await badgeService.resolveFeeBreakdown(100, {
      creatorId: "u-creator",
      consumerId: "u-consumer",
      now,
    });

    expect(res).toEqual({
      consumerChargeCents: 100,
      platformFeeCents: 0,
      creatorEarningsCents: 100,
      creatorExempt: true,
      consumerExempt: false,
    });
  });

  test("resolveFeeBreakdown: consumidor con insignia vigente paga 10% menos en el cálculo del producto y el creador conserva su 90%", async () => {
    const now = new Date("2026-11-19T12:00:00Z");
    supabase.__mockDb.user_badges.push({
      user_id: "u-consumer",
      badge_type: "INVERSOR",
      earned_at: "2026-11-15T00:00:00Z",
    });

    const res = await badgeService.resolveFeeBreakdown(100, {
      creatorId: "u-creator",
      consumerId: "u-consumer",
      now,
    });

    expect(res).toEqual({
      consumerChargeCents: 90,
      platformFeeCents: 0,
      creatorEarningsCents: 90,
      creatorExempt: false,
      consumerExempt: true,
    });
  });

  test("resolveFeeBreakdown: cuando la insignia vence, vuelve al cobro normal (10% plataforma, 90% creador)", async () => {
    const earnedAt = new Date("2026-01-01T00:00:00Z");
    const afterExpiry = new Date("2026-05-01T00:00:00Z"); // > 60 días
    supabase.__mockDb.user_badges.push({
      user_id: "u-creator",
      badge_type: "CONTRIBUIDOR",
      earned_at: earnedAt.toISOString(),
    });

    const res = await badgeService.resolveFeeBreakdown(100, {
      creatorId: "u-creator",
      consumerId: "u-consumer",
      now: afterExpiry,
    });

    expect(res).toEqual({
      consumerChargeCents: 100,
      platformFeeCents: 10,
      creatorEarningsCents: 90,
      creatorExempt: false,
      consumerExempt: false,
    });
  });

  test("awardBadge en donación repetida (23505) renueva earned_at de la insignia temporal", async () => {
    const oldDate = "2026-01-01T00:00:00.000Z";
    supabase.__mockDb.user_badges.push({
      user_id: "u-donor",
      badge_type: "CONTRIBUIDOR",
      earned_at: oldDate,
    });

    await badgeService.awardBadge("u-donor", "CONTRIBUIDOR");
    const updated = supabase.__mockDb.user_badges.find(
      (r) => r.user_id === "u-donor" && r.badge_type === "CONTRIBUIDOR"
    );
    expect(new Date(updated.earned_at).getTime()).toBeGreaterThan(new Date(oldDate).getTime());
  });
});
