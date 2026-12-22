"use client";

import { motion, useReducedMotion } from "framer-motion";
import { useLanguage } from "@/context/LanguageContext";
import { SolarSystem } from "@/components/landing/SolarSystem";

const EASE_OUT = [0.22, 1, 0.36, 1] as const;

/**
 * Compact landing Hero: SOLERTIS logo + Beta badge + SolarSystem animation alongside.
 * Entrance order:
 *  0.00s Logo -> 0.10s Solar System -> (0.20-0.45s Headline/Selectors/Stickers) -> 0.60s 3-Step Flow
 */
export function Hero() {
  const { t } = useLanguage();
  const prefersReducedMotion = useReducedMotion();

  return (
    <section className="relative overflow-hidden border-b border-white/5">
      {/* Background dot grid + scanlines */}
      <div className="dot-background absolute inset-0 opacity-45" />
      <div className="scanlines absolute inset-0 pointer-events-none" />

      <div className="relative mx-auto max-w-[1200px] px-4 py-10 sm:px-6 md:px-10 md:py-14">
        {/* Logo + Beta badge + Solar System */}
        <div className="flex flex-col items-center justify-center gap-4 sm:flex-row sm:gap-8 md:gap-10">
          {/* Step 1 (0.00s): Logo + Beta */}
          <motion.div
            initial={prefersReducedMotion ? false : { opacity: 0, y: 12 }}
            animate={{ opacity: 1, y: 0 }}
            transition={{ duration: prefersReducedMotion ? 0 : 0.42, delay: 0, ease: EASE_OUT }}
            className="flex items-start gap-2.5 sm:gap-3"
          >
            <h1 className="pixel-3d text-4xl uppercase leading-[0.88] sm:text-5xl md:text-6xl lg:text-7xl">
              SOLERTIS
            </h1>
            <span className="mono mt-1 inline-flex items-center rounded-md border border-[#00f2ff]/45 bg-[#00f2ff]/12 px-2 py-0.5 text-[10px] sm:text-xs font-extrabold uppercase tracking-widest text-[#00f2ff]">
              {t("common.beta")}
            </span>
          </motion.div>

          {/* Step 2 (0.10s): Solar system animation next to the logo */}
          <motion.div
            initial={prefersReducedMotion ? false : { opacity: 0, scale: 0.92 }}
            animate={{ opacity: 1, scale: 1 }}
            transition={{
              duration: prefersReducedMotion ? 0 : 0.48,
              delay: prefersReducedMotion ? 0 : 0.1,
              ease: EASE_OUT,
            }}
            className="shrink-0"
          >
            <SolarSystem className="w-[210px] sm:w-[250px] md:w-[290px]" />
          </motion.div>
        </div>
      </div>
    </section>
  );
}
