"use client";

import { Trash2 } from "lucide-react";
import { useLanguage } from "@/context/LanguageContext";

interface DeletePanelProps {
  isDeleting: boolean;
  onDelete: () => void;
}

export function DeletePanel({ isDeleting, onDelete }: DeletePanelProps) {
  const { t } = useLanguage();
  return (
    <>
      <p className="mb-4 text-xs text-[var(--accent-red)]">
        {t("tabs.dangerZone.delete.warning")}
      </p>
      <button
        onClick={onDelete}
        disabled={isDeleting}
        className="flex items-center gap-2 rounded bg-[var(--accent-red)]/10 px-4 py-2 text-xs font-bold uppercase tracking-widest text-[var(--accent-red)] transition-colors hover:bg-[var(--accent-red)] hover:text-black disabled:opacity-50"
      >
        <Trash2 className="h-4 w-4" />
        {isDeleting ? t("tabs.dangerZone.deleting") : t("tabs.dangerZone.delete.button")}
      </button>
    </>
  );
}
