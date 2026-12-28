"use client";

import {
  Brain,
  BarChart3,
  Scale,
  Sliders,
  Cpu,
  Database,

  Server,
  CircleDot,
  Target,
  Coins,
  Zap,
  AlertTriangle,
} from "lucide-react";
import { useLanguage } from "@/context/LanguageContext";
import type { RagNetwork } from "@/data/rags";
import { useState, useEffect, useCallback } from "react";
import { useAuth } from "@/context/AuthContext";
import { useQueryClient } from "@tanstack/react-query";
import { useAsyncJob } from "@/hooks/useAsyncJob";
import { useRouter } from "next/navigation";
import { ragService } from "@/services/ragService";
import { toast } from "sonner";
import { useConfirm } from "@/context/ConfirmationContext";
import { useCrudMutation } from "@/hooks/useCrudMutation";
import type { ModelConfig } from "@/data/create-rag";

import { DEFAULT_ACCENT } from "@/lib/theme";
import {
  Section,
  StructuredField,
  StructuredListField,
  Spec,
  ConfigRow,
  PromptsPanel,
  ToolsPanel,
  SkillsPanel,
  SourcesPanel,
  DangerZone,
  LicensePanel,
  MetricsSection,
  statusColor,
} from "./data-card";
import { UtilityLedgerPanel } from "../continuous-learning/UtilityLedgerPanel";
import { PendingContextPanel } from "../continuous-learning/PendingContextPanel";

