"use client";

import { useState, useEffect } from "react";
import { Cpu, Trash2, PlusCircle } from "lucide-react";
import { useProviderOptions, useProviderModelIds } from "@/hooks/useRegistry";
import { useLanguage } from "@/context/LanguageContext";

interface EvalModel {
  id: string;
  provider: string;
  model_name: string;
  created_at: string;
}

interface EvaluationModelsPanelProps {
  ragId: string;
  models: EvalModel[];
  isUpdating: boolean;
  onAdd: (data: { provider: string; modelName: string; apiKey: string }) => Promise<void>;
  onDelete: (modelId: string) => Promise<void>;
}

export function EvaluationModelsPanel({
  models,
  isUpdating,
  onAdd,
  onDelete,
}: EvaluationModelsPanelProps) {
  const { t } = useLanguage();
  const providers = useProviderOptions();
  const providerModelIds = useProviderModelIds();
  const [showForm, setShowForm] = useState(false);
  const [provider, setProvider] = useState("deepseek");
  const [modelName, setModelName] = useState("");
  const [apiKey, setApiKey] = useState("");

  useEffect(() => {
    setModelName((prev) => {
      const list = providerModelIds[provider] || [];
      return list.includes(prev) ? prev : list[0] || "";
    });
  }, [provider, providerModelIds]);

  const handleAdd = async () => {
    if (!modelName || !apiKey) return;
    await onAdd({ provider, modelName, apiKey });
    setProvider("deepseek");
    setModelName(providerModelIds["deepseek"]?.[0] || "");
    setApiKey("");
    setShowForm(false);
  };

  const providerLabel = (p: string) => providers.find((x) => x.value === p)?.label || p;

  return (
    <div className="mb-6">
      <h3 className="pixel-clean mb-2 text-xs font-bold uppercase tracking-wider text-white/80">
        {t("tabs.dangerZone.eval.title")}
      </h3>
      <p className="mb-3 text-[10px] text-white/50">
        {t("tabs.dangerZone.eval.description")}
      </p>

      {models.length > 0 && (
        <div className="mb-3 space-y-2">
          {models.map((m) => (
            <div
              key={m.id}
              className="flex items-center justify-between rounded border border-white/10 bg-black/20 px-3 py-2"
            >
              <div className="flex items-center gap-3">
                <Cpu className="h-3.5 w-3.5 text-[var(--accent-cyan)]" />
                <span className="text-xs text-white/80">
                  <span className="text-[var(--accent-cyan)]">{providerLabel(m.provider)}</span>
                  {" / "}
                  <span className="text-white/50">{m.model_name}</span>
                </span>
              </div>
              <button
                onClick={() => onDelete(m.id)}
                disabled={isUpdating}
                className="text-white/20 transition-colors hover:text-[var(--accent-red)] disabled:opacity-50"
                title={t("tabs.dangerZone.eval.deleteModel")}
              >
                <Trash2 className="h-3.5 w-3.5" />
              </button>
            </div>
          ))}
        </div>
      )}

      {showForm ? (
        <div className="space-y-3 rounded border border-[var(--accent-cyan)]/30 bg-[var(--accent-cyan)]/5 p-3">
          <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
            <select
              value={provider}
              onChange={(e) => setProvider(e.target.value)}
              className="w-full rounded-sm border border-white/10 bg-[#111114] p-2 text-xs text-white outline-none focus:border-[var(--accent-cyan)]"
            >
              {providers.map((p) => (
                <option key={p.value} value={p.value} className="bg-[#111114]">
                  {p.label}
                </option>
              ))}
            </select>
            <select
              value={modelName}
              onChange={(e) => setModelName(e.target.value)}
              className="w-full rounded-sm border border-white/10 bg-[#111114] p-2 text-xs text-white outline-none focus:border-[var(--accent-cyan)]"
            >
              {(providerModelIds[provider] || []).map(m => (
                <option key={m} value={m} className="bg-[#111114]">
                  {m}
                </option>
              ))}
            </select>
            <input
              type="password"
              value={apiKey}
              onChange={(e) => setApiKey(e.target.value)}
              placeholder={t("tabs.dangerZone.apiKey")}
              className="w-full rounded-sm border border-white/10 bg-[#111114] p-2 text-xs text-white outline-none focus:border-[var(--accent-cyan)]"
            />
          </div>
          <div className="flex gap-2">
            <button
              onClick={handleAdd}
              disabled={isUpdating || !modelName || !apiKey}
              className="rounded bg-[var(--accent-cyan)] px-3 py-1.5 text-[10px] font-bold uppercase text-black transition-colors hover:bg-[var(--accent-cyan)]/80 disabled:opacity-50"
            >
              {t("tabs.dangerZone.save")}
            </button>
            <button
              onClick={() => setShowForm(false)}
              className="rounded bg-white/10 px-3 py-1.5 text-[10px] font-bold uppercase text-white/50 transition-colors hover:text-white"
            >
              {t("tabs.dangerZone.cancel")}
            </button>
          </div>
        </div>
      ) : (
        <button
          onClick={() => setShowForm(true)}
          disabled={isUpdating}
          className="flex items-center gap-1 text-[10px] font-bold uppercase tracking-widest text-[var(--accent-cyan)] transition-colors hover:text-white disabled:opacity-50"
        >
          <PlusCircle className="h-3 w-3" />
          {t("tabs.dangerZone.eval.addModel")}
        </button>
      )}
    </div>
  );
}
