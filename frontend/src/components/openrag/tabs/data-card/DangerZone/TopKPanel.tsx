"use client";
import { useLanguage } from "@/context/LanguageContext";

interface TopKPanelProps {
  topK: number;
  originalTopK: number;
  isUpdatingTopK: boolean;
  onTopKChange: (val: number) => void;
  onSave: () => void;
}

export function TopKPanel({ topK, originalTopK, isUpdatingTopK, onTopKChange, onSave }: TopKPanelProps) {
  const { t } = useLanguage();
  return (
    <div className="mb-6 flex items-center gap-4 border-b border-white/10 pb-6">
      <label className="mono text-xs font-bold uppercase tracking-widest text-white/70">
        {t("tabs.dangerZone.topK.title")}
      </label>
      <input
        type="number"
        value={topK}
        onChange={(e) => onTopKChange(Number(e.target.value))}
        disabled={isUpdatingTopK}
        min="1"
        max="100"
        className="mono border border-white/20 bg-black px-3 py-1 text-xs uppercase tracking-widest text-white outline-none focus:border-[var(--accent-cyan)] disabled:opacity-50 w-24"
      />
      <button
        onClick={onSave}
        disabled={isUpdatingTopK || topK === originalTopK}
        className="mono rounded bg-white/10 px-3 py-1 text-xs font-bold uppercase tracking-widest text-white transition-colors hover:bg-[var(--accent-cyan)] hover:text-black disabled:opacity-50"
      >
        {isUpdatingTopK ? t("tabs.dangerZone.topK.saving") : t("tabs.dangerZone.topK.save")}
      </button>
    </div>
  );
}
