"use client";

import { useState } from "react";
import {
  ArrowLeft,
  Wallet,
  Lock,
  Gift,
  ShieldCheck,
} from "lucide-react";
import { toast } from "sonner";
import type { UserProfile } from "@/data/profile";
import { PayPalButton } from "./payment/PayPalButton";
import { useLanguage } from "@/context/LanguageContext";

interface PaymentGatewayPageProps {
  profile: UserProfile;
  initialMode?: string;
  initialAmount?: string;
  initialTier?: string;
  onBack: () => void;
  onPaymentSuccess: (newCredits: number) => void;
}

const PRESET_AMOUNTS = [10, 20, 50, 100];

export function PaymentGatewayPage({
  profile,
  initialMode = "deposit",
  initialAmount = "",
  initialTier = "",
  onBack,
  onPaymentSuccess,
}: PaymentGatewayPageProps) {
  const { t } = useLanguage();
  const isDonationMode = initialMode === "donation" || initialTier !== "";
  const [amount, setAmount] = useState(
    initialAmount || (isDonationMode ? "20" : "20")
  );

  const amountNum = Number(amount);
  const isValidAmount = Number.isFinite(amountNum) && amountNum >= 5 && amountNum <= 1_000_000;

  return (
    <div
      className="min-h-screen bg-[var(--bg-deep)]"
      data-clarity-mask="true"
    >
      {/* Top stripe */}
      <div
        className="h-1 w-full"
        style={{
          background:
            "linear-gradient(90deg, transparent, var(--accent-green), transparent)",
        }}
      />

      {/* Top nav bar */}
      <div className="sticky top-0 z-50 border-b border-white/5 bg-[#050506]/85 backdrop-blur-xl">
        <div className="mx-auto flex max-w-[1400px] items-center justify-between px-4 py-3 md:px-8">
          <div className="pixel-clean text-xl tracking-tighter text-white md:text-2xl">
            OPEN RAG{" "}
            <span className="mono ml-2 text-[10px] font-bold uppercase tracking-widest text-[var(--accent-green)]">
              {isDonationMode ? ">> DONATION_VAULT" : ">> SECURE_VAULT"}
            </span>
          </div>
          <button
            onClick={onBack}
            data-clarity-label="btn-back-from-payment"
            className="mono flex items-center gap-2 border border-white/10 bg-black/40 px-3 py-2 text-[10px] font-bold uppercase tracking-widest text-white/60 transition-all hover:border-[var(--accent-green)] hover:text-[var(--accent-green)]"
          >
            <ArrowLeft className="h-4 w-4" /> {t("payment.back")}
          </button>
        </div>
      </div>

      {/* Background dot grid */}
      <div className="dot-background pointer-events-none fixed inset-0 opacity-20" />

      <main className="relative z-10 mx-auto max-w-5xl px-4 py-12 md:px-8">
        {/* BANNER ENCABEZADO DE DONACIÓN */}
        {isDonationMode && (
          <div className="mb-8 rounded-xl border border-[#00ff9d]/30 bg-[#00ff9d]/[0.05] p-6 backdrop-blur-md">
            <div className="mb-2 flex items-center gap-3">
              <Gift className="h-5 w-5 text-[#00ff9d]" />
              <span className="mono text-xs font-extrabold uppercase tracking-widest text-[#00ff9d]">
                {t("payment.donationBannerTitle")}
              </span>
            </div>
            <h2 className="title-friendly text-2xl font-bold text-white">
              {t("payment.donationBadge")} &ldquo;{initialTier || t("payment.contributor")}&rdquo;
            </h2>
            <p className="mono mt-1 text-xs text-white/70">
              {t("payment.donationFixedAmount")}{" "}
              <strong className="text-[#00ff9d]">${amount || "20"} USD</strong>.{" "}
              {t("payment.amountLockedInfo")}.
            </p>
          </div>
        )}

        <div className="flex flex-col gap-12 lg:flex-row">
          {/* === LEFT COLUMN: Balance + Security info === */}
          <div className="flex w-full flex-col gap-8 lg:w-5/12">
            {/* Balance */}
            <div>
              <h2 className="mb-2 flex items-center gap-2 text-[10px] font-bold uppercase tracking-widest text-white/50">
                <Wallet className="h-4 w-4 text-[var(--accent-green)]" />
                {t("payment.currentBalance")}
              </h2>
              <div className="mono text-5xl font-black tracking-tighter text-white drop-shadow-[0_0_10px_rgba(255,255,255,0.1)]">
                ${Math.floor(profile.credits)}
                <span className="text-[var(--accent-green)]">
                  .{(profile.credits % 1).toFixed(2).slice(2)}
                </span>
              </div>
              <p className="mono mt-2 text-[9px] uppercase text-white/30">
                {profile.username || t("payment.anonymousDonor")} · {t("payment.fundsRegistered")}
              </p>
            </div>

            {/* Security & PayPal guarantee card */}
            <div className="rounded-xl border border-[#0070ba]/30 bg-[#0a1220]/80 p-6">
              <div className="mb-3 flex items-center gap-3">
                <div className="flex h-10 w-10 items-center justify-center rounded-lg border border-[#0070ba]/40 bg-[#0070ba]/15 text-[#38bdf8]">
                  <ShieldCheck className="h-5 w-5" />
                </div>
                <div>
                  <h3 className="mono text-xs font-bold uppercase tracking-widest text-white">
                    PayPal Checkout
                  </h3>
                  <p className="mono text-[10px] text-[#38bdf8]">
                    TLS 1.3 · Server-Side Verification
                  </p>
                </div>
              </div>
              <p className="mono text-xs leading-relaxed text-white/60">
                {t("payment.paypalDesc")}
              </p>
            </div>

            <div className="mono mt-2 flex items-center gap-3 text-[10px] uppercase text-white/30">
              <Lock className="h-3 w-3 text-[var(--accent-green)]" />
              {t("payment.encryptedConnection")}
            </div>
          </div>

          {/* === RIGHT COLUMN: Amount + PayPal Checkout === */}
          <div className="flex w-full flex-col justify-center lg:w-7/12">
            <div className="mb-6">
              <h1 className="mb-2 text-3xl font-extrabold uppercase tracking-tight text-white md:text-4xl">
                {isDonationMode ? t("payment.processDonation") : t("payment.addFunds")}
              </h1>
              <p className="mono text-sm text-[var(--accent-green)] opacity-70">
                {isDonationMode
                  ? t("payment.selectMethodDesc")
                  : t("payment.injectFundsDesc")}
              </p>
            </div>

            {/* Monto */}
            <div className="mb-6">
              <label className="mb-2 flex items-center justify-between text-[10px] font-bold uppercase tracking-widest text-white/50">
                <span>
                  {isDonationMode
                    ? t("payment.fixedDonationAmount")
                    : t("payment.transferAmount")}
                </span>
                {isDonationMode && (
                  <span className="mono flex items-center gap-1 text-[10px] text-[#ffb800]">
                    <Lock className="h-3 w-3" /> {t("payment.amountLocked")}
                  </span>
                )}
              </label>
              <div
                className={`flex items-center gap-3 rounded-sm border p-4 transition-all ${
                  isDonationMode
                    ? "cursor-not-allowed border-[#ffb800]/50 bg-[#16130b] opacity-90"
                    : "border-[var(--accent-green)]/30 bg-black/60 focus-within:border-[var(--accent-green)]"
                }`}
              >
                <span className="text-xl font-bold text-[var(--accent-green)]">$</span>
                <input
                  type="number"
                  min="5"
                  max="1000000"
                  step="1"
                  value={amount}
                  onChange={(e) => !isDonationMode && setAmount(e.target.value)}
                  readOnly={isDonationMode}
                  disabled={isDonationMode}
                  placeholder="20.00"
                  className="mono w-full bg-transparent text-2xl font-black text-[var(--accent-green)] outline-none placeholder:text-white/20 disabled:cursor-not-allowed"
                />
                <span className="mono text-xs uppercase text-white/30">USD</span>
              </div>

              {!isDonationMode && (
                <div className="mt-3 flex flex-wrap gap-2">
                  {PRESET_AMOUNTS.map((preset) => (
                    <button
                      key={preset}
                      type="button"
                      onClick={() => setAmount(String(preset))}
                      className={`mono rounded border px-3 py-1.5 text-xs font-bold transition-all ${
                        amountNum === preset
                          ? "border-[var(--accent-green)] bg-[var(--accent-green)]/15 text-[var(--accent-green)]"
                          : "border-white/10 bg-black/40 text-white/60 hover:border-white/30 hover:text-white"
                      }`}
                    >
                      ${preset} USD
                    </button>
                  ))}
                </div>
              )}

              {isDonationMode && (
                <p className="mono mt-2 text-[10px] text-[#ffb800]/80">
                  * {t("payment.amountLockedInfo")} &ldquo;
                  {initialTier || t("payment.contributor")}&rdquo;.
                </p>
              )}
            </div>

            {/* PAYPAL (ÚNICO MÉTODO DE PAGO ACTIVO) */}
            <div className="flex flex-col gap-6 rounded-xl border border-[#0070ba]/30 bg-[#0a1220] p-8">
              <div className="flex items-center gap-3">
                <div className="flex h-12 w-12 items-center justify-center rounded-lg border border-[#0070ba]/30 bg-[#0070ba]/10 text-[#0070ba]">
                  <Wallet className="h-6 w-6" />
                </div>
                <div>
                  <h3 className="title-friendly text-xl font-bold text-white">
                    PayPal (${isValidAmount ? amountNum.toFixed(2) : "0.00"} USD)
                  </h3>
                  <span className="mono text-xs text-[#38bdf8]">
                    [ PAGO REAL SEGURO ]
                  </span>
                </div>
              </div>

              {isValidAmount ? (
                <PayPalButton
                  amount={amountNum}
                  onSuccess={(capturedAmount) => {
                    toast.success(t("payment.paypalSuccess"));
                    onPaymentSuccess((profile.credits || 0) + capturedAmount);
                  }}
                />
              ) : (
                <div className="mono rounded-lg border border-[#ffb800]/30 bg-[#16130b] p-4 text-center text-xs text-[#ffb800]/90">
                  Ingresa un monto mínimo de $5 USD para habilitar el botón de PayPal.
                </div>
              )}
            </div>
          </div>
        </div>
      </main>
    </div>
  );
}
