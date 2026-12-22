"use client";

import { useState, useRef } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { buildAvatarUrl } from "@/data/profile";
import { formatBytes } from "@/lib/format";
import { isNotebookFile } from "@/lib/code";
import {
  Search,
  ChevronUp,
  ArrowLeft,
  Copy,
  Check,
  Plus,
  UploadCloud,
  Download,
  FileText,
  Trash2,
  Clock,
  Cpu,
  BookOpen,
} from "lucide-react";
import { codeService } from "@/services/codeService";
import { notebookService, type ApiNotebook } from "@/services/notebookService";
import type { ApiRagScript } from "@/types/api";
import { useScripts } from "@/hooks/useScripts";
import { useNotebooks } from "@/hooks/useNotebooks";
import { useVoteStatuses } from "@/hooks/useVoteStatuses";
import { useAuth } from "@/context/AuthContext";
import { useGuestGuard } from "@/hooks/useGuestGuard";
import { toast } from "sonner";
import { useConfirm } from "@/context/ConfirmationContext";
import { NotebookDetailView } from "./NotebookDetailView";
import { ScriptView } from "./ScriptView";
import { useLanguage } from "@/context/LanguageContext";

export function CodeTab({ ragId }: { ragId: string }) {
  const { t } = useLanguage();
  const { profile } = useAuth();
  const { requireAuth } = useGuestGuard();
  const queryClient = useQueryClient();
  const confirm = useConfirm();

  const { data: scripts = [], isLoading: loadingScripts } = useScripts(ragId);
  const { data: notebooks = [], isLoading: loadingNotebooks } = useNotebooks(ragId);
  const { data: votedMap = {} } = useVoteStatuses(ragId);

  const [selectedScript, setSelectedScript] = useState<ApiRagScript | null>(null);
  const [selectedNotebook, setSelectedNotebook] = useState<ApiNotebook | null>(null);
  const [deletingId, setDeletingId] = useState<string | null>(null);
  const [votingId, setVotingId] = useState<string | null>(null);

  const [search, setSearch] = useState("");
  const [showNewForm, setShowNewForm] = useState(false);
  const [newTitle, setNewTitle] = useState("");
  const [newContent, setNewContent] = useState("");
  const [newDescription, setNewDescription] = useState("");
  const [creating, setCreating] = useState(false);
  const [pendingNotebookJson, setPendingNotebookJson] = useState<string | null>(null);

  const scriptFileInputRef = useRef<HTMLInputElement>(null);

  const handleScriptFileChange = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;

    const reader = new FileReader();
    reader.onload = () => {
      const content = reader.result as string;
      if (isNotebookFile(file.name)) {
        setNewTitle(file.name.replace(/\.ipynb$/i, ""));
        setNewContent("");
        setNewDescription("");
        setPendingNotebookJson(content);
        toast.success(`Archivo "${file.name}" cargado. Completá el formulario y guardalo.`);
      } else {
        setNewTitle(file.name);
        setNewContent(content);
        setNewDescription("");
        setPendingNotebookJson(null);
        toast.success(`Archivo "${file.name}" cargado en el editor.`);
      }
    };
    reader.onerror = () => {
      toast.error(t("tabs.code.errorReadingFile"));
    };
    reader.readAsText(file);
  };

  const handleCreateScript = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!requireAuth("guest.reason.createScript")) return;
    if (!newTitle) {
      toast.error("Error", { description: "El título es obligatorio." });
      return;
    }
    if (!pendingNotebookJson && !newContent) {
      toast.error("Error", { description: "Agregá contenido o seleccioná un archivo .ipynb." });
      return;
    }
    setCreating(true);
    try {
      if (pendingNotebookJson) {
        const title = newTitle.endsWith(".ipynb") ? newTitle : `${newTitle}.ipynb`;
        const nb = await notebookService.uploadNotebook(ragId, title, pendingNotebookJson, newDescription || undefined);
        queryClient.invalidateQueries({ queryKey: ["rag", ragId, "notebooks"] });
        setShowNewForm(false);
        setNewTitle("");
        setNewContent("");
        setNewDescription("");
        setPendingNotebookJson(null);
        setSelectedNotebook(nb);
      } else {
        const ns = await codeService.createScript(ragId, newTitle, newContent);
        queryClient.invalidateQueries({ queryKey: ["rag", ragId, "scripts"] });
        setShowNewForm(false);
        setNewTitle("");
        setNewContent("");
        setNewDescription("");
        setSelectedScript(ns);
      }
    } catch (err: any) {
      console.error(err);
      toast.error("Error al guardar", {
        description: err?.message || "No se pudo guardar."
      });
    } finally {
      setCreating(false);
    }
  };

  const handleDeleteScript = async (script: ApiRagScript) => {
    const ok = await confirm({
      title: t("tabs.code.deleteScriptConfirmTitle").replace("{title}", script.title),
      description:
        t("tabs.code.deleteScriptConfirmDesc"),
      confirmText: t("tabs.code.confirmDelete"),
      cancelText: t("tabs.code.cancel"),
    });
    if (!ok) return;
    setDeletingId(script.id);
    try {
      await codeService.deleteScript(ragId, script.id);
      queryClient.invalidateQueries({ queryKey: ["rag", ragId, "scripts"] });
      toast.success(t("tabs.code.scriptDeleted"));
    } catch {
      toast.error(t("tabs.code.errorDeletingScript"));
    } finally {
      setDeletingId(null);
    }
  };

  const handleDeleteNotebook = async (nb: ApiNotebook) => {
    const ok = await confirm({
      title: t("tabs.code.deleteNotebookConfirmTitle").replace("{title}", nb.name.replace(/\.ipynb$/i, "")),
      description:
        t("tabs.code.deleteNotebookConfirmDesc"),
      confirmText: t("tabs.code.confirmDelete"),
      cancelText: t("tabs.code.cancel"),
    });
    if (!ok) return;
    setDeletingId(nb.id);
    try {
      await notebookService.deleteNotebook(ragId, nb.id);
      queryClient.invalidateQueries({ queryKey: ["rag", ragId, "notebooks"] });
      toast.success(t("tabs.code.notebookDeleted"));
    } catch {
      toast.error(t("tabs.code.errorDeletingNotebook"));
    } finally {
      setDeletingId(null);
    }
  };

  const handleToggleVote = async (e: React.MouseEvent, id: string) => {
    e.stopPropagation();
    if (votingId) return;
    if (!requireAuth("guest.reason.vote")) return;
    setVotingId(id);
    try {
      const { votes, voted } = await codeService.toggleVote(ragId, id);
      queryClient.invalidateQueries({ queryKey: ["rag", ragId, "vote-statuses"] });
    } catch {
      toast.error(t("tabs.code.errorVoting"));
    } finally {
      setVotingId(null);
    }
  };

  const handleDownloadNotebook = async (nb: ApiNotebook) => {
    if (!requireAuth("guest.reason.download")) return;
    try {
      const { url, name } = await notebookService.getDownloadUrl(ragId, nb.id);
      const filename = name.endsWith(".ipynb") ? name : `${name}.ipynb`;
      if (url.includes(`/rags/${ragId}/notebooks/${nb.id}/file`)) {
        const raw = await notebookService.getNotebookFile(ragId, nb.id);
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
      toast.error(t("tabs.code.errorDownloadingNotebook"));
    }
  };

  if (selectedNotebook) {
    return (
      <NotebookDetailView
        notebook={selectedNotebook}
        ragId={ragId}
        onBack={() => setSelectedNotebook(null)}
      />
    );
  }
  if (selectedScript) {
    return <ScriptView script={selectedScript} ragId={ragId} onBack={() => setSelectedScript(null)} />;
  }

  const handleCancelForm = () => {
    setShowNewForm(false);
    setNewTitle("");
    setNewContent("");
    setNewDescription("");
    setPendingNotebookJson(null);
  };

  const isLoading = loadingScripts || loadingNotebooks;

  type ListItem =
    | { type: "script"; data: ApiRagScript }
    | { type: "notebook"; data: ApiNotebook };

  const allItems: ListItem[] = [
    ...scripts.map((s) => ({ type: "script" as const, data: s })),
    ...notebooks.map((n) => ({ type: "notebook" as const, data: n })),
  ].sort(
    (a, b) =>
      new Date(b.data.created_at).getTime() -
      new Date(a.data.created_at).getTime(),
  );

  const filteredItems = allItems.filter((item) =>
    (item.type === "script" ? item.data.title : item.data.name)
      .toLowerCase()
      .includes(search.toLowerCase()),
  );

  return (
    <div className="pb-20">
      <div className="flex flex-col md:flex-row md:items-center justify-between mb-6 gap-4">
        <h2 className="font-bold text-base uppercase tracking-wider text-white/80">
          {t("tabs.code.scriptsAndNotebooks")}
        </h2>
        <button
          onClick={() => {
            if (!requireAuth("guest.reason.createScript")) return;
            showNewForm ? handleCancelForm() : setShowNewForm(true);
          }}
          className="flex items-center gap-2 border border-[var(--accent-cyan)] bg-[var(--accent-cyan)]/10 px-4 py-2 text-sm font-bold uppercase tracking-widest text-[var(--accent-cyan)] transition-colors hover:bg-[var(--accent-cyan)]/20 hover:shadow-[0_0_15px_rgba(0,255,255,0.2)] w-fit"
        >
          {showNewForm ? (
            t("tabs.code.cancel")
          ) : (
            <>
              <Plus className="h-4 w-4" /> CREATE SCRIPT
            </>
          )}
        </button>
      </div>

      {showNewForm && (
        <form
          onSubmit={handleCreateScript}
          className="mb-8 border border-[var(--accent-cyan)]/30 bg-[#111114] p-4 flex flex-col gap-3"
        >
          <div className="flex items-center justify-between">
            <h3 className="font-bold text-[var(--accent-cyan)]">
              {pendingNotebookJson ? t("tabs.code.newNotebook") : t("tabs.code.newScript")}
            </h3>
            {pendingNotebookJson && (
              <span className="mono flex items-center gap-1.5 border border-[var(--accent-amber)]/40 bg-[var(--accent-amber)]/10 px-2.5 py-1 text-[9px] font-bold uppercase tracking-widest text-[var(--accent-amber)]">
                <BookOpen className="h-3 w-3" /> {t("tabs.code.notebookReady")}
              </span>
            )}
          </div>
          <input
            type="text"
            placeholder="Title (e.g. Ingestion Pipeline, Custom Tokenizer)"
            value={newTitle}
            onChange={(e) => setNewTitle(e.target.value)}
            className="bg-black/50 border border-white/10 p-2 text-sm text-white placeholder-white/30 focus:outline-none focus:border-[var(--accent-cyan)]"
            required
          />
          <div className="flex items-center gap-3">
            <span className="mono text-[10px] text-white/40 uppercase">{t("tabs.code.uploadFile")}</span>
            <button
              type="button"
              onClick={() => scriptFileInputRef.current?.click()}
              className="mono flex items-center gap-1.5 border border-white/10 bg-white/5 px-3 py-1.5 text-[10px] font-bold uppercase tracking-widest text-white/70 transition-colors hover:border-[var(--accent-cyan)] hover:text-[var(--accent-cyan)]"
            >
              <UploadCloud className="h-3.5 w-3.5" /> {t("tabs.code.selectFile")}
            </button>
            <span className="mono text-[9px] text-white/30">
              .py, .js, .ts, .txt, .json, .md, .ipynb
            </span>
            <input
              ref={scriptFileInputRef}
              type="file"
              accept=".py,.js,.ts,.txt,.json,.md,.ipynb"
              className="hidden"
              onChange={handleScriptFileChange}
            />
          </div>
          <textarea
            placeholder={
              pendingNotebookJson
                ? t("tabs.code.notebookDescriptionPlaceholder")
                : t("tabs.code.scriptDescriptionPlaceholder")
            }
            value={newDescription}
            onChange={(e) => setNewDescription(e.target.value)}
            className="bg-black/50 border border-white/10 p-2 text-sm text-white placeholder-white/30 focus:outline-none focus:border-[var(--accent-cyan)] min-h-[60px]"
            rows={2}
          />
          {pendingNotebookJson ? (
            <div className="flex items-center gap-2 border border-[var(--accent-amber)]/20 bg-[var(--accent-amber)]/5 px-3 py-2 text-xs text-white/60">
              <BookOpen className="h-4 w-4 text-[var(--accent-amber)]" />
              <span>
                {t("tabs.code.contentLoadedFrom")} <strong className="text-white/80">{newTitle}.ipynb</strong>.
              </span>
            </div>
          ) : (
            <textarea
              placeholder="Paste your code or plain text here..."
              value={newContent}
              onChange={(e) => setNewContent(e.target.value)}
              className="bg-black/50 border border-white/10 p-2 text-sm text-white placeholder-white/30 focus:outline-none focus:border-[var(--accent-cyan)] min-h-[200px] mono"
              required
            />
          )}
          <div className="flex justify-end mt-2">
            <button
              type="submit"
              disabled={creating}
              className="bg-[var(--accent-cyan)] text-black font-bold uppercase tracking-widest text-xs px-6 py-2 hover:bg-cyan-400 transition-colors disabled:opacity-50"
            >
              {creating ? "SAVING..." : pendingNotebookJson ? "SAVE NOTEBOOK" : "SAVE SCRIPT"}
            </button>
          </div>
          <p className="mono text-[9px] text-white/30 leading-relaxed">
            {t("tabs.code.ipynbAutoDetect")}
          </p>
        </form>
      )}

      <div className="mb-6 flex items-center border border-white/10 bg-black/50 px-4 py-3 transition-colors focus-within:border-[var(--accent-cyan)]">
        <Search className="mr-3 h-5 w-5 text-white/40" />
        <input
          type="text"
          value={search}
          onChange={(e) => setSearch(e.target.value)}
          placeholder={t("tabs.code.searchPlaceholder")}
          className="mono w-full bg-transparent text-sm text-white placeholder:text-white/30 focus:outline-none"
        />
      </div>

      <div className="mb-6 flex items-center justify-between border-b border-white/10 pb-2">
        <div className="cyber-scroll flex gap-6 overflow-x-auto text-[10px] font-bold uppercase tracking-widest md:text-xs">
          <span className="cursor-pointer border-b-2 border-[var(--accent-cyan)] pb-2 text-[var(--accent-cyan)] whitespace-nowrap">
            All
          </span>
          <span className="cursor-pointer pb-2 text-white/40 transition-colors hover:text-white whitespace-nowrap">
            Your Work
          </span>
        </div>
      </div>

      <div className="flex flex-col gap-3">
        {isLoading && (
          <div className="p-8 text-center text-white/50 mono animate-pulse">CARGANDO...</div>
        )}
        {!isLoading && filteredItems.length === 0 && (
          <div className="text-center text-white/30 p-8 border border-white/5 bg-[#111114]">
            {t("tabs.code.noScripts")}
          </div>
        )}
        {filteredItems.map((item) => {
          if (item.type === "notebook") {
            const nb = item.data;
            return (
              <div
                key={`nb-${nb.id}`}
                className="group flex cursor-pointer items-center gap-4 border border-white/5 bg-[#111114] p-4 transition-all hover:border-[var(--accent-amber)] hover:bg-[#16161b] rounded-sm"
                onClick={() => {
                  if (!requireAuth("guest.reason.download")) return;
                  setSelectedNotebook(nb);
                }}
              >
                <div className="flex h-10 w-10 flex-shrink-0 items-center justify-center rounded-full border border-[var(--accent-amber)]/30 bg-[var(--accent-amber)]/5 md:h-12 md:w-12">
                  <BookOpen className="h-5 w-5 text-[var(--accent-amber)]" />
                </div>
                <div className="min-w-0 flex-grow">
                  <h3 className="truncate text-sm font-bold transition-colors group-hover:text-[var(--accent-cyan)] md:text-base">
                    {nb.name.replace(/\.ipynb$/i, "")}
                  </h3>
                  <div className="mono mt-1 flex flex-wrap items-center gap-2 text-[9px] text-white/40 md:text-[10px]">
                    <span className="flex items-center gap-1">
                      <Cpu className="h-2.5 w-2.5" /> {nb.kernel_name}
                    </span>
                    <span>•</span>
                    <span>{nb.cell_count} cells</span>
                    <span>•</span>
                    <span>{formatBytes(nb.file_size)}</span>
                    {nb.last_run_at && (
                      <>
                        <span>•</span>
                        <span className="flex items-center gap-1 text-[var(--accent-green)]/70">
                          <Clock className="h-2.5 w-2.5" />
                          {new Date(nb.last_run_at).toLocaleDateString()}
                        </span>
                      </>
                    )}
                  </div>
                </div>
                <div
                  className="flex items-center gap-2"
                  onClick={(e) => e.stopPropagation()}
                >
                  <button
                    type="button"
                    onClick={(e) => handleToggleVote(e, nb.id)}
                    disabled={votingId === nb.id}
                    className={`flex cursor-pointer items-center gap-1 rounded-full border px-2 py-1 transition-colors md:gap-2 md:px-3 ${
                      votedMap[nb.id]
                        ? "border-[var(--accent-cyan)] bg-[var(--accent-cyan)]/15 text-[var(--accent-cyan)]"
                        : "border-white/20 bg-white/5 text-white/70 group-hover:border-[var(--accent-cyan)] group-hover:text-[var(--accent-cyan)]"
                    } disabled:opacity-40`}
                    title={votedMap[nb.id] ? "Quitar voto" : "Votar"}
                  >
                    <ChevronUp className="h-3 w-3 md:h-4 md:w-4" />
                    <span className="text-xs font-bold md:text-sm">{nb.votes ?? 0}</span>
                  </button>
                  <button
                    onClick={() => handleDownloadNotebook(nb)}
                    className="mono flex items-center gap-1 border border-white/10 bg-white/5 px-2 py-1 text-[9px] font-bold uppercase tracking-widest text-white/50 transition-colors hover:border-[var(--accent-cyan)] hover:text-[var(--accent-cyan)]"
                    title="Descargar notebook"
                  >
                    <Download className="h-3 w-3" />
                  </button>
                  {profile?.id && (
                    <button
                      onClick={() => handleDeleteNotebook(nb)}
                      disabled={deletingId === nb.id}
                      className="mono flex items-center gap-1 border border-white/10 bg-white/5 px-2 py-1 text-[9px] font-bold uppercase tracking-widest text-white/50 transition-colors hover:border-[var(--accent-red)] hover:text-[var(--accent-red)] disabled:opacity-30"
                      title={t("tabs.code.deleteNotebook")}
                    >
                      <Trash2 className="h-3 w-3" />
                    </button>
                  )}
                </div>
              </div>
            );
          }
          const script = item.data;
          return (
            <div
              key={`sc-${script.id}`}
              onClick={() => setSelectedScript(script)}
              className="group flex cursor-pointer items-center gap-4 border border-white/5 bg-[#111114] p-4 transition-all hover:border-[var(--accent-cyan)] hover:bg-[#16161b] rounded-sm"
            >
              <div className="h-10 w-10 flex-shrink-0 overflow-hidden rounded-full border border-[var(--accent-cyan)]/30 md:h-12 md:w-12 bg-black">
                <img
                  src={buildAvatarUrl((script.users?.avatar_style || "avataaars") as any, script.users?.avatar_seed || script.users?.username || "default", "000000", script.users?.avatar_url)}
                  alt="User Avatar"
                  className="h-full w-full"
                />
              </div>
              <div className="min-w-0 flex-grow">
                <h3 className="truncate text-sm font-bold transition-colors group-hover:text-[var(--accent-cyan)] md:text-base">
                  {script.title}
                </h3>
                <div className="mono mt-1 flex items-center gap-2 truncate text-[9px] text-white/40 md:text-[10px]">
                  <span>By {script.users?.username}</span>
                  <span>•</span>
                  <span>{new Date(script.created_at).toLocaleDateString()}</span>
                </div>
              </div>
              <div className="flex items-center gap-2" onClick={(e) => e.stopPropagation()}>
                <button
                  type="button"
                  onClick={(e) => handleToggleVote(e, script.id)}
                  disabled={votingId === script.id}
                  className={`flex cursor-pointer items-center gap-1 rounded-full border px-2 py-1 transition-colors md:gap-2 md:px-3 ${
                    votedMap[script.id]
                      ? "border-[var(--accent-cyan)] bg-[var(--accent-cyan)]/15 text-[var(--accent-cyan)]"
                      : "border-white/20 bg-white/5 text-white/70 group-hover:border-[var(--accent-cyan)] group-hover:text-[var(--accent-cyan)]"
                  } disabled:opacity-40`}
                  title={votedMap[script.id] ? "Quitar voto" : "Votar"}
                >
                  <ChevronUp className="h-3 w-3 md:h-4 md:w-4" />
                  <span className="text-xs font-bold md:text-sm">{script.votes}</span>
                </button>
                {profile?.id && (
                  <button
                    onClick={() => handleDeleteScript(script)}
                    disabled={deletingId === script.id}
                    className="mono flex items-center gap-1 border border-white/10 bg-white/5 px-2 py-1 text-[9px] font-bold uppercase tracking-widest text-white/50 transition-colors hover:border-[var(--accent-red)] hover:text-[var(--accent-red)] disabled:opacity-30"
                    title={t("tabs.code.deleteScript")}
                  >
                    <Trash2 className="h-3 w-3" />
                  </button>
                )}
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
}
