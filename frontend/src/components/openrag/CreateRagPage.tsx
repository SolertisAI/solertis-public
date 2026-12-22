"use client";

import { useState, useEffect, useRef } from "react";
import { toast } from "sonner";
import { ragService, ApiRequestError } from "@/services";
import { vectorizeDocumentForEdgeIngest } from "@/lib/edgeAiEmbedder";
import { WIZARD_STEPS, type CreateRagForm } from "@/data/create-rag";
import { CreateRagProvider, useCreateRag } from "@/context/CreateRagContext";
import { apiRagToForkForm } from "@/data/fork-mapper";
import { SetupStep } from "./create-rag/SetupStep";
import { ToolsStep } from "./create-rag/ToolsStep";
import { SkillsStep } from "./create-rag/SkillsStep";
import { DataSourcesStep } from "./create-rag/DataSourcesStep";
import { EvalStep } from "./create-rag/EvalStep";
import { BenchmarkStep } from "./create-rag/BenchmarkStep";
import { ModelsStep } from "./create-rag/ModelsStep";
import { RewardStep } from "./create-rag/RewardStep";
import { CredsStep } from "./create-rag/CredsStep";
import { PricingStep } from "./create-rag/PricingStep";
import { RepoDeployStep } from "./create-rag/RepoDeployStep";
import { validateCreateRagForm } from "@/services/validationService";

import {
  TerminalSquare,
  Wrench,
  Database,
  Target,
  Cpu,
  Award,
  Key,
  BadgeDollarSign,
  GitMerge,
  FileText,
} from "lucide-react";

import { useLanguage } from "@/context/LanguageContext";

const STEP_ICONS = {
  "terminal-square": TerminalSquare,
  wrench: Wrench,
  "file-text": FileText,
  database: Database,
  target: Target,
  cpu: Cpu,
  award: Award,
  key: Key,
  "badge-dollar-sign": BadgeDollarSign,
  "git-merge": GitMerge,
} as const;

interface CreateRagPageProps {
  forkFrom?: string | null;
  onBack: () => void;
}

export function CreateRagPage({ onBack, forkFrom }: CreateRagPageProps) {
  return (
    <CreateRagProvider>
      <CreateRagPageInner onBack={onBack} forkFrom={forkFrom} />
    </CreateRagProvider>
  );
}

