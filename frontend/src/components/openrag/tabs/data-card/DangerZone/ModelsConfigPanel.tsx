"use client";

import { useState, useEffect } from "react";
import { type ModelConfig } from "@/data/create-rag";
import { useProviderOptions, useProviderModelIds, useEmbeddingModelIds, useEmbeddingProviders } from "@/hooks/useRegistry";
import { useLanguage } from "@/context/LanguageContext";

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

interface ModelsConfigPanelProps {
  modelsForm: ModelsForm;
  isUpdatingModels: boolean;
  onModelsChange: (models: ModelsForm) => void;
  onSave: () => void;
}

interface ModelSlotProps {
  label: string;
  provider: string;
  model: string;
  apiKey: string;
  temperature?: number;
  dimensions?: number;
  agnostic?: boolean;
  onProviderChange: (provider: string) => void;
  onModelChange: (model: string) => void;
  onApiKeyChange: (key: string) => void;
  onTemperatureChange?: (temp: number) => void;
  onDimensionsChange?: (dims: number) => void;
  showAgnostic?: boolean;
  embedding?: boolean;
}

function ModelSlot({
  label,
  provider,
  model,
  apiKey,
  temperature,
  dimensions,
  agnostic,
  onProviderChange,
  onModelChange,
  onApiKeyChange,
  onTemperatureChange,
  onDimensionsChange,
  showAgnostic,
  embedding,
}: ModelSlotProps) {
  const { t } = useLanguage();
  const providerOptions = embedding ? useEmbeddingProviders() : useProviderOptions();
  const modelOptions = embedding ? useEmbeddingModelIds() : useProviderModelIds();
  const models = provider ? modelOptions[provider] || [] : [];

  return (
    <div className="flex flex-col gap-2 rounded border border-white/10 bg-black/40 p-3">
      <span className="mono text-[10px] uppercase text-[var(--accent-cyan)]">{label}</span>

      <select
        value={provider}
        onChange={(e) => onProviderChange(e.target.value)}
        className="w-full rounded-sm border border-white/10 bg-[#111114] p-1.5 text-xs text-white outline-none focus:border-[var(--accent-cyan)]"
      >
        <option value="" className="bg-[#111114]">{t("tabs.dangerZone.models.selectProvider")}</option>
        {showAgnostic && <option value="agnostic" className="bg-[#111114]">{t("tabs.dangerZone.agnostic")}</option>}
        {providerOptions.map((p) => (
          <option key={p.value} value={p.value} className="bg-[#111114]">{p.label}</option>
        ))}
      </select>

      {provider === "agnostic" ? (
        <div className="flex items-center gap-2 rounded-sm border border-[var(--accent-cyan)]/30 bg-[var(--accent-cyan)]/5 px-2 py-1.5">
          <span className="mono text-[9px] text-[var(--accent-cyan)] leading-relaxed">
            {t("tabs.dangerZone.models.agnosticMode")}
          </span>
        </div>
      ) : (
        <>
          <select
            value={model}
            onChange={(e) => onModelChange(e.target.value)}
            className="w-full rounded-sm border border-white/10 bg-[#111114] p-1.5 text-xs text-white outline-none focus:border-[var(--accent-cyan)]"
          >
            {models.length === 0 && <option value="" className="bg-[#111114]">{t("tabs.dangerZone.models.selectModel")}</option>}
            {models.map((m) => (
              <option key={m} value={m} className="bg-[#111114]">{m}</option>
            ))}
          </select>

          {temperature !== undefined && onTemperatureChange && (
            <div className="flex flex-col gap-1">
              <span className="mono text-[8px] uppercase tracking-widest text-white/40">
                {t("tabs.dangerZone.models.temperature")} {temperature}
              </span>
              <div className="flex items-center gap-2">
                <input
                  type="range"
                  min="0"
                  max="2"
                  step="0.1"
                  value={temperature}
                  onChange={(e) => onTemperatureChange(Number(e.target.value))}
                  className="flex-1 accent-[var(--accent-cyan)] h-1.5"
                />
                <input
                  type="number"
                  min="0"
                  max="2"
                  step="0.1"
                  value={temperature}
                  onChange={(e) => onTemperatureChange(Number(e.target.value))}
                  className="w-16 rounded-sm border border-white/10 bg-[#111114] p-1 text-xs text-white text-center outline-none focus:border-[var(--accent-cyan)]"
                />
              </div>
            </div>
          )}

          {dimensions !== undefined && onDimensionsChange && (
            <div className="flex flex-col gap-1">
              <span className="mono text-[8px] uppercase tracking-widest text-white/40">{t("tabs.dangerZone.models.dimensions")}</span>
              <input
                type="number"
                min="64"
                max="8192"
                step="1"
                value={dimensions}
                onChange={(e) => onDimensionsChange(Number(e.target.value))}
                className="w-full rounded-sm border border-white/10 bg-[#111114] p-1.5 text-xs text-white outline-none focus:border-[var(--accent-cyan)]"
              />
            </div>
          )}

          <input
            type="password"
            placeholder={provider === "edge-ai" ? "No requerida (Edge AI)" : t("tabs.dangerZone.apiKey")}
            value={provider === "edge-ai" ? "" : apiKey}
            disabled={provider === "edge-ai"}
            onChange={(e) => onApiKeyChange(e.target.value)}
            className="w-full rounded-sm border border-white/10 bg-[#111114] p-1.5 text-xs text-white outline-none focus:border-[var(--accent-cyan)] disabled:opacity-50 disabled:cursor-not-allowed"
          />
        </>
      )}
    </div>
  );
}

