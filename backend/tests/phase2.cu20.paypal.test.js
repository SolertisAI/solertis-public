/**
 * @file phase2.cu20.paypal.test.js
 * @description Pruebas unitarias y de integración para Fase 2 — CU20 (Recargar Saldo PayPal).
 *
 * Cubre:
 *  1. Happy path create + capture invocando `atomic_settle_paypal_order` con los 7 parámetros SQL exactos
 *     (incluyendo soporte de `X-Idempotency-Key` y liquidación vía Webhook).
 *  2. Doble captura concurrente PayPal (`Promise.all` en mismo proceso y multi-instancia):
 *     0 doble acreditación, manejo determinista de 409 Conflict / respuesta idempotente.
 *  3. Guardias de transición del patrón State (`CreatedOrderState`, `CapturingOrderState`,
 *     `CapturedOrderState`, `FailedOrderState`, `RefundedOrderState`).
 *  4. `AuditedPaymentGatewayDecorator` invocando `AuditLogService.logEvent(...)` en éxito y error.
 *  5. Manejo estricto de errores RPC (`{ data: null, error }` y `{ data: { success: false } }`):
 *     propaga el error sin silenciarlo y libera el lock con `atomic_release_paypal_order`.
 */

"use strict";

process.env.NODE_ENV = "test";
process.env.PAYPAL_CLIENT_ID = "test-client-id";
process.env.PAYPAL_CLIENT_SECRET = "test-client-secret";
process.env.PAYPAL_WEBHOOK_ID = "WEBHOOK_PHASE2";
process.env.PAYPAL_WEBHOOK_SECRET = "wh-secret-phase2";
process.env.PAYPAL_ENV = "sandbox";

const {
  PayPalGatewayStrategy,
} = require("../services/paypal/PayPalGatewayStrategy");
const {
  AuditedPaymentGatewayDecorator,
} = require("../services/paypal/AuditedPaymentGatewayDecorator");
const {
  CreatedOrderState,
  CapturingOrderState,
  CapturedOrderState,
  FailedOrderState,
  RefundedOrderState,
  PayPalPaymentEntity,
  createOrderState,
} = require("../services/paypal/PayPalOrderStates");
const {
  PayPalPaymentProcessor,
} = require("../services/paypal/PayPalPaymentProcessor");
const {
  control_RecargarSaldoPayPal,
} = require("../controls/control_RecargarSaldoPayPal");
const { PayPalController } = require("../controllers/PayPalController");

