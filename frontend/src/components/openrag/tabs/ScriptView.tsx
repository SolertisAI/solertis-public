"use client";

import { useState, useEffect } from "react";
import { ArrowLeft, ChevronUp, Copy, Check } from "lucide-react";
import { buildAvatarUrl } from "@/data/profile";
import { useLanguage } from "@/context/LanguageContext";
import { codeService } from "@/services/codeService";
import type { ApiRagScript } from "@/types/api";

export function ScriptView({
  script,
  ragId,
  onBack,
}: {
  script: ApiRagScript;
  ragId: string;
  onBack: () => void;
}) {
  const { t } = useLanguage();
  const [copied, setCopied] = useState(false);
  const [content, setContent] = useState(script.content ?? "");

  // El listado no incluye `content`; cargarlo en solo lectura vía GET /:id/scripts/:scriptId.
  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const full = await codeService.getScriptById(ragId, script.id);
        if (!cancelled && full?.content != null) setContent(full.content);
      } catch {
        // conservar el contenido ya disponible (si lo hubiera)
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [ragId, script.id]);

  const handleCopy = () => {
    navigator.clipboard?.writeText(content);
    setCopied(true);
    setTimeout(() => setCopied(false), 1500);
  };

  return (
    <div className="flex flex-col gap-4 pb-20">
      <div className="mb-4 flex items-center gap-4 border-b border-white/10 pb-4">
        <button
          onClick={onBack}
          className="mono flex items-center gap-2 text-xs font-bold uppercase tracking-widest text-white/50 transition-colors hover:text-[var(--accent-cyan)]"
        >
          <ArrowLeft className="h-4 w-4" /> {t("tabs.script.back")}
        </button>
        <div className="h-4 w-px bg-white/20" />
        <h3 className="truncate text-sm font-bold text-[var(--accent-cyan)] md:text-base">
          {script.title}
        </h3>
      </div>

      <div className="mb-4 flex items-center gap-3 border border-white/5 bg-[#111114] p-3">
        <div className="h-8 w-8 overflow-hidden rounded-full border border-white/10 bg-black">
          <img
            src={buildAvatarUrl((script.users?.avatar_style || "avataaars") as any, script.users?.avatar_seed || "default", "000000", script.users?.avatar_url)}
            alt="User Avatar"
            className="h-full w-full"
          />
        </div>
        <div className="flex-grow">
          <div className="mono text-[10px] uppercase tracking-widest text-white/60">
            By:{" "}
            <span className="text-[var(--accent-cyan)]">{script.users?.username}</span>{" "}
            · {new Date(script.created_at).toLocaleString()}
          </div>
        </div>
        <div className="flex items-center gap-1 rounded-full border border-[var(--accent-cyan)]/40 bg-[var(--accent-cyan)]/10 px-3 py-1 text-[var(--accent-cyan)]">
          <ChevronUp className="h-3 w-3" />
          <span className="mono text-xs font-bold">{script.votes}</span>
        </div>
      </div>

      <div className="flex flex-col overflow-hidden border border-white/10 rounded-sm">
        <div className="relative bg-[#111114] p-4">
          <div className="mb-2 flex items-center justify-between">
            <span className="mono text-[9px] uppercase tracking-widest text-white/30">CONTENT</span>
            <button
              onClick={handleCopy}
              className="text-white/20 transition-colors hover:text-white flex items-center gap-1"
            >
              {copied ? (
                <Check className="h-4 w-4 text-[var(--accent-green)]" />
              ) : (
                <Copy className="h-4 w-4" />
              )}
              <span className="text-xs uppercase font-bold">{copied ? "COPIED" : "COPY"}</span>
            </button>
          </div>
          <pre className="mono overflow-x-auto text-xs leading-loose text-white/80 md:text-sm whitespace-pre-wrap">
            <code>{content}</code>
          </pre>
        </div>
      </div>

      <div className="mt-4 border border-white/5 bg-[#111114] p-4 text-center">
        <span className="mono text-[10px] uppercase tracking-widest text-white/40">
          End of Script
        </span>
      </div>
    </div>
  );
}
