"use client";

import { useState, useEffect } from "react";
import { Plus } from "lucide-react";
import { useProviderOptions, useProviderModelIds } from "@/hooks/useRegistry";
import { useLanguage } from "@/context/LanguageContext";

interface AddEvalModelFormProps {
  onAdd: (data: { provider: string; modelName: string; apiKey: string }) => Promise<void>;
  isUpdating?: boolean;
}

export function AddEvalModelForm({ onAdd, isUpdating }: AddEvalModelFormProps) {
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
    try {
      await onAdd({ provider, modelName, apiKey });
      setProvider("deepseek");
      setModelName(providerModelIds["deepseek"]?.[0] || "");
      setApiKey("");
      setShowForm(false);
    } catch {
      // Error handled by caller (toast in DataCardTab)
    }
  };

  if (showForm) {
    return (
      <div className="space-y-2 rounded border border-[var(--accent-cyan)]/30 bg-[var(--accent-cyan)]/5 p-3">
        <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
          <select
            value={provider}
            onChange={(e) => setProvider(e.target.value)}
            className="w-full rounded-sm border border-white/10 bg-[#111114] p-2 text-[10px] text-white outline-none focus:border-[var(--accent-cyan)]"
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
            className="w-full rounded-sm border border-white/10 bg-[#111114] p-2 text-[10px] text-white outline-none focus:border-[var(--accent-cyan)]"
          >
            {(providerModelIds[provider] || []).map((m) => (
              <option key={m} value={m} className="bg-[#111114]">
                {m}
              </option>
            ))}
          </select>
          <input
            type="password"
            value={apiKey}
            onChange={(e) => setApiKey(e.target.value)}
            placeholder="API Key"
            className="w-full rounded-sm border border-white/10 bg-[#111114] p-2 text-[10px] text-white outline-none focus:border-[var(--accent-cyan)]"
          />
        </div>
        <div className="flex gap-2">
          <button
            onClick={handleAdd}
            disabled={isUpdating || !modelName || !apiKey}
            className="rounded bg-[var(--accent-cyan)] px-3 py-1.5 text-[10px] font-bold uppercase text-black transition-colors hover:bg-[var(--accent-cyan)]/80 disabled:opacity-50"
          >
            Guardar
          </button>
          <button
            onClick={() => setShowForm(false)}
            className="rounded bg-white/10 px-3 py-1.5 text-[10px] font-bold uppercase text-white/50 transition-colors hover:text-white"
          >
            Cancelar
          </button>
        </div>
      </div>
    );
  }

  return (
    <button
      onClick={() => setShowForm(true)}
      className="flex items-center justify-center w-full gap-1 rounded border border-dashed border-white/10 py-1.5 text-[10px] font-bold uppercase tracking-widest text-[var(--accent-cyan)] transition-colors hover:border-[var(--accent-cyan)] hover:bg-[var(--accent-cyan)]/5"
    >
      <Plus className="h-3 w-3" />
    </button>
  );
}
