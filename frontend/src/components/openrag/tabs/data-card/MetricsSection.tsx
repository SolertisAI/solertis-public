"use client";

import { BarChart3 } from "lucide-react";
import { Section, MetricBlock } from "../data-card";
import { AddEvalModelForm } from "./AddEvalModelForm";
import { useLanguage } from "@/context/LanguageContext";

interface EvaluationModelOption {
  id: string;
  provider: string;
  model_name: string;
}

interface EvaluationResult {
  id: string;
  evaluation_model_id: string;
  provider: string;
  model_name: string;
  faithfulness: number;
  answer_relevance: number;
  context_precision: number;
  context_recall: number;
  delta_q: number | null;
  total_test_cases: number;
  evaluated_at: string;
}

interface MetricsSectionProps {
  accent: string;
  isOwner: boolean;
  isEvalRunning: boolean;
  evalJob: { status?: string; progress?: number } | null | undefined;
  onEvaluate: () => void;
  evaluationModels: EvaluationModelOption[];
  evaluationResults: EvaluationResult[];
  selectedModelId: string | null;
  onModelSelect: (modelId: string | null) => void;
  onAddEvalModel?: (data: { provider: string; modelName: string; apiKey: string }) => Promise<void>;
  isUpdatingEvalModels?: boolean;
  /** Callback invocado cuando el creador quiere ver el detalle de una evaluación. Solo visible para isOwner. */
  onViewDetail?: (resultId: string) => void;
  /** Callback para ir a la página de gestión de benchmark (editar preguntas incluso sin evaluaciones) */
  onManageBenchmark?: () => void;
}

export function MetricsSection({
  accent,
  isOwner,
  isEvalRunning,
  evalJob,
  onEvaluate,
  evaluationModels,
  evaluationResults,
  selectedModelId,
  onModelSelect,
  onAddEvalModel,
  isUpdatingEvalModels,
  onViewDetail,
  onManageBenchmark,
}: MetricsSectionProps) {
  const { t } = useLanguage();
  const latestResult = selectedModelId
    ? evaluationResults.find((r) => r.evaluation_model_id === selectedModelId)
    : evaluationResults[0] || null;

  return (
    <Section title={t("tabs.metrics.title")} icon={BarChart3}>
      {evaluationModels.length > 0 && (
        <div className="mb-3">
          <select
            value={selectedModelId ?? ""}
            onChange={(e) => onModelSelect(e.target.value || null)}
            className="w-full rounded-sm border border-white/10 bg-[#111114] p-2 text-[10px] uppercase tracking-widest text-white/70 outline-none focus:border-[var(--accent-cyan)]"
          >
            <option value="" className="bg-[#111114]">
              {t("tabs.metrics.lastEvaluation")}
            </option>
            {evaluationModels.map((em) => (
              <option key={em.id} value={em.id} className="bg-[#111114]">
                {em.provider.toUpperCase()} / {em.model_name}
              </option>
            ))}
          </select>
          {latestResult && (
            <p className="mono mt-1 text-[9px] text-white/30">
              {t("tabs.metrics.evaluated")}{new Date(latestResult.evaluated_at).toLocaleDateString()}
            </p>
          )}
        </div>
      )}

      {isOwner && onAddEvalModel && (
        <div className="mb-3">
          <AddEvalModelForm onAdd={onAddEvalModel} isUpdating={isUpdatingEvalModels} />
        </div>
      )}

      <div className="grid grid-cols-2 gap-3">
        <MetricBlock label={t("tabs.metrics.faithfulness")} value={latestResult?.faithfulness ?? null} accent={accent} />
        <MetricBlock label={t("tabs.metrics.answerRelevance")} value={latestResult?.answer_relevance ?? null} accent={accent} />
        <MetricBlock label={t("tabs.metrics.contextPrecision")} value={latestResult?.context_precision ?? null} accent={accent} />
        <MetricBlock label={t("tabs.metrics.contextRecall")} value={latestResult?.context_recall ?? null} accent={accent} />
      </div>

      {latestResult && latestResult.delta_q != null && (
        <div className="mt-2">
          <span className="mono text-[8px] uppercase tracking-widest text-white/40">
            Semantic Lift (ΔQ):{" "}
            <span className={latestResult.delta_q >= 0 ? "text-[var(--accent-green)]" : "text-[var(--accent-red)]"}>
              {latestResult.delta_q > 0 ? "+" : ""}{latestResult.delta_q.toFixed(3)}
            </span>
          </span>
        </div>
      )}

      {isOwner && (
        <div className="mt-3 flex flex-col gap-2">
          {isEvalRunning ? (
            <div className="flex items-center gap-2 rounded border border-[var(--accent-cyan)]/30 bg-[var(--accent-cyan)]/5 px-3 py-2">
              <div className="h-2 w-2 animate-pulse rounded-full bg-[var(--accent-cyan)]" />
              <span className="mono text-[10px] text-[var(--accent-cyan)]">
                {t("tabs.metrics.evaluating")} {evalJob?.status === 'processing' ? `${Math.round((evalJob.progress || 0) * 100)}%` : t("tabs.metrics.queued")}
              </span>
            </div>
          ) : (
            <button
              onClick={onEvaluate}
              className="mono rounded bg-white/10 px-3 py-1.5 text-[10px] font-bold uppercase tracking-widest text-white/70 transition-colors hover:bg-[var(--accent-cyan)] hover:text-black"
            >
              {t("tabs.metrics.evaluateRagas")}
            </button>
          )}

          {/* Botón de transparencia: visible solo para el creador cuando existe un resultado */}
          {latestResult && onViewDetail && (
            <button
              onClick={() => onViewDetail(latestResult.id)}
              className="mono w-full rounded border border-white/10 px-3 py-1.5 text-[10px] font-bold uppercase tracking-widest text-white/50 transition-all hover:border-[var(--accent-cyan)]/50 hover:bg-[var(--accent-cyan)]/5 hover:text-[var(--accent-cyan)]"
            >
              {t("tabs.metrics.viewBenchmarkDetail")}
            </button>
          )}

          {/* Botón para gestionar benchmark (siempre visible para el creador) */}
          {onManageBenchmark && (
            <button
              onClick={onManageBenchmark}
              className="mono w-full rounded border border-white/10 px-3 py-1.5 text-[10px] font-bold uppercase tracking-widest text-white/50 transition-all hover:border-[var(--accent-cyan)]/50 hover:bg-[var(--accent-cyan)]/5 hover:text-[var(--accent-cyan)]"
            >
              {t("tabs.metrics.manageBenchmark")}
            </button>
          )}
        </div>
      )}
    </Section>
  );
}
