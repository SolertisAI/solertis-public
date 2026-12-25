"use client";

import { useState, useEffect } from "react";
import Link from "next/link";
import {
  ArrowLeft,
  Award,
  Crown,
  Gift,
  Coins,
  ShieldCheck,
  Zap,
  Sparkles,
  HelpCircle,
  AlertCircle,
  CheckCircle2,
  Lock,
  Wallet,
  Clock,
} from "lucide-react";
import { ClarityTracker } from "@/components/landing/ClarityTracker";
import { Footer } from "@/components/openrag/Footer";
import { useLanguage } from "@/context/LanguageContext";
import { LanguageToggle } from "@/components/ui/LanguageToggle";
import { renderTextWithStrong } from "@/lib/renderTextWithStrong";

export default function EarlyAdopterPage() {
  const { t } = useLanguage();
  // Estado para la cuenta atrás de 6 meses (180 días)
  const [timeLeft, setTimeLeft] = useState<{
    days: number;
    hours: number;
    minutes: number;
    seconds: number;
  }>({
    days: 180,
    hours: 0,
    minutes: 0,
    seconds: 0,
  });

  useEffect(() => {
    // Clave local para persistir el timestamp de inicio de la fase de 6 meses (180 días)
    const STORAGE_KEY = "solertis_early_adopter_target_v2";
    let targetTime: number;

    const stored = typeof window !== "undefined" ? localStorage.getItem(STORAGE_KEY) : null;
    if (stored) {
      targetTime = parseInt(stored, 10);
    } else {
      // 180 días en milisegundos (6 meses)
      targetTime = Date.now() + 180 * 24 * 60 * 60 * 1000;
      if (typeof window !== "undefined") {
        localStorage.setItem(STORAGE_KEY, targetTime.toString());
      }
    }

    const updateCountdown = () => {
      const now = Date.now();
      const difference = targetTime - now;

      if (difference <= 0) {
        setTimeLeft({ days: 0, hours: 0, minutes: 0, seconds: 0 });
        return;
      }

      const days = Math.floor(difference / (1000 * 60 * 60 * 24));
      const hours = Math.floor((difference % (1000 * 60 * 60 * 24)) / (1000 * 60 * 60));
      const minutes = Math.floor((difference % (1000 * 60 * 60)) / (1000 * 60));
      const seconds = Math.floor((difference % (1000 * 60)) / 1000);

      setTimeLeft({ days, hours, minutes, seconds });
    };

    updateCountdown();
    const interval = setInterval(updateCountdown, 1000);

    return () => clearInterval(interval);
  }, []);

  return (
    <div
      className="min-h-screen bg-[#050506]"
      style={{ backgroundColor: "#050506", color: "#e0e0e0" }}
      data-clarity-unmask="true"
    >
      {/* Tracker de Microsoft Clarity habilitado en esta página */}
      <ClarityTracker />

      {/* HEADER DE NAVEGACIÓN */}
      <header className="sticky top-0 z-50 border-b border-white/10 bg-[#070709]/90 backdrop-blur-md px-4 sm:px-8 py-4">
        <div className="mx-auto flex max-w-[1440px] items-center justify-between">
          <Link
            href="/"
            data-clarity-label="btn-volver-inicio"
            className="inline-flex items-center gap-2 mono text-xs sm:text-sm font-bold uppercase tracking-widest text-[#00f2ff] hover:text-white transition-colors"
          >
            <ArrowLeft className="h-4 w-4" />
            {t("ea.backToNetwork")}
          </Link>

          <div className="flex items-center gap-2">
            <div className="flex items-center gap-2 border border-[#00f2ff]/30 bg-[#00f2ff]/[0.05] px-3 py-1 rounded-full">
              <span className="pulse-dot h-2 w-2 rounded-full bg-[#00f2ff]" />
              <span className="mono text-[10px] font-extrabold uppercase tracking-widest text-[#00f2ff]">
                {t("ea.badge")}
              </span>
            </div>
            <LanguageToggle />
          </div>
        </div>
      </header>

      {/* HERO SECTION */}
      <section className="relative border-b border-white/5 bg-[#0a0a0e] py-16 md:py-24">
        <div className="dot-background absolute inset-0 opacity-40" />
        <div className="scanlines absolute inset-0 pointer-events-none" />
        <div className="relative mx-auto max-w-[1440px] px-4 sm:px-6 md:px-8 lg:px-12 text-center">
          <div className="mb-6 inline-flex items-center gap-2 border border-[#00ff9d]/40 bg-[#00ff9d]/[0.06] px-5 py-2 rounded-full backdrop-blur-md">
            <Gift className="h-4 w-4 text-[#00ff9d]" />
            <span className="mono text-xs font-extrabold uppercase tracking-widest text-[#00ff9d]">
              {t("ea.hero.badge")}
            </span>
          </div>

          <h1
            data-clarity-label="early-adopter-title"
            className="title-friendly mt-2 text-4xl sm:text-5xl md:text-6xl lg:text-7xl font-extrabold text-white tracking-tight leading-tight"
          >
            {t("ea.hero.title1")}<span className="text-[#00f2ff]">{t("ea.hero.titleHighlight")}</span>
          </h1>

          {/* WIDGET DE CUENTA ATRÁS DE 6 MESES (JUSTO ABAJO DEL TÍTULO) */}
          <div
            data-clarity-label="early-adopter-countdown"
            className="mx-auto mt-8 max-w-2xl rounded-2xl border border-[#00f2ff]/30 bg-[#07090e]/90 p-5 sm:p-6 shadow-[0_0_35px_rgba(0,242,255,0.18)] backdrop-blur-md"
          >
            <div className="flex items-center justify-center gap-2 mb-4">
              <Clock className="h-5 w-5 text-[#00f2ff] animate-pulse" />
              <span className="mono text-xs font-extrabold uppercase tracking-widest text-[#00f2ff]">
                {t("ea.hero.countdownLabel")}
              </span>
            </div>

            <div className="grid grid-cols-4 gap-2 sm:gap-4 text-center">
              {/* DÍAS */}
              <div className="rounded-xl border border-white/10 bg-black/60 p-3 sm:p-4">
                <span className="mono text-2xl sm:text-4xl font-extrabold text-white block">
                  {String(timeLeft.days).padStart(2, "0")}
                </span>
                <span className="mono text-[10px] sm:text-xs font-bold uppercase tracking-wider text-white/50 mt-1 block">
                  {t("ea.hero.days")}
                </span>
              </div>

              {/* HORAS */}
              <div className="rounded-xl border border-[#00f2ff]/30 bg-[#00f2ff]/[0.05] p-3 sm:p-4">
                <span className="mono text-2xl sm:text-4xl font-extrabold text-[#00f2ff] block">
                  {String(timeLeft.hours).padStart(2, "0")}
                </span>
                <span className="mono text-[10px] sm:text-xs font-bold uppercase tracking-wider text-[#00f2ff]/70 mt-1 block">
                  {t("ea.hero.hours")}
                </span>
              </div>

              {/* MINUTOS */}
              <div className="rounded-xl border border-[#00ff9d]/30 bg-[#00ff9d]/[0.05] p-3 sm:p-4">
                <span className="mono text-2xl sm:text-4xl font-extrabold text-[#00ff9d] block">
                  {String(timeLeft.minutes).padStart(2, "0")}
                </span>
                <span className="mono text-[10px] sm:text-xs font-bold uppercase tracking-wider text-[#00ff9d]/70 mt-1 block">
                  {t("ea.hero.minutes")}
                </span>
              </div>

              {/* SEGUNDOS */}
              <div className="rounded-xl border border-[#ffb800]/30 bg-[#ffb800]/[0.05] p-3 sm:p-4">
                <span className="mono text-2xl sm:text-4xl font-extrabold text-[#ffb800] block">
                  {String(timeLeft.seconds).padStart(2, "0")}
                </span>
                <span className="mono text-[10px] sm:text-xs font-bold uppercase tracking-wider text-[#ffb800]/70 mt-1 block">
                  {t("ea.hero.seconds")}
                </span>
              </div>
            </div>
          </div>

          <p className="mono mx-auto mt-8 max-w-3xl text-sm md:text-base lg:text-lg leading-relaxed text-white/80">
            {t("ea.hero.subtitle")}
          </p>
        </div>
      </section>

      {/* SECCIÓN DESTACADA: RECOMPENSA POR REGISTRO (100 MONEDAS GRATIS + INSIGNIA EARLY ADOPTER) */}
      <section
        data-clarity-label="section-recompensa-registro"
        className="relative border-b border-white/5 bg-gradient-to-b from-[#0a0a0f] via-[#0e1017] to-[#0a0a0e] py-12 md:py-16"
      >
        <div className="dot-background absolute inset-0 opacity-30" />
        <div className="relative mx-auto max-w-[1440px] px-4 sm:px-6 md:px-8 lg:px-12">
          <div className="rounded-2xl border border-[#00f2ff]/40 bg-gradient-to-r from-[#0d161a] via-[#0f0f18] to-[#0d161a] p-8 md:p-12 shadow-2xl backdrop-blur-md">
            <div className="flex flex-col md:flex-row items-center justify-between gap-8">
              <div className="max-w-3xl">
                <div className="mb-4 inline-flex items-center gap-2 rounded-full border border-[#00f2ff]/40 bg-[#00f2ff]/[0.08] px-4 py-1.5">
                  <Coins className="h-4 w-4 text-[#00f2ff]" />
                  <span className="mono text-xs font-extrabold uppercase tracking-widest text-[#00f2ff]">
                    {t("ea.registration.badge")}
                  </span>
                </div>

                <h2 className="title-friendly text-3xl sm:text-4xl font-extrabold text-white">
                  {t("ea.registration.title")}<span className="text-[#00f2ff]">{t("ea.registration.titleHighlight")}</span>
                </h2>

                <p className="mono mt-4 text-xs sm:text-sm md:text-base leading-relaxed text-white/80">
                  {renderTextWithStrong(t("ea.registration.desc"))}
                </p>
              </div>

                <div className="flex-shrink-0 text-center flex flex-col sm:flex-row md:flex-col gap-3">
                <div className="rounded-2xl border border-[#00ff9d]/50 bg-black/60 p-5 shadow-[0_0_25px_rgba(0,255,157,0.2)]">
                  <span className="mono text-xs uppercase tracking-widest text-white/50 block">{t("ea.registration.giftLabel")}</span>
                  <span className="title-friendly text-3xl sm:text-4xl font-black text-[#00ff9d] block mt-0.5">100</span>
                  <span className="mono text-[10px] font-bold text-[#00f2ff] uppercase block mt-0.5">{t("ea.registration.coinsLabel")}</span>
                </div>

                <div className="rounded-2xl border border-[#00f2ff]/50 bg-black/60 p-5 shadow-[0_0_25px_rgba(0,242,255,0.2)] flex items-center justify-center gap-3">
                  <Award className="h-6 w-6 text-[#00f2ff]" />
                  <div className="text-left">
                    <span className="mono text-[10px] font-extrabold uppercase tracking-widest text-[#00f2ff] block">{t("ea.registration.badgeLabel")}</span>
                    <span className="title-friendly text-sm font-bold text-white block">Early Adopter</span>
                  </div>
                </div>
              </div>
            </div>
          </div>
        </div>
      </section>

      {/* SECCIÓN 1: SISTEMA DE RECOMPENSAS POR MONTO FICTICIO (PLAZO 6 MESES) */}
      <section
        data-clarity-label="section-recompensas-monto"
        className="relative border-b border-white/5 py-16 md:py-24"
      >
        <div className="dot-background absolute inset-0 opacity-30" />
        <div className="relative mx-auto max-w-[1440px] px-4 sm:px-6 md:px-8 lg:px-12">
          <div className="mb-14 text-center">
            <span className="mono mb-3 inline-block text-xs font-bold uppercase tracking-widest text-[#00f2ff]">
              &gt;&gt; {t("ea.accum.badge").replace(">> ", "")}
            </span>
            <h2 className="title-friendly mt-2 text-3xl sm:text-4xl md:text-5xl font-bold text-white">
              {t("ea.accum.title")}
            </h2>
            <p className="mono mt-3 text-xs sm:text-sm md:text-base text-white/60 max-w-2xl mx-auto">
              {t("ea.accum.subtitle")}
            </p>
          </div>

          <div className="grid gap-8 sm:grid-cols-1 md:grid-cols-3">
            {/* INSIGNIA 1: EARLY ADOPTER */}
            <div
              data-clarity-label="card-badge-early-adopter"
              className="card-hover group relative flex flex-col justify-between border border-white/10 bg-[#0f0f14] p-8 rounded-xl transition-all hover:border-[#00f2ff]/60 shadow-xl"
            >
              <div>
                <div className="mb-6 flex items-center justify-between">
                  <div className="flex h-12 w-12 items-center justify-center rounded-lg border border-[#00f2ff]/30 bg-[#00f2ff]/10 text-[#00f2ff]">
                    <Award className="h-6 w-6" />
                  </div>
                  <span className="mono text-xs font-extrabold uppercase tracking-widest px-3 py-1 rounded bg-[#00f2ff]/10 text-[#00f2ff] border border-[#00f2ff]/30">
                    {t("ea.badge1.amount")}
                  </span>
                </div>

                <h3 className="title-friendly mb-2 text-xl md:text-2xl font-bold text-white">
                  {t("ea.badge1.title")}
                </h3>

                <p className="mono mb-4 text-xs font-bold uppercase tracking-wider text-[#00f2ff]">
                  {t("ea.badge1.requirement")}
                </p>

                <p className="mono text-xs sm:text-sm leading-relaxed text-white/70">
                  {t("ea.badge1.desc")}
                </p>
              </div>

              <div className="mt-8 border-t border-white/10 pt-4 bg-black/30 p-4 rounded-lg">
                <span className="mono text-xs font-bold uppercase tracking-widest text-[#00ff9d] flex items-center gap-2">
                  <CheckCircle2 className="h-4 w-4" />
                  {t("ea.badge1.benefit")}
                </span>
              </div>
            </div>

            {/* INSIGNIA 2: REY DE NODOS */}
            <div
              data-clarity-label="card-badge-rey-de-nodos"
              className="card-hover group relative flex flex-col justify-between border border-white/10 bg-[#0f0f14] p-8 rounded-xl transition-all hover:border-[#ffb800]/60 shadow-xl"
            >
              <div>
                <div className="mb-6 flex items-center justify-between">
                  <div className="flex h-12 w-12 items-center justify-center rounded-lg border border-[#ffb800]/30 bg-[#ffb800]/10 text-[#ffb800]">
                    <Crown className="h-6 w-6" />
                  </div>
                  <span className="mono text-xs font-extrabold uppercase tracking-widest px-3 py-1 rounded bg-[#ffb800]/10 text-[#ffb800] border border-[#ffb800]/30">
                    {t("ea.badge2.amount")}
                  </span>
                </div>

                <h3 className="title-friendly mb-2 text-xl md:text-2xl font-bold text-white">
                  {t("ea.badge2.title")}
                </h3>

                <p className="mono mb-4 text-xs font-bold uppercase tracking-wider text-[#ffb800]">
                  {t("ea.badge2.requirement")}
                </p>

                <p className="mono text-xs sm:text-sm leading-relaxed text-white/70">
                  {t("ea.badge2.desc")}
                </p>
              </div>

              <div className="mt-8 border-t border-white/10 pt-4 bg-black/30 p-4 rounded-lg">
                <span className="mono text-xs font-bold uppercase tracking-widest text-[#ffb800] flex items-center gap-2">
                  <CheckCircle2 className="h-4 w-4" />
                  {t("ea.badge2.benefit")}
                </span>
              </div>
            </div>

            {/* INSIGNIA 3: G.O.A.T */}
            <div
              data-clarity-label="card-badge-goat"
              className="card-hover group relative flex flex-col justify-between border border-[#ff2a6d]/40 bg-gradient-to-b from-[#1a0f16] to-[#0f0f14] p-8 rounded-xl transition-all hover:border-[#ff2a6d] shadow-2xl"
            >
              <div>
                <div className="mb-6 flex items-center justify-between">
                  <div className="flex h-12 w-12 items-center justify-center rounded-lg border border-[#ff2a6d]/40 bg-[#ff2a6d]/20 text-[#ff2a6d]">
                    <Sparkles className="h-6 w-6" />
                  </div>
                  <span className="mono text-xs font-extrabold uppercase tracking-widest px-3 py-1 rounded bg-[#ff2a6d]/20 text-[#ff2a6d] border border-[#ff2a6d]/40">
                    {t("ea.badge3.amount")}
                  </span>
                </div>

                <h3 className="title-friendly mb-2 text-xl md:text-2xl font-bold text-white">
                  {t("ea.badge3.title")}
                </h3>

                <p className="mono mb-4 text-xs font-bold uppercase tracking-wider text-[#ff2a6d]">
                  {t("ea.badge3.requirement")}
                </p>

                <p className="mono text-xs sm:text-sm leading-relaxed text-white/80">
                  {t("ea.badge3.desc")}
                </p>
              </div>

              <div className="mt-8 border-t border-[#ff2a6d]/30 pt-4 bg-black/50 p-4 rounded-lg border border-[#ff2a6d]/30">
                <span className="mono text-xs font-bold uppercase tracking-widest text-[#ff2a6d] flex items-center gap-2">
                  <Crown className="h-4 w-4" />
                  {t("ea.badge3.benefit")}
                </span>
              </div>
            </div>
          </div>
        </div>
      </section>

      {/* SECCIÓN 2: SISTEMA DE BENEFICIOS POR DONACIONES (PATREON, KO-FI & CAFECITO) */}
      <section
        data-clarity-label="section-beneficios-donaciones"
        className="relative border-b border-white/5 bg-[#08080c] py-16 md:py-24"
      >
        <div className="dot-background absolute inset-0 opacity-30" />
        <div className="relative mx-auto max-w-[1440px] px-4 sm:px-6 md:px-8 lg:px-12">
          <div className="mb-14 text-center">
            <span className="mono mb-3 inline-block text-xs font-bold uppercase tracking-widest text-[#00ff9d]">
              &gt;&gt; {t("ea.donations.badge").replace(">> ", "")}
            </span>
            <h2 className="title-friendly mt-2 text-3xl sm:text-4xl md:text-5xl font-bold text-white">
              {t("ea.donations.title")}
            </h2>
            <p className="mono mt-3 text-xs sm:text-sm md:text-base text-white/60 max-w-3xl mx-auto">
              {renderTextWithStrong(t("ea.donations.subtitle"))}
            </p>
          </div>

          <div className="grid gap-8 sm:grid-cols-1 md:grid-cols-3">
            {/* DONACIÓN 1: CONTRIBUIDOR */}
            <Link
              href="/payment?mode=donation&amount=20&tier=Contribuidor"
              data-clarity-label="card-donation-contribuidor"
              className="card-hover group relative flex flex-col justify-between border border-white/10 bg-[#0f0f14] p-8 rounded-xl transition-all hover:border-[#00ff9d]/60 shadow-xl cursor-pointer"
            >
              <div>
                <div className="mb-6 flex items-center justify-between">
                  <div className="flex h-12 w-12 items-center justify-center rounded-lg border border-[#00ff9d]/30 bg-[#00ff9d]/10 text-[#00ff9d]">
                    <Coins className="h-6 w-6" />
                  </div>
                  <span className="mono text-xs font-extrabold uppercase tracking-widest px-3 py-1 rounded bg-[#00ff9d]/10 text-[#00ff9d] border border-[#00ff9d]/30">
                    {t("ea.don1.amount")}
                  </span>
                </div>

                <h3 className="title-friendly mb-2 text-xl md:text-2xl font-bold text-white">
                  {t("ea.don1.title")}
                </h3>

                <p className="mono mb-2 text-xs font-bold uppercase tracking-wider text-[#00ff9d]">
                  {t("ea.don1.donation")}
                </p>

                <p className="mono text-xs font-bold text-[#00ff9d] mb-4">
                  {t("ea.don1.credit")}
                </p>

                <p className="mono text-xs sm:text-sm leading-relaxed text-white/70">
                  {t("ea.don1.desc")}
                </p>
              </div>

              <div className="mt-8 border-t border-white/10 pt-4 bg-black/30 p-4 rounded-lg">
                <span className="mono text-xs font-bold uppercase tracking-widest text-[#00ff9d] flex items-center gap-2">
                  <CheckCircle2 className="h-4 w-4" />
                  {t("ea.don1.benefit")}
                </span>
              </div>

              <span className="mt-4 flex w-full items-center justify-center gap-2 rounded-lg bg-[#00ff9d] py-3 mono text-sm font-black uppercase tracking-widest text-black shadow-[0_0_20px_rgba(0,255,157,0.35)] transition-colors group-hover:bg-white">
                <Zap className="h-4 w-4" />
                {t("ea.donations.donateCta")}
              </span>
            </Link>

            {/* DONACIÓN 2: INVERSOR */}
            <Link
              href="/payment?mode=donation&amount=50&tier=Inversor"
              data-clarity-label="card-donation-inversor"
              className="card-hover group relative flex flex-col justify-between border border-white/10 bg-[#0f0f14] p-8 rounded-xl transition-all hover:border-[#8b5cf6]/60 shadow-xl cursor-pointer"
            >
              <div>
                <div className="mb-6 flex items-center justify-between">
                  <div className="flex h-12 w-12 items-center justify-center rounded-lg border border-[#8b5cf6]/30 bg-[#8b5cf6]/10 text-[#8b5cf6]">
                    <Zap className="h-6 w-6" />
                  </div>
                  <span className="mono text-xs font-extrabold uppercase tracking-widest px-3 py-1 rounded bg-[#8b5cf6]/10 text-[#8b5cf6] border border-[#8b5cf6]/30">
                    {t("ea.don2.amount")}
                  </span>
                </div>

                <h3 className="title-friendly mb-2 text-xl md:text-2xl font-bold text-white">
                  {t("ea.don2.title")}
                </h3>

                <p className="mono mb-2 text-xs font-bold uppercase tracking-wider text-[#8b5cf6]">
                  {t("ea.don2.donation")}
                </p>

                <p className="mono text-xs font-bold text-[#00ff9d] mb-4">
                  {t("ea.don2.credit")}
                </p>

                <p className="mono text-xs sm:text-sm leading-relaxed text-white/70">
                  {t("ea.don2.desc")}
                </p>
              </div>

              <div className="mt-8 border-t border-white/10 pt-4 bg-black/30 p-4 rounded-lg">
                <span className="mono text-xs font-bold uppercase tracking-widest text-[#8b5cf6] flex items-center gap-2">
                  <CheckCircle2 className="h-4 w-4" />
                  {t("ea.don2.benefit")}
                </span>
              </div>

              <span className="mt-4 flex w-full items-center justify-center gap-2 rounded-lg bg-[#8b5cf6] py-3 mono text-sm font-black uppercase tracking-widest text-white shadow-[0_0_20px_rgba(139,92,246,0.35)] transition-colors group-hover:bg-white group-hover:text-black">
                <Zap className="h-4 w-4" />
                {t("ea.donations.donateCta")}
              </span>
            </Link>

            {/* DONACIÓN 3: DIGNATARIO */}
            <Link
              href="/payment?mode=donation&amount=300&tier=Dignatario"
              data-clarity-label="card-donation-dignatario"
              className="card-hover group relative flex flex-col justify-between border border-[#00f2ff]/40 bg-gradient-to-b from-[#0f171a] to-[#0f0f14] p-8 rounded-xl transition-all hover:border-[#00f2ff] shadow-2xl cursor-pointer"
            >
              <div>
                <div className="mb-6 flex items-center justify-between">
                  <div className="flex h-12 w-12 items-center justify-center rounded-lg border border-[#00f2ff]/40 bg-[#00f2ff]/20 text-[#00f2ff]">
                    <ShieldCheck className="h-6 w-6" />
                  </div>
                  <span className="mono text-xs font-extrabold uppercase tracking-widest px-3 py-1 rounded bg-[#00f2ff]/20 text-[#00f2ff] border border-[#00f2ff]/40">
                    {t("ea.don3.amount")}
                  </span>
                </div>

                <h3 className="title-friendly mb-2 text-xl md:text-2xl font-bold text-white">
                  {t("ea.don3.title")}
                </h3>

                <p className="mono mb-2 text-xs font-bold uppercase tracking-wider text-[#00f2ff]">
                  {t("ea.don3.donation")}
                </p>

                <p className="mono text-xs font-bold text-[#00ff9d] mb-4">
                  {t("ea.don3.credit")}
                </p>

                <p className="mono text-xs sm:text-sm leading-relaxed text-white/80">
                  {t("ea.don3.desc")}
                </p>
              </div>

              <div className="mt-8 border-t border-[#00f2ff]/30 pt-4 bg-black/50 p-4 rounded-lg border border-[#00f2ff]/30">
                <span className="mono text-xs font-bold uppercase tracking-widest text-[#00f2ff] flex items-center gap-2">
                  <Crown className="h-4 w-4" />
                  {t("ea.don3.benefit")}
                </span>
              </div>

              <span className="mt-4 flex w-full items-center justify-center gap-2 rounded-lg bg-[#00f2ff] py-3 mono text-sm font-black uppercase tracking-widest text-black shadow-[0_0_20px_rgba(0,242,255,0.35)] transition-colors group-hover:bg-white">
                <Zap className="h-4 w-4" />
                {t("ea.donations.donateCta")}
              </span>
            </Link>
          </div>
        </div>
      </section>

      {/* SECCIÓN 3: PREGUNTAS FRECUENTES (FAQ) CON RESALTADO EN NO CONVERTIBILIDAD */}
      <section
        data-clarity-label="section-faq"
        className="relative border-b border-white/5 bg-gradient-to-b from-[#08080c] via-[#0d0f17] to-[#08080c] py-16 md:py-24"
      >
        <div className="dot-background absolute inset-0 opacity-20" />
        <div className="relative mx-auto max-w-[1440px] px-4 sm:px-6 md:px-8 lg:px-12">
          <div className="flex flex-col sm:flex-row items-start sm:items-center justify-between gap-4 mb-8">
            <div className="flex items-center gap-3">
              <div className="flex h-10 w-10 items-center justify-center rounded-lg bg-[#00f2ff]/10 text-[#00f2ff] border border-[#00f2ff]/30">
                <HelpCircle className="h-6 w-6 text-[#00f2ff]" />
              </div>
              <div>
                <h2 className="title-friendly text-2xl sm:text-3xl font-extrabold text-white">
                  {t("ea.faq.title")}
                </h2>
                <p className="mono text-xs text-[#00f2ff] mt-0.5">
                  {t("ea.faq.subtitle")}
                </p>
              </div>
            </div>

            <span className="mono text-xs font-extrabold text-[#ffb800] bg-[#ffb800]/10 px-3 py-1 rounded-full border border-[#ffb800]/30">
              {t("ea.faq.betaWarning")}
            </span>
          </div>

          <div className="space-y-6 max-w-4xl">
            {/* FAQ 1: RESALTADO PRINCIPAL - NO CONVERTIBILIDAD DE MONEDAS */}
            <div className="rounded-2xl border-2 border-[#ff2a6d]/60 bg-gradient-to-r from-[#1a0a10] via-[#0f0f18] to-[#1a0a10] p-6 sm:p-8 shadow-[0_0_30px_rgba(255,42,109,0.2)] relative overflow-hidden">
              <div className="absolute top-0 right-0 bg-[#ff2a6d] text-black mono font-black text-[10px] uppercase px-3 py-1 rounded-bl-lg tracking-widest">
                {t("ea.faq.keyBadge")}
              </div>

              <div className="flex items-start gap-3 mb-3">
                <AlertCircle className="h-6 w-6 text-[#ff2a6d] flex-shrink-0 mt-0.5" />
                <h3 className="title-friendly text-lg sm:text-xl font-extrabold text-white">
                  {t("ea.faq.q1")}
                </h3>
              </div>

              <div className="space-y-3 mono text-xs sm:text-sm text-white/90 leading-relaxed pl-0 sm:pl-9">
                <div className="rounded-xl border border-[#ff2a6d]/40 bg-[#ff2a6d]/[0.08] p-4 text-[#ff2a6d] font-bold">
                  {t("ea.faq.a1.warning")}
                </div>

                <p className="text-white/80">
                  <strong className="text-white">• {t("ea.faq.a1.reset").split(": ")[0]}:</strong> {t("ea.faq.a1.reset").split(": ").slice(1).join(": ")}
                </p>

                <p className="text-white/80">
                  <strong className="text-[#00ff9d]">• {t("ea.faq.a1.keep").split(": ")[0]}:</strong> {t("ea.faq.a1.keep").split(": ").slice(1).join(": ")}
                </p>
              </div>
            </div>

            {/* FAQ 2: DIFERENCIA CON DONACIONES REALES */}
            <div className="rounded-xl border border-[#00ff9d]/40 bg-[#0f0f14] p-6 space-y-2 hover:border-[#00ff9d] transition-all">
              <h3 className="title-friendly text-base sm:text-lg font-bold text-white flex items-center gap-2">
                <Coins className="h-4 w-4 text-[#00ff9d]" />
                {t("ea.faq.q2")}
              </h3>
              <p className="mono text-xs text-white/80 leading-relaxed">
                <strong className="text-[#00ff9d]">{t("ea.faq.a2").split(".")[0]}.</strong> {t("ea.faq.a2").split(".").slice(1).join(".")}
              </p>
            </div>

            {/* FAQ 3: RECLAMO DE INSIGNIAS POR EMAIL */}
            <div className="rounded-xl border border-white/10 bg-[#0f0f14] p-6 space-y-2 hover:border-white/20 transition-all">
              <h3 className="title-friendly text-base sm:text-lg font-bold text-white">
                {t("ea.faq.q3")}
              </h3>
              <p className="mono text-xs text-white/70 leading-relaxed">
                {t("ea.faq.a3")}
              </p>
            </div>
          </div>
        </div>
      </section>

      <Footer />
    </div>
  );
}