function CreateRagPageInner({ onBack, forkFrom }: CreateRagPageProps) {
  const { t } = useLanguage();
  const { form, setForm, step, next, back, goToStep, resetDraft } = useCreateRag();
  const [deploying, setDeploying] = useState(false);
  const [uploadProgress, setUploadProgress] = useState<{
    fileIndex: number;
    totalFiles: number;
    fileName: string;
    batchIndex: number;
    totalBatches: number;
    etaSeconds: number | null;
  } | null>(null);
  const createdRagRef = useRef<{ id: string; displayName: string } | null>(null);
  const completedSourceIdsRef = useRef<Set<string>>(new Set());
  const [loadingFork, setLoadingFork] = useState(!!forkFrom);

  // Fase 2: protección beforeunload mientras haya una subida Edge AI activa
  useEffect(() => {
    if (!deploying) return;
    const onBeforeUnload = (e: BeforeUnloadEvent) => {
      e.preventDefault();
      e.returnValue = "";
    };
    window.addEventListener("beforeunload", onBeforeUnload);
    return () => window.removeEventListener("beforeunload", onBeforeUnload);
  }, [deploying]);

  const handleCancel = () => {
    resetDraft();
    onBack();
  };

  useEffect(() => {
    // Proactive backend warmup ping to wake up sleeping Render instance in production
    ragService.getTopTrending(1).catch(() => {});

    if (forkFrom) {
      setLoadingFork(true);
      ragService.getById(forkFrom)
        .then((parent) => {
          if (parent) {
            const forkData = apiRagToForkForm(parent);
            setForm(prev => ({
              ...prev,
              ...forkData,
              parentRagId: parent.id,
              name: `${parent.title || parent.id} (Fork)`,
            }));
          }
        })
        .catch(console.error)
        .finally(() => setLoadingFork(false));
    }
  }, [forkFrom, setForm]);

  async function handleDeploy() {
    const errors = validateCreateRagForm(form);
    if (errors.length > 0) {
      errors.forEach((err) => {
        toast.error("Campo requerido", { description: err });
      });
      return;
    }

    setDeploying(true);
    let wakeLock: { release?: () => Promise<void> } | null = null;
    try {
      if (typeof navigator !== "undefined" && "wakeLock" in navigator) {
        try {
          wakeLock = await (navigator as Navigator & { wakeLock?: { request: (t: string) => Promise<{ release?: () => Promise<void> }> } }).wakeLock?.request("screen") ?? null;
        } catch {
          // wakeLock opcional
        }
      }

      const isEdgeAiMode =
        form.embeddingModel?.provider === "edge-ai" ||
        (typeof form.embeddingModel?.model === "string" &&
          form.embeddingModel.model.startsWith("edge-"));

      const payloadForm: CreateRagForm = isEdgeAiMode
        ? { ...form, staticSources: [] }
        : form;

      // Reutilizar createdRagRef si se reintenta tras un fallo en ingesta Edge AI (evita RAGs duplicados).
      let newRagId = createdRagRef.current?.id;
      let displayName = createdRagRef.current?.displayName || form.name || "El nodo RAG";
      if (!newRagId) {
        const result = await ragService.create(payloadForm);
        const ragNode = result.data?.rag;
        newRagId = ragNode?.id;
        displayName = ragNode?.title || ragNode?.name || form.name || "El nodo RAG";
        if (newRagId) {
          createdRagRef.current = { id: newRagId, displayName };
        }
      }

      if (isEdgeAiMode && newRagId && form.staticSources.length > 0) {
        const totalFiles = form.staticSources.length;
        for (let fileIdx = 0; fileIdx < totalFiles; fileIdx++) {
          const src = form.staticSources[fileIdx];
          const stableSourceId = src.sourceId || src.id || `edge_src_${fileIdx}_${Date.now()}`;
          if (completedSourceIdsRef.current.has(stableSourceId)) continue;

          const textToVectorize = (src.content || `${src.name || ""} ${src.description || ""}`).trim();
          if (!textToVectorize) continue;

          const fileName = src.fileName || src.name || "edge_source.txt";
          setUploadProgress({
            fileIndex: fileIdx + 1,
            totalFiles,
            fileName,
            batchIndex: 0,
            totalBatches: 1,
            etaSeconds: null,
          });

          const edgePayload = await vectorizeDocumentForEdgeIngest({
            text: textToVectorize,
            modelId: form.embeddingModel.model,
            sourceId: stableSourceId,
            fileName,
            chunkSize: form.curationMode === "smart_massive" ? 2400 : undefined,
          });

          if (edgePayload.chunks.length > 0) {
            const startedAt = Date.now();
            await ragService.ingestEdgeChunksBatched(newRagId, edgePayload, {
              batchSize: 128,
              onProgress: ({ batchIndex, totalBatches }) => {
                const elapsedSec = (Date.now() - startedAt) / 1000;
                const remainingBatches = Math.max(0, totalBatches - batchIndex);
                const etaSeconds = batchIndex > 0
                  ? Math.ceil((elapsedSec / batchIndex) * remainingBatches)
                  : null;
                setUploadProgress({
                  fileIndex: fileIdx + 1,
                  totalFiles,
                  fileName,
                  batchIndex,
                  totalBatches,
                  etaSeconds,
                });
              },
            });
          }
          completedSourceIdsRef.current.add(stableSourceId);
        }
      }

      toast.success("Nodo RAG desplegado", {
        description: `${displayName} ha sido inicializado correctamente.`,
      });
      createdRagRef.current = null;
      completedSourceIdsRef.current.clear();
      resetDraft();
      onBack();
    } catch (err) {
      if (
        err instanceof ApiRequestError &&
        (err.statusCode === 503 ||
          err.code === "COMMUNITY_CAPACITY_WAITLIST" ||
          err.message.toLowerCase().includes("lista de espera"))
      ) {
        toast.warning("Capacidad comunitaria completa — Lista de Espera disponible", {
          description: err.message,
        });
        goToStep(9);
        return;
      }
      const message =
        err instanceof ApiRequestError
          ? err.message
          : err instanceof Error
            ? err.message
            : "Error desconocido al desplegar el nodo";
      toast.error("Error al desplegar", { description: message });
    } finally {
      setDeploying(false);
      setUploadProgress(null);
      if (wakeLock && typeof wakeLock.release === "function") {
        wakeLock.release().catch(() => {});
      }
    }
  }

  return (
    <div className="min-h-screen bg-[var(--bg-deep)]">
      <div
        className="h-1 w-full"
        style={{
          background: "linear-gradient(90deg, transparent, var(--accent-cyan), transparent)",
        }}
      />

      <div className="sticky top-0 z-50 border-b border-white/5 bg-[#050506]/85 backdrop-blur-xl">
        {uploadProgress && (
          <div className="border-b border-cyan-500/20 bg-cyan-950/50 px-4 py-2 text-xs text-cyan-200 md:px-8">
            <div className="mx-auto flex max-w-[1400px] flex-wrap items-center justify-between gap-2">
              <span>
                Subiendo archivo {uploadProgress.fileIndex}/{uploadProgress.totalFiles}:{" "}
                <strong>{uploadProgress.fileName}</strong> — lote {uploadProgress.batchIndex}/
                {uploadProgress.totalBatches}
                {uploadProgress.etaSeconds !== null ? ` (ETA ~${uploadProgress.etaSeconds}s)` : ""}
              </span>
              <span className="text-[11px] text-cyan-300/80">
                Mantén esta pestaña abierta hasta completar el archivo actual.
              </span>
            </div>
          </div>
        )}
        <div className="mx-auto flex max-w-[1400px] flex-wrap items-center justify-between gap-4 px-4 py-3 md:px-8">
          <div className="pixel-clean text-xl tracking-tighter text-white md:text-2xl">
            SOLERTIS{" "}
            <span className="mono ml-2 text-[10px] font-bold uppercase tracking-widest text-[var(--accent-cyan)]">
              {">> Build_Mode"}
            </span>
          </div>
          <button
            onClick={handleCancel}
            className="mono flex items-center gap-2 border border-white/10 bg-black/40 px-3 py-2 text-[10px] font-bold uppercase tracking-widest text-white/60 transition-all hover:border-[var(--accent-cyan)] hover:text-[var(--accent-cyan)]"
          >
            <svg
              xmlns="http://www.w3.org/2000/svg" width="14" height="14"
              viewBox="0 0 24 24" fill="none" stroke="currentColor"
              strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"
            >
              <path d="m12 19-7-7 7-7" />
              <path d="M19 12H5" />
            </svg>
            {t("create.common.backToDashboard")}
          </button>
        </div>

        <div className="border-t border-white/5">
          <div className="mx-auto flex max-w-[1400px] items-center gap-2 overflow-x-auto px-4 py-2 md:px-8 cyber-scroll">
            {WIZARD_STEPS.map((s, idx) => (
              <div key={s.id} className="flex items-center gap-2">
                <button
                  onClick={() => goToStep(s.id)}
                  className={`mono whitespace-nowrap pb-1 text-[9px] font-bold uppercase tracking-widest transition-colors ${
                    step === s.id
                      ? "border-b border-[var(--accent-cyan)] text-[var(--accent-cyan)]"
                      : step > s.id
                        ? "text-white/70 hover:text-[var(--accent-cyan)]"
                        : "text-white/30 hover:text-white/60"
                  }`}
                >
                  {t(`create.step.${s.key}`)}
                </button>
                {idx < WIZARD_STEPS.length - 1 && (
                  <span className="text-[9px] opacity-30">&gt;&gt;</span>
                )}
              </div>
            ))}
          </div>
        </div>
      </div>

      <div className="dot-background pointer-events-none fixed inset-0 opacity-20" />

      <main className="relative z-10 mx-auto flex min-h-[calc(100vh-130px)] max-w-5xl flex-col px-4 py-12 md:px-8">
        {loadingFork ? (
          <div className="flex flex-grow flex-col items-center justify-center text-center">
             <span className="pulse-dot h-3 w-3 rounded-full bg-[var(--accent-cyan)] mb-4" />
             <p className="mono text-[10px] uppercase tracking-widest text-white/40">{t("create.common.loadingFork")}</p>
          </div>
        ) : deploying ? (
          <DeployingScreen form={form} />
        ) : (
          <StepRouter step={step} onBack={handleCancel} handleDeploy={handleDeploy} />
        )}
      </main>
    </div>
  );
}

