"use client";
import { useState } from "react";
import { toast } from "sonner";
import { useCreateRag } from "@/context/CreateRagContext";
import { useLanguage } from "@/context/LanguageContext";

import { Database, FileText, UploadCloud, Server, X, Loader2, CheckCircle2, Sparkles } from "lucide-react";
import {
  readMultiFormatSourceFile,
  analyzeMassiveIngestionClient,
} from "@/lib/massiveIngestionClientStrategy";
import type {
  CreateRagForm,
  StaticSourceEntry,
  SqlSourceEntry,
} from "@/data/create-rag";
import { genId } from "@/data/create-rag";
import {
  StepHeader,
  StepFooter,
  InputGroup,
  MiniLabel,
  TrashButton,
  AddButton,
  CyberInput,
  CyberTextarea,
} from "./FormPrimitives";



export function DataSourcesStep() {
  const { form, setForm, next, back } = useCreateRag();
  const { t } = useLanguage();
  const [extractingById, setExtractingById] = useState<Record<string, string>>({});

  // === Static sources ===
  function addStatic() {
    setForm((f) => ({
      ...f,
      staticSources: [
        ...f.staticSources,
        {
          id: genId("static"),
          fileName: "",
          sourceId: "",
          name: "",
          description: "",
          concepts: "",
        },
      ],
    }));
  }
  function removeStatic(id: string) {
    setForm((f) => ({
      ...f,
      staticSources: f.staticSources.filter((s) => s.id !== id),
    }));
  }
  function updateStatic(id: string, patch: Partial<StaticSourceEntry>) {
    setForm((f) => ({
      ...f,
      staticSources: f.staticSources.map((s) =>
        s.id === id ? { ...s, ...patch } : s,
      ),
    }));
  }

  // === SQL sources ===
  function addSql() {
    setForm((f) => ({
      ...f,
      sqlSources: [
        ...f.sqlSources,
        {
          id: genId("sql"),
          name: "",
          description: "",
          concepts: "",
          host: "",
          port: "5432",
          database: "",
          username: "",
          password: "",
          dbType: "postgresql",
          tablesToIngest: "",
          columnMapping: "",
        },
      ],
    }));
  }
  function removeSql(id: string) {
    setForm((f) => ({
      ...f,
      sqlSources: f.sqlSources.filter((s) => s.id !== id),
    }));
  }
  function updateSql(id: string, patch: Partial<SqlSourceEntry>) {
    setForm((f) => ({
      ...f,
      sqlSources: f.sqlSources.map((s) =>
        s.id === id ? { ...s, ...patch } : s,
      ),
    }));
  }


  const massiveAnalysis = analyzeMassiveIngestionClient(form.staticSources);
  const isSmartCuration = form.curationMode === "smart_massive";

  return (
    <>
      <StepHeader
        icon={Database}
        title={t("create.dataSources.title")}
        subtitle={t("create.dataSources.subtitle")}
      />

      {/* DETECTOR AUTOMÁTICO DE INGESTA MASIVA / MULTI-FORMATO (Patrón Strategy) */}
      {massiveAnalysis.isMassive && (
        <div className="mb-8 rounded-sm border border-[var(--accent-cyan)]/35 bg-[var(--accent-cyan)]/[0.06] p-5">
          <div className="flex flex-wrap items-start justify-between gap-4">
            <div className="space-y-1.5 max-w-2xl">
              <div className="flex items-center gap-2 mono text-xs font-bold uppercase tracking-wider text-[var(--accent-cyan)]">
                <Sparkles className="h-4 w-4 shrink-0" />
                <span>Ingesta Masiva / Multi-Formato Detectada</span>
              </div>
              <p className="text-xs leading-relaxed text-white/75">
                {massiveAnalysis.reasons.join(" · ")}. Activa la{" "}
                <strong className="text-white">Curación Inteligente</strong> para omitir duplicados redundantes,
                aplicar extracción determinística de conceptos en JSON/XML/CSV/XLSX y reducir en ~
                {massiveAnalysis.reductionPercent}% el consumo de nodos ({massiveAnalysis.estimatedStandardChunks.toLocaleString()} →{" "}
                {massiveAnalysis.estimatedCuratedChunks.toLocaleString()} nodos estimados).
              </p>
            </div>
            <label className="mono flex cursor-pointer items-center gap-2.5 rounded-sm border border-[var(--accent-cyan)]/50 bg-black/50 px-3.5 py-2 text-[11px] font-bold uppercase text-white">
              <input
                type="checkbox"
                checked={isSmartCuration}
                onChange={(e) =>
                  setForm((f) => ({
                    ...f,
                    curationMode: e.target.checked ? "smart_massive" : "standard",
                  }))
                }
                className="h-4 w-4 accent-[var(--accent-cyan)]"
              />
              <span>Aplicar Curación Recomendada</span>
            </label>
          </div>
        </div>
      )}

      {/* STATIC SOURCES */}
      <div className="mb-12">
        <div className="mb-6 flex items-center justify-between border-b border-white/10 pb-3">
          <h2 className="flex items-center gap-3 text-lg font-bold uppercase text-white">
            <FileText className="h-5 w-5 text-[var(--accent-cyan)]" />
            {t("create.dataSources.staticTitle")}
          </h2>
        </div>

        <div className="flex flex-col gap-6">
          {form.staticSources.length === 0 && (
            <p className="mono py-8 text-center text-[10px] uppercase tracking-widest text-white/30">
              {t("create.dataSources.noStatic")}
            </p>
          )}
          {form.staticSources.map((src) => (
            <div
              key={src.id}
              className="relative rounded-sm border border-white/10 bg-black/40 p-6 transition-all focus-within:border-[var(--accent-cyan)]"
            >
              <TrashButton onClick={() => removeStatic(src.id)} />

              <div className="mb-6 flex flex-col gap-2 rounded-sm border border-white/5 bg-[#111114] p-4">
                <div className="flex items-center gap-4">
                  <UploadCloud className="h-6 w-6 text-white/40 shrink-0" />
                  <input
                    type="file"
                    accept=".pdf,.md,.txt,.json,.csv,.tsv,.xml,.yaml,.yml,.xlsx,.zip,.gz"
                    disabled={Boolean(extractingById[src.id])}
                    onChange={async (e) => {
                      const file = e.target.files?.[0];
                      if (!file) return;
                      const defaultName = src.name || file.name.replace(/\.[^/.]+$/, "");
                      setExtractingById((prev) => ({ ...prev, [src.id]: "Procesando archivo multi-formato..." }));
                      try {
                        const { text, pdf, formatNote } = await readMultiFormatSourceFile(file, (page, total) => {
                          setExtractingById((prev) => ({
                            ...prev,
                            [src.id]: `Extrayendo PDF (${page}/${total} págs.)...`,
                          }));
                        });
                        updateStatic(src.id, {
                          fileName: file.name,
                          name: defaultName,
                          content: text,
                        });
                        if (pdf) {
                          const extraNote = pdf.truncated
                            ? " (texto truncado al límite de 4 MB)"
                            : pdf.scannedPagesWithoutText > 0
                              ? ` (${pdf.scannedPagesWithoutText} págs. sin capa de texto omitidas)`
                              : "";
                          toast.success(
                            `PDF procesado: ${pdf.pageCount} págs. · ${pdf.charCount.toLocaleString()} caracteres${extraNote}`,
                          );
                        } else if (formatNote) {
                          toast.success(formatNote);
                        }
                      } catch (err) {
                        updateStatic(src.id, {
                          fileName: "",
                          content: "",
                        });
                        e.target.value = "";
                        toast.error("No se pudo extraer el archivo", {
                          description: err instanceof Error ? err.message : String(err),
                        });
                      } finally {
                        setExtractingById((prev) => {
                          const next = { ...prev };
                          delete next[src.id];
                          return next;
                        });
                      }
                    }}
                    className="w-full text-sm text-white/70 file:mr-4 file:rounded-sm file:border file:border-[var(--accent-cyan)] file:bg-[var(--accent-cyan)]/10 file:px-4 file:py-2 file:font-bold file:font-mono file:text-xs file:uppercase file:text-[var(--accent-cyan)] file:transition-all file:hover:bg-[var(--accent-cyan)] file:hover:text-black disabled:opacity-50"
                  />
                </div>
                {extractingById[src.id] && (
                  <div className="flex items-center gap-2 mono text-[11px] text-[var(--accent-cyan)]">
                    <Loader2 className="h-3.5 w-3.5 animate-spin" />
                    <span>{extractingById[src.id]}</span>
                  </div>
                )}
                {!extractingById[src.id] && src.content && src.fileName && (
                  <div className="flex items-center gap-2 mono text-[11px] text-[var(--accent-green)]">
                    <CheckCircle2 className="h-3.5 w-3.5 shrink-0" />
                    <span>
                      {src.fileName} — {src.content.length.toLocaleString()} caracteres listos para ingesta
                    </span>
                  </div>
                )}
              </div>

              <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
                <InputGroup className="p-3">
                  <MiniLabel>{t("create.dataSources.staticId")}</MiniLabel>
                  <CyberInput
                    value={src.sourceId}
                    onChange={(v) => updateStatic(src.id, { sourceId: v })}
                    placeholder="ej: doc-normativa-01"
                    mono
                    className="text-xs"
                  />
                </InputGroup>
                <InputGroup className="p-3">
                  <MiniLabel>{t("create.dataSources.staticName")}</MiniLabel>
                  <CyberInput
                    value={src.name}
                    onChange={(v) => updateStatic(src.id, { name: v })}
                    placeholder="Ley Federal de Trabajo"
                    className="text-xs"
                  />
                </InputGroup>
                <InputGroup className="p-3 md:col-span-2">
                  <MiniLabel>{t("create.dataSources.staticDesc")}</MiniLabel>
                  <CyberInput
                    value={src.description}
                    onChange={(v) => updateStatic(src.id, { description: v })}
                    placeholder="Documento oficial del gobierno actualizado a 2025..."
                    className="text-xs"
                  />
                </InputGroup>
                <InputGroup className="p-3 md:col-span-2">
                  <MiniLabel>{t("create.dataSources.concepts")}</MiniLabel>
                  <div className="flex flex-wrap gap-2 mb-1.5 mt-1">
                    {(src.concepts ? src.concepts.split(",").map((t: string) => t.trim()).filter(Boolean) : []).map((tag: string, tagIdx: number) => (
                      <span
                        key={tagIdx}
                        className="flex items-center gap-1.5 rounded-full border border-[var(--accent-cyan)]/30 bg-[var(--accent-cyan)]/10 px-2.5 py-0.5 text-[10px] font-medium text-[var(--accent-cyan)] mono"
                      >
                        #{tag}
                        <button
                          type="button"
                          onClick={() => {
                            const tagsList = src.concepts ? src.concepts.split(",").map((t: string) => t.trim()).filter(Boolean) : [];
                            const updatedTags = tagsList.filter((_, idx) => idx !== tagIdx).join(", ");
                            updateStatic(src.id, { concepts: updatedTags });
                          }}
                          className="cursor-pointer transition-colors hover:text-white"
                        >
                          <X className="h-2.5 w-2.5" />
                        </button>
                      </span>
                    ))}
                  </div>
                  <input
                    type="text"
                    placeholder={t("create.dataSources.conceptPlaceholder")}
                    onKeyDown={(e) => {
                      if (e.key === "Enter" || e.key === ",") {
                        e.preventDefault();
                        const val = e.currentTarget.value.trim().replace(/^#/, "");
                        const tagsList = src.concepts ? src.concepts.split(",").map((t: string) => t.trim()).filter(Boolean) : [];
                        if (val && !tagsList.includes(val)) {
                          const updatedTags = [...tagsList, val].join(", ");
                          updateStatic(src.id, { concepts: updatedTags });
                          e.currentTarget.value = "";
                        }
                      }
                    }}
                    className="w-full bg-transparent text-xs text-white outline-none placeholder:text-white/20"
                  />
                </InputGroup>
              </div>
            </div>
          ))}
        </div>

        <AddButton onClick={addStatic} label={t("create.dataSources.addStatic")} />
      </div>

      {/* SQL SOURCES */}
      <div className="mb-12">
        <div className="mb-6 flex items-center justify-between border-b border-white/10 pb-3">
          <h2 className="flex items-center gap-3 text-lg font-bold uppercase text-white">
            <Server className="h-5 w-5 text-emerald-400" />
            {t("create.dataSources.sqlTitle")}
          </h2>
        </div>

        <div className="flex flex-col gap-6">
          {form.sqlSources.length === 0 && (
            <p className="mono py-8 text-center text-[10px] uppercase tracking-widest text-white/30">
              {t("create.dataSources.noSql")}
            </p>
          )}
          {form.sqlSources.map((src) => (
            <div
              key={src.id}
              className="relative rounded-sm border border-emerald-400/15 bg-black/40 p-6 transition-all focus-within:border-emerald-400/50"
            >
              <TrashButton onClick={() => removeSql(src.id)} />

              <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
                <InputGroup className="p-3">
                  <MiniLabel>{t("create.dataSources.staticName")}</MiniLabel>
                  <CyberInput
                    value={src.name}
                    onChange={(v) => updateSql(src.id, { name: v })}
                    placeholder="BD Clientes Producción"
                    className="text-xs"
                  />
                </InputGroup>
                <InputGroup className="p-3">
                  <MiniLabel>{t("create.dataSources.staticDesc")}</MiniLabel>
                  <CyberInput
                    value={src.description}
                    onChange={(v) => updateSql(src.id, { description: v })}
                    placeholder="Base de datos de clientes y ventas"
                    className="text-xs"
                  />
                </InputGroup>
                <InputGroup className="p-3">
                  <MiniLabel>{t("create.dataSources.host")}</MiniLabel>
                  <CyberInput
                    value={src.host}
                    onChange={(v) => updateSql(src.id, { host: v })}
                    placeholder="db.midomain.com"
                    mono
                    className="text-xs"
                  />
                </InputGroup>
                <InputGroup className="p-3">
                  <MiniLabel>{t("create.dataSources.port")}</MiniLabel>
                  <CyberInput
                    value={src.port}
                    onChange={(v) => updateSql(src.id, { port: v })}
                    placeholder="5432"
                    mono
                    className="text-xs"
                  />
                </InputGroup>
                <InputGroup className="p-3">
                  <MiniLabel>{t("create.dataSources.database")}</MiniLabel>
                  <CyberInput
                    value={src.database}
                    onChange={(v) => updateSql(src.id, { database: v })}
                    placeholder="mi_base"
                    mono
                    className="text-xs"
                  />
                </InputGroup>
                <InputGroup className="p-3">
                  <MiniLabel>{t("create.dataSources.dbType")}</MiniLabel>
                  <select
                    value={src.dbType || "postgresql"}
                    onChange={(e) => updateSql(src.id, { dbType: e.target.value })}
                    className="w-full bg-transparent text-xs text-white mono outline-none"
                  >
                    <option value="postgresql" className="bg-[#111114] text-white">
                      PostgreSQL
                    </option>
                  </select>
                </InputGroup>
                <InputGroup className="p-3">
                  <MiniLabel>{t("create.dataSources.username")}</MiniLabel>
                  <CyberInput
                    value={src.username}
                    onChange={(v) => updateSql(src.id, { username: v })}
                    placeholder="postgres"
                    mono
                    className="text-xs"
                  />
                </InputGroup>
                <InputGroup className="p-3">
                  <MiniLabel>{t("create.dataSources.password")}</MiniLabel>
                  <CyberInput
                    type="password"
                    value={src.password}
                    onChange={(v) => updateSql(src.id, { password: v })}
                    placeholder="••••••••"
                    mono
                    className="text-xs"
                  />
                </InputGroup>
                <InputGroup className="p-3 md:col-span-2">
                  <MiniLabel>{t("create.dataSources.tablesToIngest")}</MiniLabel>
                  <CyberInput
                    value={src.tablesToIngest}
                    onChange={(v) => updateSql(src.id, { tablesToIngest: v })}
                    placeholder="public.clientes, public.ventas, public.productos"
                    mono
                    className="text-xs"
                  />
                </InputGroup>
                <InputGroup className="p-3 md:col-span-2">
                  <MiniLabel>{t("create.dataSources.columnMapping")}</MiniLabel>
                  <CyberTextarea
                    value={src.columnMapping}
                    onChange={(v) => updateSql(src.id, { columnMapping: v })}
                    placeholder='{"public.clientes": ["id", "nombre", "email"]}'
                    mono
                    rows={3}
                    className="text-xs"
                  />
                </InputGroup>
                <InputGroup className="p-3 md:col-span-2">
                  <MiniLabel>{t("create.dataSources.concepts")}</MiniLabel>
                  <div className="flex flex-wrap gap-2 mb-1.5 mt-1">
                    {(src.concepts ? src.concepts.split(",").map((t: string) => t.trim()).filter(Boolean) : []).map((tag: string, tagIdx: number) => (
                      <span
                        key={tagIdx}
                        className="flex items-center gap-1.5 rounded-full border border-emerald-400/30 bg-emerald-400/10 px-2.5 py-0.5 text-[10px] font-medium text-emerald-400 mono"
                      >
                        #{tag}
                        <button
                          type="button"
                          onClick={() => {
                            const tagsList = src.concepts.split(",").map((t: string) => t.trim()).filter(Boolean);
                            const updatedTags = tagsList.filter((_, idx) => idx !== tagIdx).join(", ");
                            updateSql(src.id, { concepts: updatedTags });
                          }}
                          className="cursor-pointer transition-colors hover:text-white"
                        >
                          <X className="h-2.5 w-2.5" />
                        </button>
                      </span>
                    ))}
                  </div>
                  <input
                    type="text"
                    placeholder={t("create.dataSources.conceptPlaceholder")}
                    onKeyDown={(e) => {
                      if (e.key === "Enter" || e.key === ",") {
                        e.preventDefault();
                        const val = e.currentTarget.value.trim().replace(/^#/, "");
                        const tagsList = src.concepts.split(",").map((t: string) => t.trim()).filter(Boolean);
                        if (val && !tagsList.includes(val)) {
                          const updatedTags = [...tagsList, val].join(", ");
                          updateSql(src.id, { concepts: updatedTags });
                          e.currentTarget.value = "";
                        }
                      }
                    }}
                    className="w-full bg-transparent text-xs text-white outline-none placeholder:text-white/20"
                  />
                </InputGroup>
              </div>
            </div>
          ))}
        </div>

        <AddButton onClick={addSql} label={t("create.dataSources.addSql")} />
      </div>

      <StepFooter onBack={back} onNext={next} />
    </>
  );
}
