"use client";

import { useEffect } from "react";
import Link from "next/link";

const CHUNK_RELOAD_KEY = "solertis_chunk_reload_at";
const CHUNK_RELOAD_COOLDOWN_MS = 60_000;

function isChunkLoadError(error: Error & { digest?: string }): boolean {
  const name = error?.name ?? "";
  const message = error?.message ?? "";
  return (
    name === "ChunkLoadError" ||
    message.includes("ChunkLoadError") ||
    message.includes("Loading chunk") ||
    message.includes("Failed to fetch dynamically imported module")
  );
}

export default function AppError({
  error,
  reset,
}: {
  error: Error & { digest?: string };
  reset: () => void;
}) {
  useEffect(() => {
    if (!isChunkLoadError(error) || typeof window === "undefined") return;
    try {
      const raw = window.sessionStorage.getItem(CHUNK_RELOAD_KEY);
      const lastAttempt = raw ? Number(raw) : 0;
      const now = Date.now();
      if (!lastAttempt || Number.isNaN(lastAttempt) || now - lastAttempt > CHUNK_RELOAD_COOLDOWN_MS) {
        window.sessionStorage.setItem(CHUNK_RELOAD_KEY, String(now));
        window.location.reload();
      }
    } catch {
      // sessionStorage bloqueado — permanecer en la UI de recuperación
    }
  }, [error]);

  return (
    <div className="flex min-h-screen flex-col items-center justify-center bg-[#050506] px-4 text-center text-[#e0e0e0]">
      <div className="w-full max-w-md rounded-lg border border-white/10 bg-[#0f0f12] p-8 shadow-xl">
        <p className="mono text-[10px] font-bold uppercase tracking-widest text-[#00f2ff]">
          SOLERTIS // ERROR_BOUNDARY
        </p>
        <h1 className="pixel-clean mt-3 text-xl font-bold uppercase tracking-wide text-white">
          Algo salió mal
        </h1>
        <p className="mt-3 mono text-xs leading-relaxed text-white/60">
          Ocurrió un error inesperado al cargar esta vista. Puedes reintentar o volver al inicio.
        </p>
        {error?.digest && (
          <p className="mt-3 mono text-[10px] text-white/30">
            Código: {error.digest}
          </p>
        )}
        <div className="mt-6 flex flex-wrap items-center justify-center gap-3">
          <button
            type="button"
            onClick={() => reset()}
            className="rounded border border-[#00f2ff]/50 bg-[#00f2ff]/10 px-4 py-2 mono text-xs font-bold uppercase tracking-wider text-[#00f2ff] transition-colors hover:bg-[#00f2ff]/20"
          >
            Reintentar
          </button>
          <Link
            href="/"
            className="rounded border border-white/15 px-4 py-2 mono text-xs uppercase tracking-wider text-white/75 transition-colors hover:border-white/30 hover:text-white"
          >
            Volver al inicio
          </Link>
        </div>
      </div>
    </div>
  );
}
