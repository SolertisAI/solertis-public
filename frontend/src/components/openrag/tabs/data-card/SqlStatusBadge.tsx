"use client";

import React, { memo } from "react";
import { Play, RotateCw } from "lucide-react";
import { useLanguage } from "@/context/LanguageContext";

interface SqlStatusBadgeProps {
  status: "pending" | "ingesting" | "ingested" | "consolidated" | "rejected" | "failed" | string;
  onIngest?: () => void;
  isIngesting?: boolean;
  errorMessage?: string | null;
}

export const SqlStatusBadge = memo(function SqlStatusBadge({
  status,
  onIngest,
  isIngesting,
  errorMessage,
}: SqlStatusBadgeProps) {
  const { t } = useLanguage();
  if (status === "pending") {
    return (
      <div className="flex items-center gap-2">
        <span className="inline-block px-2 py-0.5 rounded border border-yellow-500/20 bg-yellow-500/5 text-yellow-500/70 text-[10px]">
          {t("tabs.sql.pending")}
        </span>
        {onIngest && (
          <button
            onClick={onIngest}
            disabled={isIngesting}
            className="flex items-center gap-1 px-2 py-0.5 rounded border border-[var(--accent-cyan)]/30 bg-[var(--accent-cyan)]/10 text-[var(--accent-cyan)] text-[10px] font-bold hover:bg-[var(--accent-cyan)] hover:text-black transition-all disabled:opacity-50"
            title={t("tabs.sql.startIngestion")}
          >
            {isIngesting ? (
              <RotateCw className="h-3 w-3 animate-spin" />
            ) : (
              <Play className="h-3 w-3" />
            )}
            {t("tabs.sql.ingest")}
          </button>
        )}
      </div>
    );
  }

  if (status === "ingesting") {
    return (
      <div className="flex items-center gap-1">
        <span className="inline-block px-2 py-0.5 rounded border border-cyan-500/30 bg-cyan-500/10 text-cyan-400 text-[10px] animate-pulse flex items-center gap-1">
          <RotateCw className="h-2.5 w-2.5 animate-spin" />
          {t("tabs.sql.ingesting")}
        </span>
      </div>
    );
  }

  if (status === "ingested" || status === "consolidated") {
    return (
      <span className="inline-block px-2 py-0.5 rounded border border-green-500/30 bg-green-500/10 text-green-400 text-[10px]">
        {t("tabs.sql.ingested")}
      </span>
    );
  }

  if (status === "failed" || status === "rejected") {
    return (
      <div className="flex items-center gap-2">
        <div className="relative group inline-flex items-center gap-1 cursor-help">
          <span className="px-2 py-0.5 rounded border border-red-500/30 bg-red-500/10 text-red-400 text-[10px]">
            {status === "rejected" ? t("tabs.sql.rejected") : t("tabs.sql.error")}
          </span>
          <span className="text-red-500 text-xs font-bold">⚠️</span>
          <div className="absolute left-1/2 -translate-x-1/2 bottom-full mb-2 w-72 p-3 bg-black/95 border border-red-500/50 text-[10px] text-red-300 leading-relaxed hidden group-hover:block z-50 rounded shadow-lg backdrop-blur-md mono break-words">
            <div className="font-bold border-b border-red-500/30 pb-1 mb-1 text-[8px] tracking-widest uppercase text-red-400">
              {t("tabs.sql.sqlIngestionFailure")}
            </div>
            {errorMessage || t("tabs.sql.ingestionErrorDesc")}
          </div>
        </div>
        {onIngest && (
          <button
            onClick={onIngest}
            disabled={isIngesting}
            className="flex items-center gap-1 px-2 py-0.5 rounded border border-red-500/30 bg-red-500/10 text-red-400 text-[10px] font-bold hover:bg-red-500 hover:text-black transition-all disabled:opacity-50"
            title={t("tabs.sql.retryIngestion")}
          >
            {isIngesting ? (
              <RotateCw className="h-3 w-3 animate-spin" />
            ) : (
              <Play className="h-3 w-3" />
            )}
            {t("tabs.sql.retry")}
          </button>
        )}
      </div>
    );
  }

  return null;
});
