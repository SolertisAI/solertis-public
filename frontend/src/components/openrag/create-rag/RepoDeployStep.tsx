"use client";

import { useLanguage } from "@/context/LanguageContext";
import { FileText, FileBadge2, Eye, EyeOff } from "lucide-react";
import type { License, RepoVisibility } from "@/data/create-rag";
import { LICENSE_OPTIONS } from "@/data/create-rag";
import { useCreateRag } from "@/context/CreateRagContext";
import {
  StepHeader,
  StepFooter,
  FieldLabel,
} from "./FormPrimitives";

export function RepoDeployStep({ onDeploy }: { onDeploy: () => void }) {
  const { form, setForm, back } = useCreateRag();
  const { t } = useLanguage();
  function setLicense(l: License) {
    setForm((f) => ({ ...f, license: l }));
  }
  function toggleVisibility() {
    setForm((f) => ({ ...f, visibility: f.visibility === "public" ? "private" : "public" }));
  }

  return (
    <>
      <StepHeader
        icon={FileText}
        title={t("create.license.title")}
        subtitle={t("create.license.subtitle")}
      />

      <div className="flex max-w-2xl flex-col gap-8">
        {/* Visibility Toggle */}
        <div className="border border-white/5 bg-[#0a0a0c]/60 p-6 space-y-4 rounded-sm">
          <FieldLabel icon={form.visibility === "public" ? Eye : EyeOff}>{t("create.license.visibilityLabel")}</FieldLabel>
          <p className="mono text-[10px] text-white/40 leading-relaxed pb-2">
            {t("create.license.visibilityHint")}
          </p>
          <button
            onClick={toggleVisibility}
            className={`flex items-center gap-3 border px-4 py-3 rounded-sm transition-all ${
              form.visibility === "public"
                ? "border-[var(--accent-cyan)]/30 bg-[var(--accent-cyan)]/5 text-[var(--accent-cyan)]"
                : "border-[var(--accent-red)]/30 bg-[var(--accent-red)]/5 text-[var(--accent-red)]"
            }`}
          >
            {form.visibility === "public" ? (
              <Eye className="h-4 w-4" />
            ) : (
              <EyeOff className="h-4 w-4" />
            )}
            <span className="mono text-[10px] font-bold uppercase tracking-wider">
              {form.visibility === "public" ? t("create.license.public") : t("create.license.private")}
            </span>
          </button>
        </div>

        {/* License Selector */}
        <div className="border border-white/5 bg-[#0a0a0c]/60 p-6 space-y-4 rounded-sm">
          <FieldLabel icon={FileBadge2}>{t("create.license.selectLabel")}</FieldLabel>
          <p className="mono text-[10px] text-white/40 leading-relaxed pb-2">
            {t("create.license.selectHint")}
          </p>
          <div className="relative border border-white/10 bg-black/40 rounded-sm hover:border-[var(--accent-cyan)] transition-colors">
            <select
              value={form.license}
              onChange={(e) => setLicense(e.target.value as License)}
              className="w-full cursor-pointer appearance-none bg-transparent p-4 text-sm text-white outline-none mono font-bold"
            >
              {LICENSE_OPTIONS.map((opt) => (
                <option key={opt.value} value={opt.value} className="bg-[#0a0a0c] text-white">
                  {opt.label}
                </option>
              ))}
            </select>
            <svg
              xmlns="http://www.w3.org/2000/svg"
              width="16"
              height="16"
              viewBox="0 0 24 24"
              fill="none"
              stroke="var(--accent-cyan)"
              strokeWidth="2"
              strokeLinecap="round"
              strokeLinejoin="round"
              className="pointer-events-none absolute right-4 top-1/2 -translate-y-1/2"
            >
              <path d="m6 9 6 6 6-6" />
            </svg>
          </div>
        </div>

        {/* Informative notice about Deploy */}
        <div className="flex items-center gap-3 border border-[var(--accent-cyan)]/30 bg-[var(--accent-cyan)]/5 p-4 rounded-sm">
          <div className="h-2 w-2 rounded-full bg-[var(--accent-cyan)] animate-pulse" />
          <span className="mono text-[9px] uppercase tracking-widest text-[var(--accent-cyan)] leading-relaxed">
            {t("create.license.readyHint")}
          </span>
        </div>
      </div>

      <StepFooter
        onBack={back}
        onDeploy={onDeploy}
        canProceed={true}
      />
    </>
  );
}
