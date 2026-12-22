"use client";
import { useCreateRag } from "@/context/CreateRagContext";

import { useLanguage } from "@/context/LanguageContext";
import { ListChecks, Cpu, MessageSquare, FileText, Users } from "lucide-react";
import { genId, type EvaluationModelEntry } from "@/data/create-rag";
import {
  StepHeader,
  StepFooter,
  InputGroup,
  FieldLabel,
  CyberTextarea,
  CyberInput,
  ProviderApiKeyRow,
} from "./FormPrimitives";


export function BenchmarkStep() {
  const { form, setForm, next, back } = useCreateRag();
  const { t } = useLanguage();

  function addBenchmark() {
    setForm((f) => ({
      ...f,
      benchmarks: [...f.benchmarks, { id: genId("bench"), question: "", idealAnswer: "" }],
    }));
  }
  function updateBenchmark(id: string, field: "question" | "idealAnswer", value: string) {
    setForm((f) => ({
      ...f,
      benchmarks: f.benchmarks.map((b) =>
        b.id === id ? { ...b, [field]: value } : b,
      ),
    }));
  }
  function removeBenchmark(id: string) {
    setForm((f) => ({
      ...f,
      benchmarks:
        f.benchmarks.length > 1
          ? f.benchmarks.filter((b) => b.id !== id)
          : f.benchmarks,
    }));
  }

  return (
    <>
      <StepHeader
        icon={ListChecks}
        title={t("create.benchmarks.title")}
        subtitle={t("create.benchmarks.subtitle")}
      />

      <div className="flex max-w-2xl flex-col gap-8">
        {/* Benchmarks Section */}
        <div>
          <FieldLabel icon={ListChecks}>{t("create.benchmarks.testLabel")}</FieldLabel>
          <p className="mb-4 text-xs text-white/50">
            {t("create.benchmarks.testDesc")}
          </p>
          <div className="flex flex-col gap-4">
            {form.benchmarks.map((b, idx) => (
              <div key={b.id} className="relative rounded-lg border border-white/10 bg-black/20 p-4">
                <span className="mono absolute left-4 top-4 text-xs font-bold text-white/20">
                  #{String(idx + 1).padStart(2, "0")}
                </span>
                <div className="ml-8 flex flex-col gap-4">
                  <InputGroup className="flex-col !gap-2">
                    <div className="flex items-center gap-2">
                      <MessageSquare className="h-4 w-4 text-[var(--accent-cyan)]" />
                      <label htmlFor={`benchmark-question-${idx}`} className="mono text-[10px] uppercase text-white/40">{t("create.benchmarks.question")}</label>
                    </div>
                    <CyberTextarea
                      id={`benchmark-question-${idx}`}
                      name={`benchmark-question-${idx}`}
                      value={b.question}
                      onChange={(v) => updateBenchmark(b.id, "question", v)}
                      onBlur={(v) => updateBenchmark(b.id, "question", v)}
                      placeholder="Ej: ¿Cuáles son las cláusulas de rescisión del contrato de arrendamiento?"
                      rows={2}
                      className="w-full"
                      aria-label={`Pregunta Benchmark ${idx + 1}`}
                    />
                  </InputGroup>
                  <InputGroup className="flex-col !gap-2">
                    <div className="flex items-center gap-2">
                      <FileText className="h-4 w-4 text-[var(--accent-cyan)]" />
                      <label htmlFor={`benchmark-idealAnswer-${idx}`} className="mono text-[10px] uppercase text-white/40">{t("create.benchmarks.idealAnswer")}</label>
                    </div>
                    <CyberTextarea
                      id={`benchmark-idealAnswer-${idx}`}
                      name={`benchmark-idealAnswer-${idx}`}
                      value={b.idealAnswer}
                      onChange={(v) => updateBenchmark(b.id, "idealAnswer", v)}
                      onBlur={(v) => updateBenchmark(b.id, "idealAnswer", v)}
                      placeholder="Ej: Las cláusulas de rescisión establecen que el contrato puede terminarse por mutuo acuerdo, incumplimiento de pago por más de 30 días, o por decisión unilateral del arrendador con 60 días de preaviso."
                      rows={3}
                      className="w-full"
                      aria-label={`Respuesta Ideal Benchmark ${idx + 1}`}
                    />
                  </InputGroup>
                </div>
                {form.benchmarks.length > 1 && (
                  <button
                    onClick={() => removeBenchmark(b.id)}
                    className="absolute right-4 top-4 text-white/30 transition-colors hover:text-[var(--accent-red)]"
                    title={t("create.common.deleteBenchmark")}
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
            onClick={addBenchmark}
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
            {t("create.benchmarks.addBenchmark")}
          </button>

          {/* Panel Informativo — Benchmarks de la Comunidad */}
          <div className="mt-6 rounded-lg border border-[var(--accent-cyan)]/20 bg-[var(--accent-cyan)]/5 p-4">
            <div className="flex items-start gap-3">
              <Users className="mt-0.5 h-4 w-4 shrink-0 text-[var(--accent-cyan)]" />
              <div>
                <p className="mono text-xs font-bold uppercase tracking-wider text-white/80">
                  {t("create.benchmarks.communityTitle")}
                </p>
                <p className="mt-1 text-xs text-white/50">
                  {t("create.benchmarks.communityDesc")}
                </p>
              </div>
            </div>
          </div>
        </div>

        {/* Evaluation Models Section */}
        <div>
          <FieldLabel icon={Cpu}>{t("create.benchmarks.evalModelsTitle")}</FieldLabel>
          <p className="mb-4 text-xs text-white/50">
            {t("create.benchmarks.evalModelsDesc")}
          </p>
          <div className="flex flex-col gap-4">
            {form.evaluationModels.map((em, idx) => (
              <EvaluationModelCard
                key={em.id}
                entry={em}
                index={idx}
                canRemove={form.evaluationModels.length > 0}
                onChange={(patch) => {
                  setForm((f) => ({
                    ...f,
                    evaluationModels: f.evaluationModels.map((m) =>
                      m.id === em.id ? { ...m, ...patch } : m
                    ),
                  }));
                }}
                onRemove={() => {
                  setForm((f) => ({
                    ...f,
                    evaluationModels: f.evaluationModels.filter((m) => m.id !== em.id),
                  }));
                }}
              />
            ))}
          </div>
          <button
            type="button"
            onClick={() =>
              setForm((f) => ({
                ...f,
                evaluationModels: [
                  ...f.evaluationModels,
                  { id: genId("evm"), provider: "deepseek", modelName: "deepseek-chat", apiKey: "" },
                ],
              }))
            }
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
            {t("create.benchmarks.addEvalModel")}
          </button>
        </div>
      </div>

      <StepFooter onBack={back} onNext={next} />
    </>
  );
}

function EvaluationModelCard({
  entry,
  index,
  canRemove,
  onChange,
  onRemove,
}: {
  entry: EvaluationModelEntry;
  index: number;
  canRemove: boolean;
  onChange: (patch: Partial<EvaluationModelEntry>) => void;
  onRemove: () => void;
}) {
  const { t } = useLanguage();
  return (
    <div className="relative rounded-lg border border-white/10 bg-black/20 p-4">
      <span className="mono absolute left-4 top-4 text-xs font-bold text-white/20">
        #{String(index + 1).padStart(2, "0")}
      </span>
      <div className="ml-8">
        <ProviderApiKeyRow entry={entry} onChange={onChange} />
      </div>
      {canRemove && (
        <button
          type="button"
          onClick={onRemove}
          className="absolute right-4 top-4 text-white/30 transition-colors hover:text-[var(--accent-red)]"
          title={t("create.common.deleteModel")}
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
  );
}
