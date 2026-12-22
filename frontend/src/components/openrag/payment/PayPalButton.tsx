"use client";

import { useEffect, useRef, useState } from "react";
import { toast } from "sonner";
import { paypalService } from "@/services/paypalService";
import { ApiRequestError } from "@/services";
import { useLanguage } from "@/context/LanguageContext";

const CLIENT_ID = process.env.NEXT_PUBLIC_PAYPAL_CLIENT_ID || "";
const IS_CONFIGURED = Boolean(CLIENT_ID);

let scriptLoaded = false;
let scriptLoading: Promise<void> | null = null;

function loadPayPalScript(): Promise<void> {
  if (scriptLoaded) return Promise.resolve();
  if (scriptLoading) return scriptLoading;

  scriptLoading = new Promise<void>((resolve, reject) => {
    if (typeof document === "undefined") {
      reject(new Error("document no disponible"));
      return;
    }

    const existing = document.querySelector('script[data-paypal-sdk="true"]');
    if (existing) {
      scriptLoaded = true;
      resolve();
      return;
    }

    const script = document.createElement("script");
    // URL canónica del SDK: el entorno (live/sandbox) lo determina el client-id,
    // no la URL. Con un client-id de sandbox, PayPal usa automáticamente sandbox.
    script.src = `https://www.paypal.com/sdk/js?client-id=${encodeURIComponent(
      CLIENT_ID
    )}&currency=USD&intent=capture`;
    script.setAttribute("data-paypal-sdk", "true");
    script.async = true;
    script.onload = () => {
      scriptLoaded = true;
      resolve();
    };
    script.onerror = () => {
      scriptLoading = null;
      reject(new Error("No se pudo cargar el SDK de PayPal"));
    };
    document.body.appendChild(script);
  });

  return scriptLoading;
}

interface PayPalButtonProps {
  amount: number;
  onSuccess: (capturedAmount: number) => void;
}

export function PayPalButton({ amount, onSuccess }: PayPalButtonProps) {
  const { t } = useLanguage();
  const containerRef = useRef<HTMLDivElement>(null);
  const [error, setError] = useState<string | null>(null);

  // Refs para que los botones se rendericen una sola vez sin re-render innecesario.
  const amountRef = useRef(amount);
  const onSuccessRef = useRef(onSuccess);
  const authRequiredRef = useRef(false);
  useEffect(() => {
    amountRef.current = amount;
    onSuccessRef.current = onSuccess;
  }, [amount, onSuccess]);

  useEffect(() => {
    let cancelled = false;
    if (!IS_CONFIGURED) return;

    loadPayPalScript()
      .then(() => {
        if (cancelled || !containerRef.current) return;

        const paypal = (window as unknown as { paypal?: any }).paypal;
        if (!paypal?.Buttons) {
          setError(t("payment.paypalUnavailable"));
          return;
        }

        containerRef.current.innerHTML = "";

        paypal
          .Buttons({
            style: { layout: "vertical", color: "gold", shape: "rect", label: "paypal" },
            createOrder: async () => {
              try {
                const res = await paypalService.createOrder(amountRef.current);
                return res.data.id;
              } catch (err) {
                if (
                  err instanceof ApiRequestError &&
                  (err.statusCode === 401 || err.statusCode === 403)
                ) {
                  authRequiredRef.current = true;
                }
                throw err;
              }
            },
            onApprove: async (data: { orderID: string }) => {
              try {
                const res = await paypalService.captureOrder(data.orderID);
                onSuccessRef.current(res.data.capturedAmount);
              } catch (err) {
                if (
                  err instanceof ApiRequestError &&
                  (err.statusCode === 401 || err.statusCode === 403)
                ) {
                  toast.error(t("payment.paypalLoginRequired"));
                } else {
                  toast.error(t("payment.paypalUnavailable"));
                }
                throw err;
              }
            },
            onError: (err: unknown) => {
              console.error("[PayPal] error al procesar el pago:", err);
              if (authRequiredRef.current) {
                authRequiredRef.current = false;
                toast.error(t("payment.paypalLoginRequired"));
              } else {
                toast.error(t("payment.paypalUnavailable"));
              }
            },
            onCancel: () => {
              // El usuario cerró la ventana de PayPal sin pagar.
            },
          })
          .render(containerRef.current)
          .catch(() => {
            setError(t("payment.paypalUnavailable"));
          });
      })
      .catch(() => {
        if (!cancelled) setError(t("payment.paypalUnavailable"));
      });

    return () => {
      cancelled = true;
    };
  }, []);

  if (!IS_CONFIGURED || error) {
    return (
      <div className="mono rounded-lg border border-[#ffb800]/30 bg-[#16130b] p-4 text-center text-xs text-[#ffb800]/90">
        {error || t("payment.paypalUnavailable")}
      </div>
    );
  }

  return <div ref={containerRef} className="min-h-[150px]" />;
}
