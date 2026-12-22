"use client";

import { useCallback, useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import Link from "next/link";
import {
  ArrowRight,
  Gift,
  BookOpen,
} from "lucide-react";
import { Hero } from "@/components/openrag/Hero";
import { Footer } from "@/components/openrag/Footer";
import { trackClarityEvent } from "@/components/landing/ClarityTracker";
import {
  RoleGoalSelector,
  LandingRole,
  LandingGoal,
} from "@/components/landing/RoleGoalSelector";
import { FlowSteps } from "@/components/landing/FlowSteps";
import { useLanguage } from "@/context/LanguageContext";
import { LanguageToggle } from "@/components/ui/LanguageToggle";

const VALID_ROLES: LandingRole[] = ["programador", "profesional"];
const VALID_GOALS: LandingGoal[] = ["ayuda", "monetizar"];

export function LandingPage({
  onEnter,
  onExploreNetwork,
}: {
  onEnter: () => void;
  onExploreNetwork: () => void;
}) {
  const router = useRouter();
  const { t } = useLanguage();
  const guestModeEnabled = process.env.NEXT_PUBLIC_ENABLE_GUEST_MODE !== "false";

  const [role, setRole] = useState<LandingRole>("programador");
  const [goal, setGoal] = useState<LandingGoal>("ayuda");
  const [hasUrlSelection, setHasUrlSelection] = useState(false);

  // Hydrate initial role/goal from URL query params (?rol=...&objetivo=...)
  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    const urlRole = params.get("rol") as LandingRole | null;
    const urlGoal = params.get("objetivo") as LandingGoal | null;

    let found = false;
    if (urlRole && VALID_ROLES.includes(urlRole)) {
      setRole(urlRole);
      found = true;
    }
    if (urlGoal && VALID_GOALS.includes(urlGoal)) {
      setGoal(urlGoal);
      found = true;
    }
    if (found) {
      setHasUrlSelection(true);
    }
  }, []);

  const syncUrlParams = useCallback((nextRole: LandingRole, nextGoal: LandingGoal) => {
    if (typeof window === "undefined") return;
    const url = new URL(window.location.href);
    url.searchParams.set("rol", nextRole);
    url.searchParams.set("objetivo", nextGoal);
    window.history.replaceState({}, "", url.toString());
  }, []);

  const handleRoleChange = useCallback(
    (nextRole: LandingRole) => {
      setRole(nextRole);
      setGoal((currentGoal) => {
        syncUrlParams(nextRole, currentGoal);
        return currentGoal;
      });
      trackClarityEvent(`landing_select_role_${nextRole}`);
    },
    [syncUrlParams],
  );

  const handleGoalChange = useCallback(
    (nextGoal: LandingGoal) => {
      setGoal(nextGoal);
      setRole((currentRole) => {
        syncUrlParams(currentRole, nextGoal);
        return currentRole;
      });
      trackClarityEvent(`landing_select_goal_${nextGoal}`);
    },
    [syncUrlParams],
  );

  return (
    <div
      className="min-h-screen bg-[#050506]"
      style={{ backgroundColor: "#050506", color: "#e0e0e0" }}
      data-clarity-unmask="true"
    >
      {/* BARRA DE NAVEGACIÓN SUPERIOR */}
      <header className="sticky top-0 z-50 border-b border-white/10 bg-[#050506]/90 backdrop-blur-md px-1.5 sm:px-8 py-2.5">
        <div className="mx-auto flex max-w-[1440px] items-center justify-between">
          <div className="flex items-center gap-1.5 sm:gap-3 shrink-0">
            <span className="pixel-clean text-[13px] xs:text-sm sm:text-xl font-bold tracking-tighter text-white shrink-0">
              SOLERTIS
            </span>
            <span className="mono text-[10px] font-extrabold uppercase text-[#00f2ff] bg-[#00f2ff]/10 px-2 py-0.5 rounded border border-[#00f2ff]/30">
              {t("common.beta")}
            </span>
            <LanguageToggle />
          </div>

          {/* BOTONES ESQUINA SUPERIOR DERECHA */}
          <div className="flex items-center gap-1 sm:gap-3 shrink-0">
            <a
              href="https://www.youtube.com/@SolertisAI"
              target="_blank"
              rel="noopener noreferrer"
              title="YouTube @SolertisAI"
              aria-label="Canal de YouTube Solertis AI"
              data-clarity-label="nav-btn-youtube"
              className="mono inline-flex items-center justify-center border border-white/15 bg-black/50 p-1 sm:p-2 text-white/80 transition-all hover:border-[#ff0000] hover:text-[#ff0000] hover:bg-[#ff0000]/10 rounded-lg shrink-0"
            >
              <svg className="h-3.5 w-3.5 sm:h-4 sm:w-4 fill-current" viewBox="0 0 24 24" aria-hidden="true">
                <path d="M23.498 6.186a3.016 3.016 0 0 0-2.122-2.136C19.505 3.545 12 3.545 12 3.545s-7.505 0-9.377.505A3.017 3.017 0 0 0 .502 6.186C0 8.07 0 12 0 12s0 3.93.502 5.814a3.016 3.016 0 0 0 2.122 2.136c1.871.505 9.376.505 9.376.505s7.505 0 9.377-.505a3.015 3.015 0 0 0 2.122-2.136C24 15.93 24 12 24 12s0-3.93-.502-5.814zM9.545 15.568V8.432L15.818 12l-6.273 3.568z" />
              </svg>
            </a>

            <a
              href="https://x.com/Solertis"
              target="_blank"
              rel="noopener noreferrer"
              title="X @Solertis"
              aria-label="Página de X (Twitter) Solertis"
              data-clarity-label="nav-btn-x-twitter"
              className="mono inline-flex items-center justify-center border border-white/15 bg-black/50 p-1 sm:p-2 text-white/80 transition-all hover:border-[#00f2ff] hover:text-[#00f2ff] hover:bg-[#00f2ff]/10 rounded-lg shrink-0"
            >
              <svg className="h-3.5 w-3.5 sm:h-4 sm:w-4 fill-current" viewBox="0 0 24 24" aria-hidden="true">
                <path d="M18.244 2.25h3.308l-7.227 8.26 8.502 11.24H16.17l-5.214-6.817L4.99 21.75H1.68l7.73-8.835L1.254 2.25H8.08l4.713 6.231zm-1.161 17.52h1.833L7.084 4.126H5.117z" />
              </svg>
            </a>

            <Link
              href="/docs"
              data-clarity-label="nav-btn-docs"
              onClick={() => trackClarityEvent("click_nav_docs_top_header")}
              className="mono inline-flex items-center gap-1 sm:gap-2 border border-white/15 bg-black/50 px-1.5 sm:px-4 py-1 sm:py-2 text-[10px] sm:text-xs font-bold uppercase tracking-wider sm:tracking-widest text-white/80 transition-all hover:border-[#00f2ff] hover:text-[#00f2ff] rounded-lg shrink-0"
            >
              <BookOpen className="h-3 w-3 sm:h-4 sm:w-4 text-[#00f2ff]" />
              <span className="hidden sm:inline">{t("common.docs")}</span>
              <span className="sm:hidden">{t("common.docsShort")}</span>
            </Link>

            <button
              type="button"
              onClick={onEnter}
              data-clarity-label="nav-btn-login"
              className="btn-cyber inline-flex items-center gap-1 sm:gap-2 px-2 sm:px-4 py-1 sm:py-2 text-[10px] sm:text-xs font-black uppercase tracking-wider sm:tracking-widest transition-all rounded-lg shadow-lg hover:brightness-110 shrink-0 cursor-pointer"
              style={{ backgroundColor: "#00f2ff", color: "#000000" }}
            >
              <span>{t("common.login")}</span>
              <ArrowRight className="h-3 w-3 sm:h-4 sm:w-4" />
            </button>

            {guestModeEnabled && (
              <button
                type="button"
                onClick={onExploreNetwork}
                data-clarity-label="nav-btn-enter-network"
                className="mono hidden md:inline-flex items-center gap-2 border border-white/20 bg-white/[0.04] px-3.5 py-2 text-xs font-bold uppercase tracking-widest text-white/80 transition-all hover:border-white/40 hover:text-white rounded-lg shrink-0 cursor-pointer"
              >
                <span>{t("common.enterNetwork")}</span>
              </button>
            )}
          </div>
        </div>
      </header>

      <main>
        {/* HERO: Logo SOLERTIS + Beta + Sistema Solar */}
        <Hero />

        {/* SELECTOR INTERACTIVO + FLUJO DINÁMICO DE 3 PASOS */}
        <section
          aria-label="Personaliza tu experiencia en Solertis"
          className="relative border-b border-white/5 bg-[#08080c]"
        >
          <div className="dot-background absolute inset-0 opacity-35" />
          <div className="relative">
            <RoleGoalSelector
              role={role}
              goal={goal}
              onRoleChange={handleRoleChange}
              onGoalChange={handleGoalChange}
              skipIntroDemo={hasUrlSelection}
            />
            <FlowSteps role={role} goal={goal} onEnter={onEnter} />
          </div>
        </section>

        {/* SECCIÓN: INCENTIVOS A EARLY ADOPTERS */}
        <section
          data-clarity-label="section-incentivos-early-adopter"
          className="relative border-b border-white/5 bg-gradient-to-b from-[#0a0a0f] to-[#07070a] py-16 md:py-20 cursor-pointer group"
          onClick={() => {
            trackClarityEvent("click_early_adopter_banner_landing_page");
            router.push("/early-adopter");
          }}
        >
          <div className="dot-background absolute inset-0 opacity-30" />
          <div className="scanlines absolute inset-0 pointer-events-none" />
          <div className="relative mx-auto max-w-[1440px] px-4 sm:px-6 md:px-8 lg:px-12">
            <div className="rounded-2xl border border-[#00f2ff]/30 bg-[#0f0f18]/90 p-8 sm:p-12 backdrop-blur-md shadow-2xl transition-all duration-300 group-hover:border-[#00f2ff] group-hover:shadow-[0_0_30px_rgba(0,242,255,0.2)]">
              <div className="flex flex-col lg:flex-row lg:items-center lg:justify-between gap-8">
                <div className="max-w-3xl">
                  <div className="mb-4 inline-flex items-center gap-2 rounded-full border border-[#00ff9d]/40 bg-[#00ff9d]/[0.06] px-4 py-1.5">
                    <Gift className="h-4 w-4 text-[#00ff9d]" />
                    <span className="mono text-xs font-bold uppercase tracking-widest text-[#00ff9d]">
                      {t("home.ea.badge")}
                    </span>
                  </div>

                  <h2 className="title-friendly text-3xl sm:text-4xl md:text-5xl font-extrabold text-white group-hover:text-[#00f2ff] transition-colors">
                    {t("home.ea.title")}
                  </h2>

                  <p className="mono mt-4 text-xs sm:text-sm md:text-base leading-relaxed text-white/70">
                    {t("home.ea.desc")}
                  </p>
                </div>

                <div className="flex-shrink-0">
                  <button
                    type="button"
                    data-clarity-label="btn-ver-incentivos-early-adopter"
                    className="btn-cyber inline-flex items-center gap-3 px-8 py-4 text-sm font-black uppercase tracking-widest rounded-lg shadow-xl group-hover:bg-white group-hover:text-black transition-all cursor-pointer"
                    style={{ backgroundColor: "#00f2ff", color: "#000000" }}
                  >
                    {t("home.ea.cta")}
                    <ArrowRight className="h-5 w-5 transition-transform group-hover:translate-x-1" />
                  </button>
                </div>
              </div>
            </div>
          </div>
        </section>

        {/* SECCIÓN FINAL: ¿LISTO PARA DESPLEGAR? */}
        <section className="relative">
          <div className="dot-background absolute inset-0 opacity-20" />
          <div className="scanlines absolute inset-0 pointer-events-none" />
          <div className="relative mx-auto max-w-4xl px-4 py-24 md:py-28 text-center md:px-12">
            <h2 className="title-friendly text-3xl sm:text-4xl md:text-6xl lg:text-7xl font-extrabold text-white">
              {t("home.cta.title")}
            </h2>
            <p className="mono mx-auto mt-6 max-w-xl text-xs sm:text-sm md:text-base lg:text-lg leading-relaxed text-white/70">
              {t("home.cta.desc")}
            </p>

            <div className="mt-10 flex flex-col sm:flex-row items-center justify-center gap-4">
              <button
                type="button"
                onClick={onEnter}
                data-clarity-label="cta-login"
                className="btn-cyber inline-flex items-center justify-center gap-3 px-8 sm:px-10 py-4 sm:py-5 text-sm sm:text-base font-black uppercase tracking-widest transition-all hover:gap-5 rounded-lg shadow-2xl cursor-pointer w-full sm:w-auto"
                style={{ backgroundColor: "#00f2ff", color: "#000000" }}
              >
                {t("common.login")}
                <ArrowRight className="h-5 w-5" />
              </button>

              {guestModeEnabled && (
                <button
                  type="button"
                  onClick={onExploreNetwork}
                  data-clarity-label="cta-enter-network"
                  className="mono inline-flex items-center justify-center gap-3 rounded-lg border-2 border-white/25 bg-white/[0.04] px-8 sm:px-10 py-4 sm:py-5 text-sm sm:text-base font-black uppercase tracking-widest text-white/85 transition-all hover:border-[#00f2ff]/60 hover:text-white cursor-pointer w-full sm:w-auto"
                >
                  {t("common.enterNetwork")}
                </button>
              )}
            </div>
          </div>
        </section>
      </main>

      <Footer />
    </div>
  );
}
