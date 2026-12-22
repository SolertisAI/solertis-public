"use client";

import { use, useEffect, useState, useCallback, useRef, useMemo, Suspense } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import { useQueryClient } from "@tanstack/react-query";
import { Footer } from "@/components/openrag/Footer";
import { useAuth } from "@/context/AuthContext";
import { useLanguage } from "@/context/LanguageContext";
import { useRag, useUpdateBenchmarks } from "@/hooks/useRagQueries";
import { ragService } from "@/services/ragService";
import { EvalDetailPage } from "@/components/openrag/eval-detail/EvalDetailPage";
import { toast } from "sonner";
import type { EvalDetailResult } from "@/types/api";
import { DEFAULT_ACCENT } from "@/lib/theme";

function EvalDetailContent({ params }: { params: Promise<{ id: string }> }) {
  const resolvedParams = use(params);
  const router = useRouter();
  const searchParams = useSearchParams();
  const resultId = searchParams.get("resultId");

  const queryClient = useQueryClient();
  const { profile, user, loading: authLoading } = useAuth();
  const { t } = useLanguage();
  const { data: rag, isLoading: isRagLoading, error: ragError } = useRag(resolvedParams.id);
  const updateBenchmarksMutation = useUpdateBenchmarks();

  const [result, setResult] = useState<EvalDetailResult | null>(null);
  const [isLoading, setIsLoading] = useState(!!resultId);
  const [loadError, setLoadError] = useState<string | null>(null);
  const fetchedRef = useRef(false);

  const isOwner = rag?.owner === profile?.username;

  // Cargar el detalle de la evaluación una sola vez
  useEffect(() => {
    if (!rag || !profile) return;
    if (!resultId) return;
    if (!isOwner) {
      toast.error(t("dashboard.evalDetail.accessDenied"), {
        description: t("dashboard.evalDetail.onlyCreator"),
      });
      router.replace(`/rag/${resolvedParams.id}`);
      return;
    }
    if (fetchedRef.current) return;
    fetchedRef.current = true;

    const fetchDetail = async () => {
      try {
        setIsLoading(true);
        const data = await ragService.getEvalDetail(resolvedParams.id, resultId);
        setResult(data);
      } catch (err: any) {
        // En lugar de bloquear la pantalla completa con un error, degradamos suavemente
        // a modo frío/gestión y mostramos una advertencia explicativa en un toast.
        console.warn("[EvalDetail] Error al obtener detalle de evaluación:", err);
        toast.warning(t("dashboard.evalDetail.resultNotFound"), {
          description: t("dashboard.evalDetail.resultInvalidated"),
        });
        setResult(null);
        setLoadError(null);
      } finally {
        setIsLoading(false);
      }
    };

    fetchDetail();
  }, [rag, resultId, profile, resolvedParams.id, router, isOwner]);

  const handleSaveBenchmarks = useCallback(async (testCases: { id: string; question: string; ground_truth: string }[]) => {
    try {
      await updateBenchmarksMutation.mutateAsync({ id: resolvedParams.id, testCases });
      toast.success(t("dashboard.evalDetail.benchmarkUpdated"), {
        description: t("dashboard.evalDetail.prevInvalidated"),
      });
    } catch (err: any) {
      const msg = err?.message || t("dashboard.evalDetail.saveError");
      toast.error(t("dashboard.evalDetail.saveErrorTitle"), { description: msg });
      throw err;
    }
  }, [resolvedParams.id, updateBenchmarksMutation]);

  const handleCommunityChange = useCallback(() => {
    queryClient.invalidateQueries({ queryKey: ["rag", resolvedParams.id] });
  }, [queryClient, resolvedParams.id]);

  const initialBenchmarks = useCallback(() => {
    if (!rag) return undefined;
    const benchmarks = rag.benchmarks;
    if (benchmarks?.test_cases && Array.isArray(benchmarks.test_cases)) {
      return benchmarks.test_cases.map((tc: any) => ({
        id: tc.id || `tc_${Math.random().toString(36).slice(2, 7)}`,
        question: tc.question || "",
        ground_truth: tc.ground_truth || "",
      }));
    }
    return undefined;
  }, [rag]);

  const communityRefs = useMemo(() => {
    if (!rag || !rag.benchmarks) return [];
    return rag.benchmarks.community || [];
  }, [rag]);

  // — Estados de carga —

  // Guard de sesión: respeta auth.loading y redirige al invitado al detalle del nodo.
  if (authLoading) {
    return (
      <div className="flex min-h-screen flex-col items-center justify-center bg-[var(--bg-deep)]">
        <span className="pulse-dot h-3 w-3 rounded-full bg-[var(--accent-cyan)]" />
      </div>
    );
  }

  if (!user) {
    router.replace(`/rag/${resolvedParams.id}`);
    return null;
  }

  if (isRagLoading || (isLoading && resultId)) {
    return (
      <div className="flex min-h-screen flex-col items-center justify-center bg-[var(--bg-deep)]">
        <span className="pulse-dot h-3 w-3 rounded-full bg-[var(--accent-cyan)]" />
        <span className="mt-4 mono text-[10px] uppercase tracking-widest text-white/40">
          {t("dashboard.evalDetail.loading")}
        </span>
      </div>
    );
  }

  // — Error de carga del RAG —
  if (ragError || !rag) {
    return (
      <div className="flex min-h-screen flex-col items-center justify-center bg-[var(--bg-deep)]">
        <h1 className="text-xl font-bold text-red-500">Error 404</h1>
        <p className="mb-4 text-white/60">{t("dashboard.evalDetail.nodeNotFound")}</p>
        <button
          onClick={() => router.push("/")}
          className="text-[var(--accent-cyan)] hover:underline"
        >
          {t("dashboard.evalDetail.backToHome")}
        </button>
      </div>
    );
  }

  // — Error severo de red / auth al cargar el detalle (excluye fallbacks a null manejados) —
  if (resultId && loadError) {
    return (
      <div className="flex min-h-screen flex-col items-center justify-center bg-[var(--bg-deep)]">
        <h1 className="text-xl font-bold text-red-500">{t("dashboard.evalDetail.loadError")}</h1>
        <p className="mb-4 text-white/60">{loadError}</p>
        <button
          onClick={() => router.push(`/rag/${resolvedParams.id}`)}
          className="text-[var(--accent-cyan)] hover:underline"
        >
          {t("dashboard.evalDetail.backToNode")}
        </button>
      </div>
    );
  }

  // — Render principal —
  const accent = DEFAULT_ACCENT;

  return (
    <div className="min-h-screen bg-[var(--bg-deep)]">
      <EvalDetailPage
        result={result}
        ragTitle={rag.title}
        ragId={resolvedParams.id}
        accent={accent}
        isOwner={isOwner}
        onBack={() => router.push(`/rag/${resolvedParams.id}`)}
        onSaveBenchmarks={handleSaveBenchmarks}
        initialBenchmarks={initialBenchmarks()}
        communityRefs={communityRefs}
        onCommunityChange={handleCommunityChange}
      />
      <Footer />
    </div>
  );
}

export default function EvalDetailRoute({ params }: { params: Promise<{ id: string }> }) {
  return (
    <Suspense
      fallback={
        <div className="flex min-h-screen flex-col items-center justify-center bg-[var(--bg-deep)]">
          <span className="pulse-dot h-3 w-3 rounded-full bg-[var(--accent-cyan)]" />
        </div>
      }
    >
      <EvalDetailContent params={params} />
    </Suspense>
  );
}
