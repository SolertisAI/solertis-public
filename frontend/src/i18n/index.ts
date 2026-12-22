import es from "./es";
import en from "./en";
import zh from "./zh";
import pt from "./pt";
import earlyAdopterEs from "./earlyAdopter";
import earlyAdopterEn from "./earlyAdopterEn";
import earlyAdopterZh from "./earlyAdopterZh";
import earlyAdopterPt from "./earlyAdopterPt";
import docsEs from "./docs";
import docsEn from "./docsEn";
import docsZh from "./docsZh";
import docsPt from "./docsPt";
import authEs from "./auth";
import authEn from "./authEn";
import authZh from "./authZh";
import authPt from "./authPt";
import paymentEs from "./payment";
import paymentEn from "./paymentEn";
import paymentZh from "./paymentZh";
import paymentPt from "./paymentPt";
import dashboardEs from "./dashboard";
import dashboardEn from "./dashboardEn";
import dashboardZh from "./dashboardZh";
import dashboardPt from "./dashboardPt";
import tabsEs from "./tabs";
import tabsEn from "./tabsEn";
import tabsZh from "./tabsZh";
import tabsPt from "./tabsPt";
import termsEs from "./terms";
import termsEn from "./termsEn";
import termsZh from "./termsZh";
import termsPt from "./termsPt";
import createEs from "./create";
import createEn from "./createEn";
import createZh from "./createZh";
import createPt from "./createPt";
import profileEs from "./profile";
import profileEn from "./profileEn";
import profileZh from "./profileZh";
import profilePt from "./profilePt";
import mcpEs from "./mcp";
import mcpEn from "./mcpEn";
import mcpZh from "./mcpZh";
import mcpPt from "./mcpPt";
import adminEs from "./admin";
import adminEn from "./adminEn";
import adminZh from "./adminZh";
import adminPt from "./adminPt";

export type Lang = "es" | "en" | "zh" | "pt";

export const LANGUAGES: Record<Lang, { label: string; flag: string }> = {
  es: { label: "Español", flag: "ES" },
  en: { label: "English", flag: "EN" },
  zh: { label: "中文", flag: "ZH" },
  pt: { label: "Português", flag: "PT" },
};

// ── Module barrel: register translation modules per language ──
const MODULES: Record<Lang, Record<string, string>[]> = {
  es: [es, earlyAdopterEs, docsEs, authEs, paymentEs, dashboardEs, tabsEs, termsEs, createEs, profileEs, mcpEs, adminEs],
  en: [en, earlyAdopterEn, docsEn, authEn, paymentEn, dashboardEn, tabsEn, termsEn, createEn, profileEn, mcpEn, adminEn],
  zh: [zh, earlyAdopterZh, docsZh, authZh, paymentZh, dashboardZh, tabsZh, termsZh, createZh, profileZh, mcpZh, adminZh],
  pt: [pt, earlyAdopterPt, docsPt, authPt, paymentPt, dashboardPt, tabsPt, termsPt, createPt, profilePt, mcpPt, adminPt],
};

function merge(modules: Record<string, string>[]): Record<string, string> {
  return Object.assign({}, ...modules);
}

const merged: Record<Lang, Record<string, string>> = {
  es: merge(MODULES.es),
  en: merge(MODULES.en),
  zh: merge(MODULES.zh),
  pt: merge(MODULES.pt),
};

export const translations = merged;

export type TranslationKey = keyof typeof merged.es;
