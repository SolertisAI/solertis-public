"use client";

import { AlertTriangle, CircleDot } from "lucide-react";
import { StatusVisibilityPanel } from "./StatusVisibilityPanel";
import { TopKPanel } from "./TopKPanel";
import { DailyChatLimitPanel } from "./DailyChatLimitPanel";
import { ModelsConfigPanel } from "./ModelsConfigPanel";
import { RagasMetricsPanel } from "./RagasMetricsPanel";
import { PricingPanel } from "./PricingPanel";
import { DeletePanel } from "./DeletePanel";
import { EvaluationModelsPanel } from "./EvaluationModelsPanel";
import { CypherRetrievalPanel } from "./CypherRetrievalPanel";
import { PruningPanel } from "./PruningPanel";
import { UtilityJudgePanel } from "../../../continuous-learning/UtilityJudgePanel";
import { AutoContextCapturePanel } from "../../../continuous-learning/AutoContextCapturePanel";
import { useLanguage } from "@/context/LanguageContext";
import { useRouter } from "next/navigation";

import type { ModelConfig } from "@/data/create-rag";
import type { PruningSuggestions } from "@/data/rags";

interface JudgeModelConfig {
  provider: string;
  modelName: string;
  apiKey: string;
}

interface ModelsForm {
  inferenceModel: ModelConfig;
  ingestionModel: ModelConfig;
  embeddingModel: ModelConfig;
  judgeModel: JudgeModelConfig;
}

interface RagasMetrics {
  faithfulness: boolean;
  answerRelevance: boolean;
  contextPrecision: boolean;
  contextRecall: boolean;
}

interface DangerZoneProps {
  ragId: string;
  ragStatus: string;
  ragVisibility: string | undefined;
  ragTopK: number;
  accent: string;
  isUpdatingStatus: boolean;
  isUpdatingVisibility: boolean;
  topK: number;
  isUpdatingTopK: boolean;
  modelsForm: ModelsForm;
  isUpdatingModels: boolean;
  ragasMetrics: RagasMetrics;
  isUpdatingRagas: boolean;
  pricingModel: string;
  pricePerCall: number;
  isUpdatingPricing: boolean;
  isDeleting: boolean;
  onStatusChange: (e: React.ChangeEvent<HTMLSelectElement>) => void;
  onVisibilityChange: (e: React.ChangeEvent<HTMLSelectElement>) => void;
  onTopKChange: (val: number) => void;
  onSaveTopK: () => void;
  onModelsChange: (m: ModelsForm) => void;
  onSaveModels: () => void;
  onMetricsChange: (m: RagasMetrics) => void;
  onSaveRagas: () => void;
  onPricingModelChange: (model: string) => void;
  onPriceChange: (price: number) => void;
  onSavePricing: () => void;
  onDelete: () => void;
  evaluationModels: { id: string; provider: string; model_name: string; created_at: string }[];
  isUpdatingEvalModels: boolean;
  onAddEvalModel: (data: { provider: string; modelName: string; apiKey: string }) => Promise<void>;
  onDeleteEvalModel: (modelId: string) => Promise<void>;
  cypherRetrievalEnabled: boolean;
  cypherInstructions: string;
  isUpdatingCypher: boolean;
  onSaveCypher: (enabled: boolean, instructions: string) => void;
  dailyChatLimitPerUser: number;
  isUpdatingChatLimit: boolean;
  onSaveChatLimit: (limit: number) => void;
  pruningSuggestions: PruningSuggestions | null | undefined;
  isApplyingPruning: boolean;
  onApplyPruning: () => void;
}