export function DataCardTab({ 
  rag, 
  onStatusChange 
}: { 
  rag: RagNetwork,
  onStatusChange?: (newStatus: "online" | "degraded") => void 
}) {
  const { t } = useLanguage();
  const accent = DEFAULT_ACCENT;
  const { profile } = useAuth();
  const queryClient = useQueryClient();
  const router = useRouter();
  const confirm = useConfirm();
  const [isDeleting, setIsDeleting] = useState(false);
  const [isApplyingPruning, setIsApplyingPruning] = useState(false);
  const [topK, setTopK] = useState(rag.topK);

  const [modelsForm, setModelsForm] = useState<{
    inferenceModel: ModelConfig;
    ingestionModel: ModelConfig;
    embeddingModel: ModelConfig;
    judgeModel: { provider: string; modelName: string; apiKey: string };
  }>({
    inferenceModel: {
      provider: rag.advancedModels?.inferenceModel?.provider || "gemini",
      model: rag.advancedModels?.inferenceModel?.model || rag.inferenceModel,
      temperature: rag.advancedModels?.inferenceModel?.temperature ?? 0.3,
      apiKey: rag.advancedModels?.inferenceModel?.apiKey || "",
    },
    ingestionModel: {
      provider: rag.advancedModels?.ingestionModel?.provider || "deepseek",
      model: rag.advancedModels?.ingestionModel?.model || "Gemini 2.5 Flash",
      temperature: rag.advancedModels?.ingestionModel?.temperature ?? 0.0,
      apiKey: rag.advancedModels?.ingestionModel?.apiKey || "",
    },
    embeddingModel: {
      provider: rag.advancedModels?.embeddingModel?.provider || "gemini",
      model: rag.advancedModels?.embeddingModel?.model || rag.embeddingModel,
      temperature: rag.advancedModels?.embeddingModel?.temperature ?? 0.0,
      apiKey: rag.advancedModels?.embeddingModel?.apiKey || "",
      dimensions: rag.advancedModels?.embeddingModel?.dimensions || rag.dimensions || 768,
    },
    judgeModel: rag.advancedModels?.judgeModel || { provider: "", modelName: "", apiKey: "" },
  });
  
  const [pricingForm, setPricingForm] = useState({
    pricingModel: rag.pricingModel || "free",
    pricePerCall: rag.pricePerCall || 0,
  });

  const [ragasMetrics, setRagasMetrics] = useState(
    rag.ragasMetrics || {
      faithfulness: true,
      answerRelevance: true,
      contextPrecision: true,
      contextRecall: true,
    }
  );

  // Sincronizar estados locales con el prop rag cuando este cambie (consistencia de datos)
  useEffect(() => {
    setTopK(rag.topK);
    setModelsForm({
      inferenceModel: {
        provider: rag.advancedModels?.inferenceModel?.provider || "gemini",
        model: rag.advancedModels?.inferenceModel?.model || rag.inferenceModel,
        temperature: rag.advancedModels?.inferenceModel?.temperature ?? 0.3,
        apiKey: rag.advancedModels?.inferenceModel?.apiKey || "",
      },
      ingestionModel: {
        provider: rag.advancedModels?.ingestionModel?.provider || "deepseek",
        model: rag.advancedModels?.ingestionModel?.model || "Gemini 2.5 Flash",
        temperature: rag.advancedModels?.ingestionModel?.temperature ?? 0.0,
        apiKey: rag.advancedModels?.ingestionModel?.apiKey || "",
      },
      embeddingModel: {
        provider: rag.advancedModels?.embeddingModel?.provider || "gemini",
        model: rag.advancedModels?.embeddingModel?.model || rag.embeddingModel,
        temperature: rag.advancedModels?.embeddingModel?.temperature ?? 0.0,
        apiKey: rag.advancedModels?.embeddingModel?.apiKey || "",
        dimensions: rag.advancedModels?.embeddingModel?.dimensions || rag.dimensions || 768,
      },
      judgeModel: rag.advancedModels?.judgeModel || { provider: "", modelName: "", apiKey: "" },
    });
    setPricingForm({
      pricingModel: rag.pricingModel || "free",
      pricePerCall: rag.pricePerCall || 0,
    });
    setRagasMetrics(
      rag.ragasMetrics || {
        faithfulness: true,
        answerRelevance: true,
        contextPrecision: true,
        contextRecall: true,
      }
    );
  }, [rag]);
  const [evalJobId, setEvalJobId] = useState<string | null>(null);
  const { data: evalJob } = useAsyncJob(evalJobId);

  const [selectedModelId, setSelectedModelId] = useState<string | null>(null);
  const [isUpdatingEvalModels, setIsUpdatingEvalModels] = useState(false);

  const isEvalRunning = evalJobId !== null && 
    evalJob?.status !== 'completed' && 
    evalJob?.status !== 'failed' && 
    evalJob?.status !== 'cancelled';

  const handleEvaluate = async () => {

    if (isEvalRunning) return;
    try {
      const result = await ragService.evaluate(rag.id, selectedModelId || undefined);
      // Take the first jobId for polling display
      if (result.jobIds?.length > 0) {
        setEvalJobId(result.jobIds[0]);
      }
      toast.info(`${result.totalJobs} evaluación(es) encolada(s). Esto puede tomar unos minutos...`);
    } catch {
      toast.error("Error al iniciar evaluación", { description: "No se pudo encolar la evaluación RAGAS." });
    }
  };

  useEffect(() => {
    if (evalJob?.status === 'completed') {
      queryClient.invalidateQueries({ queryKey: ["rag", rag.id] });
      queryClient.invalidateQueries({ queryKey: ["rags"] });
      toast.success("Evaluación RAGAS completada.");
      setEvalJobId(null);
    }
    if (evalJob?.status === 'failed') {
      toast.error("Evaluación RAGAS falló", { description: evalJob?.error || "Error desconocido" });
      setEvalJobId(null);
    }
    // Corrección 6: dependencias explícitas para evitar efectos obsoletos (stale closures).
  }, [evalJob?.status, evalJob?.error, rag.id, queryClient]);

  const isOwner = profile?.username === rag.owner;

  // About editing state
  const [editingStructuredField, setEditingStructuredField] = useState<string | null>(null);
  const [structuredData, setStructuredData] = useState<RagNetwork['structuredDescription']>(
    rag.structuredDescription || {
      generalDescription: '',
      specializationAreas: [],
      recommendedUses: [],
      limitations: [],
      otherDetails: '',
    }
  );
  // Sincronizar structuredData también cuando cambie rag
  useEffect(() => {
    setStructuredData(
      rag.structuredDescription || {
        generalDescription: '',
        specializationAreas: [],
        recommendedUses: [],
        limitations: [],
        otherDetails: '',
      }
    );
  }, [rag]);

  const isStructuredLegacy = !rag.structuredDescription && !isOwner;

  // Handlers
  const handleDelete = useCallback(async () => {
    const ok = await confirm({
      title: t("tabs.datacard.deleteConfirmTitle"),
      description:
        t("tabs.datacard.deleteConfirmDescription"),
      confirmText: t("tabs.datacard.confirmDelete"),
      cancelText: t("tabs.datacard.cancel"),
    });
    if (!ok) return;

    try {
      setIsDeleting(true);
      await ragService.delete(rag.id);
      toast.success("RAG eliminado exitosamente.");
      // Limpiar la caché del nodo eliminado antes de navegar.
      queryClient.removeQueries({ queryKey: ["rag", rag.id] });
      // Navegación SPA en lugar de recarga completa de página.
      router.push("/");
    } catch (err) {
      toast.error("Error al eliminar", {
        description: "No se pudo eliminar el nodo RAG.",
      });
      setIsDeleting(false);
    }
  }, [confirm, rag.id, queryClient, router]);

  const handleApplyPruning = useCallback(async () => {
    try {
      setIsApplyingPruning(true);
      const result = await ragService.applyPruning(rag.id);
      toast.success(`Poda aplicada: ${result.deletedNodes} fragmentos eliminados.`);
      queryClient.invalidateQueries({ queryKey: ["rag", rag.id] });
    } catch (err) {
      toast.error("Error al aplicar poda", {
        description: err instanceof Error ? err.message : "No se pudo aplicar la poda.",
      });
    } finally {
      setIsApplyingPruning(false);
    }
  }, [rag.id, queryClient]);

  // ------------------------------------------------------------------
  // Mutaciones CRUD reactivas (DIP + OCP) con actualizaciones optimistas
  // ------------------------------------------------------------------

  const statusMutation = useCrudMutation<unknown, "online" | "degraded", RagNetwork>({
    ragId: rag.id,
    mutationFn: ragService.updateStatus,
    queryKey: ["rag", rag.id],
    updateCacheFn: (old, newItem) => {
      if (!old) return old as unknown as RagNetwork;
      return { ...old, status: newItem } as unknown as RagNetwork;
    },
    mapPayloadToOptimistic: (payload) => payload,
    onSuccessCallback: (data, newStatus) => {
      toast.success(`Estado actualizado a ${newStatus.toUpperCase()}`);
      onStatusChange?.(newStatus);
    },
    onErrorCallback: () => {
      toast.error("Error al actualizar el estado");
    },
  });

  const visibilityMutation = useCrudMutation<unknown, "public" | "private", RagNetwork>({
    ragId: rag.id,
    mutationFn: ragService.updateVisibility,
    queryKey: ["rag", rag.id],
    updateCacheFn: (old, newItem) => {
      if (!old) return old as unknown as RagNetwork;
      return { ...old, visibility: newItem } as unknown as RagNetwork;
    },
    mapPayloadToOptimistic: (payload) => payload,
    onSuccessCallback: (data, newVisibility) => {
      toast.success(`Visibilidad cambiada a ${newVisibility.toUpperCase()}`);
    },
    onErrorCallback: () => {
      toast.error("Error al cambiar la visibilidad");
    },
  });

  const structuredMutation = useCrudMutation<unknown, Record<string, string>, RagNetwork>({
    ragId: rag.id,
    mutationFn: ragService.updateStructuredDescription,
    queryKey: ["rag", rag.id],
    updateCacheFn: (old, newItem) => {
      if (!old) return old as unknown as RagNetwork;
      return { ...old, structuredDescription: newItem } as unknown as RagNetwork;
    },
    mapPayloadToOptimistic: (payload) => payload,
    onSuccessCallback: () => {
      toast.success("Descripción actualizada.");
      setEditingStructuredField(null);
    },
    onErrorCallback: () => {
      toast.error("Error al actualizar la descripción.");
    },
  });

  const topKMutation = useCrudMutation<unknown, number, RagNetwork>({
    ragId: rag.id,
    mutationFn: ragService.updateTopK,
    queryKey: ["rag", rag.id],
    updateCacheFn: (old, newItem) => {
      if (!old) return old as unknown as RagNetwork;
      return { ...old, topK: newItem } as unknown as RagNetwork;
    },
    mapPayloadToOptimistic: (payload) => payload,
    onSuccessCallback: () => {
      toast.success("Parámetro Top-K actualizado exitosamente.");
    },
    onErrorCallback: () => {
      toast.error("Error al actualizar el parámetro Top-K.");
    },
  });

  interface RagasMetricsType {
    faithfulness: boolean;
    answerRelevance: boolean;
    contextPrecision: boolean;
    contextRecall: boolean;
  }

  const modelsMutation = useCrudMutation<unknown, typeof modelsForm, RagNetwork>({
    ragId: rag.id,
    mutationFn: ragService.updateModels as (ragId: string, payload: typeof modelsForm) => Promise<unknown>,
    queryKey: ["rag", rag.id],
    updateCacheFn: (old, newItem) => {
      if (!old) return old as unknown as RagNetwork;
      const data = newItem as typeof modelsForm;
      return {
        ...old,
        advancedModels: {
          inferenceModel: data.inferenceModel,
          ingestionModel: data.ingestionModel,
          embeddingModel: data.embeddingModel,
          judgeModel: data.judgeModel,
        },
      } as unknown as RagNetwork;
    },
    mapPayloadToOptimistic: (payload) => ({
      advancedModels: {
        inferenceModel: payload.inferenceModel,
        ingestionModel: payload.ingestionModel,
        embeddingModel: payload.embeddingModel,
        judgeModel: payload.judgeModel,
      },
    }),
    onSuccessCallback: () => {
      toast.success("Modelos actualizados exitosamente.");
    },
    onErrorCallback: () => {
      toast.error("Error al actualizar los modelos.");
    },
  });

  const pricingMutation = useCrudMutation<unknown, { pricingModel: "free" | "paid"; pricePerCall: number }, RagNetwork>({
    ragId: rag.id,
    mutationFn: (ragId, payload) =>
      ragService.updatePricing(ragId, payload.pricingModel, payload.pricePerCall),
    queryKey: ["rag", rag.id],
    updateCacheFn: (old, newItem) => {
      if (!old) return old as unknown as RagNetwork;
      const data = newItem as { pricingModel: "free" | "paid"; pricePerCall: number };
      return {
        ...old,
        pricingModel: data.pricingModel,
        pricePerCall: data.pricePerCall,
      } as unknown as RagNetwork;
    },
    mapPayloadToOptimistic: (payload) => payload,
    onSuccessCallback: () => {
      toast.success("Modelo de monetización actualizado exitosamente.");
    },
    onErrorCallback: () => {
      toast.error("Error al actualizar la monetización.");
    },
  });

  const ragasMutation = useCrudMutation<unknown, RagasMetricsType, RagNetwork>({
    ragId: rag.id,
    mutationFn: ragService.updateRagasMetrics as (ragId: string, payload: RagasMetricsType) => Promise<unknown>,
    queryKey: ["rag", rag.id],
    updateCacheFn: (old, newItem) => {
      if (!old) return old as unknown as RagNetwork;
      return { ...old, ragasMetrics: newItem } as unknown as RagNetwork;
    },
    mapPayloadToOptimistic: (payload) => payload,
    onSuccessCallback: () => {
      toast.success("Métricas RAGAS actualizadas exitosamente.");
    },
    onErrorCallback: () => {
      toast.error("Error al actualizar las métricas RAGAS.");
    },
  });

  const advancedConfigMutation = useCrudMutation<unknown, Record<string, any>, RagNetwork>({
    ragId: rag.id,
    mutationFn: ragService.updateAdvancedConfig,
    queryKey: ["rag", rag.id],
    updateCacheFn: (old, newItem) => {
      if (!old) return old as unknown as RagNetwork;
      const updates = newItem as Record<string, any>;
      return {
        ...old,
        ...updates
      } as unknown as RagNetwork;
    },
    mapPayloadToOptimistic: (payload) => payload,
    onSuccessCallback: () => {
      toast.success("Configuración avanzada actualizada exitosamente.");
    },
    onErrorCallback: () => {
      toast.error("Error al actualizar la configuración avanzada.");
    },
  });

  // ------------------------------------------------------------------
  // Handlers públicos simplificados
  // ------------------------------------------------------------------

  const handleStatusChange = (e: React.ChangeEvent<HTMLSelectElement>) => {
    const newStatus = e.target.value as "online" | "degraded";
    statusMutation.mutate(newStatus);
  };

  const handleVisibilityChange = (e: React.ChangeEvent<HTMLSelectElement>) => {
    const newVisibility = e.target.value as "public" | "private";
    visibilityMutation.mutate(newVisibility);
  };

  const handleSaveStructuredField = () => {
    if (!structuredData) return;
    structuredMutation.mutate(structuredData as Record<string, string>);
  };

  const handleUpdateTopK = () => {
    topKMutation.mutate(topK);
  };

  const handleUpdateModels = () => {
    const inferenceIsAgnostic = 
      modelsForm.inferenceModel.model?.toLowerCase() === "agnostic" || 
      modelsForm.inferenceModel.provider?.toLowerCase() === "agnostic";
    const hadInferenceModelBefore = !!rag.advancedModels?.inferenceModel?.model;
    if (!inferenceIsAgnostic && !modelsForm.inferenceModel.apiKey && !hadInferenceModelBefore) {
      toast.error("Validación fallida", {
        description: "Debes ingresar una API KEY para el modelo de Inferencia seleccionado.",
      });
      return;
    }
    modelsMutation.mutate(modelsForm);
  };

  const handleUpdatePricing = () => {
    pricingMutation.mutate({
      pricingModel: pricingForm.pricingModel,
      pricePerCall: pricingForm.pricePerCall,
    });
  };

  const handleUpdateRagas = () => {
    ragasMutation.mutate(ragasMetrics);
  };

  const handleUpdateCypher = useCallback((enabled: boolean, instructions: string) => {
    advancedConfigMutation.mutate({
      cypherRetrievalEnabled: enabled,
      cypherInstructions: instructions,
    });
  }, [advancedConfigMutation]);

  const handleUpdateDailyChatLimit = useCallback((limit: number) => {
    advancedConfigMutation.mutate({
      dailyChatLimitPerUser: limit,
    });
  }, [advancedConfigMutation]);

  const handleAddEvalModel = async (data: { provider: string; modelName: string; apiKey: string }) => {
    try {
      setIsUpdatingEvalModels(true);
      await ragService.addEvaluationModel(rag.id, data);
      toast.success("Modelo de evaluación añadido.");
      queryClient.invalidateQueries({ queryKey: ["rag", rag.id] });
    } catch {
      toast.error("Error al añadir modelo de evaluación.");
    } finally {
      setIsUpdatingEvalModels(false);
    }
  };

  const handleDeleteEvalModel = async (modelId: string) => {
    try {
      setIsUpdatingEvalModels(true);
      await ragService.deleteEvaluationModel(rag.id, modelId);
      toast.success("Modelo de evaluación eliminado.");
      queryClient.invalidateQueries({ queryKey: ["rag", rag.id] });
    } catch {
      toast.error("Error al eliminar modelo de evaluación.");
    } finally {
      setIsUpdatingEvalModels(false);
    }
  };

  return (
    <div className="w-full space-y-8 pb-20">
      <div className="flex flex-col lg:flex-row gap-8 w-full items-start">
        
        {/* Left Column */}
        <div className="flex-1 w-full space-y-8 min-w-0">
          {/* About */}
          <Section title={t("tabs.datacard.aboutThisNode")} icon={Brain}>
            {isStructuredLegacy ? (
              <p className="text-sm leading-relaxed text-white/70">{rag.longDescription}</p>
            ) : (
              <div className="space-y-5">
                <StructuredField
                  label={t("tabs.datacard.generalDescription")}
                  value={structuredData?.generalDescription || ''}
                  editing={editingStructuredField === 'generalDescription'}
                  fieldKey="generalDescription"
                  onChange={(v) => setStructuredData(prev => prev ? { ...prev, generalDescription: v } : prev)}
                  onEdit={() => setEditingStructuredField('generalDescription')}
                  onSave={handleSaveStructuredField}
                  onCancel={() => setEditingStructuredField(null)}
                  isOwner={isOwner}
                  isUpdating={structuredMutation.isPending}
                />
                <StructuredListField
                  label={t("tabs.datacard.specializationAreas")}
                  values={structuredData?.specializationAreas || []}
                  fieldKey="specializationAreas"
                  isOwner={isOwner}
                  onChange={(vals) => setStructuredData(prev => prev ? { ...prev, specializationAreas: vals } : prev)}
                  onSave={handleSaveStructuredField}
                  onEdit={() => setEditingStructuredField('specializationAreas')}
                  editing={editingStructuredField === 'specializationAreas'}
                  onCancel={() => setEditingStructuredField(null)}
                  isUpdating={structuredMutation.isPending}
                />
                <StructuredListField
                  label={t("tabs.datacard.recommendedUses")}
                  values={structuredData?.recommendedUses || []}
                  fieldKey="recommendedUses"
                  isOwner={isOwner}
                  onChange={(vals) => setStructuredData(prev => prev ? { ...prev, recommendedUses: vals } : prev)}
                  onSave={handleSaveStructuredField}
                  onEdit={() => setEditingStructuredField('recommendedUses')}
                  editing={editingStructuredField === 'recommendedUses'}
                  onCancel={() => setEditingStructuredField(null)}
                  isUpdating={structuredMutation.isPending}
                />
                <StructuredListField
                  label={t("tabs.datacard.limitations")}
                  values={structuredData?.limitations || []}
                  fieldKey="limitations"
                  isOwner={isOwner}
                  onChange={(vals) => setStructuredData(prev => prev ? { ...prev, limitations: vals } : prev)}
                  onSave={handleSaveStructuredField}
                  onEdit={() => setEditingStructuredField('limitations')}
                  editing={editingStructuredField === 'limitations'}
                  onCancel={() => setEditingStructuredField(null)}
                  isUpdating={structuredMutation.isPending}
                  emptyText={t("tabs.datacard.noLimitationsDefined")}
                />
                <StructuredField
                  label={t("tabs.datacard.otherDetails")}
                  value={structuredData?.otherDetails || ''}
                  editing={editingStructuredField === 'otherDetails'}
                  fieldKey="otherDetails"
                  onChange={(v) => setStructuredData(prev => prev ? { ...prev, otherDetails: v } : prev)}
                  onEdit={() => setEditingStructuredField('otherDetails')}
                  onSave={handleSaveStructuredField}
                  onCancel={() => setEditingStructuredField(null)}
                  isOwner={isOwner}
                  isUpdating={structuredMutation.isPending}
                />
              </div>
            )}
          </Section>

          {/* CRUD Panels */}
          <PromptsPanel ragId={rag.id} isOwner={isOwner} accent={accent} prompts={rag.prompts} />
          <ToolsPanel
            ragId={rag.id}
            isOwner={isOwner}
            accent={accent}
            tools={rag.tools}
            communityMcpTools={rag.communityMcpTools || []}
          />
          <SkillsPanel ragId={rag.id} isOwner={isOwner} accent={accent} skills={rag.skills || []} />
          <SourcesPanel ragId={rag.id} isOwner={isOwner} accent={accent} sources={rag.sources} />

          {/* Danger Zone */}
          {isOwner && (
            <DangerZone
              ragId={rag.id}
              ragStatus={rag.status}
              ragVisibility={rag.visibility}
              ragTopK={rag.topK}
              accent={accent}
              isUpdatingStatus={statusMutation.isPending}
              isUpdatingVisibility={visibilityMutation.isPending}
              topK={topK}
              isUpdatingTopK={topKMutation.isPending}
              modelsForm={modelsForm}
              isUpdatingModels={modelsMutation.isPending}
              ragasMetrics={ragasMetrics}
              isUpdatingRagas={ragasMutation.isPending}
              pricingModel={pricingForm.pricingModel}
              pricePerCall={pricingForm.pricePerCall}
              isUpdatingPricing={pricingMutation.isPending}
              isDeleting={isDeleting}
              onStatusChange={handleStatusChange}
              onVisibilityChange={handleVisibilityChange}
              onTopKChange={setTopK}
              onSaveTopK={handleUpdateTopK}
              onModelsChange={setModelsForm}
              onSaveModels={handleUpdateModels}
              onMetricsChange={setRagasMetrics}
              onSaveRagas={handleUpdateRagas}
              onPricingModelChange={(m) => setPricingForm(prev => ({ ...prev, pricingModel: m as "free" | "paid" }))}
              onPriceChange={(p) => setPricingForm(prev => ({ ...prev, pricePerCall: p }))}
              onSavePricing={handleUpdatePricing}
              onDelete={handleDelete}
              evaluationModels={rag.evaluationModels || []}
              isUpdatingEvalModels={isUpdatingEvalModels}
              onAddEvalModel={handleAddEvalModel}
              onDeleteEvalModel={handleDeleteEvalModel}
              cypherRetrievalEnabled={rag.cypherRetrievalEnabled || false}
              cypherInstructions={rag.cypherInstructions || ""}
              isUpdatingCypher={advancedConfigMutation.isPending}
              onSaveCypher={handleUpdateCypher}
              dailyChatLimitPerUser={rag.dailyChatLimitPerUser ?? 0}
              isUpdatingChatLimit={advancedConfigMutation.isPending}
              onSaveChatLimit={handleUpdateDailyChatLimit}
              pruningSuggestions={rag.pruningSuggestions}
              isApplyingPruning={isApplyingPruning}
              onApplyPruning={handleApplyPruning}
            />
          )}
        </div>

        {/* Right Column */}
        <div className="w-full lg:w-80 xl:w-[380px] flex-shrink-0 space-y-8 lg:sticky lg:top-[70px]">
          {/* Key specs */}
          <div className="grid grid-cols-2 gap-3 relative">
            <Spec icon={CircleDot} label="Status" value={rag.status.toUpperCase()} color={statusColor(rag)} />
            <Spec icon={Database} label="DB Engine" value={rag.dbEngine} color={accent} />

          </div>

          {/* Metrics */}
          <MetricsSection
            accent={accent}
            isOwner={isOwner}
            isEvalRunning={isEvalRunning}
            evalJob={evalJob}
            onEvaluate={handleEvaluate}
            evaluationModels={rag.evaluationModels || []}
            evaluationResults={rag.evaluationResults || []}
            selectedModelId={selectedModelId}
            onModelSelect={setSelectedModelId}
            onAddEvalModel={handleAddEvalModel}
            isUpdatingEvalModels={isUpdatingEvalModels}
            onViewDetail={(resultId) => router.push(`/rag/${rag.id}/eval-detail?resultId=${resultId}`)}
            onManageBenchmark={() => router.push(`/rag/${rag.id}/eval-detail`)}
          />

          {/* Config */}
          <Section title={t("tabs.datacard.configuration")} icon={Sliders}>
            <div className="space-y-2">
              <ConfigRow icon={Cpu} label={t("tabs.datacard.embeddingModel")} value={rag.embeddingModel} />
              {rag.inferenceModel.toLowerCase() === "agnostic" ? (
                <div className="flex items-center justify-between border border-white/5 bg-black px-4 py-3 mono text-xs shadow-inner">
                  <span className="flex items-center gap-2 uppercase tracking-widest text-white/50">
                    <Brain className="h-3.5 w-3.5" />
                    {t("tabs.datacard.inferenceModel")}
                  </span>
                  <span className="border border-[var(--accent-cyan)] bg-[var(--accent-cyan)]/10 px-2 py-0.5 font-bold text-[var(--accent-cyan)]">
                    AGNOSTIC
                  </span>
                </div>
              ) : (
                <ConfigRow icon={Brain} label={t("tabs.datacard.inferenceModel")} value={rag.inferenceModel} />
              )}
              <ConfigRow icon={Server} label={t("tabs.datacard.ingestionModel")} value={rag.ingestionModel || "Gemini 2.5 Flash"} />
              <ConfigRow icon={Scale} label={t("tabs.datacard.judgeModel")} value={rag.advancedModels?.judgeModel?.modelName || t("tabs.datacard.notConfigured")} />
              <ConfigRow icon={Sliders} label={t("tabs.datacard.dimensions")} value={String(rag.dimensions)} />
              <ConfigRow icon={Target} label={t("tabs.datacard.topK")} value={String(rag.topK)} />
            </div>
          </Section>

          {/* Cost of Use */}
          <Section title={t("tabs.datacard.usageCost")} icon={Coins}>
            <div className="space-y-2">
              <ConfigRow
                icon={Coins}
                label={t("tabs.datacard.pricingModel")}
                value={rag.pricingModel === "paid" ? t("tabs.datacard.paid") : t("tabs.datacard.free")}
                highlight={rag.pricingModel === "paid"}
              />
              {rag.pricingModel === "paid" && (
                <ConfigRow
                  icon={Zap}
                  label={t("tabs.datacard.pricePerCall")}
                  value={`$${Number(rag.pricePerCall || 0).toFixed(4)} / query`}
                />
              )}
              {(rag.communityMcpTools || []).some((m: any) => Number(m?.price_per_call_cents) > 0) && (
                <div className="flex items-start gap-2 border border-amber-500/40 bg-amber-500/10 px-3 py-2.5 mono text-[10px] text-amber-300">
                  <AlertTriangle className="h-3.5 w-3.5 shrink-0 text-amber-400 mt-0.5" />
                  <div className="space-y-0.5">
                    <span className="block font-bold uppercase tracking-wider text-amber-400">
                      {t("tabs.datacard.containsPaidMcp")}
                    </span>
                    <span className="block text-[9px] text-amber-200/80 leading-relaxed">
                      {t("tabs.datacard.containsPaidMcpDesc")}
                    </span>
                  </div>
                </div>
              )}
            </div>
          </Section>

          {/* Aprendizaje continuo (solo propietario) */}
          {isOwner && (
            <Section title={t("tabs.datacard.continuousLearning")} icon={Brain}>
              <div className="space-y-4">
                <UtilityLedgerPanel ragId={rag.id} />
                <PendingContextPanel ragId={rag.id} />
              </div>
            </Section>
          )}

          {/* License */}
          <LicensePanel ragId={rag.id} license={rag.license} isOwner={isOwner} />

        </div>

      </div>
    </div>
  );
}
