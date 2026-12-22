"use client";

import React, { memo, useRef, useState } from "react";
import { Plus, Trash2, UploadCloud, X, Database, FileText, Loader2, CheckCircle2 } from "lucide-react";
import { toast } from "sonner";
import { Section } from "./Section";
import { useSourcesCrud } from "@/hooks/useSourcesCrud";
import { useConfirm } from "@/context/ConfirmationContext";
import { SqlDbForm } from "./SqlDbForm";
import { SqlStatusBadge } from "./SqlStatusBadge";
import { useLanguage } from "@/context/LanguageContext";
import { readMultiFormatSourceFile } from "@/lib/massiveIngestionClientStrategy";
import type { RagSource } from "@/data/rags";

interface SourcesPanelProps {
  ragId: string;
  isOwner: boolean;
  accent: string;
  sources: RagSource[];
}

const TYPES = ["static_file", "sql_db"] as const;

export const SourcesPanel = memo(function SourcesPanel({
  ragId,
  isOwner,
  accent,
  sources,
}: SourcesPanelProps) {
  const { t } = useLanguage();
  const confirm = useConfirm();
  const conceptInputRef = useRef<HTMLInputElement>(null);
  const [extractingLabel, setExtractingLabel] = useState<string | null>(null);

  const {
    showAdd,
    setShowAdd,
    newSource,
    setNewSource,
    sourceType,
    setSourceType,
    addSource,
    isAdding,
    deleteSource,
    isDeleting,
    ingestSource,
    isIngesting,
  } = useSourcesCrud(ragId);

  const handleDeleteClick = async (sourceId: string) => {
    const targetSource = sources.find((s) => s.id === sourceId);
    const sourceName = targetSource?.name || targetSource?.id || "";
    const rawTitle = t("tabs.sources.deleteSourceConfirmTitle");
    const title = rawTitle.includes("{title}")
      ? rawTitle.replace("{title}", sourceName)
      : rawTitle.includes("{TITLE}")
      ? rawTitle.replace("{TITLE}", sourceName)
      : `${rawTitle}: ${sourceName}`.trim();

    const ok = await confirm({
      title,
      description: t("tabs.sources.deleteSourceConfirmDesc"),
      confirmText: t("tabs.sources.confirmDelete"),
      cancelText: t("tabs.sources.cancel"),
      destructive: true,
    });
    if (ok) {
      deleteSource(sourceId);
    }
  };

  const handleConceptsKeyDown = (
    e: React.KeyboardEvent<HTMLInputElement>,
    current: string
  ) => {
    if (e.key === "Enter" || e.key === ",") {
      e.preventDefault();
      const val = e.currentTarget.value.trim().replace(/^#/, "");
      if (!val) return;
      const tagsList = current
        ? current
            .split(",")
            .map((t: string) => t.trim())
            .filter(Boolean)
        : [];
      if (!tagsList.includes(val)) {
        setNewSource((prev) => ({
          ...prev,
          concepts: [...tagsList, val].join(", "),
        }));
      }
      e.currentTarget.value = "";
    }
  };

  const handleCancel = () => {
    setShowAdd(false);
    setNewSource({
      source_id: "",
      name: "",
      description: "",
      concepts: "",
      url: "",
    });
  };

  const isSqlSource = (s: RagSource) =>
    s.type === "sql_db" && s.sqlSourceConfig;

  // Ocultar fuentes aún en subida (estado transitorio interno) a no-owners.
  const visibleSources = isOwner ? sources : sources.filter((s) => (s.status as string) !== "uploading");

  return (
    <Section title={t("tabs.sources.title")}>
      <div className="overflow-x-auto">
        <table className="w-full text-left mono text-xs">
          <thead>
            <tr
              className="border-b text-[10px] uppercase tracking-widest"
              style={{ borderColor: `${accent}30`, color: accent }}
            >
              <th className="pb-2 font-bold">{t("tabs.sources.source")}</th>
              <th className="pb-2 font-bold">{t("tabs.sources.description")}</th>
              <th className="pb-2 font-bold">{t("tabs.sources.concepts")}</th>
              <th className="pb-2 font-bold">{t("tabs.sources.type")}</th>
              <th className="pb-2 font-bold">{t("tabs.sources.status")}</th>
              {isOwner && <th className="pb-2 w-8" />}
            </tr>
          </thead>
          <tbody className="text-white/60">
            {visibleSources.map((s, idx) => (
              <tr
                key={s.id || idx}
                className="border-b border-white/5 transition-colors hover:bg-white/5 group"
              >
                <td className="py-3 text-white/80">
                  <div className="flex items-center gap-2">
                    {isSqlSource(s) ? (
                      <Database className="h-3 w-3 text-cyan-400/60 flex-shrink-0" />
                    ) : (
                      <FileText className="h-3 w-3 text-white/40 flex-shrink-0" />
                    )}
                    {s.name && s.name !== t("tabs.sources.unnamed")
                      ? s.name
                      : s.url || t("tabs.sources.unnamed")}
                  </div>
                  {isSqlSource(s) && (
                    <div className="text-[9px] text-white/30 mt-0.5">
                      {(s.sqlSourceConfig?.dbType || "postgresql").toUpperCase()} ·{" "}
                      {s.sqlSourceConfig?.tablesToIngest?.length || 0}{t("tabs.sources.tables")}
                    </div>
                  )}
                </td>
                <td className="py-3">{s.description}</td>
                <td className="py-3">{s.concepts}</td>
                <td className="py-3">
                  <span
                    className={`inline-block px-1.5 py-0.5 rounded text-[9px] font-mono ${
                      isSqlSource(s)
                        ? "border border-cyan-500/20 bg-cyan-500/5 text-cyan-400/70"
                        : "border border-white/10 bg-white/5 text-white/40"
                    }`}
                  >
                    {isSqlSource(s) ? t("tabs.sources.sql") : t("tabs.sources.file")}
                  </span>
                </td>
                <td className="py-3">
                  {isSqlSource(s) ? (
                    <SqlStatusBadge
                      status={s.sqlSourceConfig?.ingestionStatus || s.status || "pending"}
                      onIngest={
                        isOwner &&
                        s.id &&
                        !isIngesting &&
                        s.status !== "ingesting" &&
                        s.sqlSourceConfig?.ingestionStatus !== "ingesting" &&
                        s.sqlSourceConfig?.ingestionStatus !== "ingested" &&
                        s.sqlSourceConfig?.ingestionStatus !== "consolidated" &&
                        s.status !== "completed"
                          ? () => ingestSource(s.id!)
                          : undefined
                      }
                      isIngesting={isIngesting || s.status === "ingesting" || s.sqlSourceConfig?.ingestionStatus === "ingesting"}
                      errorMessage={s.sqlSourceConfig?.lastError || s.error}
                    />
                  ) : (
                    <>
                      {(!s.status || s.status === "pending") && (
                        <span className="inline-block px-2 py-0.5 rounded border border-yellow-500/20 bg-yellow-500/5 text-yellow-500/70 text-[10px]">
                          {t("tabs.sources.pending")}
                        </span>
                      )}
                      {s.status === "uploading" && (
                        <span className="inline-block px-2 py-0.5 rounded border border-cyan-500/30 bg-cyan-500/10 text-cyan-400 text-[10px] animate-pulse">
                          {t("tabs.sources.uploading")}
                        </span>
                      )}
                      {s.status === "syncing" && (
                        <span className="inline-block px-2 py-0.5 rounded border border-blue-500/30 bg-blue-500/10 text-blue-400 text-[10px] animate-pulse">
                          {t("tabs.sources.syncing")}
                        </span>
                      )}
                      {s.status === "ingesting" && (
                        <span className="inline-block px-2 py-0.5 rounded border border-cyan-500/30 bg-cyan-500/10 text-cyan-400 text-[10px] animate-pulse">
                          {t("tabs.sources.processing")}
                        </span>
                      )}
                      {s.status === "completed" && (
                        <span className="inline-block px-2 py-0.5 rounded border border-green-500/30 bg-green-500/10 text-green-400 text-[10px]">
                          {t("tabs.sources.completed")}
                        </span>
                      )}
                      {s.status === "failed" && (
                        <div className="relative group inline-flex items-center gap-1 cursor-help">
                          <span className="px-2 py-0.5 rounded border border-red-500/30 bg-red-500/10 text-red-400 text-[10px]">
                            {t("tabs.sources.error")}
                          </span>
                          <span className="text-red-500 text-xs font-bold">⚠️</span>
                          <div className="absolute left-1/2 -translate-x-1/2 bottom-full mb-2 w-64 p-3 bg-black/95 border border-red-500/50 text-[10px] text-red-300 leading-relaxed hidden group-hover:block z-50 rounded shadow-lg backdrop-blur-md mono">
                            <div className="font-bold border-b border-red-500/30 pb-1 mb-1 text-[8px] tracking-widest uppercase text-red-400">
                              {t("tabs.sources.providerFailure")}
                            </div>
                            {s.error || t("tabs.sources.unexpectedFailure")}
                          </div>
                        </div>
                      )}
                    </>
                  )}
                </td>
                {isOwner && (
                  <td className="py-3 w-8 text-center">
                    <button
                      onClick={() => s.id && handleDeleteClick(s.id)}
                      disabled={isDeleting}
                      className="opacity-0 group-hover:opacity-100 transition-opacity text-red-500/60 hover:text-red-400 disabled:opacity-30"
                      title={t("tabs.sources.deleteSource")}
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                    </button>
                  </td>
                )}
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      {isOwner && (
        <div className="mt-4">
          {!showAdd ? (
            <button
              onClick={() => setShowAdd(true)}
              className="mono flex items-center gap-2 border border-dashed border-white/20 bg-black/20 px-4 py-2 text-xs font-bold uppercase tracking-widest text-white/60 transition-all hover:border-[var(--accent-cyan)] hover:text-[var(--accent-cyan)]"
            >
              <Plus className="h-3 w-3" />
              {t("tabs.sources.addResource")}
            </button>
          ) : (
            <div className="border border-white/10 bg-black/40 p-5 space-y-4">
              <div className="flex items-center justify-between border-b border-white/10 pb-2">
                <h3 className="mono text-xs font-bold uppercase tracking-widest text-white/80">
                  {t("tabs.sources.newResource")}
                </h3>
                <button
                  onClick={handleCancel}
                  className="text-white/40 hover:text-white transition-colors"
                >
                  <X className="h-4 w-4" />
                </button>
              </div>

              <div className="flex gap-2">
                {TYPES.map((type) => (
                  <button
                    key={type}
                    onClick={() => setSourceType(type)}
                    className={`flex items-center gap-2 px-4 py-2 text-xs font-bold uppercase tracking-widest rounded-sm border transition-all ${
                      sourceType === type
                        ? "border-[var(--accent-cyan)] text-[var(--accent-cyan)] bg-[var(--accent-cyan)]/10"
                        : "border-white/10 text-white/40 bg-transparent hover:border-white/30 hover:text-white/70"
                    }`}
                  >
                    {type === "sql_db" ? (
                      <Database className="h-3.5 w-3.5" />
                    ) : (
                      <UploadCloud className="h-3.5 w-3.5" />
                    )}
                    {type === "sql_db" ? t("tabs.sources.sqlDatabase") : t("tabs.sources.staticFile")}
                  </button>
                ))}
              </div>

              {sourceType === "sql_db" ? (
                <SqlDbForm
                  connectionString={newSource.connectionString || ""}
                  onConnectionStringChange={(val) =>
                    setNewSource((prev) => ({ ...prev, connectionString: val }))
                  }
                  dbType={newSource.dbType || "postgresql"}
                  onDbTypeChange={(val) =>
                    setNewSource((prev) => ({ ...prev, dbType: val }))
                  }
                  tablesToIngest={newSource.tablesToIngest || ""}
                  onTablesToIngestChange={(val) =>
                    setNewSource((prev) => ({ ...prev, tablesToIngest: val }))
                  }
                  columnMapping={newSource.columnMapping || ""}
                  onColumnMappingChange={(val) =>
                    setNewSource((prev) => ({ ...prev, columnMapping: val }))
                  }
                />
              ) : (
                <div className="flex flex-col gap-2 rounded-sm border border-white/5 bg-[#111114] p-4">
                  <div className="flex items-center gap-4">
                    <UploadCloud className="h-5 w-5 text-white/40 flex-shrink-0" />
                    <input
                      type="file"
                      accept=".pdf,.md,.txt,.json,.csv,.tsv,.xml,.yaml,.yml,.xlsx,.zip,.gz"
                      disabled={Boolean(extractingLabel)}
                      onChange={async (e) => {
                        const file = e.target.files?.[0];
                        if (!file) return;
                        setExtractingLabel("Procesando archivo multi-formato...");
                        try {
                          const { text, pdf, formatNote } = await readMultiFormatSourceFile(file, (page, total) => {
                            setExtractingLabel(`Extrayendo PDF (${page}/${total} págs.)...`);
                          });
                          setNewSource((prev) => ({
                            ...prev,
                            url: file.name,
                            name: prev.name || file.name.replace(/\.[^/.]+$/, ""),
                            content: text,
                          }));
                          if (pdf) {
                            toast.success(
                              `PDF extraído: ${pdf.pageCount} págs. · ${pdf.charCount.toLocaleString()} caracteres`,
                            );
                          } else if (formatNote) {
                            toast.success(formatNote);
                          }
                        } catch (err) {
                          setNewSource((prev) => ({
                            ...prev,
                            url: "",
                            content: "",
                          }));
                          e.target.value = "";
                          toast.error("Error al procesar archivo", {
                            description: err instanceof Error ? err.message : String(err),
                          });
                        } finally {
                          setExtractingLabel(null);
                        }
                      }}
                      className="w-full text-sm text-white/70 file:mr-4 file:rounded-sm file:border file:border-[var(--accent-cyan)] file:bg-[var(--accent-cyan)]/10 file:px-4 file:py-2 file:font-bold file:font-mono file:text-xs file:uppercase file:text-[var(--accent-cyan)] file:transition-all file:hover:bg-[var(--accent-cyan)] file:hover:text-black disabled:opacity-50"
                    />
                  </div>
                  {extractingLabel && (
                    <div className="flex items-center gap-2 mono text-[11px] text-[var(--accent-cyan)]">
                      <Loader2 className="h-3.5 w-3.5 animate-spin" />
                      <span>{extractingLabel}</span>
                    </div>
                  )}
                  {!extractingLabel && newSource.content && newSource.url && (
                    <div className="flex items-center gap-2 mono text-[11px] text-[var(--accent-green)]">
                      <CheckCircle2 className="h-3.5 w-3.5 shrink-0" />
                      <span>
                        {newSource.url} — {newSource.content.length.toLocaleString()} caracteres extraídos
                      </span>
                    </div>
                  )}
                </div>
              )}

              <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                <div className="flex flex-col gap-1">
                  <span className="mono text-[8px] uppercase tracking-widest text-white/40">
                    {t("tabs.sources.sourceId")}
                  </span>
                  <input
                    value={newSource.source_id}
                    onChange={(e) =>
                      setNewSource((prev) => ({
                        ...prev,
                        source_id: e.target.value,
                      }))
                    }
                    placeholder="ej: doc-normativa-01"
                    className="w-full rounded-sm border border-white/10 bg-[#111114] p-1.5 text-xs text-white outline-none focus:border-[var(--accent-cyan)]"
                  />
                </div>
                <div className="flex flex-col gap-1">
                  <span className="mono text-[8px] uppercase tracking-widest text-white/40">
                    {t("tabs.sources.name")}
                  </span>
                  <input
                    value={newSource.name}
                    onChange={(e) =>
                      setNewSource((prev) => ({
                        ...prev,
                        name: e.target.value,
                      }))
                    }
                    placeholder={sourceType === "sql_db" ? "DB Producción" : "Ley Federal de Trabajo"}
                    className="w-full rounded-sm border border-white/10 bg-[#111114] p-1.5 text-xs text-white outline-none focus:border-[var(--accent-cyan)]"
                  />
                </div>
                <div className="flex flex-col gap-1 md:col-span-2">
                  <span className="mono text-[8px] uppercase tracking-widest text-white/40">
                    {t("tabs.sources.description")}
                  </span>
                  <input
                    value={newSource.description}
                    onChange={(e) =>
                      setNewSource((prev) => ({
                        ...prev,
                        description: e.target.value,
                      }))
                    }
                    placeholder={sourceType === "sql_db" ? "Base de datos de producción con datos de usuarios y transacciones" : "Documento oficial del gobierno actualizado a 2025..."}
                    className="w-full rounded-sm border border-white/10 bg-[#111114] p-1.5 text-xs text-white outline-none focus:border-[var(--accent-cyan)]"
                  />
                </div>
                <div className="flex flex-col gap-1 md:col-span-2">
                  <span className="mono text-[8px] uppercase tracking-widest text-white/40">
                    {t("tabs.sources.keyConcepts")}
                  </span>
                  <div className="flex flex-wrap gap-1 mb-1">
                    {newSource.concepts
                      .split(",")
                      .map((t: string) => t.trim())
                      .filter(Boolean)
                      .map((tag, idx) => (
                        <span
                          key={idx}
                          className="flex items-center gap-1 rounded-full border border-[var(--accent-cyan)]/30 bg-[var(--accent-cyan)]/10 px-2 py-0.5 text-[9px] text-[var(--accent-cyan)] mono"
                        >
                          #{tag}
                          <button
                            type="button"
                            onClick={() => {
                              const tagsList = newSource.concepts
                                .split(",")
                                .map((t: string) => t.trim())
                                .filter(Boolean);
                              const updated = tagsList
                                .filter((_, i) => i !== idx)
                                .join(", ");
                              setNewSource((prev) => ({
                                ...prev,
                                concepts: updated,
                              }));
                            }}
                            className="cursor-pointer hover:text-white"
                          >
                            <X className="h-2 w-2" />
                          </button>
                        </span>
                      ))}
                  </div>
                  <input
                    ref={conceptInputRef}
                    type="text"
                    placeholder={t("tabs.sources.conceptsPlaceholder")}
                    onKeyDown={(e) =>
                      handleConceptsKeyDown(e, newSource.concepts)
                    }
                    className="w-full rounded-sm border border-white/10 bg-[#111114] p-1.5 text-xs text-white outline-none focus:border-[var(--accent-cyan)] placeholder:text-white/20"
                  />
                </div>
              </div>

              <div className="flex items-center gap-3 pt-2 border-t border-white/10">
                <button
                  onClick={addSource}
                  disabled={isAdding}
                  className="mono rounded bg-[var(--accent-cyan)]/10 px-4 py-2 text-xs font-bold uppercase tracking-widest text-[var(--accent-cyan)] transition-colors hover:bg-[var(--accent-cyan)] hover:text-black disabled:opacity-50"
                >
                  {isAdding ? t("tabs.sources.saving") : t("tabs.sources.saveResource")}
                </button>
                <button
                  onClick={handleCancel}
                  className="mono text-xs text-white/50 hover:text-white transition-colors"
                >
                  {t("tabs.sources.cancel")}
                </button>
              </div>
            </div>
          )}
        </div>
      )}
    </Section>
  );
});
