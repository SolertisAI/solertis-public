"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { ChevronDown } from "lucide-react";
import { useLanguage } from "@/context/LanguageContext";
import { LANGUAGES } from "@/i18n";
import { trackClarityEvent, setClarityTag } from "@/components/landing/ClarityTracker";

export function LanguageToggle() {
  const { lang, setLang, allowedLangs } = useLanguage();
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);

  const close = useCallback(() => setOpen(false), []);

  useEffect(() => {
    if (!open) return;
    const handler = (e: MouseEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) close();
    };
    document.addEventListener("click", handler);
    return () => document.removeEventListener("click", handler);
  }, [open, close]);

  return (
    <div ref={ref} className="relative">
      <button
        onClick={() => setOpen((v) => !v)}
        data-clarity-label="btn-toggle-language"
        className="mono inline-flex items-center gap-1 sm:gap-1.5 border border-white/15 bg-black/50 px-1.5 sm:px-2.5 py-1 sm:py-1.5 text-[10px] font-extrabold uppercase tracking-wider sm:tracking-widest text-white/70 transition-all hover:border-[#00f2ff] hover:text-[#00f2ff] rounded-md shrink-0"
      >
        <span>{LANGUAGES[lang].flag}</span>
        <ChevronDown className={`h-2.5 w-2.5 sm:h-3 sm:w-3 transition-transform ${open ? "rotate-180" : ""}`} />
      </button>

      {open && (
        <div className="absolute right-0 top-full z-50 mt-1 min-w-[160px] overflow-hidden rounded-md border border-white/10 bg-[#0f0f14] shadow-xl backdrop-blur-sm">
          {allowedLangs.map((l) => (
            <button
              key={l}
                  onClick={() => { setLang(l); close(); trackClarityEvent(`language_changed_to_${l}`); setClarityTag("user_lang", l); }}
              data-clarity-label={`btn-lang-${l}`}
              className={`mono flex w-full items-center gap-3 px-4 py-2.5 text-xs font-bold uppercase tracking-wider transition-all ${
                l === lang
                  ? "bg-[#00f2ff]/10 text-[#00f2ff] border-l-2 border-[#00f2ff]"
                  : "text-white/60 hover:bg-white/5 hover:text-white"
              }`}
            >
              <span className="text-sm">{LANGUAGES[l].flag}</span>
              <span>{LANGUAGES[l].label}</span>
            </button>
          ))}
        </div>
      )}
    </div>
  );
}