export function DangerZone({
  ragId,
  ragStatus,
  ragVisibility,
  ragTopK,
  accent,
  isUpdatingStatus,
  isUpdatingVisibility,
  topK,
  isUpdatingTopK,
  modelsForm,
  isUpdatingModels,
  ragasMetrics,
  isUpdatingRagas,
  pricingModel,
  pricePerCall,
  isUpdatingPricing,
  isDeleting,
  onStatusChange,
  onVisibilityChange,
  onTopKChange,
  onSaveTopK,
  onModelsChange,
  onSaveModels,
  onMetricsChange,
  onSaveRagas,
  onPricingModelChange,
  onPriceChange,
  onSavePricing,
  onDelete,
  evaluationModels,
  isUpdatingEvalModels,
  onAddEvalModel,
  onDeleteEvalModel,
  cypherRetrievalEnabled,
  cypherInstructions,
  isUpdatingCypher,
  onSaveCypher,
  dailyChatLimitPerUser,
  isUpdatingChatLimit,
  onSaveChatLimit,
  pruningSuggestions,
  isApplyingPruning,
  onApplyPruning,
}: DangerZoneProps) {
  const { t } = useLanguage();
  const router = useRouter();
  return (
    <section className="mt-12 rounded border border-[var(--accent-red)]/30 bg-black/40 p-6">
      <h2 className="pixel-clean mb-2 flex items-center gap-3 text-base uppercase tracking-wider text-[var(--accent-red)]">
        <AlertTriangle className="h-4 w-4" />
        {t("tabs.dangerZone.title")}
      </h2>
      <p className="mb-4 text-xs text-white/50">
        {t("tabs.dangerZone.creatorOptions")}
      </p>

      <StatusVisibilityPanel
        ragStatus={ragStatus}
        ragVisibility={ragVisibility}
        isUpdatingStatus={isUpdatingStatus}
        isUpdatingVisibility={isUpdatingVisibility}
        onStatusChange={onStatusChange}
        onVisibilityChange={onVisibilityChange}
      />

      <TopKPanel
        topK={topK}
        originalTopK={ragTopK}
        isUpdatingTopK={isUpdatingTopK}
        onTopKChange={onTopKChange}
        onSave={onSaveTopK}
      />

      <DailyChatLimitPanel
        dailyChatLimitPerUser={dailyChatLimitPerUser}
        isUpdating={isUpdatingChatLimit}
        onSave={onSaveChatLimit}
      />

      <ModelsConfigPanel
        modelsForm={modelsForm}
        isUpdatingModels={isUpdatingModels}
        onModelsChange={onModelsChange}
        onSave={onSaveModels}
      />

      <EvaluationModelsPanel
        ragId={ragId}
        models={evaluationModels}
        isUpdating={isUpdatingEvalModels}
        onAdd={onAddEvalModel}
        onDelete={onDeleteEvalModel}
      />

      <RagasMetricsPanel
        ragId={ragId}
        accent={accent}
        ragasMetrics={ragasMetrics}
        isUpdatingRagas={isUpdatingRagas}
        onMetricsChange={onMetricsChange}
        onSave={onSaveRagas}
      />

      <PricingPanel
        pricingModel={pricingModel}
        pricePerCall={pricePerCall}
        isUpdatingPricing={isUpdatingPricing}
        onPricingModelChange={onPricingModelChange}
        onPriceChange={onPriceChange}
        onSave={onSavePricing}
      />

      <CypherRetrievalPanel
        cypherRetrievalEnabled={cypherRetrievalEnabled}
        cypherInstructions={cypherInstructions}
        isUpdating={isUpdatingCypher}
        onSave={onSaveCypher}
      />

      <PruningPanel
        suggestions={pruningSuggestions}
        isApplying={isApplyingPruning}
        onApply={onApplyPruning}
      />

      <div className="mb-6 space-y-4 border-t border-white/10 pt-4">
        <UtilityJudgePanel ragId={ragId} />
        <AutoContextCapturePanel ragId={ragId} />
      </div>

      <p className="mb-4 text-xs text-white/50">
        {t("tabs.dangerZone.manageRlhfQuestions")}
      </p>
      <button
        onClick={() => router.push(`/rag/${ragId}/questions`)}
        className="mb-8 flex items-center gap-2 rounded bg-[var(--accent-cyan)]/10 px-4 py-2 text-xs font-bold uppercase tracking-widest text-[var(--accent-cyan)] transition-colors hover:bg-[var(--accent-cyan)] hover:text-black"
      >
        <CircleDot className="h-4 w-4" />
        {t("tabs.dangerZone.manageRlhfButton")}
      </button>

      <DeletePanel isDeleting={isDeleting} onDelete={onDelete} />
    </section>
  );
}
