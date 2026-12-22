"use client";

import { useState, useCallback, useMemo, useEffect } from "react";
import { ArrowLeft, BarChart3, AlertCircle, Plus, Save, Undo2, TriangleAlert } from "lucide-react";
import type { EvalDetailResult } from "@/types/api";
import { EvalCaseCard } from "./EvalCaseCard";
import { CommunitySearchBar } from "./CommunitySearchBar";
import { CommunityBenchmarkCard } from "./CommunityBenchmarkCard";
import { useConfirm } from "@/context/ConfirmationContext";
import { toast } from "sonner";
import { ragService } from "@/services/ragService";
import type { CommunityBenchmarkRef } from "@/types/api";
import { useLanguage } from "@/context/LanguageContext";

interface TestCaseDraft {
  id: string;
  question: string;
  ground_truth: string;
}

interface EvalDetailPageProps {
  result: EvalDetailResult | null;
  ragTitle: string;
  ragId: string;
  accent?: string;
  isOwner: boolean;
  onBack: () => void;
  onSaveBenchmarks: (testCases: TestCaseDraft[]) => Promise<void>;
  initialBenchmarks?: TestCaseDraft[];
  communityRefs?: CommunityBenchmarkRef[];
  onCommunityChange?: () => void;
}

function GlobalMetric({ label, value, isNA }: { label: string; value: number | null; isNA?: boolean }) {
  const pct = value != null ? (value * 100).toFixed(1) : null;
  const color = value != null
    ? value >= 0.8 ? "text-[var(--accent-green)]"
      : value >= 0.5 ? "text-yellow-400"
      : "text-[var(--accent-red)]"
    : "text-white/20";

  return (
    <div className="flex flex-col items-center gap-1 rounded-lg border border-white/10 bg-black/30 px-5 py-4">
      <span className={`mono text-2xl font-bold ${color}`}>
        {isNA || pct === null ? "N/A" : `${pct}%`}
      </span>
      <span className="mono text-[9px] uppercase tracking-widest text-white/40">{label}</span>
    </div>
  );
}

