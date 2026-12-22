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
  
  const { data: rag, isLoading, error } = useRag(resolvedParams.id);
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
    return (
      <div className="flex min-h-screen flex-col items-center justify-center bg-[var(--bg-deep)]">
        <h1 className="text-xl text-red-500 font-bold">Error 404</h1>
        <p className="text-white/60 mb-4">{t("docs.nodeNotFound")}</p>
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
