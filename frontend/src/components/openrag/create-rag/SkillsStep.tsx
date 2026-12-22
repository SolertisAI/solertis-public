"use client";
import { useCreateRag } from "@/context/CreateRagContext";
import type { CreateRagForm } from "@/data/create-rag";

import { useLanguage } from "@/context/LanguageContext";
import { FileText, UploadCloud, FileCode } from "lucide-react";
import { genId } from "@/data/create-rag";
import { toast } from "sonner";
import { useRef } from "react";
import {
  StepHeader,
  StepFooter,
  InputGroup,
  MiniLabel,
  TrashButton,
  AddButton,
  CyberInput,
} from "./FormPrimitives";

export function SkillsStep() {
  const { form, setForm, next, back } = useCreateRag();
  const { t } = useLanguage();
  const fileInputsRef = useRef<Record<string, HTMLInputElement | null>>({});

  function addSkill() {
    setForm((f) => ({
      ...f,
      skills: [
        ...f.skills,
        { id: genId("skill"), name: "", description: "", content: "" },
      ],
    }));
  }

  function removeSkill(id: string) {
    setForm((f) => ({
      ...f,
      skills: f.skills.length > 0 ? f.skills.filter((s) => s.id !== id) : f.skills,
    }));
  }

  function updateSkill(id: string, patch: Partial<CreateRagForm["skills"][0]>) {
    setForm((f) => ({
      ...f,
      skills: f.skills.map((s) => (s.id === id ? { ...s, ...patch } : s)),
    }));
  }

  const handleFileUpload = (id: string, file: File) => {
    if (!file) return;
    if (!file.name.endsWith(".md")) {
      toast.error(t("create.skills.invalidFormat"), { description: t("create.skills.invalidFormatDesc") });
      return;
    }

    const reader = new FileReader();
    reader.onload = (e) => {
      const textContent = e.target?.result as string;
      updateSkill(id, { content: textContent });
      toast.success(t("create.skills.uploadSuccess"));
    };
    reader.onerror = () => {
      toast.error(t("create.skills.uploadError"), { description: t("create.skills.uploadErrorDesc") });
    };
    reader.readAsText(file);
  };

  return (
    <>
      <StepHeader
        icon={FileText}
        title={t("create.skills.title")}
        subtitle={t("create.skills.subtitle")}
      />

      <div className="flex flex-col gap-6">
        {form.skills.map((skill, idx) => (
          <div
            key={skill.id}
            className="relative rounded-sm border border-white/10 bg-black/40 p-6 transition-all focus-within:border-[var(--accent-cyan)]"
          >
            <TrashButton onClick={() => removeSkill(skill.id)} />

            <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
              <InputGroup className="p-3">
                <MiniLabel>{t("create.skills.nameLabel")}</MiniLabel>
                <CyberInput
                  value={skill.name}
                  onChange={(v) => updateSkill(skill.id, { name: v })}
                  placeholder="Ej: Analisis_Financiero"
                  mono
                  className="text-xs"
                />
              </InputGroup>

              <InputGroup className="p-3">
                <MiniLabel>{t("create.skills.descLabel")}</MiniLabel>
                <CyberInput
                  value={skill.description}
                  onChange={(v) => updateSkill(skill.id, { description: v })}
                  placeholder="Ej: Instrucciones detalladas para auditar balances trimestrales"
                  className="text-xs"
                />
              </InputGroup>

              <div className="md:col-span-2 flex flex-col gap-1.5 p-3">
                <MiniLabel>{t("create.skills.contentLabel")}</MiniLabel>
                <div className="flex items-center gap-3">
                  <input
                    type="file"
                    accept=".md"
                    ref={(el) => { fileInputsRef.current[skill.id] = el; }}
                    onChange={(e) => {
                      const file = e.target.files?.[0];
                      if (file) handleFileUpload(skill.id, file);
                    }}
                    className="hidden"
                  />
                  <button
                    type="button"
                    onClick={() => fileInputsRef.current[skill.id]?.click()}
                    className="mono flex items-center gap-2 border border-white/10 bg-white/5 hover:bg-white/10 px-4 py-2 text-[10px] font-bold uppercase tracking-widest text-white transition-colors"
                  >
                    <UploadCloud className="h-3.5 w-3.5" />
                    {t("create.skills.selectFile")}
                  </button>

                  <div className="flex items-center gap-1.5 text-xs text-white/50">
                    <FileCode className="h-4 w-4 text-[var(--accent-cyan)]" />
                    {skill.content ? (
                      <span className="mono text-[10px] text-[var(--accent-green)] uppercase">
                        {`>> CARGADO_CORRECTAMENTE (${skill.content.length} caracteres)`}
                      </span>
                    ) : (
                      <span className="mono text-[10px] text-white/30 uppercase">
                        Sin archivo cargado
                      </span>
                    )}
                  </div>
                </div>
              </div>
            </div>
          </div>
        ))}
      </div>

      <AddButton onClick={addSkill} label={t("create.skills.addSkill")} />

      <StepFooter onBack={back} onNext={next} />
    </>
  );
}
