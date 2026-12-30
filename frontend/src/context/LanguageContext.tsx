"use client";

import { createContext, useCallback, useContext, useEffect, useLayoutEffect, useState } from "react";
import { type Lang, translations, LANGUAGES } from "@/i18n";

type I18nScope = "full" | "partial" | "off";

const SCOPE: I18nScope = (process.env.NEXT_PUBLIC_I18N_SCOPE as I18nScope) || "full";

const ALLOWED_LANGS: Record<I18nScope, Lang[]> = {
  full: ["es", "en", "zh", "pt"],
  partial: ["es", "en"],
  off: ["es"],
};

const allowedLangs = ALLOWED_LANGS[SCOPE];

function isAllowed(lang: string): lang is Lang {
  return (allowedLangs as string[]).includes(lang);
}

interface LanguageContextValue {
  lang: Lang;
  setLang: (lang: Lang) => void;
  t: (key: string) => string;
  allowedLangs: Lang[];
}

const LanguageContext = createContext<LanguageContextValue | null>(null);

const STORAGE_KEY = "solertis-lang";

export function LanguageProvider({ children }: { children: React.ReactNode }) {
  const [lang, setLangState] = useState<Lang>("es");

  // Hydrate from localStorage BEFORE browser paint to avoid flash of wrong language.
  // useLayoutEffect runs synchronously after DOM mutations but before paint,
  // so the user never sees the fallback "es" render.
  // Initial state "es" matches SSR → no hydration mismatch.
  useLayoutEffect(() => {
    try {
      const stored = localStorage.getItem(STORAGE_KEY);
      if (stored && isAllowed(stored)) {
        setLangState(stored);
      }
    } catch {
      // SSR or private browsing — ignore
    }
  }, []);

  // Sync <html lang="..."> attribute
  useEffect(() => {
    document.documentElement.lang = lang;
  }, [lang]);

  const setLang = useCallback((newLang: Lang) => {
    if (!isAllowed(newLang)) return;
    setLangState(newLang);
    try {
      localStorage.setItem(STORAGE_KEY, newLang);
    } catch {
      // ignore
    }
  }, []);

  const t = useCallback(
    (key: string): string => {
      return translations[lang][key] ?? translations["es"][key] ?? key;
    },
    [lang],
  );

  return (
    <LanguageContext.Provider value={{ lang, setLang, t, allowedLangs }}>
      {children}
    </LanguageContext.Provider>
  );
}

export function useLanguage() {
  const ctx = useContext(LanguageContext);
  if (!ctx) {
    // Fallback for components rendered outside the provider (SSR, etc.)
    return {
      lang: "es" as Lang,
      setLang: () => {},
      t: (key: string) => translations["es"][key] ?? key,
      allowedLangs: allowedLangs,
    };
  }
  return ctx;
}
