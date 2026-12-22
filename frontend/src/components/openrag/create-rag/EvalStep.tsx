"use client";
import { useCreateRag } from "@/context/CreateRagContext";
import { useLanguage } from "@/context/LanguageContext";

import { Users, UserPlus, Type } from "lucide-react";
import { genId, type CreateRagForm } from "@/data/create-rag";
import {
  StepHeader,
  StepFooter,
  InputGroup,
  FieldLabel,
  CyberTextarea,
} from "./FormPrimitives";


export function EvalStep() {
  const { form, setForm, next, back } = useCreateRag();
  const { t } = useLanguage();

  function addQuestion() {
    setForm((f) => ({
      ...f,
      contributorQuestions: [
        ...(f.contributorQuestions || []),
        { id: genId("q"), text: "", placeholder: "" },
      ],
    }));
  }
  function updateQuestion(id: string, field: keyof CreateRagForm["contributorQuestions"][0], value: string) {
    setForm((f) => ({
      ...f,
      contributorQuestions: f.contributorQuestions.map((q) =>
        q.id === id ? { ...q, [field]: value } : q,
      ),
    }));
  }
  function removeQuestion(id: string) {
    setForm((f) => ({
      ...f,
      contributorQuestions:
        f.contributorQuestions.length > 1
          ? f.contributorQuestions.filter((q) => q.id !== id)
          : f.contributorQuestions,
    }));
  }

  return (
    <>
      <StepHeader
        icon={Users}
        title={t("create.eval.title")}
        subtitle={t("create.eval.subtitle")}
      />

      <div className="flex max-w-2xl flex-col gap-8">
        <div>
          <FieldLabel icon={UserPlus}>{t("create.eval.questionsLabel")}</FieldLabel>
          <p className="mb-4 text-xs text-white/50">
            {t("create.eval.questionsDesc")}
          </p>
          <div className="flex flex-col gap-6">
            {(form.contributorQuestions || []).map((q, idx) => (
              <div key={q.id} className="relative rounded-lg border border-white/10 bg-black/20 p-4">
                <span className="mono absolute left-4 top-4 text-xs font-bold text-white/20">
                  #{String(idx + 1).padStart(2, "0")}
                </span>
                
                <div className="ml-8 flex flex-col gap-4">
                  <InputGroup className="flex-col !gap-2">
                    <div className="flex items-center gap-2">
                      <Type className="h-4 w-4 text-[var(--accent-cyan)]" />
                      <span className="mono text-[10px] uppercase text-white/40">{t("create.eval.questionLabel")}</span>
                    </div>
                    <CyberTextarea
                      value={q.text || ""}
                      onChange={(v) => updateQuestion(q.id, "text", v)}
                      placeholder="Ej: ¿Consideras que la respuesta es correcta?"
                      rows={2}
                      className="w-full"
                    />
                  </InputGroup>
                </div>
                
                {form.contributorQuestions.length > 1 && (
                  <button
                    onClick={() => removeQuestion(q.id)}
                    className="absolute right-4 top-4 text-white/30 transition-colors hover:text-[var(--accent-red)]"
                    title={t("create.common.deleteQuestion")}
                  >
                    <svg
                      xmlns="http://www.w3.org/2000/svg"
                      width="14"
                      height="14"
                      viewBox="0 0 24 24"
                      fill="none"
                      stroke="currentColor"
                      strokeWidth="2"
                      strokeLinecap="round"
                      strokeLinejoin="round"
                    >
                      <path d="M18 6 6 18" />
                      <path d="m6 6 12 12" />
                    </svg>
                  </button>
                )}
              </div>
            ))}
          </div>
          <button
            onClick={addQuestion}
            className="mt-4 flex w-max items-center gap-1 text-[10px] font-bold uppercase tracking-widest text-[var(--accent-cyan)] transition-colors hover:text-white"
          >
            <svg
              xmlns="http://www.w3.org/2000/svg"
              width="12"
              height="12"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="2"
              strokeLinecap="round"
              strokeLinejoin="round"
            >
              <path d="M5 12h14" />
              <path d="M12 5v14" />
            </svg>
            {t("create.eval.addQuestion")}
          </button>
        </div>
      </div>

      <StepFooter onBack={back} onNext={next} />
    </>
  );
}
