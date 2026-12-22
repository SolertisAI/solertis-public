/**
 * SkillsPanel — Panel de habilidades (Skills) del RAG Node.
 *
 * Componente de presentación puro (SRP). La lógica CRUD y el estado
 * están encapsulados en `useSkillsCrud`. Las confirmaciones de borrado
 * usan `useConfirm()` del ConfirmationContext centralizado.
 *
 * Envuelto en `React.memo` para evitar re-renders innecesarios cuando
 * el padre (DataCardTab) actualiza estados no relacionados.
 */
"use client";

import React, { memo, useRef } from "react";
import { Plus, Trash2, UploadCloud } from "lucide-react";
import { Section } from "./Section";
import { useSkillsCrud } from "@/hooks/useSkillsCrud";
import { useConfirm } from "@/context/ConfirmationContext";
import { useLanguage } from "@/context/LanguageContext";

interface SkillsPanelProps {
  ragId: string;
  isOwner: boolean;
  accent: string;
  skills: { id?: string; name: string; description?: string; content?: string }[];
}

/**
 * Panel de Skills de un RAG Node.
 * Componente de presentación puro — la lógica vive en `useSkillsCrud`.
 */
export const SkillsPanel = memo(function SkillsPanel({
  ragId,
  isOwner,
  accent,
  skills,
}: SkillsPanelProps) {
  const { t } = useLanguage();
  const confirm = useConfirm();
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const {
    showAdd,
    setShowAdd,
    newSkill,
    setNewSkill,
    loadSkillFile,
    addSkill,
    isAdding,
    deleteSkill,
    isDeleting,
    cancelAdd,
  } = useSkillsCrud(ragId);

  // ------------------------------------------------------------------
  // Handlers de UI
  // ------------------------------------------------------------------

  const handleDeleteClick = async (skillId: string) => {
    const targetSkill = skills.find((s) => s.id === skillId);
    const skillName = targetSkill?.name || "";
    const rawTitle = t("tabs.skills.deleteSkillConfirmTitle");
    const title = rawTitle.includes("{name}")
      ? rawTitle.replace("{name}", skillName)
      : `${rawTitle}: ${skillName}`.trim();

    const ok = await confirm({
      title,
      description: t("tabs.skills.deleteSkillConfirmDesc"),
      confirmText: t("tabs.skills.confirmDelete"),
      cancelText: t("tabs.skills.cancel"),
      destructive: true,
    });
    if (ok) {
      deleteSkill(skillId);
    }
  };

  const handleFileChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (file) {
      // Asignar el nombre del archivo como nombre de la skill si está vacío
      if (!newSkill.name.trim()) {
        setNewSkill((prev) => ({
          ...prev,
          name: file.name.replace(/\.md$/i, ""),
        }));
      }
      loadSkillFile(file);
    }
  };

  // ------------------------------------------------------------------
  // Render
  // ------------------------------------------------------------------

  return (
    <Section title={t("tabs.skills.title")}>
      <div className="overflow-x-auto">
        <table className="w-full text-left mono text-xs">
          <thead>
            <tr
              className="border-b text-[10px] uppercase tracking-widest"
              style={{ borderColor: `${accent}30`, color: accent }}
            >
              <th className="pb-2 font-bold">{t("tabs.skills.name")}</th>
              <th className="pb-2 font-bold">{t("tabs.skills.description")}</th>
              {isOwner && <th className="pb-2 w-8" />}
            </tr>
          </thead>
          <tbody className="text-white/60">
            {(skills || []).map((s, idx) => {
              const skillId = s.id || `idx-${idx}`;
              return (
                <tr
                  key={skillId}
                  className="border-b border-white/5 transition-colors hover:bg-white/5 group"
                >
                  <td className="py-3 text-white/80">{s.name}</td>
                  <td className="py-3">
                    {s.description || (
                      <span className="text-white/20">—</span>
                    )}
                  </td>
                  {isOwner && (
                    <td className="py-3 w-8 text-center">
                      <button
                        onClick={(e) => {
                          e.stopPropagation();
                          handleDeleteClick(skillId);
                        }}
                        disabled={isDeleting}
                        className="opacity-0 group-hover:opacity-100 transition-opacity text-red-500/60 hover:text-red-400 disabled:opacity-30"
                        title={t("tabs.skills.deleteSkill")}
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                      </button>
                    </td>
                  )}
                </tr>
              );
            })}
            {(!skills || skills.length === 0) && (
              <tr>
                <td
                  colSpan={isOwner ? 3 : 2}
                  className="py-4 text-center text-white/30"
                >
                  {t("tabs.skills.noSkills")}
                </td>
              </tr>
            )}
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
              {t("tabs.skills.addSkill")}
            </button>
          ) : (
            <div className="border border-white/10 bg-black/40 p-4 space-y-3">
              <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                                <div className="flex flex-col gap-1">
                  <span className="mono text-[8px] uppercase tracking-widest text-white/40">
                    {t("tabs.skills.skillName")}
                  </span>
                  <input
                    value={newSkill.name}
                    onChange={(e) =>
                      setNewSkill((prev) => ({ ...prev, name: e.target.value }))
                    }
                    placeholder="Analisis_Financiero"
                    className="w-full rounded-sm border border-white/10 bg-[#111114] p-1.5 text-xs text-white outline-none focus:border-[var(--accent-cyan)]"
                  />
                </div>

                                <div className="flex flex-col gap-1">
                  <span className="mono text-[8px] uppercase tracking-widest text-white/40">
{t("tabs.skills.skillDescription")}
                  </span>
                  <input
                    value={newSkill.description}
                    onChange={(e) =>
                      setNewSkill((prev) => ({
                        ...prev,
                        description: e.target.value,
                      }))
                    }
                    placeholder="Instrucciones para auditar balances trimestrales"
                    className="w-full rounded-sm border border-white/10 bg-[#111114] p-1.5 text-xs text-white outline-none focus:border-[var(--accent-cyan)]"
                  />
                </div>

                {/* Selector de archivo .md */}
                <div className="flex flex-col gap-1 md:col-span-2">
                  <span className="mono text-[8px] uppercase tracking-widest text-white/40">
                    {t("tabs.skills.skillMarkdownFile")}
                  </span>
                  <div className="flex items-center gap-3">
                    {/* Input oculto controlado por ref */}
                    <input
                      type="file"
                      accept=".md"
                      ref={fileInputRef}
                      onChange={handleFileChange}
                      className="hidden"
                    />
                    <button
                      type="button"
                      onClick={() => fileInputRef.current?.click()}
                      className="mono flex items-center gap-2 border border-white/10 bg-white/5 hover:bg-white/10 px-3 py-1.5 text-[9px] font-bold uppercase tracking-widest text-white transition-colors"
                    >
                      <UploadCloud className="h-3.5 w-3.5" />
                      {t("tabs.skills.selectMdFile")}
                    </button>
                    <span className="mono text-[9px] text-white/40">
                      {newSkill.content
                        ? t("tabs.skills.loadedSuccessfully")
                        : t("tabs.skills.noFile")}
                    </span>
                  </div>
                </div>
              </div>

              {/* Acciones */}
              <div className="flex items-center gap-3">
                <button
                  onClick={addSkill}
                  disabled={isAdding}
                  className="mono rounded bg-[var(--accent-cyan)]/10 px-4 py-1.5 text-xs font-bold uppercase tracking-widest text-[var(--accent-cyan)] transition-colors hover:bg-[var(--accent-cyan)] hover:text-black disabled:opacity-50"
                >
                  {isAdding ? t("tabs.skills.saving") : t("tabs.skills.saveSkill")}
                </button>
                <button
                  onClick={() => {
                    cancelAdd();
                    if (fileInputRef.current) fileInputRef.current.value = "";
                  }}
                  className="mono text-xs text-white/50 hover:text-white transition-colors"
                >
                  {t("tabs.skills.cancel")}
                </button>
              </div>
            </div>
          )}
        </div>
      )}
    </Section>
  );
});
