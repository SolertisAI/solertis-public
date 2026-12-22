/**
 * @file ContextChunks.tsx
 * @description Render visual de los fragmentos de contexto recuperados del
 *   vector store durante una evaluación RAGAS. Muestra cada chunk numerado
 *   con un diseño cyberpunk coherente con el sistema de diseño del proyecto.
 *
 *   Usado exclusivamente en la vista de detalle de benchmark (creador del nodo).
 */

"use client";

import { BookOpen } from "lucide-react";
import { useLanguage } from "@/context/LanguageContext";

interface ContextChunksProps {
  /** Fragmentos de contexto recuperados del vector store */
  contexts: string[];
}

/**
 * Renderiza los fragmentos de contexto recuperados durante la evaluación RAGAS.
 * Si no hay fragmentos, muestra un estado vacío con aviso.
 */
export function ContextChunks({ contexts }: ContextChunksProps) {
  const { t } = useLanguage();

  if (!contexts || contexts.length === 0) {
    return (
      <div className="rounded border border-white/5 bg-white/[0.02] px-4 py-3">
        <p className="mono text-[10px] italic text-white/30">
          {t("dashboard.evalDetail.noChunkContext")}
        </p>
      </div>
    );
  }

  return (
    <div className="flex flex-col gap-2">
      {contexts.map((chunk, idx) => (
        <div
          key={idx}
          className="group relative rounded border border-white/[0.07] bg-white/[0.02] px-4 py-3 transition-colors hover:border-white/15"
        >
          {/* Numeración del chunk */}
          <span className="mono absolute right-3 top-2 text-[9px] uppercase tracking-widest text-white/20">
            <BookOpen className="mb-0.5 mr-1 inline h-2.5 w-2.5" />
            {t("dashboard.evalDetail.chunkLabel").replace("{number}", String(idx + 1).padStart(2, "0"))}
          </span>

          {/* Contenido del chunk */}
          <p className="whitespace-pre-wrap text-[11px] leading-relaxed text-white/60">
            {chunk}
          </p>
        </div>
      ))}
    </div>
  );
}