function generateId(): string {
  return `tc_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
}

function detailsToDrafts(result: EvalDetailResult | null): TestCaseDraft[] {
  if (!result) return [];
  const details = Array.isArray(result.details) ? result.details : [];
  return details.map((d) => ({
    id: d.testCaseId || generateId(),
    question: d.question,
    ground_truth: d.groundTruth || "",
  }));
}

export function EvalDetailPage({
  result, ragTitle, ragId, accent, isOwner, onBack, onSaveBenchmarks, initialBenchmarks, communityRefs, onCommunityChange,
}: EvalDetailPageProps) {
  const { t, lang } = useLanguage();
  const [tempTestCases, setTempTestCases] = useState<TestCaseDraft[]>(
    () => initialBenchmarks || detailsToDrafts(result)
  );
  const [editingId, setEditingId] = useState<string | null>(null);
  const [isSaving, setIsSaving] = useState(false);
  const [removingId, setRemovingId] = useState<string | null>(null);
  const confirm = useConfirm();

  const handleRemoveCommunity = useCallback(async (refId: string) => {
    setRemovingId(refId);
    try {
      await ragService.removeCommunityBenchmark(ragId, refId);
      toast.success(t("dashboard.evalDetail.toastCommunityRemoved"));
      onCommunityChange?.();
    } catch {
      toast.error(t("dashboard.evalDetail.toastCommunityRemoveError"));
    } finally {
      setRemovingId(null);
    }
  }, [ragId, onCommunityChange, t]);

  const originalList = useMemo(
    () => initialBenchmarks || detailsToDrafts(result),
    [result, initialBenchmarks]
  );

  const isDirty = useMemo(() => {
    if (tempTestCases.length !== originalList.length) return true;
    return tempTestCases.some((tc, i) => {
      const orig = originalList[i];
      return !orig || tc.question !== orig.question || tc.ground_truth !== orig.ground_truth;
    });
  }, [tempTestCases, originalList]);

  // Sincronizar el estado local cuando el prop inicial de benchmarks cambia (ej. tras guardar e invalidar la caché)
  // pero solo si no hay cambios locales sin guardar (isDirty es false) para evitar sobrescribir ediciones del usuario
  useEffect(() => {
    if (!isDirty) {
      setTempTestCases(originalList);
    }
  }, [originalList, isDirty]);

  const handleAddLocally = useCallback(async () => {
    const ok = await confirm({
      title: t("dashboard.evalDetail.dialogAddTitle"),
      description: t("dashboard.evalDetail.dialogAddDesc"),
      confirmText: t("dashboard.evalDetail.dialogAddConfirm"),
    });
    if (!ok) return;
    const newTc: TestCaseDraft = { id: generateId(), question: "", ground_truth: "" };
    setTempTestCases((prev) => [...prev, newTc]);
    setEditingId(newTc.id);
  }, [confirm, t]);

  const handleDeleteLocally = useCallback(async (id: string) => {
    const ok = await confirm({
      title: t("dashboard.evalDetail.dialogDeleteTitle"),
      description: t("dashboard.evalDetail.dialogDeleteDesc"),
      confirmText: t("dashboard.evalDetail.dialogDeleteConfirm"),
      destructive: true,
    });
    if (!ok) return;
    setTempTestCases((prev) => prev.filter((tc) => tc.id !== id));
    setEditingId((prev) => (prev === id ? null : prev));
  }, [confirm, t]);

  const handleStartEdit = useCallback((id: string) => {
    setEditingId(id);
  }, []);

  const handleCancelEdit = useCallback(() => {
    setEditingId(null);
  }, []);

  const handleSaveEdit = useCallback((id: string, question: string, groundTruth: string) => {
    setTempTestCases((prev) =>
      prev.map((tc) => (tc.id === id ? { ...tc, question, ground_truth: groundTruth } : tc))
    );
    setEditingId(null);
  }, []);

  const handleSaveAll = useCallback(async () => {
    if (tempTestCases.length === 0 && (communityRefs || []).length === 0) {
      toast.error(t("dashboard.evalDetail.toastMinQuestionsRequired"));
      return;
    }
    const ok = await confirm({
      title: t("dashboard.evalDetail.dialogSaveTitle"),
      description: t("dashboard.evalDetail.dialogSaveDesc"),
      confirmText: t("dashboard.evalDetail.dialogSaveConfirm"),
      destructive: true,
    });
    if (!ok) return;
    setIsSaving(true);
    try {
      await onSaveBenchmarks(tempTestCases);
    } finally {
      setIsSaving(false);
    }
  }, [tempTestCases, communityRefs, onSaveBenchmarks, confirm, t]);

  const handleDiscard = useCallback(() => {
    setTempTestCases([...originalList]);
    setEditingId(null);
  }, [originalList]);

  const hasMetrics = result != null && result.faithfulness != null;
  const isCold = result === null;

  const localeMap: Record<string, string> = { es: "es-AR", en: "en-US", zh: "zh-CN", pt: "pt-BR" };
  const currentLocale = localeMap[lang] || "es-AR";

  return (
    <main className="mx-auto max-w-4xl px-4 py-10 sm:px-6 lg:px-8">

      {/* Botón de regreso */}
      <button
        onClick={onBack}
        className="mb-8 flex items-center gap-2 text-[10px] font-bold uppercase tracking-widest text-white/40 transition-colors hover:text-white"
      >
        <ArrowLeft className="h-4 w-4" />
        {t("dashboard.evalDetail.backToNode")}
      </button>

      {/* Encabezado */}
      <div className="mb-8">
        <div className="mb-1 flex items-center gap-2">
          <BarChart3 className="h-5 w-5" style={{ color: accent || "var(--accent-cyan)" }} />
          <h1 className="pixel-clean text-2xl font-bold tracking-tight text-white sm:text-3xl">
            {isCold ? t("dashboard.evalDetail.gestionarBenchmark") : t("dashboard.evalDetail.detalleEvaluacionRagas")}
          </h1>
        </div>
        <p className="mt-1 text-sm text-white/50">
          {t("dashboard.evalDetail.nodo")}:{" "}
          <span className="font-semibold" style={{ color: accent || "var(--accent-cyan)" }}>
            {ragTitle}
          </span>
        </p>
        {result && !isCold && (
          <p className="mono mt-1 text-[11px] text-white/35">
            {t("dashboard.evalDetail.modelo")}:{" "}
            <span className="text-white/60">
              {result.provider.toUpperCase()} / {result.model_name}
            </span>
            {" · "}
            {t("dashboard.evalDetail.evaluado")}:{" "}
            <span className="text-white/60">
              {new Date(result.evaluated_at).toLocaleDateString(currentLocale, {
                year: "numeric", month: "long", day: "numeric", hour: "2-digit", minute: "2-digit",
              })}
            </span>
            {" · "}
            <span className="text-white/60">{t("dashboard.evalDetail.testCasesCount").replace("{count}", String(result.total_test_cases))}</span>
          </p>
        )}
        {isCold && (
          <p className="mono mt-1 text-[11px] text-white/35">
            {t("dashboard.evalDetail.sinEvaluacionesPrevias")}
          </p>
        )}
      </div>

      {/* Métricas globales — solo cuando hay resultado */}
      {hasMetrics && (
        <div className="mb-8 grid grid-cols-2 gap-3 sm:grid-cols-4">
          <GlobalMetric label="Faithfulness" value={result.faithfulness} />
          <GlobalMetric label="Ans. Relevance" value={result.answer_relevance} />
          <GlobalMetric label="Ctx. Precision" value={result.context_precision} />
          <GlobalMetric label="Ctx. Recall" value={result.context_recall} />
        </div>
      )}

      {/* Cuando no hay métricas (cold start o después de invalidar) */}
      {!hasMetrics && !isCold && (
        <div className="mb-8 grid grid-cols-2 gap-3 sm:grid-cols-4">
          <GlobalMetric label="Faithfulness" value={null} isNA />
          <GlobalMetric label="Ans. Relevance" value={null} isNA />
          <GlobalMetric label="Ctx. Precision" value={null} isNA />
          <GlobalMetric label="Ctx. Recall" value={null} isNA />
        </div>
      )}

      {/* Delta Q */}
      {result?.delta_q != null && (
        <div className="mb-8 rounded-lg border border-white/5 bg-white/[0.02] px-5 py-3">
          <span className="mono text-[11px] text-white/40">
            {t("dashboard.evalDetail.semanticLift")}{" "}
            <span
              className={
                result.delta_q >= 0
                  ? "font-bold text-[var(--accent-green)]"
                  : "font-bold text-[var(--accent-red)]"
              }
            >
              {result.delta_q > 0 ? "+" : ""}
              {result.delta_q.toFixed(3)}
            </span>
          </span>
        </div>
      )}

      {/* Barra de acciones cuando hay cambios sin guardar — solo en modo gestión */}
      {isDirty && isOwner && isCold && (
        <div className="mb-6 flex items-center gap-3 rounded-lg border border-[var(--accent-amber)]/30 bg-[var(--accent-amber)]/5 px-4 py-3">
          <TriangleAlert className="h-4 w-4 shrink-0 text-[var(--accent-amber)]" />
          <span className="mono flex-1 text-[10px] text-white/60">
            {t("dashboard.evalDetail.unsavedChanges")}
          </span>
          <button
            onClick={handleSaveAll}
            disabled={isSaving}
            className="mono flex items-center gap-1.5 rounded bg-[var(--accent-amber)] px-3 py-1.5 text-[9px] font-bold uppercase tracking-widest text-black transition-colors hover:brightness-110 disabled:opacity-50"
          >
            <Save className="h-3 w-3" />
            {isSaving ? t("dashboard.evalDetail.saving") : t("dashboard.evalDetail.saveChanges")}
          </button>
          <button
            onClick={handleDiscard}
            disabled={isSaving}
            className="mono flex items-center gap-1.5 rounded border border-white/20 px-3 py-1.5 text-[9px] font-bold uppercase tracking-widest text-white/50 transition-colors hover:text-white disabled:opacity-50"
          >
            <Undo2 className="h-3 w-3" />
            {t("dashboard.evalDetail.discard")}
          </button>
        </div>
      )}

      {/* Benchmarks de la Comunidad — buscador (solo en modo gestión / cold start) */}
      {isOwner && isCold && (
        <div className="mb-8 rounded-lg border border-white/5 bg-white/[0.02] p-4">
          <h2 className="mono mb-3 text-[11px] uppercase tracking-widest text-white/40">
            {t("dashboard.evalDetail.searchCommunityTitle")}
          </h2>
          <CommunitySearchBar ragId={ragId} onImported={onCommunityChange} />
        </div>
      )}

      {/* Lista de casos de prueba */}
      <div className="mb-4 flex items-center justify-between">
        <h2 className="mono text-[11px] uppercase tracking-widest text-white/40">
          {hasMetrics ? t("dashboard.evalDetail.testCasesExpand") : t("dashboard.evalDetail.benchmarkQuestions")}
        </h2>
        <span className="mono text-[10px] text-white/25">
          {t("dashboard.evalDetail.ownCount").replace("{count}", String(tempTestCases.length)).replace("{plural}", tempTestCases.length !== 1 ? "s" : "")}
          {(communityRefs || []).length > 0 && ` · ${t("dashboard.evalDetail.communityCount").replace("{count}", String(communityRefs!.length)).replace("{plural}", communityRefs!.length !== 1 ? "s" : "")}`}
        </span>
      </div>

      {tempTestCases.length === 0 && (communityRefs || []).length === 0 ? (
        <div className="flex flex-col items-center gap-3 rounded-lg border border-white/10 bg-white/[0.02] py-12">
          <AlertCircle className="h-8 w-8 text-white/20" />
          {isCold ? (
            <>
              <p className="mono text-sm text-white/30">
                {t("dashboard.evalDetail.noQuestionsDefined")}
              </p>
              <p className="mono text-[10px] text-white/20">
                {t("dashboard.evalDetail.noQuestionsHint")}
              </p>
            </>
          ) : (
            <>
              <p className="mono text-sm text-white/30">
                {t("dashboard.evalDetail.noDetailData")}
              </p>
              <p className="mono text-[10px] text-white/20">
                {t("dashboard.evalDetail.noDetailDataHint")}
              </p>
            </>
          )}
        </div>
      ) : (
        <div className="flex flex-col gap-3">
          {/* Preguntas propias */}
          {tempTestCases.map((tc, idx) => {
            const detail = result?.details?.find((d: any) => String(d.testCaseId) === String(tc.id)) || result?.details?.[idx];
            return (
              <EvalCaseCard
                key={tc.id}
                item={{
                  testCaseId: tc.id,
                  question: tc.question,
                  groundTruth: tc.ground_truth,
                  generatedAnswer: detail?.generatedAnswer ?? "",
                  contexts: detail?.contexts ?? [],
                  faithfulness: detail?.faithfulness ?? result?.faithfulness ?? null,
                  answerRelevance: detail?.answerRelevance ?? result?.answer_relevance ?? null,
                  contextPrecision: detail?.contextPrecision ?? result?.context_precision ?? null,
                  contextRecall: detail?.contextRecall ?? result?.context_recall ?? null,
                  contextsFound: detail?.contextsFound ?? (detail?.contexts?.length || 0),
                  nodesRetrieved: detail?.nodesRetrieved ?? [],
                  sourceRagName: detail?.sourceRagName as string | undefined,
                }}
                index={idx}
                accent={accent}
                isOwner={isOwner && isCold}
                isEditing={editingId === tc.id && isCold}
                onStartEdit={isCold ? () => handleStartEdit(tc.id) : undefined}
                onCancelEdit={isCold ? handleCancelEdit : undefined}
                onSaveEdit={isCold ? (q, gt) => handleSaveEdit(tc.id, q, gt) : undefined}
                onDelete={isCold ? () => handleDeleteLocally(tc.id) : undefined}
              />
            );
          })}

          {/* Benchmarks Comunitarios Importados — listados al final de las preguntas */}
          {(communityRefs || []).length > 0 && (
            <div className="mt-4 space-y-3 pt-2">
              <div className="flex items-center gap-2 border-t border-white/5 pt-4">
                <span className="mono text-[10px] uppercase tracking-widest text-[var(--accent-cyan)] font-bold">
                  {t("dashboard.evalDetail.communityLinkedTitle").replace("{count}", String(communityRefs!.length))}
                </span>
              </div>
              <div className="space-y-2">
                {communityRefs!.map((ref) => (
                  <CommunityBenchmarkCard
                    key={ref.sourceRagId || ref.id}
                    benchmarkRef={ref}
                    onRemove={() => handleRemoveCommunity(ref.id)}
                    isRemoving={removingId === ref.id}
                  />
                ))}
              </div>
            </div>
          )}
        </div>
      )}

      {/* Botón "+" para agregar — solo en modo gestión */}
      {isOwner && isCold && (
        <button
          onClick={handleAddLocally}
          className="mt-6 flex w-full items-center justify-center gap-2 rounded-lg border-2 border-dashed border-white/15 py-5 text-white/40 transition-all hover:border-[var(--accent-cyan)]/50 hover:text-[var(--accent-cyan)]"
        >
          <Plus className="h-5 w-5" />
          <span className="mono text-[10px] font-bold uppercase tracking-widest">
            {t("dashboard.evalDetail.addQuestion")}
          </span>
        </button>
      )}
    </main>
  );
}

