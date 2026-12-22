"use client";

import { SearchX } from "lucide-react";

export function EmptyState({ query }: { query: string }) {
  return (
    <div className="flex flex-col items-center justify-center border border-dashed border-white/10 bg-black/30 py-20 text-center">
      <SearchX className="h-12 w-12 text-white/20" />
      <h3 className="pixel-clean mt-4 text-base uppercase tracking-wider text-white/50">
        No Nodes Found
      </h3>
      <p className="mono mt-2 max-w-md text-[10px] uppercase tracking-widest text-white/30">
        {">> No se encontraron RAGs para "}
        <span className="text-[var(--accent-cyan)]">&ldquo;{query}&rdquo;</span>
        <br />
        Intenta ajustar los filtros o el termino de busqueda.
      </p>
    </div>
  );
}
