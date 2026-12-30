"use client";

import { use } from "react";
import { useRouter } from "next/navigation";
import { RagDetailPage } from "@/components/openrag/RagDetailPage";
import { Footer } from "@/components/openrag/Footer";
import { useAuth } from "@/context/AuthContext";
import { useGuestGuard } from "@/hooks/useGuestGuard";
import { useQueryClient } from "@tanstack/react-query";
import { useRag } from "@/hooks/useRagQueries";
import { toast } from "sonner";
import { useLanguage } from "@/context/LanguageContext";

export default function RagRoute({ params }: { params: Promise<{ id: string }> }) {
  const resolvedParams = use(params);
  const { t } = useLanguage();
  const router = useRouter();
  const { profile } = useAuth();
  const { requireAuth } = useGuestGuard();
  
  const { data: rag, isLoading, error, refetch } = useRag(resolvedParams.id);
  const queryClient = useQueryClient();

  if (isLoading) {
    return (
      <div className="flex min-h-screen flex-col items-center justify-center bg-[var(--bg-deep)]">
        <span className="pulse-dot h-3 w-3 rounded-full bg-[var(--accent-cyan)]" />
         <span className="mt-4 mono text-[10px] uppercase tracking-widest text-white/40">
          {t("docs.loadingNode")} {resolvedParams.id}...
        </span>
      </div>
    );
  }

  if (error || !rag) {
    const status =
      (error as { statusCode?: number; status?: number } | null | undefined)?.statusCode ??
      (error as { status?: number } | null | undefined)?.status;
    const isUnavailable = Boolean(error && (status === 0 || status === undefined || status >= 500));

    if (isUnavailable) {
      return (
        <div className="flex min-h-screen flex-col items-center justify-center bg-[var(--bg-deep)] px-4 text-center">
          <h1 className="pixel-clean text-xl font-bold uppercase tracking-wider text-amber-400">
            Servicio temporalmente no disponible
          </h1>
          <p className="mt-2 max-w-md mono text-xs text-white/60">
            No se pudo cargar este nodo por un problema de conexión o del servidor.
          </p>
          <div className="mt-6 flex flex-wrap items-center justify-center gap-3">
            <button
              type="button"
              onClick={() => void refetch()}
              className="rounded border border-[var(--accent-cyan)]/40 bg-[var(--accent-cyan)]/10 px-4 py-2 mono text-xs font-bold uppercase tracking-wider text-[var(--accent-cyan)] transition-colors hover:bg-[var(--accent-cyan)]/20"
            >
              Reintentar
            </button>
            <button
              type="button"
              onClick={() => router.push("/")}
              className="rounded border border-white/15 px-4 py-2 mono text-xs uppercase tracking-wider text-white/70 transition-colors hover:border-white/30 hover:text-white"
            >
              {t("docs.backToStart")}
            </button>
          </div>
        </div>
      );
    }

    return (
      <div className="flex min-h-screen flex-col items-center justify-center bg-[var(--bg-deep)] px-4 text-center">
        <h1 className="text-xl font-bold text-red-500">404 No encontrado</h1>
        <p className="mb-4 mt-2 text-white/60">{t("docs.nodeNotFound")}</p>
        <button onClick={() => router.push("/")} className="text-[var(--accent-cyan)] hover:underline">
          {t("docs.backToStart")}
        </button>
      </div>
    );
  }

  return (
    <div className="min-h-screen bg-[var(--bg-deep)]">
      <RagDetailPage
        rag={rag}
        contributor={profile?.username || "Guest"}
        onBack={() => router.push("/")}
        onStarToggle={() => {
          queryClient.invalidateQueries({ queryKey: ["rag", resolvedParams.id] });
          queryClient.invalidateQueries({ queryKey: ["rags"] });
        }}
        onFork={(id) => {
          if (!requireAuth("guest.reason.fork")) return;
          router.push(`/create/rag?fork=${id}`);
        }}
      />
      <Footer />
    </div>
  );
}
