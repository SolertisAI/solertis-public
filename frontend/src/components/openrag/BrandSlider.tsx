"use client";

import { useState, useEffect } from "react";
import { useLanguage } from "@/context/LanguageContext";

export function BrandSlider() {
  const { t } = useLanguage();
  const [current, setCurrent] = useState(0);

  const SLIDES = [
    { label: t("brand.slide1.label"), subtitle: t("brand.slide1.subtitle") },
    { label: t("brand.slide2.label"), subtitle: t("brand.slide2.subtitle") },
    { label: t("brand.slide3.label"), subtitle: t("brand.slide3.subtitle") },
    { label: t("brand.slide4.label"), subtitle: t("brand.slide4.subtitle") },
  ];

  useEffect(() => {
    const timer = setInterval(() => {
      setCurrent((p) => (p + 1) % SLIDES.length);
    }, 4000);
    return () => clearInterval(timer);
  }, []);

  return (
    <div className="relative overflow-hidden border-b border-white/5 bg-black/20">
      <div className="flex items-center justify-center gap-4 px-4 py-3 md:px-12 lg:px-16 xl:px-20">
        {/* Slide content */}
        <div className="flex items-center gap-4 min-w-0">
          <span className="pixel text-sm text-[var(--accent-cyan)] whitespace-nowrap">
            {SLIDES[current].label}
          </span>
          <span className="mono hidden truncate text-[9px] text-white/50 sm:inline">
            {">> "}{SLIDES[current].subtitle}
          </span>
        </div>

        {/* Dots */}
        <div className="flex items-center gap-1.5 flex-shrink-0">
          {SLIDES.map((_, i) => (
            <span
              key={i}
              className={`block h-1 rounded-full transition-all duration-300 ${
                i === current
                  ? "w-3 bg-[var(--accent-cyan)]"
                  : "w-1 bg-white/20"
              }`}
            />
          ))}
        </div>
      </div>
    </div>
  );
}