export function ModelsConfigPanel({
  modelsForm,
  isUpdatingModels,
  onModelsChange,
  onSave,
}: ModelsConfigPanelProps) {
  const { t } = useLanguage();
  const update = (patch: Partial<ModelsForm>) =>
    onModelsChange({ ...modelsForm, ...patch });
  const providerModelIds = useProviderModelIds();
  const embeddingModelIds = useEmbeddingModelIds();

  return (
    <div className="mb-6 border-b border-white/10 pb-6">
      <h3 className="mono mb-4 text-xs font-bold uppercase tracking-widest text-white/70">
        {t("tabs.dangerZone.models.title")}
      </h3>

      <div className="grid grid-cols-1 gap-4 md:grid-cols-3 mb-4">
        <ModelSlot
          label={t("tabs.dangerZone.models.inference")}
          provider={modelsForm.inferenceModel.provider}
          model={modelsForm.inferenceModel.model}
          apiKey={modelsForm.inferenceModel.apiKey}
          temperature={modelsForm.inferenceModel.temperature}
          showAgnostic
          onProviderChange={(p) => {
            const isAgnostic = p === "agnostic";
            update({
              inferenceModel: {
                ...modelsForm.inferenceModel,
                provider: p,
                model: isAgnostic ? "Agnostic" : (providerModelIds[p]?.[0] || ""),
              },
            });
          }}
          onModelChange={(m) => update({ inferenceModel: { ...modelsForm.inferenceModel, model: m } })}
          onApiKeyChange={(k) => update({ inferenceModel: { ...modelsForm.inferenceModel, apiKey: k } })}
          onTemperatureChange={(t) => update({ inferenceModel: { ...modelsForm.inferenceModel, temperature: t } })}
        />

        <ModelSlot
          label={t("tabs.dangerZone.models.ingestion")}
          provider={modelsForm.ingestionModel.provider}
          model={modelsForm.ingestionModel.model}
          apiKey={modelsForm.ingestionModel.apiKey}
          temperature={modelsForm.ingestionModel.temperature}
          onProviderChange={(p) => {
            update({
              ingestionModel: {
                ...modelsForm.ingestionModel,
                provider: p,
                model: providerModelIds[p]?.[0] || "",
              },
            });
          }}
          onModelChange={(m) => update({ ingestionModel: { ...modelsForm.ingestionModel, model: m } })}
          onApiKeyChange={(k) => update({ ingestionModel: { ...modelsForm.ingestionModel, apiKey: k } })}
          onTemperatureChange={(t) => update({ ingestionModel: { ...modelsForm.ingestionModel, temperature: t } })}
        />

        <ModelSlot
          label={t("tabs.dangerZone.models.embeddings")}
          provider={modelsForm.embeddingModel.provider}
          model={modelsForm.embeddingModel.model}
          apiKey={modelsForm.embeddingModel.apiKey}
          dimensions={modelsForm.embeddingModel.dimensions}
          embedding
          onProviderChange={(p) => {
            update({
              embeddingModel: {
                ...modelsForm.embeddingModel,
                provider: p,
                model: embeddingModelIds[p]?.[0] || "",
              },
            });
          }}
          onModelChange={(m) => update({ embeddingModel: { ...modelsForm.embeddingModel, model: m } })}
          onApiKeyChange={(k) => update({ embeddingModel: { ...modelsForm.embeddingModel, apiKey: k } })}
          onDimensionsChange={(d) => update({ embeddingModel: { ...modelsForm.embeddingModel, dimensions: d } })}
        />
      </div>

      <div className="mb-4 grid grid-cols-1 gap-4 md:grid-cols-2">
        <ModelSlot
          label={t("tabs.dangerZone.models.judge")}
          provider={modelsForm.judgeModel.provider}
          model={modelsForm.judgeModel.modelName}
          apiKey={modelsForm.judgeModel.apiKey}
          onProviderChange={(p) => {
            update({
              judgeModel: {
                ...modelsForm.judgeModel,
                provider: p,
                modelName: providerModelIds[p]?.[0] || "",
              },
            });
          }}
          onModelChange={(m) => update({ judgeModel: { ...modelsForm.judgeModel, modelName: m } })}
          onApiKeyChange={(k) => update({ judgeModel: { ...modelsForm.judgeModel, apiKey: k } })}
        />
      </div>

      <button
        onClick={onSave}
        disabled={isUpdatingModels}
        className="mono rounded bg-white/10 px-4 py-2 text-xs font-bold uppercase tracking-widest text-white transition-colors hover:bg-[var(--accent-cyan)] hover:text-black disabled:opacity-50"
      >
        {isUpdatingModels ? t("tabs.dangerZone.models.savingModels") : t("tabs.dangerZone.models.saveChanges")}
      </button>
    </div>
  );
}
