"use client";

import { useEffect } from "react";
import { usePathname } from "next/navigation";
import { X, LogIn, Compass } from "lucide-react";
import { useAuth } from "@/context/AuthContext";
import { useLanguage } from "@/context/LanguageContext";

/**
 * GuestAuthModal — cartel modal global que se muestra cuando un invitado
 * (modo solo lectura) intenta ejecutar una acción protegida. Preserva la ruta
 * actual vía `?returnTo=` y respeta `prefers-reduced-motion`.
 */
export function GuestAuthModal() {
  const { guestPromptReason, closeGuestAuthPrompt, requestLoginFromGuest } = useAuth();
  const { t } = useLanguage();
  const pathname = usePathname();

  const open = guestPromptReason !== null;

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") closeGuestAuthPrompt();
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [open, closeGuestAuthPrompt]);

  if (!open) return null;

  const reason = guestPromptReason ? t(guestPromptReason) : t("guest.reason.generic");

  return (
    <div
      className="fixed inset-0 z-[100] flex items-center justify-center p-4"
      role="dialog"
      aria-modal="true"
      aria-label={t("guest.modal.title")}
    >
      {/* Backdrop con blur */}
      <div
        className="absolute inset-0 bg-black/70 backdrop-blur-md motion-reduce:backdrop-blur-none"
        onClick={closeGuestAuthPrompt}
        aria-hidden="true"
      />

      {/* Panel */}
      <div className="relative w-full max-w-md border border-white/10 bg-[#0f0f12]/95 p-8 shadow-[0_0_60px_rgba(0,0,0,0.85)] motion-reduce:transition-none">
        <div className="absolute top-0 left-0 right-0 h-[2px] bg-gradient-to-r from-transparent via-[var(--accent-cyan)] to-transparent opacity-80" />

        <button
          type="button"
          onClick={closeGuestAuthPrompt}
          aria-label={t("guest.modal.close")}
          className="absolute top-3 right-3 flex h-8 w-8 items-center justify-center border border-white/10 text-white/50 transition-colors hover:border-[var(--accent-cyan)] hover:text-[var(--accent-cyan)]"
        >
          <X className="h-4 w-4" />
        </button>

        <div className="mb-4 flex items-center gap-2">
          <span className="mono inline-flex items-center gap-1.5 border border-[var(--accent-amber)]/40 bg-[var(--accent-amber)]/10 px-2 py-1 text-[9px] font-bold uppercase tracking-widest text-[var(--accent-amber)]">
            {t("guest.badge.readonly")}
          </span>
        </div>

        <h2 className="pixel-clean text-lg font-bold uppercase tracking-widest text-white">
          {t("guest.modal.title")}
        </h2>
        <p className="mono mt-3 text-[11px] leading-relaxed uppercase tracking-wide text-white/60">
          {reason}
        </p>

        <div className="mt-7 flex flex-col gap-3">
          <button
            type="button"
            onClick={() => requestLoginFromGuest(pathname)}
            className="btn-cyber flex w-full items-center justify-center gap-2 py-3 text-[10px] font-black uppercase tracking-widest"
          >
            <LogIn className="h-4 w-4" />
            {t("guest.modal.createAccount")}
          </button>
          <button
            type="button"
            onClick={closeGuestAuthPrompt}
            className="mono flex w-full items-center justify-center gap-2 border border-white/15 bg-white/[0.03] py-3 text-[10px] font-bold uppercase tracking-widest text-white/70 transition-colors hover:border-white/40 hover:text-white"
          >
            <Compass className="h-4 w-4" />
            {t("guest.modal.keepExploring")}
          </button>
        </div>
      </div>
    </div>
  );
}
