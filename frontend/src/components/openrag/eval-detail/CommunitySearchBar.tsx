"use client";

import { useState, useCallback, useRef } from "react";
import { Search, Loader2, Download } from "lucide-react";
import type { CommunityBenchmarkSearchResult } from "@/types/api";
import { ragService } from "@/services/ragService";
import { toast } from "sonner";
import { useLanguage } from "@/context/LanguageContext";

interface CommunitySearchBarProps {
  ragId: string;
  onImported?: () => void;
}

export function CommunitySearchBar({ ragId, onImported }: CommunitySearchBarProps) {
  const { t } = useLanguage();
  const [query, setQuery] = useState("");
  const [results, setResults] = useState<CommunityBenchmarkSearchResult[]>([]);
  const [importingId, setImportingId] = useState<string | null>(null);
  const [isSearching, setIsSearching] = useState(false);
  const debounceRef = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);

  const handleSearch = useCallback((value: string) => {
    setQuery(value);
    if (debounceRef.current) clearTimeout(debounceRef.current);

    if (value.trim().length < 2) {
      setResults([]);
      return;
    }

    debounceRef.current = setTimeout(async () => {
      setIsSearching(true);
      try {
        const data = await ragService.searchCommunityBenchmarks(value.trim(), ragId);
        setResults(data);
      } catch {
        setResults([]);
        toast.error(t("dashboard.evalDetail.toastCommunitySearchError"));
      } finally {
        setIsSearching(false);
      }
    }, 300);
  }, [ragId, t]);

  const handleImport = useCallback(async (sourceRagId: string) => {
    setImportingId(sourceRagId);
    try {
      await ragService.importCommunityBenchmark(ragId, sourceRagId);
      setResults([]);
      setQuery("");
      toast.success(t("dashboard.evalDetail.toastCommunityImportSuccess"));
      onImported?.();
    } catch (err: any) {
      toast.error(t("dashboard.evalDetail.toastCommunityImportError"), {
        description: err?.message || t("dashboard.evalDetail.toastCommunityImportErrorDesc"),
      });
    } finally {
      setImportingId(null);
    }
  }, [ragId, onImported, t]);

  return (
    <div className="space-y-3">
      <div className="relative">
        <Search className="absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-white/30" />
        <input
          type="text"
          value={query}
          onChange={(e) => handleSearch(e.target.value)}
          placeholder={t("dashboard.evalDetail.searchCommunityPlaceholder")}
          className="w-full rounded-lg border border-white/10 bg-black/30 py-2.5 pl-10 pr-4 text-sm text-white/80 outline-none transition-colors placeholder:text-white/20 focus:border-[var(--accent-cyan)]/50"
        />
      </div>

      {results.length > 0 && (
        <div className="space-y-2">
          {results.map((r) => (
            <div
              key={r.resource_id}
              className="flex items-center justify-between rounded-lg border border-white/5 bg-white/[0.02] px-4 py-3"
            >
              <div className="flex-1">
                <p className="text-sm font-medium text-white/80">{r.resource_name}</p>
                <p className="mono text-[10px] text-white/40">
                  {r.owner_username} · {t("dashboard.evalDetail.questionsCount").replace("{count}", String(r.test_count))}
                </p>
              </div>
              <button
                onClick={() => handleImport(r.resource_id)}
                disabled={importingId === r.resource_id}
                className="mono flex items-center gap-1.5 rounded bg-[var(--accent-cyan)]/10 px-3 py-1.5 text-[10px] font-bold uppercase tracking-widest text-[var(--accent-cyan)] transition-all hover:bg-[var(--accent-cyan)]/20 disabled:opacity-50"
              >
                {importingId === r.resource_id ? (
                  <Loader2 className="h-3 w-3 animate-spin" />
                ) : (
                  <Download className="h-3 w-3" />
                )}
                {importingId === r.resource_id ? t("dashboard.evalDetail.importing") : t("dashboard.evalDetail.import")}
              </button>
            </div>
          ))}
        </div>
      )}

      {query.trim().length >= 2 && results.length === 0 && !isSearching && (
        <p className="mono text-[10px] text-white/30">{t("dashboard.evalDetail.noResultsForQuery").replace("{query}", query)}</p>
      )}

      {isSearching && (
        <div className="flex items-center justify-center py-4">
          <Loader2 className="h-5 w-5 animate-spin text-white/30" />
        </div>
      )}
    </div>
  );
}

