"use client";

import { useState } from "react";
import { ChevronDown, ChevronUp, MessageSquare, CheckCircle, Bot, BarChart3, Pencil, Trash2 } from "lucide-react";
import type { EvalDetailItem } from "@/types/api";
import { ContextChunks } from "./ContextChunks";
import { useLanguage } from "@/context/LanguageContext";

interface EvalCaseCardProps {
  item: EvalDetailItem;
  index: number;
  accent?: string;
  isOwner?: boolean;
  isEditing?: boolean;
  onStartEdit?: () => void;
  onCancelEdit?: () => void;
  onSaveEdit?: (question: string, groundTruth: string) => void;
  onDelete?: () => void;
}

/** Devuelve color semántico según score RAGAS (0–1) */
const scoreColor = (score: number): string => {
  if (score >= 0.8) return "text-[var(--accent-green)]";
  if (score >= 0.5) return "text-yellow-400";
  return "text-[var(--accent-red)]";
};

/** Mini badge de métrica individual */
function MetricBadge({ label, value }: { label: string; value: number | null }) {
  if (value == null) {
    return (
      <div className="flex flex-col items-center gap-0.5">
        <span className="mono text-sm font-bold text-white/20">N/A</span>
        <span className="mono text-[8px] uppercase tracking-widest text-white/30">{label}</span>
      </div>
    );
  }
  return (
    <div className="flex flex-col items-center gap-0.5">
      <span className={`mono text-sm font-bold ${scoreColor(value)}`}>
        {(value * 100).toFixed(0)}%
      </span>
      <span className="mono text-[8px] uppercase tracking-widest text-white/30">{label}</span>
    </div>
  );
}

/**
 * Tarjeta colapsable que muestra el detalle de un caso de prueba RAGAS.
 * Por defecto está colapsada para mejorar la legibilidad cuando hay muchos casos.
 */
