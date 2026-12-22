"use client";

import { Bookmark, Trash2, Loader2 } from "lucide-react";
import type { CommunityBenchmarkRef } from "@/types/api";
import { useLanguage } from "@/context/LanguageContext";

interface CommunityBenchmarkCardProps {
  benchmarkRef: CommunityBenchmarkRef;
  onRemove: () => Promise<void>;
  isRemoving: boolean;
}

export function CommunityBenchmarkCard({ benchmarkRef, onRemove, isRemoving }: CommunityBenchmarkCardProps) {
  const { t, lang } = useLanguage();
  const localeMap: Record<string, string> = { es: "es-AR", en: "en-US", zh: "zh-CN", pt: "pt-BR" };
  const currentLocale = localeMap[lang] || "es-AR";

  return (
    <div className="flex items-center justify-between rounded-lg border border-[var(--accent-cyan)]/10 bg-[var(--accent-cyan)]/5 px-4 py-3">
      <div className="flex items-center gap-3">
        <Bookmark className="h-4 w-4 text-[var(--accent-cyan)]/50" />
        <div>
          <p className="text-sm font-medium text-white/80">
            {t("dashboard.evalDetail.communityBadge").replace("{name}", benchmarkRef.sourceRagName || "")}
          </p>
          <p className="mono text-[10px] text-white/40">
            {t("dashboard.evalDetail.importedAt").replace("{date}", new Date(benchmarkRef.importedAt).toLocaleDateString(currentLocale))}
          </p>
        </div>
      </div>
      <button
        onClick={onRemove}
        disabled={isRemoving}
        className="mono flex items-center gap-1.5 rounded border border-red-400/20 px-2.5 py-1.5 text-[10px] font-bold uppercase tracking-widest text-red-400/70 transition-colors hover:bg-red-400/10 hover:text-red-400 disabled:opacity-50"
      >
        {isRemoving ? <Loader2 className="h-3 w-3 animate-spin" /> : <Trash2 className="h-3 w-3" />}
        {t("dashboard.evalDetail.remove")}
      </button>
    </div>
  );
}

