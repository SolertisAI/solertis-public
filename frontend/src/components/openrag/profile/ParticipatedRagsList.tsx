"use client";

import { Network } from "lucide-react";
import { useRouter } from "next/navigation";
import { RagCard } from "@/components/openrag/RagCard";
import { useLanguage } from "@/context/LanguageContext";

interface ParticipatedRagsListProps {
  userRags: any[];
}

export function ParticipatedRagsList({ userRags }: ParticipatedRagsListProps) {
  const router = useRouter();
  const { t } = useLanguage();

  return (
    <div className="border border-white/5 bg-[#0a0a0c]/60 p-6 space-y-6">
      <h2 className="flex items-center gap-3 border-b border-white/10 pb-2 text-lg font-extrabold uppercase tracking-widest text-white/80">
        <Network className="h-5 w-5 text-[var(--accent-cyan)]" /> {t("profile.ragsList.title")}
      </h2>

      <div className="flex flex-col gap-3">
        {userRags.length === 0 ? (
          <p className="text-sm text-white/50">{t("profile.ragsList.empty")}</p>
        ) : (
          userRags.map((rag) => (
            <RagCard
              key={rag.id}
              rag={rag}
              variant="compact"
              onClick={(r) => router.push(`/rag/${r.id}`)}
            />
          ))
        )}
      </div>
    </div>
  );
}
