"use client";

import { useEffect, useRef, useState } from "react";
import { AnimatePresence, motion, useReducedMotion } from "framer-motion";
import { Play, X, ExternalLink, AlertTriangle } from "lucide-react";
import { LandingGoal, LandingRole } from "./RoleGoalSelector";
import { SketchIllustration, SketchKind } from "./SketchIllustrations";
import { useLanguage } from "@/context/LanguageContext";
import { trackClarityEvent } from "./ClarityTracker";

export type FlowKey = `${LandingRole}-${LandingGoal}`;

interface StepConfig {
  number: 1 | 2 | 3;
  titleKey: string;
  descKey: string;
  sketch: SketchKind;
}

interface FlowConfig {
  key: FlowKey;
  titleKey: string;
  accent: string;
  steps: [StepConfig, StepConfig, StepConfig];
}

/**
 * Fase 0 — Vídeos guía enlazados directamente a YouTube (sin `<iframe>` ni MP4 locales).
 * Soporta los 4 idiomas (`es`, `en`, `pt`, `zh`). Dejar aquí los enlaces definitivos.
 */
export const YOUTUBE_GUIDE_URLS: Record<FlowKey, { es: string; en: string; pt: string; zh: string }> = {
  "programador-ayuda": {
    es: "https://youtu.be/MUIH2XfEO8k",
    en: "https://youtu.be/MUIH2XfEO8k",
    pt: "https://youtu.be/MUIH2XfEO8k",
    zh: "https://youtu.be/MUIH2XfEO8k",
  },
  "programador-monetizar": {
    es: "https://youtu.be/ugJHO9TEzuY",
    en: "https://youtu.be/ugJHO9TEzuY",
    pt: "https://youtu.be/ugJHO9TEzuY",
    zh: "https://youtu.be/ugJHO9TEzuY",
  },
  "profesional-ayuda": {
    es: "https://youtu.be/MUIH2XfEO8k",
    en: "https://youtu.be/MUIH2XfEO8k",
    pt: "https://youtu.be/MUIH2XfEO8k",
    zh: "https://youtu.be/MUIH2XfEO8k",
  },
  "profesional-monetizar": {
    es: "https://youtu.be/en0ByVp1p60",
    en: "https://youtu.be/en0ByVp1p60",
    pt: "https://youtu.be/en0ByVp1p60",
    zh: "https://youtu.be/en0ByVp1p60",
  },
};

// Backward-compat: si alguien apunta a un MP4/WebM local, se renderiza <video>.
function isDirectVideoFile(url: string) {
  return /\.(mp4|webm|ogg)(\?.*)?$/i.test(url);
}

const FLOWS: Record<FlowKey, FlowConfig> = {
  "programador-ayuda": {
    key: "programador-ayuda",
    titleKey: "landing.flow.devHelp.title",
    accent: "#00f2ff",
    steps: [
      {
        number: 1,
        titleKey: "landing.flow.common.step1.title",
        descKey: "landing.flow.common.step1.desc",
        sketch: "register",
      },
      {
        number: 2,
        titleKey: "landing.flow.devHelp.step2.title",
        descKey: "landing.flow.devHelp.step2.desc",
        sketch: "search-dev",
      },
      {
        number: 3,
        titleKey: "landing.flow.devHelp.step3.title",
        descKey: "landing.flow.devHelp.step3.desc",
        sketch: "agents-terminal",
      },
    ],
  },
  "programador-monetizar": {
    key: "programador-monetizar",
    titleKey: "landing.flow.devMonetize.title",
    accent: "#00ff9d",
    steps: [
      {
        number: 1,
        titleKey: "landing.flow.common.step1.title",
        descKey: "landing.flow.common.step1.desc",
        sketch: "register",
      },
      {
        number: 2,
        titleKey: "landing.flow.devMonetize.step2.title",
        descKey: "landing.flow.devMonetize.step2.desc",
        sketch: "create-rag",
      },
      {
        number: 3,
        titleKey: "landing.flow.devMonetize.step3.title",
        descKey: "landing.flow.devMonetize.step3.desc",
        sketch: "monetize-query",
      },
    ],
  },
  "profesional-ayuda": {
    key: "profesional-ayuda",
    titleKey: "landing.flow.proHelp.title",
    accent: "#00f2ff",
    steps: [
      {
        number: 1,
        titleKey: "landing.flow.common.step1.title",
        descKey: "landing.flow.common.step1.desc",
        sketch: "register",
      },
      {
        number: 2,
        titleKey: "landing.flow.proHelp.step2.title",
        descKey: "landing.flow.proHelp.step2.desc",
        sketch: "search-pro",
      },
      {
        number: 3,
        titleKey: "landing.flow.proHelp.step3.title",
        descKey: "landing.flow.proHelp.step3.desc",
        sketch: "chat-expert",
      },
    ],
  },
  "profesional-monetizar": {
    key: "profesional-monetizar",
    titleKey: "landing.flow.proMonetize.title",
    accent: "#ffb800",
    steps: [
      {
        number: 1,
        titleKey: "landing.flow.common.step1.title",
        descKey: "landing.flow.common.step1.desc",
        sketch: "register",
      },
      {
        // Provisional text ("Busca encuestas") — easy to edit in src/i18n/{es,en,pt,zh}.ts under landing.flow.proMonetize.step2.*
        number: 2,
        titleKey: "landing.flow.proMonetize.step2.title",
        descKey: "landing.flow.proMonetize.step2.desc",
        sketch: "search-surveys",
      },
      {
        number: 3,
        titleKey: "landing.flow.proMonetize.step3.title",
        descKey: "landing.flow.proMonetize.step3.desc",
        sketch: "answer-surveys",
      },
    ],
  },
};