// ── Helper: Mock de Supabase simulando las RPCs ACID de Fase 1c ──────────────
function createTransactionalSupabaseMock({
  initialCredits = 100,
  userId = "11111111-1111-4111-8111-111111111111",
} = {}) {
  const db = {
    users: new Map([[userId, { id: userId, credits: initialCredits }]]),
    paypal_payments: new Map(),
    transactions: [],
    user_badges: [],
    audit_logs: [],
    financial_events_outbox: [],
  };

  const rpcCalls = [];

  const from = jest.fn((tableName) => {
    let filters = [];
    let insertRow = null;
    let updatePatch = null;
    let mode = null;

    const builder = {
      select: () => builder,
      eq: (col, val) => {
        filters.push({ col, val });
        return builder;
      },
      maybeSingle: () => {
        mode = "maybeSingle";
        return builder;
      },
      single: () => {
        mode = "single";
        return builder;
      },
      insert: (row) => {
        insertRow = row;
        return builder;
      },
      update: (patch) => {
        updatePatch = patch;
        return builder;
      },
      then: (resolve) => {
        if (tableName === "paypal_payments") {
          if (insertRow) {
            const stored = {
              id: `pay-${db.paypal_payments.size + 1}`,
              version: 1,
              created_at: new Date().toISOString(),
              ...insertRow,
            };
            db.paypal_payments.set(stored.paypal_order_id, stored);
            return resolve({ data: stored, error: null });
          }
          if (updatePatch) {
            for (const row of db.paypal_payments.values()) {
              if (filters.every((f) => row[f.col] === f.val)) {
                Object.assign(row, updatePatch);
              }
            }
            return resolve({ data: null, error: null });
          }
          const matches = Array.from(db.paypal_payments.values()).filter((row) =>
            filters.every((f) => row[f.col] === f.val)
          );
          if (mode === "maybeSingle" || mode === "single") {
            return resolve({ data: matches[0] || null, error: null });
          }
          return resolve({ data: matches, error: null });
        }

        if (tableName === "audit_logs" && insertRow) {
          db.audit_logs.push(insertRow);
          return resolve({ data: insertRow, error: null });
        }

        return resolve({ data: null, error: null });
      },
    };
    return builder;
  });

  const rpc = jest.fn(async (fnName, params) => {
    rpcCalls.push({ fnName, params });

    if (fnName === "atomic_claim_paypal_order") {
      const existing = db.paypal_payments.get(params.p_order_id);
      if (existing) {
        if (params.p_user_id && existing.user_id && existing.user_id !== params.p_user_id) {
          return {
            data: { claimed: false, status: "FORBIDDEN", owner_id: existing.user_id, amount: existing.amount },
            error: null,
          };
        }
        if (existing.status === "CAPTURED") {
          return {
            data: { claimed: false, status: "CAPTURED", owner_id: existing.user_id, amount: existing.amount },
            error: null,
          };
        }
        if (existing.status === "CAPTURING") {
          return {
            data: { claimed: false, status: "CAPTURING", owner_id: existing.user_id, amount: existing.amount },
            error: null,
          };
        }
        existing.status = "CAPTURING";
        existing.updated_at = new Date().toISOString();
        return {
          data: { claimed: true, status: "CAPTURING", owner_id: existing.user_id, amount: existing.amount },
          error: null,
        };
      }
      return {
        data: { claimed: true, status: "UNTRACKED", owner_id: params.p_user_id, amount: params.p_amount || null },
        error: null,
      };
    }

    if (fnName === "atomic_release_paypal_order") {
      const existing = db.paypal_payments.get(params.p_order_id);
      if (existing && existing.status === "CAPTURING") {
        existing.status = params.p_new_status || "CREATED";
      }
      return { data: null, error: null };
    }

    if (fnName === "atomic_settle_paypal_order") {
      if (!params.p_order_id || !params.p_user_id || !params.p_amount || params.p_amount <= 0) {
        return {
          data: { success: false, message: "Parámetros inválidos para liquidación PayPal." },
          error: null,
        };
      }

      let payment = db.paypal_payments.get(params.p_order_id);
      if (payment && payment.status === "CAPTURED") {
        return {
          data: {
            success: true,
            idempotent: true,
            payment_id: payment.id,
            capture_id: payment.capture_id,
          },
          error: null,
        };
      }

      const user = db.users.get(params.p_user_id);
      if (!user) {
        return {
          data: null,
          error: { code: "P0001", message: `Usuario no encontrado: ${params.p_user_id}` },
        };
      }

      const amountCents = Math.round(params.p_amount * 100);
      if (payment) {
        payment.status = "CAPTURED";
        payment.capture_id = params.p_capture_id;
        payment.amount = params.p_amount;
        payment.amount_cents = amountCents;
        payment.badge_type = params.p_badge_type;
        payment.idempotency_key = params.p_idempotency_key;
        payment.gateway_payload = params.p_gateway_payload;
        payment.version = (payment.version || 1) + 1;
      } else {
        payment = {
          id: `pay-${db.paypal_payments.size + 1}`,
          paypal_order_id: params.p_order_id,
          capture_id: params.p_capture_id,
          user_id: params.p_user_id,
          amount: params.p_amount,
          amount_cents: amountCents,
          badge_type: params.p_badge_type,
          status: "CAPTURED",
          idempotency_key: params.p_idempotency_key,
          gateway_payload: params.p_gateway_payload,
          version: 1,
        };
        db.paypal_payments.set(params.p_order_id, payment);
      }

      user.credits += params.p_amount;
      const txId = `tx-${db.transactions.length + 1}`;
      db.transactions.push({
        id: txId,
        user_id: params.p_user_id,
        type: "deposit",
        amount: params.p_amount,
        balance_after: user.credits,
        reference_id: payment.id,
        idempotency_key: params.p_idempotency_key,
      });

      if (params.p_badge_type) {
        db.user_badges.push({ user_id: params.p_user_id, badge_type: params.p_badge_type });
      }

      db.audit_logs.push({
        user_id: params.p_user_id,
        action: "PAYPAL_ORDER_SETTLED",
        resource_id: payment.id,
      });

      db.financial_events_outbox.push({
        event_type: "PAYPAL_DEPOSIT_SETTLED",
        aggregate_id: payment.id,
        amount_cents: amountCents,
      });

      return {
        data: {
          success: true,
          payment_id: payment.id,
          transaction_id: txId,
          balance_after: user.credits,
        },
        error: null,
      };
    }

    return { data: null, error: { message: `RPC ${fnName} no implementada en mock` } };
  });

  return { supabase: { from, rpc }, db, rpcCalls };
}