function StepRouter({ step, onBack, handleDeploy }: { step: number; onBack: () => void; handleDeploy: () => Promise<void> }) {
  const { next, back } = useCreateRag();

  switch (step) {
    case 1: return <SetupStep onCancel={onBack} />;
    case 2: return <ToolsStep />;
    case 3: return <SkillsStep />;
    case 4: return <DataSourcesStep />;
    case 5: return <BenchmarkStep />;
    case 6: return <EvalStep />;
    case 7: return <ModelsStep />;
    case 8: return <RewardStep />;
    case 9: return <CredsStep />;
    case 10: return <PricingStep />;
    case 11: return <RepoDeployStep onDeploy={handleDeploy} />;
    default: return null;
  }
}

function DeployingScreen({ form }: { form: CreateRagForm }) {
  const { t } = useLanguage();
  return (
    <div className="flex flex-grow flex-col items-center justify-center py-20 text-center">
      <div className="relative mb-8">
        <div className="absolute inset-0 animate-ping rounded-full bg-[var(--accent-green)]/20" />
        <div className="relative flex h-24 w-24 items-center justify-center rounded-full border border-[var(--accent-green)]/40 bg-black/60">
          <svg
            xmlns="http://www.w3.org/2000/svg" width="40" height="40"
            viewBox="0 0 24 24" fill="none" stroke="var(--accent-green)"
            strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"
            className="animate-spin" style={{ animationDuration: "2s" }}
          >
            <path d="M21 12a9 9 0 1 1-6.219-8.56" />
          </svg>
        </div>
      </div>
      <h2 className="pixel-clean mb-3 text-xl uppercase tracking-wider text-[var(--accent-green)]">{t("create.common.deployingNode")}</h2>
      <p className="mono text-[10px] uppercase tracking-widest text-white/40">{t("create.common.initializingCluster")}</p>
      <p className="mono mt-4 max-w-md text-[11px] leading-relaxed text-white/50">
        Inicializando configuración para{" "}
        <span className="text-[var(--accent-cyan)]">{form.name || "nuevo-nodo"}</span>
        , configurando la base de datos en{" "}
        <span className="text-[var(--accent-cyan)]">{form.dbEngine === "Pinecone" ? "Pinecone" : form.neo4jUrl || "—"}</span>.
      </p>
    </div>
  );
}

