"use client";

import { useState, useEffect } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { Edit2, FileBadge2 } from "lucide-react";
import { toast } from "sonner";
import { ragService } from "@/services/ragService";
import { Section, ConfigRow } from "../data-card";
import { useLanguage } from "@/context/LanguageContext";

const LICENSE_OPTIONS = ["MIT", "Apache-2.0", "GPL-3.0", "Proprietary"];

interface LicensePanelProps {
  ragId: string;
  license: string | undefined;
  isOwner: boolean;
}

export function LicensePanel({ ragId, license, isOwner }: LicensePanelProps) {
  const { t } = useLanguage();
  const queryClient = useQueryClient();
  const [isEditingLicense, setIsEditingLicense] = useState(false);
  const [selectedLicense, setSelectedLicense] = useState<string>(license || "MIT");
  const [isUpdatingLicense, setIsUpdatingLicense] = useState(false);

  useEffect(() => {
    setSelectedLicense(license || "MIT");
  }, [license]);

  const handleUpdateLicense = async () => {
    // 1. Obtener estado actual de la caché para backup
    const previousRag = queryClient.getQueryData<any>(["rag", ragId]);

    // 2. Actualizar caché local instantáneamente
    queryClient.setQueryData<any>(["rag", ragId], (old) => {
      if (!old) return old;
      return {
        ...old,
        license: selectedLicense,
      };
    });

    // 3. Cerrar UI de edición inmediatamente para dar sensación de 0ms
    setIsEditingLicense(false);

    try {
      setIsUpdatingLicense(true);
      await ragService.updateLicense(ragId, selectedLicense);
      toast.success("Licencia actualizada exitosamente.");
    } catch (err) {
      toast.error("Error al actualizar la licencia", {
        description: "No se pudo sincronizar el cambio con el servidor. Revertiendo...",
      });
      // Rollback: restaurar el estado anterior de la caché
      if (previousRag) {
        queryClient.setQueryData(["rag", ragId], previousRag);
      }
    } finally {
      setIsUpdatingLicense(false);
      // Invalida silenciosamente en background para asegurar consistencia
      queryClient.invalidateQueries({ queryKey: ["rag", ragId], refetchType: "active" });
    }
  };

  return (
    <Section 
      title={t("tabs.license.title")} 
      icon={FileBadge2}
      action={
        isOwner && !isEditingLicense ? (
          <button
            onClick={() => setIsEditingLicense(true)}
            className="mono flex items-center gap-1 text-[9px] font-bold uppercase tracking-widest text-[var(--accent-cyan)] hover:text-white transition-colors"
          >
            <Edit2 className="h-2.5 w-2.5" />
            {t("tabs.license.edit")}
          </button>
        ) : null
      }
    >
      {isOwner && isEditingLicense ? (
        <div className="flex flex-col gap-2 mt-2">
          <select
            value={selectedLicense}
            onChange={(e) => setSelectedLicense(e.target.value)}
            className="w-full rounded-sm border border-white/10 bg-[#111114] p-1.5 text-xs text-white outline-none focus:border-[var(--accent-cyan)]"
          >
            {LICENSE_OPTIONS.map(opt => (
              <option key={opt} value={opt}>{opt}</option>
            ))}
          </select>
          <div className="flex items-center gap-2">
            <button
              onClick={handleUpdateLicense}
              disabled={isUpdatingLicense}
              className="mono rounded bg-[var(--accent-cyan)]/10 px-3 py-1 text-[9px] font-bold uppercase tracking-widest text-[var(--accent-cyan)] transition-colors hover:bg-[var(--accent-cyan)] hover:text-black disabled:opacity-50"
            >
              {isUpdatingLicense ? t("tabs.license.saving") : t("tabs.license.save")}
            </button>
            <button
              onClick={() => { setIsEditingLicense(false); setSelectedLicense(license || "MIT"); }}
              disabled={isUpdatingLicense}
              className="mono text-[9px] text-white/50 hover:text-white transition-colors"
            >
              {t("tabs.license.cancel")}
            </button>
          </div>
        </div>
      ) : (
        <ConfigRow icon={FileBadge2} label={t("tabs.license.type")} value={license || "MIT"} />
      )}
    </Section>
  );
}