function createFakePayPalService({ delayMs = 0, amount = "50.00", userId = "11111111-1111-4111-8111-111111111111" } = {}) {
  return {
    createOrder: jest.fn(async (_amt, _uid) => ({ id: "ORD_PHASE2_001", status: "CREATED" })),
    captureOrder: jest.fn(async (orderId) => {
      if (delayMs > 0) {
        await new Promise((r) => setTimeout(r, delayMs));
      }
      return {
        id: orderId,
        status: "COMPLETED",
        purchase_units: [
          {
            custom_id: userId,
            payments: {
              captures: [
                {
                  id: `CAP_${orderId}`,
                  status: "COMPLETED",
                  custom_id: userId,
                  amount: { currency_code: "USD", value: amount },
                  supplementary_data: { related_ids: { order_id: orderId } },
                },
              ],
            },
          },
        ],
      };
    }),
    verifyWebhook: jest.fn(async () => true),
    extractCaptureStatus: (c) => c?.purchase_units?.[0]?.payments?.captures?.[0]?.status || c?.status || "",
    extractCapturedCurrency: (c) => c?.purchase_units?.[0]?.payments?.captures?.[0]?.amount?.currency_code || "",
    extractCustomId: (c) => c?.purchase_units?.[0]?.payments?.captures?.[0]?.custom_id || null,
    extractCapturedAmount: (c) => Number(c?.purchase_units?.[0]?.payments?.captures?.[0]?.amount?.value || 0),
    extractCaptureId: (c) => c?.purchase_units?.[0]?.payments?.captures?.[0]?.id || c?.id || null,
    badgeForAmount: (amt) => ({ "20": "CONTRIBUIDOR", "50": "INVERSOR", "300": "DIGNATARIO" }[String(amt)] || null),
  };
}