export function EvalCaseCard({
  item, index, accent,
  isOwner, isEditing,
  onStartEdit, onCancelEdit, onSaveEdit, onDelete,
}: EvalCaseCardProps) {
  const { t } = useLanguage();
  const [isExpanded, setIsExpanded] = useState(false);
  const [editQuestion, setEditQuestion] = useState(item.question);
  const [editGroundTruth, setEditGroundTruth] = useState(item.groundTruth || "");

  const avgScore = (item.faithfulness != null && item.answerRelevance != null
    && item.contextPrecision != null && item.contextRecall != null)
    ? (item.faithfulness + item.answerRelevance + item.contextPrecision + item.contextRecall) / 4
    : null;

  const isCommunity = !!item.sourceRagName;

  const handleStartEdit = () => {
    setEditQuestion(item.question);
    setEditGroundTruth(item.groundTruth || "");
    onStartEdit?.();
  };

  const handleSave = () => {
    onSaveEdit?.(editQuestion, editGroundTruth);
  };

  return (
    <div className="overflow-hidden rounded-lg border border-white/10 bg-black/30 transition-all">
      {/* Cabecera */}
      {isCommunity ? (
        <div className="flex items-center gap-3 px-5 py-4">
          <span className="mono mt-0.5 shrink-0 rounded border border-[var(--accent-cyan)]/20 bg-[var(--accent-cyan)]/10 px-2 py-0.5 text-[10px] text-[var(--accent-cyan)]/70">
            #{String(index + 1).padStart(2, "0")}
          </span>
          <div className="flex-1">
            <p className="mono text-[10px] uppercase tracking-widest text-[var(--accent-cyan)]/50">
              {t("dashboard.evalDetail.communityBadge").replace("{name}", item.sourceRagName || "")}
            </p>
          </div>
          {avgScore != null && (
            <span className={`mono text-xs font-bold ${scoreColor(avgScore)}`}>
              {(avgScore * 100).toFixed(0)}% avg
            </span>
          )}
          <button
            onClick={() => setIsExpanded((v) => !v)}
            className="text-white/30"
          >
            {isExpanded ? <ChevronUp className="h-4 w-4" /> : <ChevronDown className="h-4 w-4" />}
          </button>
        </div>
      ) : (
      <div
        className="flex w-full items-start justify-between gap-4 px-5 py-4"
      >
        <div className="flex flex-1 items-start gap-3">
          <span
            className="mono mt-0.5 shrink-0 rounded border border-white/10 bg-white/5 px-2 py-0.5 text-[10px] text-white/40"
            style={{ borderColor: accent ? `${accent}33` : undefined }}
          >
            #{String(index + 1).padStart(2, "0")}
          </span>

          {isEditing ? (
            <div className="flex-1 space-y-2">
              <textarea
                value={editQuestion}
                onChange={(e) => setEditQuestion(e.target.value)}
                className="w-full rounded border border-[var(--accent-cyan)]/30 bg-[var(--accent-cyan)]/5 px-3 py-2 text-sm text-white/90 outline-none focus:border-[var(--accent-cyan)]"
                rows={3}
                placeholder={t("dashboard.evalDetail.editQuestionPlaceholder")}
              />
              <textarea
                value={editGroundTruth}
                onChange={(e) => setEditGroundTruth(e.target.value)}
                className="w-full rounded border border-[var(--accent-green)]/30 bg-[var(--accent-green)]/5 px-3 py-2 text-sm text-white/90 outline-none focus:border-[var(--accent-green)]"
                rows={3}
                placeholder={t("dashboard.evalDetail.editGroundTruthPlaceholder")}
              />
            </div>
          ) : (
            <p className="text-sm font-medium text-white/80 leading-snug">
              {isExpanded
                ? item.question
                : item.question.length > 120
                ? item.question.slice(0, 120) + "…"
                : item.question}
            </p>
          )}
        </div>

        {isEditing ? (
          <div className="flex shrink-0 items-center gap-2">
            <button
              onClick={handleSave}
              className="mono rounded bg-[var(--accent-green)] px-2.5 py-1 text-[9px] font-bold uppercase tracking-widest text-black transition-colors hover:brightness-110"
            >
              {t("dashboard.evalDetail.save")}
            </button>
            <button
              onClick={onCancelEdit}
              className="mono rounded border border-white/20 px-2.5 py-1 text-[9px] font-bold uppercase tracking-widest text-white/50 transition-colors hover:text-white"
            >
              {t("dashboard.evalDetail.cancel")}
            </button>
          </div>
        ) : (
          <div className="flex shrink-0 items-center gap-2">
            {avgScore != null && (
              <span className={`mono text-xs font-bold ${scoreColor(avgScore)}`}>
                {(avgScore * 100).toFixed(0)}% avg
              </span>
            )}
            {isOwner && !isEditing && (
              <>
                <button
                  onClick={handleStartEdit}
                  className="text-white/30 transition-colors hover:text-[var(--accent-cyan)]"
                  title={t("dashboard.evalDetail.editQuestionTooltip")}
                >
                  <Pencil className="h-3.5 w-3.5" />
                </button>
                <button
                  onClick={onDelete}
                  className="text-white/30 transition-colors hover:text-red-400"
                  title={t("dashboard.evalDetail.deleteQuestionTooltip")}
                >
                  <Trash2 className="h-3.5 w-3.5" />
                </button>
              </>
            )}
            <button
              onClick={() => setIsExpanded((v) => !v)}
              className="text-white/30"
            >
              {isExpanded ? <ChevronUp className="h-4 w-4" /> : <ChevronDown className="h-4 w-4" />}
              </button>
            </div>
          )}
        </div>
      )}

      {/* Cuerpo expandible */}
      {isExpanded && !isEditing && (
        <div className="border-t border-white/5 px-5 py-5">

          {isCommunity ? (
            <>
              <p className="mono mb-4 text-[10px] text-white/30">
                {t("dashboard.evalDetail.communityNote").replace("{name}", item.sourceRagName || "")}
              </p>
              {item.faithfulness != null && (
                <div className="flex justify-around rounded-lg border border-white/5 bg-white/[0.02] py-4">
                  <MetricBadge label="Faithfulness" value={item.faithfulness} />
                  <MetricBadge label="Ans. Relevance" value={item.answerRelevance} />
                  <MetricBadge label="Ctx. Precision" value={item.contextPrecision} />
                  <MetricBadge label="Ctx. Recall" value={item.contextRecall} />
                </div>
              )}
            </>
          ) : (
          <>
          {item.faithfulness != null && (
            <div className="mb-6 flex justify-around rounded-lg border border-white/5 bg-white/[0.02] py-4">
              <MetricBadge label="Faithfulness" value={item.faithfulness} />
              <MetricBadge label="Ans. Relevance" value={item.answerRelevance} />
              <MetricBadge label="Ctx. Precision" value={item.contextPrecision} />
              <MetricBadge label="Ctx. Recall" value={item.contextRecall} />
            </div>
          )}

          <div className="mb-4">
            <div className="mb-2 flex items-center gap-2">
              <MessageSquare className="h-3.5 w-3.5 text-[var(--accent-cyan)]" />
              <span className="mono text-[10px] uppercase tracking-widest text-[var(--accent-cyan)]">
                {t("dashboard.evalDetail.questionHeader")}
              </span>
            </div>
            <p className="rounded border border-[var(--accent-cyan)]/15 bg-[var(--accent-cyan)]/5 px-4 py-3 text-sm text-white/80 leading-relaxed">
              {item.question}
            </p>
          </div>

          <div className="mb-4">
            <div className="mb-2 flex items-center gap-2">
              <CheckCircle className="h-3.5 w-3.5 text-[var(--accent-green)]" />
              <span className="mono text-[10px] uppercase tracking-widest text-[var(--accent-green)]">
                {t("dashboard.evalDetail.groundTruthHeader")}
              </span>
            </div>
            {item.groundTruth ? (
              <p className="rounded border border-[var(--accent-green)]/15 bg-[var(--accent-green)]/5 px-4 py-3 text-sm text-white/75 leading-relaxed">
                {item.groundTruth}
              </p>
            ) : (
              <p className="mono text-[10px] italic text-white/30">
                {t("dashboard.evalDetail.noGroundTruth")}
              </p>
            )}
          </div>

          {/* Respuesta Generada */}
          <div className="mb-4">
            <div className="mb-2 flex items-center gap-2">
              <Bot className="h-3.5 w-3.5 text-[var(--accent-purple,#a855f7)]" />
              <span className="mono text-[10px] uppercase tracking-widest text-[var(--accent-purple,#a855f7)]">
                {t("dashboard.evalDetail.generatedAnswerHeader")}
              </span>
            </div>
            {item.generatedAnswer ? (
              <p className="rounded border border-purple-500/15 bg-purple-500/5 px-4 py-3 text-sm text-white/75 leading-relaxed whitespace-pre-wrap">
                {item.generatedAnswer}
              </p>
            ) : (
              <p className="mono rounded border border-dashed border-white/5 bg-white/[0.01] px-4 py-3 text-[10px] italic text-white/30">
                {t("dashboard.evalDetail.noGeneratedAnswer")}
              </p>
            )}
          </div>

          {/* Contexto Recuperado */}
          <div className="mb-4">
            <div className="mb-2 flex items-center justify-between">
              <div className="flex items-center gap-2">
                <BarChart3 className="h-3.5 w-3.5 text-white/40" />
                <span className="mono text-[10px] uppercase tracking-widest text-white/40">
                  {t("dashboard.evalDetail.retrievedContextHeader")}
                </span>
              </div>
              <span className="mono text-[9px] text-white/25">
                {t("dashboard.evalDetail.chunksCount").replace("{count}", String(item.contextsFound)).replace("{plural}", item.contextsFound !== 1 ? "s" : "")}
              </span>
            </div>
            {item.contexts && item.contexts.length > 0 ? (
              <ContextChunks contexts={item.contexts} />
            ) : (
              <p className="mono rounded border border-dashed border-white/5 bg-white/[0.01] px-4 py-3 text-[10px] italic text-white/30">
                {t("dashboard.evalDetail.noRetrievedContext")}
              </p>
            )}
          </div>
        </>
      )}
        </div>
      )}
    </div>
  );
}

