"use client";

import { CampaignPanel } from "../CampaignPanel";
import { useLanguage } from "@/context/LanguageContext";

interface RagasMetrics {
  faithfulness: boolean;
  answerRelevance: boolean;
  contextPrecision: boolean;
  contextRecall: boolean;
}

interface RagasMetricsPanelProps {
  ragId: string;
  accent: string;
  ragasMetrics: RagasMetrics;
  isUpdatingRagas: boolean;
  onMetricsChange: (metrics: RagasMetrics) => void;
  onSave: () => void;
}

export function RagasMetricsPanel({
  ragId,
  accent,
  ragasMetrics,
  isUpdatingRagas,
  onMetricsChange,
  onSave,
}: RagasMetricsPanelProps) {
  const { t } = useLanguage();
  return (
    <div className="mb-6 border-b border-white/10 pb-6">
      <h3 className="mono mb-2 text-xs font-bold uppercase tracking-widest text-white/70">
        {t("tabs.dangerZone.ragas.title")}
      </h3>

      <CampaignPanel ragId={ragId} accent={accent} />

        <p className="mb-4 text-[10px] text-white/50 leading-relaxed max-w-xl">
          {t("tabs.dangerZone.metricsSelectionDesc")}
        </p>
      <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 mb-4 max-w-xl">
        <label className="flex items-center gap-2 rounded border border-white/10 bg-black/40 p-2 cursor-pointer hover:bg-white/5">
          <input
            type="checkbox"
            checked={ragasMetrics.faithfulness}
            onChange={(e) => onMetricsChange({ ...ragasMetrics, faithfulness: e.target.checked })}
            className="accent-[var(--accent-cyan)]"
          />
          <span className="mono text-[10px] text-white/80">{t("tabs.metrics.faithfulness")}</span>
        </label>
        <label className="flex items-center gap-2 rounded border border-white/10 bg-black/40 p-2 cursor-pointer hover:bg-white/5">
          <input
            type="checkbox"
            checked={ragasMetrics.answerRelevance}
            onChange={(e) => onMetricsChange({ ...ragasMetrics, answerRelevance: e.target.checked })}
            className="accent-[var(--accent-cyan)]"
          />
          <span className="mono text-[10px] text-white/80">{t("tabs.metrics.answerRelevance")}</span>
        </label>
        <label className="flex items-center gap-2 rounded border border-white/10 bg-black/40 p-2 cursor-pointer hover:bg-white/5">
          <input
            type="checkbox"
            checked={ragasMetrics.contextPrecision}
            onChange={(e) => onMetricsChange({ ...ragasMetrics, contextPrecision: e.target.checked })}
            className="accent-[var(--accent-cyan)]"
          />
          <span className="mono text-[10px] text-white/80">{t("tabs.metrics.contextPrecision")}</span>
        </label>
        <label className="flex items-center gap-2 rounded border border-white/10 bg-black/40 p-2 cursor-pointer hover:bg-white/5">
          <input
            type="checkbox"
            checked={ragasMetrics.contextRecall}
            onChange={(e) => onMetricsChange({ ...ragasMetrics, contextRecall: e.target.checked })}
            className="accent-[var(--accent-cyan)]"
          />
          <span className="mono text-[10px] text-white/80">{t("tabs.metrics.contextRecall")}</span>
        </label>
      </div>
      <button
        onClick={onSave}
        disabled={isUpdatingRagas}
        className="mono rounded bg-white/10 px-4 py-2 text-xs font-bold uppercase tracking-widest text-white transition-colors hover:bg-[var(--accent-cyan)] hover:text-black disabled:opacity-50"
      >
        {isUpdatingRagas ? t("tabs.dangerZone.ragas.saving") : t("tabs.dangerZone.ragas.updateDimensions")}
      </button>
    </div>
  );
}