// =============================================================================
// 1. Happy Path: Create + Capture -> atomic_settle_paypal_order con params exactos
// =============================================================================
describe("CU20 Fase 2 — Happy Path create + capture vía atomic_settle_paypal_order", () => {
  const USER_ID = "11111111-1111-4111-8111-111111111111";

  it("crea la orden, captura en PayPal y liquida con los 7 parámetros SQL exactos y X-Idempotency-Key", async () => {
    const { supabase, db, rpcCalls } = createTransactionalSupabaseMock({
      initialCredits: 100,
      userId: USER_ID,
    });
    const fakePayPal = createFakePayPalService({ amount: "50.00", userId: USER_ID });
    const auditMock = { logEvent: jest.fn(async () => ({ ok: true })) };

    const strategy = new PayPalGatewayStrategy({ paypalService: fakePayPal });
    const gateway = new AuditedPaymentGatewayDecorator(strategy, auditMock);
    const processor = new PayPalPaymentProcessor({
      gateway,
      supabaseClient: supabase,
      auditLogService: auditMock,
    });
    const control = new control_RecargarSaldoPayPal({
      gateway,
      processor,
      supabaseClient: supabase,
      auditLogService: auditMock,
    });

    // 1. Crear orden
    const created = await control.ejecutarCrearOrden(50, USER_ID, {
      ipAddress: "10.0.0.1",
      idempotencyKey: "idem-order-50",
    });
    expect(created).toEqual({ id: "ORD_PHASE2_001", status: "CREATED" });
    expect(db.paypal_payments.get("ORD_PHASE2_001").status).toBe("CREATED");

    // 2. Capturar orden con X-Idempotency-Key
    const captured = await control.ejecutarCapturaOrden("ORD_PHASE2_001", USER_ID, {
      ipAddress: "10.0.0.1",
      idempotencyKey: "idem-capture-50",
    });

    expect(captured.success).toBe(true);
    expect(captured.capturedAmount).toBe(50);
    expect(captured.badgeType).toBe("INVERSOR");
    expect(captured.badgeAwarded).toBe(true);
    expect(captured.transaction).toEqual({
      id: "tx-1",
      amount: 50,
      balance_after: 150,
    });

    // Verificar invocación exacta a `atomic_settle_paypal_order`
    const settleCall = rpcCalls.find((c) => c.fnName === "atomic_settle_paypal_order");
    expect(settleCall).toBeDefined();
    expect(settleCall.params).toEqual({
      p_order_id: "ORD_PHASE2_001",
      p_capture_id: "CAP_ORD_PHASE2_001",
      p_user_id: USER_ID,
      p_amount: 50,
      p_badge_type: "INVERSOR",
      p_idempotency_key: "idem-capture-50",
      p_gateway_payload: expect.objectContaining({
        id: "ORD_PHASE2_001",
        status: "COMPLETED",
      }),
    });

    // Verificar efectos ACID en mock DB
    expect(db.users.get(USER_ID).credits).toBe(150);
    expect(db.transactions).toHaveLength(1);
    expect(db.user_badges).toEqual([{ user_id: USER_ID, badge_type: "INVERSOR" }]);
    expect(db.financial_events_outbox).toHaveLength(1);
    expect(db.paypal_payments.get("ORD_PHASE2_001").status).toBe("CAPTURED");
  });

  it("PayPalController propaga X-Idempotency-Key desde los headers HTTP hacia control_RecargarSaldoPayPal", async () => {
    const mockControl = {
      ejecutarCrearOrden: jest.fn(async () => ({ id: "ORD_HTTP_1", status: "CREATED" })),
      ejecutarCapturaOrden: jest.fn(async () => ({ success: true, capturedAmount: 20 })),
      procesarWebhookCaptura: jest.fn(async () => ({ received: true })),
    };
    const controller = new PayPalController(mockControl);

    const res = {
      statusCode: null,
      body: null,
      status(code) {
        this.statusCode = code;
        return this;
      },
      json(payload) {
        this.body = payload;
        return this;
      },
    };
    const next = jest.fn();

    await controller.captureOrder(
      {
        user: { id: USER_ID },
        body: { orderId: "ORD_HTTP_1" },
        headers: { "x-idempotency-key": "hdr-idem-999" },
        ip: "127.0.0.1",
      },
      res,
      next
    );

    expect(next).not.toHaveBeenCalled();
    expect(res.statusCode).toBe(200);
    expect(mockControl.ejecutarCapturaOrden).toHaveBeenCalledWith("ORD_HTTP_1", USER_ID, {
      ipAddress: "127.0.0.1",
      idempotencyKey: "hdr-idem-999",
    });
  });
});

