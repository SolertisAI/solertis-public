/**
 * SOLERTIS — PayPal service.
 *
 * Habla con el backend Express (POST /api/paypal/*). El backend es el único
 * que conoce el Client Secret; aquí solo viajan el monto y el orderId.
 */

import { apiRequest, generateIdempotencyKey } from "./apiClient";

export interface PayPalCreateOrderResponse {
  data: { id: string; status: string };
}

export interface PayPalCaptureResponse {
  data: {
    success: boolean;
    alreadyCaptured?: boolean;
    capturedAmount: number;
    badgeType?: string | null;
    badgeAwarded?: boolean;
    transaction?: unknown;
  };
}

export const paypalService = {
  /** Crea una orden de captura en PayPal (intent=CAPTURE). */
  async createOrder(amount: number): Promise<PayPalCreateOrderResponse> {
    return apiRequest("/paypal/create-order", {
      method: "POST",
      body: { amount },
    });
  },

  /** Captura la orden aprobada y acredita créditos + insignia en el backend. */
  async captureOrder(
    orderId: string,
    idempotencyKey?: string,
  ): Promise<PayPalCaptureResponse> {
    return apiRequest("/paypal/capture-order", {
      method: "POST",
      body: { orderId },
      headers: {
        "X-Idempotency-Key": idempotencyKey ?? generateIdempotencyKey(),
      },
    });
  },
};
