"use client";

import { useState, useEffect } from "react";
import { Info } from "lucide-react";
import { useLanguage } from "@/context/LanguageContext";

interface CypherRetrievalPanelProps {
  cypherRetrievalEnabled: boolean;
  cypherInstructions: string;
  isUpdating: boolean;
  onSave: (enabled: boolean, instructions: string) => void;
}

export function CypherRetrievalPanel({
  cypherRetrievalEnabled,
  cypherInstructions,
  isUpdating,
  onSave,
}: CypherRetrievalPanelProps) {
  const { t } = useLanguage();
  const [enabled, setEnabled] = useState(cypherRetrievalEnabled);
  const [instructions, setInstructions] = useState(cypherInstructions);

  // Sync with props when they change
  useEffect(() => {
    setEnabled(cypherRetrievalEnabled);
    setInstructions(cypherInstructions);
  }, [cypherRetrievalEnabled, cypherInstructions]);

  const hasChanges = enabled !== cypherRetrievalEnabled || instructions !== cypherInstructions;

  return (
    <div className="mb-6 border-b border-white/10 pb-6">
      <h3 className="mono mb-4 text-xs font-bold uppercase tracking-widest text-white/70">
        {t("tabs.dangerZone.cypher.title")}
      </h3>

      <div className="flex items-center gap-2 mb-4">
        <input
          type="checkbox"
          id="cypherEnabled"
          checked={enabled}
          onChange={(e) => setEnabled(e.target.checked)}
          className="rounded border-white/10 bg-[#111114] text-[var(--accent-cyan)] outline-none focus:ring-0 focus:ring-offset-0 h-4 w-4"
        />
        <label htmlFor="cypherEnabled" className="mono text-xs text-white/80 cursor-pointer select-none">
          {t("tabs.dangerZone.cypher.enableLabel")}
        </label>
      </div>

      {enabled && (
        <div className="flex flex-col gap-2 mb-4">
          <div className="flex items-start gap-2 rounded-sm border border-yellow-500/30 bg-yellow-500/5 px-3 py-2">
            <Info className="h-4 w-4 text-yellow-500 flex-shrink-0 mt-0.5" />
            <div className="flex flex-col">
              <span className="mono text-[10px] text-yellow-500 uppercase font-bold leading-normal">
                {t("tabs.dangerZone.cypher.configRequirement")}
              </span>
              <span className="mono text-[9px] text-white/60 leading-relaxed mt-0.5">
                {t("tabs.dangerZone.cypher.requirementSubtext")}
              </span>
            </div>
          </div>

          <label className="mono text-[10px] text-white/50 uppercase tracking-wider">
            {t("tabs.dangerZone.cypher.instructionsLabel")}
          </label>
          <textarea
            value={instructions}
            onChange={(e) => setInstructions(e.target.value)}
            placeholder={t("tabs.dangerZone.cypher.placeholder")}
            rows={4}
            className="mono w-full rounded-sm border border-white/10 bg-[#111114] p-2 text-xs text-white outline-none focus:border-[var(--accent-cyan)]"
          />
        </div>
      )}

      <button
        onClick={() => onSave(enabled, instructions)}
        disabled={isUpdating || !hasChanges}
        className="mono rounded bg-white/10 px-4 py-2 text-xs font-bold uppercase tracking-widest text-white transition-colors hover:bg-[var(--accent-cyan)] hover:text-black disabled:opacity-50"
      >
        {isUpdating ? t("tabs.dangerZone.cypher.saving") : t("tabs.dangerZone.cypher.updateConfig")}
      </button>
    </div>
  );
}