// =============================================================================
// 2. Doble Captura Concurrente PayPal (Promise.all): 0 doble acreditación
// =============================================================================
describe("CU20 Fase 2 — Doble captura concurrente PayPal (0 doble acreditación)", () => {
  const USER_ID = "11111111-1111-4111-8111-111111111111";

  it("mismo proceso (Promise.all de 2 capturas): solo 1 acredita y la segunda recibe 409 Conflict", async () => {
    const { supabase, db } = createTransactionalSupabaseMock({
      initialCredits: 100,
      userId: USER_ID,
    });
    const fakePayPal = createFakePayPalService({ delayMs: 25, amount: "20.00", userId: USER_ID });
    const auditMock = { logEvent: jest.fn(async () => ({ ok: true })) };
    const gateway = new AuditedPaymentGatewayDecorator(
      new PayPalGatewayStrategy({ paypalService: fakePayPal }),
      auditMock
    );
    const processor = new PayPalPaymentProcessor({
      gateway,
      supabaseClient: supabase,
      auditLogService: auditMock,
    });
    const control = new control_RecargarSaldoPayPal({
      gateway,
      processor,
      supabaseClient: supabase,
      auditLogService: auditMock,
    });

    await control.ejecutarCrearOrden(20, USER_ID);

    const results = await Promise.allSettled([
      control.ejecutarCapturaOrden("ORD_PHASE2_001", USER_ID),
      control.ejecutarCapturaOrden("ORD_PHASE2_001", USER_ID),
    ]);

    const fulfilled = results.filter((r) => r.status === "fulfilled");
    const rejected = results.filter((r) => r.status === "rejected");

    expect(fulfilled).toHaveLength(1);
    expect(fulfilled[0].value.success).toBe(true);
    expect(fulfilled[0].value.capturedAmount).toBe(20);

    expect(rejected).toHaveLength(1);
    expect(rejected[0].reason.statusCode).toBe(409);

    // 0 doble acreditación
    expect(db.users.get(USER_ID).credits).toBe(120);
    expect(db.transactions).toHaveLength(1);
    expect(fakePayPal.captureOrder).toHaveBeenCalledTimes(1);

    // Un reintento posterior ya con orden CAPTURED devuelve respuesta idempotente
    const retry = await control.ejecutarCapturaOrden("ORD_PHASE2_001", USER_ID);
    expect(retry.success).toBe(true);
    expect(retry.alreadyCaptured).toBe(true);
    expect(db.users.get(USER_ID).credits).toBe(120);
    expect(db.transactions).toHaveLength(1);
  });

  it("multi-instancia (2 instancias independientes en paralelo contra misma BD): 0 doble acreditación", async () => {
    const { supabase, db } = createTransactionalSupabaseMock({
      initialCredits: 200,
      userId: USER_ID,
    });
    const fakePayPal = createFakePayPalService({ delayMs: 25, amount: "50.00", userId: USER_ID });
    const auditMock = { logEvent: jest.fn(async () => ({ ok: true })) };

    const makeControl = () => {
      const gateway = new AuditedPaymentGatewayDecorator(
        new PayPalGatewayStrategy({ paypalService: fakePayPal }),
        auditMock
      );
      const processor = new PayPalPaymentProcessor({
        gateway,
        supabaseClient: supabase,
        auditLogService: auditMock,
      });
      return new control_RecargarSaldoPayPal({
        gateway,
        processor,
        supabaseClient: supabase,
        auditLogService: auditMock,
      });
    };

    const instanceA = makeControl();
    const instanceB = makeControl();

    await instanceA.ejecutarCrearOrden(50, USER_ID);

    const results = await Promise.allSettled([
      instanceA.ejecutarCapturaOrden("ORD_PHASE2_001", USER_ID),
      instanceB.ejecutarCapturaOrden("ORD_PHASE2_001", USER_ID),
    ]);

    const fulfilled = results.filter((r) => r.status === "fulfilled");
    const rejected = results.filter((r) => r.status === "rejected");

    expect(fulfilled).toHaveLength(1);
    expect(rejected).toHaveLength(1);
    expect(rejected[0].reason.statusCode).toBe(409);

    // Saldo acreditado exactamente una vez (200 + 50 = 250)
    expect(db.users.get(USER_ID).credits).toBe(250);
    expect(db.transactions).toHaveLength(1);
  });
});