const EASE_OUT = [0.22, 1, 0.36, 1] as const;

interface FlowStepsProps {
  role: LandingRole;
  goal: LandingGoal;
  onEnter?: () => void;
}

export function FlowSteps({ role, goal, onEnter }: FlowStepsProps) {
  const { t, lang } = useLanguage();
  const prefersReducedMotion = useReducedMotion();
  const [guideOpen, setGuideOpen] = useState(false);
  const [betaNoticeOpen, setBetaNoticeOpen] = useState(false);

  const hasGuideVideoForLang = lang === "es" || lang === "en";

  // Close guide modal if user switches to a language without video guides (pt/zh)
  useEffect(() => {
    if (!hasGuideVideoForLang) {
      setGuideOpen(false);
    }
  }, [hasGuideVideoForLang]);

  // On initial mount, start after the hero/selector/metrics stagger (~0.60s).
  // On subsequent combination switches, animate in immediately with stagger.
  const isFirstRenderRef = useRef(true);
  useEffect(() => {
    isFirstRenderRef.current = false;
  }, []);

  // Close the beta restriction notice whenever leaving the "monetizar" goal
  useEffect(() => {
    if (goal !== "monetizar") {
      setBetaNoticeOpen(false);
    }
  }, [goal]);

  // Close modals on Escape key
  useEffect(() => {
    if (!betaNoticeOpen && !guideOpen) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        setBetaNoticeOpen(false);
        setGuideOpen(false);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [betaNoticeOpen, guideOpen]);

  const flowKey: FlowKey = `${role}-${goal}`;
  const flow = FLOWS[flowKey];
  const guideVideoUrl = YOUTUBE_GUIDE_URLS[flowKey]?.[lang] || "";
  const isMonetize = goal === "monetizar";
  const baseDelaySec = prefersReducedMotion ? 0 : isFirstRenderRef.current ? 0.6 : 0;

  const handleOpenGuide = () => {
    trackClarityEvent(`landing_guide_click_${flowKey}`);
    setGuideOpen(true);
  };

  return (
    <div className="mx-auto max-w-[1200px] px-4 sm:px-6 md:px-8 pt-4 pb-16 md:pb-20">
      {/* RESTRICCIÓN BETA — visible únicamente en la opción "Monetizar el conocimiento" */}
      <AnimatePresence>
        {isMonetize && (
          <motion.div
            key="beta-restriction-banner"
            initial={prefersReducedMotion ? { opacity: 1 } : { opacity: 0, y: -6 }}
            animate={{ opacity: 1, y: 0 }}
            exit={prefersReducedMotion ? { opacity: 1 } : { opacity: 0, y: -6 }}
            transition={{ duration: prefersReducedMotion ? 0 : 0.22, ease: EASE_OUT }}
            className="mb-5 flex flex-col items-center"
          >
            <div className="relative inline-flex items-center gap-2.5 sm:gap-3">
              {/* Flecha roja apuntando al botón */}
              <svg
                aria-hidden="true"
                viewBox="0 0 56 28"
                className="h-6 w-12 sm:h-7 sm:w-14 shrink-0 drop-shadow-[0_0_8px_rgba(255,42,109,0.55)]"
                fill="none"
                xmlns="http://www.w3.org/2000/svg"
              >
                <path
                  d="M4 14 C16 12, 30 15, 44 14"
                  stroke="#ff2a6d"
                  strokeWidth="3.2"
                  strokeLinecap="round"
                />
                <path
                  d="M36 6 L48 14 L36 22"
                  stroke="#ff2a6d"
                  strokeWidth="3.2"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                />
              </svg>

              <button
                type="button"
                onClick={() => {
                  trackClarityEvent("landing_click_beta_restriction");
                  setBetaNoticeOpen((prev) => !prev);
                }}
                aria-expanded={betaNoticeOpen}
                aria-controls="beta-restriction-card"
                data-clarity-label="btn-restriccion-beta"
                className="mono inline-flex items-center gap-2 rounded-lg border-2 border-[#ff2a6d] bg-[#ff2a6d]/18 px-4 py-2 text-xs sm:text-sm font-black uppercase tracking-widest text-[#ff5c8a] shadow-[0_0_20px_rgba(255,42,109,0.28)] transition-all hover:bg-[#ff2a6d] hover:text-black focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#ff2a6d] focus-visible:ring-offset-2 focus-visible:ring-offset-[#050506] cursor-pointer"
              >
                <AlertTriangle className="h-4 w-4 shrink-0" aria-hidden="true" />
                <span>{t("landing.betaRestriction.button")}</span>
              </button>
            </div>

            {/* Modal centrado con fondo difuminado y cruz para cerrar */}
            <AnimatePresence>
              {betaNoticeOpen && (
                <motion.div
                  key="beta-restriction-backdrop"
                  role="dialog"
                  aria-modal="true"
                  aria-labelledby="beta-restriction-modal-title"
                  initial={prefersReducedMotion ? { opacity: 1 } : { opacity: 0 }}
                  animate={{ opacity: 1 }}
                  exit={prefersReducedMotion ? { opacity: 1 } : { opacity: 0 }}
                  transition={{ duration: prefersReducedMotion ? 0 : 0.2, ease: EASE_OUT }}
                  className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 p-4 backdrop-blur-md"
                  onClick={() => setBetaNoticeOpen(false)}
                >
                  <motion.div
                    id="beta-restriction-card"
                    initial={prefersReducedMotion ? { opacity: 1 } : { opacity: 0, scale: 0.94, y: 10 }}
                    animate={{ opacity: 1, scale: 1, y: 0 }}
                    exit={prefersReducedMotion ? { opacity: 1 } : { opacity: 0, scale: 0.96, y: 8 }}
                    transition={{ duration: prefersReducedMotion ? 0 : 0.22, ease: EASE_OUT }}
                    onClick={(e) => e.stopPropagation()}
                    className="relative w-full max-w-lg rounded-2xl border-2 border-[#ff2a6d]/70 bg-[#14080d]/95 p-6 sm:p-8 text-left shadow-[0_24px_64px_rgba(255,42,109,0.28)]"
                  >
                    <button
                      type="button"
                      onClick={() => setBetaNoticeOpen(false)}
                      aria-label={t("landing.betaRestriction.close")}
                      className="absolute right-4 top-4 rounded-lg border border-[#ff2a6d]/40 p-1.5 text-[#ff85a8] transition-colors hover:border-[#ff2a6d] hover:bg-[#ff2a6d]/20 hover:text-white cursor-pointer"
                    >
                      <X className="h-4 w-4" />
                    </button>

                    <div className="mb-4 inline-flex items-center gap-2 rounded-full border border-[#ff2a6d]/45 bg-[#ff2a6d]/15 px-3 py-1">
                      <AlertTriangle className="h-3.5 w-3.5 text-[#ff5c8a]" aria-hidden="true" />
                      <span className="mono text-[10px] sm:text-xs font-extrabold uppercase tracking-widest text-[#ff5c8a]">
                        {t("landing.betaRestriction.button")}
                      </span>
                    </div>

                    <h4
                      id="beta-restriction-modal-title"
                      className="title-friendly text-lg sm:text-xl font-extrabold text-white pr-6"
                    >
                      {t("landing.betaRestriction.title")}
                    </h4>

                    <p className="mono mt-3 text-xs sm:text-sm leading-relaxed text-white/90">
                      {t("landing.betaRestriction.body")}
                    </p>
                  </motion.div>
                </motion.div>
              )}
            </AnimatePresence>
          </motion.div>
        )}
      </AnimatePresence>

      <AnimatePresence mode="wait">
        <motion.div
          key={flowKey}
          initial={prefersReducedMotion ? { opacity: 1 } : { opacity: 0, y: 14 }}
          animate={{ opacity: 1, y: 0 }}
          exit={prefersReducedMotion ? { opacity: 1 } : { opacity: 0 }}
          transition={{
            duration: prefersReducedMotion ? 0 : 0.36,
            delay: baseDelaySec,
            ease: EASE_OUT,
          }}
          className="rounded-2xl border border-white/10 bg-[#0b0b10]/90 p-6 sm:p-8 md:p-10 shadow-2xl backdrop-blur-sm"
        >
          {/* Flow header + Guide button */}
          <div className="mb-8 md:mb-10 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4 border-b border-white/10 pb-5">
            <div>
              <span
                className="mono text-[11px] font-bold uppercase tracking-widest"
                style={{ color: flow.accent }}
              >
                &gt;&gt; {t("landing.flow.badge")}
              </span>
              <h3 className="title-friendly mt-1.5 text-xl sm:text-2xl md:text-3xl font-extrabold text-white">
                {t(flow.titleKey)}
              </h3>
            </div>

            {hasGuideVideoForLang && (
              <button
                type="button"
                onClick={handleOpenGuide}
                data-clarity-label={`btn-guide-${flowKey}`}
                className="mono inline-flex items-center justify-center gap-2 self-start sm:self-auto rounded-lg border border-white/20 bg-white/[0.04] px-4 py-2.5 text-xs sm:text-sm font-bold uppercase tracking-wider text-white transition-all hover:border-[#00f2ff] hover:bg-[#00f2ff]/10 hover:text-[#00f2ff] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#00f2ff] cursor-pointer"
              >
                <span>{t("landing.flow.guideBtn")}</span>
                <Play className="h-3.5 w-3.5 fill-current" aria-hidden="true" />
              </button>
            )}
          </div>

          {/* 3-step timeline with 100ms stagger */}
          <ol className="relative grid grid-cols-1 gap-8 md:grid-cols-3 md:gap-6">
            {/* Horizontal connecting line on desktop */}
            <div
              aria-hidden="true"
              className="pointer-events-none hidden md:block absolute top-5 left-[16%] right-[16%] h-[2px] border-t-2 border-dashed border-white/15"
            />

            {flow.steps.map((step, idx) => {
              const stepDelaySec = prefersReducedMotion ? 0 : baseDelaySec + 0.08 + idx * 0.1;
              return (
                <motion.li
                  key={`${flowKey}-step-${step.number}`}
                  initial={prefersReducedMotion ? false : { opacity: 0, y: 14 }}
                  animate={{ opacity: 1, y: 0 }}
                  transition={{
                    duration: prefersReducedMotion ? 0 : 0.38,
                    delay: stepDelaySec,
                    ease: EASE_OUT,
                  }}
                  className="relative flex flex-col items-center text-center"
                >
                  {/* Step number badge */}
                  <div
                    className="relative z-10 mb-5 flex h-10 w-10 items-center justify-center rounded-full border-2 bg-[#07070b] mono text-sm font-black shadow-lg"
                    style={{
                      borderColor: flow.accent,
                      color: flow.accent,
                      boxShadow: `0 0 18px ${flow.accent}33`,
                    }}
                  >
                    {step.number}
                  </div>

                  {/* Sketch illustration frame */}
                  <div className="mb-4 flex w-full min-h-[152px] items-center justify-center rounded-xl border border-white/10 bg-[#101018] p-4 shadow-inner">
                    <SketchIllustration
                      kind={step.sketch}
                      baseDelayMs={Math.round(stepDelaySec * 1000) + 60}
                    />
                  </div>

                  {/* Step title & description */}
                  <h4 className="title-friendly text-lg sm:text-xl font-bold text-white">
                    {t(step.titleKey)}
                  </h4>
                  <p className="mono mt-2 max-w-[280px] text-xs sm:text-sm leading-relaxed text-white/65">
                    {t(step.descKey)}
                  </p>
                </motion.li>
              );
            })}
          </ol>
        </motion.div>
      </AnimatePresence>

      {/* Guide video modal (supports real embed URL or clean placeholder) */}
      {guideOpen && (
        <div
          role="dialog"
          aria-modal="true"
          aria-labelledby="guide-modal-title"
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/80 p-4 backdrop-blur-sm"
          onClick={() => setGuideOpen(false)}
        >
          <div
            className="relative w-full max-w-2xl rounded-2xl border border-white/15 bg-[#0c0c12] p-6 shadow-2xl"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="mb-4 flex items-center justify-between gap-4">
              <div>
                <span className="mono text-[10px] font-bold uppercase tracking-widest text-[#00f2ff]">
                  {t("landing.flow.guideBtn")}
                </span>
                <h4 id="guide-modal-title" className="title-friendly text-lg sm:text-xl font-bold text-white">
                  {t(flow.titleKey)}
                </h4>
              </div>
              <button
                type="button"
                onClick={() => setGuideOpen(false)}
                aria-label={t("landing.flow.closeGuide")}
                className="rounded-lg border border-white/15 p-2 text-white/70 transition-colors hover:border-white/40 hover:text-white cursor-pointer"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            {guideVideoUrl ? (
              <div className="aspect-video w-full overflow-hidden rounded-xl border border-white/10 bg-black">
                {isDirectVideoFile(guideVideoUrl) ? (
                  <video
                    key={guideVideoUrl}
                    src={guideVideoUrl}
                    controls
                    autoPlay
                    playsInline
                    preload="metadata"
                    className="h-full w-full object-contain bg-black"
                  />
                ) : (
                  <div className="flex h-full w-full flex-col items-center justify-center gap-4 p-6 text-center">
                    <p className="title-friendly text-base sm:text-lg font-bold text-white">
                      {t(flow.titleKey)}
                    </p>
                    <a
                      href={guideVideoUrl}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="btn-cyber inline-flex items-center gap-2 rounded-lg px-5 py-2.5 text-xs font-black uppercase tracking-widest cursor-pointer"
                    >
                      <span>{t("landing.flow.guideBtn")}</span>
                      <ExternalLink className="h-3.5 w-3.5" />
                    </a>
                  </div>
                )}
              </div>
            ) : (
              <div className="flex aspect-video w-full flex-col items-center justify-center rounded-xl border border-dashed border-white/15 bg-[#07070b] p-6 text-center">
                <div className="mb-4 flex h-14 w-14 items-center justify-center rounded-full border border-[#00f2ff]/40 bg-[#00f2ff]/10 text-[#00f2ff]">
                  <Play className="h-6 w-6 fill-current ml-0.5" />
                </div>
                <p className="title-friendly text-base sm:text-lg font-bold text-white">
                  {t("landing.flow.guidePlaceholderTitle")}
                </p>
                <p className="mono mt-2 max-w-md text-xs sm:text-sm text-white/60">
                  {t("landing.flow.guidePlaceholderDesc")}
                </p>
                {onEnter && (
                  <button
                    type="button"
                    onClick={() => {
                      setGuideOpen(false);
                      onEnter();
                    }}
                    className="btn-cyber mt-5 inline-flex items-center gap-2 rounded-lg px-5 py-2.5 text-xs font-black uppercase tracking-widest cursor-pointer"
                  >
                    <span>{t("common.enterNetwork")}</span>
                    <ExternalLink className="h-3.5 w-3.5" />
                  </button>
                )}
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
