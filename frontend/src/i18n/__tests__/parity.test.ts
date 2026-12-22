import { describe, it, expect } from "vitest";
import { translations } from "../index";

const langs = ["es", "en", "zh", "pt"] as const;
const baseLang = "es";

describe("i18n key parity", () => {
  const baseKeys = Object.keys(translations[baseLang]);

  for (const lang of langs) {
    if (lang === baseLang) continue;

    it(`${lang} has all keys from ${baseLang}`, () => {
      const targetKeys = Object.keys(translations[lang]);
      const missing = baseKeys.filter((k) => !targetKeys.includes(k));
      if (missing.length > 0) {
        console.error(`Missing keys in ${lang}:`, missing);
      }
      expect(missing).toEqual([]);
    });

    it(`${lang} has no extra keys beyond ${baseLang}`, () => {
      const targetKeys = Object.keys(translations[lang]);
      const extra = targetKeys.filter((k) => !baseKeys.includes(k));
      if (extra.length > 0) {
        console.error(`Extra keys in ${lang}:`, extra);
      }
      expect(extra).toEqual([]);
    });
  }

  it("no [TODO: placeholder values remain in any language", () => {
    for (const lang of langs) {
      const dict = translations[lang];
      const todos = Object.entries(dict)
        .filter(([_, v]) => typeof v === "string" && v.startsWith("[TODO:"));
      if (todos.length > 0) {
        console.error(
          `[TODO: placeholders in ${lang}:`,
          todos.map(([k]) => k),
        );
      }
      expect(todos.map(([k]) => `${lang}:${k}`)).toEqual([]);
    }
  });
});