// =============================================================================
// 3. Guardias de Estado (State Pattern: IPaymentOrderState)
// =============================================================================
describe("CU20 Fase 2 — PayPalOrderStates (State Pattern)", () => {
  it("CreatedOrderState permite captura y transiciona a CAPTURING -> CAPTURED", () => {
    const entity = new PayPalPaymentEntity({
      paypal_order_id: "ORD_STATE_1",
      user_id: "u1",
      amount: 20,
      status: "CREATED",
    });

    expect(entity.state).toBeInstanceOf(CreatedOrderState);
    expect(entity.canCapture()).toBe(true);
    expect(entity.state.canTransitionTo("CAPTURING")).toBe(true);

    entity.startCapture();
    expect(entity.state).toBeInstanceOf(CapturingOrderState);
    expect(entity.status).toBe("CAPTURING");
    expect(entity.canCapture()).toBe(false);

    entity.markCaptured("CAP_STATE_1");
    expect(entity.state).toBeInstanceOf(CapturedOrderState);
    expect(entity.status).toBe("CAPTURED");
    expect(entity.capture_id).toBe("CAP_STATE_1");
    expect(entity.canCapture()).toBe(false);
  });

  it("CapturedOrderState rechaza deterministamente re-captura y transiciones inválidas", () => {
    const entity = new PayPalPaymentEntity({
      paypal_order_id: "ORD_STATE_2",
      status: "CAPTURED",
      capture_id: "CAP_DONE",
    });

    expect(entity.state).toBeInstanceOf(CapturedOrderState);
    expect(entity.canCapture()).toBe(false);

    expect(() => entity.startCapture()).toThrow(/ya fue capturada/i);
    expect(() => entity.markCaptured("CAP_DUP")).toThrow(/doble captura rechazada/i);
    expect(() => entity.markFailed()).toThrow(/Transición inválida/i);
    expect(() => entity.releaseToCreated()).toThrow(/Transición inválida/i);
  });

  it("CapturingOrderState rechaza startCapture concurrente pero permite releaseToCreated", () => {
    const entity = new PayPalPaymentEntity({
      paypal_order_id: "ORD_STATE_3",
      status: "CAPTURING",
    });

    expect(entity.canCapture()).toBe(false);
    expect(() => entity.startCapture()).toThrow(/siendo procesada/i);

    entity.releaseToCreated();
    expect(entity.status).toBe("CREATED");
    expect(entity.canCapture()).toBe(true);
  });

  it("FailedOrderState permite reintento y RefundedOrderState bloquea toda captura", () => {
    const failed = new PayPalPaymentEntity({ paypal_order_id: "ORD_F", status: "FAILED" });
    expect(failed.state).toBeInstanceOf(FailedOrderState);
    expect(failed.canCapture()).toBe(true);

    const refunded = new PayPalPaymentEntity({ paypal_order_id: "ORD_R", status: "REFUNDED" });
    expect(refunded.state).toBeInstanceOf(RefundedOrderState);
    expect(refunded.canCapture()).toBe(false);
    expect(() => refunded.startCapture()).toThrow(/Transición inválida/i);

    expect(() => createOrderState("INVALID_STATUS")).toThrow(/desconocido/i);
  });
});

