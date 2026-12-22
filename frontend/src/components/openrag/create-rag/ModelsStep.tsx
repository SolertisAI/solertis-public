"use client";
import * as React from "react";
import { useCreateRag } from "@/context/CreateRagContext";
import { useLanguage } from "@/context/LanguageContext";

import { Cpu, BrainCircuit, DatabaseZap, Layers, Scale } from "lucide-react";
import { type ModelConfig, type EvaluationModelEntry } from "@/data/create-rag";
import { preloadEdgeModel } from "@/lib/edgeAiEmbedder";
import { useProviderOptions, useProviderModelIds, useEmbeddingProviders, useEmbeddingModelIds } from "@/hooks/useRegistry";
import {
  StepHeader,
  StepFooter,
  CyberSelect,
  CyberInput,
  Field,
  InputGroup,
  FieldLabel,
  ProviderApiKeyRow,
} from "./FormPrimitives";


export function ModelsStep() {
  const { form, setForm, next, back } = useCreateRag();
  const { t } = useLanguage();

  function updateModel(
    key: "inferenceModel" | "ingestionModel" | "embeddingModel",
    patch: Partial<ModelConfig>,
  ) {
    setForm((f) => ({ ...f, [key]: { ...f[key], ...patch } }));
  }

  return (
    <>
      <StepHeader
        icon={Cpu}
        title={t("create.models.title")}
        subtitle={t("create.models.subtitle")}
      />

      <div className="grid max-w-4xl grid-cols-1 gap-6 md:grid-cols-2">
        <ModelCard
          icon={BrainCircuit}
          title={t("create.models.inference")}
          description={t("create.models.inferenceDesc")}
          config={form.inferenceModel}
          showTemperature
          showAgnostic
          onChange={(p) => updateModel("inferenceModel", p)}
        />

        <ModelCard
          icon={DatabaseZap}
          title={t("create.models.ingestion")}
          description={t("create.models.ingestionDesc")}
          config={form.ingestionModel}
          showTemperature
          onChange={(p) => updateModel("ingestionModel", p)}
        />

        <ModelCard
          icon={Layers}
          title={t("create.models.embeddings")}
          description={t("create.models.embeddingsDesc")}
          config={form.embeddingModel}
          showDimensions
          isEmbedding
          onChange={(p) => updateModel("embeddingModel", p)}
        />

        <JudgeModelCard
          entry={form.judgeModel}
          onChange={(patch) =>
            setForm((f) => ({
              ...f,
              judgeModel: { ...f.judgeModel, ...patch },
            }))
          }
        />
      </div>

      <div className="mt-8 max-w-4xl">
        <Field label={t("create.models.topK")} icon={DatabaseZap}>
          <InputGroup>
            <div className="flex flex-col gap-2">
              <span className="mono text-[10px] text-white/50">
                {t("create.models.topKDesc")}
              </span>
              <CyberInput
                type="number"
                value={form.topK}
                onChange={(v) => setForm((f) => ({ ...f, topK: Number(v) }))}
                placeholder="Ej: 5"
                min="1"
                max="100"
                className="w-32"
              />
            </div>
          </InputGroup>
        </Field>
      </div>

      <StepFooter onBack={back} onNext={next} />
    </>
  );
}

