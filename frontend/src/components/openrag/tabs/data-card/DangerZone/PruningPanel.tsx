"use client";

import { Scissors, Loader2, FlaskConical } from "lucide-react";
import { useLanguage } from "@/context/LanguageContext";
import type { PruningSuggestions } from "@/data/rags";

interface PruningPanelProps {
  suggestions: PruningSuggestions | null | undefined;
  isApplying: boolean;
  onApply: () => void;
}

export function PruningPanel({ suggestions, isApplying, onApply }: PruningPanelProps) {
  const { t } = useLanguage();
  const hasCandidates = suggestions?.candidates && suggestions.candidates.length > 0;

  return (
    <div className="mb-6 rounded border border-amber-500/30 bg-amber-500/5 p-4">
      <h3 className="pixel-clean mb-2 flex items-center gap-2 text-xs uppercase tracking-wider text-amber-400">
        <Scissors className="h-3.5 w-3.5" />
        {t("tabs.dangerZone.pruning.title")}
      </h3>

      {!suggestions ? (
        <p className="text-xs text-white/40">
          {t("tabs.dangerZone.pruning.noAnalysis")}
        </p>
      ) : suggestions.applied ? (
        <div className="text-xs text-green-400">
          {t("tabs.dangerZone.pruning.appliedOn")}
          {suggestions.appliedAt
            ? new Date(suggestions.appliedAt).toLocaleDateString("es-ES", {
                day: "numeric",
                month: "short",
                year: "numeric",
                hour: "2-digit",
                minute: "2-digit",
              })
            : t("tabs.dangerZone.pruning.unknownDate")}
          .
        </div>
      ) : !hasCandidates ? (
        <div className="flex items-center gap-2 text-xs text-green-400/80">
          <FlaskConical className="h-3 w-3" />
          {t("tabs.dangerZone.pruning.noUnusedVectors")}
        </div>
      ) : (
        <>
          <p className="mb-1 text-xs text-white/60">
            {t("tabs.dangerZone.pruning.detected")}
            <span className="font-bold text-amber-400">
              {suggestions.candidates.length}
            </span>
            {t("tabs.dangerZone.pruning.fragmentsWithoutQueries")}
            {suggestions.totalNodes}{t("tabs.dangerZone.pruning.vectors")}
          </p>
          <p className="mb-3 text-[10px] text-white/40">
            {t("tabs.dangerZone.pruning.analyzed")}
            {new Date(suggestions.analyzedAt).toLocaleDateString("es-ES")}.
            {t("tabs.dangerZone.pruning.noiseHint")}
          </p>
          <button
            onClick={onApply}
            disabled={isApplying}
            className="flex items-center gap-2 rounded bg-amber-500/15 px-4 py-2 text-xs font-bold uppercase tracking-widest text-amber-400 transition-colors hover:bg-amber-500 hover:text-black disabled:opacity-50"
          >
            {isApplying ? (
              <>
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
                {t("tabs.dangerZone.pruning.applying")}
              </>
            ) : (
              <>
                <Scissors className="h-3.5 w-3.5" />
                {t("tabs.dangerZone.pruning.applyPruning")} ({suggestions.candidates.length} fragmentos)
              </>
            )}
          </button>
        </>
      )}
    </div>
  );
}