// =============================================================================
// 4. AuditedPaymentGatewayDecorator -> AuditLogService.logEvent
// =============================================================================
describe("CU20 Fase 2 — AuditedPaymentGatewayDecorator", () => {
  it("invoca AuditLogService.logEvent en createGatewayOrder, captureGatewayOrder y verifyWebhook (éxito y error)", async () => {
    const auditMock = { logEvent: jest.fn(async () => ({ ok: true })) };
    const fakePayPal = createFakePayPalService({ amount: "20.00", userId: "user-1" });
    const strategy = new PayPalGatewayStrategy({ paypalService: fakePayPal });
    const decorator = new AuditedPaymentGatewayDecorator(strategy, auditMock);

    // 1. createGatewayOrder éxito
    await decorator.createGatewayOrder(20, "user-1", { ipAddress: "1.2.3.4" });
    expect(auditMock.logEvent).toHaveBeenCalledWith(
      "user-1",
      "PAYPAL_ORDER_CREATED",
      "ORD_PHASE2_001",
      "1.2.3.4",
      expect.objectContaining({ provider: "paypal", amount: 20, status: "CREATED" })
    );

    // 2. captureGatewayOrder éxito
    await decorator.captureGatewayOrder("ORD_PHASE2_001", {
      userId: "user-1",
      ipAddress: "1.2.3.4",
      source: "FRONTEND",
    });
    expect(auditMock.logEvent).toHaveBeenCalledWith(
      "user-1",
      "WALLET_DEPOSIT_PAYPAL",
      "ORD_PHASE2_001",
      "1.2.3.4",
      expect.objectContaining({
        provider: "paypal",
        orderId: "ORD_PHASE2_001",
        captureId: "CAP_ORD_PHASE2_001",
        capturedAmount: 20,
        captureStatus: "COMPLETED",
      })
    );

    // 3. verifyWebhook éxito
    const ok = await decorator.verifyWebhook(
      { "paypal-transmission-id": "tx-wh-1", "paypal-auth-algo": "HS256" },
      "{}",
      { ipAddress: "5.6.7.8" }
    );
    expect(ok).toBe(true);
    expect(auditMock.logEvent).toHaveBeenCalledWith(
      null,
      "PAYPAL_WEBHOOK_VERIFIED",
      "tx-wh-1",
      "5.6.7.8",
      expect.objectContaining({ provider: "paypal", verified: true, algo: "HS256" })
    );

    // 4. captureGatewayOrder error -> audita PAYPAL_CAPTURE_FAILED y relanza
    fakePayPal.captureOrder.mockRejectedValueOnce(new Error("PayPal 503 Unavailable"));
    await expect(
      decorator.captureGatewayOrder("ORD_FAIL_1", { userId: "user-1", ipAddress: "1.2.3.4" })
    ).rejects.toThrow("PayPal 503 Unavailable");

    expect(auditMock.logEvent).toHaveBeenCalledWith(
      "user-1",
      "PAYPAL_CAPTURE_FAILED",
      "ORD_FAIL_1",
      "1.2.3.4",
      expect.objectContaining({
        provider: "paypal",
        orderId: "ORD_FAIL_1",
        error: "PayPal 503 Unavailable",
      })
    );
  });
});