function ModelCard({
  icon: Icon,
  title,
  description,
  config,
  showTemperature,
  showDimensions,
  showAgnostic,
  isEmbedding,
  onChange,
}: {
  icon: typeof BrainCircuit;
  title: string;
  description?: string;
  config: ModelConfig;
  showTemperature?: boolean;
  showDimensions?: boolean;
  showAgnostic?: boolean;
  isEmbedding?: boolean;
  onChange: (patch: Partial<ModelConfig>) => void;
}) {
  const { t } = useLanguage();
  const isAgnostic = showAgnostic && config.provider === "agnostic";
  const isEdgeAi = config.provider === "edge-ai";

  const allProviderOptions = useProviderOptions();
  const allProviderModels = useProviderModelIds();
  const embeddingProviderOptions = useEmbeddingProviders();
  const embeddingProviderModels = useEmbeddingModelIds();

  const providerOptions = isEmbedding ? embeddingProviderOptions : allProviderOptions;
  const providerModels = isEmbedding ? embeddingProviderModels : allProviderModels;

  const displayOptions = showAgnostic
    ? [{ value: "agnostic", label: t("create.models.agnostic") }, ...providerOptions]
    : providerOptions;

  React.useEffect(() => {
    if (isEdgeAi && typeof window !== "undefined") {
      preloadEdgeModel(config.model).catch(() => {});
    }
  }, [isEdgeAi, config.model]);

  return (
    <div className="flex flex-col gap-4 rounded-lg border border-white/10 bg-black/40 p-5">
      <h3 className="flex items-center gap-2 border-b border-white/10 pb-2 text-sm font-bold uppercase text-white">
        <Icon className="h-4 w-4 text-[var(--accent-cyan)]" />
        {title}
      </h3>
      {description && (
        <p className="mono text-[10px] text-white/40">{description}</p>
      )}

      {isEdgeAi && (
        <div className="flex items-center gap-2 rounded-sm border border-[var(--accent-cyan)]/40 bg-[var(--accent-cyan)]/10 p-2.5 text-xs text-[var(--accent-cyan)]">
          <Cpu className="h-4 w-4 shrink-0" />
          <span>
            <strong>Edge AI Activado:</strong> Generación de embeddings 100% local en el navegador (WASM / WebGPU), sin costos de API de embeddings ni envío de texto a proveedores externos de vectorización.
          </span>
        </div>
      )}

      <div className="grid grid-cols-1 gap-4 md:grid-cols-3">
        <div className="flex flex-col gap-1">
          <span className="mono text-[10px] uppercase text-white/40">Provider</span>
          <select
            value={config.provider}
            onChange={(e) => {
              const newProvider = e.target.value;
              const models = providerModels[newProvider];
              const modelValue = newProvider === "agnostic" ? "Agnostic" : (models?.[0] || "");
              const patch: Partial<ModelConfig> = { provider: newProvider, model: modelValue };
              if (newProvider === "edge-ai") {
                patch.apiKey = "";
                patch.dimensions = 384; // Fase 1.1: modelo Edge único 384d
                if (typeof window !== "undefined") {
                  // Trigger de precarga transparente de pesos en background
                  console.info(`[Edge AI Pre-fetch] Iniciando precarga de modelo ${modelValue} en background.`);
                }
              }
              onChange(patch);
            }}
            className="w-full rounded-sm border border-white/10 bg-[#111114] p-2.5 text-sm text-white outline-none focus:border-[var(--accent-cyan)]"
          >
            {displayOptions.map((p) => (
              <option key={p.value} value={p.value} className="bg-[#111114] text-white">
                {p.label}
              </option>
            ))}
          </select>
        </div>
        {isAgnostic ? (
          <div className="col-span-2 flex h-full w-full items-center rounded-sm border border-[var(--accent-cyan)]/30 bg-[var(--accent-cyan)]/5 px-3 py-2.5">
            <span className="mono text-[10px] text-[var(--accent-cyan)]">
              {t("create.models.agnosticNote")}
            </span>
          </div>
        ) : (
          <>
            <div className="flex flex-col gap-1">
              <span className="mono text-[10px] uppercase text-white/40">Model Name</span>
              <CyberSelect
                value={config.model}
                onChange={(v) => {
                  const patch: Partial<ModelConfig> = { model: v };
                  if (config.provider === "edge-ai") {
                    patch.dimensions = 384; // Fase 1.1: modelo Edge único 384d
                  }
                  onChange(patch);
                }}
                options={config.provider && providerModels[config.provider] ? providerModels[config.provider] : []}
              />
            </div>
            <div className="flex flex-col gap-1">
              <span className="mono text-[10px] uppercase text-white/40">
                API Key {isEdgeAi && "(Local / N/A)"}
              </span>
              <CyberInput
                type="password"
                value={config.apiKey}
                onChange={(v) => onChange({ apiKey: v })}
                placeholder={isEdgeAi ? "No requerida (Edge AI)" : "sk-..."}
                disabled={isEdgeAi}
              />
            </div>
          </>
        )}
      </div>

      <div className="flex gap-4">
        {showTemperature && !isAgnostic && (
          <div className="w-1/3">
            <span className="mono text-[10px] uppercase text-white/40">{t("create.models.temperature")}</span>
            <input
              type="number"
              step="0.1"
              min="0"
              max="2"
              value={config.temperature ?? ""}
              onChange={(e) => onChange({ temperature: Number(e.target.value) })}
              placeholder="Temp"
              className="mt-1 w-full rounded-sm border border-white/10 bg-[#111114] p-2.5 text-sm text-white outline-none focus:border-[var(--accent-cyan)]"
            />
          </div>
        )}
        {showDimensions && (
          <div className="w-1/3">
            <span className="mono text-[10px] uppercase text-white/40">{t("create.models.dimensions")}</span>
            <input
              type="number"
              min="64"
              max="8192"
              step="1"
              value={config.dimensions ?? ""}
              onChange={(e) => onChange({ dimensions: Number(e.target.value) })}
              placeholder="Dim"
              className="mt-1 w-full rounded-sm border border-white/10 bg-[#111114] p-2.5 text-sm text-white outline-none focus:border-[var(--accent-cyan)]"
            />
          </div>
        )}
      </div>
    </div>
  );
}

function JudgeModelCard({
  entry,
  onChange,
}: {
  entry: EvaluationModelEntry;
  onChange: (patch: Partial<EvaluationModelEntry>) => void;
}) {
  const { t } = useLanguage();
  return (
    <div className="flex flex-col gap-4 rounded-lg border border-white/10 bg-black/40 p-5">
      <h3 className="flex items-center gap-2 border-b border-white/10 pb-2 text-sm font-bold uppercase text-white">
        <Scale className="h-4 w-4 text-[var(--accent-cyan)]" />
        {t("create.models.judge")}
      </h3>
      <p className="mono text-[10px] text-white/40">
        {t("create.models.judgeDesc")}
      </p>
      <ProviderApiKeyRow entry={entry} onChange={onChange} />
    </div>
  );
}
