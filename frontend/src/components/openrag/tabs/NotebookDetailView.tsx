"use client";

import { useState } from "react";
import { buildAvatarUrl } from "@/data/profile";
import {
  ArrowLeft,
  Download,
  Cpu,
  BookOpen,
  Clock,
  FileText,
} from "lucide-react";
import { notebookService, type ApiNotebook } from "@/services/notebookService";
import { toast } from "sonner";
import { NotebookCellView, type JupyterCell } from "./NotebookCellView";
import { useNotebookFile } from "@/hooks/useNotebookFile";
import { useLanguage } from "@/context/LanguageContext";
import { useGuestGuard } from "@/hooks/useGuestGuard";

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

export function NotebookDetailView({
  notebook,
  ragId,
  onBack,
}: {
  notebook: ApiNotebook;
  ragId: string;
  onBack: () => void;
}) {
  const { t } = useLanguage();
  const { requireAuth } = useGuestGuard();
  const { data: fileData, isLoading: loadingContent } = useNotebookFile(ragId, notebook.id);

  const cells = (fileData?.cells as JupyterCell[]) || [];
  const description = (fileData?.metadata as Record<string, unknown>)?.description as string || "";
  const [downloading, setDownloading] = useState(false);

  const handleDownload = async () => {
    if (!requireAuth("guest.reason.download")) return;
    setDownloading(true);
    try {
      const { url, name } = await notebookService.getDownloadUrl(ragId, notebook.id);
      const filename = name.endsWith(".ipynb") ? name : `${name}.ipynb`;
      if (url.includes(`/rags/${ragId}/notebooks/${notebook.id}/file`)) {
        const raw = await notebookService.getNotebookFile(ragId, notebook.id);
        const blob = new Blob([JSON.stringify(raw, null, 2)], { type: "application/x-ipynb+json" });
        const blobUrl = URL.createObjectURL(blob);
        const a = document.createElement("a");
        a.href = blobUrl;
        a.download = filename;
        document.body.appendChild(a);
        a.click();
        document.body.removeChild(a);
        URL.revokeObjectURL(blobUrl);
        return;
      }
      const a = document.createElement("a");
      a.href = url;
      a.download = filename;
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
    } catch {
      toast.error("Error al generar el link de descarga.");
    } finally {
      setDownloading(false);
    }
  };

  return (
    <div className="flex flex-col gap-4 pb-20">
      <div className="mb-2 flex items-center gap-4 border-b border-white/10 pb-4">
        <button
          onClick={onBack}
          className="mono flex items-center gap-2 text-xs font-bold uppercase tracking-widest text-white/50 transition-colors hover:text-[var(--accent-cyan)]"
        >
          <ArrowLeft className="h-4 w-4" /> {t("tabs.notebook.back")}
        </button>
        <div className="h-4 w-px bg-white/20" />
        <h3 className="truncate text-sm font-bold text-[var(--accent-cyan)] md:text-base">
          {notebook.name.replace(/\.ipynb$/i, "")}
        </h3>
      </div>

      <div className="flex flex-wrap items-center gap-4 border border-white/5 bg-[#111114] p-3 rounded-sm">
        <div className="flex items-center gap-2">
          <img
            src={buildAvatarUrl((notebook.users?.avatar_style || "avataaars") as any, notebook.users?.avatar_seed || notebook.users?.username || "default", "000000", notebook.users?.avatar_url)}
            alt="Uploader"
            className="h-7 w-7 rounded-full bg-black border border-white/10"
          />
          <span className="mono text-[10px] uppercase tracking-widest text-white/60">
            by <span className="text-[var(--accent-cyan)]">{notebook.users?.username}</span>
          </span>
        </div>
        <div className="flex items-center gap-1 text-[10px] text-white/40 mono">
          <Cpu className="h-3 w-3" /> {notebook.kernel_name}
        </div>
        <div className="flex items-center gap-1 text-[10px] text-white/40 mono">
          <BookOpen className="h-3 w-3" /> {notebook.cell_count} cells
        </div>
        {notebook.last_run_at && (
          <div className="flex items-center gap-1 text-[10px] text-[var(--accent-green)]/70 mono">
            <Clock className="h-3 w-3" />
            Last run: {new Date(notebook.last_run_at).toLocaleString()}
          </div>
        )}
        <div className="flex items-center gap-1 text-[10px] text-white/40 mono">
          <FileText className="h-3 w-3" /> {formatBytes(notebook.file_size)}
        </div>

        <button
          onClick={handleDownload}
          disabled={downloading}
          className="ml-auto mono flex items-center gap-2 border border-[var(--accent-cyan)]/50 bg-[var(--accent-cyan)]/10 px-3 py-1.5 text-xs font-bold uppercase tracking-widest text-[var(--accent-cyan)] transition-colors hover:bg-[var(--accent-cyan)]/20 disabled:opacity-50"
        >
          <Download className="h-3 w-3" />
          {downloading ? t("tabs.notebook.generating") : t("tabs.notebook.downloadIpynb")}
        </button>
      </div>

      {description && (
        <div className="border border-white/5 bg-[#111114] p-3 rounded-sm">
          <span className="mono mb-1 block text-[9px] uppercase tracking-widest text-white/30">DESCRIPTION</span>
          <p className="text-xs text-white/70 whitespace-pre-wrap">{description}</p>
        </div>
      )}

      <div className="flex items-center gap-2 border border-[var(--accent-amber)]/30 bg-[var(--accent-amber)]/5 px-4 py-2 rounded-sm">
        <span className="mono text-[9px] uppercase tracking-widest text-[var(--accent-amber)]">
          {t("tabs.notebook.readOnlyNotice")}
        </span>
      </div>

      {loadingContent ? (
        <div className="mono py-8 text-center text-xs tracking-widest text-white/40 uppercase animate-pulse">
          {t("tabs.notebook.loadingCells")}
        </div>
      ) : cells.length === 0 ? (
        <div className="mono py-8 text-center text-xs tracking-widest text-white/30 uppercase">
          {t("tabs.notebook.noCells")}
        </div>
      ) : (
        <div className="flex flex-col gap-3">
          {cells.map((cell, i) => (
            <NotebookCellView key={i} cell={cell} index={i} />
          ))}
        </div>
      )}
    </div>
  );
}