// =============================================================================
// 5. Manejo estricto de errores RPC ({ data: null, error } nunca silenciado)
// =============================================================================
describe("CU20 Fase 2 — Propagación estricta de errores RPC (nunca silencioso)", () => {
  const USER_ID = "11111111-1111-4111-8111-111111111111";

  it("propaga { data: null, error } de atomic_settle_paypal_order y libera el lock con atomic_release_paypal_order", async () => {
    const { supabase, db, rpcCalls } = createTransactionalSupabaseMock({
      initialCredits: 100,
      userId: USER_ID,
    });
    const fakePayPal = createFakePayPalService({ amount: "20.00", userId: USER_ID });
    const auditMock = { logEvent: jest.fn(async () => ({ ok: true })) };
    const gateway = new AuditedPaymentGatewayDecorator(
      new PayPalGatewayStrategy({ paypalService: fakePayPal }),
      auditMock
    );
    const processor = new PayPalPaymentProcessor({
      gateway,
      supabaseClient: supabase,
      auditLogService: auditMock,
    });
    const control = new control_RecargarSaldoPayPal({
      gateway,
      processor,
      supabaseClient: supabase,
      auditLogService: auditMock,
    });

    await control.ejecutarCrearOrden(20, USER_ID);

    // Inyectar error real de PostgreSQL en atomic_settle_paypal_order
    const origImpl = supabase.rpc.getMockImplementation();
    supabase.rpc.mockImplementation(async (fnName, params) => {
      if (fnName === "atomic_settle_paypal_order") {
        rpcCalls.push({ fnName, params });
        return {
          data: null,
          error: { code: "23505", message: "duplicate key value violates unique constraint uq_paypal_payments_capture_id" },
        };
      }
      return origImpl(fnName, params);
    });

    await expect(control.ejecutarCapturaOrden("ORD_PHASE2_001", USER_ID)).rejects.toMatchObject({
      statusCode: 409,
      code: "23505",
      message: expect.stringMatching(/atomic_settle_paypal_order/),
    });

    // Debe haber liberado el lock CAPTURING -> CREATED
    const releaseCall = rpcCalls.find((c) => c.fnName === "atomic_release_paypal_order");
    expect(releaseCall).toBeDefined();
    expect(releaseCall.params).toEqual({
      p_order_id: "ORD_PHASE2_001",
      p_new_status: "CREATED",
    });
    expect(db.paypal_payments.get("ORD_PHASE2_001").status).toBe("CREATED");
    expect(db.users.get(USER_ID).credits).toBe(100);
  });

  it("propaga { data: { success: false, message }, error: null } como 400 y libera el lock", async () => {
    const { supabase, rpcCalls } = createTransactionalSupabaseMock({
      initialCredits: 100,
      userId: USER_ID,
    });
    const fakePayPal = createFakePayPalService({ amount: "20.00", userId: USER_ID });
    const auditMock = { logEvent: jest.fn(async () => ({ ok: true })) };
    const gateway = new AuditedPaymentGatewayDecorator(
      new PayPalGatewayStrategy({ paypalService: fakePayPal }),
      auditMock
    );
    const processor = new PayPalPaymentProcessor({
      gateway,
      supabaseClient: supabase,
      auditLogService: auditMock,
    });
    const control = new control_RecargarSaldoPayPal({
      gateway,
      processor,
      supabaseClient: supabase,
      auditLogService: auditMock,
    });

    await control.ejecutarCrearOrden(20, USER_ID);

    const origImpl = supabase.rpc.getMockImplementation();
    supabase.rpc.mockImplementation(async (fnName, params) => {
      if (fnName === "atomic_settle_paypal_order") {
        rpcCalls.push({ fnName, params });
        return {
          data: { success: false, message: "Parámetros inválidos para liquidación PayPal." },
          error: null,
        };
      }
      return origImpl(fnName, params);
    });

    await expect(control.ejecutarCapturaOrden("ORD_PHASE2_001", USER_ID)).rejects.toMatchObject({
      statusCode: 400,
      code: "PAYPAL_SETTLE_REJECTED",
    });

    expect(rpcCalls.some((c) => c.fnName === "atomic_release_paypal_order")).toBe(true);
  });

  it("propaga { data: null, error } de atomic_claim_paypal_order sin silenciarlo", async () => {
    const { supabase } = createTransactionalSupabaseMock({ userId: USER_ID });
    const fakePayPal = createFakePayPalService({ amount: "20.00", userId: USER_ID });
    const auditMock = { logEvent: jest.fn(async () => ({ ok: true })) };
    const gateway = new AuditedPaymentGatewayDecorator(
      new PayPalGatewayStrategy({ paypalService: fakePayPal }),
      auditMock
    );
    const processor = new PayPalPaymentProcessor({
      gateway,
      supabaseClient: supabase,
      auditLogService: auditMock,
    });

    supabase.rpc.mockResolvedValueOnce({
      data: null,
      error: { code: "08006", message: "connection failure" },
    });

    await expect(
      processor.settlePayment({ orderId: "ORD_CONN_ERR", userId: USER_ID, captureSource: "FRONTEND" })
    ).rejects.toMatchObject({
      statusCode: 500,
      code: "08006",
      message: expect.stringMatching(/atomic_claim_paypal_order/),
    });
  });
});
