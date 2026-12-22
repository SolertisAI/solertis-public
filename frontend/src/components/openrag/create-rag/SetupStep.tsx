"use client";

import { useState } from "react";
import { TerminalSquare, Hash, Type, AlignLeft, Tags, Folder, X, Plus, Sparkles, Crosshair, AlertTriangle, FileText, Grid3X3 } from "lucide-react";
import { useCreateRag } from "@/context/CreateRagContext";
import { useLanguage } from "@/context/LanguageContext";
import {
  StepHeader,
  StepFooter,
  InputGroup,
  Field,
  CyberInput,
  CyberTextarea,
} from "./FormPrimitives";
import type { RagCategory } from "@/data/rags";

const CATEGORY_OPTIONS: { value: RagCategory; label: string }[] = [
  { value: "general", label: "General" },
  { value: "fintech", label: "Fintech" },
  { value: "research", label: "Investigación" },
  { value: "security", label: "Seguridad" },
  { value: "legal", label: "Legal" },
  { value: "code", label: "Código / Desarrollo" },
  { value: "science", label: "Ciencia" },
  { value: "marketing", label: "Marketing" },
];

export function SetupStep({ onCancel }: { onCancel: () => void }) {
  const { form, setForm, next } = useCreateRag();
  const { t } = useLanguage();
  const [tagInput, setTagInput] = useState("");

  function addTag() {
    const t = tagInput.trim().replace(/^#/, "");
    if (!t || form.tags.includes(t)) {
      setTagInput("");
      return;
    }
    setForm((f) => ({ ...f, tags: [...f.tags, t] }));
    setTagInput("");
  }

  function removeTag(t: string) {
    setForm((f) => ({ ...f, tags: f.tags.filter((x) => x !== t) }));
  }

  function updateSD<K extends keyof typeof form.structuredDescription>(
    key: K,
    value: (typeof form.structuredDescription)[K]
  ) {
    setForm((f) => ({
      ...f,
      structuredDescription: { ...f.structuredDescription, [key]: value },
    }));
  }

  return (
    <>
      <StepHeader
        icon={TerminalSquare}
        title={t("create.setup.title")}
        subtitle={t("create.setup.subtitle")}
      />

      <div className="flex max-w-2xl flex-col gap-8">
        <Field label={t("create.setup.nameLabel")} icon={Hash}>
          <InputGroup className="flex items-center gap-3">
            <Folder className="h-5 w-5 opacity-70 text-[var(--accent-cyan)]" />
            <CyberInput
              value={form.name}
              onChange={(v) => setForm((f) => ({ ...f, name: v }))}
              placeholder="Ej: Fintech_Advisor_Pro_v1"
              className="text-base font-bold"
              required
            />
          </InputGroup>
        </Field>

        {/* Category selector */}
        <div className="border border-white/5 bg-[#0a0a0c]/60 p-6 space-y-4 rounded-sm">
          <div className="flex items-center gap-2">
            <Grid3X3 className="h-4 w-4 text-[var(--accent-cyan)]" />
            <span className="mono text-xs uppercase text-white/50">{t("create.setup.categoryLabel")}</span>
          </div>
          <p className="mono text-[10px] text-white/40 leading-relaxed">
            {t("create.setup.categoryDesc")}
          </p>
          <select
            value={form.category}
            onChange={(e) => setForm((f) => ({ ...f, category: e.target.value as RagCategory }))}
            className="w-full cursor-pointer appearance-none border border-white/10 bg-black/40 rounded-sm p-3 text-sm text-white outline-none mono focus:border-[var(--accent-cyan)] hover:border-[var(--accent-cyan)] transition-colors"
          >
            {CATEGORY_OPTIONS.map((opt) => (
              <option key={opt.value} value={opt.value} className="bg-[#0a0a0c] text-white">
                {opt.label}
              </option>
            ))}
          </select>
        </div>

        <Field label={t("create.setup.shortDescLabel")} icon={Type}>
          <InputGroup>
            <CyberInput
              value={form.shortDescription}
              onChange={(v) => setForm((f) => ({ ...f, shortDescription: v }))}
              placeholder="Resumen de 1 o 2 líneas sobre la función de este agente..."
              maxLength={120}
              required
            />
          </InputGroup>
        </Field>

        <Field label={t("create.setup.generalDescLabel")} icon={AlignLeft}>
          <InputGroup>
            <CyberTextarea
              value={form.structuredDescription.generalDescription}
              onChange={(v) => updateSD("generalDescription", v)}
              placeholder="Describe el propósito general del RAG, los dominios que abarcará..."
              rows={4}
            />
          </InputGroup>
        </Field>

        <Field label={t("create.setup.specializationLabel")} icon={Sparkles}>
          <InputGroup className="flex flex-col gap-3">
            {form.structuredDescription.specializationAreas.map((area, idx) => (
              <div key={idx} className="relative flex items-center gap-3">
                <span className="mono text-xs text-white/30">{String(idx + 1).padStart(2, "0")}</span>
                <div className="flex-grow">
                  <CyberInput
                    value={area}
                    onChange={(v) => {
                      const updated = [...form.structuredDescription.specializationAreas];
                      updated[idx] = v;
                      updateSD("specializationAreas", updated);
                    }}
                    placeholder="Ej: Seguridad financiera, Análisis de riesgo..."
                    className="w-full text-xs"
                  />
                </div>
                {form.structuredDescription.specializationAreas.length > 1 && (
                  <button
                    type="button"
                    onClick={() => {
                      const updated = form.structuredDescription.specializationAreas.filter((_, i) => i !== idx);
                      updateSD("specializationAreas", updated);
                    }}
                    className="text-white/30 transition-colors hover:text-[var(--accent-red)] p-1"
                     title={t("create.common.delete")}
                  >
                    <X className="h-4 w-4" />
                  </button>
                )}
              </div>
            ))}
            <button
              type="button"
              onClick={() => updateSD("specializationAreas", [...form.structuredDescription.specializationAreas, ""])}
              className="flex w-max items-center gap-1 text-[10px] font-bold uppercase tracking-widest text-[var(--accent-cyan)] transition-colors hover:text-white"
            >
              <Plus className="h-3 w-3" />
              {t("create.setup.addArea")}
            </button>
          </InputGroup>
        </Field>

        <Field label={t("create.setup.recommendedUsesLabel")} icon={Crosshair}>
          <InputGroup className="flex flex-col gap-3">
            {form.structuredDescription.recommendedUses.map((use, idx) => (
              <div key={idx} className="relative flex items-center gap-3">
                <span className="mono text-xs text-white/30">{String(idx + 1).padStart(2, "0")}</span>
                <div className="flex-grow">
                  <CyberInput
                    value={use}
                    onChange={(v) => {
                      const updated = [...form.structuredDescription.recommendedUses];
                      updated[idx] = v;
                      updateSD("recommendedUses", updated);
                    }}
                    placeholder="Ej: Auditoría de cumplimiento normativo..."
                    className="w-full text-xs"
                  />
                </div>
                {form.structuredDescription.recommendedUses.length > 1 && (
                  <button
                    type="button"
                    onClick={() => {
                      const updated = form.structuredDescription.recommendedUses.filter((_, i) => i !== idx);
                      updateSD("recommendedUses", updated);
                    }}
                    className="text-white/30 transition-colors hover:text-[var(--accent-red)] p-1"
                     title={t("create.common.delete")}
                  >
                    <X className="h-4 w-4" />
                  </button>
                )}
              </div>
            ))}
            <button
              type="button"
              onClick={() => updateSD("recommendedUses", [...form.structuredDescription.recommendedUses, ""])}
              className="flex w-max items-center gap-1 text-[10px] font-bold uppercase tracking-widest text-[var(--accent-cyan)] transition-colors hover:text-white"
            >
              <Plus className="h-3 w-3" />
              {t("create.setup.addUse")}
            </button>
          </InputGroup>
        </Field>

        <Field label={t("create.setup.limitationsLabel")} icon={AlertTriangle}>
          <p className="mb-3 text-[10px] text-white/40">
            {t("create.setup.limitationsHint")}
          </p>
          <InputGroup className="flex flex-col gap-3">
            {form.structuredDescription.limitations.map((lim, idx) => (
              <div key={idx} className="relative flex items-center gap-3">
                <span className="mono text-xs text-white/30">{String(idx + 1).padStart(2, "0")}</span>
                <div className="flex-grow">
                  <CyberInput
                    value={lim}
                    onChange={(v) => {
                      const updated = [...form.structuredDescription.limitations];
                      updated[idx] = v;
                      updateSD("limitations", updated);
                    }}
                    placeholder="Ej: La ventana de contexto está limitada a 32k tokens."
                    className="w-full text-xs"
                  />
                </div>
                {form.structuredDescription.limitations.length > 1 && (
                  <button
                    type="button"
                    onClick={() => {
                      const updated = form.structuredDescription.limitations.filter((_, i) => i !== idx);
                      updateSD("limitations", updated);
                    }}
                    className="text-white/30 transition-colors hover:text-[var(--accent-red)] p-1"
                     title={t("create.common.delete")}
                  >
                    <X className="h-4 w-4" />
                  </button>
                )}
              </div>
            ))}
            <button
              type="button"
              onClick={() => updateSD("limitations", [...form.structuredDescription.limitations, ""])}
              className="flex w-max items-center gap-1 text-[10px] font-bold uppercase tracking-widest text-[var(--accent-cyan)] transition-colors hover:text-white"
            >
              <Plus className="h-3 w-3" />
              {t("create.setup.addLimitation")}
            </button>
          </InputGroup>
        </Field>

        <Field label={t("create.setup.otherDetailsLabel")} icon={FileText}>
          <InputGroup>
            <CyberTextarea
              value={form.structuredDescription.otherDetails}
              onChange={(v) => updateSD("otherDetails", v)}
              placeholder="Información adicional relevante (opcional)..."
              rows={3}
            />
          </InputGroup>
        </Field>

        <Field label={t("create.setup.tagsLabel")} icon={Tags}>
          <InputGroup className="flex flex-col gap-3">
            {form.tags.length > 0 && (
              <div className="flex flex-wrap gap-2">
                {form.tags.map((t) => (
                  <span
                    key={t}
                    className="flex items-center gap-2 rounded-full border border-[var(--accent-cyan)]/30 bg-[var(--accent-cyan)]/10 px-3 py-1 text-xs font-medium text-[var(--accent-cyan)] shadow-[0_0_10px_rgba(0,242,255,0.05)]"
                  >
                    #{t}
                    <button
                      onClick={() => removeTag(t)}
                      className="cursor-pointer transition-colors hover:text-white"
                    >
                      <X className="h-3 w-3" />
                    </button>
                  </span>
                ))}
              </div>
            )}
            <CyberInput
              value={tagInput}
              onChange={setTagInput}
              onKeyDown={(e) => {
                if (e.key === "Enter") {
                  e.preventDefault();
                  addTag();
                }
              }}
              placeholder={t("create.setup.tagPlaceholder")}
            />
          </InputGroup>
        </Field>
      </div>

      <StepFooter onBack={onCancel} onNext={next} />
    </>
  );
}
