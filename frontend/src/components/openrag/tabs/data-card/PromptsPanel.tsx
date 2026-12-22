/**
 * PromptsPanel — Panel de prompts preconfigurados del RAG Node.
 *
 * Componente de presentación puro (SRP). La lógica CRUD y el estado
 * están encapsulados en `usePromptsCrud`. Las confirmaciones de borrado
 * usan `useConfirm()` del ConfirmationContext centralizado.
 *
 * Envuelto en `React.memo` para evitar re-renders innecesarios cuando
 * el padre (DataCardTab) actualiza estados no relacionados.
 */
"use client";

import React, { memo } from "react";
import { Plus, Copy, X } from "lucide-react";
import { toast } from "sonner";
import { Section } from "./Section";
import { usePromptsCrud } from "@/hooks/usePromptsCrud";
import { useConfirm } from "@/context/ConfirmationContext";
import { useLanguage } from "@/context/LanguageContext";

interface PromptsPanelProps {
  ragId: string;
  isOwner: boolean;
  accent: string;
  prompts: { label: string; text: string }[];
}

/**
 * Panel de Prompts de un RAG Node.
 * Componente de presentación puro — la lógica vive en `usePromptsCrud`.
 */
export const PromptsPanel = memo(function PromptsPanel({
  ragId,
  isOwner,
  accent,
  prompts,
}: PromptsPanelProps) {
  const { t } = useLanguage();
  const confirm = useConfirm();

  const {
    showAdd,
    setShowAdd,
    newPrompt,
    setNewPrompt,
    addPrompt,
    isAdding,
    deletePrompt,
    isDeleting,
  } = usePromptsCrud(ragId);

  // ------------------------------------------------------------------
  // Handlers de UI
  // ------------------------------------------------------------------

  const handleDeleteClick = async (index: number) => {
    const ok = await confirm({
      title: t("tabs.prompts.deletePromptConfirmTitle"),
      description:
        "Esta acción eliminará el prompt del nodo RAG. ¿Continuar?",
      confirmText: t("tabs.prompts.confirmDelete"),
      cancelText: t("tabs.prompts.cancel"),
      destructive: true,
    });
    if (ok) {
      deletePrompt(index);
    }
  };

  const handleCopyPrompt = (text: string) => {
    navigator.clipboard.writeText(text);
    toast.success(t("tabs.prompts.copiedToClipboard"));
  };

  // ------------------------------------------------------------------
  // Render
  // ------------------------------------------------------------------

  return (
    <Section title={t("tabs.prompts.title")}>
      <div className="space-y-3">
        {prompts.map((p, idx) => (
          <div
            key={p.label}
            className="group relative border border-white/10 border-l-2 bg-black/40 p-4"
            style={{ borderLeftColor: accent }}
          >
            {/* Botón de copiar */}
            <button
              onClick={() => handleCopyPrompt(p.text)}
              className="absolute -top-2 -right-8 opacity-0 group-hover:opacity-100 transition-opacity bg-cyan-500/80 hover:bg-cyan-500 text-white rounded-full p-1"
              title="Copiar prompt"
            >
              <Copy className="h-3 w-3" />
            </button>

            {/* Botón de eliminar (solo owner) */}
            {isOwner && (
              <button
                onClick={() => handleDeleteClick(idx)}
                disabled={isDeleting}
                className="absolute -top-2 -right-2 opacity-0 group-hover:opacity-100 transition-opacity bg-red-500/80 hover:bg-red-500 text-white rounded-full p-1 disabled:opacity-30"
                title={t("tabs.prompts.deletePrompt")}
              >
                <X className="h-3 w-3" />
              </button>
            )}

            <div className="mono mb-1 text-[9px] font-bold uppercase tracking-widest text-white/40">
              {p.label}
            </div>
            <div
              className="mono text-xs leading-relaxed"
              style={{ color: accent }}
            >
              &ldquo;{p.text}&rdquo;
            </div>
          </div>
        ))}
      </div>

      {isOwner && (
        <div className="mt-4">
          {!showAdd ? (
            <button
              onClick={() => setShowAdd(true)}
              className="mono flex items-center gap-2 border border-dashed border-white/20 bg-black/20 px-4 py-2 text-xs font-bold uppercase tracking-widest text-white/60 transition-all hover:border-[var(--accent-cyan)] hover:text-[var(--accent-cyan)]"
            >
              <Plus className="h-3 w-3" />
              {t("tabs.prompts.addPrompt")}
            </button>
          ) : (
            <div className="border border-white/10 bg-black/40 p-4 space-y-3">
              <div className="grid grid-cols-1 gap-3">
                {/* Label */}
                <div className="flex flex-col gap-1">
                  <span className="mono text-[8px] uppercase tracking-widest text-white/40">
                    {t("tabs.prompts.label")}
                  </span>
                  <input
                    value={newPrompt.label}
                    onChange={(e) =>
                      setNewPrompt((prev) => ({
                        ...prev,
                        label: e.target.value,
                      }))
                    }
                    placeholder="Data Extraction Protocol"
                    className="w-full rounded-sm border border-white/10 bg-[#111114] p-1.5 text-xs text-white outline-none focus:border-[var(--accent-cyan)]"
                  />
                </div>

                {/* Texto del prompt */}
                <div className="flex flex-col gap-1">
                  <span className="mono text-[8px] uppercase tracking-widest text-white/40">
                    {t("tabs.prompts.promptText")}
                  </span>
                  <textarea
                    value={newPrompt.text}
                    onChange={(e) =>
                      setNewPrompt((prev) => ({
                        ...prev,
                        text: e.target.value,
                      }))
                    }
                    placeholder="Extract all relevant semantic mappings..."
                    rows={3}
                    className="w-full rounded-sm border border-white/10 bg-[#111114] p-1.5 text-xs text-white outline-none focus:border-[var(--accent-cyan)] resize-y"
                  />
                </div>
              </div>

              {/* Acciones */}
              <div className="flex items-center gap-3">
                <button
                  onClick={addPrompt}
                  disabled={isAdding}
                  className="mono rounded bg-[var(--accent-cyan)]/10 px-4 py-1.5 text-xs font-bold uppercase tracking-widest text-[var(--accent-cyan)] transition-colors hover:bg-[var(--accent-cyan)] hover:text-black disabled:opacity-50"
                >
                  {isAdding ? t("tabs.prompts.saving") : t("tabs.prompts.savePrompt")}
                </button>
                <button
                  onClick={() => {
                    setShowAdd(false);
                    setNewPrompt({ label: "", text: "" });
                  }}
                  className="mono text-xs text-white/50 hover:text-white transition-colors"
                >
                  {t("tabs.prompts.cancel")}
                </button>
              </div>
            </div>
          )}
        </div>
      )}
    </Section>
  );
});
